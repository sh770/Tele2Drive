'use strict';
const { app, BrowserWindow, ipcMain, Tray, Menu, shell, safeStorage, nativeImage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url'); // יצירת כתובת מקומית מדויקת לאימות מקור IPC.
const { verifyWinFsp } = require('./src/vendor-verify'); // אימות MSI לפני הפעלת מתקין WinFsp.
const { Engine } = require('./src/engine');
const { validarChave } = require('./src/telegram');
const { spawn } = require('child_process');
const { winfspInstalled } = require('./src/mount');
const atualizacao = require('./src/atualizacao');
const { SecretStore } = require('./src/secret-store'); // אחסון סודות באמצעות DPAPI.

// The public build ships without an app key, so it keeps its own data folder: it can sit next
// to the personal build without sharing settings, login or index. This must run BEFORE the
// single-instance lock, because that lock is keyed on the userData path.
const VARIANTE = require('./package.json').variant;
if (VARIANTE === 'public') app.setPath('userData', app.getPath('userData') + '-public');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

// Versão portátil: guarda tudo ao lado do .exe
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
const dataDir = portableDir ? path.join(portableDir, 'Tele2Drive-dados') : path.join(app.getPath('userData'), 'dados');
fs.mkdirSync(dataDir, { recursive: true });
const configFile = path.join(dataDir, 'config.json');
const rclonePath = app.isPackaged ? path.join(process.resourcesPath, 'vendor', 'rclone.exe') : path.join(__dirname, 'vendor', 'rclone.exe');
const iconPath = path.join(__dirname, 'assets', 'icon.ico');
const winfspMsi = app.isPackaged ? path.join(process.resourcesPath, 'vendor', 'winfsp.msi') : path.join(__dirname, 'vendor', 'winfsp.msi');

// ---------- Config עם סודות מוצפנים באמצעות Windows DPAPI ----------
// סודות חדשים נשמרים רק באמצעות Electron SafeStorage; אין יצירת מפתח לצד הנתונים.
const SECRET_KEYS = ['apiHash', 'session', 'chaveCifra']; // שדות שמכילים מידע רגיש.
const naoLidos = {}; // סודות שלא ניתן לפענח נשמרים כפי שהם כדי למנוע אובדן מידע.
const secretStore = new SecretStore({ dataDir, safeStorage }); // מנהל הסודות המשותף לתהליך הראשי.
// קובץ היומן נשאר בתיקיית הנתונים לצורכי אבחון.
const arqRegistro = path.join(dataDir, 'registro.log');
function registrar(line) {
  try {
    const st = fs.statSync(arqRegistro); // בודקים את גודל היומן הקיים.
    if (st.size > 1024 * 1024) fs.renameSync(arqRegistro, arqRegistro + '.1'); // מסובבים יומן גדול.
  } catch {}
  try { fs.appendFileSync(arqRegistro, line + '\r\n'); } catch {} // רושמים הודעה בלי להפיל את התוכנה.
}

function lerArquivoConfig() {
  for (const f of [configFile, configFile + '.bak']) {
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8')); // מנסים לקרוא את קובץ ההגדרות.
      if (f !== configFile) registrar('config.json אינו קריא: נעשה שימוש בעותק הגיבוי'); // מתעדים שימוש בגיבוי.
      return j; // מחזירים את ההגדרות התקינות הראשונות.
    } catch (e) {
      if (e.code !== 'ENOENT') registrar(`${path.basename(f)} אינו קריא: ${e.message}`); // מתעדים קובץ פגום.
    }
  }
  return {}; // מתחילים עם הגדרות ריקות רק אם אין קובץ תקין.
}

