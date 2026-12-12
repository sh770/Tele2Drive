'use strict';
// Conexão com o Telegram (MTProto via GramJS, a mesma base do TeleDrive).
// Login com a conta do usuário, canal privado como "disco", envio/leitura por partes.
const fs = require('fs');
const path = require('path');
const bigInt = require('big-integer');
const { TelegramClient, Api, password } = require('teleproto'); // לקוח MTProto והגדרות Telegram.
const { StringSession } = require('teleproto/sessions'); // טעינת Session קיים.
const { CustomFile } = require('teleproto/client/uploads'); // קובץ מקומי להעלאה.
const { computeCheck } = password; // חישוב אימות הסיסמה הדו-שלבית.
const { Previas } = require('./previas');
const { aplicarCTR, aplicarGCM, novoCifrador, GCM_BLOCK, GCM_PLAIN_BLOCK } = require('./cifra');
const crypto = require('crypto');

const CHANNEL_TITLE = 'Tele2Drive';
const CHANNEL_MARK = '#teledisco-v1';
const INDEX_FILE_NAME = 'teledisco-indice.json';
const CHUNK = 1024 * 1024; // 1 MiB por requisição (máximo do upload.GetFile)
const PARALLEL = 4;
const UP_PARTE = 512 * 1024;            // tamanho de cada pedaço enviado (máximo do Telegram)
const UP_GRANDE = 10 * 1024 * 1024;     // acima disso o Telegram exige o envio "grande"
const UP_PARALELO = 6;                  // pedaços enviados ao mesmo tempo

/** Onde ficam os recursos (ícones) de um .exe/.dll: lê o cabeçalho PE do 1º trecho. */
function regiaoIconesPE(buf) {
  try {
    if (!buf || buf.length < 64 || buf.readUInt16LE(0) !== 0x5a4d) return null;
    const pe = buf.readUInt32LE(0x3c);
    if (pe + 24 > buf.length || buf.readUInt32LE(pe) !== 0x4550) return null;
    const nSec = buf.readUInt16LE(pe + 6), optTam = buf.readUInt16LE(pe + 20), opt = pe + 24;
    const magic = buf.readUInt16LE(opt);
    const dirs = opt + (magic === 0x20b ? 112 : 96);
    if (dirs + 24 > buf.length) return null;
    const rva = buf.readUInt32LE(dirs + 16), tam = buf.readUInt32LE(dirs + 20);
    if (!rva || !tam) return null;
    for (let i = 0, s = opt + optTam; i < nSec && s + 40 <= buf.length; i++, s += 40) {
      const va = buf.readUInt32LE(s + 12), vtam = Math.max(buf.readUInt32LE(s + 8), buf.readUInt32LE(s + 16));
      if (rva >= va && rva < va + vtam) return { inicio: rva - va + buf.readUInt32LE(s + 20), tam };
    }
  } catch {}
  return null;
}

class TelegramStorage {
  constructor({ apiId, apiHash, session, log, cacheDir }) {
    this.apiId = Number(apiId);
    this.apiHash = String(apiHash);
    this.log = log || (() => {});
    this.client = new TelegramClient(new StringSession(session || ''), this.apiId, this.apiHash, {
      connectionRetries: 10,
      autoReconnect: true,
      deviceModel: 'Tele2Drive',
      appVersion: '0.11.1',
      systemVersion: 'Windows',
    });
    this.client.setLogLevel('error');
    this.peer = null; // InputPeerChannel
    this._msgCache = new Map(); // msgId -> {msg, at}
    this._login = null;
    this.previas = cacheDir ? new Previas(cacheDir) : null;
    this._filaPrev = [];
    this._naFila = new Set();
    this._trabalhando = 0;
    this._regioes = new Map(); // chave -> Set(offsets) de ícones de .exe
    this.chave = null; // chave-mestra da criptografia (Opções), quando ligada/desbloqueada
  }

  sessionString() { return this.client.session.save(); }

  async connect() { await this.client.connect(); }

  /** true = logado; false = sessão encerrada pelo Telegram; lança erro se for problema de rede. */
  async sessaoValida() {
    try { await this.client.invoke(new Api.updates.GetState()); return true; }
    catch (e) {
      if (/AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED|AUTH_KEY_DUPLICATED/.test(e.errorMessage || '')) return false;
      throw e;
    }
  }

  async isAuthorized() {
    try { return await this.client.checkAuthorization(); } catch { return false; }
  }

  async me() {
    const u = await this.client.getMe();
    return { id: String(u.id), name: [u.firstName, u.lastName].filter(Boolean).join(' '), username: u.username || '', phone: u.phone || '' };
  }

  // ---------- Login em etapas (a interface pede telefone, código, senha 2FA) ----------
  async sendCode(phone) {
    const r = await this.client.sendCode({ apiId: this.apiId, apiHash: this.apiHash }, phone);
    this._login = { phone, hash: r.phoneCodeHash };
    return { viaApp: r.isCodeViaApp };
  }

  async signIn(code) {
    if (!this._login) throw new Error('יש לבקש תחילה קוד התחברות');
    try {
      const r = await this.client.invoke(new Api.auth.SignIn({
        phoneNumber: this._login.phone, phoneCodeHash: this._login.hash, phoneCode: String(code).trim(),
      }));
      if (r instanceof Api.auth.AuthorizationSignUpRequired) throw new Error('למספר זה אין חשבון Telegram. יש ליצור תחילה חשבון באפליקציית Telegram.');
      return { needPassword: false };
    } catch (e) {
      if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') return { needPassword: true };
      throw e;
    }
  }

