#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MOBILE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
RUST_DIR="$MOBILE_DIR/rust"
JNI_DIR="$MOBILE_DIR/android/app/src/main/jniLibs"

PROFILE="${1:-debug}"
if [[ "$PROFILE" == "release" ]]; then
  CARGO_FLAG="--release"
else
  CARGO_FLAG=""
fi

mkdir -p "$JNI_DIR"
cd "$RUST_DIR"

echo "[muho-mobile] Building libmuho_mobile_ffi.so ($PROFILE) for arm64-v8a and x86_64..."
cargo ndk \
  -t arm64-v8a \
  -t x86_64 \
  -o "$JNI_DIR" \
  build $CARGO_FLAG

echo "[muho-mobile] Done. Generated native libraries:"
ls -lh "$JNI_DIR"/arm64-v8a/libmuho_mobile_ffi.so "$JNI_DIR"/x86_64/libmuho_mobile_ffi.so
