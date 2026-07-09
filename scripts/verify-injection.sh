#!/usr/bin/env bash
# Human acceptance test for real HID injection — run as your normal user.
#
# Prereq: the root helper is running. Either:
#   sudo ./dist/vhidio-darwin-<arch> setup --helper ./dist/vhidio-helper   (persistent)
# or start it ad-hoc in another terminal:
#   sudo ./dist/vhidio-helper --foreground --socket /tmp/vhidio-helper.sock --allow-uid "$(id -u)"
#
# Then run THIS script and watch: the cursor should jump/drag and text should
# appear in whatever field you focus during the 4-second countdown.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
case "$(uname -m)" in x86_64) A=x64 ;; arm64) A=arm64 ;; *) echo "unsupported arch"; exit 1 ;; esac
CLI="$ROOT/dist/vhidio-darwin-$A"
[ -x "$CLI" ] || { echo "build first: bun run build"; exit 1; }

step() { printf '\n=== %s ===\n' "$*"; }

step "doctor (expect all checks ✓)"
"$CLI" doctor || { echo "doctor reported issues; fix them before injection works"; exit 1; }

step "Focus a text field (TextEdit, browser, etc.) — typing begins in 4s"
sleep 4

step "type"
"$CLI" type "hello vhidio "
step "key: select-all (cmd+a)"
"$CLI" key cmd a
step "key: arrows"
"$CLI" key right; "$CLI" key down
step "mouse: absolute move + click"
"$CLI" move 600 400; "$CLI" click
step "mouse: relative move"
"$CLI" move --rel 120 0
step "mouse: hardware absolute (Path A closed loop)"
"$CLI" move --hardware 900 300
step "mouse: scroll down"
"$CLI" scroll -4
step "mouse: drag (real motion; try over Finder/desktop to see selection)"
"$CLI" drag 400 400 760 560 --hardware

printf '\n=== done — all commands returned ok. Visually confirm the actions above. ===\n'