  /**
   * Login por QR Code (igual ao Telegram Desktop/TeleDrive). Chama onQr(url, expiraEm) a cada token novo.
   * Resolve {needPassword} quando o usuário escaneia; rejeita se cancelado.
   */
  async qrLogin(onQr, cancel) {
    const creds = { apiId: this.apiId, apiHash: this.apiHash };
    let scanned = false;
    let wake = null;
    const handler = (u) => { if (u instanceof Api.UpdateLoginToken) { scanned = true; if (wake) wake(); } };
    this.client.addEventHandler(handler);
    const exportar = () => this.client.invoke(new Api.auth.ExportLoginToken({ apiId: creds.apiId, apiHash: creds.apiHash, exceptIds: [] }));
    const tratar = async (r) => {
      if (r instanceof Api.auth.LoginTokenMigrateTo) {
        await this.client._switchDC(r.dcId);
        r = await this.client.invoke(new Api.auth.ImportLoginToken({ token: r.token }));
      }
      if (r instanceof Api.auth.LoginTokenSuccess) return { done: true };
      return { done: false, token: r };
    };
    try {
      while (!cancel.cancelled) {
        let r;
        try { r = await exportar(); }
        catch (e) { if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') return { needPassword: true }; throw e; }
        const t = await tratar(r);
        if (t.done) return { needPassword: false };
        const tok = t.token;
        const url = 'tg://login?token=' + Buffer.from(tok.token).toString('base64url');
        onQr(url, tok.expires * 1000);
        // espera escanear, expirar (renova) ou cancelar
        const ms = Math.max(5000, Math.min(tok.expires * 1000 - Date.now() - 2000, 30000));
        await new Promise((res) => { wake = res; cancel.wake = res; setTimeout(res, ms); });
        wake = null;
        if (scanned) {
          scanned = false;
          try {
            const t2 = await tratar(await exportar());
            if (t2.done) return { needPassword: false };
          } catch (e) { if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') return { needPassword: true }; throw e; }
        }
      }
      throw Object.assign(new Error('התחברות באמצעות QR בוטלה'), { cancelled: true });
    } finally {
      this.client.removeEventHandler(handler);
    }
  }

  async checkPassword(password) {
    const pwd = await this.client.invoke(new Api.account.GetPassword());
    const srp = await computeCheck(pwd, password);
    await this.client.invoke(new Api.auth.CheckPassword({ password: srp }));
    return true;
  }

  async logout() {
    try { await this.client.invoke(new Api.auth.LogOut()); } catch {}
  }

  // ---------- Canal privado ----------
  /** Usa o canal salvo, procura um existente (marcado) ou cria um novo. */
  async ensureChannel(saved) {
    if (saved && saved.id && saved.hash) {
      this.peer = new Api.InputPeerChannel({ channelId: bigInt(saved.id), accessHash: bigInt(saved.hash) });
      try {
        await this.client.invoke(new Api.channels.GetChannels({ id: [new Api.InputChannel({ channelId: bigInt(saved.id), accessHash: bigInt(saved.hash) })] }));
        return { ...saved, created: false };
      } catch (e) { this.log('הערוץ השמור אינו תקין, מחפש ערוץ...', e.message); this.peer = null; }
    }
    // procura nos diálogos um canal criado pelo app
    for await (const d of this.client.iterDialogs({ limit: 500 })) {
      const ent = d.entity;
      if (ent instanceof Api.Channel && ent.creator && ent.title === CHANNEL_TITLE) {
        try {
          const full = await this.client.invoke(new Api.channels.GetFullChannel({ channel: ent }));
          if ((full.fullChat.about || '').includes(CHANNEL_MARK)) {
            this.peer = new Api.InputPeerChannel({ channelId: ent.id, accessHash: ent.accessHash });
            return { id: ent.id.toString(), hash: ent.accessHash.toString(), title: ent.title, created: false };
          }
        } catch {}
      }
    }
    const res = await this.client.invoke(new Api.channels.CreateChannel({
      title: CHANNEL_TITLE,
      about: `Tele2כונן storage. Do not delete the messages here. ${CHANNEL_MARK}`,
      broadcast: true,
    }));
    const ch = res.chats.find((c) => c instanceof Api.Channel);
    this.peer = new Api.InputPeerChannel({ channelId: ch.id, accessHash: ch.accessHash });
    return { id: ch.id.toString(), hash: ch.accessHash.toString(), title: ch.title, created: true };
  }

  // ---------- Envio ----------
  /** Envia um arquivo local como documento. Retorna {msgId, size}. */
  async uploadFile(localPath, displayName, caption, onProgress, ref) {
    const size = fs.statSync(localPath).size;
    const file = new CustomFile(displayName || path.basename(localPath), size, localPath);
    const msg = await this.client.sendFile(ref ? this._peerDe(ref) : this.peer, {
      file,
      caption: (caption || '').slice(0, 1000),
      forceDocument: true,
      workers: 8,
      progressCallback: onProgress ? (p) => onProgress(Number(p)) : undefined,
    });
    this._msgCache.set((ref ? `${ref.type}${ref.id || ''}` : 'tdc') + ':' + msg.id, { msg, at: Date.now() });
    return { msgId: msg.id, size };
  }

  /**
   * Envio direto, sem arquivo temporário: os bytes que chegam da unidade vão sendo mandados ao Telegram
   * em pedaços de 512 KB. 'tamanho' (se conhecido) evita guardar nada; sem ele, guarda até 10 MB na memória.
   * Retorna {escrever(buf), concluir(caption) -> {msgId, size, cx?}, cancelar()}.
   */
  novoEnvio({ nome, tamanho, ref, cifrar, onProgress }) {
    const tg = this; // שומרים הפניה לאחסון Telegram.
    const fileId = bigInt.randBetween(bigInt(1), bigInt('9223372036854775807')); // מזהה העלאה אקראי.
    const cif = cifrar ? novoCifrador(cifrar) : null; // מצפין GCM עצמאי לכל חלק.
    const conhecido = Number.isFinite(tamanho) && tamanho >= 0; // בודקים אם גודל הקובץ ידוע.
    const tamanhoCifradoConhecido = conhecido ? tamanho + (cif ? 16 * Math.ceil(tamanho / GCM_PLAIN_BLOCK) : 0) : null; // מחשבים גם את תגי האימות.
    let grande = conhecido ? tamanhoCifradoConhecido > UP_GRANDE : null; // בוחרים פרוטוקול העלאה לפי הגודל המוצפן.
    const totalConhecido = conhecido ? Math.max(1, Math.ceil(tamanhoCifradoConhecido / UP_PARTE)) : -1; // מספר מקטעי Telegram הצפויים.
    let pend = [], pendTam = 0, idx = 0, recebido = 0, cifradoRecebido = 0, enviado = 0, erro = null, cancelado = false; // מנהלים מוני קלט והעברה.
    const voando = new Set(); // עוקבים אחר בקשות Telegram פעילות.
    const mandar = (i, bytes, total) => {
      const p = (async () => {
        for (let t = 0; ; t++) {
          if (cancelado) throw new Error('ההעלאה בוטלה'); // מפסיקים שליחה לאחר ביטול.
          let sender;
          try {
            sender = await tg.client.getSender(tg.client.session.dcId); // בוחרים שרת Telegram.
            await sender.send(grande
              ? new Api.upload.SaveBigFilePart({ fileId, filePart: i, fileTotalParts: total, bytes })
              : new Api.upload.SaveFilePart({ fileId, filePart: i, bytes })); // שולחים מקטע מוצפן.
            enviado += bytes.length; // מעדכנים את כמות הבתים שנשלחה.
            if (onProgress) onProgress(enviado); // מדווחים על התקדמות ההעלאה.
            return;
          } catch (e) {
            if (e.seconds) { await new Promise((r) => setTimeout(r, Math.min(e.seconds, 60) * 1000)); continue; } // מכבדים הגבלת קצב.
            if (t < 8) { await new Promise((r) => setTimeout(r, 1000 * (t + 1))); continue; } // מנסים שוב במקרה של תקלה זמנית.
            throw e; // מעבירים הלאה כשל קבוע.
          }
        }
      })();
      voando.add(p); // רושמים את הבקשה הפעילה.
      p.catch((e) => { erro = erro || e; }).finally(() => voando.delete(p)); // שומרים שגיאה ומנקים את המעקב.
      return p;
    };
    const juntar = (n) => {
      const out = Buffer.allocUnsafe(n); // מקצים מאגר בגודל המקטע.
      let o = 0;
      while (o < n) {
        const b = pend[0], take = Math.min(b.length, n - o); // בוחרים כמה בתים לקחת מהמאגר הראשון.
        b.copy(out, o, 0, take); // מעתיקים את הבתים למאגר הפלט.
        o += take;
        if (take === b.length) pend.shift(); else pend[0] = b.subarray(take); // מסירים או מקצרים את המקטע שנצרך.
      }
      pendTam -= n; // מעדכנים את כמות הבתים שממתינים לשליחה.
      return out;
    };
    const despejar = async (fim) => {
      const pronto = () => {
        if (grande === null || pendTam === 0) return false; // ממתינים עד שנדע אם נדרשת העלאה גדולה.
        if (conhecido) return pendTam >= UP_PARTE || fim; // בגודל ידוע אפשר לשלוח גם את המקטע האחרון.
        return pendTam > UP_PARTE; // בגודל לא ידוע משאירים מקטע אחרון כדי למסור את הכמות הכוללת.
      };
      while (pronto()) {
        while (voando.size >= UP_PARALELO) await Promise.race(voando).catch(() => {}); // מגבילים מקביליות.
        if (erro) throw erro; // עוצרים אם אחת הבקשות נכשלה.
        mandar(idx++, juntar(Math.min(UP_PARTE, pendTam)), totalConhecido); // שולחים מקטע של עד 512 KiB.
      }
    };
    return {
      async escrever(buf) {
        if (erro) throw erro; // לא מקבלים נתונים לאחר כשל.
        if (!buf.length) return; // מתעלמים מקלט ריק.
        recebido += buf.length; // סופרים את גודל המידע המקורי.
        if (cif) buf = cif.cifrar(buf); // מצפינים ומקבלים רק רשומות GCM שלמות.
        if (!buf.length) return; // ממתינים אם המצפין עדיין צובר חלק מרשומה.
        cifradoRecebido += buf.length; // סופרים את גודל הנתונים המוצפנים כולל תגי האימות.
        pend.push(Buffer.from(buf)); pendTam += buf.length; // מוסיפים את הנתונים לתור השליחה.
        if (grande === null && cifradoRecebido > UP_GRANDE) grande = true; // מזהים קובץ גדול לפי הגודל המוצפן.
        await despejar(false); // שולחים מקטעים מוכנים.
      },
      async concluir(caption) {
        let metaCifra = null; // שומרים את נתוני האימות של החלק.
        if (cif) {
          const final = cif.finalizar(); // מצפינים את השארית ומפיקים אימות לגודל הקובץ.
          metaCifra = final.meta; // שומרים את המטא-נתונים שיידרשו לפתיחה.
          if (final.dados.length) {
            cifradoRecebido += final.dados.length; // סופרים גם את המקטע האחרון ואת תג האימות.
            pend.push(Buffer.from(final.dados)); pendTam += final.dados.length; // מוסיפים אותו לתור השליחה.
          }
        }
        if (grande === null) grande = cifradoRecebido > UP_GRANDE; // קובעים אם נדרשת העלאה גדולה גם בקלט ללא Content-Length.
        await despejar(true); // שולחים את כל המקטעים המלאים והאחרונים.
        if (!conhecido && pendTam > 0) {
          await Promise.all([...voando]).catch(() => {}); // ממתינים למקטעים הקודמים לפני קביעת הסכום הסופי.
          if (erro) throw erro; // עוצרים אם שליחה קודמת נכשלה.
          const total = idx + 1; // מחשבים את מספר המקטעים הסופי.
          await mandar(idx++, juntar(pendTam), grande ? total : -1); // שולחים את המקטע האחרון.
        }
        await Promise.all([...voando]).catch(() => {}); // ממתינים לכל ההעלאות.
        if (erro) throw erro; // לא ממשיכים לאחר כשל.
        if (conhecido && recebido !== tamanho) throw new Error(`העלאה לא מלאה (${recebido} מתוך ${tamanho} בתים)`); // מאמתים את גודל הקלט המקורי.
        if (!recebido) throw new Error('לא ניתן לשלוח קבצים ריקים ל־Telegram'); // לא יוצרים מסמך ריק.
        const partes = Math.max(idx, 1); // מחשבים את מספר מקטעי Telegram.
        const arq = grande ? new Api.InputFileBig({ id: fileId, parts: partes, name: nome }) : new Api.InputFile({ id: fileId, parts: partes, name: nome, md5Checksum: '' }); // בונים אובייקט קובץ מתאים.
        const ref2 = ref || null; // בוחרים ערוץ יעד.
        const msg = await tg.client.sendFile(ref2 ? tg._peerDe(ref2) : tg.peer, {
          file: arq, caption: (caption || '').slice(0, 1000), forceDocument: true,
          attributes: [new Api.DocumentAttributeFilename({ fileName: nome })],
        }); // מפרסמים את הקובץ שהועלה.
        tg._msgCache.set((ref2 ? `${ref2.type}${ref2.id || ''}` : 'tdc') + ':' + msg.id, { msg, at: Date.now() }); // שומרים הודעה במטמון.
        return cif ? { msgId: msg.id, size: recebido, cipherSize: cifradoRecebido, cx: metaCifra } : { msgId: msg.id, size: recebido }; // מחזירים גודל מקורי ונתוני GCM.
      },
      cancelar() { cancelado = true; }, // מסמנים את ההעלאה כמבוטלת.
      get recebido() { return recebido; }, // חושפים את גודל הקלט המקורי.
    };
  }

  /** Decifra (se o arquivo foi enviado com criptografia) um trecho lido no byte 'offset'. */
  _abrir(part, offset, buf) {
    if (!part || typeof part !== 'object' || !part.cx) return buf; // קובץ ללא הצפנה מוחזר כפי שהוא.
    if (!this.chave) throw Object.assign(new Error('קובץ זה מוצפן. הזינו את סיסמת ההצפנה בהגדרות כדי לפתוח אותו.'), { code: 'EACCES' }); // דורשים מפתח לפני פענוח.
    if (typeof part.cx === 'object') return aplicarGCM(this.chave, part.cx, offset, buf); // גרסה חדשה מאמתת כל מקטע ב-GCM.
    return aplicarCTR(this.chave, part.cx, offset, buf); // תמיכה לאחור בקבצים הישנים מסוג CTR.
  }

  async deleteMessages(ids, ref) {
    const list = [...new Set(ids)].filter((x) => Number.isInteger(x));
    if (ref && ref.type !== 'channel') return; // só apaga nos canais do TeleDisco
    const canal = ref ? new Api.InputChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) }) : this.peer;
    const pre = ref ? `channel${ref.id}` : 'tdc';
    for (let i = 0; i < list.length; i += 100) {
      const slice = list.slice(i, i + 100);
      await this.client.invoke(new Api.channels.DeleteMessages({ channel: canal, id: slice }));
      slice.forEach((id) => this._msgCache.delete(pre + ':' + id));
    }
  }

  // ---------- Pastas = canais privados ----------
  async criarCanal(titulo) {
    const res = await this.client.invoke(new Api.channels.CreateChannel({
      title: String(titulo).slice(0, 128),
      about: 'Tele2כונן folder. Whatever you send here shows up in the folder on your computer. #teledisco-pasta',
      broadcast: true,
    }));
    const ch = res.chats.find((c) => c instanceof Api.Channel);
    return { type: 'channel', id: ch.id.toString(), hash: ch.accessHash.toString() };
  }

  async renomearCanal(ref, titulo) {
    await this.client.invoke(new Api.channels.EditTitle({ channel: new Api.InputChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) }), title: String(titulo).slice(0, 128) }));
  }

  /** Encaminha mensagens (sem reenviar o arquivo). Retorna os novos ids na mesma ordem. */
  async encaminhar(deRef, ids, paraRef) {
    const r = await this.client.forwardMessages(this._peerDe(paraRef), { messages: ids, fromPeer: deRef ? this._peerDe(deRef) : this.peer, dropAuthor: true, silent: true });
    return ids.map((_, i) => (r[i] && r[i].id) || null);
  }

  /** Para cada id, true se a mensagem ainda existe com arquivo. */
  async mensagensExistem(ref, ids) {
    const msgs = await this.client.getMessages(this._peerDe(ref), { ids });
    return ids.map((_, i) => !!(msgs[i] && msgs[i].media && !(msgs[i] instanceof Api.MessageEmpty)));
  }

  async canalExiste(ref) {
    try {
      const r = await this.client.invoke(new Api.channels.GetChannels({ id: [new Api.InputChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) })] }));
      const c = r.chats && r.chats[0];
      return !!c && !(c instanceof Api.ChannelForbidden) && !c.left;
    } catch (e) {
      const m = e.errorMessage || '';
      if (/CHANNEL_INVALID|CHANNEL_PRIVATE|CHANNEL_PUBLIC_GROUP_NA/.test(m)) return false;
      return true; // erro de rede: na dúvida, não mexe
    }
  }

  /** Canais privados (não grupos) criados por você, menos o canal principal do TeleDisco. */
  async meusCanais() {
    const principal = this.peer && this.peer.channelId ? this.peer.channelId.toString() : null;
    const lista = [];
    for await (const d of this.client.iterDialogs({ limit: 2000 })) {
      const e = d.entity;
      if (!(e instanceof Api.Channel) || !e.broadcast || !e.creator || e.username || e.left) continue;
      if (e.id.toString() === principal) continue;
      lista.push({ id: e.id.toString(), hash: e.accessHash.toString(), title: e.title || 'Channel' });
    }
    return lista;
  }

  /** Todas as mensagens com arquivo de um canal, com id > minId. Gera {msg, info}. */
  async *varrerCanal(ref, minId) {
    for await (const msg of this.client.iterMessages(this._peerDe(ref), { minId: minId || 0, waitTime: 1 })) {
      if (!msg || !msg.media) continue;
      yield { msg, info: infoMidia(msg, { incluirCurtos: true }) };
    }
  }

  // ---------- Leitura ----------
  /** InputPeer de uma conversa (ref salvo no índice) ou o canal do TeleDisco. */
  _peerDe(ref) {
    if (!ref) return this.peer;
    if (ref.type === 'self') return new Api.InputPeerSelf();
    if (ref.type === 'channel') return new Api.InputPeerChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) });
    if (ref.type === 'chat') return new Api.InputPeerChat({ chatId: bigInt(ref.id) });
    if (ref.type === 'user') return new Api.InputPeerUser({ userId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) });
    throw new Error('שיחה לא מוכרת');
  }

  /** Aceita o número da mensagem (canal do TeleDisco) ou a parte do índice {msgId, chat, thumb}. */
  async _message(part, fresh) {
    const ref = typeof part === 'object' ? part.chat : null;
    const msgId = typeof part === 'object' ? part.msgId : part;
    const ck = (ref ? `${ref.type}${ref.id || ''}` : 'tdc') + ':' + msgId;
    const c = this._msgCache.get(ck);
    if (!fresh && c && Date.now() - c.at < 30 * 60 * 1000) return c.msg;
    const [msg] = await this.client.getMessages(this._peerDe(ref), { ids: [msgId] });
    if (!msg || !msg.media || !(msg.media.document || msg.media.photo)) {
      throw Object.assign(new Error(`ההודעה ${msgId} לא נמצאה (האם נמחקה ב־Telegram?)`), { code: 'ENOENT' });
    }
    this._msgCache.set(ck, { msg, at: Date.now() });
    return msg;
  }

  _localizacao(msg, part) {
    if (msg.media.document) {
      const doc = msg.media.document;
      return { dcId: doc.dcId, loc: new Api.InputDocumentFileLocation({ id: doc.id, accessHash: doc.accessHash, fileReference: doc.fileReference, thumbSize: '' }) };
    }
    const ph = msg.media.photo;
    const thumb = (typeof part === 'object' && part.thumb) || maiorFoto(ph).type;
    return { dcId: ph.dcId, loc: new Api.InputPhotoFileLocation({ id: ph.id, accessHash: ph.accessHash, fileReference: ph.fileReference, thumbSize: thumb }) };
  }

  async _getChunk(part, offset, state) {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const msg = await this._message(part, attempt > 0 && state.refRefresh);
        const { dcId: dcDoc, loc } = this._localizacao(msg, part);
        const dcId = state.dcId || dcDoc;
        const sender = await this.client.getSender(dcId);
        const r = await this.client.invokeWithSender(new Api.upload.GetFile({
          location: loc,
          offset: bigInt(offset),
          limit: CHUNK,
          precise: false,
          cdnSupported: false,
        }), sender);
        return Buffer.from(r.bytes);
      } catch (e) {
        const m = e.errorMessage || '';
        if (e.code === 'ENOENT') throw e;
        if (m.startsWith('FILE_REFERENCE')) { state.refRefresh = true; continue; }
        if (e.newDc || m.startsWith('FILE_MIGRATE')) { state.dcId = e.newDc; continue; }
        if (e.seconds) { await new Promise((r) => setTimeout(r, Math.min(e.seconds, 30) * 1000)); continue; }
        if (attempt < 4) { await new Promise((r) => setTimeout(r, 500 * (attempt + 1))); continue; }
        throw e;
      }
    }
    throw new Error('הורדת מקטע נכשלה');
  }

  // ---------- Cache de carregamento (prévias) ----------
  _chavePrev(part) {
    const ref = typeof part === 'object' ? part.chat : null;
    const id = typeof part === 'object' ? part.msgId : part;
    return (ref ? `${ref.type}${ref.id || ''}` : 'tdc') + ':' + id + (part && part.thumb ? ':' + part.thumb : '');
  }

  /** O 1º trecho de todo arquivo e o último (se o tamanho é conhecido) ficam guardados em disco. */
  _cacheavel(part, offset) {
    if (!this.previas) return false; // בלי מטמון אין מה לשמור.
    if (offset === 0) return true; // שומרים את תחילת הקובץ.
    const size = typeof part === 'object' ? part.size : 0; // גודל המידע המקורי.
    const gcm = !!(part && part.cx && typeof part.cx === 'object'); // מזהים פורמט GCM.
    const lastOffset = gcm ? Math.floor((size - 1) / GCM_PLAIN_BLOCK) * GCM_BLOCK : Math.floor((size - 1) / CHUNK) * CHUNK; // מחשבים את ההיסט האחרון בדיסק.
    if (size && offset === lastOffset) return true; // שומרים את המקטע האחרון.
    const r = this._regioes.get(this._chavePrev(part)); // בודקים אם נדרשת תמונת אזור.
    return !!r && r.has(offset); // מחזירים אם ההיסט מסומן לשמירה.
  }

  /** Trechos com os ícones de um .exe (até 6 MB), a partir do 1º trecho. */
  _anotarRegiao(part, buf0) {
    const r = regiaoIconesPE(buf0); // מאתרים את אזור המשאבים בקובץ PE.
    if (!r) return []; // אין אזור סמלים אם המבנה אינו מזוהה.
    const size = typeof part === 'object' ? part.size : 0; // גודל המידע המקורי.
    const gcm = part && typeof part.cx === 'object'; // מזהים חלק מוצפן ב-GCM.
    const plainBlock = gcm ? GCM_PLAIN_BLOCK : CHUNK; // בוחרים גודל מקטע גלוי.
    const offs = []; // אוספים היסטים להורדה.
    for (let o = Math.floor(r.inicio / plainBlock) * plainBlock; o < r.inicio + r.tam && offs.length < 6; o += plainBlock) {
      if (o > 0 && (!size || o < size)) offs.push(gcm ? Math.floor(o / plainBlock) * GCM_BLOCK : o); // ממירים להיסט מוצפן כשצריך.
    }
    if (offs.length) this._regioes.set(this._chavePrev(part), new Set(offs)); // שומרים את אזורי המשאבים.
    return offs; // מחזירים היסטים להורדה.
  }

  async _trecho(part, offset, state) {
    const anotar = (b) => { try { this._anotarRegiao(part, this._abrir(part, 0, b)); } catch {} }; // מפענחים את תחילת הקובץ לצורך סמלים.
    const cacheavel = this._cacheavel(part, offset); // בודקים אם המטמון תומך בפורמט החלק.
    if (cacheavel) {
      const b = await this.previas.ler(this._chavePrev(part), offset); // מנסים לקרוא עותק שמור.
      if (b) { if (offset === 0) anotar(b); return b; } // מחזירים נתון שמור אם קיים.
    }
    const buf = await this._getChunk(part, offset, state); // מורידים מקטע מוצפן מ-Telegram.
    if (offset === 0 && this.previas) anotar(buf); // מזהים סמלים בתחילת קובץ.
    if (cacheavel) this.previas.gravar(this._chavePrev(part), offset, buf).catch(() => {}); // שומרים רק פורמטים שנתמכים במטמון.
    return buf; // מחזירים את המקטע שהתקבל.
  }

  /**
   * Ao abrir uma pasta: busca de uma vez os dados das mensagens e baixa em segundo plano o começo
   * dos arquivos que o Windows lê para miniaturas/propriedades (fotos, vídeos, músicas, PDF, Office, .exe).
   */
  preaquecer(arquivos) {
    if (!this.previas) return;
    const RE = /\.(jpe?g|png|gif|webp|bmp|heic|tiff?|mp4|mkv|mov|avi|wmv|webm|m4v|3gp|mp3|m4a|flac|wav|ogg|opus|pdf|docx?|xlsx?|pptx?|exe|dll|epub|psd|zip|apk)$/i;
    const FIM = /\.(mp4|mov|m4v|3gp|mkv|webm|avi|pdf|docx|xlsx|pptx|epub|zip|apk)$/i; // índice/sumário no fim do arquivo
    const novos = [];
    for (const f of arquivos.slice(0, 300)) {
      if (!RE.test(f.path) || !f.parts || !f.parts.length) continue;
      const primeiro = f.parts[0]; // החלק הראשון של הקובץ.
      const pts = [{ part: primeiro, o: 0 }]; // תמיד מקדימים את תחילת הקובץ.
      const ult = f.parts[f.parts.length - 1]; // החלק האחרון בקובץ.
      const gcm = ult && typeof ult.cx === 'object'; // בודקים אם החלק האחרון מוצפן ב-GCM.
      const plainBlock = gcm ? GCM_PLAIN_BLOCK : CHUNK; // גודל מקטע גלוי לפי שיטת ההצפנה.
      if (FIM.test(f.path) && ult.size > plainBlock) {
        const logicalOffset = Math.floor((ult.size - 1) / plainBlock) * plainBlock; // ההיסט של המקטע האחרון במידע המקורי.
        const cipherOffset = gcm ? Math.floor(logicalOffset / plainBlock) * GCM_BLOCK : logicalOffset; // ממירים להיסט Telegram.
        pts.push({ part: ult, o: cipherOffset }); // מקדימים גם את סוף הקובץ.
      }
      for (const x of pts) {
        const k = this._chavePrev(x.part) + '@' + x.o;
        if (this._naFila.has(k)) continue;
        this._naFila.add(k);
        novos.push({ ...x, k });
      }
    }
    if (!novos.length) return;
    this._filaPrev = novos.concat(this._filaPrev).slice(0, 600); // pasta aberta agora tem prioridade
    this._aquecerMensagens(novos.map((x) => x.part)).catch(() => {}).finally(() => this._rodarFila());
  }

  async _aquecerMensagens(partes) {
    const grupos = new Map();
    for (const pt of partes) {
      const ref = pt.chat || null;
      const ck = (ref ? `${ref.type}${ref.id || ''}` : 'tdc') + ':' + pt.msgId;
      const c = this._msgCache.get(ck);
      if (c && Date.now() - c.at < 30 * 60 * 1000) continue;
      const g = JSON.stringify(ref);
      if (!grupos.has(g)) grupos.set(g, { ref, ids: [] });
      grupos.get(g).ids.push(pt.msgId);
    }
    for (const { ref, ids } of grupos.values()) {
      for (let i = 0; i < ids.length; i += 100) {
        const lote = ids.slice(i, i + 100);
        const msgs = await this.client.getMessages(this._peerDe(ref), { ids: lote });
        msgs.forEach((m) => {
          if (m && m.media && (m.media.document || m.media.photo)) this._msgCache.set((ref ? `${ref.type}${ref.id || ''}` : 'tdc') + ':' + m.id, { msg: m, at: Date.now() });
        });
      }
    }
  }

  _rodarFila() {
    while (this._trabalhando < 3 && this._filaPrev.length) {
      const x = this._filaPrev.shift();
      this._trabalhando++;
      (async () => {
        const buf = await this._trecho(x.part, x.o, {});
        if (x.o === 0) { // .exe: já busca também o pedaço onde ficam os ícones
          let claro = null; try { claro = this._abrir(x.part, 0, buf); } catch {}
          const extra = this._anotarRegiao(x.part, claro).map((o) => ({ part: x.part, o, k: this._chavePrev(x.part) + '@' + o }))
            .filter((y) => !this._naFila.has(y.k));
          extra.forEach((y) => this._naFila.add(y.k));
          this._filaPrev = extra.concat(this._filaPrev);
        }
      })().catch(() => {}).finally(() => { this._trabalhando--; this._naFila.delete(x.k); this._rodarFila(); });
    }
  }

  /** Lê bytes [start, end] (inclusivo) de uma parte. Gerador assíncrono de Buffers, com downloads em paralelo. */
  async *readRange(part, start, end) {
    if (end < start) return; // אין טווח לקריאה.
    if (part && part.cx && !this.chave) this._abrir(part, 0, Buffer.alloc(0)); // מציגים שגיאה ברורה אם חסרה סיסמה.
    const gcm = part && typeof part.cx === 'object'; // מזהים את פורמט GCM החדש.
    const plainBlock = gcm ? GCM_PLAIN_BLOCK : CHUNK; // גודל מקטע במידע המקורי.
    const first = Math.floor(start / plainBlock) * plainBlock; // מיישרים לתחילת מקטע גלוי.
    const offsets = []; // רשימת היסטים לוגיים.
    for (let o = first; o <= end; o += plainBlock) offsets.push(o); // אוספים את כל המקטעים הנדרשים.
    const state = {}; // מצב הורדה משותף לרענון הפניות.
    const pending = []; // הורדות שהתחילו וטרם עובדו.
    let next = 0; // המקטע הבא להתחלה.
    let paralelo = 1, lidos = 0; // מתחילים בהורדה סדרתית ומגבירים בהמשך.
    const launch = () => {
      while (pending.length < paralelo && next < offsets.length) {
        const o = offsets[next++]; // ההיסט במידע המקורי.
        const cipherOffset = gcm ? Math.floor(o / plainBlock) * GCM_BLOCK : o; // ההיסט המקביל בנתונים שב-Telegram.
        pending.push({ o, cipherOffset, p: this._trecho(part, cipherOffset, state) }); // מתחילים הורדה של הרשומה.
      }
    };
    launch(); // מתחילים את המקטע הראשון.
    while (pending.length) {
      const { o, cipherOffset, p } = pending.shift(); // לוקחים את המקטע הבא לפי הסדר.
      const buf = this._abrir(part, cipherOffset, await p); // מאמתים ומפענחים לפני חשיפת מידע.
      if (++lidos >= 2) paralelo = PARALLEL; // מגבירים מקביליות לאחר שהקריאה נראית רציפה.
      launch(); // מתחילים הורדות נוספות.
      const s = Math.max(start - o, 0); // תחילת החיתוך בתוך המקטע.
      const e = Math.min(end - o + 1, buf.length); // סוף החיתוך בתוך המקטע.
      if (s < e) yield buf.subarray(s, e); // מחזירים רק את הבתים שהתבקשו.
      if (buf.length < plainBlock) break; // הגענו למקטע האחרון.
    }
  }

  // ---------- Sincronização: conversas e mídia ----------
  /** Mensagens Salvas + canais e grupos da conta (menos o canal do próprio TeleDisco). */
  async listarConversas() {
    const meuCanal = this.peer && this.peer.channelId ? this.peer.channelId.toString() : null;
    const lista = [{ key: 'self', title: 'Saved Messages', kind: 'salvas', ref: { type: 'self' }, criador: true }];
    for await (const d of this.client.iterDialogs({ limit: 2000 })) {
      const e = d.entity;
      if (e instanceof Api.Channel) {
        if (e.left || e.id.toString() === meuCanal) continue;
        lista.push({ key: 'c' + e.id, title: e.title || 'Untitled', kind: e.megagroup ? 'grupo' : 'canal', ref: { type: 'channel', id: e.id.toString(), hash: e.accessHash.toString() }, criador: !!e.creator, admin: !!e.adminRights, privado: !e.username });
      } else if (e instanceof Api.Chat) {
        if (e.deactivated || e.left || e.migratedTo) continue;
        lista.push({ key: 'g' + e.id, title: e.title || 'Untitled', kind: 'grupo', ref: { type: 'chat', id: e.id.toString() }, criador: !!e.creator, admin: !!e.adminRights, privado: true });
      }
    }
    return lista;
  }

  /** Percorre fotos, vídeos, arquivos e músicas de uma conversa com id > minId. Gera {msg, info}. */
  async *varrerMidia(ref, minId) {
    const peer = ref.type === 'self' ? 'me' : this._peerDe(ref);
    const vistos = new Set();
    const filtros = [new Api.InputMessagesFilterPhotoVideo(), new Api.InputMessagesFilterDocument(), new Api.InputMessagesFilterMusic()];
    for (const filter of filtros) {
      for await (const msg of this.client.iterMessages(peer, { filter, minId: minId || 0, waitTime: 1 })) {
        if (!msg || vistos.has(msg.id)) continue;
        vistos.add(msg.id);
        yield { msg, info: infoMidia(msg) };
      }
    }
  }

  // ---------- Backup do índice dentro do próprio canal ----------
  async backupIndex(json) {
    const buf = Buffer.from(JSON.stringify(json));
    const envio = this.novoEnvio({ nome: INDEX_FILE_NAME, tamanho: buf.length });
    for (let o = 0; o < buf.length; o += UP_PARTE) await envio.escrever(buf.subarray(o, o + UP_PARTE));
    const { msgId } = await envio.concluir(`${CHANNEL_MARK} index rev ${json.rev}`);
    try { await this.client.invoke(new Api.messages.UpdatePinnedMessage({ peer: this.peer, id: msgId, silent: true })); } catch {}
    return msgId;
  }

  /** Procura o backup de índice mais recente no canal. Se for o mesmo ou mais antigo que 'conhecido', não baixa. */
  async findLatestIndex(conhecido) {
    const achar = (msgs) => {
      let best = null;
      for (const m of msgs || []) {
        const name = m.media?.document?.attributes?.find((a) => a.fileName)?.fileName;
        if (name !== INDEX_FILE_NAME) continue;
        if (!best || m.id > best.id) best = m;
      }
      return best;
    };
    // Read recent channel timeline first (avoids Telegram server-side search indexing lag after upload)
    let best = achar(await this.client.getMessages(this.peer, { limit: 30 }));
    if (!best) best = achar(await this.client.getMessages(this.peer, { limit: 30, search: INDEX_FILE_NAME }));
    if (!best) return null;
    if (conhecido && best.id <= conhecido) return { msgId: best.id, igual: true };
    const buf = await this.client.downloadMedia(best, {});
    const data = JSON.parse(Buffer.from(buf).toString('utf8'));
    return { msgId: best.id, data };
  }

  async disconnect() { try { await this.client.disconnect(); } catch {} }
}

