; מתקין את WinFsp יחד עם Tele2Drive (נדרש כדי שהכונן יתמוך בקבצים גדולים).
; לפני התקנת WinFsp מאמתים Hash וחתימת Authenticode; במקרה כשל נשארים במצב Windows המוגבל.
!macro customInstall
  IfFileExists "$PROGRAMFILES32\WinFsp\bin\winfsp-x64.dll" teledisco_winfsp_ok 0
  IfFileExists "$PROGRAMFILES64\WinFsp\bin\winfsp-x64.dll" teledisco_winfsp_ok 0
  IfFileExists "$INSTDIR\resources\vendor\winfsp.msi" 0 teledisco_winfsp_skip

  DetailPrint "מאמת את חבילת WinFsp..."
  ExecWait '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\vendor\verify-winfsp.ps1" "$INSTDIR\resources\vendor\winfsp.msi"' $0
  IntCmp $0 0 teledisco_winfsp_verified
    MessageBox MB_ICONEXCLAMATION "אימות WinFsp נכשל. הרכיב לא יותקן; Tele2Drive תפעל במצב Windows המוגבל."
    Goto teledisco_winfsp_ok

  teledisco_winfsp_verified:
    DetailPrint "מתקין את WinFsp..."
    ExecWait '"$SYSDIR\msiexec.exe" /i "$INSTDIR\resources\vendor\winfsp.msi" /passive /norestart' $0
    IntCmp $0 0 teledisco_winfsp_ok
    IntCmp $0 3010 teledisco_winfsp_ok
      MessageBox MB_ICONEXCLAMATION "התקנת WinFsp נכשלה (קוד $0). Tele2Drive תפעל במצב Windows המוגבל."
      Goto teledisco_winfsp_ok

  teledisco_winfsp_skip:
    DetailPrint "WinFsp לא זמין; ייעשה שימוש במצב Windows המוגבל."

  teledisco_winfsp_ok:
!macroend