function loadConfig() {
  const raw = lerArquivoConfig(); // קוראים את ההגדרות הגולמיות מהדיסק.
  const cfg = { ...raw }; // יוצרים עותק עבודה.
  let precisaMigrar = false; // מסמנים סודות ישנים שדורשים שמירה מחדש.
  let precisaLimpar = false; // מסמנים סודות גלויים שיש להסיר אם DPAPI אינו זמין.
  const dpapiAvailable = safeStorage.isEncryptionAvailable(); // בודקים פעם אחת אם DPAPI זמין.
  registrar(`--- הפעלה v${app.getVersion()} (${app.isPackaged ? 'מותקן' : 'פיתוח'}) נתונים=${dataDir} הצפנה=${dpapiAvailable}`); // מתעדים זמינות DPAPI.
  for (const k of SECRET_KEYS) {
    if (raw[k + 'Enc']) {
      if (raw[k] && !dpapiAvailable) precisaLimpar = true; // מסירים שדה גלוי כפול גם אם אין אפשרות לפענח כרגע.
      if (String(raw[k + 'Enc']).startsWith('l1:') && dpapiAvailable) precisaMigrar = true; // ממירים גם הצפנה ישנה למנגנון DPAPI.
      if (raw[k] && dpapiAvailable) precisaMigrar = true; // מסירים גם שדה גלוי כפול אם נשאר מקובץ ישן.
      if (String(raw[k + 'Enc']).startsWith('l1:') && !dpapiAvailable) {
        cfg[k] = ''; // לא משתמשים בסוד legacy בלי הגנת DPAPI זמינה.
        naoLidos[k] = raw[k + 'Enc']; // משמרים את הערך המוצפן עד שניתן יהיה להמירו.
        registrar(`${k}: DPAPI אינו זמין; הסוד הישן נשמר מוצפן אך לא נטען.`);
      } else {
        try {
          cfg[k] = secretStore.decrypt(raw[k + 'Enc'], k); // מפענחים DPAPI או פורמט legacy קיים.
          registrar(`${k}: נקרא (${cfg[k].length})`); // מתעדים קריאה בלי לרשום את הסוד.
        } catch (e) {
          cfg[k] = ''; // לא משתמשים בסוד שלא הצלחנו לפענח.
          naoLidos[k] = raw[k + 'Enc']; // שומרים את הערך המוצפן כדי לא למחוק אותו.
          registrar(`${k}: הפענוח נכשל (הערך נשמר בקובץ): ${e.message}`); // מתעדים את סיבת הכשל.
        }
      }
      delete cfg[k + 'Enc']; // שומרים במבנה העבודה רק את הערך המפוענח.
    } else if (raw[k]) {
      registrar(`${k}: נמצא סוד ישן בטקסט גלוי`); // מתעדים סוד ישן בלי לחשוף את ערכו.
      if (dpapiAvailable) precisaMigrar = true; // מבצעים הצפנה מיידית אם DPAPI זמין.
      else {
        cfg[k] = ''; // לא משתמשים בסוד גלוי כאשר DPAPI אינו זמין.
        precisaLimpar = true; // מסירים אותו מהקובץ ומהגיבוי.
        registrar(`אזהרה: DPAPI אינו זמין; ${k} הוסר מהטעינה ויימחק מההגדרות. יהיה צורך להתחבר מחדש.`);
      }
    }
  }
  if (precisaMigrar || precisaLimpar) {
    try {
      saveConfig(cfg); // כותבים מחדש את ההגדרות כך שהסודות יישמרו מוצפנים גם בקובץ הגיבוי.
      if (precisaMigrar) registrar('סודות ישנים הוצפנו אוטומטית באמצעות Windows DPAPI.');
      if (precisaLimpar) registrar('סודות גלויים הוסרו מההגדרות כי DPAPI אינו זמין; התחברו מחדש לאחר ש-DPAPI יהיה זמין.');
      const hasUnreadLegacy = Object.values(naoLidos).some((value) => String(value).startsWith('l1:')); // בודקים אם נשאר סוד ישן שלא הצלחנו לפענח.
      if (precisaMigrar && !hasUnreadLegacy) {
        try {
          fs.unlinkSync(path.join(dataDir, 'chave-local.bin')); // מסירים את המפתח המקומי לאחר שכל סודות legacy הומרו.
          registrar('מפתח ההצפנה המקומי הישן הוסר לאחר ההמרה ל-DPAPI.');
        } catch (removeError) {
          if (removeError.code !== 'ENOENT') registrar('לא ניתן להסיר את מפתח ההצפנה הישן: ' + removeError.message);
        }
      }
    } catch (e) {
      registrar('לא ניתן להשלים הצפנת סודות ישנים: ' + e.message); // מתעדים כשל בלי לרשום ערכים רגישים.
      registrar('אזהרה: בדקו שגם config.json.bak אינו מכיל סודות גלויים לפני העתקה או גיבוי של תיקיית הנתונים.'); // מזהירים מפני גיבוי ישן שלא עודכן.
    }
  }
  return cfg; // מחזירים הגדרות לשימוש המנוע.
}

