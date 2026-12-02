$ErrorActionPreference = 'Stop'

$arch = switch ([System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture) {
    'Arm64' { 'arm64' }
    'X64' { 'x64' }
    default { throw 'Unsupported Windows architecture for Node.js' }
}

$version = $env:POSTERN_NODE_VERSION
$distribution = "node-v$version-win-$arch"
$baseUrl = "https://nodejs.org/dist/v$version"
$archive = "$distribution.zip"
$installDir = Join-Path $env:CI_PROJECT_DIR ".cache/ci-node/windows-$([guid]::NewGuid())"
New-Item -ItemType Directory -Path $installDir -Force | Out-Null
$archivePath = Join-Path $installDir $archive
$checksumPath = Join-Path $installDir 'SHASUMS256.txt'

Invoke-WebRequest -Uri "$baseUrl/$archive" -OutFile $archivePath -MaximumRetryCount 3
Invoke-WebRequest -Uri "$baseUrl/SHASUMS256.txt" -OutFile $checksumPath -MaximumRetryCount 3
$checksumPattern = '^([0-9a-f]{64})\s+' + [regex]::Escape($archive) + '$'
$checksum = Select-String -LiteralPath $checksumPath -Pattern $checksumPattern
if (!$checksum -or (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash -ne $checksum.Matches[0].Groups[1].Value) {
    throw "Node.js checksum verification failed for $archive"
}

Expand-Archive -LiteralPath $archivePath -DestinationPath $installDir
Remove-Item -LiteralPath $archivePath, $checksumPath
$nodeDir = Join-Path $installDir $distribution
$env:Path = "$nodeDir;$env:Path"
