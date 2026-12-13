// Tele2Drive interface (no Node: only window.api via preload)
const $ = (id) => document.getElementById(id);
const api = window.api;
let estado = null;
let telaAtual = 'unidade';
let aba = 'qr';
let qrPedido = false;
let editandoChave = false;   // public build: user asked to change the key from the login screen

const fmt = (b) => {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(Math.floor(Math.log(b) / Math.log(1024)), u.length - 1);
  return (b / 1024 ** i).toFixed(i ? 1 : 0) + ' ' + u[i];
};

function toast(msg, erro) {
  const t = $('toast');
  t.textContent = msg; t.className = 'toast' + (erro ? ' erro' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('oculto'), erro ? 7000 : 3500);
}

async function chamar(botao, fn, ...args) {
  if (botao) botao.disabled = true;
  const erroEl = botao && botao.closest('.cartao') ? botao.closest('.cartao').querySelector('.erro-inline') : null;
  if (erroEl) erroEl.classList.add('oculto');
  try {
    const r = await api[fn](...args);
    if (!r.ok) { toast(r.error, true); if (erroEl) { erroEl.textContent = r.error; erroEl.classList.remove('oculto'); } return null; }
    return r.data === undefined ? true : r.data;
  } finally { if (botao) botao.disabled = false; }
}

function mostrar(id) {
  for (const s of document.querySelectorAll('.tela')) s.classList.toggle('oculto', s.id !== id);
}

