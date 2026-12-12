'use strict';

// בדיקת הגנה מפני החלפת rclone.exe בקובץ שאינו תואם לגרסה המאושרת.
const assert = require('assert'); // בדיקת תוצאות.
const fs = require('fs'); // יצירת קובץ בדיקה.
const os = require('os'); // תיקייה זמנית.
const path = require('path'); // בניית נתיב זמני.
const { Mounter } = require('../src/mount'); // רכיב חיבור הכונן.
const { verifyRclone, verifyWinFsp } = require('../src/vendor-verify'); // פונקציות אימות משותפות.

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-vendor-')); // יוצרים תיקייה זמנית.
  const fakeRclone = path.join(dir, 'rclone.exe'); // מגדירים נתיב לקובץ מתחזה.
  fs.writeFileSync(fakeRclone, 'not the approved rclone binary'); // יוצרים קובץ שאינו תואם ל-Hash המאושר.
  const mounter = new Mounter({ rclonePath: fakeRclone, cacheDir: dir, log: () => {} }); // יוצרים Mounter עם הקובץ המתחזה.
  try {
    await assert.rejects(mounter._verifyRclone(), /אינו תואם/); // מוודאים שקובץ rclone שונה נדחה.
    await assert.rejects(verifyWinFsp(fakeRclone), /אינו תואם/); // מוודאים שגם קובץ MSI שונה נדחה.
    const vendorDir = path.join(__dirname, '..', 'vendor'); // נתיב רכיבי התמיכה שהורדו.
    const realRclone = path.join(vendorDir, 'rclone.exe'); // נתיב rclone הרשמי.
    const realWinFsp = path.join(vendorDir, 'winfsp.msi'); // נתיב מתקין WinFsp הרשמי.
    if (fs.existsSync(realRclone)) await verifyRclone(realRclone); // ב-CI מאמתים גם את rclone האמיתי שהורד.
    if (fs.existsSync(realWinFsp)) await verifyWinFsp(realWinFsp); // ב-CI מאמתים גם את MSI האמיתי.
    console.log('PASS: modified support binaries are rejected and available official files are verified');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true }); // מוחקים את סביבת הבדיקה.
  }
})().catch((error) => { console.error('FAIL:', error); process.exitCode = 1; }); // מדווחים כשל לבדיקה.
