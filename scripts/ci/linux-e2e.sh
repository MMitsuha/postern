#!/bin/bash
# Headless Linux desktop regression. Requires the GUI libraries, Xvfb, D-Bus
# and gnome-keyring packages from setup-linux-e2e.sh.
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"

npm run ci:install
if [ "${GITLAB_CI:-}" != true ]; then
  npm run build
  npm run sync:build
fi
npx electron-builder --linux dir --publish never

executable=$(find "$root/release" -maxdepth 2 -type f -name postern | head -1)
test -n "$executable" || { echo "未找到 Linux 可执行文件。" >&2; exit 1; }

export POSTERN_TEST_EXE="$executable"
export POSTERN_TEST_NO_SANDBOX=1
export POSTERN_TEST_ARGS="--password-store=gnome-libsecret"
export XDG_CURRENT_DESKTOP=GNOME
export XDG_SESSION_TYPE=x11
export XDG_SESSION_DESKTOP=gnome
export NO_AT_BRIDGE=1
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/tmp/postern-ci-runtime}"
mkdir -p "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"

dbus-run-session -- bash -c '
  mkdir -p "$HOME"
  eval "$(printf "postern-ci-keyring" | gnome-keyring-daemon --unlock --components=secrets 2>/dev/null)" || true
  xvfb-run -a -s "-screen 0 1600x1000x24" node scripts/test-packaged.mjs "$POSTERN_TEST_EXE" --extended
'
