#!/bin/bash
# GUI regression for a macOS runner with an active login session. This job is
# intentionally manual because the packaged test opens a real window and uses
# the runner's Keychain.
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"

npm run ci:install
npm run build
npm run sync:build
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dir --publish never

app=$(find release -maxdepth 3 -type d -name 'Postern.app' | head -1)
test -n "$app" || { echo "未生成 Postern.app。" >&2; exit 1; }
node scripts/test-packaged.mjs "$app/Contents/MacOS/Postern" --extended
