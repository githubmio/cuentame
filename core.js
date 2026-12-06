/* core.js — lógica pura (sin DOM): parseo de la hoja, grupos, guardado y búsqueda difusa.
   Estructura de la hoja: columnas A=TIPO, B=LINEAS, C=DESCRIPCIÓN.
   Un grupo = filas consecutivas del mismo TIPO; termina con una fila de DESCRIPCIÓN vacía. */
(function (root) {
  'use strict';

  let _id = 0;
  const uid = () => 'g' + (++_id) + '_' + Math.random().toString(36).slice(2, 7);

  /* ---------- normalización ---------- */
  function norm(s) {
    return String(s ?? '')
      .normalize('NFD').replace(/[̀-ͯ]/g, '')   // quita acentos
      .toLowerCase();
  }
  function tokens(s) {
    return norm(s).split(/[^a-z0-9ñ]+/).filter(Boolean);
  }

  /* ---------- códigos de LINEAS ---------- */
  // "NETFLIX_L2" -> NETFLIX ; "CO BLOG-L1" -> CO BLOG ; "BLA-L01" -> BLA ; "0001_TUPC" -> 0001_TUPC
  const LRE = /^(.*?)([\s_-]*)L(0*)(\d+)$/i;
  function keyOf(code) {
    const c = String(code ?? '').trim();
    const m = c.match(LRE);
    return m && m[1] ? m[1].trim() : c;
  }

  /* ---------- parseo ----------
     Tolerante a ediciones hechas a mano en la hoja:
     - celdas vacías / con espacios, filas en blanco repetidas, TIPO vacío (hereda el del grupo)
     - LINEAS vacío (grupo escrito a mano sin códigos)
     - columnas D, E… (notas propias): se conservan intactas al guardar */
  const MAXCOL = 26;                                   // A..Z
  function cleanValues(values) {
    const rows = (values || []).map(r => {
      const row = [];
      for (let i = 0; i < Math.max(3, Math.min((r || []).length, MAXCOL)); i++) row.push(r && r[i] != null ? String(r[i]) : '');
      while (row.length > 3 && !row[row.length - 1].trim()) row.pop();
      return row;
    });
    while (rows.length && rows[rows.length - 1].every(c => !c.trim())) rows.pop();
    return rows;
  }

  function parse(values) {
    const rows = cleanValues(values);
    let header = null;
    if (rows.length && norm(rows[0][0]).trim() === 'tipo') header = rows.shift();

    const groups = [];
    let cur = null, prevBlank = false;
    for (const row of rows) {
      const [tipoRaw, code, text] = row, extra = row.slice(3);
      const tipo = tipoRaw.trim();
      const isBlank = !text.trim();
      if (!tipo && !code.trim() && isBlank && !extra.some(c => c.trim())) {   // fila totalmente vacía
        if (cur) cur.lines.push({ code: '', text: '', extra: [] });
        prevBlank = true;
        continue;
      }
      const k = keyOf(code);
      const startNew = !cur
        || (tipo && tipo !== cur.tipo)
        || (prevBlank && !isBlank && (k !== cur.key || !k));
      if (startNew) {
        cur = { id: uid(), tipo: tipo || (cur ? cur.tipo : 'SIN TIPO'), key: k, lines: [], tailCode: '', tailExtra: [] };
        groups.push(cur);
      }
      cur.lines.push({ code: code.trim(), text: text, extra });
      prevBlank = isBlank;
    }
    for (const g of groups) {
      // las líneas vacías finales son el separador: se quitan y se recuerda su código
      while (g.lines.length && !g.lines[g.lines.length - 1].text.trim()) {
        const l = g.lines.pop();
        if (l.code) g.tailCode = l.code;
        if (l.extra && l.extra.length) g.tailExtra = l.extra;
      }
      if (!g.key) g.key = keyFromName(g.lines[0] && g.lines[0].text, g.tipo);
    }
    return { header, groups: groups.filter(g => g.lines.length) };
  }

  /* ---------- recodificar LINEAS tras editar un grupo ---------- */
  function recode(g) {
    const codes = g.lines.map(l => l.code).filter(Boolean);
    // estilo "0000_L0" repetido en todas las líneas
    if (codes.length > 1 && codes.every(c => c === codes[0])) {
      g.lines.forEach(l => (l.code = codes[0]));
      g.tailCode = codes[0];
      return g;
    }
    const m = (codes[0] || '').match(LRE);
    if (codes.length && !m) {                       // código no estándar: conservar
      g.lines.forEach((l, i) => { if (!l.code) l.code = `${g.key}_L${i}`; });
      if (!g.tailCode) g.tailCode = `${g.key}_L${g.lines.length}`;
      return g;
    }
    const base = m ? m[1] : g.key;
    const sep = m ? m[2] : '_';
    const width = m ? (m[3] + m[4]).length : 1;
    const start = m ? parseInt(m[4], 10) : 0;
    const mk = i => `${base}${sep}L${String(start + i).padStart(width, '0')}`;
    g.lines.forEach((l, i) => (l.code = mk(i)));
    g.tailCode = mk(g.lines.length);
    return g;
  }

  function keyFromName(name, tipo) {
    const k = norm(name || tipo).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 14);
    return k || 'GRUPO';
  }

  function newGroup(tipo, lines) {
    const g = { id: uid(), tipo: tipo.trim(), key: keyFromName(lines[0], tipo), lines: lines.map(t => ({ code: '', text: t })), tailCode: '' };
    return recode(g);
  }

  /* Inserta el grupo al final del bloque de su TIPO (mantiene los TIPO contiguos y el orden) */
  function insertGroup(groups, g) {
    let last = -1;
    groups.forEach((x, i) => { if (x.tipo === g.tipo) last = i; });
    if (last === -1) groups.push(g); else groups.splice(last + 1, 0, g);
    return groups;
  }

  /* ---------- serializar a filas ---------- */
  function serialize(header, groups) {
    const out = [];
    if (header) out.push(header.slice());
    for (const g of groups) {
      if (!g.lines.length) continue;
      g.lines.forEach((l, i) => out.push([g.tipo, l.code || `${g.key}_L${i}`, l.text, ...(l.extra || [])]));
      out.push([g.tipo, g.tailCode || `${g.key}_L${g.lines.length}`, '', ...(g.tailExtra || [])]);
    }
    return out;
  }
  /* rellena todas las filas al mismo ancho y añade filas vacías para tapar las sobrantes de la versión anterior */
  function padRows(rows, minRows, minWidth) {
    const w = Math.max(3, minWidth || 0, ...rows.map(r => r.length));
    const out = rows.map(r => r.concat(Array(w - r.length).fill('')));
    while (out.length < minRows) out.push(Array(w).fill(''));
    return { rows: out, width: w };
  }
  const colName = n => { let s = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };

  /* ---------- operaciones (cola de cambios, se reaplican sobre la versión más reciente de la hoja) ----------
     upsert     {before:{tipo,lines:[texto]}|null, after:{tipo, lines:[{code,text,extra}]}, restructured}
     delete     {before}
     renameTipo {from, to}
     deleteTipo {tipo} */
  const snap = g => ({ tipo: g.tipo, lines: g.lines.map(l => l.text) });
  const same = (g, b) => g.tipo === b.tipo && g.lines.length === b.lines.length && g.lines.every((l, i) => l.text === b.lines[i]);
  function findGroup(groups, b) {
    if (!b) return -1;
    let i = groups.findIndex(g => same(g, b));                                            // idéntico
    if (i < 0) i = groups.findIndex(g => g.tipo === b.tipo && g.lines[0] && g.lines[0].text === b.lines[0]);   // mismo título
    if (i < 0) i = groups.findIndex(g => g.lines[0] && g.lines[0].text === b.lines[0]);   // título, otro tipo
    return i;
  }
  function applyOp(groups, op) {
    if (op.t === 'upsert') {
      const i = findGroup(groups, op.before);
      const lines = op.after.lines.map(l => ({ code: l.code || '', text: l.text, extra: (l.extra || []).slice() }));
      if (i < 0) {                                    // nuevo (o el original ya no existe: no se pierde nada)
        const g = newGroup(op.after.tipo, lines.map(l => l.text));
        g.lines.forEach((l, k) => { l.extra = lines[k].extra; });
        insertGroup(groups, g);
        return;
      }
      const g = groups[i];
      g.lines = lines;
      if (op.restructured || lines.some(l => !l.code)) recode(g);
      if (g.tipo !== op.after.tipo) { groups.splice(i, 1); g.tipo = op.after.tipo; insertGroup(groups, g); }
    } else if (op.t === 'delete') {
      const i = groups.findIndex(g => same(g, op.before));
      if (i >= 0) groups.splice(i, 1);                // si alguien lo cambió en la hoja, no se borra a ciegas
    } else if (op.t === 'renameTipo') renameTipo(groups, op.from, op.to);
    else if (op.t === 'deleteTipo') deleteTipo(groups, op.tipo);
  }
  function applyOps(groups, ops) { for (const op of ops || []) applyOp(groups, op); return groups; }

  /* ---------- búsqueda difusa ---------- */
  // Damerau-Levenshtein (OSA) con corte temprano
  function osa(a, b, max) {
    const la = a.length, lb = b.length;
    if (Math.abs(la - lb) > max) return max + 1;
    let p2 = null, p = Array.from({ length: lb + 1 }, (_, j) => j);
    for (let i = 1; i <= la; i++) {
      const c = [i]; let rowMin = i;
      for (let j = 1; j <= lb; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        let v = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + cost);
        if (p2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, p2[j - 2] + 1);
        c[j] = v; if (v < rowMin) rowMin = v;
      }
      if (rowMin > max) return max + 1;
      p2 = p; p = c;
    }
    return p[lb];
  }

  function tokScore(q, t) {
    if (t === q) return 1;
    if (t.startsWith(q)) return 0.95;
    if (q.length >= 2 && t.includes(q)) return 0.85;
    if (q.length < 3) return 0;
    const max = q.length <= 5 ? 1 : q.length <= 9 ? 2 : 3;
    let best = osa(q, t, max);
    for (const L of [q.length - 1, q.length, q.length + 1]) {      // prefijos: para cuando aún se está escribiendo
      if (L >= 3 && L < t.length) best = Math.min(best, osa(q, t.slice(0, L), max));
    }
    return best <= max ? 0.75 * (1 - best / (q.length + 1)) : 0;
  }

  function indexGroup(g) {
    const all = [g.tipo, ...g.lines.map(l => l.text)].join(' ');
    g._tok = [...new Set(tokens(all))];
    g._flat = norm(all).replace(/[^a-z0-9ñ]/g, '');
    g._lineTok = g.lines.map(l => [...new Set(tokens(l.text))]);
    return g;
  }

  function bestIn(q, toks) {
    let b = 0;
    for (const t of toks) { const s = tokScore(q, t); if (s > b) { b = s; if (b === 1) break; } }
    return b;
  }

  /* Devuelve [{g, score, hits:Set(índices de línea)}] ordenado. Todas las palabras deben encajar (AND). */
  function search(groups, query) {
    const qs = tokens(query);
    if (!qs.length) return groups.map(g => ({ g, score: 0, hits: new Set() }));
    const qFlat = norm(query).replace(/[^a-z0-9ñ]/g, '');
    const res = [];
    for (const g of groups) {
      if (!g._tok) indexGroup(g);
      let total = 0, ok = true;
      for (const q of qs) {
        let s = bestIn(q, g._tok);
        if (s < 0.85 && q.length >= 3 && g._flat.includes(q)) s = 0.85;
        if (s <= 0) { ok = false; break; }
        total += s;
      }
      if (!ok && qFlat.length >= 4 && g._flat.includes(qFlat)) { ok = true; total = 0.85 * qs.length; }
      if (!ok) continue;
      const hits = new Set();
      g._lineTok.forEach((lt, i) => { if (qs.some(q => bestIn(q, lt) >= 0.5)) hits.add(i); });
      // bonus si coincide con el título (primera línea) o el TIPO
      const titleBonus = qs.some(q => bestIn(q, g._lineTok[0] || []) >= 0.8 || bestIn(q, tokens(g.tipo)) >= 0.8) ? 0.2 : 0;
      res.push({ g, score: total / qs.length + titleBonus, hits });
    }
    return res.sort((a, b) => b.score - a.score);
  }

  /* compara dos versiones de la hoja ignorando huecos finales */
  function fingerprint(values) { return JSON.stringify(cleanValues(values).map(r => r.map(c => c.trimEnd()))); }
  function cloneGroups(gs) { return gs.map(g => ({ ...g, lines: g.lines.map(l => ({ ...l, extra: (l.extra || []).slice() })) })); }

  /* ---------- gestión de TIPOS ---------- */
  // Renombrar. Si el nuevo nombre ya existe, se fusionan: los grupos pasan al final de ese TIPO.
  function renameTipo(groups, from, to) {
    to = String(to).trim();
    if (!to || to === from) return groups;
    const moving = groups.filter(g => g.tipo === from);
    if (!groups.some(g => g.tipo === to)) { moving.forEach(g => (g.tipo = to)); return groups; }
    const rest = groups.filter(g => g.tipo !== from);
    moving.forEach(g => { g.tipo = to; insertGroup(rest, g); });
    groups.length = 0; groups.push(...rest);
    return groups;
  }
  function deleteTipo(groups, tipo) {
    const keep = groups.filter(g => g.tipo !== tipo);
    groups.length = 0; groups.push(...keep);
    return groups;
  }

  /* ---------- generador de contraseñas (crypto.getRandomValues, sin sesgo) ---------- */
  const SETS = {
    upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', lower: 'abcdefghijklmnopqrstuvwxyz',
    digits: '0123456789', symbols: '!@#$%&*?-_=+.:;/()[]{}',
  };
  const AMBIG = /[O0oIl1|`'"]/g;
  function randInt(n) {                       // entero uniforme en [0, n)
    const lim = Math.floor(0x100000000 / n) * n, b = new Uint32Array(1);
    do { root.crypto.getRandomValues(b); } while (b[0] >= lim);
    return b[0] % n;
  }
  function generate(opts = {}) {
    const o = Object.assign({ length: 16, upper: true, lower: true, digits: true, symbols: true, avoidAmbiguous: true }, opts);
    let sets = ['upper', 'lower', 'digits', 'symbols'].filter(k => o[k]).map(k => o.avoidAmbiguous ? SETS[k].replace(AMBIG, '') : SETS[k]);
    if (!sets.length) sets = [o.avoidAmbiguous ? SETS.lower.replace(AMBIG, '') : SETS.lower];
    const pool = sets.join('');
    const len = Math.max(o.length, sets.length);
    const out = sets.map(s => s[randInt(s.length)]);          // al menos uno de cada tipo elegido
    while (out.length < len) out.push(pool[randInt(pool.length)]);
    for (let i = out.length - 1; i > 0; i--) { const j = randInt(i + 1); [out[i], out[j]] = [out[j], out[i]]; }
    return { password: out.join(''), bits: Math.round(len * Math.log2(pool.length)) };
  }

  const Core = { applyOps, applyOp, snap, padRows, colName, cloneGroups, keyFromName, renameTipo, deleteTipo, generate, norm, tokens, keyOf, parse, serialize, recode, newGroup, insertGroup, search, indexGroup, osa, tokScore, fingerprint, cleanValues, uid };
  root.Core = Core;
  if (typeof module !== 'undefined' && module.exports) module.exports = Core;
})(typeof self !== 'undefined' ? self : globalThis);
