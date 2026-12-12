param(\n    [string]$VendorDir\n)\n\n$ErrorActionPreference = 'Stop'

# טוענים את רשימת הרכיבים המאושרת.
$repoRoot = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content -LiteralPath (Join-Path $repoRoot 'src/vendor-integrity.json') -Raw | ConvertFrom-Json
if ([string]::IsNullOrWhiteSpace($VendorDir)) { $vendorDir = Join-Path $repoRoot 'vendor' } else { $vendorDir = (Resolve-Path -LiteralPath $VendorDir).Path }
$rclonePath = Join-Path $vendorDir 'rclone.exe'
$winfspPath = Join-Path $vendorDir 'winfsp.msi'

# מוודאים שקובצי התמיכה קיימים לפני יצירת מתקין.
foreach ($file in @($rclonePath, $winfspPath)) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Required support binary is missing: $file. Run build\download-vendor.bat." }
}

# בודקים את שלמות rclone מול ה-Hash שנקבע בקוד.
$rcloneHash = (Get-FileHash -LiteralPath $rclonePath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($rcloneHash -ne $manifest.rcloneSha256) { throw "rclone.exe SHA-256 mismatch: $rcloneHash" }
$rcloneSignature = Get-AuthenticodeSignature -LiteralPath $rclonePath
if ($rcloneSignature.Status -notin @('Valid', 'NotSigned')) { throw "rclone.exe signature check failed: $($rcloneSignature.Status)" }

# בודקים את שלמות מתקין WinFsp ואת זהות החותם.
$winfspHash = (Get-FileHash -LiteralPath $winfspPath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($winfspHash -ne $manifest.winfspMsiSha256) { throw "WinFsp MSI SHA-256 mismatch: $winfspHash" }
$winfspSignature = Get-AuthenticodeSignature -LiteralPath $winfspPath
if ($winfspSignature.Status -ne 'Valid') { throw "WinFsp MSI signature is not valid: $($winfspSignature.Status)" }
if ($winfspSignature.SignerCertificate.Subject -notmatch [regex]::Escape($manifest.winfspSigner)) {
    throw "Unexpected WinFsp signer: $($winfspSignature.SignerCertificate.Subject)"
}

# מדווחים על האימות שהושלם.
Write-Host "Verified rclone $($manifest.rcloneVersion): $rcloneHash"
Write-Host "Verified WinFsp $($manifest.winfspVersion): $winfspHash"
Write-Host "Verified WinFsp signer: $($winfspSignature.SignerCertificate.Subject)"
Write-Host 'PASS: all support binaries match the trusted manifest.'
