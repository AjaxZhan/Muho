#!/usr/bin/env sh
set -eu

REPO="${MUHO_UPDATE_REPO:-AjaxZhan/muho}"
INSTALL_BIN_DIR="${MUHO_INSTALL_BIN_DIR:-$HOME/.local/bin}"
MUHO_HOME_DIR="${MUHO_HOME:-$HOME/.muho}"
REQUESTED_VERSION="${MUHO_VERSION:-}"
INSTALL_MODE="${MUHO_INSTALL_DESKTOP:-0}"
OPEN_AFTER_INSTALL="0"

# Keep the curl installer and Desktop's offline first-run setup identical.
shell_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

add_path_line() (
  profile="$1"
  line="$2"
  # Do not replace managed dotfiles (e.g. GNU Stow) or unreadable profiles.
  if [ -L "$profile" ]; then return 1; fi
  if [ -e "$profile" ]; then
    [ -f "$profile" ] && [ -w "$profile" ] || return 1
    if grep -Fqx -- "$line" "$profile"; then return 0; fi
  fi
  mkdir -p "$(dirname "$profile")" || return 1
  tmp="$(mktemp "${profile}.muho.XXXXXXXX")" || return 1
  trap 'rm -f "$tmp"' EXIT
  if [ -f "$profile" ]; then
    cat "$profile" > "$tmp" || return 1
  fi
  printf '\n%s\n' "$line" >> "$tmp" || return 1
  chmod 0600 "$tmp" && mv -f "$tmp" "$profile"
)

configure_cli_path() {
  # Never persist a working-directory-relative search path.
  case "$INSTALL_BIN_DIR" in
    /*) ;;
    *) INSTALL_BIN_DIR="$(cd "$INSTALL_BIN_DIR" && pwd -P)" ;;
  esac
  case ":${PATH:-}:" in
    *":${INSTALL_BIN_DIR}:"*) return 0 ;;
  esac
  case "$INSTALL_BIN_DIR" in
    *:*|*'
'*) echo "Cannot add this directory to PATH." >&2; return 1 ;;
  esac
  if [ "$INSTALL_BIN_DIR" = "$HOME/.local/bin" ]; then
    quoted='"$HOME/.local/bin"'
  else
    quoted="$(shell_quote "$INSTALL_BIN_DIR")"
  fi
  line="case \":\$PATH:\" in *:${quoted}:*) ;; *) export PATH=\"\$PATH\":${quoted} ;; esac # Muho CLI"
  login_shell="${SHELL:-}"
  if [ -z "$login_shell" ]; then
    if [ "$(uname -s)" = Darwin ]; then login_shell=zsh; else login_shell=bash; fi
  fi
  case "${login_shell##*/}" in
    zsh)
      add_path_line "${ZDOTDIR:-$HOME}/.zprofile" "$line" &&
      add_path_line "${ZDOTDIR:-$HOME}/.zshrc" "$line" ;;
    bash)
      login_profile="$HOME/.profile"
      for name in .bash_profile .bash_login; do
        if [ -f "$HOME/$name" ]; then login_profile="$HOME/$name"; break; fi
      done
      add_path_line "$HOME/.bashrc" "$line" &&
      add_path_line "$login_profile" "$line" ;;
    fish)
      fish_dir="$(printf '%s' "$INSTALL_BIN_DIR" | sed "s/\\\\/\\\\\\\\/g; s/'/\\\\'/g")"
      line="contains -- '$fish_dir' \$PATH; or set -gx PATH \$PATH '$fish_dir' # Muho CLI"
      add_path_line "${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d/muho.fish" "$line" ;;
    *) add_path_line "$HOME/.profile" "$line" ;;
  esac || {
    echo "Could not update your shell profile. Add this line manually: $line" >&2
    return 0
  }
  echo "Open a new terminal to use muho. In this terminal, run $quoted/muho"
}

