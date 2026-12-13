'use strict';

// בדיקות סטטיות להגדרות Electron, למדיניות CSP ולמניעת הזרקת HTML בממשק.
const assert = require('assert'); // בדיקת תנאים.
const fs = require('fs'); // קריאת קובצי המקור.
const path = require('path'); // בניית נתיבי קבצים.
const root = path.join(__dirname, '..'); // תיקיית הפרויקט.
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8'); // קוראים קובץ מקור.

const main = read('main.js'); // תהליך Electron הראשי.
const preload = read('preload.js'); // גשר IPC.
const html = read('renderer/index.html'); // מסמך הממשק.
const app = read('renderer/app.js'); // קוד ממשק המשתמש.
const mount = read('src/mount.js'); // תהליך חיבור הכונן.
const engine = read('src/engine.js'); // מנוע ניהול ההצפנה והכונן.
const updates = read('src/atualizacao.js'); // בדיקת גרסאות מול GitHub.
const webdav = read('src/webdav.js'); // שרת הקבצים המקומי.
const publicBuild = read('build/public.config.js'); // הגדרות ההפצה הציבורית.

assert.match(main, /contextIsolation:\s*true/); // מחייבים בידוד הקשר.
assert.match(main, /nodeIntegration:\s*false/); // מונעים גישת Node מתוך renderer.
assert.match(main, /sandbox:\s*true/); // מפעילים sandbox.
assert.match(main, /webSecurity:\s*true/); // משאירים הגנות דפדפן פעילות.
assert.match(main, /allowRunningInsecureContent:\s*false/); // חוסמים תוכן לא מאובטח.
assert.match(main, /isTrustedIpcSender\(event\)/); // כל IPC חייב לעבור אימות מקור.
assert.match(main, /event\.senderFrame === win\.webContents\.mainFrame/); // רק המסגרת הראשית מורשית.
assert.match(main, /isAllowedExternalUrl\(url\)/); // קישורים חיצוניים עוברים רשימת היתרים.
assert.match(main, /will-redirect/); // הפניות בתוך החלון חסומות.
assert.match(main, /await verifyWinFsp\(winfspMsi\)/); // MSI נבדק לפני הרצה מתוך האפליקציה.
assert.match(main, /if \(dpapiAvailable\) precisaMigrar = true/); // סודות legacy גלויים מוצפנים מיד כש-DPAPI זמין.
assert.match(main, /precisaLimpar = true/); // אם DPAPI חסר, סודות גלויים מוסרים במקום להישאר חשופים.
assert.match(main, /startsWith\('l1:'\) && !dpapiAvailable/); // סודות legacy מוצפנים אינם נטענים בלי DPAPI.
assert.match(main, /startsWith\('l1:'\) && dpapiAvailable/); // גם הצפנה ישנה עם מפתח מקומי מומרת ל-DPAPI.
assert.match(main, /saveConfig\(cfg\)/); // קובץ ההגדרות והגיבוי נשמרים לאחר ההצפנה.
assert.match(main, /fs\.writeFileSync\(backupTmp, txt\)/); // כתיבת הגיבוי חייבת להצליח לפני סיום המיגרציה.
assert.match(main, /fs\.renameSync\(backupTmp, configFile \+ '\.bak'\)/); // מחליפים גיבוי רק לאחר כתיבה מלאה.
assert.match(main, /fs\.unlinkSync\(configFile \+ '\.bak'\)/); // מסירים גיבוי ישן שעלול להכיל סודות גלויים אם כתיבת הגיבוי נכשלה.
assert.match(main, /fs\.unlinkSync\(path\.join\(dataDir, 'chave-local\.bin'\)\)/); // מפתח legacy מוסר לאחר המרה מוצלחת.
assert.match(main, /const cacheBlocked = !engine\._cacheModeAllowed\(\)/); // הממשק מקבל מידע על חסימת מטמון.
assert.match(main, /JSON\.stringify\(String\(process\.env\.TELEDISCO_SHOT_TAB\)\)/); // ערך בדיקת צילום מקודד לפני הזרקה ל-JavaScript.
assert.match(mount, /RCLONE_WEBDAV_BEARER_TOKEN:\s*token/); // מעבירים את סיסמת ה-WebDAV בסביבת התהליך.
assert.ok(!mount.includes('--webdav-bearer-token=')); // מונעים חשיפת ה-token בשורת הפקודה של rclone.
assert.match(mount, /const nomesAmbiente = \[/); // rclone מקבל רשימת משתני סביבה מצומצמת.
assert.ok(!mount.includes('{ ...process.env')); // לא מעבירים סודות סביבתיים של Electron לתהליך rclone.
assert.match(mount, /RCLONE_WEBDAV_BEARER_TOKEN: token/); // מעבירים רק את Token ה-WebDAV הנדרש.
assert.match(mount, /env: rcloneEnv/); // משתמשים בסביבת תהליך מסוננת ל-rclone.
assert.match(engine, /return !this\.config\.cifrar && !this\._hasEncryptedFiles\(\)/); // מטמון מושבת כאשר הצפנה פעילה או קיימים קבצים מוצפנים.
assert.match(engine, /part\.cx \|\| part\.cipherSize/); // מזהים קובץ מוצפן לפי מטא-נתוני החלקים.
assert.match(engine, /cacheUnsafe:/); // מצב מטמון לא בטוח מוצג למשתמש.
assert.match(engine, /cacheBlocked: !this\._cacheModeAllowed\(\)/); // מצב ההצפנה מחזיר לממשק אם מטמון מותר.
assert.match(engine, /if \(this\._mountedWithCache\) throw new Error/); // לא מפעילים הצפנה בזמן שכונן מטמון עדיין מחובר.
assert.match(engine, /this\._mountedWithCache && !this\._cacheModeAllowed\(\)/); // לא פותחים קבצים מוצפנים דרך מטמון מקומי.
assert.match(webdav, /server\.listen\(port, '127\.0\.0\.1'/); // השרת המקומי אינו חשוף לרשת.
assert.match(webdav, /auth !== `Bearer \$\{this\.token\}`/); // כל בקשת WebDAV דורשת Token.
assert.match(publicBuild, /!src\/chave-api\.dat/); // גרסה ציבורית אינה כוללת מפתח Telegram מובנה.
assert.match(updates, /destino\.hostname !== 'api\.github\.com'/); // בקשות עדכון מוגבלות לשרת GitHub API.
assert.match(updates, /redirect\.hostname !== 'api\.github\.com'/); // גם הפניות מוגבלות לאותו שרת.

assert.match(html, /object-src 'none'/); // חוסמים תוספים ואובייקטים.
assert.match(html, /base-uri 'none'/); // מונעים שינוי כתובת בסיס.
assert.match(html, /connect-src 'none'/); // חוסמים חיבורי רשת מתוך renderer.
assert.match(html, /frame-src 'none'/); // חוסמים טעינת מסגרות.
assert.match(html, /script-src 'self'/); // מאפשרים סקריפטים מקומיים בלבד.
assert.match(html, /id="avisoCacheCifraDrive"/); // מוצגת אזהרה כאשר מטמון עלול להכיל תוכן מפוענח.

assert.match(preload, /contextBridge\.exposeInMainWorld\('api'/); // חושפים API מצומצם בלבד.
assert.doesNotMatch(preload, /ipcRenderer\.send\(/); // לא חושפים שליחת IPC כללית.
const htmlAssignments = app.match(/\.innerHTML\s*=\s*[^;\n]+/g) || []; // אוספים את כל השמות שבהם הקוד מציב HTML.
assert.ok(htmlAssignments.every((x) => /\.innerHTML\s*=\s*['"]/.test(x)), 'innerHTML must only receive fixed literal strings'); // מוודאים שאין הזרקת נתונים דינמיים כ-HTML.
assert.doesNotMatch(app, /sel\.innerHTML|at\.innerHTML/); // בורר אותיות והעברות נבנים באמצעות DOM בטוח.

console.log('PASS: Electron isolation, IPC origin checks, CSP, external URL allowlist, and renderer DOM safety');
