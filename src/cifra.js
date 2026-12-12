'use strict';
// Criptografia opcional dos arquivos (Opções > Criptografia).
// - Cada arquivo é cifrado com AES-256-CTR antes de sair do PC (o Telegram só recebe bytes embaralhados).
//   CTR permite ler qualquer trecho do arquivo (vídeo pulando, miniaturas) sem baixar tudo.
// - A chave-mestra é aleatória. No índice (salvo no canal) vai só ela "embrulhada" com a senha da pessoa
//   (scrypt + AES-256-GCM): sem a senha ninguém abre. Trocar a senha só reembrulha a chave.
// - Neste PC a chave-mestra fica guardada cifrada pelo Windows (DPAPI), para não pedir a senha toda vez.
const crypto = require('crypto');

const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function derivar(senha, sal) {
  return crypto.scryptSync(String(senha).normalize('NFC'), sal, 32, SCRYPT);
}

/** Impressão digital curta da chave (não revela a chave): saber se a chave guardada é a da conta. */
const idChave = (k) => crypto.createHash('sha256').update(Buffer.concat([Buffer.from('teledisco-id'), k])).digest('hex').slice(0, 16);

/** Cria a chave-mestra e o pacote que vai no índice. */
function criarCofre(senha) {
  const chave = crypto.randomBytes(32);
  return { chave, cofre: embrulhar(chave, senha) };
}

function embrulhar(chave, senha) {
  if (!senha || String(senha).length < 6) throw new Error('הסיסמה חייבת להכיל לפחות 6 תווים.');
  const sal = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', derivar(senha, sal), iv);
  const emb = Buffer.concat([c.update(chave), c.final()]);
  return { v: 1, id: idChave(chave), sal: sal.toString('base64'), iv: iv.toString('base64'), chave: emb.toString('base64'), tag: c.getAuthTag().toString('base64'), at: Date.now() };
}

/** Abre o cofre com a senha. Senha errada = erro. */
function abrirCofre(cofre, senha) {
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', derivar(senha, Buffer.from(cofre.sal, 'base64')), Buffer.from(cofre.iv, 'base64'));
    d.setAuthTag(Buffer.from(cofre.tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(cofre.chave, 'base64')), d.final()]);
  } catch { throw Object.assign(new Error('סיסמת ההצפנה שגויה.'), { code: 'SENHA' }); }
}

/** Contador do CTR no byte 'offset' (múltiplo de 16 ou não). */
function contador(iv, offset) {
  const n = (BigInt('0x' + iv.toString('hex')) + BigInt(Math.floor(offset / 16))) % (1n << 128n);
  return Buffer.from(n.toString(16).padStart(32, '0'), 'hex');
}

/** Cifra/decifra (é a mesma operação no CTR) um trecho que começa no byte 'offset' do arquivo. */
function aplicarCTR(chave, ivB64, offset, buf) {
  const iv = Buffer.from(ivB64, 'base64');
  const d = crypto.createDecipheriv('aes-256-ctr', chave, contador(iv, offset));
  const pular = offset % 16;
  if (pular) d.update(Buffer.alloc(pular));
  return d.update(buf);
}

// כל מקטע מוצפן ב-GCM בנפרד, כך שאפשר לקרוא טווחים אקראיים ולאמת כל מקטע.
const GCM_BLOCK = 1024 * 1024; // גודל הרשומה המוצפנת שמתאים לקריאת Telegram של 1 MiB.
const GCM_PLAIN_BLOCK = GCM_BLOCK - 16; // תג GCM תופס 16 בתים ולכן זה גודל המידע הגלוי בכל רשומה.

function nonceGCM(base, index) {
  const n = (BigInt('0x' + base.toString('hex')) + BigInt(index)) % (1n << 96n); // מקצים nonce ייחודי לכל מקטע.
  return Buffer.from(n.toString(16).padStart(24, '0'), 'hex'); // מחזירים nonce בגודל 96 ביט.
}

function aadBloco(index) {
  return Buffer.from('tele2drive:gcm:v2:block:' + index, 'utf8'); // קושרים את תג האימות למיקום המקטע.
}

function aadManifesto(size, blocks) {
  return Buffer.from(`tele2drive:gcm:v2:file:${size}:${blocks}`, 'utf8'); // קושרים את המטא-נתונים לגודל ולקבוצת המקטעים.
}

/** מאמתים את תיאור הקובץ לפני פתיחת כל מקטע כדי לזהות שינוי גודל או קטיעה. */
function validarManifesto(chave, meta) {
  if (!meta || meta.v !== 2 || meta.block !== GCM_PLAIN_BLOCK || !Number.isSafeInteger(meta.size) || meta.size <= 0) throw new Error('נתוני הצפנת GCM אינם תקינים.');
  const blocos = Math.ceil(meta.size / GCM_PLAIN_BLOCK); // מחשבים כמה מקטעים אמורים להיות בקובץ.
  if (!Number.isSafeInteger(meta.blocks) || meta.blocks !== blocos) throw new Error('מספר מקטעי הקובץ אינו תואם.');
  const base = Buffer.from(meta.iv || '', 'base64'); // טוענים את nonce הבסיסי.
  const tag = Buffer.from(meta.manifest || '', 'base64'); // טוענים את תג אימות המטא-נתונים.
  if (base.length !== 12 || tag.length !== 16) throw new Error('נתוני האימות של הקובץ חסרים או פגומים.');
  const d = crypto.createDecipheriv('aes-256-gcm', chave, nonceGCM(base, 0xffffffff)); // משתמשים ב-nonce שמור למניפסט.
  d.setAAD(aadManifesto(meta.size, meta.blocks)); // מאמתים גם את גודל הקובץ ומספר המקטעים.
  d.setAuthTag(tag); // מגדירים את תג האימות.
  d.final(); // כשל כאן מצביע על שינוי במטא-נתונים.
  return { base, blocos }; // מחזירים את נתוני האימות שאומתו.
}

