#!/bin/bash
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"

npm run ci:install
if [ "${GITLAB_CI:-}" != true ]; then npm run build; fi
npx electron-builder --linux AppImage deb --publish never

appimage=$(find release -maxdepth 1 -type f -name '*.AppImage' | head -1)
deb=$(find release -maxdepth 1 -type f -name '*.deb' | head -1)
test -n "$appimage" || { echo "未生成 AppImage。" >&2; exit 1; }
test -n "$deb" || { echo "未生成 DEB。" >&2; exit 1; }

mkdir -p assets
cp "$appimage" assets/Postern-linux.AppImage
cp "$deb" assets/Postern-linux.deb
(cd assets && sha256sum Postern-linux.AppImage Postern-linux.deb >SHA256SUMS-linux.txt)