function render(s) {
  estado = s;
  const logado = s.status === 'conectado' || s.status === 'montado';
  if (s.versao) $('versaoApp').textContent = 'v' + s.versao;
  // The header carries navigation only after sign-in. Before that the window has a single job —
  // take the app key (public build) or show the QR code — so Options and Log stay out of the way.
  document.querySelector('nav').classList.toggle('oculto', !logado);
  document.querySelectorAll('.nav').forEach((b) => b.classList.remove('oculto'));
  const usuario = $('usuario'); // מאפסים את אזור המשתמש.
  usuario.replaceChildren(); // מסירים תוכן קודם בלי לפרש HTML.
  if (s.user) {
    usuario.append('Signed in as'); // מוסיפים תווית קבועה.
    usuario.append(document.createElement('br')); // מוסיפים מעבר שורה.
    const nomeUsuario = document.createElement('b'); // יוצרים רכיב שם.
    nomeUsuario.textContent = s.user.name || s.user.phone || ''; // מציגים פרטי חשבון כטקסט בלבד.
    usuario.append(nomeUsuario); // מצרפים את השם לממשק.
  }

  const semChave = !s.hasApi;
  const publico = s.variante === 'public';
  // The key form owns the screen when there is no key yet (first run of the public build) or when
  // the user asked to change it from the login screen.
  const formChave = semChave || editandoChave;
  $('semChave').classList.toggle('oculto', !semChave);
  $('telaLogin').classList.toggle('modo-chave', semChave);
  if (!logado) {
    telaAtual = 'unidade';   // nav is hidden while signed out: never leave a dead screen open
    mostrar('telaLogin');
    $('passoChave').classList.toggle('oculto', !formChave);
    $('btCancelarChave').classList.toggle('oculto', !editandoChave);
    $('linhaTrocarChave').classList.toggle('oculto', !(publico && !formChave));
    const reconectando = s.status === 'reconectando';
    $('passoReconectando').classList.toggle('oculto', !reconectando);
    $('dicaReconectando').textContent = s.semRede ? 'אין חיבור לאינטרנט או ש־Telegram לא הגיבה. מתבצע ניסיון התחברות חוזר אוטומטית... (פרטי ההתחברות נשמרו)' : 'נעשה שימוש בפרטי ההתחברות השמורים. אין צורך לסרוק שוב.';
    const inicio = s.status === 'desconectado' || s.status === 'aguardando-qr';
    $('abas').classList.toggle('oculto', !inicio || formChave);
    $('passoQr').classList.toggle('oculto', formChave || !(inicio && aba === 'qr'));
    $('passoTel').classList.toggle('oculto', formChave || !(inicio && aba === 'tel'));
    $('passoCod').classList.toggle('oculto', s.status !== 'aguardando-codigo');
    $('passoSenha').classList.toggle('oculto', s.status !== 'aguardando-senha');
    document.querySelectorAll('.aba').forEach((x) => x.classList.toggle('ativo', x.dataset.aba === aba));
    if (s.qr) { $('qrImg').src = s.qr.dataUrl; $('qrCarregando').classList.add('oculto'); }
    else { $('qrImg').removeAttribute('src'); $('qrCarregando').classList.remove('oculto'); }
    // QR Code starts by itself, no clicking needed
    if (s.hasApi && !formChave && aba === 'qr' && s.status === 'desconectado' && !qrPedido) { qrPedido = true; api.qrIniciar(); }
    if (s.status === 'aguardando-qr') qrPedido = true;
  } else {
    qrPedido = false;
    mostrar({ unidade: 'telaUnidade', sync: 'telaSync', opcoes: 'telaOpcoes', registro: 'telaRegistro' }[telaAtual]);
    renderSync(s.sync);
  }

  // drive panel
  const m = s.mounted;
  $('disco').classList.toggle('montado', !!m);
  $('discoTitulo').textContent = m ? `Tele2Drive (${m.letter}:)` : 'Tele2Drive';
  $('discoSub').textContent = m ? 'מחובר — אפשר לפתוח בסייר הקבצים כמו כונן רגיל' : (logado ? 'מוכן לחיבור' : 'מנותק');
  $('discoUso').textContent = `${fmt(s.stats.bytes)} used · unlimited space`;
  $('btMontar').classList.toggle('oculto', !!m);
  $('btAbrir').classList.toggle('oculto', !m);
  $('btDesmontar').classList.toggle('oculto', !m);
  $('letra').disabled = !!m;
  const sel = $('letra'); // שומרים הפניה לבורר אות הכונן.
  const letras = [...new Set([...(m ? [m.letter] : []), ...s.freeLetters])]
    .map((L) => String(L).toUpperCase()).filter((L) => /^[A-Z]$/.test(L)).sort(); // מקבלים אותיות כונן בלבד.
  const atual = m ? m.letter : (sel.value || s.letter); // שומרים את הבחירה הקיימת.
  if (sel.dataset.l !== letras.join()) {
    sel.replaceChildren(); // מסירים אפשרויות קודמות בלי לפרש HTML.
    for (const L of letras) {
      const option = document.createElement('option'); // יוצרים אפשרות חדשה.
      option.value = L; // מגדירים ערך אות כונן.
      option.textContent = `${L}:`; // מציגים את האות כטקסט.
      sel.append(option); // מוסיפים את האפשרות לבורר.
    }
    sel.dataset.l = letras.join(); // שומרים חתימה של רשימת האותיות.
  }
  sel.value = letras.includes(atual) ? atual : (letras.includes(s.letter) ? s.letter : letras[letras.length - 1] || '');
  $('nArq').textContent = s.stats.files.toLocaleString('en-US');
  $('nPastas').textContent = s.stats.dirs.toLocaleString('en-US');
  $('nUso').textContent = fmt(s.stats.bytes);
  $('nModo').textContent = m ? (m.mode === 'rclone' ? 'מלא' : 'מובנה') : '—';
  $('avisoWinfsp').classList.toggle('oculto', s.winfsp);
  $('avisoCacheCifraDrive').classList.toggle('oculto', !s.cacheUnsafe); // מתריעים אם מטמון פעיל עלול להכיל תוכן מפוענח.
  if (s.channel) $('nomeCanal').textContent = s.channel.title;
  const mi = s.miniaturas;
  $('infoMiniaturas').textContent = !mi || !mi.ligado ? 'כבוי.' : !s.mounted ? 'הפעולה מתחילה כאשר הכונן מחובר.'
    : mi.total ? `${mi.feitos.toLocaleString('he-IL')} מתוך ${mi.total.toLocaleString('he-IL')} מוכנים${mi.rodando ? ' — בהכנה...' : mi.feitos >= mi.total ? ' ✓' : ''}` : (mi.ativo ? 'מתחיל...' : '');
  $('infoPrevias').textContent = s.previas ? `בשימוש: ${fmt(s.previas.bytes)} מתוך ${fmt(s.previas.limite)} (${s.previas.arquivos.toLocaleString('he-IL')} תמונות ממוזערות)` : (s.cachePreviasMB === 0 ? 'כבוי: לא נשמר מידע בדיסק.' : '');
  $('infoPastaCache').textContent = s.pastaCache || '';
  renderCifra(s.cifra);
  renderChave(s.apiKey);

  const at = $('atividade'); // אזור הצגת ההעברות.
  if (!s.activity.length) {
    const vazio = document.createElement('p'); // יוצרים הודעת מצב ריק.
    vazio.className = 'vazio'; // שומרים על העיצוב הקיים.
    vazio.textContent = 'No transfers right now.'; // מציגים טקסט קבוע.
    at.replaceChildren(vazio); // מחליפים תוכן בלי לפרש HTML.
  } else {
    at.replaceChildren(); // מנקים העברות קודמות.
    for (const a of s.activity) {
      const total = Math.max(0, Number(a.total) || 0); // מנרמלים גודל כולל.
      const done = Math.max(0, Number(a.done) || 0); // מנרמלים התקדמות.
      const pct = total ? Math.min(100, (done / total) * 100) : 0; // מגבילים התקדמות לטווח בטוח.
      const el = document.createElement('div'); // יוצרים שורת העברה.
      el.className = 'item'; // מגדירים עיצוב שורה.
      const tipo = document.createElement('span'); // יוצרים תווית סוג פעולה.
      tipo.className = 'tipo'; // מגדירים עיצוב.
      tipo.textContent = String(a.type || ''); // מציגים ערך כטקסט.
      const nome = document.createElement('span'); // יוצרים שם קובץ.
      nome.className = 'nome'; // מגדירים עיצוב.
      nome.textContent = String(a.name || ''); // מציגים שם קובץ כטקסט בלבד.
      const tamanho = document.createElement('span'); // יוצרים תווית גודל.
      tamanho.textContent = total ? `${fmt(done)} / ${fmt(total)}` : fmt(done); // מציגים התקדמות.
      const barra = document.createElement('div'); // יוצרים פס התקדמות.
      barra.className = 'barra'; // מגדירים עיצוב.
      const preenchimento = document.createElement('i'); // יוצרים את החלק המלא של הפס.
      preenchimento.style.width = `${pct.toFixed(1)}%`; // מגדירים רוחב מספרי בלבד.
      barra.append(preenchimento); // מצרפים את המילוי לפס.
      el.append(tipo, nome, tamanho, barra); // מרכיבים את שורת ההעברה.
      at.append(el); // מוסיפים את השורה לממשק.
    }
  }
  const log = $('log');
  const fim = log.scrollTop + log.clientHeight >= log.scrollHeight - 10;
  log.textContent = s.log.join('\n');
  if (fim) log.scrollTop = log.scrollHeight;
}

