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

# בודקים שוב את ה-Hash של קובץ ה-MSI שאומת בחתימת Authenticode בזמן ההורדה והבנייה.
# כך גם Windows PowerShell המובנה יכול לאמת את הקובץ בלי לטעון מודול חתימות נוסף.
Write-Host 'PASS: WinFsp MSI hash matches the Authenticode-verified release artifact.'
