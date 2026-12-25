#!/bin/bash
# Builds macOS DMG/ZIP, signs with a Developer ID when MAC_CSC_LINK is present,
# and notarizes/staples the DMG when all Apple credentials are provided.
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"

npm run ci:install
if [ "${GITLAB_CI:-}" != true ]; then
  npm test
  npm run build
fi

if [ -n "${MAC_CSC_LINK:-}" ]; then
  export CSC_LINK="$MAC_CSC_LINK"
  export CSC_KEY_PASSWORD="${MAC_CSC_KEY_PASSWORD:-}"
else
  export CSC_IDENTITY_AUTO_DISCOVERY=false
fi

# electron-builder auto-notarizes only when every Apple credential is present.
if [ -z "${MAC_CSC_LINK:-}" ] || [ -z "${APPLE_ID:-}" ] || [ -z "${APPLE_APP_SPECIFIC_PASSWORD:-}" ] || [ -z "${APPLE_TEAM_ID:-}" ]; then
  unset APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID
fi

npx electron-builder --mac dmg zip --publish never

if [ -n "${APPLE_ID:-}" ] && [ -n "${MAC_CSC_LINK:-}" ]; then
  : "${APPLE_APP_SPECIFIC_PASSWORD:?设置受保护的 APPLE_APP_SPECIFIC_PASSWORD}"
  : "${APPLE_TEAM_ID:?设置受保护的 APPLE_TEAM_ID}"
  dmg=$(find release -maxdepth 1 -type f -name '*.dmg' | head -1)
  test -n "$dmg" || { echo "未生成 DMG。" >&2; exit 1; }
  xcrun notarytool submit "$dmg" \
    --apple-id "$APPLE_ID" \
    --password "$APPLE_APP_SPECIFIC_PASSWORD" \
    --team-id "$APPLE_TEAM_ID" \
    --wait
  xcrun stapler staple "$dmg"
  xcrun stapler validate "$dmg"
  spctl --assess --type open --context context:primary-signature -vv "$dmg"
fi

dmg=$(find release -maxdepth 1 -type f -name '*.dmg' | head -1)
zip=$(find release -maxdepth 1 -type f -name '*.zip' | head -1)
test -n "$dmg" || { echo "未生成 DMG。" >&2; exit 1; }
test -n "$zip" || { echo "未生成 ZIP。" >&2; exit 1; }

mkdir -p assets
cp "$dmg" assets/Postern-macos.dmg
cp "$zip" assets/Postern-macos.zip
(cd assets && shasum -a 256 Postern-macos.dmg Postern-macos.zip >SHA256SUMS-macos.txt)
