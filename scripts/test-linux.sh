#!/bin/sh
# Runs the packaged Linux app's smoke, motion and feature suites inside a
# Debian container with Xvfb and a session Secret Service. Intended for
# verifying a Linux build produced by electron-builder on the host.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
case "$(uname -m)" in
  arm64|aarch64) default_platform=linux/arm64 ;;
  x86_64|amd64) default_platform=linux/amd64 ;;
  *) default_platform=linux/arm64 ;;
esac
platform=${POSTERN_LINUX_PLATFORM:-$default_platform}
executable=${1:-release/linux-arm64-unpacked/postern}

case "$executable" in
  /*) absolute=$executable ;;
  *) absolute=$root/$executable ;;
esac

if [ ! -x "$absolute" ]; then
  echo "找不到可执行的 Linux 包：$absolute" >&2
  echo "先运行：npx electron-builder --linux dir --arm64" >&2
  exit 1
fi

relative=${absolute#"$root"/}
if [ "$relative" = "$absolute" ]; then
  echo "Linux 包必须位于仓库目录内，以便挂载到测试容器。" >&2
  exit 1
fi

image=postern-linux-test
node_image=${POSTERN_NODE_IMAGE:-node:24-bookworm}
docker build --platform "$platform" \
  --build-arg "NODE_IMAGE=$node_image" \
  --build-arg "UID=$(id -u)" --build-arg "GID=$(id -g)" \
  -t "$image" -f "$root/scripts/linux-test.Dockerfile" "$root/scripts"

docker run --rm --platform "$platform" \
  -v "$root:/work" -w /work \
  -e "POSTERN_TEST_EXE=/work/$relative" \
  -e POSTERN_TEST_NO_SANDBOX=1 \
  -e "POSTERN_TEST_ARGS=${POSTERN_TEST_ARGS:---password-store=gnome-libsecret}" \
  -e XDG_CURRENT_DESKTOP=GNOME \
  -e XDG_SESSION_TYPE=x11 \
  -e XDG_SESSION_DESKTOP=gnome \
  -e NO_AT_BRIDGE=1 \
  "$image" \
  dbus-run-session -- bash -c '
    mkdir -p "$HOME"
    eval "$(printf "postern-linux-test" | gnome-keyring-daemon --unlock --components=secrets 2>/dev/null)" || true
    xvfb-run -a -s "-screen 0 1600x1000x24" node scripts/test-packaged.mjs "$POSTERN_TEST_EXE"
  '
