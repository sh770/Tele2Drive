$ErrorActionPreference = 'Stop'

function Get-Sha256Hex {
    param([string]$Path)
    $stream = [System.IO.File]::OpenRead($Path)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose(); $stream.Dispose() }
}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# טוענים את גרסאות הרכיבים ואת ערכי ה-Hash המקובעים במקור.
$repoRoot = Split-Path -Parent $PSScriptRoot
$manifestPath = Join-Path $repoRoot 'src/vendor-integrity.json'
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
$vendorDir = Join-Path $repoRoot 'vendor'
$tempDir = Join-Path $env:TEMP 'Tele2Drive-vendor-download'
$rcloneZip = Join-Path $tempDir 'rclone.zip'
$extractDir = Join-Path $tempDir 'rclone'
$rcloneExePath = Join-Path $vendorDir 'rclone.exe'
$winfspMsiPath = Join-Path $vendorDir 'winfsp.msi'

# בונים כתובות הורדה מתוך הגרסאות המאושרות.
$rcloneUrl = "https://github.com/rclone/rclone/releases/download/v$($manifest.rcloneVersion)/rclone-v$($manifest.rcloneVersion)-windows-amd64.zip"
$winfspUrl = "https://github.com/winfsp/winfsp/releases/download/$($manifest.winfspTag)/winfsp-$($manifest.winfspVersion).msi"

# יוצרים תיקיות עבודה נקיות.
New-Item -ItemType Directory -Path $vendorDir -Force | Out-Null
if (Test-Path $tempDir) { Remove-Item $tempDir -Recurse -Force }
New-Item -ItemType Directory -Path $tempDir -Force | Out-Null
New-Item -ItemType Directory -Path $extractDir -Force | Out-Null

# מורידים את חבילת rclone מהמקור הרשמי.
Write-Host "Downloading official rclone $($manifest.rcloneVersion)..."
Invoke-WebRequest -UseBasicParsing -Uri $rcloneUrl -OutFile $rcloneZip

# מאמתים את קובץ ה-ZIP לפני חילוץ או הרצה של תוכנו.
$actualZipHash = (Get-Sha256Hex -Path $rcloneZip)
if ($actualZipHash -ne $manifest.rcloneArchiveSha256) {
    throw "rclone archive SHA-256 mismatch. Expected $($manifest.rcloneArchiveSha256), received $actualZipHash."
}

# מחלצים רק לאחר שה-Hash של הארכיון אומת.
Expand-Archive -LiteralPath $rcloneZip -DestinationPath $extractDir -Force
$rcloneExe = Get-ChildItem -LiteralPath $extractDir -Filter 'rclone.exe' -File -Recurse | Select-Object -First 1
if (-not $rcloneExe) { throw 'rclone.exe was not found in the verified archive.' }
Copy-Item -LiteralPath $rcloneExe.FullName -Destination $rcloneExePath -Force

# מאמתים גם את קובץ ההפעלה שחולץ.
$actualRcloneHash = (Get-Sha256Hex -Path $rcloneExePath)
if ($actualRcloneHash -ne $manifest.rcloneSha256) {
    throw "rclone.exe SHA-256 mismatch. Expected $($manifest.rcloneSha256), received $actualRcloneHash."
}

# מורידים את מתקין WinFsp מה-Releases הרשמיים.
Write-Host "Downloading official WinFsp $($manifest.winfspVersion)..."
Invoke-WebRequest -UseBasicParsing -Uri $winfspUrl -OutFile $winfspMsiPath

# מאמתים את ה-MSI ואת זהות החותם לפני הכללתו במתקין.
$actualMsiHash = (Get-Sha256Hex -Path $winfspMsiPath)
if ($actualMsiHash -ne $manifest.winfspMsiSha256) {
    throw "WinFsp MSI SHA-256 mismatch. Expected $($manifest.winfspMsiSha256), received $actualMsiHash."
}
$winfspSignature = Get-AuthenticodeSignature -LiteralPath $winfspMsiPath
if ($winfspSignature.Status -ne 'Valid') { throw "WinFsp MSI signature is not valid: $($winfspSignature.Status)" }
if ($winfspSignature.SignerCertificate.Subject -notmatch [regex]::Escape($manifest.winfspSigner)) {
    throw "Unexpected WinFsp signer: $($winfspSignature.SignerCertificate.Subject)"
}

# מדווחים על מצב החתימות וה-Hashes שאומתו.
$rcloneSignature = Get-AuthenticodeSignature -LiteralPath $rcloneExePath
Write-Host "rclone.exe SHA-256: $actualRcloneHash"
Write-Host "rclone.exe Authenticode: $($rcloneSignature.Status)"
Write-Host "WinFsp MSI SHA-256: $actualMsiHash"
Write-Host "WinFsp MSI Authenticode: $($winfspSignature.Status)"
Write-Host "WinFsp MSI signer: $($winfspSignature.SignerCertificate.Subject)"

# חתימת rclone שאינה תקינה מצביעה על שינוי או פגיעה בקובץ.
if ($rcloneSignature.Status -notin @('Valid', 'NotSigned')) { throw "rclone.exe Authenticode verification failed: $($rcloneSignature.Status)" }

Write-Host 'PASS: official support binaries downloaded and verified against pinned hashes and signer.'