// ---------- events ----------
document.querySelectorAll('.nav').forEach((b) => b.addEventListener('click', async () => {
  document.querySelectorAll('.nav').forEach((x) => x.classList.toggle('ativo', x === b));
  telaAtual = b.dataset.tela;
  if (telaAtual === 'opcoes') carregarOpcoes();
  if (telaAtual === 'sync' && !conversas) carregarConversas();
  if (estado) render(estado);
}));

function normalizaTelefone(p) {
  let s = String(p || '').trim();
  let d = s.replace(/[^0-9]/g, '');
  if (s.startsWith('00')) d = d.slice(2); // 00xx -> +xx
  if (d.length < 8) return null;
  return '+' + d;
}

const previa = () => { const v = $('tel').value.trim(); const n = normalizaTelefone(v); $('telPrevia').textContent = v ? (n ? 'הקוד יישלח אל: ' + n : 'מספר לא מלא: יש לכלול קידומת מדינה, לדוגמה ‎+972 50 000 0000.') : ''; };
$('tel').addEventListener('input', previa);
document.querySelectorAll('.aba').forEach((b) => b.addEventListener('click', () => {
  aba = b.dataset.aba;
  document.querySelectorAll('.aba').forEach((x) => x.classList.toggle('ativo', x === b));
  if (aba === 'tel') { api.qrCancelar(); setTimeout(() => $('tel').focus(), 50); }
  else qrPedido = false; // generates the QR again
  if (estado) render(estado);
}));
api.aoErro((m) => { toast(m, true); qrPedido = aba === 'qr'; setTimeout(() => { qrPedido = false; if (estado) render(estado); }, 5000); });
$('btCodigo').onclick = async () => {
  const r = await chamar($('btCodigo'), 'enviarCodigo', $('tel').value);
  if (r) { $('dicaCod').textContent = r.viaApp ? 'הקוד התקבל באפליקציית Telegram (בשיחה "Telegram").' : 'הקוד נשלח בהודעת SMS.'; setTimeout(() => $('cod').focus(), 50); }
};
$('btVoltarTel').onclick = () => { aba = 'tel'; render({ ...estado, status: 'desconectado' }); };
$('btEntrar').onclick = async () => {
  const r = await chamar($('btEntrar'), 'entrar', $('cod').value);
  if (r && !r.needPassword) toast('התחברת בהצלחה! הכונן מתחבר...');
  if (r && r.needPassword) setTimeout(() => $('senha').focus(), 50);
};
$('btSenha').onclick = async () => {
  const r = await chamar($('btSenha'), 'senha', $('senha').value);
  $('senha').value = '';
  if (r) toast('התחברת בהצלחה! הכונן מתחבר...');
};
for (const [inp, bt] of [['tel', 'btCodigo'], ['cod', 'btEntrar'], ['senha', 'btSenha']]) {
  $(inp).addEventListener('keydown', (e) => { if (e.key === 'Enter') $(bt).click(); });
}

