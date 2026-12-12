'use strict';
// Índice da unidade: árvore de pastas/arquivos -> mensagens do Telegram.
// Guardado em JSON local e com backup no próprio canal (ver telegram.js).
const fs = require('fs');
const path = require('path');

function norm(p) {
  p = String(p || '/').replace(/\\/g, '/');
  const parts = [];
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return '/' + parts.join('/');
}
const keyOf = (p) => norm(p).toLowerCase(); // Windows: nomes sem diferenciar maiúsculas
const parentOf = (p) => { const n = norm(p); const i = n.lastIndexOf('/'); return i <= 0 ? '/' : n.slice(0, i); };
const baseOf = (p) => { const n = norm(p); return n.slice(n.lastIndexOf('/') + 1); };
const TRASH_DEFAULT = '/סל מחזור'; // תיקיית ברירת המחדל לסל המחזור.
/** Identifica a mensagem de uma parte: "tdc:12" (canal principal), "c123:45" (canal), "self:9" (Mensagens Salvas)... */
const tagParte = (pt) => (pt.chat ? (pt.chat.type === 'self' ? 'self' : (pt.chat.type === 'channel' ? 'c' : pt.chat.type === 'chat' ? 'g' : 'u') + pt.chat.id) + ':' + pt.msgId : 'tdc:' + pt.msgId);

class IndexStore {
  constructor(file) {
    this.file = file;
    this.nodes = new Map();   // key -> node
    this.children = new Map(); // key da pasta -> Set(key filho)
    this.rev = 0;
    this.onChange = null;
    this._saveTimer = null;
    this._reset();
  }

  _reset() {
    this.nodes.clear(); this.children.clear();
    this.meta = {};
    const now = Date.now();
    this.nodes.set('/', { path: '/', type: 'dir', mtime: now, ctime: now });
    this.children.set('/', new Set());
  }

