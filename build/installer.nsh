; מתקין את WinFsp יחד עם Tele2Drive (נדרש כדי שהכונן יתמוך בקבצים גדולים).
; הרכיב מותקן רק אם אינו קיים. לפני ההתקנה מאמתים Hash וחתימת Authenticode.
!macro customInstall
  IfFileExists "$PROGRAMFILES32\WinFsp\bin\winfsp-x64.dll" teledisco_winfsp_ok 0
  IfFileExists "$PROGRAMFILES64\WinFsp\bin\winfsp-x64.dll" teledisco_winfsp_ok 0
  IfFileExists "$INSTDIR\resources\vendor\winfsp.msi" 0 teledisco_winfsp_missing

  DetailPrint "מאמת את חבילת WinFsp..."
  ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\vendor\verify-winfsp.ps1" "$INSTDIR\resources\vendor\winfsp.msi"' $0
  IntCmp $0 0 teledisco_winfsp_verified
    MessageBox MB_ICONSTOP "אימות חבילת WinFsp נכשל. ההתקנה נעצרה כדי למנוע התקנת רכיב ששונה או אינו חתום כראוי."
    Abort

  teledisco_winfsp_verified:
    DetailPrint "מתקין את WinFsp..."
    ExecWait '"$SYSDIR\msiexec.exe" /i "$INSTDIR\resources\vendor\winfsp.msi" /passive /norestart' $0
    IntCmp $0 0 teledisco_winfsp_ok
    IntCmp $0 3010 teledisco_winfsp_ok
      MessageBox MB_ICONSTOP "התקנת WinFsp נכשלה (קוד $0)."
      Abort

  teledisco_winfsp_missing:
    MessageBox MB_ICONSTOP "קובץ ההתקנה של WinFsp חסר. אין אפשרות להתקין את Tele2Drive במצב מלא."
    Abort

  teledisco_winfsp_ok:
!macroend