function maiorFoto(ph) {
  let melhor = { type: 'x', size: 0 };
  for (const sz of ph.sizes || []) {
    if (sz instanceof Api.PhotoStrippedSize || sz instanceof Api.PhotoPathSize || sz instanceof Api.PhotoCachedSize) continue;
    const tam = sz.sizes ? Math.max(...sz.sizes) : sz.size || 0;
    if (sz.type && tam >= melhor.size) melhor = { type: sz.type, size: tam };
  }
  return melhor;
}

const EXT_MIME = { 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/x-matroska': '.mkv', 'video/webm': '.webm', 'audio/mpeg': '.mp3', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/x-flac': '.flac', 'audio/flac': '.flac', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf', 'application/zip': '.zip', 'application/vnd.android.package-archive': '.apk' };

function dataNome(msg) {
  const d = new Date((msg.date || 0) * 1000);
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}

/** Nome, tamanho e tipo do arquivo de uma mensagem; null se não for arquivo (figurinha, e voz/GIF/vídeo redondo quando incluirCurtos=false). */
function infoMidia(msg, { incluirCurtos = false } = {}) {
  const m = msg.media;
  if (!m) return null;
  if (m.photo && m.photo.sizes) {
    const f = maiorFoto(m.photo);
    if (!f.size) return null;
    return { name: `foto_${dataNome(msg)}_${msg.id}.jpg`, size: f.size, mime: 'image/jpeg', thumb: f.type };
  }
  const doc = m.document;
  if (!doc || !doc.attributes) return null;
  const at = (cls) => doc.attributes.find((a) => a instanceof cls);
  if (at(Api.DocumentAttributeSticker)) return null;
  const animated = at(Api.DocumentAttributeAnimated);
  if (!incluirCurtos && animated) return null;
  const audio = at(Api.DocumentAttributeAudio);
  if (!incluirCurtos && audio && audio.voice) return null;
  const video = at(Api.DocumentAttributeVideo);
  if (!incluirCurtos && video && video.roundMessage) return null;
  const mime = (doc.mimeType || '').split(';')[0].trim().toLowerCase();
  let name = at(Api.DocumentAttributeFilename)?.fileName;
  if (!name && audio && (audio.performer || audio.title)) name = [audio.performer, audio.title].filter(Boolean).join(' - ') + (EXT_MIME[mime] || '.mp3');
  if (!name) name = `${video ? 'video' : animated ? 'gif' : audio ? 'audio' : 'file'}_${dataNome(msg)}_${msg.id}${EXT_MIME[mime] || ''}`;
  return { name, size: Number(doc.size), mime };
}

/**
 * Checks an app key against Telegram before it gets saved: connects with an empty session and asks
 * for the server config. A bad api_id/api_hash is refused on that first call, so a typo is caught
 * right there instead of leaving the user in front of a QR code that never loads.
 */
async function validarChave(apiId, apiHash) {
  const id = Number(String(apiId || '').trim());
  const hash = String(apiHash || '').trim().toLowerCase();
  if (!Number.isInteger(id) || id <= 0) throw new Error('api_id חייב להיות מספר.');
  if (!/^[0-9a-f]{32}$/.test(hash)) throw new Error('api_hash חייב להכיל 32 תווים הקסדצימליים (0–9, a–f).');
  const c = new TelegramClient(new StringSession(''), id, hash, {
    connectionRetries: 1, autoReconnect: false, deviceModel: 'Tele2Drive', appVersion: '0.11.1', systemVersion: 'Windows',
  });
  c.setLogLevel('error');
  try {
    await c.connect();
    // auth.exportLoginToken is the one cheap call that really checks the pair: it is what the QR
    // login uses, needs no phone number, and Telegram answers API_ID_INVALID for a wrong key.
    // (help.getConfig and users.getFullUser accept any api_id, so they are useless for this.)
    await c.invoke(new Api.auth.ExportLoginToken({ apiId: id, apiHash: hash, exceptIds: [] }));
    return true;
  } catch (e) {
    const m = String((e && (e.errorMessage || e.message)) || e);
    if (/API_ID/i.test(m)) throw new Error('Telegram דחתה את מפתח האפליקציה (API_ID_INVALID). בדקו את api_id ואת api_hash באתר my.telegram.org.');
    if (/FLOOD/i.test(m)) throw new Error('Telegram ביקשה להמתין מעט. נסו שוב בעוד כמה דקות.');
    throw new Error('לא ניתן ליצור קשר עם Telegram כדי לבדוק את המפתח: ' + m);
  } finally {
    try { await c.disconnect(); } catch (e) { /* nothing to do */ }
  }
}

module.exports = { regiaoIconesPE, infoMidia, TelegramStorage, validarChave, CHANNEL_TITLE, INDEX_FILE_NAME };