function saveConfig(cfg) {
  const out = { ...cfg }; // יוצרים אובייקט שמיועד לדיסק.
  for (const k of SECRET_KEYS) {
    if (out[k]) {
      out[k + 'Enc'] = secretStore.encrypt(out[k], k); // מצפינים סוד רק באמצעות DPAPI או משמרים ערך legacy ללא שינוי.
      delete naoLidos[k]; // הסוד נשמר בהצלחה ולכן אין צורך לשמר ערך קודם.
    } else if (naoLidos[k]) {
      out[k + 'Enc'] = naoLidos[k]; // שומרים ciphertext שלא ניתן לפענח כדי למנוע אובדן חשבון.
    }
    delete out[k]; // לעולם לא כותבים את הסוד הגלוי לקובץ.
  }
  const txt = JSON.stringify(out, null, 2); // ממירים את ההגדרות ל-JSON.
  const tmp = configFile + '.tmp'; // כותבים קודם לקובץ זמני.
  fs.writeFileSync(tmp, txt); // שומרים את הנתונים החדשים.
  fs.renameSync(tmp, configFile); // מחליפים את קובץ ההגדרות באופן אטומי ככל האפשר.
  const backupTmp = configFile + '.bak.tmp'; // מכינים קובץ זמני נפרד לגיבוי.
  try {
    fs.writeFileSync(backupTmp, txt); // כותבים גיבוי מוצפן; כשל כתיבה חייב להיות גלוי.
    fs.renameSync(backupTmp, configFile + '.bak'); // מחליפים את הגיבוי רק לאחר שהכתיבה הושלמה.
  } catch (e) {
    try { fs.unlinkSync(backupTmp); } catch {} // מסירים קובץ זמני חלקי.
    try { fs.unlinkSync(configFile + '.bak'); } catch {} // מסירים גיבוי ישן שעלול להכיל סודות גלויים.
    throw e; // לא מדווחים שהשמירה הושלמה אם הגיבוי לא הוחלף.
  }
}

let win = null;
let tray = null;
let engine = null;
let quitting = false;
let config = {};
const rendererPath = path.join(__dirname, 'renderer', 'index.html'); // הנתיב היחיד שממנו מותר לממשק לשלוח IPC.
const rendererUrl = pathToFileURL(rendererPath).href; // ממירים את הנתיב לכתובת file:// מדויקת.

function isTrustedIpcSender(event) {
  return !!(win && !win.isDestroyed() && event.sender === win.webContents
    && event.senderFrame && event.senderFrame === win.webContents.mainFrame
    && event.senderFrame.url === rendererUrl); // מקבלים IPC רק מהחלון הראשי ומהקובץ המקומי.
}

function isAllowedExternalUrl(raw) {
  try {
    const url = new URL(raw); // מנתחים את כתובת היעד.
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false; // דוחים פרוטוקול, פרטי משתמש ופורט לא צפויים.
    const githubRelease = url.hostname.toLowerCase() === 'github.com' && url.pathname.startsWith(`/${atualizacao.REPO}/releases/`); // מתירים רק עמודי גרסאות של המאגר שהוגדר.
    const telegramPortal = url.hostname.toLowerCase() === 'my.telegram.org'; // מתירים את פורטל המפתחים הרשמי של Telegram.
    return githubRelease || telegramPortal; // כל יעד אחר נדחה.
  } catch { return false; } // דוחים כתובת לא תקינה.
}

function send(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); }