$('btMontar').onclick = async () => {
  toast('מחבר את הכונן...');
  if (await chamar($('btMontar'), 'montar', $('letra').value)) toast('הכונן חובר! אפשר לפתוח את סייר הקבצים.');
};
$('btAbrir').onclick = () => api.abrirUnidade();
$('btOutraConta').onclick = () => { qrPedido = false; api.pararReconexao(); };
$('btWinfsp').onclick = async () => { toast('מתקין את WinFsp... יש לאשר את ההודעה של Windows.'); if (await chamar($('btWinfsp'), 'instalarWinfsp')) toast('WinFsp הותקן! הכונן יכול כעת לקבל קבצים בכל גודל.'); };
$('btDesmontar').onclick = () => chamar($('btDesmontar'), 'desmontar');
$('letra').addEventListener('focus', () => api.letras());

let pastaCacheEscolhida; // undefined = unchanged; '' = default
let modoEnvioAtual = 'direto'; // שומרים את מצב ההעלאה שנשמר בהגדרות.
const modoEscolhido = () => (document.querySelector('input[name=modoEnvio]:checked') || {}).value || 'direto';
const atualizaModo = () => $('lblCache').classList.toggle('oculto', modoEscolhido() !== 'cache');
document.querySelectorAll('input[name=modoEnvio]').forEach((r) => r.addEventListener('change', atualizaModo));
async function carregarOpcoes() {
  const o = await chamar(null, 'opcoes');
  if (!o) return;
  $('optAutoMount').checked = o.autoMount;
  $('optAutoStart').checked = o.autoStart;
  $('optCache').value = o.cacheSizeGB;
  $('optMiniaturas').checked = o.miniaturas;
  modoEnvioAtual = o.modoEnvio; // שומרים את הערך שהיה מוגדר לפני השמירה.
  document.querySelectorAll('input[name=modoEnvio]').forEach((r) => { r.checked = r.value === (o.cacheBlocked ? 'direto' : o.modoEnvio); });
  $('modoCache').disabled = !!o.cacheBlocked; // חוסמים בחירת מטמון כאשר קבצים מוצפנים עלולים להישמר מפוענחים.
  $('avisoCacheCifra').classList.toggle('oculto', !o.cacheBlocked); // מציגים הסבר על החסימה.
  const sel = $('optPrevias');
  if (![...sel.options].some((x) => Number(x.value) === o.cachePreviasMB)) sel.add(new Option(`${o.cachePreviasMB} MB`, String(o.cachePreviasMB)));
  sel.value = String(o.cachePreviasMB);
  pastaCacheEscolhida = undefined;
  $('infoPastaCache').textContent = o.pastaCache;
  atualizaModo();
}
$('btPastaCache').onclick = async () => {
  const p = await chamar($('btPastaCache'), 'escolherPastaCache');
  if (p) { pastaCacheEscolhida = p; $('infoPastaCache').textContent = p + '  (לחצו על שמירה)'; }
};
$('btPastaPadrao').onclick = () => { pastaCacheEscolhida = ''; $('infoPastaCache').textContent = 'תיקיית ברירת מחדל (לחצו על שמירה)'; };
$('btSalvarOpc').onclick = async () => {
  const o = { autoMount: $('optAutoMount').checked, autoStart: $('optAutoStart').checked, cacheSizeGB: Number($('optCache').value), miniaturas: $('optMiniaturas').checked, modoEnvio: modoEscolhido(), cachePreviasMB: Number($('optPrevias').value) };
  if (modoEnvioAtual === 'cache' && o.modoEnvio === 'direto' && !confirm('לפני מעבר להעלאה ישירה, ודאו שכל ההעלאות והעריכות הסתיימו. שינוי מצב מנתק ומחבר מחדש את הכונן. להמשיך?')) return;
  if (pastaCacheEscolhida !== undefined) o.pastaCache = pastaCacheEscolhida;
  const r = await chamar($('btSalvarOpc'), 'salvarOpcoes', o);
  if (!r) return;
  pastaCacheEscolhida = undefined;
  toast(r.remontar === 'feito' ? 'Options saved. The drive was remounted with the new mode.' : r.remontar === 'depois' ? 'Options saved. The new mode applies when the uploads finish and the drive is mounted again.' : 'ההגדרות נשמרו.');
  carregarOpcoes();
};

