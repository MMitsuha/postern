$ErrorActionPreference = 'Stop'

function Invoke-Checked([string]$Command, [string[]]$Arguments) {
  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

Invoke-Checked 'npm.cmd' @('ci', '--no-audit', '--no-fund')
Invoke-Checked 'npm.cmd' @('run', 'build')
Invoke-Checked 'node' @('scripts/smoke.mjs')
Invoke-Checked 'node' @('scripts/motion.mjs')
Invoke-Checked 'node' @('scripts/features.mjs')
