#!/usr/bin/env sh
set -eu

REPO="${MUHO_UPDATE_REPO:-AjaxZhan/muho}"
INSTALL_BIN_DIR="${MUHO_INSTALL_BIN_DIR:-$HOME/.local/bin}"
MUHO_HOME_DIR="${MUHO_HOME:-$HOME/.muho}"
REQUESTED_VERSION="${MUHO_VERSION:-}"
INSTALL_MODE="${MUHO_INSTALL_DESKTOP:-0}"
OPEN_AFTER_INSTALL="0"

usage() {
  cat <<'EOF'
Muho Installer (macOS & Linux)

Usage:
  install.sh [options]

Options:
  --desktop          Install Muho Desktop App (macOS Muho.app / Linux AppImage) without browser quarantine
  --open             Launch Muho Desktop immediately after installation (macOS, with --desktop)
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
      mkdir -p "$INSTALL_BIN_DIR"
      SHIM_TARGET="${INSTALL_BIN_DIR}/muho"
      SHOULD_WRITE_SHIM="0"
      if [ ! -e "$SHIM_TARGET" ] || [ -L "$SHIM_TARGET" ]; then
        SHOULD_WRITE_SHIM="1"
      elif head -n 1 "$SHIM_TARGET" 2>/dev/null | grep -q '^#!/bin/sh$'; then
        SHOULD_WRITE_SHIM="1"
      fi
      if [ "$SHOULD_WRITE_SHIM" = "1" ]; then
        ESCAPED_SIDECAR="$(printf '%s' "$SIDECAR" | sed "s/'/'\\\\''/g")"
        SHIM_TMP="${INSTALL_BIN_DIR}/.muho.tmp.$$"
        printf '#!/bin/sh\nexec '\''%s'\'' "$@"\n' "$ESCAPED_SIDECAR" > "$SHIM_TMP"
        chmod 0755 "$SHIM_TMP"
        mv "$SHIM_TMP" "$SHIM_TARGET"
      fi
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

install -m 0755 "${TMP_DIR}/extract/muho" "${INSTALL_BIN_DIR}/muho"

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
case ":$PATH:" in
  *":${INSTALL_BIN_DIR}:"*) ;;
  *)
    echo "Add ${INSTALL_BIN_DIR} to your PATH:"
    echo "  export PATH=\"${INSTALL_BIN_DIR}:\$PATH\""
    echo ""
    ;;
esac
echo "Start Muho Server:"
echo "  muho serve"
