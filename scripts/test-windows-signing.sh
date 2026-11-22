#!/bin/bash
# Local self-signed Authenticode demonstration for the cross-built Windows
# binaries. This verifies the PE signing pipeline only; it does not claim a
# Windows trust chain or native Windows execution.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
output="$root/release/test-signed/windows"
mkdir -p "$output"

for file in "$root/release/win-unpacked/Postern.exe" "$root/release/Postern-1.0.0-portable-x64.exe"; do
  [ -f "$file" ] || { echo "缺少 Windows 制品：$file" >&2; exit 1; }
done

image=${POSTERN_DEBIAN_IMAGE:-debian:bookworm}
docker run --rm --platform linux/amd64 \
  -v "$root:/work" -w /work \
  -e DEBIAN_FRONTEND=noninteractive \
  "$image" bash -c '
    set -e
    sed -i "s|deb.debian.org|mirrors.aliyun.com|g" /etc/apt/sources.list.d/debian.sources
    apt-get update >/dev/null
    apt-get install -y --no-install-recommends openssl osslsigncode ca-certificates >/dev/null
    work=$(mktemp -d)
    openssl req -x509 -newkey rsa:2048 -sha256 -nodes -days 2 \
      -keyout "$work/key.pem" -out "$work/cert.pem" \
      -subj "/CN=Postern Local Test/O=Postern Release Test" \
      -addext "basicConstraints=critical,CA:false" \
      -addext "keyUsage=critical,digitalSignature" \
      -addext "extendedKeyUsage=codeSigning" >/dev/null 2>&1
    for source in /work/release/win-unpacked/Postern.exe /work/release/Postern-1.0.0-portable-x64.exe; do
      name=$(basename "$source")
      target="/work/release/test-signed/windows/$name"
      osslsigncode sign -certs "$work/cert.pem" -key "$work/key.pem" -n "Postern Local Test" \
        -i "https://gitlab.lan/mitsuha/myssh" -h sha256 -in "$source" -out "$target" >/dev/null
      osslsigncode verify -in "$target" -CAfile "$work/cert.pem" >/dev/null
      echo "PASS: Authenticode self-signed signature verifies for $name"
    done
    chown -R '"$(id -u):$(id -g)"' /work/release/test-signed/windows
  '

echo "Self-signed Windows test artifacts: $output"
echo "注意：该证书仅用于本地签名流程验证，未建立 Windows 信任链，也未在原生 Windows 上执行。"
