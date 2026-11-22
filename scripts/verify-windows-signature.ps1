[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Path,
  [string]$CertificatePath
)

$ErrorActionPreference = 'Stop'
$signature = Get-AuthenticodeSignature -FilePath $Path
if ($null -eq $signature -or $null -eq $signature.SignerCertificate) {
  throw "No Authenticode signature found in $Path"
}

if ($CertificatePath) {
  if ($signature.Status -notin @('Valid', 'UnknownError')) {
    throw "The signed file is invalid: $($signature.Status)"
  }
  $root = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($CertificatePath)
  if ($signature.SignerCertificate.Thumbprint -ne $root.Thumbprint) {
    throw 'The file was signed by a different certificate.'
  }
  $chain = [System.Security.Cryptography.X509Certificates.X509Chain]::new()
  $chain.ChainPolicy.RevocationMode = [System.Security.Cryptography.X509Certificates.X509RevocationMode]::NoCheck
  $chain.ChainPolicy.TrustMode = [System.Security.Cryptography.X509Certificates.X509ChainTrustMode]::CustomRootTrust
  $chain.ChainPolicy.CustomTrustStore.Add($root) | Out-Null
  if (-not $chain.Build($signature.SignerCertificate)) {
    throw "The signature chain is invalid: $($chain.ChainStatus.StatusInformation -join '; ')"
  }
  Write-Output "PASS: Authenticode signature and isolated test-root chain verified. System trust status: $($signature.Status)"
} else {
  if ($signature.Status -ne [System.Management.Automation.SignatureStatus]::Valid) {
    throw "The production signature is not trusted: $($signature.Status)"
  }
  Write-Output 'PASS: Authenticode signature is valid and trusted by Windows.'
}
