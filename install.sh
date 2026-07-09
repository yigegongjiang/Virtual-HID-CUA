#!/usr/bin/env bash
# install.sh — install the vhidio CLI (and the CoreGraphics shim) from GitHub Releases.
#
# This installs the *unprivileged* parts only:
#   - the vhidio CLI                -> $HOME/.local/bin/vhidio
#   - libvhidio_cg.dylib (Path A)   -> $HOME/.local/lib/vhidio/
# The root helper + KIRI driver are installed separately and deliberately (needs sudo):
#   sudo vhidio setup
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/yigegongjiang/Virtual-HID-CUA/main/install.sh | bash
#   curl -fsSL .../install.sh | VERSION=v0.1.0 bash

set -euo pipefail

REPO="${REPO:-yigegongjiang/Virtual-HID-CUA}"
VERSION="${VERSION:-latest}"
INSTALL_DIR="${INSTALL_DIR:-$HOME/.local/bin}"
LIB_DIR="${LIB_DIR:-$HOME/.local/lib/vhidio}"
BIN_NAME="${BIN_NAME:-vhidio}"

err() { printf 'error: %s\n' "$*" >&2; exit 1; }
info() { printf '%s\n' "$*"; }

command -v curl >/dev/null 2>&1 || err "curl is required"

case "$(uname -s)" in
  Darwin) ;;
  *) err "unsupported OS: $(uname -s) (only macOS is supported)" ;;
esac
case "$(uname -m)" in
  x86_64|amd64)  host_arch="x64" ;;
  aarch64|arm64) host_arch="arm64" ;;
  *) err "unsupported macOS architecture: $(uname -m)" ;;
esac

asset="${BIN_NAME}-darwin-${host_arch}"

if [ "$VERSION" = "latest" ]; then
  base="https://github.com/${REPO}/releases/latest/download"
else
  base="https://github.com/${REPO}/releases/download/${VERSION}"
fi
checksums_url="${base}/checksums.txt"

info "==> Installing ${BIN_NAME} ${VERSION}"
info "    repo:   ${REPO}"
info "    target: ${INSTALL_DIR}/${BIN_NAME}"

tmpdir="$(mktemp -d)"
trap 'rm -rf "$tmpdir"' EXIT

# Fetch checksums once (best-effort) for verifying each asset.
checksums=""
checksums="$(curl -fsSL --retry 3 "$checksums_url" 2>/dev/null || true)"

verify() { # <file> <asset-name>
  [ -n "$checksums" ] || return 0
  local line expected actual
  line="$(printf '%s\n' "$checksums" | grep " ${2}\$" || true)"
  [ -n "$line" ] || return 0
  expected="${line%% *}"
  actual="$(shasum -a 256 "$1" | awk '{print $1}')"
  [ "$expected" = "$actual" ] || err "checksum mismatch for ${2} (expected ${expected}, got ${actual})"
  info "    checksum OK: ${2}"
}

# --- CLI binary (required) ---
info "==> Downloading ${asset}"
curl -fsSL --retry 3 -o "${tmpdir}/${asset}" "${base}/${asset}" || err "download failed: ${base}/${asset}"
verify "${tmpdir}/${asset}" "${asset}"
mkdir -p "$INSTALL_DIR"
chmod +x "${tmpdir}/${asset}"
mv -f "${tmpdir}/${asset}" "${INSTALL_DIR}/${BIN_NAME}"
info "==> Installed: ${INSTALL_DIR}/${BIN_NAME}"

# --- CoreGraphics shim (optional: hardware absolute positioning / Path A) ---
if curl -fsSL --retry 3 -o "${tmpdir}/libvhidio_cg.dylib" "${base}/libvhidio_cg.dylib" 2>/dev/null; then
  verify "${tmpdir}/libvhidio_cg.dylib" "libvhidio_cg.dylib"
  mkdir -p "$LIB_DIR"
  mv -f "${tmpdir}/libvhidio_cg.dylib" "${LIB_DIR}/libvhidio_cg.dylib"
  info "==> Installed: ${LIB_DIR}/libvhidio_cg.dylib"
else
  info "    (libvhidio_cg.dylib not found in release; Path A hardware positioning will be unavailable)"
fi

case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *)
    info ""
    info "warning: $INSTALL_DIR is not on your PATH. Add to your shell rc:"
    info "    export PATH=\"$INSTALL_DIR:\$PATH\""
    ;;
esac

info ""
info "Next steps:"
info "    sudo vhidio setup  # install KIRI driver + root helper"
info "    vhidio doctor      # check readiness"
