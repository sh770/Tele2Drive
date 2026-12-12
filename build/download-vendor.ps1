$ErrorActionPreference = 'Stop'

# נתיבי העבודה של הורדת רכיבי התמיכה.
$repoRoot = Split-Path -Parent $PSScriptRoot
$vendorDir = Join-Path $repoRoot 'vendor'
$tempDir = Join-Path $env:TEMP 'Tele2Drive-vendor-download'
$rcloneZip = Join-Path $tempDir 'rclone-v1.76.1-windows-amd64.zip'
$winfspMsi = Join-Path $vendorDir 'winfsp.msi'
$extractDir = Join-Path $tempDir 'rclone'

# גרסאות וחתימות SHA-256 שנלקחו ממטא-נתוני ה-Releases הרשמיים ב-GitHub.
$rcloneUrl = 'https://github.com/rclone/rclone/releases/download/v1.76.1/rclone-v1.76.1-windows-amd64.zip'
$rcloneZipSha256 = 'dd427474e0cdb8bf1461c742340c893f153ec7bede92e5c1c80659248ec1dfa8'
$winfspUrl = 'https://github.com/winfsp/winfsp/releases/download/v2.2/winfsp-2.2.26323.msi'
$winfspSha256 = '36ce01f9eedbbe6842b7fb4bedc79d7d4f71983e8aceb6877b46a07b331c7e19'

# יוצרים תיקיות עבודה נקיות.
New-Item -ItemType Directory -Path $vendorDir -Force | Out-Null
if (Test-Path $tempDir) { Remove-Item $tempDir -Recurse -Force }
New-Item -ItemType Directory -Path $tempDir -Force | Out-Null
New-Item -ItemType Directory -Path $extractDir -Force | Out-Null

# מורידים את חבילת rclone מהמקור הרשמי.
Write-Host 'Downloading official rclone 1.76.1...'
Invoke-WebRequest -Uri $rcloneUrl -OutFile $rcloneZip

# מאמתים את קובץ ה-ZIP לפני חילוץ או הרצה של תוכנו.
$actualZipHash = (Get-FileHash -LiteralPath $rcloneZip -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualZipHash -ne $rcloneZipSha256) {
    throw "rclone archive SHA-256 mismatch. Expected $rcloneZipSha256, received $actualZipHash."
}

# מחלצים רק לאחר שה-Hash של הארכיון אומת.
Expand-Archive -LiteralPath $rcloneZip -DestinationPath $extractDir -Force
$rcloneExe = Get-ChildItem -LiteralPath $extractDir -Filter 'rclone.exe' -File -Recurse | Select-Object -First 1
if (-not $rcloneExe) { throw 'rclone.exe was not found in the verified archive.' }
Copy-Item -LiteralPath $rcloneExe.FullName -Destination (Join-Path $vendorDir 'rclone.exe') -Force

# מורידים את מתקין WinFsp מה-Releases הרשמיים.
Write-Host 'Downloading official WinFsp 2.2...'
Invoke-WebRequest -Uri $winfspUrl -OutFile $winfspMsi

# מאמתים את ה-MSI לפני שהוא נכלל במתקין של Tele2Drive.
$actualMsiHash = (Get-FileHash -LiteralPath $winfspMsi -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualMsiHash -ne $winfspSha256) {
    throw "WinFsp MSI SHA-256 mismatch. Expected $winfspSha256, received $actualMsiHash."
}

# בודקים גם חתימת Authenticode אם קיימת, ומדווחים את זהות החותם.
$rcloneSignature = Get-AuthenticodeSignature -LiteralPath (Join-Path $vendorDir 'rclone.exe')
$winfspSignature = Get-AuthenticodeSignature -LiteralPath $winfspMsi
Write-Host "rclone.exe SHA-256: $((Get-FileHash -LiteralPath (Join-Path $vendorDir 'rclone.exe') -Algorithm SHA256).Hash.ToLowerInvariant())"
Write-Host "rclone.exe Authenticode: $($rcloneSignature.Status)"
if ($rcloneSignature.SignerCertificate) { Write-Host "rclone.exe signer: $($rcloneSignature.SignerCertificate.Subject)" }
Write-Host "WinFsp MSI SHA-256: $actualMsiHash"
Write-Host "WinFsp MSI Authenticode: $($winfspSignature.Status)"
if ($winfspSignature.SignerCertificate) { Write-Host "WinFsp MSI signer: $($winfspSignature.SignerCertificate.Subject)" }

# חתימה קיימת שאינה תקינה היא סיבה לעצור; קובץ ללא חתימה נשען על ה-Hash הרשמי המקובע.
if ($rcloneSignature.Status -notin @('Valid', 'NotSigned')) { throw "rclone.exe Authenticode verification failed: $($rcloneSignature.Status)" }
if ($winfspSignature.Status -notin @('Valid', 'NotSigned')) { throw "WinFsp MSI Authenticode verification failed: $($winfspSignature.Status)" }

Write-Host 'PASS: official support binaries downloaded and their pinned SHA-256 hashes verified.'
