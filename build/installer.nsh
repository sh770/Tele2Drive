; מתקין את WinFsp יחד עם Tele2Drive (נדרש כדי שהכונן יקבל קבצים בגודל העולה על 50MB).
; הרכיב מותקן רק אם אינו קיים. Windows תבקש הרשאת מנהל להתקנת WinFsp.
!macro customInstall
  IfFileExists "$PROGRAMFILES32\WinFsp\bin\winfsp-x64.dll" teledisco_winfsp_ok 0
  IfFileExists "$PROGRAMFILES64\WinFsp\bin\winfsp-x64.dll" teledisco_winfsp_ok 0
  IfFileExists "$INSTDIR\resources\vendor\winfsp.msi" 0 teledisco_winfsp_ok
    DetailPrint "מתקין את WinFsp (רכיב הכונן)..."
    ExecWait '"$SYSDIR\msiexec.exe" /i "$INSTDIR\resources\vendor\winfsp.msi" /passive /norestart' $0
    DetailPrint "WinFsp: קוד יציאה $0"
  teledisco_winfsp_ok:
!macroend