install_desktop_cli() (
  sidecar="$1"
  [ -x "$sidecar" ] && [ -f "$sidecar" ] || exit 1
  case "$sidecar" in /*) ;; *) sidecar="$PWD/$sidecar" ;; esac
  mkdir -p "$INSTALL_BIN_DIR"
  target="$INSTALL_BIN_DIR/muho"
  if [ -e "$target" ] || [ -L "$target" ]; then
    # Keep standalone installations, unrelated scripts and user symlinks.
    if [ -L "$target" ] || [ ! -f "$target" ] ||
       ! head -c 4096 "$target" | grep -Eq '^# Muho Desktop CLI$|^exec .*[/]Muho[.]app/Contents/MacOS/muho-daemon'; then
      if [ -x "$target" ]; then configure_cli_path; fi
      exit 0
    fi
  fi
  # The AppImage mount disappears when the application closes.
  if [ -n "${APPIMAGE:-}" ]; then
    cache="$MUHO_HOME_DIR/desktop-cli"
    mkdir -p "$cache"
    if ! cmp -s "$sidecar" "$cache/muho-daemon"; then
      tmp="$(mktemp "$cache/.muho.XXXXXXXX")"
      trap 'rm -f "$tmp"' EXIT
      cp "$sidecar" "$tmp"
      chmod 0755 "$tmp"
      mv -f "$tmp" "$cache/muho-daemon"
    fi
    sidecar="$cache/muho-daemon"
  fi
  tmp="$(mktemp "$INSTALL_BIN_DIR/.muho.XXXXXXXX")"
  trap 'rm -f "$tmp"' EXIT
  printf '#!/bin/sh\n# Muho Desktop CLI\n' > "$tmp"
  case "$sidecar" in
    *.app/Contents/MacOS/muho-daemon)
      printf 'export MUHO_DESKTOP_APP_PATH=%s\n' "$(shell_quote "${sidecar%/Contents/MacOS/muho-daemon}")" >> "$tmp" ;;
  esac
  printf 'exec %s "$@"\n' "$(shell_quote "$sidecar")" >> "$tmp"
  if ! cmp -s "$tmp" "$target" || [ ! -x "$target" ]; then
    chmod 0755 "$tmp"
    mv -f "$tmp" "$target"
  fi
  configure_cli_path
)

# Desktop passes its own executable as a positional argument. This mode is offline.
if [ "${1:-}" = "--link-cli" ]; then
  install_desktop_cli "${2:?Missing path to bundled CLI}"
  exit 0
fi

usage() {
  cat <<'EOF'
Muho Installer (macOS & Linux)

Usage:
  install.sh [options]

Options:
  --desktop          Install Muho Desktop App (macOS Muho.app / Linux AppImage) without browser quarantine
  --open             Launch Muho Desktop immediately after installation (macOS, with --desktop)
  --link-cli <path>  Expose an existing bundled CLI in the user PATH (offline)
  --version <ver>    Install a specific version (e.g. 1.1.0 or v1.1.0)
  -h, --help         Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --desktop)
      INSTALL_MODE="1"
      shift
      ;;
    --open)
      OPEN_AFTER_INSTALL="1"
      shift
      ;;
    --version)
      if [ "$#" -lt 2 ]; then
        echo "Missing value for --version" >&2
        exit 1
      fi
      REQUESTED_VERSION="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

detect_os() {
  case "$(uname -s)" in
    Darwin) echo "darwin" ;;
    Linux) echo "linux" ;;
    *)
      echo "Unsupported OS: $(uname -s). Muho currently supports macOS and Linux." >&2
      exit 1
      ;;
  esac
}

detect_arch() {
  case "$(uname -m)" in
    arm64|aarch64) echo "arm64" ;;
    x86_64|amd64) echo "x64" ;;
    *)
      echo "Unsupported architecture: $(uname -m)." >&2
      exit 1
      ;;
  esac
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    echo "Neither sha256sum nor shasum is installed; cannot verify download." >&2
    exit 1
  fi
}

verify_checksum() {
  _file="$1"
  _name="$2"
  _sums="$3"
  _expected="$(awk -v f="$_name" '$2 == f || $2 == "*"f {print $1; exit}' "$_sums")"
  if [ -z "$_expected" ]; then
    echo "Checksum entry for ${_name} not found in SHA256SUMS.txt" >&2
    exit 1
  fi
  _actual="$(sha256_file "$_file")"
  if [ "$_expected" != "$_actual" ]; then
    echo "SHA-256 verification failed for ${_name}!" >&2
    echo "  expected: ${_expected}" >&2
    echo "  actual:   ${_actual}" >&2
    exit 1
  fi
}

OS="$(detect_os)"
ARCH="$(detect_arch)"
TARGET="${OS}-${ARCH}"

if [ -z "$REQUESTED_VERSION" ]; then
  API_URL="https://api.github.com/repos/${REPO}/releases/latest"
  TAG="$(curl -fsSL "$API_URL" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
  if [ -z "$TAG" ]; then
    echo "Failed to resolve latest release from ${API_URL}" >&2
    exit 1
  fi
else
  case "$REQUESTED_VERSION" in
    v*) TAG="$REQUESTED_VERSION" ;;
    *) TAG="v$REQUESTED_VERSION" ;;
  esac
fi

VERSION="${TAG#v}"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT INT TERM

if [ "$INSTALL_MODE" = "1" ]; then
  if [ "$OS" = "darwin" ]; then
    ARCHIVE="muho-desktop-${VERSION}-${TARGET}.app.tar.gz"
    echo "Installing Muho Desktop ${TAG} (${TARGET}) from ${REPO}..."
    curl -fL --progress-bar "${BASE_URL}/${ARCHIVE}" -o "${TMP_DIR}/${ARCHIVE}"
    curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt"
    verify_checksum "${TMP_DIR}/${ARCHIVE}" "$ARCHIVE" "${TMP_DIR}/SHA256SUMS.txt"

    mkdir -p "${TMP_DIR}/extract"
    tar -xzf "${TMP_DIR}/${ARCHIVE}" -C "${TMP_DIR}/extract"
    APP_SRC="${TMP_DIR}/extract/Muho.app"
    if [ ! -d "$APP_SRC" ]; then
      echo "Muho.app not found inside ${ARCHIVE}" >&2
      exit 1
    fi

    # Strip any quarantine flags and ensure a consistent ad-hoc signature
    xattr -cr "$APP_SRC" 2>/dev/null || true
    if command -v codesign >/dev/null 2>&1; then
      if ! codesign --verify --deep --strict "$APP_SRC" >/dev/null 2>&1; then
        codesign --force --deep --sign - "$APP_SRC" >/dev/null 2>&1 || true
      fi
    fi

    APP_DIR="${MUHO_APP_DIR:-/Applications}"
    if [ ! -w "$APP_DIR" ]; then
      APP_DIR="$HOME/Applications"
      mkdir -p "$APP_DIR"
    fi
    DEST_APP="${APP_DIR}/Muho.app"
    rm -rf "${DEST_APP}.new"
    cp -R "$APP_SRC" "${DEST_APP}.new"
    rm -rf "$DEST_APP"
    mv "${DEST_APP}.new" "$DEST_APP"
    xattr -cr "$DEST_APP" 2>/dev/null || true

    # Also expose bundled CLI at ~/.local/bin/muho via an atomic wrapper script (never a symlink into Muho.app)
    SIDECAR="${DEST_APP}/Contents/MacOS/muho-daemon"
    if [ -x "$SIDECAR" ]; then
      install_desktop_cli "$SIDECAR"
    fi

    echo ""
    echo "Muho Desktop ${TAG} installed successfully!"
    echo "  App: ${DEST_APP}"
    if [ -x "${INSTALL_BIN_DIR}/muho" ]; then
      echo "  CLI: ${INSTALL_BIN_DIR}/muho"
    fi
    echo ""
    if [ "$OPEN_AFTER_INSTALL" = "1" ]; then
      open "$DEST_APP"
    else
      echo "Launch Muho Desktop:"
      echo "  open \"${DEST_APP}\""
    fi
    exit 0
  else
    if [ "$TARGET" != "linux-x64" ]; then
      echo "Muho Desktop AppImage is currently published for linux-x64 (detected: ${TARGET})." >&2
      echo "You can install the standalone Muho Server & CLI instead without --desktop." >&2
      exit 1
    fi
    APPIMAGE="muho-desktop-${VERSION}-linux-x64.AppImage"
    echo "Installing Muho Desktop ${TAG} (${TARGET}) from ${REPO}..."
    curl -fL --progress-bar "${BASE_URL}/${APPIMAGE}" -o "${TMP_DIR}/${APPIMAGE}"
    curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt"
    verify_checksum "${TMP_DIR}/${APPIMAGE}" "$APPIMAGE" "${TMP_DIR}/SHA256SUMS.txt"

    mkdir -p "$INSTALL_BIN_DIR"
    install -m 0755 "${TMP_DIR}/${APPIMAGE}" "${INSTALL_BIN_DIR}/muho-desktop"
    echo ""
    echo "Muho Desktop ${TAG} installed successfully!"
    echo "  AppImage: ${INSTALL_BIN_DIR}/muho-desktop"
    exit 0
  fi
fi

ARCHIVE="muho-${VERSION}-${TARGET}.tar.gz"
echo "Installing Muho ${TAG} (${TARGET}) from ${REPO}..."
curl -fL --progress-bar "${BASE_URL}/${ARCHIVE}" -o "${TMP_DIR}/${ARCHIVE}"
curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt"
verify_checksum "${TMP_DIR}/${ARCHIVE}" "$ARCHIVE" "${TMP_DIR}/SHA256SUMS.txt"

mkdir -p "${TMP_DIR}/extract" "$INSTALL_BIN_DIR" "$MUHO_HOME_DIR"
tar -xzf "${TMP_DIR}/${ARCHIVE}" -C "${TMP_DIR}/extract"

CLI_TMP="$(mktemp "$INSTALL_BIN_DIR/.muho.XXXXXXXX")"
trap 'rm -f "$CLI_TMP"; rm -rf "$TMP_DIR"' EXIT INT TERM
cp "${TMP_DIR}/extract/muho" "$CLI_TMP"
chmod 0755 "$CLI_TMP"
mv -f "$CLI_TMP" "$INSTALL_BIN_DIR/muho"

if [ -d "${TMP_DIR}/extract/web-dist" ]; then
  rm -rf "${MUHO_HOME_DIR}/web-dist.new"
  cp -R "${TMP_DIR}/extract/web-dist" "${MUHO_HOME_DIR}/web-dist.new"
  rm -rf "${MUHO_HOME_DIR}/web-dist"
  mv "${MUHO_HOME_DIR}/web-dist.new" "${MUHO_HOME_DIR}/web-dist"
fi

echo ""
echo "Muho ${TAG} installed successfully!"
echo "  Binary:   ${INSTALL_BIN_DIR}/muho"
echo "  Web UI:   ${MUHO_HOME_DIR}/web-dist"
echo ""
configure_cli_path
echo "Start Muho Server:"
echo "  muho serve"
