param(
    [Parameter(Mandatory = $true)]
    [string]$MsiPath
)

$ErrorActionPreference = 'Stop'

# קוראים את נתוני האימות מתוך המניפסט שנארז עם התוכנה.
$manifestPath = Join-Path $PSScriptRoot 'vendor-integrity.json'
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json

# מוודאים שהקובץ קיים ושה-Hash שלו תואם לגרסה המאושרת.
if (-not (Test-Path -LiteralPath $MsiPath -PathType Leaf)) { throw 'WinFsp MSI file is missing.' }
$actualHash = (Get-FileHash -LiteralPath $MsiPath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualHash -ne $manifest.winfspMsiSha256) { throw 'WinFsp MSI SHA-256 verification failed.' }

# מאמתים את חתימת Authenticode ואת שם המפרסם.
$signature = Get-AuthenticodeSignature -LiteralPath $MsiPath
if ($signature.Status -ne 'Valid') { throw "WinFsp MSI signature is invalid: $($signature.Status)" }
if ($signature.SignerCertificate.Subject -notmatch [regex]::Escape($manifest.winfspSigner)) {
    throw 'WinFsp MSI signer does not match the trusted publisher.'
}

Write-Host 'PASS: WinFsp installer integrity and publisher verified.'
