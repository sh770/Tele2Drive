'use strict';

// אחסון מאובטח של סודות המשתמש באמצעות DPAPI של Windows דרך Electron SafeStorage.
// מפתח מקומי לצד קובצי הנתונים אינו נחשב הגנה מספקת ולכן אינו נוצר יותר.
const fs = require('fs'); // קריאת מפתח ישן בלבד לצורך תאימות לאחור.
const path = require('path'); // בניית הנתיב לקובץ המפתח הישן.
const crypto = require('crypto'); // פענוח חד-פעמי של פורמט legacy בלבד.

class SecretStore {
  constructor({ dataDir, safeStorage }) {
    this.dataDir = dataDir; // תיקיית הנתונים שבה נמצאים קובצי ההגדרות.
    this.safeStorage = safeStorage; // ממשק ההצפנה של Electron המבוסס על DPAPI ב-Windows.
    this.legacy = new Map(); // ערכים ישנים שפוענחו כדי לשמרם אם DPAPI אינו זמין.
  }

  _chaveLegada() {
    const arquivo = path.join(this.dataDir, 'chave-local.bin'); // מיקום המפתח שנוצר בגרסאות קודמות.
    const chave = fs.readFileSync(arquivo); // קוראים את המפתח הקיים בלי ליצור מפתח חדש.
    if (chave.length !== 32) throw new Error('מפתח ההצפנה הישן אינו תקין.'); // מוודאים אורך של 256 ביט.
    return chave; // מחזירים את המפתח הישן רק לצורך פתיחת הגדרות קיימות.
  }

  encrypt(value, keyName) {
    if (this.safeStorage.isEncryptionAvailable()) {
      return this.safeStorage.encryptString(String(value)).toString('base64'); // DPAPI מגן על הסוד תחת חשבון Windows.
    }
    const old = this.legacy.get(keyName); // בודקים אם זהו סוד legacy שכבר קיים.
    if (old && old.value === String(value)) return old.encoded; // משמרים ciphertext ישן ללא שינוי כדי לא לאבד התחברות.
    throw new Error('Windows DPAPI אינו זמין. לא נשמור סוד חדש ללא הצפנה מאובטחת.'); // נכשלים סגור במקום ליצור מפתח לצד הנתונים.
  }

  decrypt(encoded, keyName) {
    if (String(encoded).startsWith('l1:')) {
      const data = Buffer.from(String(encoded).slice(3), 'base64'); // מפענחים את מבנה ה-legacy.
      if (data.length < 28) throw new Error('נתוני ההצפנה הישנים פגומים.'); // בודקים שיש IV ותג אימות.
      const decipher = crypto.createDecipheriv('aes-256-gcm', this._chaveLegada(), data.subarray(0, 12)); // פותחים את ההצפנה הישנה.
      decipher.setAuthTag(data.subarray(12, 28)); // מאמתים את שלמות הנתונים הישנים.
      const value = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8'); // מפענחים את הסוד.
      this.legacy.set(keyName, { value, encoded: String(encoded) }); // שומרים עותק בזיכרון כדי לאפשר שמירה ללא שינוי.
      return value; // מחזירים את הסוד הקיים.
    }
    if (!this.safeStorage.isEncryptionAvailable()) throw new Error('Windows DPAPI אינו זמין לפתיחת הסוד.'); // לא מנסים לפענח DPAPI בלי התמיכה הנדרשת.
    return this.safeStorage.decryptString(Buffer.from(String(encoded), 'base64')); // פותחים סוד חדש באמצעות SafeStorage.
  }
}

module.exports = { SecretStore }; // חושפים את מנהל הסודות לשימוש בתהליך הראשי ובבדיקות.
