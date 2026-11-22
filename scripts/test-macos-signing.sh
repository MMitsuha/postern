#!/bin/bash
# Verifies the macOS hardened-runtime signing pipeline with an ephemeral,
# self-signed code-signing identity. This proves everything except the
# production Developer ID identity and Apple notarization credentials.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/postern-signing.XXXXXX")
password="postern-local-signing-$$"
keychain="$work/postern-test.keychain-db"
output="$root/release/test-signed"

cleanup() {
  set +e
  if [ -f "$work/original-default.txt" ]; then
    security default-keychain -d user -s "$(cat "$work/original-default.txt")" >/dev/null 2>&1
  fi
  if [ -f "$work/original-keychains.txt" ]; then
    original=()
    while IFS= read -r chain; do original+=("$chain"); done <"$work/original-keychains.txt"
    security list-keychains -d user -s "${original[@]}" >/dev/null 2>&1
  fi
  security delete-keychain "$keychain" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

cd "$root"
rm -rf "$output/mac-arm64" "$output/Postern-1.0.0-arm64-signed-test.dmg"
mkdir -p "$work"
security list-keychains -d user | sed 's/^[[:space:]]*//; s/"//g' >"$work/original-keychains.txt"
security default-keychain -d user | sed 's/^[[:space:]]*//; s/"//g' >"$work/original-default.txt"

echo "==> Building the unsigned app"
CSC_IDENTITY_AUTO_DISCOVERY=false \
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/ \
npx electron-builder --mac dir --arm64 --publish never \
  -c.directories.output="$output" >"$work/build.log" 2>&1 || {
    tail -40 "$work/build.log"
    exit 1
  }

app="$output/mac-arm64/Postern.app"
test -d "$app" || { echo "未生成应用：$app" >&2; exit 1; }

echo "==> Creating an ephemeral self-signed code-signing identity"
openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 2 \
  -keyout "$work/key.pem" -out "$work/cert.pem" \
  -subj "/CN=Postern Local Test/O=Postern Release Test" \
  -addext "basicConstraints=critical,CA:false" \
  -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=codeSigning" >/dev/null 2>&1
openssl pkcs12 -export -inkey "$work/key.pem" -in "$work/cert.pem" \
  -name "Postern Local Test" -out "$work/cert.p12" -passout "pass:$password" \
  -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 >/dev/null 2>&1
security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$work/cert.p12" -k "$keychain" -P "$password" \
  -T /usr/bin/codesign -T /usr/bin/productbuild >/dev/null
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null 2>&1
identity=$(security find-identity -p codesigning "$keychain" | sed -n 's/.*) \([0-9A-F][0-9A-F]*\) ".*/\1/p' | head -1)
test -n "$identity" || { echo "无法创建本地签名身份。" >&2; exit 1; }

echo "==> Signing with hardened runtime and entitlements"
original=()
while IFS= read -r chain; do original+=("$chain"); done <"$work/original-keychains.txt"
security list-keychains -d user -s "$keychain" "${original[@]}"
codesign --force --deep --options runtime \
  --entitlements build/entitlements.mac.plist \
  --sign "$identity" --keychain "$keychain" "$app" >"$work/sign.log" 2>&1 || {
    tail -40 "$work/sign.log"
    exit 1
  }
dmg_source="$root/release/Postern-1.0.0-arm64.dmg"
if [ -f "$dmg_source" ]; then
  cp "$dmg_source" "$output/Postern-1.0.0-arm64-signed-test.dmg"
  codesign --force --sign "$identity" --keychain "$keychain" \
    "$output/Postern-1.0.0-arm64-signed-test.dmg" >/dev/null 2>&1
  codesign --verify --verbose=2 "$output/Postern-1.0.0-arm64-signed-test.dmg"
fi
security list-keychains -d user -s "${original[@]}"

echo "==> Verifying signature and hardened runtime"
codesign --verify --deep --strict --verbose=2 "$app"
signature=$(codesign -dv --verbose=4 "$app" 2>&1)
if ! printf '%s\n' "$signature" | grep -q "flags=0x10000"; then
  echo "未启用 hardened runtime。" >&2
  exit 1
fi
printf '%s\n' "$signature" | grep -E "Identifier=|Authority=|Runtime Version=|flags=" | sed 's/^/    /'
entitlements=$(codesign -d --entitlements :- "$app" 2>/dev/null || true)
printf '%s\n' "$entitlements" | grep -E "allow-jit|allow-unsigned|disable-library" | sed 's/^/    /' || true

echo "==> Running the packaged regressions against the signed app"
# A fresh default keychain avoids the existing login-keychain ACL entry that is
# bound to the unsigned build's cdhash. The temporary keychain is deleted below.
security default-keychain -d user -s "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" "${original[@]}"
security unlock-keychain -p "$password" "$keychain" >/dev/null 2>&1 || true
sleep 2
node scripts/test-packaged.mjs "$app/Contents/MacOS/Postern"

echo "==> Gatekeeper assessment (self-signed certificate is expected to be rejected)"
if spctl --assess --type execute -vv "$app" 2>&1; then
  echo "注意：本机信任了该临时证书，因此 Gatekeeper 接受了应用。" >&2
else
  echo "OK: Gatekeeper 按预期拒绝未受信任的自签证书；生产环境需要 Developer ID 与公证。"
fi

echo "==> Signed test artifact: $app"
