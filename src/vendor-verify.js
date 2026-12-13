'use strict';

// אימות שלמות קובצי התמיכה לפני הרצתם או התקנתם.
const fs = require('fs'); // קריאת קובצי התמיכה.
const crypto = require('crypto'); // חישוב SHA-256.
const integrity = require('./vendor-integrity.json'); // ערכי Hash מאושרים.

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256'); // יוצרים מחשב Hash.
    const stream = fs.createReadStream(file); // קוראים את הקובץ בזרם.
    stream.on('data', (chunk) => hash.update(chunk)); // מעדכנים את ה-Hash בכל מקטע.
    stream.on('error', reject); // מחזירים שגיאת קריאה.
    stream.on('end', () => resolve(hash.digest('hex'))); // מחזירים Hash לאחר קריאת כל הקובץ.
  });
}

async function verifyRclone(file) {
  const actual = await sha256File(file); // מחשבים Hash של rclone.exe.
  if (actual !== integrity.rcloneSha256) throw new Error('קובץ rclone.exe אינו תואם לגרסה המאומתת. ההפעלה נחסמה מטעמי אבטחה.');
  return actual; // מחזירים Hash שאומת.
}

async function verifyWinFsp(file) {
  const actual = await sha256File(file); // מחשבים Hash של מתקין WinFsp.
  if (actual !== integrity.winfspMsiSha256) throw new Error('קובץ ההתקנה של WinFsp אינו תואם לגרסה המאומתת. ההתקנה נחסמה מטעמי אבטחה.');
  return actual; // מחזירים Hash שאומת.
}

module.exports = { sha256File, verifyRclone, verifyWinFsp };