function createWindow() {
  win = new BrowserWindow({
    width: 1040, height: 700, minWidth: 760, minHeight: 540,
    backgroundColor: '#070b12',
    title: 'Tele2Drive',
    icon: iconPath,
    autoHideMenuBar: true,
    show: !process.argv.includes('--oculto'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (isAllowedExternalUrl(url)) shell.openExternal(url); return { action: 'deny' }; }); // חלונות חדשים נפתחים רק באתרים מאושרים.
  win.webContents.on('will-navigate', (e) => e.preventDefault()); // מונעים ניווט מתוך חלון האפליקציה.
  win.webContents.on('will-redirect', (e) => e.preventDefault()); // מונעים הפניה לכתובת חיצונית בתוך החלון.
  if (process.env.TELEDISCO_SHOT && !app.isPackaged) { // dev only: save a screenshot and exit
    win.webContents.on('did-finish-load', () => setTimeout(async () => {
      if (process.env.TELEDISCO_SHOT_TAB) {
        const shotTab = JSON.stringify(String(process.env.TELEDISCO_SHOT_TAB)); // מקודדים את הערך כ-JavaScript literal בטוח.
        await win.webContents.executeJavaScript(
          `(() => { const tab = ${shotTab}; const b = [...document.querySelectorAll('.nav')].find((x) => x.dataset.tela === tab); if (b) b.click(); })()`
        ).catch(() => {});
        await new Promise((r) => setTimeout(r, 700));
      }
      fs.writeFileSync(process.env.TELEDISCO_SHOT, (await win.webContents.capturePage()).toPNG());
      quitting = true; app.exit(0);
    }, 2500));
  }
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (!config.trayHintShown && tray) {
      tray.displayBalloon({ title: 'Tele2Drive', content: 'התוכנה עדיין פועלת באזור ההודעות. הכונן נשאר מחובר.', iconType: 'info' });
      config.trayHintShown = true; saveConfig(config);
    }
  });
}

function updateTray(state) {
  if (!tray) return;
  const m = state && state.mounted;
  tray.setToolTip(m ? `Tele2Drive — כונן ${m.letter}: מחובר` : 'Tele2Drive');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'פתיחת Tele2Drive', click: () => { win.show(); win.focus(); } },
    m ? { label: `פתיחת כונן ${m.letter}:`, click: () => shell.openPath(`${m.letter}:\\`) } : { label: 'חיבור הכונן', enabled: state && state.status === 'conectado', click: () => doMount() },
    m ? { label: 'ניתוק הכונן', click: () => engine.unmount() } : { type: 'separator' },
    { type: 'separator' },
    { label: 'יציאה', click: () => quitApp() },
  ]));
}

// ---------- WinFsp (vem junto no app): sem ele a unidade fica limitada a arquivos de 50 MB ----------
let instalandoWinfsp = null;
function instalarWinfsp() {
  if (winfspInstalled()) return Promise.resolve(true); // אם WinFsp כבר מותקן אין צורך להפעיל מתקין.
  if (!fs.existsSync(winfspMsi)) return Promise.resolve(false); // בלי קובץ התקנה עוברים למצב המוגבל.
  if (instalandoWinfsp) return instalandoWinfsp; // מונעים הפעלה מקבילה של שני מתקינים.
  instalandoWinfsp = (async () => {
    try {
      await verifyWinFsp(winfspMsi); // מאמתים את ה-Hash לפני הרצת MSI.
      engine.log('מתקין את WinFsp (רכיב הכונן). אשרו את ההודעה של Windows...');
      const code = await new Promise((resolve) => {
        const p = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'msiexec.exe'), ['/i', winfspMsi, '/passive', '/norestart'], { windowsHide: false }); // מפעילים רק את קובץ ה-MSI המאומת.
        p.on('error', () => resolve(-1)); // מתעדים כשל בהפעלת msiexec.
        p.on('exit', resolve); // ממתינים לסיום המתקין.
      });
      const ok = winfspInstalled(); // בודקים בפועל אם WinFsp הותקן.
      engine.log(ok ? 'WinFsp הותקן: אין מגבלת גודל לקבצים בכונן.' : `התקנת WinFsp נכשלה (קוד ${code}). הכונן יפעל במצב מוגבל.`);
      return ok; // מחזירים את מצב ההתקנה.
    } catch (e) {
      engine.log('אימות WinFsp נכשל; המתקין לא הופעל: ' + e.message); // לא מריצים MSI שלא עבר אימות.
      return false; // ממשיכים במצב Windows המוגבל.
    } finally {
      instalandoWinfsp = null; // מאפשרים ניסיון חדש בעתיד.
      if (engine) engine._emit(); // מעדכנים את הממשק.
    }
  })();
  return instalandoWinfsp; // מחזירים את תוצאת ההתקנה המשותפת.
}