  load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.fromJSON(data);
      return true;
    } catch { return false; }
  }

  fromJSON(data) {
    this._reset();
    this.rev = data.rev || 0;
    this.meta = data.meta && typeof data.meta === 'object' ? data.meta : {};
    const list = (data.nodes || []).slice().sort((a, b) => a.path.length - b.path.length);
    for (const n of list) {
      if (n.path === '/') continue;
      this._insert(n);
    }
  }

  toJSON() {
    return { app: 'xerife-teledisco', version: 1, rev: this.rev, savedAt: Date.now(), nodes: [...this.nodes.values()], meta: this.meta };
  }

  _tomb(k, at) {
    if (!this.meta.tombstones) this.meta.tombstones = {};
    this.meta.tombstones[k] = at;
  }

  _clearTomb(k) {
    if (!this.meta.tombstones) return;
    delete this.meta.tombstones[k];
    if (!Object.keys(this.meta.tombstones).length) delete this.meta.tombstones;
  }

  clearTombstonesPrefix(p) {
    if (!this.meta.tombstones) return;
    const k = keyOf(p);
    const pre = k === '/' ? '/' : k + '/';
    for (const tk of Object.keys(this.meta.tombstones)) {
      if (tk === k || tk.startsWith(pre)) delete this.meta.tombstones[tk];
    }
    if (!Object.keys(this.meta.tombstones).length) delete this.meta.tombstones;
  }

  _insert(node) {
    const k = keyOf(node.path);
    const pk = keyOf(parentOf(node.path));
    if (!this.nodes.has(pk)) this.mkdirp(parentOf(node.path), true);
    this.nodes.set(k, node);
    this.children.get(pk).add(k);
    if (node.type === 'dir' && !this.children.has(k)) this.children.set(k, new Set());
  }

  changed() {
    this.rev++;
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.saveNow(), 500);
    if (this.onChange) this.onChange();
  }

  saveNow() {
    clearTimeout(this._saveTimer);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.toJSON()));
    fs.renameSync(tmp, this.file);
  }

  get(p) { return this.nodes.get(keyOf(p)) || null; }

  trashPath() {
    if (!this.meta.trashPath) return null; // אין נתיב שמור.
    const p = norm(this.meta.trashPath); // מנרמלים את הערך מהאינדקס.
    const valid = p === TRASH_DEFAULT || p === '/סל מחזור (Tele2Drive)' || /^\/סל מחזור \(Tele2Drive\) \d+$/.test(p); // מקבלים רק שמות סל שהאפליקציה יוצרת.
    return valid ? p : null; // לא מתייחסים לנתיב שרירותי כאל סל מחזור.
  }

  isTrashPath(p) {
    const trash = this.trashPath(); // קוראים את הנתיב השמור.
    if (!trash) return false; // לפני יצירת סל המחזור אין נתיב שמור.
    const k = keyOf(trash), n = keyOf(p); // משווים נתיבים ללא תלות באותיות.
    return n === k || n.startsWith(k + '/'); // מזהים את התיקייה ואת כל מה שבתוכה.
  }

  isOriginalPathTrashed(p) {
    const k = keyOf(p); // מנרמלים את הנתיב המקורי.
    for (const node of this.nodes.values()) {
      if (node.trashOriginalPath && keyOf(node.trashOriginalPath) === k) return true; // מזהים פריט שהועבר מסלול זה לסל.
    }
    return false; // אין פריט בסל שמקורו בנתיב.
  }

  ensureTrashPath() {
    let trash = this.trashPath(); // משתמשים בנתיב קיים אם כבר נוצר.
    if (!trash) {
      trash = TRASH_DEFAULT; // מנסים קודם את השם העברי.
      if (this.get(trash)) {
        const base = '/סל מחזור (Tele2Drive)'; // נמנעים מהשתלטות על תיקייה קיימת של המשתמש.
        trash = base;
        for (let i = 2; this.get(trash); i++) trash = `${base} ${i}`; // בוחרים שם פנוי.
      }
      this.meta.trashPath = trash; // שומרים את הנתיב באינדקס המשותף.
    }
    const existing = this.get(trash); // בודקים אם תיקיית הסל קיימת.
    if (existing && existing.type !== 'dir') throw Object.assign(new Error('נתיב סל המחזור תפוס על ידי קובץ.'), { code: 'EEXIST' }); // לא דורסים קובץ קיים.
    if (!existing) this.mkdirp(trash, true); // יוצרים את התיקייה אם חסרה.
    this.changed(); // מפיצים את נתיב הסל לכל המחשבים.
    return trash; // מחזירים את הנתיב לשימוש WebDAV.
  }

  list(p) {
    const set = this.children.get(keyOf(p));
    if (!set) return [];
    return [...set].map((k) => this.nodes.get(k)).filter(Boolean);
  }

  mkdirp(p, silent) {
    const n = norm(p);
    if (n === '/') return this.nodes.get('/');
    const existing = this.get(n);
    if (existing) {
      if (existing.type !== 'dir') throw Object.assign(new Error('כבר קיים קובץ בשם זה'), { code: 'ENOTDIR' });
      return existing;
    }
    this.mkdirp(parentOf(n), true);
    const now = Date.now();
    const node = { path: n, type: 'dir', mtime: now, ctime: now };
    this._insert(node);
    this._clearTomb(keyOf(n));
    if (!silent) this.changed(); else this.rev++;
    return node;
  }

  mkdir(p) {
    const n = norm(p);
    if (this.get(n)) throw Object.assign(new Error('כבר קיים'), { code: 'EEXIST' });
    const parent = this.get(parentOf(n));
    if (!parent || parent.type !== 'dir') throw Object.assign(new Error('תיקיית האב אינה קיימת'), { code: 'ENOENT' });
    const node = this.mkdirp(n, true);
    this.changed();
    return node;
  }

  /** Grava/atualiza arquivo. Retorna as partes antigas (para apagar no Telegram se ficarem órfãs). */
  putFile(p, { size, parts, mtime }) {
    const n = norm(p);
    const parent = this.get(parentOf(n));
    if (!parent || parent.type !== 'dir') throw Object.assign(new Error('תיקיית האב אינה קיימת'), { code: 'ENOENT' });
    const old = this.get(n);
    if (old && old.type === 'dir') throw Object.assign(new Error('זהו תיקייה'), { code: 'EISDIR' });
    const now = Date.now();
    const node = { path: old ? old.path : n, type: 'file', size, parts, mtime: mtime || now, ctime: old ? old.ctime : now }; // יוצרים רשומת קובץ מעודכנת.
    if (old && old.trashOriginalPath) { node.trashOriginalPath = old.trashOriginalPath; node.trashDeletedAt = old.trashDeletedAt; } // שומרים את פרטי השחזור בעת כתיבה מחדש בסל.
    if (old) this.nodes.set(keyOf(n), node); else this._insert(node);
    this._clearTomb(keyOf(n));
    this.changed();
    return old ? old.parts || [] : [];
  }

  /** Remove arquivo ou pasta (recursivo). Retorna todas as partes removidas. */
  remove(p) {
    const k = keyOf(p);
    if (k === '/') throw Object.assign(new Error('לא ניתן למחוק את תיקיית השורש'), { code: 'EPERM' });
    const node = this.nodes.get(k);
    if (!node) throw Object.assign(new Error('לא נמצא'), { code: 'ENOENT' });
    const removed = [];
    const now = Date.now();
    const walk = (key) => {
      const nd = this.nodes.get(key);
      if (!nd) return;
      if (nd.type === 'dir') for (const c of [...(this.children.get(key) || [])]) walk(c);
      else removed.push(...(nd.parts || []));
      this.nodes.delete(key);
      this.children.delete(key);
      this._tomb(key, now);
    };
    walk(k);
    this.children.get(keyOf(parentOf(node.path)))?.delete(k);
    this.changed();
    return removed;
  }

  /** Move/renomeia. Só mexe no índice: nada é reenviado ao Telegram. */
  move(from, to, overwrite) {
    const src = this.get(from);
    if (!src) throw Object.assign(new Error('פריט המקור אינו קיים'), { code: 'ENOENT' });
    const dst = norm(to); // מנרמלים את נתיב היעד.
    const sourceInTrash = this.isTrashPath(src.path); // בודקים אם המקור נמצא בסל המחזור.
    const destinationInTrash = this.isTrashPath(dst); // בודקים אם היעד נמצא בסל המחזור.
    if (keyOf(dst) === keyOf(from) && src.path === dst) return [];
    if ((keyOf(dst) + '/').startsWith(keyOf(from) + '/') && keyOf(dst) !== keyOf(from)) {
      throw Object.assign(new Error('לא ניתן להעביר תיקייה לתוך עצמה'), { code: 'EINVAL' });
    }
    const parent = this.get(parentOf(dst));
    if (!parent || parent.type !== 'dir') throw Object.assign(new Error('תיקיית היעד אינה קיימת'), { code: 'ENOENT' });
    let removed = [];
    const existing = this.get(dst);
    if (existing && keyOf(dst) !== keyOf(from)) {
      if (!overwrite) throw Object.assign(new Error('פריט היעד כבר קיים'), { code: 'EEXIST' });
      removed = this.remove(dst);
    }
    // coleta subárvore
    const items = [];
    const walk = (key) => {
      const nd = this.nodes.get(key);
      items.push(nd);
      if (nd.type === 'dir') for (const c of this.children.get(key) || []) walk(c);
    };
    const srcKey = keyOf(from);
    walk(srcKey);
    const srcPath = src.path;
    // remove da árvore
    const now = Date.now();
    for (const nd of items) { const k = keyOf(nd.path); this.nodes.delete(k); this.children.delete(k); this._tomb(k, now); }
    this.children.get(keyOf(parentOf(srcPath)))?.delete(srcKey);
    // reinsere com novo caminho (pais antes dos filhos)
    for (const nd of items) {
      if (!sourceInTrash && destinationInTrash) { nd.trashOriginalPath = nd.path; nd.trashDeletedAt = now; } // שומרים נתיב מקור וזמן מחיקה לצורך שחזור.
      else if (sourceInTrash && !destinationInTrash) { delete nd.trashOriginalPath; delete nd.trashDeletedAt; } // מנקים סימון סל בעת שחזור.
      nd.path = dst + nd.path.slice(srcPath.length); // מעדכנים את נתיב הפריט.
      this._insert(nd); // מחזירים את הפריט לעץ.
      this._clearTomb(keyOf(nd.path)); // מבטלים מחיקה קודמת בנתיב היעד.
    }
    this.changed();
    return removed;
  }

  copy(from, to, overwrite) {
    const src = this.get(from);
    if (!src) throw Object.assign(new Error('פריט המקור אינו קיים'), { code: 'ENOENT' });
    const dst = norm(to); // מנרמלים את נתיב היעד.
    const sourceInTrash = this.isTrashPath(src.path); // מזהים אם המקור בסל.
    const destinationInTrash = this.isTrashPath(dst); // מזהים אם היעד בסל.
    let removed = [];
    if (this.get(dst)) {
      if (!overwrite) throw Object.assign(new Error('פריט היעד כבר קיים'), { code: 'EEXIST' });
      removed = this.remove(dst);
    }
    const srcPath = src.path;
    const items = [];
    const walk = (key) => {
      const nd = this.nodes.get(key);
      items.push(nd);
      if (nd.type === 'dir') for (const c of this.children.get(key) || []) walk(c);
    };
    walk(keyOf(from));
    for (const nd of items) {
      const copy = JSON.parse(JSON.stringify(nd)); // מעתיקים את רשומת המקור.
      if (!sourceInTrash && destinationInTrash) { copy.trashOriginalPath = nd.path; copy.trashDeletedAt = Date.now(); } // העתקה לסל מקבלת פרטי שחזור.
      else if (sourceInTrash && !destinationInTrash) { delete copy.trashOriginalPath; delete copy.trashDeletedAt; } // העתקה מחוץ לסל אינה נשארת מסומנת כמחוקה.
      copy.path = dst + nd.path.slice(srcPath.length); // מעדכנים את נתיב העותק.
      this._insert(copy); // העותק משתף את אותן הודעות Telegram.
      this._clearTomb(keyOf(copy.path)); // מבטלים tombstone ביעד.
    }
    this.changed();
    return removed;
  }

  /** Mensagens ainda usadas por algum arquivo (cópias compartilham mensagens). Conjunto de tagParte. */
  usedTags() {
    const s = new Set();
    for (const n of this.nodes.values()) if (n.type === 'file') for (const pt of n.parts || []) s.add(tagParte(pt));
    return s;
  }

  stats() {
    let files = 0, dirs = 0, bytes = 0;
    for (const n of this.nodes.values()) {
      if (n.type === 'file') { files++; bytes += n.size || 0; } else dirs++;
    }
    return { files, dirs: dirs - 1, bytes };
  }
}

module.exports = { IndexStore, norm, keyOf, parentOf, baseOf, tagParte };