// ---------- Telegram app key (api_id / api_hash) ----------
function renderChave(k) {
  if (!k) return;
  $('chaveStatus').textContent = k.source === 'user' ? `Using your own key (api_id ${k.apiId}).`
    : k.source === 'builtin' ? `Using the key built into this copy (api_id ${k.apiId}).`
    : 'No app key yet: enter your own below to be able to sign in.';
  $('chaveIntro').textContent = k.source === 'none'
    ? 'This build does not include an app key. Register your own at my.telegram.org (API development tools) and paste api_id and api_hash below.'
    : 'Tele2Drive talks to Telegram with an app key (api_id and api_hash) registered at my.telegram.org. This build ships with one; you can use your own instead.';
  $('chaveDetalhes').open = k.source !== 'builtin';
  $('btLimparChave').disabled = k.source !== 'user';
}
const recarregarEstado = () => chamar(null, 'estado').then((x) => x && render(x));
async function salvarChave(idEl, hashEl, botao, primeiraVez) {
  const id = $(idEl).value.trim();
  const hash = $(hashEl).value.trim();
  if (!id || !hash) return toast('יש למלא גם api_id וגם api_hash.', true);
  if (!primeiraVez && !confirm('Save this app key? If you are signed in, you will be signed out and will have to scan the QR code again.')) return;
  const cartao = $(idEl).closest('.cartao');
  const erroEl = cartao && cartao.querySelector('.erro-inline');
  if (erroEl) erroEl.classList.add('oculto');
  const rotulo = botao && botao.textContent;
  if (primeiraVez && botao) { botao.disabled = true; botao.textContent = 'בודק מול Telegram...'; }
  try {
    if (primeiraVez) {
      // Ask Telegram first: a wrong key would otherwise leave the user staring at a QR code
      // that never loads, with no hint about what is wrong.
      const r = await api.validarChaveApi(id, hash);
      if (!r.ok) {
        if (erroEl) { erroEl.textContent = r.error; erroEl.classList.remove('oculto'); }
        toast(r.error, true);
        return;
      }
    }
    if (await chamar(botao, 'salvarChaveApi', id, hash)) {
      $(idEl).value = ''; $(hashEl).value = '';
      toast('מפתח האפליקציה אושר. סרקו את קוד ה־QR כדי להתחבר.');
      editandoChave = false;
      telaAtual = 'unidade';       // the drive screen now shows the QR code
      qrPedido = false;            // let the QR code start on the next update
      carregarOpcoes(); recarregarEstado();
    }
  } finally {
    if (primeiraVez && botao) { botao.disabled = false; if (rotulo) botao.textContent = rotulo; }
  }
}
$('btSalvarChave').onclick = () => salvarChave('apiId', 'apiHash', $('btSalvarChave'), false);
$('btSalvarChaveLogin').onclick = () => salvarChave('apiIdLogin', 'apiHashLogin', $('btSalvarChaveLogin'), !(estado && estado.hasApi));
$('btTrocarChave').onclick = () => { editandoChave = true; recarregarEstado(); };
$('btCancelarChave').onclick = () => { editandoChave = false; qrPedido = false; recarregarEstado(); };
$('btLimparChave').onclick = async () => {
  if (!confirm('Go back to the key built into this copy? You will be signed out if you are logged in.')) return;
  if (await chamar($('btLimparChave'), 'limparChaveApi')) {
    toast('חזרה למפתח המובנה.');
    carregarOpcoes(); recarregarEstado();
  }
};