async function doMount(letter) {
  if (engine.mounter.letter) return engine.state();
  // primeira montagem sem WinFsp: instala sozinho (uma vez; depois só pelo botão)
  if (!winfspInstalled() && !config.winfspPerguntado) {
    config.winfspPerguntado = true; saveConfig(config);
    await instalarWinfsp();
  }
  try { return await engine.mount(letter); }
  catch (e) { engine.log('שגיאה בחיבור הכונן:', e.message); throw e; }
}

async function quitApp() {
  const busy = engine && engine.server && [...engine.server.active.values()].some((a) => a.type === 'enviando' || a.type === 'recebendo');
  if (busy) {
    const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['המתנה', 'יציאה בכל זאת'], defaultId: 0, cancelId: 0, title: 'העלאה מתבצעת', message: 'קבצים נשלחים כעת ל־Telegram. אם תצאו, ההעתקות יופסקו ו־Windows תציג הודעה שהן לא הושלמו. פשוט העתיקו אותם שוב מאוחר יותר.' });
    if (r.response === 0) return;
  }
  quitting = true;
  try { await engine.shutdown(); } catch {}
  app.quit();
}

app.whenReady().then(async () => {
  app.setAppUserModelId('com.dimzfrantic.tele2drive');
  config = loadConfig();
  engine = new Engine({
    dataDir, rclonePath, config,
    saveConfig: (c) => { config = c; saveConfig(c); },
    log: (line) => { console.log(line); registrar(line); },
    onState: (s) => { send('estado', s); updateTray(s); },
  });
  // depois de qualquer login (QR, telefone ou reconexão) monta a unidade sozinho
  engine.onLoggedIn = () => { if (config.autoMount !== false) doMount().then(() => engine.refreshLetters()).catch(() => {}); };
  createWindow();
  tray = new Tray(nativeImage.createFromPath(iconPath));
  tray.on('click', () => { win.show(); win.focus(); });
  updateTray(engine.state());
  engine.refreshLetters();

  // reconecta sozinho e monta se estava configurado
  try {
    await engine.resume();
  } catch (e) { engine.log('החיבור מחדש נכשל:', e.message); }
  engine.refreshLetters();
});

app.on('second-instance', () => { if (win) { win.show(); win.focus(); } });
app.on('before-quit', (e) => { if (!quitting) { e.preventDefault(); quitApp(); } });

// ---------- IPC (só invoke; o renderer não tem Node) ----------
const wrap = (fn) => async (event, ...args) => {
  if (!isTrustedIpcSender(event)) return { ok: false, error: 'בקשת IPC ממקור לא מורשה.' }; // דוחים קריאה מכל חלון או מסגרת שאינם הממשק המקומי.
  try { return { ok: true, data: await fn(...args) }; }
  catch (e) { const m = traduz(e); if (engine) engine.log('שגיאה:', m); return { ok: false, error: m }; }
};
function traduz(e) {
  const m = e.errorMessage || e.message || String(e);
  const map = {
    PHONE_NUMBER_INVALID: 'מספר טלפון לא תקין. יש לכלול קידומת מדינה, לדוגמה ‎+972 50 000 0000',
    PHONE_CODE_INVALID: 'קוד שגוי.',
    PHONE_CODE_EXPIRED: 'The code expired. Request another one.',
    PASSWORD_HASH_INVALID: 'סיסמת האימות הדו־שלבי שגויה.',
    API_ID_INVALID: 'מפתח האפליקציה של Telegram אינו תקין. בדקו את api_id ואת api_hash בהגדרות.',
    FLOOD_WAIT: 'Too many attempts. המתנה a few minutes.',
    PHONE_NUMBER_BANNED: 'מספר זה נחסם על ידי Telegram.',
  };
  for (const k of Object.keys(map)) if (m.includes(k)) return map[k];
  return m;
}

