#!/bin/bash
set -euo pipefail

version=3.50.3
digest=2e33e549e2dc61593bad95296ca55da2bae072c2d84e9c010d80a982037364ce
sdk="$CI_PROJECT_DIR/.cache/flutter-sdk"
archive="flutter_linux_${version}-stable.tar.xz"
apt-get update -qq
apt-get install -y --no-install-recommends curl git unzip xz-utils libglu1-mesa libgtk-3-0
mkdir -p "$sdk"
# Cache the archive; verify it again before executing any SDK code.
if [ ! -f "$sdk/$archive" ]; then
  curl --fail --location --retry 3 --output "$archive.partial" \
    "$FLUTTER_STORAGE_BASE_URL/flutter_infra_release/releases/stable/linux/$archive"
  mv "$archive.partial" "$sdk/$archive"
fi
printf '%s  %s\n' "$digest" "$sdk/$archive" | sha256sum --check -
tar --no-same-owner -xJf "$sdk/$archive" -C "$sdk"
export PATH="$sdk/flutter/bin:$PATH"
# Mobile fixtures run the repository's Node SSH and sync server directly.
npm ci --omit=dev --ignore-scripts --no-fund --no-audit
cd mobile
flutter pub get --enforce-lockfile
flutter analyze --no-pub
flutter test --no-pub --reporter expanded
