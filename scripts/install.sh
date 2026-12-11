#!/usr/bin/env sh
set -eu

REPO="${MUHO_UPDATE_REPO:-AjaxZhan/muho}"
INSTALL_BIN_DIR="${MUHO_INSTALL_BIN_DIR:-$HOME/.local/bin}"
MUHO_HOME_DIR="${MUHO_HOME:-$HOME/.muho}"
REQUESTED_VERSION="${MUHO_VERSION:-}"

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
ARCHIVE="muho-${VERSION}-${TARGET}.tar.gz"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT INT TERM

echo "Installing Muho ${TAG} (${TARGET}) from ${REPO}..."
curl -fsSL "${BASE_URL}/${ARCHIVE}" -o "${TMP_DIR}/${ARCHIVE}"
curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt"

EXPECTED_SHA="$(awk -v f="$ARCHIVE" '$2 == f || $2 == "*"f {print $1; exit}' "${TMP_DIR}/SHA256SUMS.txt")"
if [ -z "$EXPECTED_SHA" ]; then
  echo "Checksum entry for ${ARCHIVE} not found in SHA256SUMS.txt" >&2
  exit 1
fi

ACTUAL_SHA="$(sha256_file "${TMP_DIR}/${ARCHIVE}")"
if [ "$EXPECTED_SHA" != "$ACTUAL_SHA" ]; then
  echo "SHA-256 verification failed for ${ARCHIVE}!" >&2
  echo "  expected: ${EXPECTED_SHA}" >&2
  echo "  actual:   ${ACTUAL_SHA}" >&2
  exit 1
fi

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
echo "Start Muho Central Daemon:"
echo "  muho serve"