ipcMain.handle('estado', wrap(async () => ({ ...(await engine.state()), variante: VARIANTE || 'personal', versao: app.getVersion() })));
ipcMain.handle('enviarCodigo', wrap((phone) => engine.sendCode(phone)));
ipcMain.handle('entrar', wrap((code) => engine.signIn(code)));
ipcMain.handle('senha', wrap((pw) => engine.checkPassword(pw)));
ipcMain.handle('qrIniciar', wrap(() => { engine.startQr().catch((e) => send('erro', traduz(e))); return true; }));
ipcMain.handle('qrCancelar', wrap(() => engine.cancelQr()));
ipcMain.handle('pararReconexao', wrap(() => engine.pararReconexao()));
ipcMain.handle('limparPrevias', wrap(() => engine.limparPrevias()));
ipcMain.handle('montar', wrap((letter) => doMount(letter)));
ipcMain.handle('desmontar', wrap(() => engine.unmount()));
ipcMain.handle('instalarWinfsp', wrap(async () => {
  const ok = await instalarWinfsp();
  if (!ok) throw new Error('התקנת WinFsp נכשלה. נסו שוב ולחצו על "כן" כאשר Windows תבקש אישור.');
  // estava no modo limitado: remonta no modo completo
  if (engine.mounter.letter && engine.mounter.mode !== 'rclone') { const L = engine.mounter.letter; await engine.unmount(); await doMount(L); }
  return true;
}));
ipcMain.handle('abrirUnidade', wrap(() => { if (engine.mounter.letter) shell.openPath(`${engine.mounter.letter}:\\`); }));
ipcMain.handle('letras', wrap(() => engine.refreshLetters()));
ipcMain.handle('backup', wrap(() => engine.backupNow()));
ipcMain.handle('conversas', wrap(() => engine.listarConversas()));
ipcMain.handle('salvarSync', wrap((o) => engine.salvarSync(o)));
ipcMain.handle('sincronizar', wrap(() => { engine.sincronizar().catch((e) => send('erro', traduz(e))); return true; }));
ipcMain.handle('buscarMudancas', wrap(() => engine.buscarMudancas()));
ipcMain.handle('reativarPasta', wrap((k) => engine.reativarPasta(k)));
ipcMain.handle('esquecerPasta', wrap((k) => engine.esquecerPasta(k)));
ipcMain.handle('sair', wrap(async () => { await engine.logout(); }));
ipcMain.handle('abrirDados', wrap(() => shell.openPath(dataDir)));
ipcMain.handle('validarChaveApi', wrap((id, hash) => validarChave(id, hash)));
ipcMain.handle('salvarChaveApi', wrap((id, hash) => engine.setApiKey(id, hash)));
ipcMain.handle('limparChaveApi', wrap(() => engine.clearApiKey()));
const LOGIN_ITEM = { path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: ['--oculto'] };
ipcMain.handle('opcoes', wrap(() => {
  const cacheBlocked = !engine._cacheModeAllowed(); // בודקים אם מטמון הדיסק עלול לשמור תוכן גלוי.
  return {
    autoMount: config.autoMount !== false,
    autoStart: app.getLoginItemSettings(LOGIN_ITEM).openAtLogin,
    cacheSizeGB: config.cacheSizeGB || 10,
    miniaturas: config.miniaturas !== false,
    modoEnvio: config.modoEnvio === 'cache' ? 'cache' : 'direto',
    cacheBlocked,
    cachePreviasMB: engine._limitePrevias(),
    pastaCache: engine._pastaCache(),
    pastaCachePadrao: !config.pastaCache,
    portable: !!portableDir,
  };
}));
ipcMain.handle('salvarOpcoes', wrap(async (o) => {
  if ('autoMount' in o) config.autoMount = !!o.autoMount;
  if ('cacheSizeGB' in o) engine.setCacheSize(o.cacheSizeGB);
  if ('miniaturas' in o) engine.setMiniaturas(o.miniaturas);
  if ('autoStart' in o) app.setLoginItemSettings({ openAtLogin: !!o.autoStart, ...LOGIN_ITEM });
  saveConfig(config);
  const remontar = engine.setOpcoesCache({ modoEnvio: o.modoEnvio, cachePreviasMB: o.cachePreviasMB, pastaCache: o.pastaCache });
  if (remontar) {
    const ocupado = engine.server && [...engine.server.active.values()].some((a) => a.type === 'enviando');
    if (ocupado) return { remontar: 'depois' };
    const L = engine.mounter.letter;
    await engine.unmount();
    await doMount(L);
    return { remontar: 'feito' };
  }
  return true;
}));
ipcMain.handle('escolherPastaCache', wrap(async () => {
  const r = await dialog.showOpenDialog(win, { title: 'תיקיית המטמון של Tele2Drive', properties: ['openDirectory', 'createDirectory'], defaultPath: engine._pastaCache() });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  if (engine.mounter.letter && p.toUpperCase().startsWith(engine.mounter.letter + ':')) throw new Error('לא ניתן לשמור את המטמון בתוך כונן Tele2Drive עצמו.');
  return path.join(p, 'Tele2Drive-cache');
}));
ipcMain.handle('cifraLigar', wrap((senha) => engine.ligarCifra(senha)));
ipcMain.handle('cifraDesligar', wrap(() => engine.desligarCifra()));
ipcMain.handle('cifraDesbloquear', wrap((senha) => engine.desbloquearCifra(senha)));
ipcMain.handle('cifraTrocar', wrap((atual, nova) => engine.trocarSenhaCifra(atual, nova)));

