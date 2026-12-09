#!/bin/bash
# Manual GitLab release job: signs a latest.json feed from the platform
# artifacts downloaded by `needs`. Requires POSTERN_UPDATE_PRIVATE_KEY (file
# variable) on a protected tag; POSTERN_UPDATE_URL is optional.
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"

: "${POSTERN_UPDATE_PRIVATE_KEY:?缺少 POSTERN_UPDATE_PRIVATE_KEY}"
: "${CI_COMMIT_TAG:?缺少 CI_COMMIT_TAG}"
: "${POSTERN_LINUX_TARGET:=linux-arm64}"
: "${POSTERN_MACOS_TARGET:=darwin-arm64}"
: "${POSTERN_WINDOWS_TARGET:=win32-x64}"

for file in assets/Postern-macos.dmg assets/Postern-windows-setup.exe assets/Postern-linux.AppImage; do
  test -f "$file" || { echo "缺少发布制品：$file" >&2; exit 1; }
done

mkdir -p release/update
args=(
  --version "${CI_COMMIT_TAG#v}"
  --out release/update
  --file "${POSTERN_MACOS_TARGET}=assets/Postern-macos.dmg"
  --file "${POSTERN_WINDOWS_TARGET}=assets/Postern-windows-setup.exe"
  --file "${POSTERN_LINUX_TARGET}=assets/Postern-linux.AppImage"
)
if [ -n "${POSTERN_UPDATE_URL:-}" ]; then
  args+=(--base-url "$POSTERN_UPDATE_URL")
fi
node scripts/make-update-manifest.mjs "${args[@]}"
