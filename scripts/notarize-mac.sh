#!/bin/bash
# Production macOS release path. Requires a Developer ID Application
# certificate and Apple notarization credentials from a protected secret store.
# This script refuses to run without every required secret.
set -euo pipefail

: "${CSC_LINK:?设置 CSC_LINK（Developer ID Application .p12 路径或 base64）}"
: "${CSC_KEY_PASSWORD:?设置 CSC_KEY_PASSWORD（.p12 口令）}"
: "${APPLE_ID:?设置 APPLE_ID}"
: "${APPLE_APP_SPECIFIC_PASSWORD:?设置 APPLE_APP_SPECIFIC_PASSWORD}"
: "${APPLE_TEAM_ID:?设置 APPLE_TEAM_ID}"

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

npm run build
npx electron-builder --mac dmg zip --publish never

dmg=$(ls -t release/Postern-*.dmg | head -1)
test -n "$dmg" || { echo "未找到 DMG。" >&2; exit 1; }

echo "==> Submitting $dmg for notarization"
xcrun notarytool submit "$dmg" \
  --apple-id "$APPLE_ID" \
  --password "$APPLE_APP_SPECIFIC_PASSWORD" \
  --team-id "$APPLE_TEAM_ID" \
  --wait
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
spctl --assess --type open --context context:primary-signature -vv "$dmg"
shasum -a 256 "$dmg" | tee "$dmg.sha256"

echo "==> Notarized artifact: $dmg"