// ---------- optional encryption ----------
function renderCifra(c) {
  if (!c) return;
  const cacheRadio = $('modoCache'); // אפשרות מטמון העלאה מקומי.
  const cacheBloqueado = !!(c.hasEncryptedFiles || c.ligado); // הצפנה פעילה או קבצים מוצפנים מחייבים העלאה ישירה.
  if (cacheRadio) cacheRadio.disabled = cacheBloqueado; // חוסמים מטמון שעלול להכיל תוכן מפוענח.
  if (cacheBloqueado) {
    $('avisoCacheCifra').classList.remove('oculto'); // מסבירים מדוע המטמון אינו זמין.
    const direto = document.querySelector('input[name="modoEnvio"][value="direto"]');
    if (direto) direto.checked = true; // בוחרים מצב בטוח בממשק.
  } else if (cacheRadio) $('avisoCacheCifra').classList.add('oculto');
  $('cifraNova').classList.toggle('oculto', c.existe);
  $('cifraDesbloq').classList.toggle('oculto', !c.precisaSenha);
  $('cifraAtiva').classList.toggle('oculto', !(c.existe && c.desbloqueada));
  if (document.activeElement !== $('optCifrar')) $('optCifrar').checked = c.ligado;
  $('cifraStatus').textContent = !c.existe ? 'כבוי.'
    : c.precisaSenha ? 'בחשבון זה קיימים קבצים מוצפנים. הזינו את הסיסמה כדי לפתוח אותם במחשב זה.'
    : c.ligado ? '🔒 פעיל: הקבצים הבאים שיועלו יוצפנו.' : 'כבוי עבור ההעלאות הבאות (קבצים שכבר הוצפנו עדיין ייפתחו).';
}
const limpaSenhas = () => ['cifraSenha1', 'cifraSenha2', 'cifraSenhaDesbloq', 'cifraAtual', 'cifraNova1', 'cifraNova2'].forEach((id) => { $(id).value = ''; });
$('btCifraLigar').onclick = async () => {
  if ($('cifraSenha1').value.length < 6) return toast('הסיסמה חייבת להכיל לפחות 6 תווים.', true);
  if ($('cifraSenha1').value !== $('cifraSenha2').value) return toast('שתי הסיסמאות אינן זהות.', true);
  if (!confirm('Write this password down somewhere safe. If you forget it, nobody can open the encrypted files. Turn on encryption?')) return;
  if (await chamar($('btCifraLigar'), 'cifraLigar', $('cifraSenha1').value)) { limpaSenhas(); toast('ההצפנה הופעלה.'); await carregarOpcoes(); }
};
$('btCifraDesbloq').onclick = async () => {
  if (await chamar($('btCifraDesbloq'), 'cifraDesbloquear', $('cifraSenhaDesbloq').value)) { limpaSenhas(); toast('הסיסמה אושרה: כעת ניתן לפתוח כאן את הקבצים המוצפנים.'); await carregarOpcoes(); }
};
$('optCifrar').onchange = async () => {
  const r = await chamar(null, $('optCifrar').checked ? 'cifraLigar' : 'cifraDesligar', '');
  if (r) { toast($('optCifrar').checked ? 'הקבצים הבאים יוצפנו.' : 'ההצפנה כבויה עבור ההעלאות הבאות.'); await carregarOpcoes(); }
};
$('btCifraTrocar').onclick = async () => {
  if ($('cifraNova1').value !== $('cifraNova2').value) return toast('שתי הסיסמאות החדשות אינן זהות.', true);
  if (await chamar($('btCifraTrocar'), 'cifraTrocar', $('cifraAtual').value, $('cifraNova1').value)) { limpaSenhas(); toast('הסיסמה שונתה.'); }
};
$('btBackup').onclick = async () => { if (await chamar($('btBackup'), 'backup')) toast('האינדקס נשמר בערוץ.'); };
$('btDados').onclick = () => api.abrirDados();
$('btLimparPrevias').onclick = async () => { if (await chamar($('btLimparPrevias'), 'limparPrevias')) toast('מטמון הקריאה נוקה.'); };
$('btSair').onclick = async () => {
  if (!confirm('Sign out? The drive will be unmounted. The files stay in the Telegram channel.')) return;
  await chamar($('btSair'), 'sair');
};

