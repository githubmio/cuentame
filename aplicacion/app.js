/* app.js — interfaz, huella (WebAuthn) y Google Sheets API */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const LS = {
    get: (k, d) => { try { const v = localStorage.getItem('claves.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem('claves.' + k, JSON.stringify(v)); } catch {} },
    del: k => { try { localStorage.removeItem('claves.' + k); } catch {} },
  };
  const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
  const API = 'https://sheets.googleapis.com/v4/spreadsheets/';
  const DEFAULT_HEADER = ['TIPO', 'LINEAS', 'DESCRIPCIÓN'];
  const CID_RE = /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/;

  const S = {
    cfg: LS.get('cfg', null), header: null, groups: [], snapshot: '',
    tipo: null, q: '', unlocked: false, demo: false, token: null, tokenExp: 0,
    saving: false, pending: false, fails: 0, lastAct: Date.now(), hiddenAt: 0,
  };

  /* ================= utilidades ================= */
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let toastT;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 1600); }
  function status(msg, warn) { const s = $('#status'); s.textContent = msg || ''; s.classList.toggle('show', !!msg); s.classList.toggle('warn', !!warn); }
  function show(id) { for (const s of ['lock', 'setup', 'app']) $('#' + s).classList.toggle('hidden', s !== id); }
  const lockMsg = m => ($('#lockMsg').textContent = m);
  const firstUrl = t => (String(t).match(/https?:\/\/[^\s)]+/) || [])[0];
  const sheetIdOf = v => ((String(v).match(/\/d\/([a-zA-Z0-9_-]{20,})/) || [])[1]) || String(v).trim();
  const quoteTab = t => `'${t.replace(/'/g, "''")}'!`;
  const readRange = () => (S.cfg.tab ? quoteTab(S.cfg.tab) : '') + 'A:C';
  const writeRange = n => (S.cfg.tab ? quoteTab(S.cfg.tab) : '') + `A1:C${n}`;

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

  /* ================= Google OAuth + Sheets ================= */
  function gisReady() {
    return new Promise((res, rej) => {
      const t0 = Date.now();
      (function wait() {
        if (window.google && google.accounts && google.accounts.oauth2) return res();
        if (Date.now() - t0 > 12000) return rej(new Error('No se pudo cargar Google (¿sin conexión?)'));
        setTimeout(wait, 120);
      })();
    });
  }
  async function getToken() {
    if (!S.token) {
      try { const t = JSON.parse(sessionStorage.getItem('claves.tok') || 'null'); if (t && t.exp > Date.now() + 60000) { S.token = t.t; S.tokenExp = t.exp; } } catch {}
    }
    if (S.token && S.tokenExp > Date.now() + 60000) return S.token;
    await gisReady();
    return new Promise((res, rej) => {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: S.cfg.clientId, scope: SCOPE,
        callback: r => {
          if (r.error) return rej(new Error(r.error === 'invalid_client' ? 'Client ID no válido: revísalo en Configuración' : (r.error_description || r.error)));
          S.token = r.access_token; S.tokenExp = Date.now() + (Number(r.expires_in) - 30) * 1000;
          try { sessionStorage.setItem('claves.tok', JSON.stringify({ t: S.token, exp: S.tokenExp })); } catch {}
          LS.set('consented', true);
          res(S.token);
        },
        error_callback: e => rej(Object.assign(new Error(
          e.type === 'popup_closed' ? 'Has cerrado la ventana de Google' :
          e.type === 'popup_failed_to_open' ? 'El navegador bloqueó la ventana de Google' : (e.message || e.type)), { popup: true })),
      });
      client.requestAccessToken({ prompt: LS.get('consented', false) ? '' : 'consent' });
    });
  }
  async function api(method, path, body, retry = true) {
    const tok = await getToken();
    const r = await fetch(API + path, {
      method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 401 && retry) { S.token = null; sessionStorage.removeItem('claves.tok'); return api(method, path, body, false); }
    if (!r.ok) {
      let m = r.status + ''; try { m = (await r.json()).error.message; } catch {}
      throw new Error(m);
    }
    return r.json();
  }
  const fetchValues = async () =>
    (await api('GET', `${S.cfg.sheetId}/values/${encodeURIComponent(readRange())}?valueRenderOption=FORMATTED_VALUE`)).values || [];

  function applyValues(values) {
    const p = Core.parse(values);
    S.header = p.header; S.groups = p.groups;
    S.groups.forEach(Core.indexGroup);
    S.snapshot = Core.fingerprint(values);
    render();
  }
  async function load(quiet) {
    if (!quiet) status('Cargando…');
    const v = await fetchValues();
    applyValues(v);
    status('');
  }

  async function save() {
    S.groups.forEach(Core.indexGroup);
    render();
    if (S.demo) { toast('Guardado (demo: solo en memoria)'); return; }
    S.saving = true; status('Guardando…');
    try {
      const cur = await fetchValues();
      if (Core.fingerprint(cur) !== S.snapshot) {
        const overwrite = confirm('La hoja ha cambiado desde otro dispositivo.\n\nAceptar → sobrescribir con tu versión\nCancelar → descartar tu cambio y recargar');
        if (!overwrite) { applyValues(cur); S.pending = false; status(''); toast('Recargado desde la hoja'); return; }
      }
      if (!S.header) S.header = DEFAULT_HEADER.slice();
      const out = Core.serialize(S.header, S.groups);
      const oldN = Core.cleanValues(cur).length;
      const padded = out.concat(Array.from({ length: Math.max(0, oldN - out.length) }, () => ['', '', '']));
      const range = writeRange(padded.length);
      // RAW: nada se interpreta como fórmula (p.ej. "+ perro + simbolo")
      await api('PUT', `${S.cfg.sheetId}/values/${encodeURIComponent(range)}?valueInputOption=RAW`, { range, majorDimension: 'ROWS', values: padded });
      S.snapshot = Core.fingerprint(out);
      S.pending = false; status('');
      toast('Guardado ✓');
    } catch (e) {
      S.pending = true;
      status('⚠ Sin guardar · toca para reintentar', true);
      toast('Error al guardar: ' + e.message);
    } finally { S.saving = false; }
  }
  $('#status').addEventListener('click', () => { if (S.pending) save(); });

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
  let edGroup = null, edLines = [];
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
    $('#edTitle').textContent = g ? 'Editar grupo' : 'Nuevo grupo';
    $('#edTipo').value = g ? g.tipo : (S.tipo || '');
    edLines = g ? g.lines.map(l => ({ code: l.code, text: l.text })) : [{ code: '', text: '' }, { code: '', text: '' }, { code: '', text: '' }];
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
    S.groups.splice(S.groups.indexOf(edGroup), 1);
    dlg.close(); save();
  });
  $('#edForm').addEventListener('submit', e => {
    e.preventDefault();
    const tipo = $('#edTipo').value.trim();
    const lines = edLines.slice();
    while (lines.length && !lines[lines.length - 1].text.trim()) lines.pop();   // fuera vacías del final
    while (lines.length && !lines[0].text.trim()) lines.shift();
    if (!tipo) return $('#edTipo').focus();
    if (!lines.length) { toast('Escribe al menos el título'); return; }
    if (edGroup) {
      const g = edGroup;
      const changedStructure = JSON.stringify(g.lines.map(l => l.code)) !== JSON.stringify(lines.map(l => l.code));
      g.lines = lines;
      if (changedStructure) Core.recode(g);
      if (g.tipo !== tipo) { S.groups.splice(S.groups.indexOf(g), 1); g.tipo = tipo; Core.insertGroup(S.groups, g); }
    } else {
      Core.insertGroup(S.groups, Core.newGroup(tipo, lines.map(l => l.text)));
    }
    dlg.close(); save();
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
    Core.renameTipo(S.groups, tipoCur, to);
    if (S.tipo === tipoCur) S.tipo = to;
    tDlg.close(); save();
  });
  $('#tipoDel').addEventListener('click', () => {
    const n = S.groups.filter(g => g.tipo === tipoCur).length;
    if (!confirm(`¿Eliminar el tipo "${tipoCur}" y sus ${n} grupo${n === 1 ? '' : 's'}?\n\nSe borrarán de la hoja. (Drive guarda el historial de versiones por si acaso.)`)) return;
    Core.deleteTipo(S.groups, tipoCur);
    tDlg.close(); save();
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
    if (!S.cfg) return openSetup();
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
  async function connect() {
    lockMsg('Conectando con Google…');
    try {
      await getToken();
      await load();
      show('app'); S.lastAct = Date.now();
    } catch (e) {
      lockMsg(e.message);
      if (e.popup) $('#btnGoogle').classList.remove('hidden');   // necesita un toque directo del usuario
    }
  }
  function lock() {
    S.unlocked = false; S.demo = false;
    S.groups = []; S.header = null; S.snapshot = '';
    $('#list').innerHTML = ''; $('#chips').innerHTML = ''; $('#q').value = ''; S.q = '';
    if (dlg.open) dlg.close();
    if ($('#tipoDlg').open) $('#tipoDlg').close();
    setupLock();
  }

  $('#btnUnlock').addEventListener('click', unlock);
  $('#btnGoogle').addEventListener('click', () => { if (S.unlocked) connect(); });
  $('#btnReset').addEventListener('click', async () => {
    if (!confirm('Se borrará la huella guardada en este dispositivo y tendrás que volver a entrar en Google. ¿Seguir?')) return;
    LS.del('cred'); LS.del('consented'); S.token = null; sessionStorage.removeItem('claves.tok'); S.fails = 0;
    await setupLock();
  });
  $('#btnLock').addEventListener('click', lock);
  $('#btnSync').addEventListener('click', () => load().then(() => toast('Actualizado')).catch(e => toast(e.message)));
  $('#btnPrivacy').addEventListener('click', () => {
    const on = document.body.classList.toggle('private');
    $('#btnPrivacy').classList.toggle('on', on); LS.set('private', on);
  });
  if (LS.get('private', false)) { document.body.classList.add('private'); $('#btnPrivacy').classList.add('on'); }

  // bloqueo por inactividad y al salir de la app
  ['pointerdown', 'keydown', 'scroll', 'touchstart'].forEach(ev => addEventListener(ev, () => (S.lastAct = Date.now()), { passive: true }));
  setInterval(() => {
    if (S.unlocked && !S.saving && Date.now() - S.lastAct > (S.cfg?.lockMin || 5) * 60000) lock();
  }, 10000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { S.hiddenAt = Date.now(); return; }
    if (!S.unlocked) return;
    if (Date.now() - S.hiddenAt > 60000 && !S.saving) return lock();
    if (!S.demo && !S.saving && !S.pending && !dlg.open) load(true).catch(() => {});   // coger cambios de otros dispositivos
  });

  /* ================= configuración ================= */
  function openSetup() {
    const f = $('#setupForm');
    const c = S.cfg || {};
    f.sheet.value = c.sheetId || ''; f.tab.value = c.tab || ''; f.clientId.value = c.clientId || ''; f.lockMin.value = c.lockMin || 5;
    $('#btnReFinger').classList.toggle('hidden', !S.unlocked || S.demo);
    $('#btnLogout').classList.toggle('hidden', !S.cfg);
    show('setup');
  }
  $('#btnSettings').addEventListener('click', openSetup);
  $('#btnCfg').addEventListener('click', openSetup);
  $('#btnSetupCancel').addEventListener('click', () => (S.unlocked ? show('app') : setupLock()));
  $('#setupForm').addEventListener('submit', e => {
    e.preventDefault();
    const f = e.target;
    const clientId = f.clientId.value.replace(/\s+/g, '');
    if (/^GOCSPX-/i.test(clientId)) { toast('Eso es el «secreto del cliente». Pega el ID de cliente'); return f.clientId.focus(); }
    if (!CID_RE.test(clientId)) { toast('El Client ID debe acabar en .apps.googleusercontent.com'); return f.clientId.focus(); }
    S.cfg = { sheetId: sheetIdOf(f.sheet.value), tab: f.tab.value.trim(), clientId, lockMin: Math.max(1, +f.lockMin.value || 5) };
    LS.set('cfg', S.cfg);
    toast('Configuración guardada');
    if (S.unlocked && !S.demo) { show('app'); load().catch(err => toast(err.message)); } else lock();
  });
  // Enlace de configuración: lleva la config en el #fragmento (no viaja al servidor)
  $('#btnShareCfg').addEventListener('click', e => {
    const f = $('#setupForm');
    const c = { s: sheetIdOf(f.sheet.value), t: f.tab.value.trim(), c: f.clientId.value.replace(/\s+/g, '') };
    if (!c.s || !CID_RE.test(c.c)) return toast('Rellena antes la hoja y el Client ID');
    const url = location.origin + location.pathname + '#cfg=' + encodeURIComponent(btoa(JSON.stringify(c)));
    copy(url, e.currentTarget);
    toast('Enlace copiado: ábrelo en el otro dispositivo');
  });
  function importCfgFromHash() {
    const m = location.hash.match(/#cfg=([^&]+)/);
    if (!m) return;
    try {
      const c = JSON.parse(atob(decodeURIComponent(m[1])));
      if (c.s && CID_RE.test(c.c)) {
        S.cfg = { sheetId: c.s, tab: c.t || '', clientId: c.c, lockMin: (S.cfg && S.cfg.lockMin) || 5 };
        LS.set('cfg', S.cfg);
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
    S.token = null; sessionStorage.removeItem('claves.tok'); LS.del('consented');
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
    S.demo = true; S.unlocked = true;
    applyValues(DEMO); show('app'); toast('Modo demo: datos inventados');
  }
  $('#btnDemo').addEventListener('click', startDemo);

  /* ================= inicio ================= */
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  importCfgFromHash();
  if (/[?&]demo\b/.test(location.search)) startDemo();
  else if (!S.cfg) openSetup();
  else setupLock();
})();
