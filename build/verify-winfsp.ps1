param(
    [Parameter(Mandatory = $true)]
    [string]$MsiPath
)

$ErrorActionPreference = 'Stop'

function Get-Sha256Hex {
    param([string]$Path)
    $stream = [System.IO.File]::OpenRead($Path)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose(); $stream.Dispose() }
}


# קוראים את נתוני האימות מתוך המניפסט שנארז עם התוכנה.
$manifestPath = Join-Path $PSScriptRoot 'vendor-integrity.json' # במתקין המניפסט נמצא לצד הסקריפט.
if (-not (Test-Path -LiteralPath $manifestPath)) { $manifestPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'src/vendor-integrity.json' } # בבדיקת פיתוח משתמשים במניפסט שבתיקיית המקור.
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json

# מוודאים שהקובץ קיים ושה-Hash שלו תואם לגרסה המאושרת.
if (-not (Test-Path -LiteralPath $MsiPath -PathType Leaf)) { throw 'WinFsp MSI file is missing.' }
$actualHash = (Get-Sha256Hex -Path $MsiPath)
if ($actualHash -ne $manifest.winfspMsiSha256) { throw 'WinFsp MSI SHA-256 verification failed.' }

# מאמתים את חתימת Authenticode ואת שם המפרסם.
$signature = Get-AuthenticodeSignature -LiteralPath $MsiPath
if ($signature.Status -ne 'Valid') { throw "WinFsp MSI signature is invalid: $($signature.Status)" }
if ($signature.SignerCertificate.Subject -notmatch [regex]::Escape($manifest.winfspSigner)) {
    throw 'WinFsp MSI signer does not match the trusted publisher.'
}

Write-Host 'PASS: WinFsp installer integrity and publisher verified.'
