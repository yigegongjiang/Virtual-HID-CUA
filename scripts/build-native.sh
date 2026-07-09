#!/usr/bin/env bash
# Build the native artifacts as universal (arm64 + x86_64) Mach-O:
#   - libvhidio_cg.dylib : CoreGraphics shim for the Bun frontend
#   - vhidio-helper       : the resident root helper (C++ / KIRI client)
# Outputs to dist/. Used by build.ts and CI; safe to run directly on macOS.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/dist"
VERSION="${VHIDIO_VERSION:-$(jq -r .version "$ROOT/package.json" 2>/dev/null || echo 0.0.0-dev)}"
ARCHES="${VHIDIO_ARCHES:-arm64;x86_64}"
DEPLOY_MIN="13.0"

mkdir -p "$DIST"

arch_flags=()
IFS=';' read -ra A <<<"$ARCHES"
for a in "${A[@]}"; do arch_flags+=(-arch "$a"); done

echo "==> CG shim libvhidio_cg.dylib [$ARCHES]"
clang -O2 -dynamiclib "${arch_flags[@]}" \
  -mmacosx-version-min="$DEPLOY_MIN" \
  -framework ApplicationServices -framework Carbon \
  -install_name @rpath/libvhidio_cg.dylib \
  -o "$DIST/libvhidio_cg.dylib" \
  "$ROOT/native/cg_shim.c"

echo "==> Helper vhidio-helper [$ARCHES] version=$VERSION"
cmake -S "$ROOT/helper" -B "$ROOT/helper/build" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_OSX_ARCHITECTURES="$ARCHES" \
  -DVHIDIO_VERSION="$VERSION" >/dev/null
cmake --build "$ROOT/helper/build" -j
cp -f "$ROOT/helper/build/vhidio-helper" "$DIST/vhidio-helper"

echo "==> Native artifacts:"
file "$DIST/libvhidio_cg.dylib" "$DIST/vhidio-helper"