// ---------- sync ----------
let conversas = null;
const quando = (t) => (t ? new Date(t).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' }) : '');
function renderSync(sy) {
  if (!sy) return;
  const st = $('syncStatus');
  if (sy.rodando) {
    const p = sy.progresso;
    st.textContent = p ? `מסנכרן את "${p.conversa}"... נבדקו ${p.vistos}, ${p.novos} חדשים` : 'הסנכרון מתבצע...';
  } else if (sy.ultimo) st.textContent = `סנכרון אחרון: ${quando(sy.ultimo)} · נבחרו ${sy.marcadas} שיחות`;
  else st.textContent = sy.marcadas ? `${sy.marcadas} chat(s) selected. Click Sync now.` : 'עדיין לא בוצע סנכרון. בחרו את השיחות הרצויות ולחצו על סנכרון כעת.';
  $('syncBarra').classList.toggle('oculto', !sy.rodando);
  $('btSincronizar').disabled = !!sy.rodando;
  if (document.activeElement !== $('optSyncAuto')) $('optSyncAuto').checked = sy.auto;
  if (!agendaMexida) {
    $('syncModo').value = sy.modo;
    const si = $('syncIntervalo');
    if (![...si.options].some((x) => Number(x.value) === sy.intervaloMin)) si.add(new Option(`${sy.intervaloMin} minutes`, String(sy.intervaloMin)));
    si.value = String(sy.intervaloMin);
    $('syncHorario').value = sy.horario;
    atualizaAgenda();
  }
  $('syncProxima').textContent = !sy.auto ? 'הסנכרון האוטומטי כבוי.' : !sy.marcadas ? 'יש לבחור לפחות שיחה אחת כדי שהסנכרון האוטומטי יפעל.' : sy.proxima ? `הסנכרון הבא: ${quando(Math.max(sy.proxima, Date.now()))}` : '';
  desenharPastas(sy.pastas || []);
}
let pastasAssin = '';
function desenharPastas(lista) {
  const assin = JSON.stringify(lista);
  if (assin === pastasAssin) return;
  pastasAssin = assin;
  const el = $('listaPastas');
  if (!lista.length) { el.innerHTML = '<p class="vazio">No folders yet. Create a folder in the drive or a private channel on Telegram.</p>'; return; }
  el.innerHTML = '';
  for (const p of lista) {
    const row = document.createElement('div');
    row.className = 'conv';
    row.innerHTML = '<span class="t"></span><span class="tag"></span>';
    row.querySelector('.t').textContent = p.path.slice(1) + (p.title && p.title !== p.path.slice(1) ? `  (channel "${p.title}")` : '');
    row.querySelector('.tag').textContent = p.apagado ? 'channel deleted on Telegram' : p.off ? 'out of the drive' : `${p.arquivos} file(s) · synced`;
    if (p.off && !p.apagado) {
      const b = document.createElement('button');
      b.className = 'sec'; b.textContent = 'Bring back';
      b.onclick = async () => { if (await chamar(b, 'reativarPasta', p.chave)) toast('התיקייה הוחזרה לכונן. הקבצים יופיעו עם טעינתם.'); };
      row.appendChild(b);
    }
    if (p.off || p.apagado) {
      const f = document.createElement('button');
      f.className = 'sec'; f.textContent = 'Remove from list';
      f.onclick = async () => {
        if (!confirm(`Remove "${p.path.slice(1)}" from this list? The Telegram channel is not touched: if it still exists with files, they stay there.`)) return;
        if (await chamar(f, 'esquecerPasta', p.chave)) toast('Removed from the list.');
      };
      row.appendChild(f);
    }
    el.appendChild(row);
  }
}
const rotulo = { salvas: 'Saved Messages', canal: 'Channel', grupo: 'Group' };
function desenharConversas() {
  const lista = $('listaConv');
  const f = $('filtroConv').value.trim().toLowerCase();
  lista.innerHTML = '';
  const mostrar = conversas.filter((c) => !f || c.title.toLowerCase().includes(f));
  if (!mostrar.length) { lista.innerHTML = '<p class="vazio">No chats found.</p>'; return; }
  for (const c of mostrar) {
    const el = document.createElement('label');
    el.className = 'conv';
    el.innerHTML = '<input type="checkbox"><span class="t"></span><span class="tag"></span>';
    el.querySelector('input').checked = c.on;
    el.querySelector('input').onchange = (e) => { c.on = e.target.checked; };
    el.querySelector('.t').textContent = c.title;
    el.querySelector('.tag').textContent = [rotulo[c.kind], c.kind !== 'salvas' && c.criador ? 'yours' : '', c.jaSincronizada ? 'synced' : ''].filter(Boolean).join(' · ');
    lista.appendChild(el);
  }
}
async function carregarConversas() {
  $('listaConv').innerHTML = '<p class="vazio">Loading your chats...</p>';
  const r = await chamar(null, 'conversas');
  if (!r) { $('listaConv').innerHTML = '<p class="vazio">Could not load the chats.</p>'; return; }
  conversas = r;
  desenharConversas();
}
const escolha = () => (conversas || []).map(({ key, title, kind, ref, on }) => ({ key, title, kind, ref, on }));
$('filtroConv').addEventListener('input', () => conversas && desenharConversas());
$('btMarcarMeus').onclick = () => { if (!conversas) return; conversas.forEach((c) => { c.on = c.kind === 'salvas' || c.criador; }); desenharConversas(); };
$('btDesmarcar').onclick = () => { if (!conversas) return; conversas.forEach((c) => { c.on = false; }); desenharConversas(); };
$('btSalvarConv').onclick = async () => { if (conversas && await chamar($('btSalvarConv'), 'salvarSync', { conversas: escolha() })) toast('הבחירה נשמרה.'); };
$('optSyncAuto').onchange = () => chamar(null, 'salvarSync', { conversas: [], auto: $('optSyncAuto').checked });
let agendaMexida = false;
function atualizaAgenda() {
  $('lblIntervalo').classList.toggle('oculto', $('syncModo').value !== 'intervalo');
  $('lblHorario').classList.toggle('oculto', $('syncModo').value !== 'horario');
}
for (const id of ['syncModo', 'syncIntervalo', 'syncHorario']) $(id).addEventListener('input', () => { agendaMexida = true; atualizaAgenda(); });
$('btSalvarAgenda').onclick = async () => {
  const r = await chamar($('btSalvarAgenda'), 'salvarSync', { conversas: [], auto: $('optSyncAuto').checked, modo: $('syncModo').value, intervaloMin: Number($('syncIntervalo').value), horario: $('syncHorario').value });
  if (r) { agendaMexida = false; toast($('syncModo').value === 'horario' ? `Schedule saved: every day at ${$('syncHorario').value}.` : 'התזמון נשמר.'); }
};
$('btSincronizar').onclick = async () => {
  if (conversas && !(await chamar($('btSincronizar'), 'salvarSync', { conversas: escolha() }))) return;
  if (conversas && !conversas.some((c) => c.on)) return toast('יש לבחור לפחות שיחה אחת.', true);
  if (await chamar($('btSincronizar'), 'sincronizar')) toast('הסנכרון מתבצע... הקבצים יופיעו בתיקיית Telegram שבכונן.');
};
$('btBuscar').onclick = async () => {
  const r = await chamar($('btBuscar'), 'buscarMudancas');
  if (r !== null) toast(r === true ? 'השינויים מהמחשב השני הוחלו.' : 'הכול כבר מסונכרן.');
};

api.aoMudarEstado(render);
chamar(null, 'estado').then((s) => s && render(s));

// --- newer version banner --------------------------------------------------------------------
// The main process asks GitHub at most once a day and answers with { disponivel, versao, url }.
// Nothing is downloaded automatically: the user gets a link to the release page.
function mostrarAtualizacao(r) {
  const caixa = $('avisoAtualizacao');
  if (!caixa || !r || !r.disponivel) return;
  caixa.dataset.versao = r.versao;
  $('txtAtualizacao').textContent = `Version ${r.versao} is available — you have ${r.atual}.`;
  caixa.classList.remove('oculto');
}
async function checarAtualizacao(forcar = false, botao = null) {
  const r = await chamar(botao, 'verificarAtualizacao', forcar);
  if (!r) return;
  mostrarAtualizacao(r);
  if (forcar && !r.disponivel) toast(`You are on the latest version (v${r.atual}).`);
}
$('btChecarAtualizacao').onclick = () => checarAtualizacao(true, $('btChecarAtualizacao'));
$('btBaixarAtualizacao').onclick = () => chamar($('btBaixarAtualizacao'), 'abrirAtualizacao');
$('btIgnorarAtualizacao').onclick = async () => {
  const caixa = $('avisoAtualizacao');
  const versao = caixa.dataset.versao;
  caixa.classList.add('oculto');
  if (versao) await chamar(null, 'ignorarAtualizacao', versao);
};
checarAtualizacao();

// Used by build/verify-login-flow.js, which loads this page in a hidden window.
export { render, salvarChave, checarAtualizacao };
