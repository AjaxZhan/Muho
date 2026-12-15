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

ABIS_CSV="${MUHO_ANDROID_ABIS:-arm64-v8a,x86_64}"
IFS=',' read -r -a RAW_ABIS <<< "$ABIS_CSV"
ABIS=()
TARGET_ARGS=()
for abi in "${RAW_ABIS[@]}"; do
  abi_trimmed="$(echo "$abi" | tr -d '[:space:]')"
  if [[ -n "$abi_trimmed" ]]; then
    ABIS+=("$abi_trimmed")
    TARGET_ARGS+=(-t "$abi_trimmed")
  fi
done

if [[ "${#ABIS[@]}" -eq 0 ]]; then
  echo "[muho-mobile] ERROR: MUHO_ANDROID_ABIS must specify at least one ABI (e.g. arm64-v8a)" >&2
  exit 1
fi

rm -rf "$JNI_DIR"
mkdir -p "$JNI_DIR"
cd "$RUST_DIR"

echo "[muho-mobile] Building libmuho_mobile_ffi.so ($PROFILE) for ${ABIS[*]}..."
cargo ndk \
  "${TARGET_ARGS[@]}" \
  -o "$JNI_DIR" \
  build $CARGO_FLAG

echo "[muho-mobile] Done. Generated native libraries:"
for abi in "${ABIS[@]}"; do
  ls -lh "$JNI_DIR/$abi/libmuho_mobile_ffi.so"
done
