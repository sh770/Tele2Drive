'use strict';

// בדיקת הגנה מפני החלפת rclone.exe בקובץ שאינו תואם לגרסה המאושרת.
const assert = require('assert'); // בדיקת תוצאות.
const fs = require('fs'); // יצירת קובץ בדיקה.
const os = require('os'); // תיקייה זמנית.
const path = require('path'); // בניית נתיב זמני.
const { Mounter } = require('../src/mount'); // רכיב חיבור הכונן.

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-vendor-')); // יוצרים תיקייה זמנית.
  const fakeRclone = path.join(dir, 'rclone.exe'); // מגדירים נתיב לקובץ מתחזה.
  fs.writeFileSync(fakeRclone, 'not the approved rclone binary'); // יוצרים קובץ שאינו תואם ל-Hash המאושר.
  const mounter = new Mounter({ rclonePath: fakeRclone, cacheDir: dir, log: () => {} }); // יוצרים Mounter עם הקובץ המתחזה.
  try {
    await assert.rejects(mounter._verifyRclone(), /אינו תואם/); // מוודאים שהקובץ נדחה לפני הרצה.
    console.log('PASS: modified rclone.exe is rejected by SHA-256 verification');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true }); // מוחקים את סביבת הבדיקה.
  }
})().catch((error) => { console.error('FAIL:', error); process.exitCode = 1; }); // מדווחים כשל לבדיקה.
