'use strict';

// בדיקות אחסון סודות: DPAPI, תאימות legacy, וכשל סגור כשאין הצפנה מאובטחת.
const assert = require('assert'); // בדיקות תנאים ותוצאות.
const fs = require('fs'); // יצירה וניקוי של קובצי בדיקה.
const os = require('os'); // תיקיית זמנית למבחנים.
const path = require('path'); // בניית נתיבי בדיקה.
const crypto = require('crypto'); // יצירת נתוני legacy מוצפנים.
const { SecretStore } = require('../src/secret-store'); // מנהל הסודות הנבדק.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-secrets-')); // יוצרים תיקייה מבודדת.
const unavailable = { isEncryptionAvailable: () => false }; // מדמים מחשב שבו DPAPI אינו זמין.
const available = {
  isEncryptionAvailable: () => true, // מדמים DPAPI זמין.
  encryptString: (value) => Buffer.from('dpapi:' + value, 'utf8'), // הצפנה מדומה לבדיקת הזרימה.
  decryptString: (value) => {
    const text = value.toString('utf8'); // קוראים את הערך המדומה.
    if (!text.startsWith('dpapi:')) throw new Error('bad test ciphertext'); // דוחים נתון שאינו בפורמט.
    return text.slice(6); // מחזירים את הסוד המדומה.
  },
};

try {
  const noDpapi = new SecretStore({ dataDir: tmp, safeStorage: unavailable }); // מנהל ללא DPAPI.
  assert.throws(() => noDpapi.encrypt('new-session', 'session'), /DPAPI אינו זמין/); // סוד חדש לא נשמר ללא DPAPI.
  assert.throws(() => noDpapi.decrypt('dpapi:abc', 'session'), /DPAPI אינו זמין/); // DPAPI לא מפוענח בלי התמיכה.

  const legacyKey = crypto.randomBytes(32); // יוצרים מפתח בדיקה בפורמט הישן.
  fs.writeFileSync(path.join(tmp, 'chave-local.bin'), legacyKey); // שומרים מפתח legacy קיים בלבד.
  const iv = crypto.randomBytes(12); // יוצרים IV אקראי להצפנת הבדיקה.
  const cipher = crypto.createCipheriv('aes-256-gcm', legacyKey, iv); // מצפינים ערך legacy.
  const plain = 'TELEGRAM_SESSION_TEST'; // ערך בדיקה שאינו מכיל פרטי משתמש אמיתיים.
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]); // מפיקים ciphertext.
  const legacy = 'l1:' + Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64'); // בונים את פורמט legacy.
  assert.strictEqual(noDpapi.decrypt(legacy, 'session'), plain); // מוודאים שניתן לקרוא הגדרות ישנות.
  assert.strictEqual(noDpapi.encrypt(plain, 'session'), legacy); // מוודאים ששומרים ערך legacy ללא שינוי.
  assert.throws(() => noDpapi.encrypt(plain + '_changed', 'session'), /DPAPI אינו זמין/); // שינוי סוד דורש DPAPI.
  assert.throws(() => noDpapi.encrypt('new-api-hash', 'apiHash'), /DPAPI אינו זמין/); // גם סוד חדש אחר נחסם.

  const withDpapi = new SecretStore({ dataDir: tmp, safeStorage: available }); // מנהל עם DPAPI מדומה.
  assert.strictEqual(withDpapi.decrypt(legacy, 'session'), plain); // מפענחים סוד שנשמר בפורמט הישן.
  const migratedLegacy = withDpapi.encrypt(plain, 'session'); // שומרים מחדש את הסוד בפורמט DPAPI.
  assert.ok(!migratedLegacy.startsWith('l1:')); // מוודאים שהשמירה החדשה אינה משתמשת במפתח המקומי הישן.
  assert.strictEqual(withDpapi.decrypt(migratedLegacy, 'session'), plain); // בודקים שהסוד שהומר עדיין נפתח.
  const protectedValue = withDpapi.encrypt(plain, 'session'); // מצפינים ערך חדש.
  assert.ok(!protectedValue.includes(plain)); // מוודאים שהטקסט הגלוי אינו בקובץ.
  assert.strictEqual(withDpapi.decrypt(protectedValue, 'session'), plain); // מוודאים round-trip.

  fs.unlinkSync(path.join(tmp, 'chave-local.bin')); // מסירים מפתח legacy כדי לבדוק התנהגות בטוחה.
  const missingLegacy = new SecretStore({ dataDir: tmp, safeStorage: unavailable }); // מנהל ללא מפתח ישן.
  assert.throws(() => missingLegacy.decrypt(legacy, 'session')); // אין ליצור מפתח חדש כדי לנסות לפענח.
  console.log('OK: DPAPI required for new secrets; legacy values preserved safely; missing legacy key fails closed');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true }); // מוחקים את תיקיית הבדיקה.
}
