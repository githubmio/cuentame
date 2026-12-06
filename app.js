/* app.js — interfaz, huella (WebAuthn) y Google Sheets API */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const LS = {
    get: (k, d) => { try { const v = localStorage.getItem('claves.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem('claves.' + k, JSON.stringify(v)); } catch {} },
    del: k => { try { localStorage.removeItem('claves.' + k); } catch {} },
  };
  const SCOPES = [
    'https://www.googleapis.com/auth/spreadsheets',          // leer/escribir la hoja
    'https://www.googleapis.com/auth/drive.file',            // crear la carpeta y la hoja
    'https://www.googleapis.com/auth/drive.metadata.readonly', // encontrarlas por nombre
  ];
  const SCOPE_STR = SCOPES.join(' ');
  const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets/';
  const DRIVE = 'https://www.googleapis.com/drive/v3/';
  const FOLDER_MIME = 'application/vnd.google-apps.folder';
  const SHEET_MIME = 'application/vnd.google-apps.spreadsheet';
  const DEFAULT_HEADER = ['TIPO', 'LINEAS', 'DESCRIPCIÓN'];
  const CID_RE = /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/;
  const DEF_CFG = { clientId: '', folderName: 'Datos app Cuentame', fileName: 'cuentame', lockMin: 5, offline: true };
  const POLL_MS = 25000;
  const APP_VERSION = '3.0';
  document.querySelectorAll('.appver').forEach(e => (e.textContent = APP_VERSION));

  // configuración (migra la de versiones anteriores, que guardaban sheetId)
  function loadCfg() {
    const c = LS.get('cfg', null);
    if (!c) return null;
    if (c.sheetId) { c.legacySheetId = c.sheetId; delete c.sheetId; delete c.tab; }
    return Object.assign({}, DEF_CFG, c);
  }
  const S = {
    cfg: loadCfg(), header: null, groups: [], base: [], lastFp: '',
    queue: LS.get('queue', []), fileId: LS.get('fileId', null),
    tipo: null, q: '', unlocked: false, demo: false, token: null, tokenExp: 0,
    syncing: false, lastSync: 0, needAuth: false, err: null, fails: 0, lastAct: Date.now(), hiddenAt: 0,
  };
  const saveCfg = () => LS.set('cfg', S.cfg);

  /* ================= utilidades ================= */
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let toastT;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 1800); }
  function show(id) { for (const s of ['lock', 'setup', 'app']) $('#' + s).classList.toggle('hidden', s !== id); }
  const lockMsg = m => ($('#lockMsg').textContent = m);
  const firstUrl = t => (String(t).match(/https?:\/\/[^\s)]+/) || [])[0];
  const sheetIdOf = v => ((String(v).match(/\/d\/([a-zA-Z0-9_-]{20,})/) || [])[1]) || String(v).trim();
  const qEsc = s => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  /* Indicador de sincronización (abajo a la izquierda) */
  const hhmm = t => new Date(t).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  function updateStatus() {
    const el = $('#status'); let msg = '', cls = '';
    const n = S.queue.length, pend = `${plural(n, 'cambio')} pendiente${n === 1 ? '' : 's'}`;
    if (!S.unlocked) msg = '';
    else if (S.demo) { msg = 'Demo · sin guardar'; cls = 'off'; }
    else if (!navigator.onLine) { msg = 'Sin conexión' + (n ? ' · ' + pend : ' · copia local'); cls = 'off'; }
    else if (S.needAuth) { msg = 'Toca para reconectar con Google'; cls = 'warn'; }
    else if (S.err) { msg = S.err + ' · toca para reintentar'; cls = 'warn'; }
    else if (S.syncing) { msg = 'Sincronizando…'; cls = 'busy'; }
    else if (n) { msg = pend; cls = 'busy'; }
    else if (S.lastSync) { msg = 'Sincronizado ' + hhmm(S.lastSync); cls = 'ok'; }
    else { msg = 'Conectando…'; cls = 'busy'; }
    el.textContent = msg;
    el.title = S.fileId ? `${S.cfg.folderName} / ${S.cfg.fileName}` : '';
    el.className = 'status' + (msg ? ' show' : '') + (cls ? ' ' + cls : '');
  }
  $('#status').addEventListener('click', () => { if (S.unlocked && !S.demo && navigator.onLine) sync(true); });

  /* ================= huella (WebAuthn) =================
     Es un bloqueo local: comprueba que quien abre la app es el dueño del dispositivo.
     Los datos viajan desde Google con tu sesión OAuth. */
  const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const ub64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0));
  async function bioAvailable() {
    try { return !!window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch { return false; }
  }
  async function bioRegister() {
    const cred = await navigator.credentials.create({ publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: 'Claves' },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'claves', displayName: 'Claves' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      timeout: 60000, attestation: 'none',
    } });
    LS.set('cred', b64u(cred.rawId));
  }
  async function bioVerify() {
    const a = await navigator.credentials.get({ publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: [{ type: 'public-key', id: ub64u(LS.get('cred')), transports: ['internal', 'hybrid'] }],
      userVerification: 'required', timeout: 60000,
    } });
    const flags = new Uint8Array(a.response.authenticatorData)[32];
    if (!(flags & 0x04)) throw new Error('el dispositivo no verificó la huella');
  }

  /* ================= Google OAuth =================
     - El token (1 h) se guarda en localStorage: al reabrir la app dentro de esa hora no se pide nada.
     - El correo de la cuenta se recuerda y se pasa como login_hint: Google no vuelve a preguntar la cuenta.
     - Sin servidor no hay refresh token: al caducar, se renueva al desbloquear o con un toque. */
  function gisReady() {
    return new Promise((res, rej) => {
      const t0 = Date.now();
      (function wait() {
        if (window.google && google.accounts && google.accounts.oauth2) return res();
        if (Date.now() - t0 > 12000) return rej(Object.assign(new Error('No se pudo cargar Google (¿sin conexión?)'), { offline: !navigator.onLine }));
        setTimeout(wait, 120);
      })();
    });
  }
  function loadTok() {
    const t = LS.get('tok', null);
    if (t && t.scope === SCOPE_STR && t.exp > Date.now() + 60000) { S.token = t.t; S.tokenExp = t.exp; }
  }
  async function getToken(interactive) {
    if (!S.token) loadTok();
    if (S.token && S.tokenExp > Date.now() + 60000) return S.token;
    S.token = null;
    if (!interactive) throw Object.assign(new Error('Hay que reconectar con Google'), { needAuth: true });
    await gisReady();
    const email = LS.get('email', '');
    const tok = await new Promise((res, rej) => {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: S.cfg.clientId, scope: SCOPE_STR, include_granted_scopes: true,
        ...(email ? { login_hint: email } : {}),
        callback: r => {
          if (r.error) return rej(new Error(r.error === 'invalid_client' ? 'Client ID no válido: revísalo en Configuración' : (r.error_description || r.error)));
          if (google.accounts.oauth2.hasGrantedAllScopes && !google.accounts.oauth2.hasGrantedAllScopes(r, ...SCOPES))
            return rej(new Error('Acepta todos los permisos que pide Google (Drive y Hojas de cálculo)'));
          S.token = r.access_token; S.tokenExp = Date.now() + (Number(r.expires_in) - 30) * 1000;
          LS.set('tok', { t: S.token, exp: S.tokenExp, scope: SCOPE_STR });
          LS.set('scopes', SCOPE_STR);
          res(S.token);
        },
        error_callback: e => rej(Object.assign(new Error(
          e.type === 'popup_closed' ? 'Has cerrado la ventana de Google' :
          e.type === 'popup_failed_to_open' ? 'El navegador bloqueó la ventana de Google' : (e.message || e.type)), { popup: true })),
      });
      client.requestAccessToken({ prompt: LS.get('scopes', '') === SCOPE_STR ? '' : 'consent', ...(email ? { login_hint: email } : {}) });
    });
    if (!email) {   // recordar la cuenta para la próxima vez
      try {
        const r = await fetch(DRIVE + 'about?fields=user(emailAddress)', { headers: { Authorization: 'Bearer ' + tok } });
        const j = await r.json(); if (j.user && j.user.emailAddress) LS.set('email', j.user.emailAddress);
      } catch {}
    }
    return tok;
  }
  async function api(url, opt = {}, retry = true) {
    const tok = await getToken(opt.interactive);
    let r;
    try {
      r = await fetch(url, {
        method: opt.method || 'GET',
        headers: { Authorization: 'Bearer ' + tok, ...(opt.body ? { 'Content-Type': 'application/json' } : {}) },
        body: opt.body ? JSON.stringify(opt.body) : undefined,
      });
    } catch { throw Object.assign(new Error('Sin conexión'), { offline: true }); }
    if (r.status === 401 && retry) { S.token = null; LS.del('tok'); return api(url, opt, false); }
    if (!r.ok) {
      let m = String(r.status); try { m = (await r.json()).error.message; } catch {}
      throw Object.assign(new Error(m), { status: r.status });
    }
    return r.status === 204 ? null : r.json();
  }

  /* ================= Drive: carpeta "Datos app Cuentame" / hoja "cuentame" ================= */
  async function driveFind(query, interactive) {
    const u = DRIVE + 'files?' + new URLSearchParams({ q: query, fields: 'files(id,name)', orderBy: 'createdTime', pageSize: '10', spaces: 'drive' });
    return (await api(u, { interactive })).files || [];
  }
  async function ensureFile(interactive) {
    if (S.fileId) {      // id recordado: sigue valiendo aunque renombres o muevas la hoja
      try {
        const f = await api(DRIVE + 'files/' + S.fileId + '?fields=id,trashed', { interactive });
        if (!f.trashed) return S.fileId;
      } catch (e) { if (e.offline || e.needAuth || (e.status && e.status !== 404 && e.status !== 403)) throw e; }
      S.fileId = null; LS.del('fileId');
    }
    const { folderName, fileName } = S.cfg;
    let folder = (await driveFind(`mimeType='${FOLDER_MIME}' and name='${qEsc(folderName)}' and trashed=false`, interactive))[0];
    if (!folder) folder = await api(DRIVE + 'files?fields=id', { method: 'POST', body: { name: folderName, mimeType: FOLDER_MIME }, interactive });
    let file = (await driveFind(`mimeType='${SHEET_MIME}' and name='${qEsc(fileName)}' and '${folder.id}' in parents and trashed=false`, interactive))[0];
    if (!file) {
      try {
        file = await api(DRIVE + 'files?fields=id', { method: 'POST', body: { name: fileName, mimeType: SHEET_MIME, parents: [folder.id] }, interactive });
        await writeValues(file.id, [DEFAULT_HEADER], [], interactive);
        toast(`Creada la hoja "${fileName}" en "${folderName}"`);
      } catch (e) {
        if (e.status === 403 || e.status === 404) throw new Error(`No puedo crear "${fileName}" en "${folderName}". Créala tú en esa carpeta (Nuevo → Hojas de cálculo de Google) y vuelve a entrar.`);
        throw e;
      }
    }
    S.fileId = file.id; LS.set('fileId', file.id);
    return S.fileId;
  }

  /* ================= Sheets: leer / escribir (primera pestaña, columnas A:Z) ================= */
  async function readValues(id, interactive) {
    return (await api(SHEETS + id + '/values/' + encodeURIComponent('A:Z') + '?valueRenderOption=FORMATTED_VALUE', { interactive })).values || [];
  }
  async function writeValues(id, rows, old, interactive) {
    const oldClean = Core.cleanValues(old || []);
    const oldWidth = Math.max(3, ...oldClean.map(r => r.length));
    const { rows: padded, width } = Core.padRows(rows, oldClean.length, oldWidth);
    const range = `A1:${Core.colName(width)}${padded.length}`;
    // RAW: nada se interpreta como fórmula (p. ej. "+ perro + simbolo")
    await api(SHEETS + id + '/values/' + encodeURIComponent(range) + '?valueInputOption=RAW',
      { method: 'PUT', body: { range, majorDimension: 'ROWS', values: padded }, interactive });
  }

  /* ================= sincronización =================
     - base  = última versión conocida de la hoja (lo que hay en Drive)
     - queue = cambios hechos en la app aún no escritos (persisten aunque cierres la app o no haya red)
     - vista = base + queue. Al sincronizar se lee la hoja ACTUAL, se reaplican los cambios encima
       (así se respetan las ediciones hechas a mano en la hoja) y se escribe solo si hay diferencias. */
  function recompute() {
    const p = Core.parse(S.base);
    S.header = p.header;
    S.groups = Core.applyOps(p.groups, S.queue);
    S.groups.forEach(Core.indexGroup);
  }
  function cacheBase() {
    if (S.cfg.offline && !S.demo) LS.set('cache', { values: S.base, at: Date.now(), fileId: S.fileId });
    else LS.del('cache');
  }
  function enqueue(op) {
    S.queue.push(op);
    if (!S.demo) LS.set('queue', S.queue);
    recompute(); render(); updateStatus();
    sync(true);
  }

  let syncP = null, again = false, retryT = null;
  function sync(interactive) {
    if (syncP) { again = true; return syncP; }
    syncP = doSync(interactive).finally(() => { syncP = null; if (again) { again = false; sync(false); } });
    return syncP;
  }
  async function doSync(interactive) {
    if (!S.unlocked) return;
    if (S.demo) {                                           // demo: todo en memoria
      if (S.queue.length) { const p = Core.parse(S.base); S.base = Core.serialize(p.header, Core.applyOps(p.groups, S.queue)); S.queue = []; recompute(); render(); toast('Guardado (demo: solo en memoria)'); }
      return;
    }
    if (!navigator.onLine) return updateStatus();
    S.syncing = true; updateStatus();
    try {
      await ensureFile(interactive);
      const fresh = await readValues(S.fileId, interactive);
      const n = S.queue.length;
      if (n) {
        const p = Core.parse(fresh);
        const out = Core.serialize(p.header || DEFAULT_HEADER.slice(), Core.applyOps(p.groups, S.queue.slice(0, n)));
        if (Core.fingerprint(out) !== Core.fingerprint(fresh)) await writeValues(S.fileId, out, fresh, interactive);
        S.base = out;
        S.queue.splice(0, n); LS.set('queue', S.queue);
      } else S.base = fresh;
      const fp = Core.fingerprint(S.base);
      if (fp !== S.lastFp || n) { S.lastFp = fp; recompute(); render(); }
      cacheBase();
      S.needAuth = false; S.err = null; S.lastSync = Date.now(); LS.set('lastSync', S.lastSync);
      if (n) toast('Sincronizado ✓');
      if (S.cfg.legacySheetId) await offerLegacyImport(interactive);
    } catch (e) {
      if (e.needAuth) S.needAuth = true;
      else if (e.offline) { /* se reintenta al volver la conexión */ }
      else { S.err = e.message.length > 80 ? 'Error al sincronizar' : e.message; clearTimeout(retryT); retryT = setTimeout(() => sync(false), 30000); }
      if (e.message && !e.offline && !e.needAuth) toast(e.message);
    } finally { S.syncing = false; updateStatus(); }
  }

  /* importar datos de otra hoja (la de versiones anteriores o una URL de Configuración) */
  async function importFrom(srcId, interactive, ask) {
    const src = await readValues(srcId, interactive);
    const rows = Core.cleanValues(src).length;
    if (!rows) { toast('La hoja de origen está vacía'); return false; }
    if (!confirm(ask.replace('{n}', rows))) return false;
    const cur = await readValues(S.fileId, interactive);
    await writeValues(S.fileId, src, cur, interactive);
    S.base = src; S.lastFp = Core.fingerprint(src); S.queue = []; LS.set('queue', []);
    recompute(); render(); cacheBase(); toast('Datos importados ✓');
    return true;
  }
  async function offerLegacyImport(interactive) {
    const legacy = S.cfg.legacySheetId;
    delete S.cfg.legacySheetId; saveCfg();
    if (legacy === S.fileId || Core.parse(S.base).groups.length) return;
    try { await importFrom(legacy, interactive, `"${S.cfg.fileName}" está vacía. ¿Copio en ella las {n} filas de la hoja que usabas antes?`); }
    catch (e) { toast('No se pudo importar: ' + e.message); }
  }

  /* ================= render ================= */
  const ICO_COPY = '<svg viewBox="0 0 24 24" class="ico cp"><rect x="9" y="9" width="11" height="11" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M5 15V6a2 2 0 0 1 2-2h8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  const ICO_EDIT = '<svg viewBox="0 0 24 24" class="ico"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>';
  const ICO_EYE = '<svg viewBox="0 0 24 24" class="ico"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>';
  const ICO_OPEN = '<svg viewBox="0 0 24 24" class="ico"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';

  function lineHTML(g, l, i, hit) {
    if (!l.text.trim()) return '<div style="height:6px"></div>';
    const url = firstUrl(l.text);
    return `<div class="ln${hit ? ' hit' : ''}" data-g="${g.id}" data-i="${i}" title="Copiar">
      <span class="txt">${esc(l.text)}</span>
      ${url ? `<a class="open" href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="Abrir">${ICO_OPEN}</a>` : ''}
      ${ICO_COPY}</div>`;
  }
  function cardHTML(g, hits, badge) {
    const [t0, ...rest] = g.lines;
    return `<article class="card" data-g="${g.id}">
      <div class="card-h">
        <div class="title ln${hits.has(0) ? ' hit' : ''}" data-g="${g.id}" data-i="0" title="Copiar">${esc(t0.text)}</div>
        ${badge ? `<span class="badge">${esc(g.tipo)}</span>` : ''}
        <button class="edit reveal-btn" data-reveal="${g.id}" title="Mostrar">${ICO_EYE}</button>
        <button class="edit" data-edit="${g.id}" title="Editar">${ICO_EDIT}</button>
      </div>
      ${rest.map((l, k) => lineHTML(g, l, k + 1, hits.has(k + 1))).join('')}
    </article>`;
  }

  function render() {
    if (!S.unlocked) return;
    const tipos = [];
    const counts = new Map();
    for (const g of S.groups) { if (!counts.has(g.tipo)) tipos.push(g.tipo); counts.set(g.tipo, (counts.get(g.tipo) || 0) + 1); }
    if (S.tipo && !counts.has(S.tipo)) S.tipo = null;
    $('#chips').innerHTML =
      `<button class="chip${!S.tipo ? ' on' : ''}" data-tipo="">Todos<b>${S.groups.length}</b></button>` +
      tipos.map(t => `<button class="chip${S.tipo === t ? ' on' : ''}" data-tipo="${esc(t)}">${esc(t)}<b>${counts.get(t)}</b></button>`).join('');
    $('#tiposList').innerHTML = tipos.map(t => `<option value="${esc(t)}">`).join('');

    const base = S.tipo ? S.groups.filter(g => g.tipo === S.tipo) : S.groups;
    const res = Core.search(base, S.q);
    let html = '';
    if (S.q.trim()) {
      html = `<div class="section-h">Resultados <span>${res.length}</span></div><div class="grid">` +
        res.map(r => cardHTML(r.g, r.hits, true)).join('') + '</div>';
    } else {
      let cur = null;
      for (const r of res) {
        if (r.g.tipo !== cur) {
          if (cur !== null) html += '</div>';
          cur = r.g.tipo;
          html += `<div class="section-h">${esc(cur)} <span>${counts.get(cur)}</span><button class="tipo-btn" data-tipo-edit="${esc(cur)}" title="Renombrar o eliminar tipo">⋯</button></div><div class="grid">`;
        }
        html += cardHTML(r.g, r.hits, false);
      }
      if (cur !== null) html += '</div>';
    }
    $('#list').innerHTML = html;
    $('#empty').classList.toggle('hidden', res.length > 0 || !S.groups.length && !S.q);
  }

  /* ================= copiar ================= */
  let clipT;
  async function copy(text, el) {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch {} ta.remove();
    }
    el.classList.add('copied'); setTimeout(() => el.classList.remove('copied'), 650);
    toast('Copiado');
    clearTimeout(clipT);
    clipT = setTimeout(() => { if (document.hasFocus()) navigator.clipboard.writeText('').catch(() => {}); }, 45000);
  }
  const byId = id => S.groups.find(g => g.id === id);

  $('#list').addEventListener('click', e => {
    if (e.target.closest('a.open')) return;
    const te = e.target.closest('[data-tipo-edit]'); if (te) return openTipo(te.dataset.tipoEdit);
    const ed = e.target.closest('[data-edit]'); if (ed) return openEditor(byId(ed.dataset.edit));
    const rv = e.target.closest('[data-reveal]'); if (rv) return rv.closest('.card').classList.toggle('reveal');
    const ln = e.target.closest('.ln'); if (!ln) return;
    if (String(window.getSelection())) return;              // el usuario está seleccionando texto
    const g = byId(ln.dataset.g); const l = g && g.lines[+ln.dataset.i];
    if (l) copy(l.text, ln);
  });
  $('#chips').addEventListener('click', e => {
    const c = e.target.closest('.chip'); if (!c) return;
    S.tipo = c.dataset.tipo || null; render(); window.scrollTo({ top: 0 });
  });
  let qT;
  $('#q').addEventListener('input', e => { clearTimeout(qT); qT = setTimeout(() => { S.q = e.target.value; render(); }, 70); });
  $('#q').addEventListener('keydown', e => { if (e.key === 'Escape') { e.target.value = ''; S.q = ''; render(); } });
  document.addEventListener('keydown', e => {
    if (e.key === '/' && S.unlocked && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA' && !$('#editor').open) {
      e.preventDefault(); $('#q').focus();
    }
  });

  /* ================= editor ================= */
  const dlg = $('#editor');
  let edGroup = null, edBefore = null, edLines = [];
  function autosize(ta) { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 2 + 'px'; }
  function renderEd() {
    $('#edLines').innerHTML = edLines.map((l, i) => `
      <div class="ed-line">
        <span class="n">${i}</span>
        <textarea rows="1" data-i="${i}" placeholder="${i === 0 ? 'Título (p. ej. Netflix)' : 'usuario, pista, url…'}" autocapitalize="off" autocorrect="off" spellcheck="false">${esc(l.text)}</textarea>
        <div class="tools"><button type="button" data-up="${i}" title="Subir">▲</button><button type="button" data-down="${i}" title="Bajar">▼</button></div>
        <button type="button" class="del" data-del="${i}" title="Quitar línea">×</button>
      </div>`).join('');
    $('#edLines').querySelectorAll('textarea').forEach(autosize);
  }
  $('#edLines').addEventListener('input', e => { const ta = e.target.closest('textarea'); if (!ta) return; edLines[+ta.dataset.i].text = ta.value; autosize(ta); });
  $('#edLines').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const sw = (a, c) => { if (c < 0 || c >= edLines.length) return; [edLines[a], edLines[c]] = [edLines[c], edLines[a]]; renderEd(); };
    if (b.dataset.up != null) sw(+b.dataset.up, +b.dataset.up - 1);
    else if (b.dataset.down != null) sw(+b.dataset.down, +b.dataset.down + 1);
    else if (b.dataset.del != null) { edLines.splice(+b.dataset.del, 1); if (!edLines.length) edLines.push({ code: '', text: '' }); renderEd(); }
  });
  $('#edAdd').addEventListener('click', () => {
    edLines.push({ code: '', text: '' }); renderEd();
    const tas = $('#edLines').querySelectorAll('textarea'); tas[tas.length - 1].focus();
  });
  function openEditor(g) {
    edGroup = g || null;
    edBefore = g ? Core.snap(g) : null;
    $('#edTitle').textContent = g ? 'Editar grupo' : 'Nuevo grupo';
    $('#edTipo').value = g ? g.tipo : (S.tipo || '');
    edLines = g ? g.lines.map(l => ({ code: l.code, text: l.text, extra: (l.extra || []).slice() })) : [{ code: '', text: '' }, { code: '', text: '' }, { code: '', text: '' }];
    $('#edDelete').classList.toggle('hidden', !g);
    $('#gen').classList.add('hidden');
    renderEd();
    dlg.showModal();
    (g ? $('#edLines textarea') : ($('#edTipo').value ? $('#edLines textarea') : $('#edTipo'))).focus();
  }
  $('#fab').addEventListener('click', () => openEditor(null));
  $('#edCancel').addEventListener('click', () => dlg.close());
  $('#edDelete').addEventListener('click', () => {
    if (!edGroup || !confirm(`¿Eliminar "${edGroup.lines[0].text}"?`)) return;
    dlg.close(); enqueue({ t: 'delete', before: edBefore });
  });
  $('#edForm').addEventListener('submit', e => {
    e.preventDefault();
    const tipo = $('#edTipo').value.trim();
    const lines = edLines.slice();
    while (lines.length && !lines[lines.length - 1].text.trim()) lines.pop();   // fuera vacías del final
    while (lines.length && !lines[0].text.trim()) lines.shift();
    if (!tipo) return $('#edTipo').focus();
    if (!lines.length) { toast('Escribe al menos el título'); return; }
    const restructured = !!edGroup && JSON.stringify(edGroup.lines.map(l => l.code)) !== JSON.stringify(lines.map(l => l.code));
    dlg.close();
    enqueue({ t: 'upsert', before: edBefore, after: { tipo, lines }, restructured });
  });

  /* ================= generador de contraseñas ================= */
  const genOpts = LS.get('gen', { length: 16, upper: true, lower: true, digits: true, symbols: true, avoidAmbiguous: true });
  const GEN_IDS = { upper: '#genU', lower: '#genL', digits: '#genN', symbols: '#genS', avoidAmbiguous: '#genA' };
  function syncGenUI() {
    $('#genLen').value = genOpts.length; $('#genLenV').textContent = genOpts.length;
    for (const [k, id] of Object.entries(GEN_IDS)) $(id).checked = !!genOpts[k];
  }
  function regen() {
    const r = Core.generate(genOpts);
    $('#genOut').textContent = r.password;
    const lvl = r.bits < 50 ? ['Débil', 25, 'var(--danger)'] : r.bits < 75 ? ['Aceptable', 55, '#f5b94a'] : r.bits < 100 ? ['Fuerte', 80, 'var(--ok)'] : ['Muy fuerte', 100, 'var(--acc2)'];
    $('#genBits').textContent = `${lvl[0]} · ≈ ${r.bits} bits de entropía`;
    $('#genBar').style.width = lvl[1] + '%'; $('#genBar').style.background = lvl[2];
  }
  $('#edGen').addEventListener('click', () => {
    const p = $('#gen'); p.classList.toggle('hidden');
    if (!p.classList.contains('hidden')) { syncGenUI(); regen(); }
  });
  $('#genLen').addEventListener('input', e => { genOpts.length = +e.target.value; $('#genLenV').textContent = genOpts.length; LS.set('gen', genOpts); regen(); });
  for (const [k, id] of Object.entries(GEN_IDS)) $(id).addEventListener('change', e => {
    genOpts[k] = e.target.checked;
    if (!['upper', 'lower', 'digits', 'symbols'].some(x => genOpts[x])) { genOpts.lower = true; syncGenUI(); }
    LS.set('gen', genOpts); regen();
  });
  $('#genRe').addEventListener('click', regen);
  $('#genCopy').addEventListener('click', e => copy($('#genOut').textContent, e.currentTarget));
  $('#genIns').addEventListener('click', () => {
    const pw = $('#genOut').textContent;
    const empty = edLines.findIndex((l, i) => i > 0 && !l.text.trim());       // rellena el primer hueco vacío
    if (empty > 0) edLines[empty].text = pw; else edLines.push({ code: '', text: pw });
    renderEd(); toast('Contraseña añadida'); regen();
  });

  /* ================= gestión de un TIPO ================= */
  const tDlg = $('#tipoDlg');
  let tipoCur = null;
  function openTipo(t) {
    tipoCur = t;
    const n = S.groups.filter(g => g.tipo === t).length;
    $('#tipoName').textContent = t;
    $('#tipoInfo').textContent = `${n} grupo${n === 1 ? '' : 's'}`;
    $('#tipoNew').value = t;
    tDlg.showModal(); $('#tipoNew').select();
  }
  $('#tipoCancel').addEventListener('click', () => tDlg.close());
  $('#tipoForm').addEventListener('submit', e => {
    e.preventDefault();
    const to = $('#tipoNew').value.trim();
    if (!to || to === tipoCur) return tDlg.close();
    const merge = S.groups.some(g => g.tipo === to);
    if (merge && !confirm(`"${to}" ya existe. ¿Juntar los grupos de "${tipoCur}" con "${to}"?`)) return;
    if (S.tipo === tipoCur) S.tipo = to;
    tDlg.close(); enqueue({ t: 'renameTipo', from: tipoCur, to });
  });
  $('#tipoDel').addEventListener('click', () => {
    const n = S.groups.filter(g => g.tipo === tipoCur).length;
    if (!confirm(`¿Eliminar el tipo "${tipoCur}" y sus ${n} grupo${n === 1 ? '' : 's'}?\n\nSe borrarán de la hoja. (Drive guarda el historial de versiones por si acaso.)`)) return;
    tDlg.close(); enqueue({ t: 'deleteTipo', tipo: tipoCur });
  });

  /* ================= bloqueo / arranque ================= */
  async function setupLock() {
    show('lock');
    $('#btnGoogle').classList.add('hidden');
    $('#btnReset').classList.toggle('hidden', !(LS.get('cred') && S.fails >= 2));
    if (LS.get('cred')) { $('#btnUnlockTxt').textContent = 'Desbloquear con huella'; lockMsg('Toca para desbloquear'); }
    else if (await bioAvailable()) { $('#btnUnlockTxt').textContent = 'Activar huella y entrar'; lockMsg('La primera vez registrarás tu huella en este dispositivo.'); }
    else { $('#btnUnlockTxt').textContent = 'Entrar'; lockMsg('Este dispositivo no ofrece huella; se usará solo tu cuenta de Google.'); }
  }
  async function unlock() {
    if (!S.cfg || !S.cfg.clientId) return openSetup();
    try {
      if (LS.get('cred')) await bioVerify();
      else if (await bioAvailable()) { await bioRegister(); toast('Huella activada'); }
      S.fails = 0;
    } catch (e) {
      S.fails++; lockMsg('No se pudo verificar la huella.');
      $('#btnReset').classList.toggle('hidden', S.fails < 2);
      return;
    }
    S.unlocked = true;
    await connect();
  }
  function enterApp() {
    S.lastFp = Core.fingerprint(S.base);
    recompute(); show('app'); render(); updateStatus();
    S.lastAct = Date.now();
  }
  async function connect() {
    $('#btnGoogle').classList.add('hidden');
    const cache = S.cfg.offline ? LS.get('cache', null) : null;
    S.base = cache && cache.fileId === S.fileId ? cache.values : [];
    const hasLocal = !!(cache || S.queue.length);
    if (!navigator.onLine) {
      if (!hasLocal) { S.unlocked = false; lockMsg('Sin conexión y sin copia en este dispositivo. Conéctate para cargar los datos.'); return; }
      enterApp(); return;                     // se sincroniza solo cuando vuelva la conexión
    }
    lockMsg('Conectando con Google…');
    try { await getToken(true); }
    catch (e) {
      if (hasLocal) { S.needAuth = true; enterApp(); return; }   // mostrar la copia local; reconectar con un toque
      lockMsg(e.message);
      if (e.popup) $('#btnGoogle').classList.remove('hidden');   // necesita un toque directo del usuario
      return;
    }
    enterApp();
    await sync(true);
  }
  function lock() {
    S.unlocked = false; S.demo = false;
    S.groups = []; S.base = []; S.header = null;     // la copia local (si está activada) sigue en el dispositivo
    $('#list').innerHTML = ''; $('#chips').innerHTML = ''; $('#q').value = ''; S.q = '';
    if (dlg.open) dlg.close();
    if ($('#tipoDlg').open) $('#tipoDlg').close();
    updateStatus();
    setupLock();
  }

  $('#btnUnlock').addEventListener('click', unlock);
  $('#btnGoogle').addEventListener('click', () => { if (S.unlocked) connect(); });
  $('#btnReset').addEventListener('click', async () => {
    if (!confirm('Se borrará la huella guardada en este dispositivo y tendrás que volver a entrar en Google. ¿Seguir?')) return;
    LS.del('cred'); LS.del('scopes'); LS.del('tok'); S.token = null; S.fails = 0;
    await setupLock();
  });
  $('#btnLock').addEventListener('click', lock);
  $('#btnSync').addEventListener('click', () => { if (!navigator.onLine) return toast('Sin conexión'); sync(true).then(() => { if (!S.err && !S.needAuth) toast('Actualizado'); }); });
  $('#btnPrivacy').addEventListener('click', () => {
    const on = document.body.classList.toggle('private');
    $('#btnPrivacy').classList.toggle('on', on); LS.set('private', on);
  });
  if (LS.get('private', false)) { document.body.classList.add('private'); $('#btnPrivacy').classList.add('on'); }

  // bloqueo por inactividad y al salir de la app
  ['pointerdown', 'keydown', 'scroll', 'touchstart'].forEach(ev => addEventListener(ev, () => (S.lastAct = Date.now()), { passive: true }));
  setInterval(() => {
    if (S.unlocked && !S.syncing && Date.now() - S.lastAct > (S.cfg?.lockMin || 5) * 60000) lock();
  }, 10000);
  // traer cambios hechos en la hoja o en otros dispositivos
  setInterval(() => {
    if (S.unlocked && !S.demo && !document.hidden && navigator.onLine && !dlg.open && !$('#tipoDlg').open) sync(false);
  }, POLL_MS);
  addEventListener('online', () => { updateStatus(); if (S.unlocked) sync(false); });
  addEventListener('offline', updateStatus);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { S.hiddenAt = Date.now(); return; }
    if (!S.unlocked) return;
    if (Date.now() - S.hiddenAt > 60000 && !S.syncing) return lock();
    if (!S.demo && !dlg.open) sync(false);
  });

  /* ================= configuración ================= */
  function openSetup() {
    const f = $('#setupForm');
    const c = S.cfg || DEF_CFG;
    f.clientId.value = c.clientId || ''; f.lockMin.value = c.lockMin || 5; f.offline.checked = c.offline !== false;
    f.folderName.value = c.folderName; f.fileName.value = c.fileName; f.importUrl.value = '';
    $('#acct').textContent = LS.get('email', '') ? 'Cuenta: ' + LS.get('email', '') : '';
    const fid = S.fileId || LS.get('fileId', null);
    $('#where').classList.toggle('hidden', !fid);
    if (fid) {
      $('#sheetLink').href = 'https://docs.google.com/spreadsheets/d/' + fid + '/edit';
      $('#sheetLink').textContent = `${c.folderName} / ${c.fileName} ↗`;
      const ls = S.lastSync || LS.get('lastSync', 0);
      $('#lastSync').textContent = ls ? 'Última sincronización: ' + new Date(ls).toLocaleString('es-ES') : 'Aún sin sincronizar';
    }
    $('#btnReFinger').classList.toggle('hidden', !S.unlocked || S.demo);
    $('#btnLogout').classList.toggle('hidden', !LS.get('email', '') && !LS.get('tok', null));
    $('#importRow').classList.toggle('hidden', !S.unlocked || S.demo);
    show('setup');
  }
  $('#btnSettings').addEventListener('click', openSetup);
  $('#btnCfg').addEventListener('click', openSetup);
  $('#btnSetupCancel').addEventListener('click', () => (S.unlocked ? show('app') : setupLock()));
  $('#setupForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    const clientId = f.clientId.value.replace(/\s+/g, '');
    if (/^GOCSPX-/i.test(clientId)) { toast('Eso es el «secreto del cliente». Pega el ID de cliente'); return f.clientId.focus(); }
    if (!CID_RE.test(clientId)) { toast('El Client ID debe acabar en .apps.googleusercontent.com'); return f.clientId.focus(); }
    const prev = S.cfg || {};
    const next = Object.assign({}, DEF_CFG, prev, {
      clientId, lockMin: Math.max(1, +f.lockMin.value || 5), offline: f.offline.checked,
      folderName: f.folderName.value.trim() || DEF_CFG.folderName, fileName: f.fileName.value.trim() || DEF_CFG.fileName,
    });
    if (next.folderName !== prev.folderName || next.fileName !== prev.fileName) { S.fileId = null; LS.del('fileId'); LS.del('cache'); }
    if (next.clientId !== prev.clientId) { S.token = null; LS.del('tok'); LS.del('scopes'); }
    S.cfg = next; saveCfg();
    if (!S.cfg.offline) LS.del('cache');
    toast('Configuración guardada');
    const importId = f.importUrl.value.trim() ? sheetIdOf(f.importUrl.value) : '';
    if (S.unlocked && !S.demo) {
      show('app');
      await sync(true);
      if (importId && S.fileId) {
        try { await importFrom(importId, true, `¿Copiar las {n} filas de esa hoja en "${S.cfg.fileName}"? Se sustituirá su contenido actual (Drive guarda el historial de versiones).`); }
        catch (err) { toast('No se pudo importar: ' + err.message); }
      }
    } else lock();
  });
  // Enlace de configuración: lleva la config en el #fragmento (no viaja al servidor)
  $('#btnShareCfg').addEventListener('click', e => {
    const f = $('#setupForm');
    const c = { c: f.clientId.value.replace(/\s+/g, ''), f: f.folderName.value.trim(), n: f.fileName.value.trim() };
    if (!CID_RE.test(c.c)) return toast('Rellena antes el Client ID');
    const url = location.origin + location.pathname + '#cfg=' + encodeURIComponent(btoa(unescape(encodeURIComponent(JSON.stringify(c)))));
    copy(url, e.currentTarget);
    toast('Enlace copiado: ábrelo en el otro dispositivo');
  });
  function importCfgFromHash() {
    const m = location.hash.match(/#cfg=([^&]+)/);
    if (!m) return;
    try {
      const c = JSON.parse(decodeURIComponent(escape(atob(decodeURIComponent(m[1])))));
      if (CID_RE.test(c.c)) {
        S.cfg = Object.assign({}, DEF_CFG, S.cfg || {}, { clientId: c.c }, c.f ? { folderName: c.f } : {}, c.n ? { fileName: c.n } : {});
        saveCfg();
        setTimeout(() => toast('Configuración importada'), 300);
      }
    } catch {}
    history.replaceState(null, '', location.pathname + location.search);
  }

  $('#btnReFinger').addEventListener('click', async () => {
    try { await bioRegister(); toast('Huella registrada'); } catch (e) { toast('No se pudo: ' + e.message); }
  });
  $('#btnLogout').addEventListener('click', () => {
    try { if (S.token && window.google) google.accounts.oauth2.revoke(S.token, () => {}); } catch {}
    S.token = null; LS.del('tok'); LS.del('scopes'); LS.del('email');
    toast('Sesión de Google cerrada'); lock();
  });

  /* ================= demo (datos inventados) ================= */
  const DEMO = [
    ['TIPO', 'LINEAS', 'DESCRIPCIÓN'],
    ['CORREO', 'PROTON_L0', 'Proton Mail'], ['CORREO', 'PROTON_L1', 'mi.usuario@proton.me'], ['CORREO', 'PROTON_L2', 'PISTA + ciudad + simbolo'], ['CORREO', 'PROTON_L3', ''],
    ['CORREO', 'GMAIL_L0', 'Gmail personal'], ['CORREO', 'GMAIL_L1', 'ejemplo@gmail.com'], ['CORREO', 'GMAIL_L2', 'Recuperación: a1b2 c3d4'], ['CORREO', 'GMAIL_L3', ''],
    ['MOVIL', 'XIAOMI_L0', 'Cuenta Xiaomi'], ['MOVIL', 'XIAOMI_L1', 'la de Google'], ['MOVIL', 'XIAOMI_L2', ''],
    ['NETFLIX', 'NETFLIX_L0', 'NETFLIX'], ['NETFLIX', 'NETFLIX_L1', 'usuario.demo'], ['NETFLIX', 'NETFLIX_L2', 'pista + SIMBOLO'], ['NETFLIX', 'NETFLIX_L3', ''],
    ['Redes sociales', 'BLA-L01', 'Blablacar'], ['Redes sociales', 'BLA-L02', 'usuario@demo.com'], ['Redes sociales', 'BLA-L03', ''],
    ['Redes sociales', 'WHATS-L0', 'WhatsApp'], ['Redes sociales', 'WHATS-L1', 'Clave copia de seguridad cifrada'], ['Redes sociales', 'WHATS-L2', 'nombre + numero'], ['Redes sociales', 'WHATS-L3', ''],
    ['WEB', 'NEXTDNS-L0', 'NextDNS (bloqueo de webs)'], ['WEB', 'NEXTDNS-L1', 'usuario'], ['WEB', 'NEXTDNS-L2', 'https://my.nextdns.io'], ['WEB', 'NEXTDNS-L3', ''],
  ];
  function startDemo() {
    S.demo = true; S.unlocked = true; S.queue = [];
    S.base = DEMO; enterApp(); toast('Modo demo: datos inventados');
  }
  $('#btnDemo').addEventListener('click', startDemo);

  /* ================= inicio ================= */
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  importCfgFromHash();
  if (/[?&]demo\b/.test(location.search)) startDemo();
  else if (!S.cfg || !S.cfg.clientId) openSetup();
  else setupLock();
})();