// --- update check (logic lives in src/atualizacao.js) ----------------------------------------
// Ask GitHub at most once an hour; a failed background attempt still counts as an attempt so
// a machine that is offline or rate limited does not hammer the API.
ipcMain.handle('verificarAtualizacao', wrap(async (forcar) => {
  const atual = app.getVersion();
  if (forcar || atualizacao.precisaChecar(config.atualizacao)) {
    try {
      const r = await atualizacao.buscarRelease();
      config.atualizacao = { checadoEm: Date.now(), tag: r.tag, url: r.url };
    } catch (e) {
      registrar(`בדיקת העדכון נכשלה: ${e.message}`);
      config.atualizacao = { ...(config.atualizacao || {}), checadoEm: Date.now() };
      saveConfig(config);
      if (forcar) throw e;
    }
    saveConfig(config);
  }
  const nova = atualizacao.avaliar({
    atual,
    cache: config.atualizacao,
    ignorada: forcar ? null : config.atualizacaoIgnorada,
  });
  return nova ? { disponivel: true, atual, ...nova } : { disponivel: false, atual };
}));

ipcMain.handle('ignorarAtualizacao', wrap(async (versao) => {
  if (!atualizacao.parseVersao(versao)) throw new Error('גרסה לא מוכרת.');
  config.atualizacaoIgnorada = String(versao);
  saveConfig(config);
  return true;
}));

ipcMain.handle('abrirAtualizacao', wrap(async () => {
  const url = (config.atualizacao && config.atualizacao.url) || ''; // קוראים את כתובת העדכון השמורה.
  if (!isAllowedExternalUrl(url)) throw new Error('עדיין אין דף גרסה מאושר לפתיחה.'); // מאמתים את היעד מול רשימת ההיתרים.
  const parsed = new URL(url); // בודקים גם את הנתיב המדויק של המאגר.
  if (parsed.hostname !== 'github.com' || !parsed.pathname.startsWith(`/${atualizacao.REPO}/releases/`)) throw new Error('כתובת העדכון אינה שייכת למאגר Tele2Drive.');
  await shell.openExternal(url); // פותחים רק עמוד גרסה מאומת.
  return true;
}));
