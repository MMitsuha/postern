#!/bin/bash
set -euo pipefail

case "$(uname -m)" in
  arm64) arch=arm64 ;;
  x86_64) arch=x64 ;;
  *) echo "Unsupported macOS architecture for Node.js" >&2; exit 1 ;;
esac

distribution="node-v${POSTERN_NODE_VERSION:?}-darwin-$arch"
base_url="https://nodejs.org/dist/v$POSTERN_NODE_VERSION"
archive="$distribution.tar.gz"
mkdir -p "$CI_PROJECT_DIR/.cache/ci-node"
install_dir=$(mktemp -d "$CI_PROJECT_DIR/.cache/ci-node/macos.XXXXXXXX")
cd "$install_dir"

curl -fsSL --retry 3 --output "$archive" "$base_url/$archive"
curl -fsSL --retry 3 --output SHASUMS256.txt "$base_url/SHASUMS256.txt"
awk -v archive="$archive" '$2 == archive { print }' SHASUMS256.txt | shasum -a 256 -c - >&2
tar -xzf "$archive"
rm "$archive" SHASUMS256.txt
printf '%s\n' "$install_dir/$distribution/bin"