/** פותחים רשומת GCM אחת לפי מיקום הקובץ המוצפן. */
function aplicarGCM(chave, meta, offsetCifrado, buf) {
  try {
    const { base, blocos } = validarManifesto(chave, meta); // מאמתים את תיאור הקובץ.
    if (!Number.isSafeInteger(offsetCifrado) || offsetCifrado < 0 || offsetCifrado % GCM_BLOCK !== 0) throw new Error('מיקום מקטע ההצפנה אינו תקין.');
    const indice = offsetCifrado / GCM_BLOCK; // מחשבים את מספר המקטע.
    if (indice >= blocos) throw new Error('מקטע ההצפנה נמצא מחוץ לקובץ.');
    const plainLength = Math.min(GCM_PLAIN_BLOCK, meta.size - indice * GCM_PLAIN_BLOCK); // מחשבים את אורך המידע הצפוי.
    if (!Buffer.isBuffer(buf) || buf.length !== plainLength + 16) throw new Error('המקטע המוצפן חלקי או פגום.');
    const tag = buf.subarray(buf.length - 16); // תג האימות נמצא בסוף הרשומה.
    const encrypted = buf.subarray(0, buf.length - 16); // יתר הבתים הם המידע המוצפן.
    const d = crypto.createDecipheriv('aes-256-gcm', chave, nonceGCM(base, indice)); // יוצרים מפענח למקטע הנוכחי.
    d.setAAD(aadBloco(indice)); // מונעים העברת מקטע למיקום אחר.
    d.setAuthTag(tag); // מגדירים את תג האימות של המקטע.
    return Buffer.concat([d.update(encrypted), d.final()]); // מחזירים מידע רק לאחר אימות תקין.
  } catch (e) {
    throw Object.assign(new Error('אימות שלמות הקובץ נכשל. ייתכן שהנתונים שונו או נפגמו.'), { code: 'EBADMSG', cause: e }); // לא מחזירים מידע שלא אומת.
  }
}

/** יוצר מצפין GCM בזרימה, עם רשומות עצמאיות ותג אימות לכל רשומה. */
function novoCifrador(chave) {
  const base = crypto.randomBytes(12); // nonce בסיס אקראי לכל חלק שנשלח ל-Telegram.
  let pendente = Buffer.alloc(0); // שומר נתונים שעדיין לא מילאו רשומה.
  let total = 0; // סופר את גודל המידע המקורי.
  let blocks = 0; // סופר את מספר הרשומות המוצפנות.
  let finalizado = false; // מונע שימוש חוזר במצפין לאחר סיום.
  const cifrarBloco = (plain, index) => {
    const c = crypto.createCipheriv('aes-256-gcm', chave, nonceGCM(base, index)); // יוצר מצפין לרשומה.
    c.setAAD(aadBloco(index)); // קושר את הרשומה למיקום שלה.
    return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]); // מצרף את תג האימות לנתונים.
  };
  return {
    cifrar(buf) {
      if (finalizado) throw new Error('לא ניתן להצפין לאחר סיום הקובץ.'); // מונע כתיבה אחרי סיום.
      total += buf.length; // מעדכן את גודל המידע המקורי.
      pendente = Buffer.concat([pendente, buf]); // צובר קלט עד לגודל רשומה מלא.
      const saida = []; // אוסף רשומות מוכנות לשליחה.
      while (pendente.length >= GCM_PLAIN_BLOCK) {
        saida.push(cifrarBloco(pendente.subarray(0, GCM_PLAIN_BLOCK), blocks++)); // מצפין רשומה מלאה.
        pendente = pendente.subarray(GCM_PLAIN_BLOCK); // משאיר רק את השארית.
      }
      return saida.length ? Buffer.concat(saida) : Buffer.alloc(0); // מחזיר רק רשומות שלמות.
    },
    finalizar() {
      if (finalizado) throw new Error('המצפין כבר הסתיים.'); // מונע יצירת תגי אימות כפולים.
      finalizado = true; // נועלים את המצפין.
      const saida = pendente.length ? cifrarBloco(pendente, blocks++) : Buffer.alloc(0); // מצפינים גם את המקטע האחרון.
      pendente = Buffer.alloc(0); // מנקים את השארית מהזיכרון.
      const c = crypto.createCipheriv('aes-256-gcm', chave, nonceGCM(base, 0xffffffff)); // nonce נפרד למניפסט.
      c.setAAD(aadManifesto(total, blocks)); // מאמתים את גודל הקובץ ומספר הרשומות.
      c.final(); // מפיקים תג למניפסט ללא מידע מוצפן.
      return { dados: saida, meta: { v: 2, iv: base.toString('base64'), block: GCM_PLAIN_BLOCK, size: total, blocks, manifest: c.getAuthTag().toString('base64') } }; // מחזירים נתוני סיום ומטא-נתונים.
    },
  };
}

module.exports = { idChave, criarCofre, embrulhar, abrirCofre, aplicarCTR, aplicarGCM, novoCifrador, GCM_BLOCK, GCM_PLAIN_BLOCK };
