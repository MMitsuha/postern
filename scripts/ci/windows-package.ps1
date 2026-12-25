$ErrorActionPreference = 'Stop'

function Invoke-Checked([string]$Command, [string[]]$Arguments) {
  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

Invoke-Checked 'npm.cmd' @('run', 'ci:install')
if ($env:GITLAB_CI -ne 'true') {
  Invoke-Checked 'npm.cmd' @('test')
  Invoke-Checked 'npm.cmd' @('run', 'build')
}

if (-not [string]::IsNullOrWhiteSpace($env:WIN_CSC_LINK)) {
  $env:CSC_LINK = $env:WIN_CSC_LINK
  $env:CSC_KEY_PASSWORD = $env:WIN_CSC_KEY_PASSWORD
} else {
  $env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
}

Invoke-Checked 'npx.cmd' @('electron-builder', '--win', 'nsis', 'portable', '--publish', 'never')

$setup = Get-ChildItem -Path release -Filter '*-setup-*.exe' | Select-Object -First 1
$portable = Get-ChildItem -Path release -Filter '*-portable-*.exe' | Select-Object -First 1
if ($null -eq $setup -or $null -eq $portable) {
  Write-Error '未生成 Windows 安装包或便携版。'
  exit 1
}

New-Item -ItemType Directory -Force -Path assets | Out-Null
Copy-Item $setup.FullName 'assets/Postern-windows-setup.exe' -Force
Copy-Item $portable.FullName 'assets/Postern-windows-portable.exe' -Force

$lines = foreach ($file in @('assets/Postern-windows-setup.exe', 'assets/Postern-windows-portable.exe')) {
  $hash = (Get-FileHash -Algorithm SHA256 -Path $file).Hash.ToLowerInvariant()
  "$hash  $(Split-Path -Leaf $file)"
}
$lines | Set-Content -Encoding ascii 'assets/SHA256SUMS-windows.txt'
