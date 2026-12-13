'use strict';

// בדיקות HTTP לסל המחזור: מחיקה רכה, שחזור, מחיקה סופית והגנה על עותקים משותפים.
const assert = require('assert'); // בדיקת תוצאות.
const fs = require('fs'); // ניקוי תיקיית הבדיקה.
const os = require('os'); // יצירת תיקייה זמנית.
const path = require('path'); // בניית נתיבי קבצים.
const { IndexStore } = require('../src/index-store'); // אינדקס הקבצים.
const { DriveServer } = require('../src/webdav'); // שרת WebDAV הנבדק.
const { Pastas } = require('../src/pastas'); // ניהול ערוצי תיקיות.

const encodePath = (value) => value.split('/').map((part) => encodeURIComponent(part)).join('/'); // קידוד כל מקטע בנתיב.

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-trash-')); // יוצרים סביבת בדיקה מבודדת.
  const index = new IndexStore(path.join(tmp, 'index.json')); // יוצרים אינדקס זמני.
  const deleted = []; // אוספים הודעות Telegram שנמחקו.
  const moved = []; // אוספים פעולות העברה שהגיעו ל-hook.
  const permanentFolders = []; // אוספים תיקיות מקור שנמחקו לצמיתות.
  const storage = { deleteMessages: async (ids) => { deleted.push(...ids); } }; // מדמים מחיקת הודעות Telegram.
  const server = new DriveServer({
    index, storage, token: 'trash-test',
    ganchos: {
      aoMover: (from, to, copy) => moved.push({ from, to, copy }), // מתעדים העברה או שחזור.
      aoExcluirLixeira: (original) => permanentFolders.push(original), // מתעדים מחיקה סופית של תיקיית מקור.
    },
  }); // יוצרים שרת WebDAV עם שירותי בדיקה.
  const port = await server.listen(0); // מאזינים ביציאה אקראית.
  const request = async (method, p, destination, overwrite) => {
    const headers = { Authorization: 'Bearer trash-test' }; // כל בקשה מזדהה באמצעות token.
    if (destination) headers.Destination = `http://127.0.0.1:${port}${encodePath(destination)}`; // מוסיפים נתיב יעד לפעולות MOVE/COPY.
    if (overwrite) headers.Overwrite = overwrite; // מגדירים אם מותר להחליף יעד קיים.
    return fetch(`http://127.0.0.1:${port}${encodePath(p)}`, { method, headers }); // שולחים בקשת WebDAV.
  };

  try {
    index.mkdirp('/Docs', true); // יוצרים תיקייה רגילה.
    index.mkdirp('/סל מחזור', true); // יוצרים תיקייה קיימת של המשתמש בשם סל מחזור.
    index.putFile('/סל מחזור/keep.txt', { size: 4, parts: [{ msgId: 99, size: 4, dono: true }] }); // מוסיפים בה קובץ שאסור לדרוס.
    index.putFile('/Docs/one.txt', { size: 3, parts: [{ msgId: 101, size: 3, dono: true }] }); // מוסיפים קובץ לדוגמה.
    let response = await request('DELETE', '/Docs/one.txt'); // מוחקים את הקובץ מהכונן.
    assert.strictEqual(response.status, 204); // המחיקה הרכה הצליחה.
    assert.strictEqual(index.get('/Docs/one.txt'), null); // הקובץ נעלם מנתיבו המקורי.
    assert.strictEqual(index.isOriginalPathTrashed('/Docs/one.txt'), true); // נתיב המקור נשמר לצורך שחזור.
    assert.strictEqual(deleted.length, 0); // לא נמחקה הודעה מ-Telegram.
    const trashRoot = index.trashPath(); // קוראים את נתיב סל המחזור שנוצר.
    assert.notStrictEqual(trashRoot, '/סל מחזור'); // בוחרים שם חלופי כדי לשמור תיקייה קיימת של המשתמש.
    assert.ok(index.get('/סל מחזור/keep.txt')); // מוודאים שהתוכן הקיים נשאר ללא שינוי.
    const trashedOne = [...index.nodes.values()].find((node) => node.type === 'file' && node.trashOriginalPath === '/Docs/one.txt'); // מאתרים את הקובץ בסל.
    assert.ok(trashedOne && index.isTrashPath(trashedOne.path)); // מוודאים שהקובץ הועבר לסל.
    const pastas = new Pastas({ index, tg: {}, log: () => {} }); // יוצרים מנהל תיקיות מינימלי לבדיקה.
    assert.strictEqual(pastas.topo(trashedOne.path), null); // סל המחזור אינו יוצר ערוץ Telegram נפרד.
    response = await request('DELETE', trashRoot); // מנסים למחוק את תיקיית סל המחזור עצמה.
    assert.strictEqual(response.status, 403); // תיקיית הסל מוגנת ממחיקה.

    response = await request('MOVE', trashedOne.path, '/Docs/one.txt', 'F'); // משחזרים את הקובץ לנתיב המקורי.
    assert.strictEqual(response.status, 201); // השחזור הצליח.
    assert.ok(index.get('/Docs/one.txt')); // הקובץ חזר לכונן.
    assert.strictEqual(index.get('/Docs/one.txt').trashOriginalPath, undefined); // סימון סל המחזור הוסר.
    assert.strictEqual(deleted.length, 0); // הודעת Telegram נשמרה.
    assert.strictEqual(moved.length, 0); // שחזור לנתיב המקורי אינו מפעיל העברת ערוץ מיותרת.

    index.putFile('/Docs/collision.txt', { size: 3, parts: [{ msgId: 606, size: 3, dono: true }] }); // מוסיפים קובץ לצורך בדיקת התנגשות בשחזור.
    response = await request('DELETE', '/Docs/collision.txt'); // מעבירים את הקובץ לסל.
    assert.strictEqual(response.status, 204); // ההעברה הצליחה.
    const collisionTrash = [...index.nodes.values()].find((node) => node.type === 'file' && node.trashOriginalPath === '/Docs/collision.txt'); // מאתרים את הגרסה שבסל.
    index.putFile('/Docs/collision.txt', { size: 4, parts: [{ msgId: 607, size: 4, dono: true }] }); // יוצרים קובץ חדש באותו נתיב.
    response = await request('MOVE', collisionTrash.path, '/Docs/collision.txt', 'T'); // מנסים לשחזר תוך בקשת דריסה מפורשת.
    assert.strictEqual(response.status, 412); // סל המחזור מונע דריסה גם כשהלקוח מבקש זאת.
    assert.strictEqual(index.get('/Docs/collision.txt').parts[0].msgId, 607); // הקובץ החדש נשאר ללא שינוי.
    assert.ok(index.get(collisionTrash.path)); // הגרסה שבסל נשארת זמינה לשחזור מאוחר יותר.

    index.putFile('/Docs/permanent.txt', { size: 4, parts: [{ msgId: 202, size: 4, dono: true }] }); // מוסיפים קובץ למחיקה סופית.
    response = await request('DELETE', '/Docs/permanent.txt'); // מעבירים אותו תחילה לסל.
    assert.strictEqual(response.status, 204); // ההעברה הצליחה.
    const permanent = [...index.nodes.values()].find((node) => node.type === 'file' && node.trashOriginalPath === '/Docs/permanent.txt'); // מאתרים אותו בסל.
    response = await request('DELETE', permanent.path); // מוחקים מתוך סל המחזור.
    assert.strictEqual(response.status, 204); // המחיקה הסופית הצליחה.
    assert.ok(deleted.includes(202)); // הודעת Telegram נמחקה רק בשלב השני.

    index.putFile('/Docs/shared.txt', { size: 5, parts: [{ msgId: 303, size: 5, dono: true }] }); // מוסיפים קובץ עם הודעה משותפת.
    index.copy('/Docs/shared.txt', '/Docs/shared-copy.txt', false); // יוצרים עותק שמשתמש באותה הודעת Telegram.
    response = await request('DELETE', '/Docs/shared.txt'); // מעבירים את המקור לסל.
    assert.strictEqual(response.status, 204); // ההעברה הצליחה.
    const sharedTrash = [...index.nodes.values()].find((node) => node.type === 'file' && node.trashOriginalPath === '/Docs/shared.txt'); // מאתרים את המקור בסל.
    response = await request('DELETE', sharedTrash.path); // מוחקים את המקור מתוך הסל.
    assert.strictEqual(response.status, 204); // הרשומה הוסרה.
    assert.ok(index.get('/Docs/shared-copy.txt')); // העותק השני נשאר.
    assert.ok(!deleted.includes(303)); // הודעת Telegram המשותפת לא נמחקה.

    index.mkdirp('/Photos/sub', true); // יוצרים תיקיית שורש עם תת-תיקייה.
    index.putFile('/Photos/sub/pic.jpg', { size: 7, parts: [{ msgId: 404, size: 7, dono: true }] }); // מוסיפים תמונה לתיקייה.
    response = await request('DELETE', '/Photos'); // מוחקים את תיקיית השורש מהכונן.
    assert.strictEqual(response.status, 204); // התיקייה הועברה לסל.
    assert.strictEqual(index.isOriginalPathTrashed('/Photos'), true); // נשמר נתיב המקור של התיקייה.
    assert.ok(!permanentFolders.includes('/Photos')); // ערוץ התיקייה לא נותק במחיקה רכה.
    const trashedPhotos = [...index.nodes.values()].find((node) => node.type === 'dir' && node.trashOriginalPath === '/Photos'); // מאתרים את התיקייה בסל.
    response = await request('DELETE', trashedPhotos.path); // מוחקים את התיקייה מתוך הסל.
    assert.strictEqual(response.status, 204); // המחיקה הסופית הצליחה.
    assert.ok(permanentFolders.includes('/Photos')); // מיפוי הערוץ סומן כמנותק.
    assert.ok(deleted.includes(404)); // הודעת התמונה נמחקה רק במחיקה הסופית.

    index.mkdirp('/Restore', true); // יוצרים תיקייה לשחזור בשם חדש.
    index.putFile('/Restore/name.txt', { size: 4, parts: [{ msgId: 505, size: 4, dono: true }] }); // מוסיפים קובץ.
    response = await request('DELETE', '/Restore/name.txt'); // מעבירים אותו לסל.
    assert.strictEqual(response.status, 204); // ההעברה הצליחה.
    const renameTrash = [...index.nodes.values()].find((node) => node.type === 'file' && node.trashOriginalPath === '/Restore/name.txt'); // מאתרים את הקובץ.
    response = await request('MOVE', renameTrash.path, '/Docs/restored-name.txt', 'F'); // משחזרים לנתיב חדש.
    assert.strictEqual(response.status, 201); // השחזור לנתיב אחר הצליח.
    assert.ok(moved.some((item) => item.from === '/Restore/name.txt' && item.to === '/Docs/restored-name.txt' && item.copy === false)); // hook מקבל את נתיב המקור האמיתי.

    console.log('PASS: recycle-bin move, restore, permanent delete, shared-message safety, and folder-channel hooks');
  } finally {
    await server.close(); // סוגרים את שרת הבדיקה.
    if (index._saveTimer) clearTimeout(index._saveTimer); // מבטלים שמירה מושהית לפני מחיקת התיקייה הזמנית.
    fs.rmSync(tmp, { recursive: true, force: true }); // מוחקים את סביבת הבדיקה.
  }
})().catch((error) => { console.error('FAIL:', error); process.exitCode = 1; }); // מדווחים כשל לבדיקה.
