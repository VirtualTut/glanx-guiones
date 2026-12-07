/* Glanx Guiones — del guion al rodaje.
   Todo se guarda en este navegador (localStorage + IndexedDB para imágenes).
   Sin servidor, sin dependencias. */
'use strict';
const APP_V = '202612071154';

/* ================= GUION EN VIVO, LÍNEA POR LÍNEA =================
   Cada línea del guion es una fila de script_lines: varios escriben a la vez en líneas distintas, sin turno.
   La línea donde alguien está escribiendo queda reservada para esa persona (se avisa con presence).
   El resto de pestañas sigue funcionando con turno de edición.
   Si las líneas no se pueden cargar, el guion queda en solo lectura para no pisar lo de los demás.
   Va al principio de app.js: aquí solo se declaran cosas. */
const SL = { on: false, fail: false, pid: null, pos: new Map(), base: new Map(), out: new Map(), flight: new Map(), t: null, busy: null,
  line: null, lineAt: 0, actAt: 0, pt: null, vt: null, warnAt: 0 };
const SL_IDLE = 30e3, SL_PAGE = 1000;
const slOn = () => SL.on && P?.id === SL.pid;
const slFail = () => SL.fail && P?.id === SL.pid;
const slLive = () => slOn() && !!CL.role && CL.role !== 'viewer';

/* ---- orden de las líneas: claves de texto entre las que siempre cabe otra ---- */
const SL_D = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function slMid(a, b) { // clave entre a y b ('' = principio, null = final)
  if (b !== null) { let n = 0; while ((a[n] || '0') === b[n]) n++; if (n) return b.slice(0, n) + slMid(a.slice(n), b.slice(n)); }
  const da = a ? SL_D.indexOf(a[0]) : 0, db = b !== null ? SL_D.indexOf(b[0]) : SL_D.length;
  if (db - da > 1) return SL_D[Math.round((da + db) / 2)];
  if (b !== null && b.length > 1) return b[0];
  return SL_D[da] + slMid(a.slice(1), null);
}
function slKeys(a, b, n) {
  if (n <= 0) return [];
  const m = slMid(a, b), left = Math.floor((n - 1) / 2);
  return [...slKeys(a, m, left), m, ...slKeys(m, b, n - 1 - left)];
}
const slCmp = (pa, ia, pb, ib) => pa < pb ? -1 : pa > pb ? 1 : ia < ib ? -1 : ia > ib ? 1 : 0;
// da clave a las líneas nuevas o movidas, sin tocar las que ya están en orden
function slPositions(blocks) {
  const tails = [], prev = new Array(blocks.length);
  blocks.forEach((b, i) => { // subsecuencia ordenada más larga: esas conservan su clave
    const p = SL.pos.get(b.id); if (p === undefined) return;
    let lo = 0, hi = tails.length;
    while (lo < hi) { const m = (lo + hi) >> 1, j = tails[m]; if (slCmp(SL.pos.get(blocks[j].id), blocks[j].id, p, b.id) < 0) lo = m + 1; else hi = m; }
    prev[i] = lo ? tails[lo - 1] : -1; tails[lo] = i;
  });
  const keep = new Set();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) keep.add(i);
  let a = '', i = 0;
  while (i < blocks.length) {
    if (keep.has(i) && SL.pos.get(blocks[i].id) > a) { a = SL.pos.get(blocks[i].id); i++; continue; }
    let j = i + 1;
    while (j < blocks.length && !(keep.has(j) && SL.pos.get(blocks[j].id) > a)) j++;
    const keys = slKeys(a, j < blocks.length ? SL.pos.get(blocks[j].id) : null, j - i);
    keys.forEach((k, n) => SL.pos.set(blocks[i + n].id, k));
    a = keys[keys.length - 1]; i = j;
  }
}

/* ---- cargar y guardar ---- */
const slData = b => b.h ? { t: b.t, x: b.x, h: b.h } : { t: b.t, x: b.x };
const slSig = (d, pos) => JSON.stringify([d.t, d.x, d.h || '', pos]);
const slRow = (pid, id, data, pos, deleted) => ({ project_id: pid, id, data, pos, deleted, client: MBL.cid, updated_by: CL.user.id, updated_at: new Date().toISOString() });
function slReset() {
  clearTimeout(SL.t); clearTimeout(SL.pt); clearTimeout(SL.vt);
  SL.on = false; SL.fail = false; SL.pid = null; SL.line = null; SL.t = null;
  [SL.pos, SL.base, SL.out, SL.flight].forEach(m => m.clear());
}
async function slFetch(pid) { // por páginas: Supabase entrega máximo 1000 filas por consulta
  const all = [];
  for (let from = 0; ; from += SL_PAGE) {
    const { data, error } = await CL.sb.from('script_lines').select('id,data,pos,deleted,client').eq('project_id', pid).order('id').range(from, from + SL_PAGE - 1);
    if (error) return { data: null, error };
    all.push(...data);
    if (data.length < SL_PAGE) return { data: all, error: null };
  }
}
function slBroken(pid, why) {
  console.warn('guion en vivo no disponible:', why);
  SL.pid = pid; SL.fail = true;
  toast('No se pudo cargar el guion: queda en solo lectura. Recarga la página.');
}
async function slLoad() {
  slReset();
  const pid = CL.pid;
  if (!pid || P?.id !== pid) return;
  if (!MBL.ready) return slBroken(pid, 'sin conexión en vivo');
  let { data, error } = await slFetch(pid);
  if (!error && !data.length && CL.role !== 'viewer') { // primera vez: se suben las líneas que ya tenía el guion
    const keys = slKeys('', null, P.blocks.length);
    ({ error } = await CL.sb.from('script_lines').upsert(P.blocks.map((b, i) => slRow(pid, b.id, slData(b), keys[i], false)), { onConflict: 'project_id,id', ignoreDuplicates: true }));
    if (!error) ({ data, error } = await slFetch(pid));
  }
  if (CL.pid !== pid || P?.id !== pid) return;
  if (error) return slBroken(pid, error.message);
  const rows = data.filter(r => !r.deleted).sort((x, y) => slCmp(x.pos, x.id, y.pos, y.id));
  if (!data.length) return;
  P.blocks = rows.map(r => ({ id: r.id, ...r.data }));
  rows.forEach(r => { SL.pos.set(r.id, r.pos); SL.base.set(r.id, slSig(r.data, r.pos)); });
  SL.pid = pid; SL.on = true;
  if (!P.blocks.length) P.blocks = [{ id: uid(), t: 'action', x: '' }];
  writeProject(P);
}
// anota qué líneas cambiaron respecto a lo último conocido y las manda
function slQueue() {
  if (!slLive()) return;
  slPositions(P.blocks);
  const seen = new Set();
  for (const b of P.blocks) {
    seen.add(b.id);
    const pos = SL.pos.get(b.id), sig = slSig(b, pos);
    if (SL.base.get(b.id) !== sig) { SL.base.set(b.id, sig); SL.out.set(b.id, slRow(SL.pid, b.id, slData(b), pos, false)); }
  }
  for (const id of [...SL.base.keys()]) if (!seen.has(id)) {
    SL.out.set(id, slRow(SL.pid, id, {}, SL.pos.get(id) || 'V', true)); SL.base.delete(id); SL.pos.delete(id);
  }
  if (SL.out.size) { clearTimeout(SL.t); SL.t = setTimeout(slPush, 200); }
}
function slPush() {
  clearTimeout(SL.t); SL.t = null;
  if (SL.busy) return SL.busy.then(() => SL.out.size ? slPush() : null);
  if (!SL.out.size || !CL.sb) return Promise.resolve();
  const sent = SL.out; SL.out = new Map(); SL.flight = sent;
  return SL.busy = (async () => {
    let error;
    try { ({ error } = await CL.sb.from('script_lines').upsert([...sent.values()], { onConflict: 'project_id,id' })); } catch (e) { error = e; }
    SL.busy = null; SL.flight = new Map();
    if (error) { // se devuelven a la cola las que no se hayan vuelto a cambiar
      for (const [id, r] of sent) if (!SL.out.has(id)) SL.out.set(id, r);
      setSaved('Sin conexión: se reintentará', true); clearTimeout(SL.t); SL.t = setTimeout(slPush, 6000); return;
    }
    if (SL.out.size) { clearTimeout(SL.t); SL.t = setTimeout(slPush, 100); } else setSaved('Guardado en la nube');
  })();
}
window.addEventListener('beforeunload', e => { if (SL.out.size || SL.flight.size) { slPush(); e.preventDefault(); e.returnValue = ''; } });

/* ---- cambios de los demás: se aplica solo esa línea, sin repintar el editor ---- */
const slEl = id => $(`#ed > .el[data-id="${CSS.escape(id)}"]`);
function slApply(row) {
  if (!slOn() || !row?.id || (row.project_id && row.project_id !== SL.pid) || row.client === MBL.cid) return;
  if (syncTimer) syncNow(); // primero se recoge lo que estoy escribiendo
  const id = row.id;
  if (SL.out.has(id) || SL.flight.has(id)) return; // lo mío aún va en camino y queda por encima
  const i = P.blocks.findIndex(b => b.id === id), c = caretInfo(), focused = document.activeElement === $('#ed');
  if (row.deleted) {
    SL.base.delete(id); SL.pos.delete(id);
    if (i < 0) return;
    P.blocks.splice(i, 1);
    if (!P.blocks.length) P.blocks.push({ id: uid(), t: 'action', x: '' });
    const el = slEl(id);
    if (el) {
      const near = el.previousElementSibling || el.nextElementSibling, mine = c?.el === el;
      el.remove();
      if (!$('#ed').children.length) $('#ed').appendChild(mkBlock(P.blocks[0]));
      if (mine && focused && near) setCaret(near, near.textContent.length);
    }
  } else {
    const sig = slSig(row.data, row.pos);
    if (SL.base.get(id) === sig) return;
    const b = { id, ...row.data }, moved = SL.pos.get(id) !== row.pos;
    SL.base.set(id, sig); SL.pos.set(id, row.pos);
    if (i >= 0 && !moved) P.blocks[i] = b;
    else {
      if (i >= 0) P.blocks.splice(i, 1);
      let k = P.blocks.findIndex(x => slCmp(SL.pos.get(x.id) || '', x.id, row.pos, id) > 0);
      P.blocks.splice(k < 0 ? P.blocks.length : k, 0, b);
    }
    const ed = $('#ed');
    if (ed) {
      let el = slEl(id); const mine = el && c?.el === el;
      if (!el) el = mkBlock(b); else { el.dataset.t = b.t; el.innerHTML = b.x ? fmtHTML(b) : '<br>'; }
      if (!el.parentNode || moved) {
        const next = P.blocks.slice(P.blocks.indexOf(b) + 1).map(x => slEl(x.id)).find(Boolean);
        ed.insertBefore(el, next || null);
      }
      if (mine && focused) setCaret(el, Math.min(c.off, el.textContent.length));
    }
  }
  slAfterRemote();
}
function slAfterRemote() {
  clearTimeout(SL.vt);
  SL.vt = setTimeout(() => {
    if (!slOn()) return;
    writeProject(P);
    if (UI.view === 'guion') { refreshSide(); markCommented(); slPeersDraw(); }
    else if (UI.view !== 'moodboard') safeRerender();
  }, 150);
}
async function slReload() {
  if (!slOn()) return;
  const pid = SL.pid, { data } = await slFetch(pid);
  if (SL.pid !== pid || !data) return;
  data.forEach(r => slApply({ ...r, client: null }));
  if (SL.out.size) slPush();
}

/* ---- en qué línea está cada uno ---- */
const slPresence = () => slOn() && UI.view === 'guion' && SL.line ? { line: SL.line, lineAt: SL.lineAt } : {};
const slPeers = () => mbPeers().filter(p => p.view === 'guion');
function slHolder(id) { // quién tiene reservada la línea (si no soy yo)
  if (!slOn() || !id) return null;
  return slPeers().find(p => p.line === id && (SL.line !== id || p.lineAt < SL.lineAt || (p.lineAt === SL.lineAt && p.k < MBL.cid))) || null;
}
function slSetLine(id) {
  if (SL.line === id) return;
  SL.line = id; SL.lineAt = Date.now();
  clearTimeout(SL.pt); SL.pt = setTimeout(() => { mbPresence(); slPeersDraw(); }, 120);
}
function slTrack() {
  if (!slLive() || !$('#ed') || document.activeElement !== $('#ed')) return;
  SL.actAt = Date.now(); slSetLine(caretInfo()?.el.dataset.id || null);
}
document.addEventListener('selectionchange', () => slTrack());
setInterval(() => { if (SL.line && Date.now() - SL.actAt > SL_IDLE) slSetLine(null); }, 5000);
function slPeersDraw() {
  $$('#ed > .el.peer').forEach(el => { el.classList.remove('peer'); el.removeAttribute('data-peer'); el.style.removeProperty('--c'); });
  if (!slOn() || !$('#ed')) return;
  for (const p of slPeers()) {
    const el = p.line && slHolder(p.line)?.k === p.k && slEl(p.line); if (!el) continue;
    el.classList.add('peer'); el.dataset.peer = p.name; el.style.setProperty('--c', p.color);
  }
}

/* ---- no dejar tocar la línea de otro ---- */
function slTouched() { // líneas que toca el cursor o la selección
  const sel = getSelection(), ed = $('#ed'); if (!ed || !sel.rangeCount) return [];
  const r = sel.getRangeAt(0);
  if (r.collapsed) { const c = caretInfo(); return c ? [c.el] : []; }
  return $$(':scope > .el', ed).filter(el => r.intersectsNode(el));
}
const slBusyBy = els => { for (const el of els) { const p = el && slHolder(el.dataset.id); if (p) return p; } return null; };
function slStop(e, p) {
  e.preventDefault(); e.stopImmediatePropagation();
  if (Date.now() - SL.warnAt > 2500) { SL.warnAt = Date.now(); toast(`${p.name} está escribiendo en esa línea. Pulsa Enter al final para seguir debajo.`); }
}
function slKeyGuard(e) {
  if (!slOn()) return;
  const mod = e.ctrlKey || e.metaKey;
  const edits = ['Enter', 'Tab', 'Backspace', 'Delete'].includes(e.key) || (mod && /^([0-8biuxv])$/i.test(e.key));
  if (!edits) return;
  const c = caretInfo(); if (!c) return;
  const els = slTouched();
  // Enter al principio o al final de la línea de otro no la cambia: solo crea una línea al lado
  if (e.key === 'Enter' && c.collapsed && c.el.textContent && (c.off === 0 || c.off === c.el.textContent.length)) return;
  if (c.collapsed && e.key === 'Backspace' && c.off === 0) els.push(c.el.previousElementSibling);
  if (c.collapsed && e.key === 'Delete' && c.off === c.el.textContent.length) els.push(c.el.nextElementSibling);
  const p = slBusyBy(els); if (p) slStop(e, p);
}
const slInputGuard = e => { if (!slOn()) return; const p = slBusyBy(slTouched()); if (p) slStop(e, p); };
function slBind(wrap) {
  wrap.addEventListener('keydown', slKeyGuard, true);
  ['beforeinput', 'paste', 'cut'].forEach(ev => wrap.addEventListener(ev, slInputGuard, true));
  wrap.addEventListener('compositionstart', () => { if (slOn() && slBusyBy(slTouched())) $('#ed').blur(); }, true); // tildes: no se pueden cancelar
  wrap.addEventListener('input', () => slTrack(), true);
}

// «Deshacer» de crear/duplicar/borrar escenas sin pisar lo que escribieron los demás
function slUndoBlocks(was, made) {
  const now = new Map(P.blocks.map(b => [b.id, b])), before = new Set(was.map(b => b.id)), after = new Set(made.map(b => b.id));
  const out = was.map(b => now.get(b.id) || (after.has(b.id) ? null : b)).filter(Boolean);
  P.blocks.forEach((b, i) => { // líneas que añadieron otros mientras tanto
    if (before.has(b.id) || after.has(b.id)) return;
    const at = out.findIndex(x => x.id === P.blocks[i - 1]?.id);
    out.splice(at < 0 ? out.length : at + 1, 0, b);
  });
  return out;
}


/* ================= Utilidades ================= */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-5);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const num = v => { const n = parseFloat(String(v).replace(',', '.')); return isFinite(n) ? n : 0; };
const slug = s => (s || 'guion').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'guion';
const app = $('#app');

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 2600);
}
function download(name, data, mime = 'text/plain') {
  const blob = data instanceof Blob ? data : new Blob([data], { type: mime + ';charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function pickFiles(accept, multiple = false) {
  return new Promise(res => {
    // el input va dentro de la página: si queda suelto, algunos navegadores lo descartan y no avisan al elegir el archivo
    const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.multiple = multiple;
    i.style.cssText = 'position:fixed;left:-9999px;opacity:0'; document.body.appendChild(i);
    const done = files => { i.remove(); res(files); };
    i.addEventListener('change', () => done([...i.files]));
    i.addEventListener('cancel', () => done([]));
    i.click();
  });
}
const fmtDate = t => new Date(t).toLocaleString('es-CO', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/* ================= Constantes ================= */
// orden = atajo (Ctrl+0 … Ctrl+8) y orden del Tab
const TYPES = [['act', 'Acto'], ['scene', 'Título de escena'], ['action', 'Acción'], ['character', 'Personaje'], ['dialogue', 'Diálogo'], ['paren', 'Entre paréntesis'], ['transition', 'Transición'], ['shot', 'Toma'], ['text', 'Texto']];
const TYPE_KEYS = TYPES.map(t => t[0]);
const TYPE_LABEL = Object.fromEntries(TYPES);
const NEXT = { act: 'scene', scene: 'action', action: 'action', character: 'dialogue', paren: 'dialogue', dialogue: 'action', transition: 'scene', shot: 'action', text: 'text' };
const LINES_PER_PAGE = 55;
const BD_CATS = [
  ['cast', 'Reparto', '#ef5b5b'], ['extras', 'Extras', '#f5a524'], ['props', 'Utilería', '#a970ff'],
  ['wardrobe', 'Vestuario', '#3e9bff'], ['makeup', 'Maquillaje y peluquería', '#ff6fae'], ['art', 'Arte y escenografía', '#c08457'],
  ['sfx', 'Efectos especiales', '#40c4aa'], ['vfx', 'VFX / posproducción', '#22c3ee'], ['vehicles', 'Vehículos', '#ff8a3d'],
  ['animals', 'Animales', '#9bd149'], ['sound', 'Sonido y música', '#f0d146'], ['equip', 'Equipo especial', '#8b9bb4']
];
const SIZES = ['Gran plano general', 'Plano general', 'Plano conjunto', 'Plano americano', 'Plano medio', 'Plano medio corto', 'Primer plano', 'Primerísimo primer plano', 'Plano detalle', 'Insert', 'POV', 'Sobre el hombro', 'Cenital'];
const ANGLES = ['A la altura de los ojos', 'Picado', 'Contrapicado', 'Cenital', 'Nadir', 'Holandés (inclinado)', 'A ras de suelo', 'Frontal', 'Tres cuartos', 'Perfil', 'De espaldas', 'Sobre el hombro', 'Subjetivo (POV)'];
const MOVES = ['Fijo', 'Paneo', 'Tilt', 'Cámara en mano', 'Gimbal / steadicam', 'Dolly / travelling', 'Dolly in', 'Dolly out', 'Seguimiento', 'Grúa', 'Dron', 'Zoom', 'Rampa de velocidad'];
const DEFAULT_DEPTS = ['Desarrollo y guion', 'Producción', 'Dirección', 'Talento / reparto', 'Cámara', 'Luces y grip', 'Sonido', 'Arte y escenografía', 'Vestuario y maquillaje', 'Locaciones', 'Transporte', 'Alimentación', 'Posproducción', 'Música y derechos', 'Seguros y permisos'];
const CURRENCIES = { COP: 'es-CO', USD: 'en-US', EUR: 'es-ES', MXN: 'es-MX' };

/* ================= Almacenamiento ================= */
const IDX = 'glanx.index', PKEY = id => 'glanx.p.' + id;
const loadIndex = () => { try { return JSON.parse(localStorage.getItem(IDX)) || []; } catch { return []; } };
const saveIndex = l => localStorage.setItem(IDX, JSON.stringify(l));
function loadProject(id) { try { return normalizeProject(JSON.parse(localStorage.getItem(PKEY(id)))); } catch { return null; } }
function writeProject(p) {
  localStorage.setItem(PKEY(p.id), JSON.stringify(p));
  const l = loadIndex().filter(x => x.id !== p.id);
  l.unshift({ id: p.id, title: p.title, updated: p.updated, cloud: !!p.cloud });
  saveIndex(l);
}
let P = null, saveTimer = null, needPush = false;
function setSaved(txt, bad) { const s = $('#saveState'); if (s) { s.textContent = txt; s.classList.toggle('bad', !!bad); } }
function persist() {
  saveTimer = null; if (!P) return;
  P.updated = Date.now();
  autoVersion(localStorage.getItem(PKEY(P.id)), P);
  try { writeProject(P); if (!P.cloud || needPush) setSaved(P.cloud ? 'Guardado' : 'Guardado en este navegador'); if (needPush) { needPush = false; cloudAfterSave(); } }
  catch (e) { setSaved('No se pudo guardar', true); toast('No se pudo guardar: el navegador está lleno. Exporta un respaldo.'); }
}
function save() {
  // moodboard en vivo: se guarda elemento por elemento, sin turno de edición
  if (P?.cloud && UI.view === 'moodboard' && mbLive()) { setSaved('Guardando…'); clearTimeout(saveTimer); saveTimer = setTimeout(persist, 450); mbQueue(); return; }
  slQueue(); // guion en vivo: las líneas cambiadas se mandan una por una
  if (isRO()) { roWarn(); return; }
  if (turnRO() && slLive() && UI.view === 'guion') { setSaved('Guardando…'); clearTimeout(saveTimer); saveTimer = setTimeout(persist, 450); return; }
  needPush = true; setSaved('Guardando…'); clearTimeout(saveTimer); saveTimer = setTimeout(persist, 450);
}
function flushSave() { if (saveTimer) { clearTimeout(saveTimer); persist(); } }

/* Imágenes en IndexedDB */
let _db;
const DB = () => _db ||= new Promise((res, rej) => {
  const r = indexedDB.open('glanx-guiones', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('img');
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
async function idb(mode, fn) {
  const db = await DB();
  return new Promise((res, rej) => {
    const tx = db.transaction('img', mode); const st = tx.objectStore('img'); let out;
    const r = fn(st); if (r) r.onsuccess = () => out = r.result;
    tx.oncomplete = () => res(out); tx.onerror = () => rej(tx.error);
  });
}
const imgPut = (id, data) => idb('readwrite', s => s.put(data, id));
const imgDel = id => idb('readwrite', s => s.delete(id));
const imgCache = new Map();
async function imgGet(id) {
  if (!id) return null;
  if (imgCache.has(id)) return imgCache.get(id);
  let d = null; try { d = await idb('readonly', s => s.get(id)); } catch {}
  if (!d && P?.cloud && CL.user) { d = await cloudGetImg(P.id, id).catch(() => null); if (d) imgPut(id, d).catch(() => {}); }
  if (d) imgCache.set(id, d); return d || null;
}
function hydrate(root = app) {
  $$('img[data-img]', root).forEach(async im => { const d = await imgGet(im.dataset.img); if (d) im.src = d; });
}
function fileToDataUrl(file, max = 1600) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file); const im = new Image();
    im.onload = () => {
      const s = Math.min(1, max / Math.max(im.width, im.height));
      const c = document.createElement('canvas'); c.width = Math.round(im.width * s); c.height = Math.round(im.height * s);
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      res(c.toDataURL('image/jpeg', .85));
    };
    im.onerror = () => { URL.revokeObjectURL(url); rej(new Error('No es una imagen')); };
    im.src = url;
  });
}
async function storeImage(file) {
  const d = await fileToDataUrl(file); const id = 'i' + uid(); await imgPut(id, d); imgCache.set(id, d);
  if (P?.cloud && (CL.editing || mbLive())) {
    const up = cloudPutImg(P.id, id, d).catch(() => {});
    if (mbLive() && UI.view === 'moodboard') await up; // los socios la descargan en cuanto aparece en el tablero
  }
  return id;
}

/* ================= Modelo ================= */
function normalizeProject(p) {
  if (!p || !p.id) return null;
  p.title ||= 'Guion sin título'; p.author ??= 'Glanx Studio'; p.contact ??= ''; p.logline ??= '';
  if (!Array.isArray(p.blocks) || !p.blocks.length) p.blocks = [{ id: uid(), t: 'action', x: '' }];
  p.scenes ||= {}; p.days ||= []; p.boards ||= {};
  p.budget ||= { currency: 'COP', contingency: 10, depts: DEFAULT_DEPTS.map(n => ({ id: uid(), name: n, items: [] })) };
  return p;
}
function newProject(title = 'Guion sin título') {
  return normalizeProject({ id: uid(), title, created: Date.now(), updated: Date.now(),
    blocks: [{ id: uid(), t: 'scene', x: 'INT. LUGAR - DÍA' }, { id: uid(), t: 'action', x: '' }] });
}
const meta = sid => P.scenes[sid] ||= { bd: {}, shots: [], notes: '' };
const cleanChar = x => x.toUpperCase().replace(/\(.*?\)/g, '').replace(/[\^:]+$/, '').trim();
const wrapL = (t, w) => (t || '').split('\n').reduce((a, l) => a + Math.max(1, Math.ceil(l.length / w)), 0);
function blockLines(b) {
  switch (b.t) {
    case 'scene': return 2; case 'action': return wrapL(b.x, 61) + 1; case 'character': return 2;
    case 'paren': return wrapL(b.x, 25); case 'dialogue': return wrapL(b.x, 35); case 'transition': return 2;
    case 'act': return 3; case 'shot': return 2; case 'text': return wrapL(b.x, 61) + 1;
  } return 1;
}
function parseHeading(h) {
  const m = h.match(/^(INT\.?\s*\/\s*EXT\.?|EXT\.?\s*\/\s*INT\.?|I\/E\.?|INTERIOR|EXTERIOR|INT\.?|EXT\.?)\s*(.*)$/i);
  let ie = '', rest = h;
  if (m) { ie = m[1].includes('/') ? 'INT/EXT' : m[1].toUpperCase().startsWith('INT') ? 'INT' : 'EXT'; rest = m[2]; }
  let parts = rest.replace(/^[\s.]*[-–—]\s*/, '').split(/\s+[-–—]\s*|\s*[–—]\s+/);
  if (!m) { // «INSERTO – INTERIOR – COCINA – NOCHE»
    const k = parts.findIndex(x => /^(INT\.?\s*\/\s*EXT|EXT\.?\s*\/\s*INT|I\/E|INTERIOR|EXTERIOR|INT|EXT)\.?$/i.test(x.trim()));
    if (k >= 0) { const t = parts[k].toUpperCase(); ie = t.includes('/') ? 'INT/EXT' : t.startsWith('INT') ? 'INT' : 'EXT'; parts = parts.slice(k + 1); }
  }
  const loc = parts.shift()?.replace(/^[.\s]+/, '').trim() || '—';
  const time = parts.join(' - ').trim();
  const night = /NOCHE|NIGHT|MADRUGADA|ANOCHECER/i.test(time);
  return { ie, loc, time, night };
}
function getScenes() {
  const out = []; let cur = null;
  for (const b of P.blocks) {
    if (b.t === 'scene') { cur = { id: b.id, heading: b.x.toUpperCase().trim(), blocks: [], lines: 2, chars: new Set() }; out.push(cur); continue; }
    if (!cur) continue;
    cur.blocks.push(b); cur.lines += blockLines(b);
    if (b.t === 'character') { const n = cleanChar(b.x); if (n) cur.chars.add(n); }
  }
  out.forEach((s, i) => {
    s.num = i + 1; Object.assign(s, parseHeading(s.heading));
    s.eighths = Math.max(1, Math.round(s.lines / LINES_PER_PAGE * 8)); s.chars = [...s.chars];
  });
  return out;
}
function fmtE(e) { const p = Math.floor(e / 8), r = e % 8; return (p ? String(p) : '') + (r ? (p ? ' ' : '') + r + '/8' : '') || '0'; }
function totalPages() { return Math.max(1, Math.ceil(P.blocks.reduce((a, b) => a + blockLines(b), 0) / LINES_PER_PAGE)); }

/* ================= Parsers (Fountain / texto / FDX) ================= */
const isCaps = s => /[A-ZÁÉÍÓÚÑÜ]/.test(s) && s === s.toUpperCase();
const SCENE_RE = /^(INT|EXT|EST|INT\.?\/EXT|EXT\.?\/INT|I\/E|INTERIOR|EXTERIOR)[.\s\/]/i;
// número de escena delante o detrás: «1. INT CASA – DÍA», «12A INT. …», «INT. CASA - NOCHE 12»
const stripSceneNum = s => s.replace(/^\d+[A-Z]?[.)\-]?\s+/, '').replace(/\s+\d+[A-Z]?\.?$/, '');
const IE_TOKEN = /(^|[\s–—-])(INT|EXT|INTERIOR|EXTERIOR)\.?([\s–—-]|$)/;
const isSceneLine = s => SCENE_RE.test(stripSceneNum(s)) || (/^\d+[A-Z]?[.)]\s/.test(s) && s.length < 90 && isCaps(s) && IE_TOKEN.test(s));
// transiciones en español e inglés: «CORTE A:», «Corte a negro.», «FUNDIDO A NEGRO», «CUT TO:»
const TRANS_RE = /^(CORTE|CORTA|FUNDIDO|FUNDE|DISOLVENCIA|DISUELVE|ENCADENADO|FADE|CUT|SMASH CUT|MATCH CUT|DISSOLVE)\b.{0,25}$/i;
const isTransition = s => s.length <= 35 && (TRANS_RE.test(s) || (isCaps(s) && /(TO:|A:)$/.test(s)));
function parseScript(text) {
  const L = text.replace(/\r/g, '').replace(/\t/g, '    ').split('\n');
  const out = []; let inDia = false, i = 0;
  // portada Fountain (Title: ..., Author: ...)
  if (/^(title|título|credit|author|autor|draft date|contact)\s*:/i.test((L[0] || '').trim())) { while (i < L.length && L[i].trim()) i++; }
  for (; i < L.length; i++) {
    const s = L[i].trim(); const next = (L[i + 1] || '').trim();
    if (!s) { inDia = false; continue; }
    if (/^#+\s*\S/.test(s) || (/^(ACTO|ACT)\s+\S+\.?$/.test(s) && s.length < 30)) { out.push({ t: 'act', x: s.replace(/^#+\s*/, '') }); inDia = false; continue; }
    if (isSceneLine(s) || /^\.[^.]/.test(s)) { out.push({ t: 'scene', x: isSceneLine(s) ? stripSceneNum(s) : s.replace(/^\./, '') }); inDia = false; continue; }
    if (inDia) { out.push({ t: /^\(.*\)$/.test(s) ? 'paren' : 'dialogue', x: s }); continue; }
    if (/^>/.test(s) && !/<$/.test(s)) { out.push({ t: 'transition', x: s.replace(/^>\s*/, '') }); continue; }
    if (isTransition(s) || (isCaps(s) && /(FUNDE A NEGRO\.?|FADE OUT\.?)$/.test(s) && s.length < 40)) { out.push({ t: 'transition', x: s }); continue; }
    if ((/^@/.test(s) || (isCaps(s) && s.length < 45 && !/[.!?…]$/.test(s.replace(/\(.*\)$/, '').trim()))) && next) {
      out.push({ t: 'character', x: s.replace(/^@/, '') }); inDia = true; continue;
    }
    out.push({ t: 'action', x: s.replace(/^!/, '') });
  }
  return out.map(b => ({ id: uid(), ...b }));
}
function parseFDX(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const map = { 'Scene Heading': 'scene', 'Action': 'action', 'Character': 'character', 'Parenthetical': 'paren', 'Dialogue': 'dialogue', 'Transition': 'transition', 'Shot': 'shot', 'General': 'text', 'New Act': 'act', 'End of Act': 'act' };
  return $$('FinalDraft > Content > Paragraph', doc).map(p => ({ id: uid(), t: map[p.getAttribute('Type')] || 'action', x: $$('Text', p).map(t => t.textContent).join('') }))
    .filter(b => b.x.trim());
}
/* ================= Importar PDF / Word (.docx) ================= */
const LIBS = {
  pdf: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
  pdfWorker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
  zip: 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js'
};
function loadScript(src) {
  return new Promise((res, rej) => {
    if (document.querySelector(`script[src="${src}"]`)) return res();
    const s = document.createElement('script'); s.src = src; s.onload = res;
    s.onerror = () => rej(new Error('No se pudo cargar el lector de archivos (revisa la conexión a internet).'));
    document.head.appendChild(s);
  });
}
const cleanTxt = s => String(s || '').replace(/[​‌‍﻿]/g, '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
const modeOf = arr => { const m = new Map(); let best = null, n = 0; arr.forEach(v => { const c = (m.get(v) || 0) + 1; m.set(v, c); if (c > n) { n = c; best = v; } }); return best; };
const NUM_RE = /^\s*\d+[A-Z]?\.?\s*$/;
const CONT_RE = /^\(?(CONTINUED|CONTINÚA|CONTINUA|CONTINÚA:|MORE|MÁS|MAS|CONT'D|CONT\.|SIGUE)\)?:?$/i;

function joinItems(items) {
  items = items.slice().sort((a, b) => a.x - b.x);
  let text = '', end = null, x = null;
  for (const it of items) {
    if (x === null && it.s.trim()) x = it.x;
    if (end !== null && it.x - end > 1.5 && !/\s$/.test(text) && !/^\s/.test(it.s)) text += ' ';
    text += it.s; end = it.x + it.w;
  }
  return { text, x: x ?? items[0]?.x ?? 0, xEnd: end ?? 0 };
}
async function pdfLines(buf, onPage) {
  await loadScript(LIBS.pdf);
  pdfjsLib.GlobalWorkerOptions.workerSrc = LIBS.pdfWorker;
  const doc = await pdfjsLib.getDocument({ data: buf }).promise;
  const lines = [];
  for (let pn = 1; pn <= doc.numPages; pn++) {
    onPage?.(pn, doc.numPages);
    const page = await doc.getPage(pn);
    try { await page.getOperatorList(); } catch { } // carga las fuentes para saber cuáles son negrita
    const tc = await page.getTextContent();
    const boldCache = {};
    const isBold = fn => {
      if (fn in boldCache) return boldCache[fn];
      let b = false; try { const f = page.commonObjs.get(fn); b = !!(f && (f.bold || /bold|black|heavy|semibold|demi/i.test(f.name || ''))); } catch { }
      return boldCache[fn] = b;
    };
    const rows = [];
    for (const it of tc.items) {
      if (!('str' in it) || !cleanTxt(it.str)) continue;
      const [a, b, c, d, x, y] = it.transform; const size = Math.hypot(c, d) || it.height || 12;
      let row = rows.find(r => Math.abs(r.y - y) < Math.max(2, size * .3));
      if (!row) { row = { y, items: [] }; rows.push(row); }
      row.items.push({ x, w: it.width, s: it.str, size, bold: isBold(it.fontName) });
    }
    rows.sort((a, b) => b.y - a.y).forEach(r => {
      const tot = r.items.reduce((s, it) => s + cleanTxt(it.s).length, 0) || 1;
      lines.push({ page: pn, y: r.y, items: r.items,
        size: r.items.reduce((s, it) => s + it.size * cleanTxt(it.s).length, 0) / tot,
        bold: r.items.filter(it => it.bold).reduce((s, it) => s + cleanTxt(it.s).length, 0) >= tot * .8 });
    });
    page.cleanup();
  }
  return lines;
}
/* Líneas del PDF → párrafos con sangría (en pulgadas desde el margen izquierdo) */
function pdfParas(lines) {
  const pre = lines.map(l => ({ ...l, ...joinItems(l.items) }));
  const margin = modeOf(pre.filter(l => cleanTxt(l.text).length > 25).map(l => Math.round(l.x))) ?? Math.min(...pre.map(l => l.x));
  // dónde acaba el texto a la derecha (sin contar números de escena ni de página)
  const textEnd = l => { const its = l.items.filter(it => cleanTxt(it.s)).sort((a, b) => a.x - b.x); while (its.length > 1 && NUM_RE.test(its[its.length - 1].s)) its.pop(); const z = its[its.length - 1]; return z ? z.x + z.w : 0; };
  const ends = pre.filter(l => cleanTxt(l.text).length > 25).map(textEnd).sort((a, b) => a - b);
  const right = ends[Math.floor(ends.length * .95)] || Math.max(...pre.map(l => l.xEnd));
  const gaps = []; pre.forEach((l, i) => { const q = pre[i - 1]; if (q && q.page === l.page && q.y - l.y > 0) gaps.push(Math.round((q.y - l.y) * 2) / 2); });
  const lineGap = modeOf(gaps) || 14;
  const out = []; let prev = null;
  for (const l of pre) {
    // números de escena en los márgenes y números de página
    const sortedIt = l.items.slice().sort((a, b) => a.x - b.x);
    const items = sortedIt.filter((it, i) => {
      if (!NUM_RE.test(it.s)) return true;
      const prevIt = sortedIt.slice(0, i).reverse().find(o => o.s.trim());
      const isolated = !prevIt || it.x - (prevIt.x + prevIt.w) > 18;
      return !((it.x < margin - 8 && sortedIt.length > 1) || (it.x > margin + 5.3 * 72 && isolated));
    });
    if (!items.length) continue;
    const j = joinItems(items); const text = cleanTxt(j.text);
    if (!text || NUM_RE.test(text) || CONT_RE.test(text)) continue;
    const gap = prev && prev.page === l.page ? prev.y - l.y : Infinity;
    const blank = gap > l.size * 1.55;
    // para guiones de cine: «línea en blanco» relativa al interlineado del documento (1.5, doble…)
    const blankR = gap > Math.max(l.size * 1.55, lineGap * 1.4);
    const wrap = !blank && prev && prev.xEnd > right - 50 && !/[​]\s*$/.test(prev.raw);
    const long = j.xEnd > margin + .85 * (right - margin);
    // ¿es continuación de la línea anterior? Sí, si su primera palabra no cabía al final de esa línea
    const firstWord = (text.match(/^\S+/) || [''])[0];
    const fits = !!prev && prev.xEnd + (firstWord.length + 1) * l.size * .55 > right - 2 && !/[​]\s*$/.test(prev.raw);
    const cont = !blank && fits, contR = !blankR && fits;
    const p = { text, raw: j.text, ind: (j.x - margin) / 72, size: l.size, bold: l.bold, blank, blankR, wrap: wrap || cont, cont, contR, gap, long, page: l.page, y: l.y, xEnd: j.xEnd };
    out.push(p); prev = p;
  }
  return out;
}
/* Word .docx (también lo que descarga Google Docs) */
async function docxParas(buf) {
  await loadScript(LIBS.zip);
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new Error('No parece un archivo .docx válido.');
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const kids = (el, name) => el ? [...el.childNodes].filter(n => n.localName === name) : [];
  const kid = (el, name) => kids(el, name)[0];
  const val = (el, a = 'val') => el?.getAttributeNS(W, a) ?? el?.getAttribute('w:' + a) ?? null;
  const onOff = el => el ? !['0', 'false', 'off'].includes(String(val(el)).toLowerCase()) : null;
  const styles = {};
  const sx = await zip.file('word/styles.xml')?.async('string');
  if (sx) {
    const sd = new DOMParser().parseFromString(sx, 'application/xml');
    for (const st of sd.getElementsByTagNameNS(W, 'style')) {
      const pPr = kid(st, 'pPr'), rPr = kid(st, 'rPr'), ind = kid(pPr, 'ind');
      styles[val(st, 'styleId')] = {
        name: val(kid(st, 'name')) || '', based: val(kid(st, 'basedOn')),
        left: ind ? +(val(ind, 'left') ?? val(ind, 'start') ?? 0) : null, jc: val(kid(pPr, 'jc')),
        sz: kid(rPr, 'sz') ? +val(kid(rPr, 'sz')) : null, bold: onOff(kid(rPr, 'b')), caps: onOff(kid(rPr, 'caps'))
      };
    }
  }
  const sv = (id, k) => { for (let i = 0; id && styles[id] && i < 10; i++) { if (styles[id][k] != null) return styles[id][k]; id = styles[id].based; } return null; };
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const out = [];
  for (const p of doc.getElementsByTagNameNS(W, 'p')) {
    const pPr = kid(p, 'pPr'); const sid = val(kid(pPr, 'pStyle'));
    const ind = kid(pPr, 'ind');
    let left = ind ? +(val(ind, 'left') ?? val(ind, 'start') ?? 0) : (sv(sid, 'left') ?? 0);
    const jc = val(kid(pPr, 'jc')) || sv(sid, 'jc');
    let text = '', boldChars = 0, chars = 0, szSum = 0;
    for (const r of p.getElementsByTagNameNS(W, 'r')) {
      const rPr = kid(r, 'rPr'); const rs = val(kid(rPr, 'rStyle'));
      const b = onOff(kid(rPr, 'b')) ?? sv(rs, 'bold') ?? sv(sid, 'bold') ?? false;
      const caps = onOff(kid(rPr, 'caps')) ?? sv(rs, 'caps') ?? sv(sid, 'caps') ?? false;
      const sz = (kid(rPr, 'sz') ? +val(kid(rPr, 'sz')) : null) ?? sv(rs, 'sz') ?? sv(sid, 'sz') ?? 22;
      for (const n of r.childNodes) {
        let t = '';
        if (n.localName === 't') t = n.textContent; else if (n.localName === 'tab') t = '\t'; else if (n.localName === 'br' || n.localName === 'cr') t = ' ';
        if (caps) t = t.toUpperCase();
        text += t; const c = t.replace(/\s/g, '').length; chars += c; if (b) boldChars += c; szSum += sz * c;
      }
    }
    const lead = text.match(/^[\t ]*/)[0];
    const tabs = (lead.match(/\t/g) || []).length, spaces = (lead.match(/ /g) || []).length;
    const clean = cleanTxt(text); if (!clean) continue;
    const name = (styles[sid]?.name || sid || '').toLowerCase();
    const hm = name.match(/^(?:heading|título|titulo|encabezado)\s*(\d)/);
    const level = name === 'title' || name === 'título' || name === 'titulo' ? 0 : hm ? +hm[1] : null;
    let indIn = left / 1440 + tabs * .5 + spaces * .1;
    const caps = isCaps(clean) && clean.length < 40;
    if (jc === 'center') indIn = caps ? 2.2 : Math.max(indIn, 1);
    if (jc === 'right' || jc === 'end') indIn = 4.5;
    // estilos de guion (plantillas de Word, abcguionistas, exportación de Final Draft/Celtx)
    const sn = (styles[sid]?.name || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const stype = /^(new act|end of act)|\bacto\b/.test(sn) ? 'act' : /\bshot\b|\btoma\b/.test(sn) ? 'shot' : /encabezado|scene ?heading|slug/.test(sn) ? 'scene' : /personaje|character/.test(sn) ? 'character'
      : /acotacion|parenthetical|parentesis/.test(sn) ? 'paren' : /dialogo|dialogue/.test(sn) ? 'dialogue'
      : /transicion|transition/.test(sn) ? 'transition' : /descripcion|^action|accion/.test(sn) ? 'action' : null;
    out.push({ text: clean, ind: indIn, size: chars ? szSum / chars / 2 : 11, bold: chars > 0 && boldChars >= chars * .8, level, stype, blank: true });
  }
  // la sangría se mide desde la acción (hay plantillas que dejan margen extra a todo)
  const act = out.filter(p => p.stype === 'action' || (!p.stype && p.text.length > 50 && p.ind < 1.2)).map(p => Math.round(p.ind * 20) / 20);
  const base = act.length ? modeOf(act) : 0;
  out.forEach(p => p.ind = Math.max(0, p.ind - base));
  return out;
}
/* ¿Tiene formato de guion de cine (personajes y diálogos con sangría)? */
/* Sangrías (pulgadas desde el margen de la acción). Las plantillas varían: Final Draft pone el diálogo a 1",
   la de abcguionistas a 0,6"; el personaje va entre 1,4" y 3". */
const IND = { dia: .35, char: 1.4, trans: 3.3 };
const isCharLine = p => p.ind >= IND.char && p.ind < IND.trans && isCaps(p.text) && p.text.length < 45 && !/^\(/.test(p.text) && !isTransition(p.text);
function looksLikeScreenplay(paras) {
  if (paras.some(p => p.stype === 'scene' || p.stype === 'character')) return true;
  const scenes = paras.filter(p => p.ind < IND.dia && isSceneLine(p.text)).length;
  const chars = paras.filter(isCharLine).length;
  const dia = paras.filter(p => p.ind >= IND.dia && p.ind < IND.char).length;
  return (scenes >= 1 && (chars >= 1 || scenes >= 2)) || (chars >= 3 && dia >= 3);
}
function screenplayFromParas(paras) {
  const out = []; let title = '';
  // portada: lo que hay antes de la primera escena, si está en su propia página o son pocas líneas sin diálogos
  const fi = paras.findIndex(p => p.stype === 'scene' || (p.ind < IND.dia && isSceneLine(p.text)));
  if (fi > 0) {
    const pre = paras.slice(0, fi), fs = paras[fi];
    const ownPage = fs.page > 1 && pre.every(p => p.page < fs.page);
    if (ownPage || (pre.length <= 8 && !pre.some(isCharLine))) {
      title = cleanTxt(pre.filter(p => !/^(guion|guión|escrito por|written by|de|by|por)$/i.test(p.text) && !/@|\bwww\.|\d{6,}/.test(p.text)
        && !/^\d+(\.\d+)*\.?\s/.test(p.text) && !/^gui[oó]n\s+(literario|t[eé]cnico)$/i.test(p.text)).slice(0, 1).map(p => p.text).join(' '));
      paras = paras.slice(fi);
    }
  }
  let prevP = null;
  for (const p of paras) {
    let s = p.text, t;
    const lastP = prevP; prevP = p;
    if (p.stype) { t = p.stype === 'action' && isTransition(s) ? 'transition' : p.stype; if (t === 'scene') s = stripSceneNum(s); }
    else if (p.ind < IND.dia && isSceneLine(s)) { t = 'scene'; s = stripSceneNum(s); }
    else if (isTransition(s) || (p.ind >= 2.5 && /:$/.test(s) && isCaps(s)) || (p.ind >= IND.trans + .6 && isCaps(s) && s.length < 30 && !isCharLine(p))) t = 'transition';
    else if (p.ind >= IND.char) t = /^\(/.test(s) ? 'paren' : isCaps(s) && s.length < 45 ? 'character' : 'dialogue';
    else if (p.ind >= IND.dia) t = /^\(/.test(s) ? 'paren' : 'dialogue';
    else t = 'action';
    const prev = out[out.length - 1];
    if (prev && prev.t === 'paren' && !/\)\s*$/.test(prev.x) && t !== 'scene' && t !== 'character') { prev.x += ' ' + s; continue; }
    // «ELENA (CAMBIA DE PRONTO DE ACTITUD Y SE» + «ANIMA)»
    if (prev && prev.t === 'character' && (prev.x.match(/\(/g) || []).length > (prev.x.match(/\)/g) || []).length) { prev.x += ' ' + s; continue; }
    // «3. CONTINUACIÓN … – CONSULTORIO –» + «DÍA»
    if (prev && prev.t === 'scene' && (/[-–—]\s*$/.test(prev.x) || /^\([^)]*\)$/.test(s)) && isCaps(s) && s.length < 30 && (!(p.blankR ?? p.blank) || /^\(/.test(s))) { prev.x += ' ' + s; continue; }
    // líneas cortadas: el diálogo siempre se une; la acción solo si la línea anterior llegaba al margen derecho
    const pBlank = p.blankR ?? p.blank, pCont = p.contR ?? p.cont ?? true;
    if (prev && !pBlank && prev.t === t && (t === 'dialogue' || (t === 'action' && pCont))) { prev.x += ' ' + s; continue; }
    out.push({ t, x: s });
  }
  return { blocks: out, title };
}
/* Guiones de reel / anuncio: títulos, [acotaciones] y texto hablado */
function docFromParas(paras, title) {
  const body = modeOf(paras.flatMap(p => Array(Math.min(50, Math.ceil(p.text.length / 10))).fill(Math.round(p.size * 2) / 2))) || 11;
  const big = p => p.size > body * 1.15;
  const SECTION_RE = /^(HOOKS?|MEAT|CTA|CUERPO|DESARROLLO|CIERRE|INTRO|OUTRO|GANCHO|REMATE|ESCENA|PARTE|BLOQUE|ACTO|SECUENCIA|CONTEXTO|GUI[OÓ]N|SCRIPT|LOCUCI[OÓ]N)\b/i;
  const isLabel = p => /:$/.test(p.text) && p.text.length < 45 && !big(p) && p.level == null;
  const sentence = p => /[.?!…,;:”"»]$/.test(p.text) || !/^[\p{Lu}\d¿¡]/u.test(p.text);
  const isHead = p => !isLabel(p) && !/^\[.*\]$/.test(p.text) && !/https?:\/\//.test(p.text) && p.text.length <= 120 &&
    (p.level != null || (SECTION_RE.test(p.text) && p.text.length <= 90 && !/[?!]$/.test(p.text)) ||
     (!sentence(p) && ((big(p) && p.text.length <= 90) || (p.bold && p.text.length <= 90))));
  // unir líneas cortadas del PDF (también títulos largos que ocupan dos líneas)
  const P2 = [];
  for (const p of paras) {
    const prev = P2[P2.length - 1];
    const same = prev && prev.bold === p.bold && Math.abs(prev.size - p.size) < 1;
    if (same && (p.wrap || (big(prev) && prev.long && p.gap < p.size * 2.1 && !SECTION_RE.test(p.text)))) { prev.text += ' ' + p.text; prev.xEnd = p.xEnd; prev.long = p.long; continue; }
    P2.push({ ...p });
  }
  paras = P2.filter(p => p.text);
  // ¿varios guiones en un archivo? (los títulos más grandes y los que empiezan igual: «Batch…», «Guion…»)
  const heads = paras.filter(isHead);
  let splitIdx = [];
  if (heads.length) {
    const levels = heads.filter(h => h.level != null).map(h => h.level);
    const minL = levels.length ? Math.min(...levels) : null;
    const maxS = Math.max(...heads.map(h => h.size));
    const top = h => minL != null ? h.level === minL : h.size >= maxS - .5 && big(h);
    let tops = heads.filter(top);
    const word = h => (h.text.match(/^[^\s:\d]+/) || [''])[0].toLowerCase();
    const w = modeOf(tops.map(word));
    if (w && w.length > 2 && tops.filter(h => word(h) === w).length >= Math.max(2, tops.length * .6))
      tops = heads.filter(h => word(h) === w && (big(h) || h.bold || h.level != null));
    if (tops.length >= 2) splitIdx = tops.map(h => paras.indexOf(h));
  }
  // en cada sección: el texto normal es voz en off si la sección es HOOK/MEAT/CTA… o tiene 2+ acotaciones entre [corchetes]
  const vo = new Array(paras.length).fill(false);
  let start = 0;
  const mark = (a, b) => {
    const n = paras.slice(a, b).filter(p => /^\[.*\]$/.test(p.text)).length;
    const spoken = n >= 2 || (isHead(paras[a]) && SECTION_RE.test(paras[a].text) && !/^CONTEXTO/i.test(paras[a].text));
    for (let k = a; k < b; k++) vo[k] = spoken;
  };
  paras.forEach((p, k) => { if (k > start && isHead(p)) { mark(start, k); start = k; } }); mark(start, paras.length);
  const classify = (from, to) => {
    const out = [];
    const last = () => out[out.length - 1]?.t;
    const dia = x => { if (!['character', 'paren', 'dialogue'].includes(last())) out.push({ t: 'character', x: 'VOZ EN OFF' }); out.push({ t: 'dialogue', x }); };
    for (let k = from; k < to; k++) {
      const p = paras[k], s = p.text; let m;
      if (isSceneLine(s)) { out.push({ t: 'scene', x: stripSceneNum(s) }); continue; }
      if (isTransition(s)) { out.push({ t: 'transition', x: s }); continue; }
      if (isHead(p)) { out.push({ t: 'scene', x: s }); continue; }
      if (isLabel(p)) { out.push({ t: 'action', x: s }); continue; }
      if (/^\[.*\]$/.test(s)) { out.push({ t: 'action', x: s.slice(1, -1).trim() }); continue; }
      if ((m = s.match(/^(VISUAL|VIDEO|V[IÍ]DEO|IMAGEN|PLANO|B-?ROLL|TEXTO EN PANTALLA|TEXTO|SUPER|GR[AÁ]FICO)\s*:\s*(.+)$/i))) { out.push({ t: 'action', x: s }); continue; }
      if ((m = s.match(/^(AUDIO|VO|V\.O\.|VOZ EN OFF|VOZ|LOCUCI[OÓ]N|NARRADOR|NARRACI[OÓ]N)\s*:\s*(.+)$/i))) { out.push({ t: 'character', x: 'VOZ EN OFF' }); out.push({ t: 'dialogue', x: m[2] }); continue; }
      if ((m = s.match(/^([A-ZÁÉÍÓÚÑÜ][A-ZÁÉÍÓÚÑÜ0-9 .'-]{0,28}?)\s*(\([^)]*\))?\s*:\s*(.+)$/)) && !isSceneLine(s)) {
        out.push({ t: 'character', x: m[1].trim() }); if (m[2]) out.push({ t: 'paren', x: m[2] }); out.push({ t: 'dialogue', x: m[3] }); continue;
      }
      if (last() === 'character') { out.push({ t: /^\(.*\)$/.test(s) ? 'paren' : 'dialogue', x: s }); continue; }
      if (last() === 'paren') { out.push({ t: 'dialogue', x: s }); continue; }
      const next = paras[k + 1];
      if (isCaps(s) && /(TO:|A:)$/.test(s) && s.length < 40) { out.push({ t: 'transition', x: s }); continue; }
      if (isCaps(s) && s.length < 40 && !/[.!?…:]$/.test(s.replace(/\(.*\)$/, '').trim()) && next && k + 1 < to && !isHead(next) && !isSceneLine(next.text) && !isSceneLine(s)) { out.push({ t: 'character', x: s }); continue; }
      if (/^[“"«¨]/.test(s) && !/[”"»]\s*$/.test(s)) { // cita que sigue en las líneas siguientes
        let x = s, j = k;
        while (j + 1 < to && j - k < 6 && !isHead(paras[j + 1]) && !/[”"»]/.test(x.slice(1))) { j++; x += ' ' + paras[j].text; }
        if (/[”"»]/.test(x.slice(1))) { dia(x); k = j; continue; }
      }
      if (/^[“"«].*[”"»]$/.test(s) || vo[k]) { dia(s); continue; }
      out.push({ t: 'action', x: s });
    }
    return out;
  };
  if (splitIdx.length >= 2) {
    const sets = [];
    splitIdx.forEach((at, i) => {
      const from = i === 0 ? 0 : at; const end = splitIdx[i + 1] ?? paras.length;
      const blocks = classify(i === 0 ? 0 : at + 1, end).filter(b => !(i === 0 && b.x === paras[at].text && b.t === 'scene'));
      sets.push({ title: paras[at].text.replace(/[:.\s]+$/, ''), blocks });
    });
    return { sets, all: { title, blocks: classify(0, paras.length) } };
  }
  return { sets: [{ title, blocks: classify(0, paras.length) }] };
}
/* Texto plano con sangrías (guion exportado a .txt desde Final Draft, etc.) */
// páginas con diálogos (nombre en mayúsculas sangrado + texto debajo): ahí está el guion
function guessScriptPages(paras) {
  const cues = new Map();
  paras.forEach((p, i) => { if (p.ind >= IND.char - .3 && isCaps(p.text) && p.text.length < 40 && !isTransition(p.text) && paras[i + 1] && !isCaps(paras[i + 1].text)) cues.set(p.page, (cues.get(p.page) || 0) + 1); });
  const pg = [...cues].filter(([, n]) => n >= 2).map(([k]) => k).sort((a, b) => a - b);
  if (!pg.length) return null;
  let best = [pg[0], pg[0]], cur = [pg[0], pg[0]];
  for (const k of pg.slice(1)) { if (k - cur[1] <= 2) cur[1] = k; else cur = [k, k]; if (cur[1] - cur[0] > best[1] - best[0]) best = [...cur]; }
  // si la primera página con diálogos no abre con una escena, el guion empezó en la anterior
  const onFirst = paras.filter(p => p.page === best[0]);
  const sceneIdx = onFirst.findIndex(p => isSceneLine(p.text)), cueIdx = onFirst.findIndex(p => p.ind >= IND.char - .3 && isCaps(p.text));
  if (sceneIdx < 0 || (cueIdx >= 0 && cueIdx < sceneIdx)) { const back = paras.filter(p => p.page === best[0] - 1 && isSceneLine(p.text)).pop(); if (back) best[0] = back.page; }
  // y sigue mientras haya diálogos o escenas en las páginas siguientes
  const has = k => (cues.get(k) || 0) > 0 || paras.some(p => p.page === k && isSceneLine(p.text));
  while (has(best[1] + 1)) best[1]++;
  return best;
}
function askPages(total, guess) {
  return new Promise(res => {
    const d = $('#dialog');
    d.innerHTML = `<div class="dialog"><h3>¿Qué páginas importar?</h3>
      <p class="muted" style="margin:0 0 8px">Este PDF tiene <b>${total} páginas</b>. Si es una tesis, libro o dossier, importa solo las del guion para que no se mezcle con el resto.</p>
      ${guess ? `<p style="margin:0 0 8px">Parece que el guion está en las páginas <b>${guess[0]}–${guess[1]}</b>.</p>` : ''}
      <div class="row" style="margin:0;justify-content:flex-start"><label style="margin:0">Desde</label><input class="inp" id="pgA" type="number" min="1" max="${total}" value="${guess ? guess[0] : 1}" style="width:90px">
        <label style="margin:0">hasta</label><input class="inp" id="pgB" type="number" min="1" max="${total}" value="${guess ? guess[1] : total}" style="width:90px"></div>
      <div class="row"><button class="btn" data-x>Cancelar</button><button class="btn" data-all>Todo el PDF</button><button class="btn pri" data-ok>Importar esas páginas</button></div></div>`;
    d.hidden = false;
    const done = v => { d.hidden = true; d.onclick = null; res(v); };
    d.onclick = e => {
      if (e.target === d || e.target.closest('[data-x]')) return done(null);
      if (e.target.closest('[data-all]')) return done([1, total]);
      if (e.target.closest('[data-ok]')) { let a = Math.max(1, +$('#pgA').value || 1), b = Math.min(total, +$('#pgB').value || total); if (a > b) [a, b] = [b, a]; done([a, b]); }
    };
  });
}
function txtParas(text) {
  const out = []; let blank = true;
  for (let raw of text.replace(/\r/g, '').split('\n')) {
    raw = raw.replace(/[\f\v\u200b\ufeff]/g, '');
    if (!raw.trim()) { blank = true; continue; }
    if (/^\s{12,}\d{1,3}\.?\s*$/.test(raw)) continue; // número de página a la derecha
    const lead = raw.match(/^[\t ]*/)[0];
    out.push({ text: cleanTxt(raw), ind: (lead.match(/\t/g) || []).length * .5 + (lead.match(/ /g) || []).length * .1, blank, size: 12, bold: false });
    blank = false;
  }
  // la sangría de la acción puede no ser 0
  const base = Math.min(...out.map(p => p.ind)); out.forEach(p => p.ind -= base);
  return out;
}

const upT = b =>['scene', 'character', 'transition', 'act', 'shot'].includes(b.t) ? b.x.toUpperCase() : b.x;
// formato dentro de un elemento: se guarda en b.h (solo <b>, <i> y <u>); b.x es siempre el texto plano
const INLINE = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u' };
function cleanInline(node) {
  let s = '';
  node.childNodes.forEach(n => {
    if (n.nodeType === 3) { s += esc(n.textContent.replace(/\u00a0/g, ' ').replace(/\n/g, ' ')); return; }
    if (n.nodeType !== 1 || n.nodeName === 'BR') return;
    const tags = []; if (INLINE[n.nodeName]) tags.push(INLINE[n.nodeName]);
    const st = n.style;
    if (st) { if (/bold|[6-9]00/.test(st.fontWeight)) tags.push('b'); if (st.fontStyle === 'italic') tags.push('i'); if (/underline/.test(st.textDecoration || st.textDecorationLine || '')) tags.push('u'); }
    const inner = cleanInline(n);
    s += inner ? [...new Set(tags)].reduce((a, t) => `<${t}>${a}</${t}>`, inner) : '';
  });
  return s;
}
const tplOf = h => { const t = document.createElement('template'); t.innerHTML = h; return t.content; };
const fmtHTML = b => b.h ? cleanInline(tplOf(b.h)) : esc(b.x);
function runsOf(b) { // [{s, b, i, u}] para exportar
  if (!b.h) return [{ s: upT(b) }];
  const out = []; const up = upT(b) !== b.x;
  const walk = (node, f) => node.childNodes.forEach(n => {
    if (n.nodeType === 3) { if (n.textContent) out.push({ s: up ? n.textContent.toUpperCase() : n.textContent, ...f }); }
    else if (n.nodeType === 1) walk(n, { ...f, [INLINE[n.nodeName] || '_']: true });
  });
  walk(tplOf(b.h), {}); return out;
}
const fountainText = b => runsOf(b).map(r => { let t = r.s; if (r.u) t = `_${t}_`; if (r.b && r.i) t = `***${t}***`; else if (r.b) t = `**${t}**`; else if (r.i) t = `*${t}*`; return t; }).join('');
function toFountain() {
  let s = `Title: ${P.title}\nAuthor: ${P.author}\n${P.contact ? 'Contact: ' + P.contact + '\n' : ''}\n`;
  let prev = '';
  for (const b of P.blocks) {
    if (!b.x.trim()) continue; const x = b.h ? fountainText(b).trim() : upT(b).trim();
    if (b.t === 'scene') s += `\n${SCENE_RE.test(x) ? '' : '.'}${x}\n`;
    else if (b.t === 'act') s += `\n# ${x}\n`;
    else if (b.t === 'shot') s += `\n!${x}\n`;
    else if (b.t === 'action' || b.t === 'text') s += `\n${isCaps(x) ? '!' : ''}${x}\n`;
    else if (b.t === 'character') s += `\n${x}\n`;
    else if (b.t === 'paren') s += `${/^\(/.test(x) ? x : '(' + x + ')'}\n`;
    else if (b.t === 'dialogue') s += `${x}\n`;
    else if (b.t === 'transition') s += `\n> ${x}\n`;
    prev = b.t;
  }
  return s;
}
function toFDX() {
  const rev = { scene: 'Scene Heading', action: 'Action', character: 'Character', paren: 'Parenthetical', dialogue: 'Dialogue', transition: 'Transition', act: 'New Act', shot: 'Shot', text: 'General' };
  const style = r => [r.b && 'Bold', r.i && 'Italic', r.u && 'Underline'].filter(Boolean).join('+');
  const x = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<?xml version="1.0" encoding="UTF-8" standalone="no" ?>\n<FinalDraft DocumentType="Script" Template="No" Version="5">\n<Content>\n` +
    P.blocks.filter(b => b.x.trim()).map(b => `<Paragraph Type="${rev[b.t]}">${runsOf(b).map(r => `<Text${style(r) ? ` Style="${style(r)}"` : ''}>${x(r.s)}</Text>`).join('')}</Paragraph>`).join('\n') +
    `\n</Content>\n<TitlePage><Content><Paragraph Alignment="Center"><Text>${x(P.title.toUpperCase())}</Text></Paragraph><Paragraph Alignment="Center"><Text>${x(P.author)}</Text></Paragraph></Content></TitlePage>\n</FinalDraft>`;
}

/* ================= Router ================= */
const VIEWS = { guion: renderGuion, escaleta: renderEscaleta, dialogos: renderDialogos, desglose: renderDesglose, planos: renderPlanos, rodaje: renderRodaje, presupuesto: renderPresupuesto, moodboard: renderMoodboard };
const UI = { view: 'guion', sid: null, bdAll: false, shotsAll: false };
function go(view) { if (P) location.hash = `#/p/${P.id}/${view}`; }
function route() {
  syncNow(); flushSave();
  const m = location.hash.match(/^#\/p\/([^/]+)(?:\/(\w+))?/);
  if (m) {
    if (!P || P.id !== m[1]) {
      if (CL.pid && CL.pid !== m[1]) cloudLeave();
      P = loadProject(m[1]); UI.sid = null;
      if ((!P || P.cloud) && CL.pid !== m[1]) {
        UI.view = VIEWS[m[2]] ? m[2] : 'guion';
        cloudOpen(m[1]);
        if (!P) { document.body.classList.add('in-project'); app.innerHTML = '<p class="muted pad">Abriendo el guion de la nube…</p>'; return; }
      }
    }
    if (!P) { location.hash = '#/'; return; }
    UI.view = VIEWS[m[2]] ? m[2] : 'guion';
  } else { P = null; cloudLeave(); }
  render();
}
function render() {
  hideTagpop();
  document.body.classList.toggle('in-project', !!P);
  if (!P) { document.title = 'Glanx Guiones'; renderHome(); return; }
  document.title = `${P.title} · Glanx Guiones`;
  $('#projTitle').value = P.title;
  $$('#tabs a').forEach(a => { a.classList.toggle('on', a.dataset.view === UI.view); a.href = `#/p/${P.id}/${a.dataset.view}`; });
  setSaved(P.cloud ? (CL.editing ? 'Guardado en la nube' : '') : P.updated ? 'Guardado en este navegador' : '');
  document.body.classList.toggle('ro', bodyRO()); $('#projTitle').readOnly = turnRO();
  VIEWS[UI.view]();
  cloudBar(); markCommented(); if (CL.open) cmtRender(); mbPresence();
}
window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', () => { syncNow(); flushSave(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { syncNow(); flushSave(); } });

/* ================= Inicio ================= */
function renderHome() {
  const list = loadIndex().filter(x => !x.cloud && inFolder(x.id));
  setTimeout(cloudHome, 0);
  app.innerHTML = `<div class="home">
    <div class="hero">
      <h1>Del guion <span>al rodaje.</span></h1>
      <p>El espacio de Glanx Studio para escribir guiones y preparar la producción: todo sale del mismo guion, desde el desglose hasta el plan de rodaje y el presupuesto.</p>
      <div class="row">
        <button class="btn pri" data-home="new">+ Nuevo guion</button>
        <button class="btn" data-home="import">Importar archivo</button>
        <button class="btn ghost" data-home="sample">Abrir un guion de ejemplo</button>
      </div>
    </div>
    <div class="soon"><div><b>Guiones para redes sociales</b><span>Reels, TikTok y anuncios, en una página aparte.</span></div><em>Próximamente</em></div>
    <div class="feat">
      <div><b>Guion</b><span>Formato automático, Enter y Tab como en Final Draft</span></div>
      <div><b>Desglose</b><span>Reparto, utilería, vestuario… seleccionando texto</span></div>
      <div><b>Planos</b><span>Tipo, angulación, lente, movimiento y referencia</span></div>
      <div><b>Plan de rodaje</b><span>Por planos o por escenas, arrastra a cada día</span></div>
      <div><b>Presupuesto</b><span>Previsto contra real por departamento</span></div>
      <div><b>Moodboard</b><span>Referencias de Flow, Higgsfield o Pinterest</span></div>
    </div>
    ${folderBar()}
    <section class="hsec cloud">
      <div class="hsec-h"><span class="hsec-i">☁</span><div><h2>En la nube <span class="muted" id="cloudCount"></span></h2><p>Guardados en internet · los ve tu equipo</p></div></div>
      <div id="cloudBox"><p class="muted">Conectando…</p></div>
    </section>
    <section class="hsec local">
      <div class="hsec-h"><span class="hsec-i">💻</span><div><h2>Solo en este equipo <span class="muted">${list.length}</span></h2><p>Guardados en este navegador · nadie más los ve</p></div></div>
    <div class="plist">${list.map(p => `
      <div class="pcard" data-open="${p.id}" draggable="true">
        <span class="badge">Local</span>
        <h3>${esc(p.title)}</h3>
        <div class="meta">Editado ${fmtDate(p.updated)}</div>
        ${folderSelect(p.id)}
        <div class="acts">
          <button class="btn sm" data-up="${p.id}" hidden>Subir a la nube</button>
          <button class="btn sm" data-dup="${p.id}">Duplicar</button>
          <button class="btn sm danger" data-del="${p.id}">Borrar</button>
        </div>
      </div>`).join('') || `<p class="muted">${UI.folder && UI.folder !== 'all' ? 'No hay guiones de este equipo en esta carpeta.' : 'Todavía no hay guiones. Crea uno nuevo o importa uno.'}</p>`}
    </div>
    </section>
    <div class="note" id="dropHome"><b>Importar:</b> PDF, Word (.docx), Final Draft (.fdx), Fountain, .txt o un respaldo .json. Puedes arrastrar el archivo aquí.<br>
      ¿Está en <b>Google Docs</b>? Ábrelo y ve a <b>Archivo › Descargar › Microsoft Word (.docx)</b> o <b>PDF</b>, y luego impórtalo.</div>
    <div class="note"><b>Dónde se guarda:</b> los guiones de «En la nube» se guardan en internet y los ven tus socios. Los de «Solo en este equipo» viven en este navegador. Para pasarlos a otra persona o guardar una copia, usa <b>Exportar › Respaldo completo (.json)</b> y súbelo a Drive; la otra persona lo abre con <b>Importar archivo</b>.</div>
    <div class="fb-box">
      <div><h2>Ayúdanos a mejorar</h2><p>Envíanos tus comentarios sobre la aplicación: qué te sirve, qué falla o qué te gustaría que tuviera.</p></div>
      <button class="btn pri" data-fb>Enviar comentarios</button>
    </div>
  </div>`;
}
app.addEventListener('click', async e => {
  if (P || e.target.closest('select')) return;
  const t = e.target.closest('[data-home],[data-open],[data-dup],[data-del]'); if (!t) return;
  e.stopPropagation();
  if (t.dataset.home === 'new') {
    const p = newProject(); writeProject(p); setFolder(p.id, UI.folder); askPersist(); location.hash = `#/p/${p.id}/guion`;
  } else if (t.dataset.home === 'import') {
    const [f] = await pickFiles('.pdf,.docx,.doc,.fountain,.fdx,.txt,.json'); if (f) importFile(f);
  } else if (t.dataset.home === 'sample') {
    const p = sampleProject(); writeProject(p); location.hash = `#/p/${p.id}/guion`;
  } else if (t.dataset.dup) {
    const src = loadProject(t.dataset.dup); if (!src) return;
    const p = await cloneProject(src, src.title + ' (copia)'); writeProject(p); setFolder(p.id, folderOf(folders(), src.id)); renderHome(); toast('Guion duplicado');
  } else if (t.dataset.del) {
    const src = loadProject(t.dataset.del);
    if (!confirm(`¿Borrar "${src?.title}" de este navegador? No se puede deshacer (salvo que tengas un respaldo .json).`)) return;
    await dropProject(t.dataset.del);
    localStorage.removeItem(PKEY(t.dataset.del)); saveIndex(loadIndex().filter(x => x.id !== t.dataset.del)); renderHome();
  } else if (t.dataset.open) location.hash = `#/p/${t.dataset.open}/guion`;
});
app.addEventListener('dragover', e => { if (!P && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
app.addEventListener('drop', e => { if (P) return; e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) importFile(f); });
function askPersist() { try { navigator.storage?.persist?.(); } catch {} }

/* Imágenes de un proyecto (para respaldo, copia y borrado) */
function imageRefs(p) {
  const refs = [];
  Object.values(p.boards || {}).forEach(arr => arr.forEach(it => it.img && refs.push(it)));
  Object.values(p.canvas || {}).forEach(cv => (cv.items || []).forEach(it => it.img && refs.push(it)));
  Object.values(p.scenes || {}).forEach(m => { if (m.img) refs.push(m); (m.shots || []).forEach(s => s.img && refs.push(s)); });
  return refs;
}
const imageIds = p => [...new Set(imageRefs(p).map(r => r.img))];
async function cloneProject(src, title) {
  const p = normalizeProject(JSON.parse(JSON.stringify(src))); p.id = uid(); p.title = title; p.updated = Date.now(); delete p.cloud;
  const map = {};
  for (const r of imageRefs(p)) {
    if (!map[r.img]) { const d = await imgGet(r.img); map[r.img] = d ? 'i' + uid() : null; if (d) await imgPut(map[r.img], d); }
    r.img = map[r.img];
  }
  return p;
}
async function importFile(f) {
  const name = f.name.replace(/(\.(pdf|docx?|txt|fdx|fountain|json))+$/i, '') || f.name;
  toast(`Importando «${f.name}»…`);
  try {
    if (/\.doc$/i.test(f.name)) throw new Error('Los .doc antiguos de Word no se pueden leer. Ábrelo en Word o Google Docs y guárdalo como .docx o PDF.');
    if (/\.(pdf|docx)$/i.test(f.name)) {
      const isPdf = /\.pdf$/i.test(f.name);
      const buf = await f.arrayBuffer();
      toast(isPdf ? 'Leyendo PDF…' : 'Leyendo documento de Word…');
      let paras;
      if (isPdf) {
        const lines = await pdfLines(buf, (n, t) => { if (t > 3) toast(`Leyendo PDF: página ${n} de ${t}…`); });
        if (!lines.length) throw new Error('Este PDF no tiene texto (parece escaneado o una imagen). Hace falta un PDF exportado desde Word, Google Docs o Final Draft.');
        paras = pdfParas(lines);
        const pages = Math.max(...paras.map(x => x.page || 1));
        const guess = pages > 20 ? guessScriptPages(paras) : null;
        if (guess && guess[1] - guess[0] + 1 < pages * .8) {
          const rng = await askPages(pages, guess);
          if (!rng) { toast('Importación cancelada'); return; }
          paras = paras.filter(x => x.page >= rng[0] && x.page <= rng[1]);
        }
      } else paras = await docxParas(buf);
      if (!paras.length) throw new Error('No se encontró texto en el archivo.');
      let sets;
      if (looksLikeScreenplay(paras)) { const r = screenplayFromParas(paras); sets = [{ title: r.title || name, blocks: r.blocks }]; }
      else {
        const r = docFromParas(paras, name);
        sets = r.sets;
        if (r.all && !confirm(`Este archivo trae ${r.sets.length} guiones:\n\n${r.sets.slice(0, 12).map(s => '• ' + s.title).join('\n')}${r.sets.length > 12 ? '\n…' : ''}\n\nAceptar = un guion por cada uno\nCancelar = todo en un solo guion`)) sets = [r.all];
      }
      sets = sets.filter(s => s.blocks.length);
      if (!sets.length) throw new Error('No se encontró texto en el archivo.');
      const made = sets.map(s => { const p = newProject(s.title || name); p.blocks = s.blocks.map(b => ({ id: uid(), ...b })); writeProject(p); return p; });
      askPersist();
      if (made.length === 1) location.hash = `#/p/${made[0].id}/guion`; else renderHome();
      toast(made.length === 1 ? `Importado: ${made[0].blocks.filter(b => b.t === 'scene').length} escenas` : `Importados ${made.length} guiones`);
      return;
    }
    const text = await f.text();
    if (/\.json$/i.test(f.name)) {
      const data = JSON.parse(text); if (!data.project) throw new Error('No es un respaldo de Glanx Guiones');
      let p = normalizeProject(data.project); if (p) delete p.cloud;
      for (const [id, d] of Object.entries(data.images || {})) { await imgPut(id, d); imgCache.set(id, d); }
      if (loadIndex().some(x => x.id === p.id) && !confirm(`"${p.title}" ya existe en este navegador.\n\nAceptar = reemplazarlo con el respaldo\nCancelar = importarlo como copia`)) p = await cloneProject(p, p.title + ' (importado)');
      writeProject(p); location.hash = `#/p/${p.id}/guion`; toast('Respaldo importado');
      return;
    }
    let blocks;
    if (/\.fdx$/i.test(f.name)) blocks = parseFDX(text);
    else if (/\.txt$/i.test(f.name) && looksLikeScreenplay(txtParas(text))) blocks = screenplayFromParas(txtParas(text)).blocks.map(b => ({ id: uid(), ...b }));
    else blocks = parseScript(text);
    if (!blocks.length) throw new Error('El archivo está vacío');
    const p = newProject(name); p.blocks = blocks; writeProject(p); askPersist();
    location.hash = `#/p/${p.id}/guion`; toast(`Importado: ${blocks.filter(b => b.t === 'scene').length} escenas`);
  } catch (err) { alert('No se pudo importar: ' + err.message); }
}

/* ================= Cabecera ================= */
$('#projTitle').addEventListener('input', e => { if (!P) return; P.title = e.target.value || 'Guion sin título'; document.title = `${P.title} · Glanx Guiones`; save(); });
$('#menuBtn').addEventListener('click', e => { e.stopPropagation(); $('#menu').hidden = !$('#menu').hidden; });
document.addEventListener('click', e => { if (!e.target.closest('.menu')) $('#menu').hidden = true; });
$('#menu').addEventListener('click', async e => {
  const a = e.target.closest('[data-act]')?.dataset.act; if (!a) return;
  $('#menu').hidden = true; syncNow(); flushSave();
  if (a === 'export') exportDialog();
  else if (a === 'pdf') printScript();
  else if (a === 'printview') printView();
  else if (a === 'fountain') download(slug(P.title) + '.fountain', toFountain());
  else if (a === 'fdx') download(slug(P.title) + '.fdx', toFDX(), 'application/xml');
  else if (a === 'json') {
    download(`${slug(P.title)}-${new Date().toISOString().slice(0, 10)}.glanx.json`, await backupJSON(), 'application/json');
    toast('Respaldo descargado: súbelo a Drive');
  } else if (a === 'versions') versionsDialog();
  else if (a === 'info') infoDialog();
});
function infoDialog() {
  const d = $('#dialog');
  d.innerHTML = `<div class="dialog"><h3>Datos del guion</h3>
    <label>Título</label><input class="inp" id="dTitle" value="${esc(P.title)}">
    <label>Escrito por</label><input class="inp" id="dAuthor" value="${esc(P.author)}">
    <label>Contacto (sale en la portada del PDF)</label><input class="inp" id="dContact" value="${esc(P.contact)}">
    <label>Logline</label><textarea class="inp" id="dLog">${esc(P.logline)}</textarea>
    <div class="row"><button class="btn" data-x>Cancelar</button><button class="btn pri" data-ok>Guardar</button></div></div>`;
  d.hidden = false;
  d.onclick = e => {
    if (e.target === d || e.target.closest('[data-x]')) d.hidden = true;
    if (e.target.closest('[data-ok]')) {
      if (turnRO()) { d.hidden = true; return toast('Para cambiar los datos del guion necesitas el turno de edición.'); }
      P.title = $('#dTitle').value.trim() || 'Guion sin título'; P.author = $('#dAuthor').value.trim();
      P.contact = $('#dContact').value.trim(); P.logline = $('#dLog').value.trim();
      d.hidden = true; save(); render();
    }
  };
}
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (P) { syncNow(); flushSave(); toast('Guardado'); } }
  if (e.key === 'Escape') { $('#lightbox').hidden = true; $('#dialog').hidden = true; hideTagpop(); }
});

async function backupJSON() {
  const images = {}; for (const id of imageIds(P)) { const d = await imgGet(id); if (d) images[id] = d; }
  return JSON.stringify({ app: 'glanx-guiones', version: 1, exported: Date.now(), project: P, images });
}

/* ================= Exportar (todo o por secciones) ================= */
const EXP = [['guion', 'Guion (con portada)'], ['escaleta', 'Escaleta'], ['desglose', 'Desglose'], ['planos', 'Lista de planos'], ['rodaje', 'Plan de rodaje'], ['presupuesto', 'Presupuesto'], ['dialogos', 'Diálogos por personaje'], ['moodboard', 'Moodboard']];
const mbBoards = () => { const names = mbNames(); return Object.entries(P.canvas || {}).filter(([sid, cv]) => names.has(sid) && cv.items?.some(i => i.type !== 'slot' && i.type !== 'conn')); };
function expInfo(k) {
  const sc = getScenes();
  if (k === 'guion') return `≈ ${totalPages()} pág.`;
  if (k === 'escaleta') return `${sc.length} escenas`;
  if (k === 'dialogos') return `${dialogueData(sc).length} personajes`;
  if (k === 'desglose') return `${bdElements().length} elementos`;
  if (k === 'planos') return `${sc.reduce((a, s) => a + meta(s.id).shots.length, 0)} planos`;
  if (k === 'rodaje') return `${P.days.length} días`;
  if (k === 'presupuesto') return money(budgetTotals().total);
  if (k === 'moodboard') return `${mbBoards().length} tableros`;
}
function exportDialog() {
  UI.exp ||= new Set(EXP.map(e => e[0]));
  const d = $('#dialog');
  d.innerHTML = `<div class="dialog"><h3>Exportar</h3>
    <div class="row" style="margin:0 0 4px"><span class="muted" style="font-size:12px">Qué incluir</span><span class="spacer"></span><button class="btn sm" data-all>Todo</button><button class="btn sm" data-none>Nada</button></div>
    <div class="chk-list">${EXP.map(([k, l]) => `<label class="chk"><input type="checkbox" data-s="${k}" ${UI.exp.has(k) ? 'checked' : ''}><span>${l}</span><span class="muted">${expInfo(k)}</span></label>`).join('')}</div>
    <label class="chk" style="margin-top:10px"><input type="checkbox" data-json checked><span>Respaldo .json dentro del .zip</span><span class="muted">para volver a abrirlo aquí</span></label>
    <p class="muted" style="font-size:12px;margin:10px 0 0"><b>PDF:</b> un solo documento con lo marcado (en la ventana de imprimir, elige «Guardar como PDF»).<br><b>Archivos .zip:</b> guion en Fountain y Final Draft, los Excel, imágenes de los planos, moodboards en PNG y el respaldo.</p>
    <div class="xl-row"><span class="muted">Excel sueltos</span>
      <button class="btn sm" data-xl="desglose">Desglose general</button><button class="btn sm" data-xl="presupuesto">Presupuesto</button><button class="btn sm" data-xl="planos">Lista de planos</button><button class="btn sm" data-xl="rodaje" title="Una fila por plano, con casillas para video, audio y notas">Script de rodaje</button><button class="btn sm" data-xl="dialogos">Diálogos</button></div>
    <div class="row"><button class="btn" data-x>Cancelar</button><button class="btn" data-zip>Archivos (.zip)</button><button class="btn pri" data-pdf>PDF</button></div></div>`;
  d.hidden = false;
  const secs = () => EXP.map(e => e[0]).filter(k => $(`[data-s="${k}"]`, d).checked);
  d.onclick = e => {
    if (e.target === d || e.target.closest('[data-x]')) { d.hidden = true; return; }
    if (e.target.closest('[data-all]') || e.target.closest('[data-none]')) { const on = !!e.target.closest('[data-all]'); $$('[data-s]', d).forEach(x => x.checked = on); return; }
    const pdf = e.target.closest('[data-pdf]'), zip = e.target.closest('[data-zip]'); if (!pdf && !zip) return;
    const S = secs(); if (!S.length) return toast('Marca al menos una sección');
    UI.exp = new Set(S); d.hidden = true;
    if (pdf) exportPDF(S); else exportZip(S, $('[data-json]', d).checked);
  };
}
const prHead = t => `<header class="pr-h"><span>${esc(P.title)}</span><h1>${t}</h1></header>`;
function prDesglose(scenes) {
  const rows = scenes.map(s => {
    const m = meta(s.id);
    const cats = BD_CATS.map(([k, l, c]) => { const v = [...new Set([...(k === 'cast' ? s.chars : []), ...(m.bd[k] || [])])]; return v.length ? `<tr><td style="color:${c};font-weight:700;width:170px">${l}</td><td>${esc(v.join(', '))}</td></tr>` : ''; }).join('');
    if (!cats && !m.notes && !m.desc) return '';
    const ficha = [['Locación', locOf(s)], ['Set', setOf(s)], ['INT/EXT', s.ie], ['Día/noche', dayNight(s)], ['Día dramático', m.dday]].filter(x => x[1]).map(([l, v]) => `<b>${l}:</b> ${esc(v)}`).join(' · ');
    return `<div class="pr-block"><h3>${s.num}. ${esc(s.heading)} <small>${fmtE(s.eighths)} pág.</small></h3><div class="pr-el">${ficha}</div>${descOf(s) ? `<p class="pr-el">${esc(descOf(s))}</p>` : ''}<table class="pr-table">${cats}${m.notes ? `<tr><td style="width:170px;font-weight:700">Notas</td><td>${esc(m.notes)}</td></tr>` : ''}</table></div>`;
  }).join('');
  return rows || '<p>Aún no hay nada desglosado.</p>';
}
function prPlanos(scenes) {
  const out = scenes.filter(s => meta(s.id).shots.length).map(s => `<div class="pr-block"><h3>${s.num}. ${esc(s.heading)}</h3><table class="pr-table"><thead><tr><th>Plano</th><th>Tipo de plano</th><th>Angulación</th><th>Lente</th><th>Movimiento</th><th>Descripción</th><th>Dur.</th><th>Ref.</th></tr></thead><tbody>
    ${meta(s.id).shots.map((sh, i) => `<tr><td><b>${shotCode(s, i)}</b></td><td>${esc(sh.size)}</td><td>${esc(sh.angle)}</td><td>${esc(sh.lens)}</td><td>${esc(sh.move)}</td><td>${esc(sh.desc)}${shotParts(sh, Object.fromEntries(s.blocks.map(b => [b.id, b]))).map(p => `<div class="pr-q">«${esc(p.q)}»</div>`).join('')}</td><td>${sh.dur ? esc(sh.dur) + ' s' : ''}</td><td>${sh.img ? `<img class="pr-thumb" data-img="${sh.img}" alt="">` : ''}</td></tr>`).join('')}</tbody></table></div>`).join('');
  return out || '<p>Aún no hay planos.</p>';
}
function prRodaje(scenes) {
  const L = planDays(scenes), byId = L.byId, byShot = L.mode === 'shots';
  const shotLine = (s, sh, i) => `<div><b>${shotCode(s, i)}</b> ${esc([sh.size, sh.desc].filter(Boolean).join(' — '))}</div>`;
  const sceneTable = ids => `<table class="pr-table"><thead><tr><th>Esc.</th><th>I/E</th><th>Locación</th><th>Momento</th><th>Pág.</th><th>Personajes</th><th>Planos</th></tr></thead><tbody>
    ${ids.map(id => byId[id]).filter(Boolean).map(s => `<tr><td class="pr-strip ${stripClass(s)}"><b>${s.num}</b></td><td>${s.ie || '—'}</td><td>${esc(s.loc)}</td><td>${esc(s.time) || '—'}</td><td>${fmtE(s.eighths)}</td><td>${esc(s.chars.join(', '))}</td>
      <td>${meta(s.id).shots.map((sh, i) => shotLine(s, sh, i)).join('')}</td></tr>`).join('')}</tbody></table>`;
  const sceneCell = s => `${esc([s.ie, sceneMoment(s)].filter(Boolean).join(' · '))}${sceneElements(s).map(x => `<div class="pr-el"><b>${x.l}:</b> ${esc(x.v.join(', '))}</div>`).join('')}${P.scenes[s.id]?.notes ? `<div class="pr-el"><b>Notas:</b> ${esc(P.scenes[s.id].notes)}</div>` : ''}`;
  const shotTable = x => {
    const seen = new Set(); // los detalles de la escena salen una vez por día
    const info = s => { if (seen.has(s.id)) return esc(sceneMoment(s)); seen.add(s.id); return sceneCell(s); };
    return `<table class="pr-table"><thead><tr><th>Escena</th><th>Plano</th><th>Tipo</th><th>Descripción</th><th>Locación y detalles</th><th>Ref.</th></tr></thead><tbody>
    ${x.shots.map(id => { const { s, sh, i } = L.all.get(id); return `<tr><td class="pr-strip ${stripClass(s)}"><b class="pr-scn">${s.num}</b></td><td>${shotCode(s, i)}</td><td>${esc(sh.size)}<div class="pr-el">${esc(shotTech(sh).join(' · '))}</div></td><td>${esc(sh.desc)}${sceneParts(s, sh).map(p => `<div class="pr-q">«${esc(p.q)}»</div>`).join('')}</td><td>${info(s)}</td><td>${sh.img ? `<img class="pr-thumb" data-img="${sh.img}" alt="">` : ''}</td></tr>`; }).join('')}
    ${x.bare.map(id => byId[id]).map(s => `<tr><td class="pr-strip ${stripClass(s)}"><b class="pr-scn">${s.num}</b></td><td>—</td><td></td><td>Sin planos</td><td>${sceneCell(s)}</td><td></td></tr>`).join('')}</tbody></table>`;
  };
  const has = x => byShot ? x.shots.length + x.bare.length : x.scenes.length;
  const sum = x => byShot ? `${x.shots.length} planos` : `${x.scenes.length} esc. · ${fmtE(x.scenes.reduce((a, id) => a + (byId[id]?.eighths || 0), 0))} pág.`;
  const block = (title, x) => `<div class="pr-block ${byShot ? 'pr-long' : ''}"><h3>${esc(title)} <small>${sum(x)}</small></h3>${has(x) ? (byShot ? shotTable(x) : sceneTable(x.scenes)) : '<p>Sin nada asignado.</p>'}</div>`;
  return L.days.map((x, i) => block(dayName(x.d, i), x)).join('') + (has(L.pool) ? block('Sin asignar', L.pool) : '') || '<p>Aún no hay plan de rodaje.</p>';
}
function prPresupuesto() {
  const B = P.budget, T = budgetTotals(), f = fitInfo(T);
  return `<table class="pr-table pr-kpi"><tr><td>Presupuesto inicial</td><td class="num">${num(B.target) ? money(num(B.target)) : '—'}</td></tr>
    <tr><td>Previsto</td><td class="num">${money(T.plan)}</td></tr><tr><td>Imprevistos (${num(B.contingency)} %)</td><td class="num">${money(T.cont)}</td></tr>
    <tr><td><b>Total</b></td><td class="num"><b>${money(T.total)}</b></td></tr>${num(B.target) ? `<tr><td>${f.l}</td><td class="num">${f.v}</td></tr>` : ''}
    <tr><td>Gastado real</td><td class="num">${money(T.act)}</td></tr>${P.days.length ? `<tr><td>Por día de rodaje (${P.days.length})</td><td class="num">${money(T.total / P.days.length)}</td></tr>` : ''}</table>
    ${STAGES.map(([k, l], n) => {
      const list = B.depts.map((d, i) => ({ d, t: T.depts[i] })).filter(x => stageOf(x.d) === k && x.d.items.length && (!T.plan && !T.act || x.t.p || x.t.r));
      if (!list.length) return '';
      return `<h2 class="pr-stage">${n + 1}. ${l} <small>${money(list.reduce((a, x) => a + x.t.p, 0))}</small></h2>${list.map(({ d, t }) => `<div class="pr-block"><h3>${esc(d.name)} <small>${money(t.p)}</small></h3><table class="pr-table"><thead><tr><th>Concepto</th><th class="num">Cant.</th><th>Unidad</th><th class="num">Valor unitario</th><th class="num">Previsto</th><th class="num">Real</th></tr></thead><tbody>
      ${d.items.filter(it => !T.plan && !T.act || num(it.cost) || num(it.actual)).map(it => `<tr><td>${esc(it.name)}</td><td class="num">${esc(it.qty)}</td><td>${esc(it.unit)}</td><td class="num">${money(num(it.cost))}</td><td class="num">${money(num(it.qty) * num(it.cost))}</td><td class="num">${num(it.actual) ? money(num(it.actual)) : ''}</td></tr>`).join('')}</tbody></table></div>`).join('')}`;
    }).join('')}`;
}
async function prMoodboard(scenes) {
  const out = [];
  for (const [sid, cv] of mbBoards()) {
    const sc = scenes.find(s => s.id === sid);
    const c = await mbRenderCanvas(cv, null, 1);
    out.push(`<div class="pr-block pr-mb"><h3>${esc(mbNames(scenes).get(sid))}</h3><img src="${c.toDataURL('image/jpeg', .9)}" alt=""></div>`);
  }
  return out.join('') || '<p>Aún no hay moodboards.</p>';
}
const titlePageHTML = () => `<div class="title-page"><h1>${esc(P.title.toUpperCase())}</h1>
    ${P.logline ? `<p style="max-width:4.5in;font-style:italic">${esc(P.logline)}</p>` : ''}
    <p>Escrito por</p><p>${esc(P.author || 'Glanx Studio')}</p>
    <div class="tp-foot">${esc(P.contact || 'Glanx Studio')}<br>${new Date().toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric' })}</div></div>`;
async function exportPDF(secs) {
  syncNow(); flushSave(); toast('Preparando el PDF…');
  const scenes = getScenes(), parts = [];
  if (secs.includes('guion')) parts.push(`<div class="pr-script">${titlePageHTML()}<div class="script">${P.blocks.filter(b => b.x.trim()).map(b => `<div class="el" data-t="${b.t}">${fmtHTML(b)}</div>`).join('')}</div></div>`);
  else parts.push(`<section class="pr-sec pr-cover"><h1>${esc(P.title)}</h1><p>${secs.map(k => EXP.find(e => e[0] === k)[1]).join(' · ')}</p><p>${esc(P.author || 'Glanx Studio')} · ${new Date().toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric' })}</p></section>`);
  if (secs.includes('escaleta')) parts.push(`<section class="pr-sec">${prHead('Escaleta')}${prEscaleta(scenes)}</section>`);
  if (secs.includes('desglose')) parts.push(`<section class="pr-sec">${prHead('Desglose')}${prDesglose(scenes)}</section>`);
  if (secs.includes('planos')) parts.push(`<section class="pr-sec">${prHead('Lista de planos')}${prPlanos(scenes)}</section>`);
  if (secs.includes('rodaje')) parts.push(`<section class="pr-sec">${prHead('Plan de rodaje')}${prRodaje(scenes)}</section>`);
  if (secs.includes('presupuesto')) parts.push(`<section class="pr-sec">${prHead('Presupuesto')}${prPresupuesto()}</section>`);
  if (secs.includes('dialogos')) parts.push(`<section class="pr-sec">${prHead('Diálogos')}${prDialogos(scenes)}</section>`);
  if (secs.includes('moodboard')) parts.push(`<section class="pr-sec">${prHead('Moodboard')}${await prMoodboard(scenes)}</section>`);
  const pr = $('#print'); pr.innerHTML = parts.join('');
  await Promise.all($$('img', pr).map(async im => { if (im.dataset.img) { const d = await imgGet(im.dataset.img); if (d) im.src = d; } try { await im.decode(); } catch {} }));
  document.body.classList.add('printing-script');
  setTimeout(() => window.print(), 60);
}
async function exportZip(secs, withJson) {
  syncNow(); flushSave(); toast('Preparando los archivos…');
  try { await loadScript(LIBS.zip); } catch (e) { toast(e.message); return; }
  const z = new JSZip(), base = slug(P.title), scenes = getScenes();
  const cell = v => { v = String(v ?? ''); return /[;"\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const csv = rows => '\ufeff' + rows.map(r => r.map(cell).join(';')).join('\r\n');
  const nf = v => String(num(v)).replace('.', ',');
  const dataPart = d => d.split(',')[1], extOf = d => (/^data:image\/(\w+)/.exec(d)?.[1] || 'jpg').replace('jpeg', 'jpg');
  if (secs.includes('guion')) { z.file(base + '.fountain', toFountain()); z.file(base + '.fdx', toFDX()); }
  const addXl = async kind => { const doc = XL_DOCS[kind](); if (doc) z.file(doc.file + '.xlsx', await (await xlsxBlob(doc.sheets, doc.decimals)).arrayBuffer()); };
  if (secs.includes('desglose')) await addXl('desglose');
  if (secs.includes('dialogos')) await addXl('dialogos');
  if (secs.includes('planos')) {
    for (const s of scenes) for (const [i, sh] of meta(s.id).shots.entries()) {
      if (sh.img) { const d = await imgGet(sh.img); if (d) z.file(`planos/escena-${s.num}-plano-${shotCode(s, i)}.${extOf(d)}`, dataPart(d), { base64: true }); }
    }
    await addXl('planos');
  }
  if (secs.includes('rodaje')) {
    const L = planDays(scenes), byId = L.byId, rows = [];
    if (L.mode === 'shots') {
      rows.push(['Día', 'Fecha', 'Notas del día', 'Orden', 'Plano', 'Escena', 'I/E', 'Locación', 'Momento', 'Tipo de plano', 'Angulación', 'Lente', 'Movimiento', 'Descripción', 'Duración (s)']);
      L.days.forEach((x, i) => x.shots.forEach((id, k) => { const { s, sh, i: n } = L.all.get(id); rows.push([i + 1, x.d.date || '', x.d.note || '', k + 1, shotCode(s, n), s.num, s.ie, s.loc, s.time, sh.size, sh.angle || '', sh.lens, sh.move, sh.desc, sh.dur ? nf(sh.dur) : '']); }));
    } else {
      rows.push(['Día', 'Fecha', 'Notas del día', 'Escena', 'I/E', 'Locación', 'Momento', 'Páginas', 'Personajes', 'Planos']);
      L.days.forEach((x, i) => x.scenes.map(id => byId[id]).forEach(s => rows.push([i + 1, x.d.date || '', x.d.note || '', s.num, s.ie, s.loc, s.time, nf(Math.round(s.eighths / 8 * 1000) / 1000), s.chars.join(', '), meta(s.id).shots.map((sh, j) => shotCode(s, j)).join(' ')])));
    }
    z.file('plan-de-rodaje.csv', csv(rows));
    const xl = await exportShootXlsx(true); if (xl) z.file('script-de-rodaje.xlsx', xl);
  }
  if (secs.includes('presupuesto')) await addXl('presupuesto');
  if (secs.includes('moodboard')) for (const [sid, cv] of mbBoards()) {
    const sc = scenes.find(s => s.id === sid);
    const c = await mbRenderCanvas(cv, null, 2);
    z.file(`moodboard/${sc ? 'escena-' + sc.num : sid === 'general' ? 'general' : slug(mbPath(sid)) + '-' + sid.slice(-4)}.png`, await new Promise(r => c.toBlob(r, 'image/png')));
  }
  if (withJson) z.file(base + '.glanx.json', await backupJSON());
  const blob = await z.generateAsync({ type: 'blob' });
  download(`${base}-${new Date().toISOString().slice(0, 10)}.zip`, blob); toast('Archivos descargados');
}

/* ================= Impresión ================= */
function printScript() { exportPDF(['guion']); }
function printView() { $$('details.dept').forEach(d => d.open = true); window.print(); }
window.addEventListener('afterprint', () => { document.body.classList.remove('printing-script'); $('#print').innerHTML = ''; });

/* ================= Lista lateral de escenas ================= */
function sceneList(scenes, { general = false, right } = {}) {
  const sort = !general && !isRO() && scenes.length > 1; // en el moodboard no se reordena
  return `<div class="side-head">Escenas <span>${scenes.length}</span></div><div class="scene-list">
    ${general ? `<button class="sc ${UI.sid === 'general' ? 'on' : ''}" data-sid="general"><b>★</b><span>General (todo el proyecto)</span><i>${(P.boards.general || []).length || ''}</i></button>` : ''}
    ${scenes.map(s => `<button class="sc ${UI.sid === s.id ? 'on' : ''}" data-sid="${s.id}"${sort ? ' draggable="true" title="Arrastra para cambiar el orden"' : ''}><b>${s.num}</b><span>${esc(s.heading || '(sin encabezado)')}</span><i>${right ? right(s) : fmtE(s.eighths)}</i></button>`).join('')
    || '<p class="muted pad">Aún no hay escenas. En el guion, escribe un encabezado como <b>INT. CASA - NOCHE</b>.</p>'}</div>`;
}
function ensureSid(scenes, allowGeneral) {
  if (allowGeneral && (UI.sid === 'general' || mbReg().some(b => b.id === UI.sid))) return;
  if (!scenes.some(s => s.id === UI.sid)) UI.sid = scenes[0]?.id || (allowGeneral ? 'general' : null);
}
function bindSide(onPick) {
  $('.side')?.addEventListener('click', e => { const b = e.target.closest('[data-sid]'); if (b) onPick(b.dataset.sid); });
}

/* ================= GUION (editor) ================= */
let syncTimer = null;
function blockHTML(b) { return `<div class="el" data-t="${b.t}" data-id="${b.id}">${b.x ? fmtHTML(b) : '<br>'}</div>`; }
function mkBlock(b) { const t = document.createElement('template'); t.innerHTML = blockHTML(b); return t.content.firstChild; }
function setText(el, t) { if (t) el.textContent = t; else el.innerHTML = '<br>'; }

function renderGuion() {
  // al repintar un guion en vivo no se pierde lo recién escrito ni el cursor
  let back = null;
  if (slOn() && $('#ed')?.dataset.pid === P.id) {
    if (document.activeElement === $('#ed')) { const c = caretInfo(); if (c) back = { id: c.el.dataset.id, off: c.off }; }
    if (syncTimer) syncNow();
  }
  app.innerHTML = `<div class="layout">
    <aside class="side" id="gSide"></aside>
    <section class="editor-wrap">
      <div class="toolbar">
        <div class="tsel"><button class="type-btn" data-typebtn title="Tipo de elemento"><span id="typeLbl">Acción</span><i>▾</i></button>
          <div class="type-menu" id="typeMenu" hidden><div class="tm-h">TAB para cambiar</div>
          ${TYPES.map(([t, l], i) => `<button data-type="${t}"><span>${l}</span><kbd>Ctrl+${i}</kbd></button>`).join('')}</div></div>
        <span class="tsep"></span>
        <button class="fmt" data-fmt="bold" title="Negrita (Ctrl+B)"><b>B</b></button><button class="fmt" data-fmt="italic" title="Cursiva (Ctrl+I)"><i>I</i></button><button class="fmt" data-fmt="underline" title="Subrayado (Ctrl+U)"><u>U</u></button>
        <span class="hint">Enter: siguiente · Tab: cambiar tipo · Ctrl+0…8: tipo directo</span><span class="info" id="pageInfo"></span></div>
      <div class="paper-scroll"><div class="paper"><div id="ed" class="script" contenteditable="true" spellcheck="true" lang="es"></div></div></div>
    </section></div>`;
  const ed = $('#ed');
  ed.dataset.pid = P.id;
  ed.innerHTML = P.blocks.map(blockHTML).join('');
  slBind($('.editor-wrap'));
  if (back && slEl(back.id)) setTimeout(() => { const el = slEl(back.id); if (el) { ed.focus({ preventScroll: true }); setCaret(el, Math.min(back.off, el.textContent.length)); } });
  setTimeout(slPeersDraw);
  if (isRO()) ed.contentEditable = 'false';
  refreshSide();
  bindSide(sid => {
    const el = ed.querySelector(`[data-id="${sid}"]`); if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' }); ed.focus(); setCaret(el, el.textContent.length); markCur();
  });
  if (UI.jump) { const el = ed.querySelector(`[data-id="${UI.jump}"]`); UI.jump = null; if (el) setTimeout(() => { el.scrollIntoView({ block: 'center' }); ed.focus(); setCaret(el, el.textContent.length); markCur(); }, 60); }
  try { document.execCommand('styleWithCSS', false, false); } catch {}
  $('.toolbar').addEventListener('mousedown', e => {
    if (e.target.closest('[data-typebtn]')) { e.preventDefault(); $('#typeMenu').hidden = !$('#typeMenu').hidden; return; }
    const f = e.target.closest('[data-fmt]');
    if (f) { e.preventDefault(); if (!caretInfo()) return; document.execCommand(f.dataset.fmt); scheduleSync(true); markCur(); return; }
    const b = e.target.closest('[data-type]'); if (!b) return; e.preventDefault(); $('#typeMenu').hidden = true;
    const c = caretInfo(); if (c) setType(c.el, b.dataset.type); else if (ed.lastElementChild) setType(ed.lastElementChild, b.dataset.type);
  });
  document.addEventListener('mousedown', e => { if (!e.target.closest('.tsel')) $('#typeMenu') && ($('#typeMenu').hidden = true); });
  ed.addEventListener('blur', () => acClose());
  $('.paper-scroll').addEventListener('scroll', () => acClose(), { passive: true });
  ed.addEventListener('keydown', onEdKey);
  ed.addEventListener('paste', onEdPaste);
  ed.addEventListener('input', () => {
    const c = caretInfo();
    if (c && c.el.dataset.t === 'action' && SCENE_RE.test(c.el.textContent)) setType(c.el, 'scene', true);
    scheduleSync(); acUpdate();
  });
  ed.addEventListener('drop', e => e.preventDefault());
  if (P.blocks.length <= 2 && !P.blocks.some(b => b.x && b.x !== 'INT. LUGAR - DÍA')) { ed.focus(); setCaret(ed.firstElementChild, ed.firstElementChild.textContent.length); }
}
document.addEventListener('selectionchange', () => { if ($('#ed')) markCur(); });
function markCur() {
  const c = caretInfo(); const cur = c?.el;
  $$('#ed .el.cur').forEach(x => x !== cur && x.classList.remove('cur'));
  if (cur) cur.classList.add('cur');
  $$('.toolbar [data-type]').forEach(b => b.classList.toggle('on', !!cur && b.dataset.type === cur.dataset.t));
  if ($('#typeLbl')) $('#typeLbl').textContent = cur ? TYPE_LABEL[cur.dataset.t] || 'Acción' : '—';
  $$('.toolbar [data-fmt]').forEach(b => { let on = false; try { on = !!cur && document.queryCommandState(b.dataset.fmt); } catch {} b.classList.toggle('on', on); });
  acUpdate();
}
function caretInfo() {
  const ed = $('#ed'); const sel = getSelection(); if (!ed || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0); if (!ed.contains(r.startContainer)) return null;
  let el;
  if (r.startContainer === ed) el = ed.children[Math.min(r.startOffset, ed.children.length - 1)];
  else el = (r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement).closest('.el');
  if (!el) return null;
  const pre = document.createRange(); pre.selectNodeContents(el);
  try { pre.setEnd(r.startContainer, r.startOffset); } catch { return { el, off: 0, collapsed: r.collapsed }; }
  return { el, off: r.startContainer === ed ? 0 : pre.toString().length, collapsed: r.collapsed };
}
function setCaret(el, off) {
  const sel = getSelection(); const r = document.createRange();
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n, rem = off;
  while ((n = w.nextNode())) { if (rem <= n.length) { r.setStart(n, rem); r.collapse(true); sel.removeAllRanges(); sel.addRange(r); return; } rem -= n.length; }
  r.setStart(el, el.textContent.length ? el.childNodes.length : 0); r.collapse(true); sel.removeAllRanges(); sel.addRange(r);
}
function setType(el, t, keepCaret) {
  if (el.dataset.t === t) return;
  const c = keepCaret ? caretInfo() : null;
  el.dataset.t = t; markCur(); scheduleSync(true);
  if (c) setCaret(el, c.off);
}
function onEdKey(e) {
  const mod = e.ctrlKey || e.metaKey;
  if (acKey(e)) return;
  const dig = /^Digit([0-8])$/.exec(e.code)?.[1] ?? (/^[0-8]$/.test(e.key) ? e.key : null);
  if (mod && !e.altKey && dig != null) { e.preventDefault(); const c = caretInfo(); if (c) setType(c.el, TYPE_KEYS[+dig]); return; }
  if (e.key === 'Tab') {
    e.preventDefault(); const c = caretInfo(); if (!c) return;
    const i = TYPE_KEYS.indexOf(c.el.dataset.t), n = TYPE_KEYS.length;
    setType(c.el, TYPE_KEYS[(i + (e.shiftKey ? n - 1 : 1)) % n]); return;
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    let c = caretInfo(); if (!c) return;
    if (!c.collapsed) { document.execCommand('delete'); c = caretInfo(); if (!c) return; }
    const el = c.el, txt = el.textContent, before = txt.slice(0, c.off), after = txt.slice(c.off);
    let t = el.dataset.t;
    if (!txt.trim() && t !== 'action') { setType(el, 'action'); return; } // Enter en vacío: vuelve a Acción
    if (c.off === 0 && txt) { // Enter al inicio: línea vacía antes
      el.before(mkBlock({ id: uid(), t: 'action', x: '' })); scheduleSync(true); return;
    }
    if (t === 'action' && !after) {
      const s = before.trim();
      if (SCENE_RE.test(s)) el.dataset.t = t = 'scene';
      else if (isCaps(s) && /(TO:|A:)$/.test(s) && s.length < 40) el.dataset.t = t = 'transition';
    }
    const nb = mkBlock({ id: uid(), t: after ? t : NEXT[t], x: '' });
    if (after) { const s0 = getSelection().getRangeAt(0), r = document.createRange(); r.setStart(s0.startContainer, s0.startOffset); r.setEnd(el, el.childNodes.length); nb.innerHTML = ''; nb.appendChild(r.extractContents()); }
    if (!el.textContent) el.innerHTML = '<br>';
    el.after(nb); setCaret(nb, 0);
    nb.scrollIntoView({ block: 'nearest' }); scheduleSync(true); markCur();
    return;
  }
  if (e.key === 'Backspace') {
    const c = caretInfo(); if (!c || !c.collapsed || c.off !== 0) return;
    const prev = c.el.previousElementSibling;
    e.preventDefault();
    if (!prev) { if (c.el.dataset.t !== 'action') setType(c.el, 'action'); return; }
    if (!c.el.textContent && c.el.dataset.t !== 'action' && c.el.dataset.t !== NEXT[prev.dataset.t]) { setType(c.el, NEXT[prev.dataset.t] || 'action'); return; }
    const pl = prev.textContent.length; joinEl(prev, c.el);
    c.el.remove(); setCaret(prev, pl); scheduleSync(true); markCur(); return;
  }
  if (e.key === 'Delete') {
    const c = caretInfo(); if (!c || !c.collapsed || c.off !== c.el.textContent.length) return;
    const next = c.el.nextElementSibling; if (!next) return;
    e.preventDefault(); const l = c.el.textContent.length;
    joinEl(c.el, next); next.remove(); setCaret(c.el, l); scheduleSync(true);
  }
}
// une dos elementos sin perder negritas, cursivas ni subrayados
function joinEl(a, b) {
  $$(':scope > br', a).forEach(x => x.remove());
  [...b.childNodes].forEach(n => { if (n.nodeName !== 'BR') a.appendChild(n); });
  if (!a.textContent) a.innerHTML = '<br>';
}

/* ---------- Autocompletar: INT./EXT., locaciones, momentos del día, personajes, transiciones ---------- */
const AC = { el: null, items: [], i: 0, from: 0, nav: false, key: '', shut: '' };
const AC_TIMES = ['DÍA', 'NOCHE', 'ATARDECER', 'AMANECER', 'MAÑANA', 'TARDE', 'CONTINUO', 'MÁS TARDE', 'MOMENTOS DESPUÉS', 'MISMO MOMENTO'];
const AC_TRANS = ['CORTE A:', 'FUNDIDO A NEGRO.', 'FUNDIDO DE ENTRADA:', 'DISOLVENCIA A:', 'CORTE A NEGRO.', 'CORTE ABRUPTO A:', 'FUNDE A NEGRO.'];
const AC_ACTS = ['ACTO UNO', 'ACTO DOS', 'ACTO TRES', 'ACTO CUATRO', 'ACTO CINCO', 'PRÓLOGO', 'EPÍLOGO'];
const fold = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
const edTexts = (t, except) => $$(`#ed > .el[data-t="${t}"]`).filter(e => e !== except).map(e => e.textContent.trim()).filter(Boolean);
function acCompute(el, txt) {
  const t = el.dataset.t;
  const pick = (list, q, from, suffix = '') => {
    const seen = new Set(), items = [];
    for (const v of list) { const k = fold(v); if (!k || seen.has(k)) continue; seen.add(k); if (k.startsWith(fold(q)) && k !== fold(q)) items.push({ label: v.toUpperCase(), ins: v.toUpperCase() + suffix }); }
    return { from, items: items.slice(0, 8) };
  };
  if (t === 'scene') {
    const m = txt.match(/^(\s*)(INT\.?\s*\/\s*EXT\.?|EXT\.?\s*\/\s*INT\.?|I\/E\.?|INTERIOR|EXTERIOR|INT\.?|EXT\.?)\s+/i);
    if (!m) return pick(['INT.', 'EXT.', 'INT./EXT.'], txt, 0, ' ');
    const rest = txt.slice(m[0].length), heads = edTexts('scene', el).map(parseHeading);
    const dash = [...rest.matchAll(/\s[-–—]\s*/g)].pop();
    if (!dash) return pick(heads.map(h => h.loc).filter(l => l !== '—'), rest, m[0].length, ' - ');
    const from = m[0].length + dash.index + dash[0].length;
    return pick([...AC_TIMES, ...heads.map(h => h.time).filter(Boolean)], txt.slice(from), from);
  }
  if (t === 'character') {
    const p = txt.lastIndexOf('(');
    if (p >= 0) return pick(['V.O.)', 'O.S.)', 'CONT.)', 'OFF)'], txt.slice(p + 1), p + 1);
    return pick(edTexts('character', el).map(cleanChar), txt, 0);
  }
  if (t === 'transition') return pick([...AC_TRANS, ...edTexts('transition', el)], txt, 0);
  if (t === 'shot') return pick([...edTexts('shot', el), ...SIZES], txt, 0);
  if (t === 'act') return pick([...AC_ACTS, ...edTexts('act', el)], txt, 0);
  return null;
}
function acPop() { let p = $('#acpop'); if (!p) { p = document.createElement('div'); p.id = 'acpop'; p.className = 'acpop'; p.hidden = true; document.body.appendChild(p);
  p.addEventListener('mousedown', e => { e.preventDefault(); const b = e.target.closest('[data-ac]'); if (b) acAccept(+b.dataset.ac); }); } return p; }
function acClose() { AC.items = []; const p = $('#acpop'); if (p) p.hidden = true; }
function acUpdate() {
  const ed = $('#ed'); if (!ed || document.activeElement !== ed) return acClose();
  const c = caretInfo();
  if (!c || !c.collapsed || c.off !== c.el.textContent.length) return acClose();
  const txt = c.el.textContent.replace(/\u00a0/g, ' '), key = c.el.dataset.id + '|' + c.el.dataset.t + '|' + txt;
  if (AC.shut === key) return acClose();
  const r = acCompute(c.el, txt);
  if (!r || !r.items.length) return acClose();
  if (AC.key !== key) { AC.i = 0; AC.nav = false; }
  Object.assign(AC, { el: c.el, items: r.items, from: r.from, key });
  const p = acPop();
  p.innerHTML = `<div class="ac-h">Tab o Enter para completar · Esc para cerrar</div>` + AC.items.map((it, i) => `<button data-ac="${i}" class="${i === AC.i ? 'on' : ''}">${esc(it.label)}</button>`).join('');
  p.hidden = false;
  const sel = getSelection(); let rc = sel.rangeCount ? sel.getRangeAt(0).getClientRects()[0] : null;
  if (!rc || (!rc.left && !rc.top)) { const b = c.el.getBoundingClientRect(); rc = { left: b.left, bottom: b.bottom }; }
  const h = p.offsetHeight, w = p.offsetWidth;
  p.style.left = Math.max(8, Math.min(innerWidth - w - 8, rc.left)) + 'px';
  p.style.top = (rc.bottom + 6 + h > innerHeight ? Math.max(8, rc.bottom - h - 30) : rc.bottom + 6) + 'px';
}
function acAccept(i) {
  const it = AC.items[i], el = AC.el; if (!it || !el) return;
  let head = el.textContent.replace(/\u00a0/g, ' ').slice(0, AC.from);
  if (/[-–—]$/.test(head)) head += ' ';
  setText(el, head + it.ins); setCaret(el, el.textContent.length);
  AC.key = ''; scheduleSync(true); acUpdate();
}
function acKey(e) {
  if (!AC.items.length || $('#acpop')?.hidden) return false;
  const n = AC.items.length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); AC.i = (AC.i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; AC.nav = true; $$('#acpop [data-ac]').forEach((b, j) => b.classList.toggle('on', j === AC.i)); return true; }
  if ((e.key === 'Tab' && !e.shiftKey) || (e.key === 'Enter' && (AC.nav || AC.el.textContent.trim()))) { e.preventDefault(); acAccept(AC.i); return true; }
  if (e.key === 'Escape') { e.preventDefault(); AC.shut = AC.key; acClose(); return true; }
  return false;
}
function onEdPaste(e) {
  e.preventDefault();
  const text = (e.clipboardData || window.clipboardData).getData('text/plain'); if (!text) return;
  let c = caretInfo(); if (c && !c.collapsed) { document.execCommand('delete'); c = caretInfo(); }
  if (!c) return;
  if (!/\n/.test(text.trim())) { document.execCommand('insertText', false, text.replace(/\s+/g, ' ')); return; }
  const blocks = parseScript(text); if (!blocks.length) return;
  const el = c.el, txt = el.textContent, before = txt.slice(0, c.off), after = txt.slice(c.off);
  if (!before.trim()) el.dataset.t = blocks[0].t;
  setText(el, before + blocks[0].x);
  let last = el;
  for (const b of blocks.slice(1)) { const d = mkBlock(b); last.after(d); last = d; }
  const endLen = last.textContent.length; setText(last, last.textContent + after); setCaret(last, endLen);
  scheduleSync(true); toast(`Pegado: ${blocks.length} elementos`);
}
function scheduleSync(fast) { if (CL.comments.length) requestAnimationFrame(placeMarks); clearTimeout(syncTimer); setSaved('Guardando…'); syncTimer = setTimeout(syncNow, fast ? 60 : 350); }
function syncNow() {
  clearTimeout(syncTimer); syncTimer = null;
  const ed = $('#ed'); if (!ed || !P) return;
  normalizeEditor(ed);
  const nb = $$(':scope > .el', ed).map(d => {
    const b = { id: d.dataset.id, t: d.dataset.t, x: d.textContent.replace(/\u00a0/g, ' ').replace(/\n/g, ' ') };
    if (b.x.trim() && d.querySelector('b,strong,i,em,u,span,font')) { const h = cleanInline(d); if (/<[biu]>/.test(h)) b.h = h; }
    return b;
  });
  const changed = JSON.stringify(nb) !== JSON.stringify(P.blocks);
  if (changed) { P.blocks = nb; save(); } else setSaved(slOn() ? 'Guardado en la nube' : 'Guardado en este navegador');
  refreshSide();
}
function normalizeEditor(ed) {
  [...ed.childNodes].forEach(n => {
    if (n.nodeType === 1 && n.classList.contains('el')) {
      // el navegador a veces anida bloques al borrar/pegar: aplanar
      $$('.el', n).forEach(inner => { n.after(inner); });
      return;
    }
    if (n.nodeType === 3 && !n.textContent.trim()) { n.remove(); return; }
    if (n.nodeName === 'BR') { n.remove(); return; }
    const d = mkBlock({ id: uid(), t: 'action', x: '' }); d.innerHTML = ''; ed.insertBefore(d, n); d.appendChild(n);
  });
  const seen = new Set();
  $$(':scope > .el', ed).forEach(d => {
    if (!d.dataset.id || seen.has(d.dataset.id)) d.dataset.id = uid();
    seen.add(d.dataset.id);
    if (!TYPE_KEYS.includes(d.dataset.t)) d.dataset.t = 'action';
  });
  if (!ed.children.length) ed.appendChild(mkBlock({ id: uid(), t: 'action', x: '' }));
}
function refreshSide() {
  const side = $('#gSide'); if (!side) return;
  const scenes = getScenes();
  const st = side.scrollTop; side.innerHTML = sceneList(scenes); side.scrollTop = st;
  const words = P.blocks.reduce((a, b) => a + (b.x.trim() ? b.x.trim().split(/\s+/).length : 0), 0);
  $('#pageInfo').textContent = `≈ ${totalPages()} pág. · ${scenes.length} escenas · ${words} palabras`;
}

/* ================= DESGLOSE ================= */
function renderDesglose() {
  const scenes = getScenes(); ensureSid(scenes);
  const s = scenes.find(x => x.id === UI.sid);
  let body;
  if (UI.bdCast) body = bdCastView(scenes);
  else if (UI.bdAll) body = bdSummary(scenes);
  else if (!s) body = `<p class="muted">Escribe al menos una escena en la pestaña Guion.</p>`;
  else {
    const m = meta(s.id);
    const terms = [];
    BD_CATS.forEach(([k, , c]) => [...(m.bd[k] || []), ...(k === 'cast' ? s.chars : [])].forEach(t => t && t.length > 1 && terms.push({ term: t, color: c })));
    terms.sort((a, b) => b.term.length - a.term.length);
    body = `<div class="scene-head"><span class="num">${s.num}</span><h2>${esc(s.heading)}</h2>
        ${s.ie ? `<span class="pill">${s.ie}</span>` : ''}${s.time ? `<span class="pill ${s.night ? 'night' : 'day'}">${esc(s.time)}</span>` : ''}
        <span class="pill">${fmtE(s.eighths)} pág.</span></div>
      ${bdFicha(s)}
      <p class="sub">Selecciona palabras en el texto de la escena para etiquetarlas, o escríbelas en cada categoría y pulsa Enter.</p>
      <div class="excerpt script mini" id="excerpt">${s.blocks.length ? s.blocks.filter(b => b.x.trim()).map(b => `<div class="el" data-t="${b.t}">${highlight(upT(b), terms)}</div>`).join('') : '<span style="color:#888">(Escena sin texto)</span>'}</div>
      <div class="bd-grid">${BD_CATS.map(([k, l, c]) => {
        const items = m.bd[k] || [];
        const auto = k === 'cast' ? s.chars.filter(n => !items.some(i => i.toUpperCase() === n)) : [];
        return `<div class="bd-cat" style="--c:${c}"><h4>${l}</h4><div class="chips">
          ${auto.map(n => `<span class="chip auto" title="Sale del guion">${esc(n)}</span>`).join('')}
          ${items.map((v, i) => `<span class="chip">${esc(v)}<button data-rm="${k}" data-i="${i}" title="Quitar">×</button></span>`).join('')}
          </div><input data-add="${k}" placeholder="Añadir ${l.toLowerCase()}…"></div>`;
      }).join('')}
        <div class="bd-cat" style="--c:#8e909b;grid-column:1/-1"><h4>Notas de producción</h4><textarea class="inp" data-notes rows="3" placeholder="Permisos, riesgos, horarios, ideas de dirección…">${esc(m.notes)}</textarea></div>
      </div>`;
  }
  app.innerHTML = `<div class="layout"><aside class="side">${sceneList(scenes, { right: x => { const n = Object.values(meta(x.id).bd).reduce((a, v) => a + v.length, 0) + x.chars.length; return n || ''; } })}</aside>
    <section class="main"><div class="main-narrow">
      <div class="row" style="margin-bottom:14px"><h1 class="vt">Desglose</h1><span class="spacer"></span>
        <button class="btn sm" data-tobudget title="Añade reparto, utilería, vestuario… como conceptos del presupuesto">Pasar al presupuesto →</button>
        <button class="btn sm" data-xl="desglose" title="Desglose general, locaciones y actores">Excel</button>
        <button class="btn ${UI.bdAll || UI.bdCast ? '' : 'pri'} sm" data-mode="0">Por escena</button><button class="btn ${UI.bdAll && !UI.bdCast ? 'pri' : ''} sm" data-mode="1">Resumen de todo el guion</button><button class="btn ${UI.bdCast ? 'pri' : ''} sm" data-mode="2">Locaciones y actores</button></div>
      ${body}</div></section></div>`;
  bindSide(sid => { UI.sid = sid; UI.bdAll = UI.bdCast = false; renderDesglose(); });
  const main = $('.main');
  main.addEventListener('click', e => {
    const md = e.target.closest('[data-mode]'); if (md) { UI.bdAll = md.dataset.mode === '1'; UI.bdCast = md.dataset.mode === '2'; renderDesglose(); return; }
    if (e.target.closest('[data-tobudget]')) { bdBudgetDialog(); return; }
    const rm = e.target.closest('[data-rm]');
    if (rm) { meta(UI.sid).bd[rm.dataset.rm].splice(+rm.dataset.i, 1); save(); keepScroll(renderDesglose); }
  });
  main.addEventListener('keydown', e => {
    const inp = e.target.closest('[data-add]'); if (!inp || e.key !== 'Enter') return;
    e.preventDefault(); const v = inp.value.trim(); if (!v) return;
    addTag(UI.sid, inp.dataset.add, v);
    keepScroll(renderDesglose); $(`[data-add="${inp.dataset.add}"]`)?.focus();
  });
  main.addEventListener('input', e => { if (bdFieldInput(e.target)) return; if (e.target.matches('[data-notes]')) { meta(UI.sid).notes = e.target.value; save(); } });
  $('#excerpt')?.addEventListener('mouseup', () => setTimeout(showTagpop, 0));
}
function addTag(sid, cat, v) {
  const m = meta(sid); const arr = m.bd[cat] ||= [];
  v.split(/\s*,\s*/).filter(Boolean).forEach(x => { if (!arr.some(a => a.toLowerCase() === x.toLowerCase())) arr.push(x); });
  save();
}
function keepScroll(fn) { const st = $('.main')?.scrollTop; fn(); if ($('.main')) $('.main').scrollTop = st; }
function highlight(text, terms) {
  if (!terms.length) return esc(text);
  const re = new RegExp('(' + terms.map(t => reEsc(t.term)).join('|') + ')', 'gi');
  let out = '', last = 0;
  text.replace(re, (m, _g, i) => {
    out += esc(text.slice(last, i));
    const t = terms.find(x => x.term.toLowerCase() === m.toLowerCase());
    out += `<mark style="--c:${t ? t.color : '#999'}">${esc(m)}</mark>`; last = i + m.length; return m;
  });
  return out + esc(text.slice(last));
}
function showTagpop() {
  if (isRO()) return hideTagpop();
  const sel = getSelection(); const txt = sel.toString().trim().replace(/\s+/g, ' ');
  const pop = $('#tagpop');
  if (!txt || txt.length > 60 || !sel.rangeCount) { hideTagpop(); return; }
  const r = sel.getRangeAt(0).getBoundingClientRect();
  pop.innerHTML = `<b>Etiquetar «${esc(txt)}» como:</b>` + BD_CATS.map(([k, l, c]) => `<button style="--c:${c}" data-tag="${k}">${l}</button>`).join('');
  pop.hidden = false;
  const w = pop.offsetWidth, h = pop.offsetHeight;
  pop.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
  pop.style.top = (r.top - h - 8 < 60 ? r.bottom + 8 : r.top - h - 8) + 'px';
  pop.onmousedown = e => e.preventDefault();
  pop.onclick = e => {
    const b = e.target.closest('[data-tag]'); if (!b) return;
    addTag(UI.sid, b.dataset.tag, txt); hideTagpop(); getSelection().removeAllRanges(); keepScroll(renderDesglose);
    toast(`Añadido a ${BD_CATS.find(c => c[0] === b.dataset.tag)[1]}`);
  };
}
function hideTagpop() { const p = $('#tagpop'); if (p) p.hidden = true; }
document.addEventListener('mousedown', e => { if (!e.target.closest('#tagpop') && !e.target.closest('#excerpt')) hideTagpop(); });
function bdSummary(scenes) {
  const rows = BD_CATS.map(([k, l, c]) => {
    const map = new Map();
    scenes.forEach(s => {
      const items = [...(meta(s.id).bd[k] || []), ...(k === 'cast' ? s.chars : [])];
      items.forEach(it => { const key = it.toUpperCase(); if (!map.has(key)) map.set(key, { name: it, sc: new Set() }); map.get(key).sc.add(s.num); });
    });
    return { l, c, items: [...map.values()].sort((a, b) => b.sc.size - a.sc.size) };
  }).filter(r => r.items.length);
  if (!rows.length) return '<p class="muted">Aún no hay nada desglosado.</p>';
  return `<div class="card"><table class="sum"><thead><tr><th style="width:190px">Categoría</th><th>Elemento</th><th style="width:220px">Escenas</th></tr></thead><tbody>
    ${rows.map(r => r.items.map((it, i) => `<tr>${i === 0 ? `<td rowspan="${r.items.length}" style="color:${r.c};font-weight:700">${r.l} <span class="muted">(${r.items.length})</span></td>` : ''}<td>${esc(it.name)}</td><td class="muted">${[...it.sc].join(', ')}</td></tr>`).join('')).join('')}
    </tbody></table></div>`;
}

/* Del desglose al presupuesto: cada elemento es un concepto en su departamento */
const BD_BUDGET = { cast: ['Talento / reparto', 'day'], extras: ['Talento / reparto', 'day'], props: ['Arte y escenografía', 'unit'], wardrobe: ['Vestuario y maquillaje', 'unit'],
  makeup: ['Vestuario y maquillaje', 'day'], art: ['Arte y escenografía', 'unit'], sfx: ['Efectos especiales', 'unit'], vfx: ['Posproducción', 'unit'],
  vehicles: ['Transporte', 'day'], animals: ['Producción', 'day'], sound: ['Sonido', 'unit'], equip: ['Cámara', 'day'] };
function bdElements() {
  const map = new Map();
  getScenes().forEach(s => BD_CATS.forEach(([k]) => [...(meta(s.id).bd[k] || []), ...(k === 'cast' ? s.chars : [])].forEach(n => {
    const key = k + ':' + fold(n); if (!fold(n)) return;
    if (!map.has(key)) map.set(key, { cat: k, name: n, key, sids: new Set() });
    map.get(key).sids.add(s.id);
  })));
  return [...map.values()];
}
function bdBudgetDialog() {
  const els = bdElements(); if (!els.length) return toast('Aún no hay nada en el desglose');
  const have = new Set(P.budget.depts.flatMap(d => d.items).map(i => i.src).filter(Boolean));
  const d = $('#dialog');
  d.innerHTML = `<div class="dialog"><h3>Pasar el desglose al presupuesto</h3>
    <p class="muted" style="margin:0 0 8px">Cada elemento entra como concepto en su departamento, con valor 0 para que le pongas precio. Lo que ya estaba no se duplica: solo se actualizan las jornadas.</p>
    <div class="chk-list">${BD_CATS.map(([k, l, c]) => {
      const n = els.filter(e => e.cat === k); if (!n.length) return '';
      const nw = n.filter(e => !have.has('bd:' + e.key)).length;
      return `<label class="chk"><input type="checkbox" data-c="${k}" checked><b style="color:${c}">${l}</b><span class="muted">${n.length} ${nw ? `(${nw} nuevos)` : '(ya están)'} → ${BD_BUDGET[k][0]}</span></label>`;
    }).join('')}</div>
    <p class="muted" style="font-size:12px;margin:8px 0 0">Reparto, extras, maquillaje, vehículos, animales y equipo se cuentan por jornada: los días salen del plan de rodaje (si la escena aún no tiene día, cuenta 1).</p>
    <div class="row"><button class="btn" data-x>Cancelar</button><button class="btn pri" data-ok>Añadir al presupuesto</button></div></div>`;
  d.hidden = false;
  d.onclick = e => {
    if (e.target === d || e.target.closest('[data-x]')) { d.hidden = true; return; }
    if (!e.target.closest('[data-ok]')) return;
    const cats = $$('[data-c]', d).filter(x => x.checked).map(x => x.dataset.c);
    d.hidden = true; if (!cats.length) return;
    const r = bdToBudget(cats);
    toast(`${r.added} conceptos nuevos${r.upd ? `, ${r.upd} actualizados` : ''} en el presupuesto`);
    go('presupuesto');
  };
}
function bdToBudget(cats) {
  const B = P.budget; let added = 0, upd = 0;
  const open = renderPresupuesto.open ||= new Set();
  const planSids = planDays(getScenes()).days.map(x => x.sids);
  for (const el of bdElements().filter(e => cats.includes(e.cat))) {
    const [dname, mode] = BD_BUDGET[el.cat];
    let d = B.depts.find(x => fold(x.name) === fold(dname));
    if (!d) { d = { id: uid(), name: dname, items: [] }; B.depts.push(d); }
    const days = planSids.filter(ids => [...ids].some(id => el.sids.has(id))).length;
    const qty = mode === 'day' ? Math.max(1, days) : 1, src = 'bd:' + el.key;
    const it = B.depts.flatMap(x => x.items).find(i => i.src === src);
    if (it) { if (mode === 'day' && num(it.qty) !== qty) { it.qty = qty; upd++; } continue; }
    d.items.push({ id: uid(), name: fold(BD_CATS.find(c => c[0] === el.cat)[1]) === fold(dname) ? el.name : `${BD_CATS.find(c => c[0] === el.cat)[1]}: ${el.name}`, qty, unit: mode === 'day' ? 'jornada' : 'unidad', cost: 0, actual: 0, src });
    added++; open.add(d.id);
  }
  save(); return { added, upd };
}

/* ================= PLANOS ================= */
const shotCode = (s, i) => String(i + 1); // cada escena empieza en el plano 1
function renderPlanos() {
  const scenes = getScenes(); ensureSid(scenes);
  const s = scenes.find(x => x.id === UI.sid);
  let body;
  if (UI.shotsAll) {
    const all = scenes.flatMap(sc => (meta(sc.id).shots).map((sh, i) => ({ sc, sh, i })));
    const dur = all.reduce((a, x) => a + num(x.sh.dur), 0);
    body = all.length ? `<div class="shots-wrap"><table class="shots"><thead><tr><th>Plano</th><th>Escena</th><th>Tipo de plano</th><th>Angulación</th><th>Lente</th><th>Movimiento</th><th>Descripción</th><th>Dur.</th><th>Ref.</th></tr></thead><tbody>
      ${all.map(({ sc, sh, i }) => `<tr><td>${shotCode(sc, i)}</td><td class="muted" style="font-family:var(--mono);font-size:12px"><b>${sc.num}</b> · ${esc(sc.loc)}</td><td>${esc(sh.size)}</td><td>${esc(sh.angle)}</td><td>${esc(sh.lens)}</td><td>${esc(sh.move)}</td><td>${esc(sh.desc)}</td><td>${sh.dur ? esc(sh.dur) + ' s' : ''}</td><td>${sh.img ? `<div class="thumb"><img data-img="${sh.img}" alt=""></div>` : ''}</td></tr>`).join('')}
      </tbody></table></div><div class="tot"><span><b>${all.length}</b> planos</span><span><b>${fmtDur(dur)}</b> en pantalla</span></div>` : '<p class="muted">Aún no hay planos.</p>';
  } else if (!s) body = `<p class="muted">Escribe al menos una escena en la pestaña Guion.</p>`;
  else {
    const shots = meta(s.id).shots;
    const dur = shots.reduce((a, x) => a + num(x.dur), 0);
    const byId = Object.fromEntries(s.blocks.map(b => [b.id, b]));
    body = `<div class="scene-head"><span class="num">${s.num}</span><h2>${esc(s.heading)}</h2>${s.time ? `<span class="pill ${s.night ? 'night' : 'day'}">${esc(s.time)}</span>` : ''}</div>
      <p class="sub" style="margin:-6px 0 8px">${isRO() ? 'Las partes marcadas muestran qué cubre cada plano.' : 'Selecciona texto de la escena y elige a qué plano va (o crea uno nuevo con eso).'}</p>
      <div class="excerpt script mini shot-ex" id="shotEx">${shotExcerpt(s)}</div>
      <div class="shots-wrap"><table class="shots"><thead><tr><th>Plano</th><th>Tipo de plano</th><th>Angulación</th><th>Lente</th><th>Movimiento</th><th>Descripción</th><th>Dur. (s)</th><th>Ref.</th><th></th></tr></thead><tbody>
      ${shots.map((sh, i) => `<tr data-i="${i}" style="--c:${shotColor(i)}"><td class="shcode">${shotCode(s, i)}</td>
        <td style="width:150px"><select class="inp" data-f="size"><option value=""></option>${SIZES.map(o => `<option ${sh.size === o ? 'selected' : ''}>${o}</option>`).join('')}</select></td>
        <td style="width:140px"><select class="inp" data-f="angle"><option value=""></option>${ANGLES.map(o => `<option ${sh.angle === o ? 'selected' : ''}>${o}</option>`).join('')}</select></td>
        <td style="width:92px;min-width:92px"><input class="inp" data-f="lens" value="${esc(sh.lens)}" placeholder="35mm" list="lenses"></td>
        <td style="width:140px"><select class="inp" data-f="move"><option value=""></option>${MOVES.map(o => `<option ${sh.move === o ? 'selected' : ''}>${o}</option>`).join('')}</select></td>
        <td style="min-width:180px"><input class="inp" data-f="desc" value="${esc(sh.desc)}" placeholder="Qué se ve, quién, acción…">
          ${shotParts(sh, byId).length ? `<div class="sh-parts">${shotParts(sh, byId).map((pt, k) => `<span class="sh-part" title="${esc(pt.q)}">«${esc(pt.q.length > 60 ? pt.q.slice(0, 60) + '…' : pt.q)}»<button data-rmpart="${k}" title="Quitar del plano">×</button></span>`).join('')}</div>` : ''}</td>
        <td style="width:80px"><input class="inp" type="number" min="0" data-f="dur" value="${esc(sh.dur)}"></td>
        <td><div class="thumbw">${sh.img ? `<div class="thumb" data-view="${sh.img}" title="Ver en grande"><img data-img="${sh.img}" alt=""></div><span class="thumb-acts"><button data-pick title="Cambiar imagen">Cambiar</button><button class="del" data-rmimg title="Quitar imagen">Quitar</button></span>` : '<div class="thumb" data-pick title="Añadir imagen de referencia">+</div>'}</div></td>
        <td><button class="iconbtn" data-mv="-1" title="Subir">↑</button><button class="iconbtn" data-mv="1" title="Bajar">↓</button><button class="iconbtn" data-dup title="Duplicar">⧉</button><button class="iconbtn" data-x title="Borrar">×</button></td></tr>`).join('')}
      </tbody></table></div>
      <datalist id="lenses">${['14mm', '16mm', '24mm', '35mm', '50mm', '85mm', '100mm macro', '135mm', '24-70mm', '70-200mm'].map(l => `<option value="${l}">`).join('')}</datalist>
      <div class="row" style="margin-top:6px"><button class="btn pri" data-addshot>+ Plano</button><span class="spacer"></span>
      <div class="tot"><span><b>${shots.length}</b> planos</span><span><b>${fmtDur(dur)}</b> en pantalla</span></div></div>`;
  }
  app.innerHTML = `<div class="layout"><aside class="side">${sceneList(scenes, { right: x => meta(x.id).shots.length || '' })}</aside>
    <section class="main"><div class="main-narrow" style="max-width:1250px">
      <div class="row" style="margin-bottom:14px"><h1 class="vt">Lista de planos</h1><span class="spacer"></span>
        <button class="btn sm" data-xl="planos">Excel</button>
        <button class="btn ${UI.shotsAll ? '' : 'pri'} sm" data-mode="0">Por escena</button><button class="btn ${UI.shotsAll ? 'pri' : ''} sm" data-mode="1">Todo el guion</button></div>
      ${body}</div></section></div>`;
  hydrate();
  bindSide(sid => { UI.sid = sid; UI.shotsAll = false; renderPlanos(); });
  const main = $('.main');
  const shotsOf = () => meta(UI.sid).shots;
  main.addEventListener('click', async e => {
    const md = e.target.closest('[data-mode]'); if (md) { UI.shotsAll = md.dataset.mode === '1'; renderPlanos(); return; }
    if (e.target.closest('[data-addshot]')) {
      const sh = shotsOf(); const last = sh[sh.length - 1];
      sh.push({ id: uid(), size: '', angle: '', lens: last?.lens || '', move: '', desc: '', dur: '', img: null });
      save(); keepScroll(renderPlanos); $$('.shots tbody tr').pop()?.querySelector('select')?.focus(); return;
    }
    const tr = e.target.closest('tr[data-i]'); if (!tr) return; const i = +tr.dataset.i; const sh = shotsOf();
    if (e.target.closest('[data-x]')) sh.splice(i, 1);
    else if (e.target.closest('[data-dup]')) sh.splice(i + 1, 0, { ...sh[i], id: uid(), img: null, parts: [] });
    else if (e.target.closest('[data-mv]')) { const j = i + +e.target.closest('[data-mv]').dataset.mv; if (j < 0 || j >= sh.length) return; [sh[i], sh[j]] = [sh[j], sh[i]]; }
    else if (e.target.closest('[data-rmpart]')) { const sc = getScenes().find(x => x.id === UI.sid); const byId = Object.fromEntries(sc.blocks.map(b => [b.id, b])); const keep = shotParts(sh[i], byId); keep.splice(+e.target.closest('[data-rmpart]').dataset.rmpart, 1); sh[i].parts = keep; }
    else if (e.target.closest('[data-rmimg]')) { const shot = sh[i], was = shot.img, pid = P.id; shot.img = null; undoToast('Imagen quitada del plano', () => { if (P?.id !== pid || isRO()) return; const live = Object.values(P.scenes).flatMap(m => m.shots || []).find(x => x.id === shot.id); if (!live || live.img) return; live.img = was; save(); if (UI.view === 'planos') keepScroll(renderPlanos); }); }
    else if (e.target.closest('[data-pick]')) {
      const [f] = await pickFiles('image/*'); if (!f) return;
      try { sh[i].img = await storeImage(f); } catch (err) { toast(err.message); return; }
    } else return;
    save(); keepScroll(renderPlanos);
  });
  $('#shotEx')?.addEventListener('mouseup', () => setTimeout(showShotPop, 0));
  const lightShot = (i, on) => { $$(`#shotEx .shm[data-sh~="${i}"]`).forEach(m => m.classList.toggle('hl', on)); $$('#shotEx .shl').forEach(l => {}); };
  main.addEventListener('mouseover', e => { const tr = e.target.closest('tr[data-i]'); $$('#shotEx .shm.hl').forEach(m => m.classList.remove('hl')); if (tr) lightShot(tr.dataset.i, true); });
  $('#shotEx')?.addEventListener('click', e => {
    const m = e.target.closest('.shm'); if (!m || !getSelection().isCollapsed) return;
    const i = m.dataset.sh.trim().split(' ').pop(); const tr = $(`tr[data-i="${i}"]`); if (!tr) return;
    tr.scrollIntoView({ block: 'center', behavior: 'smooth' }); tr.classList.add('flash'); setTimeout(() => tr.classList.remove('flash'), 1400);
  });
  const upd = e => { const tr = e.target.closest('tr[data-i]'); const f = e.target.dataset.f; if (!tr || !f) return; shotsOf()[+tr.dataset.i][f] = e.target.value; save(); };
  main.addEventListener('input', upd); main.addEventListener('change', e => { upd(e); if (e.target.dataset.f === 'dur') keepScroll(renderPlanos); });
}
/* ---- Planos ↔ guion: partes del texto de la escena asignadas a cada plano ---- */
const SHOT_COLORS = ['#f2b544', '#4fc3f7', '#ef6f8e', '#7bd389', '#b39dff', '#ff9f5a', '#5ad1c6', '#e6d55a', '#ff7a7a', '#9fb6ff'];
const shotColor = i => SHOT_COLORS[i % SHOT_COLORS.length];
// devuelve las partes vigentes (si el texto cambió, se busca la frase; si ya no está, se descarta)
function shotParts(sh, byId) {
  return (sh.parts || []).map(pt => {
    const x = byId[pt.b]?.x; if (x == null) return null;
    if (x.slice(pt.s, pt.e) === pt.q) return pt;
    const k = x.indexOf(pt.q); return k >= 0 ? { ...pt, s: k, e: k + pt.q.length } : null;
  }).filter(Boolean);
}
function shotExcerpt(s) {
  const shots = meta(s.id).shots, byId = Object.fromEntries(s.blocks.map(b => [b.id, b]));
  const ranges = {}; // por bloque: [s, e, i]
  shots.forEach((sh, i) => shotParts(sh, byId).forEach(pt => (ranges[pt.b] ||= []).push([pt.s, pt.e, i])));
  const blocks = s.blocks.filter(b => b.x.trim());
  if (!blocks.length) return '<span style="color:#888">(Escena sin texto)</span>';
  return blocks.map(b => {
    const x = upT(b), rs = ranges[b.id] || [];
    const cuts = [...new Set([0, x.length, ...rs.flatMap(r => [r[0], r[1]])])].sort((a, c) => a - c);
    let h = '';
    for (let k = 0; k < cuts.length - 1; k++) {
      const a = cuts[k], c = cuts[k + 1], on = rs.filter(r => r[0] <= a && r[1] >= c).map(r => r[2]);
      const starts = rs.filter(r => r[0] === a).map(r => r[2]);
      const lab = starts.map(i => `<sup class="shl" style="--c:${shotColor(i)}">${shotCode(s, i)}</sup>`).join('');
      const t = esc(x.slice(a, c));
      h += lab + (on.length ? `<mark class="shm" data-sh=" ${on.join(' ')} " style="--c:${shotColor(on[on.length - 1])}">${t}</mark>` : t);
    }
    return `<div class="el" data-t="${b.t}" data-bid="${b.id}">${h}</div>`;
  }).join('');
}
// posición dentro del texto del bloque, sin contar las etiquetas 1A, 1B…
function textOffset(el, node, off) {
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n, sum = 0;
  if (node.nodeType !== 3) { const r = document.createRange(); r.setStart(node, off); r.collapse(true); while ((n = w.nextNode())) { if (n.parentElement.closest('.shl')) continue; if (r.comparePoint(n, 0) >= 0) return sum; sum += n.length; } return sum; }
  while ((n = w.nextNode())) { if (n === node) return sum + (n.parentElement.closest('.shl') ? 0 : off); if (!n.parentElement.closest('.shl')) sum += n.length; }
  return sum;
}
function selectionParts() {
  const sel = getSelection(), ex = $('#shotEx'); if (!ex || !sel.rangeCount || sel.isCollapsed) return [];
  const r = sel.getRangeAt(0), out = [];
  $$('.el', ex).forEach(el => {
    if (!r.intersectsNode(el)) return;
    const b = P.blocks.find(x => x.id === el.dataset.bid); if (!b) return;
    let s = el.contains(r.startContainer) ? textOffset(el, r.startContainer, r.startOffset) : 0;
    let e = el.contains(r.endContainer) ? textOffset(el, r.endContainer, r.endOffset) : b.x.length;
    while (s < e && /\s/.test(b.x[s])) s++; while (e > s && /\s/.test(b.x[e - 1])) e--;
    if (e > s) out.push({ b: b.id, s, e, q: b.x.slice(s, e) });
  });
  return out;
}
function showShotPop() {
  const pop = $('#tagpop'); if (isRO()) return hideTagpop();
  const parts = selectionParts(); if (!parts.length) return hideTagpop();
  const sc = getScenes().find(x => x.id === UI.sid); if (!sc) return;
  const shots = meta(sc.id).shots, r = getSelection().getRangeAt(0).getBoundingClientRect();
  const q = parts.map(p => p.q).join(' … ');
  pop.innerHTML = `<b>Asignar «${esc(q.length > 50 ? q.slice(0, 50) + '…' : q)}» a:</b>` + shots.map((sh, i) => `<button style="--c:${shotColor(i)}" data-tosh="${i}">${shotCode(sc, i)}${sh.size ? ' · ' + esc(sh.size) : ''}</button>`).join('') + `<button style="--c:#8e909b" data-tosh="new">+ Nuevo plano</button>`;
  pop.hidden = false;
  const w = pop.offsetWidth, h = pop.offsetHeight;
  pop.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
  pop.style.top = (r.top - h - 8 < 60 ? r.bottom + 8 : r.top - h - 8) + 'px';
  pop.onmousedown = e => e.preventDefault();
  pop.onclick = e => {
    const t = e.target.closest('[data-tosh]'); if (!t) return;
    let i = t.dataset.tosh;
    if (i === 'new') { const last = shots[shots.length - 1]; shots.push({ id: uid(), size: '', angle: '', lens: last?.lens || '', move: '', desc: q.length <= 140 ? q : q.slice(0, 137) + '…', dur: '', img: null, parts: [] }); i = shots.length - 1; }
    const sh = shots[+i]; sh.parts ||= [];
    parts.forEach(p => { if (!sh.parts.some(o => o.b === p.b && o.s === p.s && o.e === p.e)) sh.parts.push(p); });
    if (!sh.desc) sh.desc = q.length <= 140 ? q : q.slice(0, 137) + '…';
    hideTagpop(); getSelection().removeAllRanges(); save(); keepScroll(renderPlanos);
    toast(`Asignado al plano ${shotCode(sc, +i)}`);
  };
}
const fmtDur = s => { s = Math.round(s); return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`; };

/* ================= PLAN DE RODAJE =================
   Dos formas de organizar: por planos o por escenas.
   Por escenas: P.days[i].scenes (como siempre).
   Por planos: P.days[i].shots (ids de plano en orden) y P.shotPool (planos dejados sin día a propósito).
   Mientras nadie mueva un plano, el plan por planos se calcula a partir del de escenas sin escribir nada en el guion. */
function stripClass(s) { return (s.ie === 'EXT' ? 'ext' : 'int') + '-' + (s.night ? 'night' : 'day'); }
const openShots = new Set(), openDet = new Set();
function planMode() {
  return (isRO() && UI.pm?.[P.id]) || P.planMode || (Object.values(P.scenes).some(m => m.shots?.length) ? 'shots' : 'scenes');
}
function allShots(scenes) {
  const m = new Map();
  scenes.forEach(s => (P.scenes[s.id]?.shots || []).forEach((sh, i) => m.set(sh.id, { id: sh.id, s, sh, i })));
  return m;
}
// reparto de planos por día: { days: [[idPlano…]…], pool: [idPlano…] }
function shotPlan(scenes) {
  const all = allShots(scenes), placed = new Set(), out = P.days.map(() => []), loose = new Set(P.shotPool || []);
  const put = (k, id) => { if (all.has(id) && !placed.has(id)) { placed.add(id); out[k].push(id); } };
  P.days.forEach((d, k) => (d.shots || []).forEach(id => put(k, id)));
  P.days.forEach((d, k) => { if (!d.shots) d.scenes.forEach(sid => (P.scenes[sid]?.shots || []).forEach(sh => { if (!loose.has(sh.id)) put(k, sh.id); })); });
  // planos nuevos: van con sus compañeros de escena
  for (const x of all.values()) {
    if (placed.has(x.id) || loose.has(x.id)) continue;
    const k = P.days.findIndex(d => d.scenes.includes(x.s.id)); if (k < 0) continue;
    let at = -1; out[k].forEach((id, j) => { if (all.get(id).s.id === x.s.id) at = j; });
    placed.add(x.id); out[k].splice(at < 0 ? out[k].length : at + 1, 0, x.id);
  }
  return { all, days: out, pool: [...all.keys()].filter(id => !placed.has(id)) };
}
// lo que se graba cada día según el plan elegido: planos, escenas sin planos y escenas implicadas
function planDays(scenes, mode = planMode()) {
  const byId = Object.fromEntries(scenes.map(s => [s.id, s]));
  const hasNone = id => byId[id] && !P.scenes[id]?.shots?.length;
  const assigned = new Set(P.days.flatMap(d => d.scenes));
  const shotsOfScenes = ids => ids.flatMap(id => (P.scenes[id]?.shots || []).map(sh => sh.id));
  if (mode === 'scenes') {
    const days = P.days.map(d => { const ids = d.scenes.filter(id => byId[id]); return { d, scenes: ids, shots: shotsOfScenes(ids), bare: [], sids: new Set(ids) }; });
    const pool = scenes.filter(s => !assigned.has(s.id)).map(s => s.id);
    return { mode, byId, all: allShots(scenes), days, pool: { scenes: pool, shots: shotsOfScenes(pool), bare: [] } };
  }
  const R = shotPlan(scenes);
  const days = P.days.map((d, k) => {
    const bare = d.scenes.filter(hasNone), sids = new Set([...R.days[k].map(id => R.all.get(id).s.id), ...bare]);
    return { d, shots: R.days[k], bare, sids, scenes: [...sids] };
  });
  const poolBare = scenes.filter(s => !assigned.has(s.id) && hasNone(s.id)).map(s => s.id);
  return { mode, byId, all: R.all, days, pool: { shots: R.pool, bare: poolBare, scenes: [...new Set([...R.pool.map(id => R.all.get(id).s.id), ...poolBare])] } };
}
const hasShotPlan = () => P.days.some(d => d.shots);
// fija el orden actual por planos antes de cambiarlo
function fixShotPlan(scenes) { const R = shotPlan(scenes); P.days.forEach((d, k) => d.shots = R.days[k]); P.shotPool ||= []; }
function movePlanShot(scenes, id, dayId, index) {
  fixShotPlan(scenes);
  P.days.forEach(d => d.shots = d.shots.filter(x => x !== id));
  P.shotPool = P.shotPool.filter(x => x !== id);
  const d = P.days.find(x => x.id === dayId);
  if (d) d.shots.splice(index == null ? d.shots.length : index, 0, id); else P.shotPool.push(id);
  // si toda la escena quedó junta, el plan por escenas se actualiza igual
  const sid = allShots(scenes).get(id)?.s.id; if (!sid) return;
  const where = new Set((P.scenes[sid].shots || []).map(sh => P.days.find(x => x.shots.includes(sh.id))?.id || ''));
  if (where.size !== 1) return;
  const [w] = where, cur = P.days.find(x => x.scenes.includes(sid))?.id || '';
  if (w === cur) return;
  P.days.forEach(x => x.scenes = x.scenes.filter(y => y !== sid));
  P.days.find(x => x.id === w)?.scenes.push(sid);
}
function movePlanScene(sid, dayId, index) {
  P.days.forEach(d => d.scenes = d.scenes.filter(x => x !== sid));
  const to = P.days.find(x => x.id === dayId);
  if (to) to.scenes.splice(index == null ? to.scenes.length : index, 0, sid);
  const ids = (P.scenes[sid]?.shots || []).map(sh => sh.id); if (!ids.length) return;
  const mine = new Set(ids);
  if (P.shotPool) P.shotPool = P.shotPool.filter(x => !mine.has(x));
  if (!hasShotPlan()) return;
  P.days.forEach(d => { if (d.shots) d.shots = d.shots.filter(x => !mine.has(x)); });
  if (!to?.shots) return;
  // sus planos entran antes de los de la escena que le sigue ese día
  const next = new Set(to.scenes.slice(to.scenes.indexOf(sid) + 1).flatMap(s => (P.scenes[s]?.shots || []).map(sh => sh.id)));
  const at = to.shots.findIndex(x => next.has(x));
  to.shots.splice(at < 0 ? to.shots.length : at, 0, ...ids);
}
const dayName = (d, i, fmt = { weekday: 'long', day: 'numeric', month: 'long' }) => `Día ${i + 1}${d.date ? ' · ' + new Date(d.date + 'T12:00').toLocaleDateString('es-CO', fmt) : ''}${d.note ? ' · ' + d.note : ''}`;
const sceneMoment = s => [s.loc === '—' ? '' : s.loc, s.time].filter(Boolean).join(' · ') || s.heading;
const shotTech = sh => [sh.angle, sh.lens, sh.move, sh.dur ? sh.dur + ' s' : ''].filter(Boolean);
const sceneParts = (s, sh) => shotParts(sh, Object.fromEntries(s.blocks.map(b => [b.id, b])));
function sceneElements(s) {
  const m = P.scenes[s.id] || {};
  return BD_CATS.map(([k, l, c]) => ({ l, c, v: [...new Set([...(k === 'cast' ? s.chars : []), ...(m.bd?.[k] || [])])] })).filter(x => x.v.length);
}
function sceneInfo(s) {
  const els = sceneElements(s), notes = P.scenes[s.id]?.notes, txt = s.blocks.filter(b => b.x.trim());
  return `<div class="si">
    <div class="si-h"><b>Escena ${s.num}</b> ${esc(s.heading)} <span class="muted">· ${fmtE(s.eighths)} pág.</span></div>
    ${els.map(x => `<div><b style="color:${x.c}">${x.l}:</b> ${esc(x.v.join(', '))}</div>`).join('')}
    ${notes ? `<div class="si-notes"><b>Notas de la escena:</b> ${esc(notes)}</div>` : ''}
    ${txt.length ? `<div class="excerpt script mini si-text">${txt.map(b => `<div class="el" data-t="${b.t}">${fmtHTML(b)}</div>`).join('')}</div>` : ''}
  </div>`;
}
function stripShots(s, where) {
  return `<div class="strip-shots">${meta(s.id).shots.map((sh, i) => `<div class="ss-row"><b>${shotCode(s, i)}</b><span>${esc(sh.size) || '—'}</span><span class="muted">${esc([sh.angle, sh.lens, sh.move].filter(Boolean).join(' · '))}</span><span class="ss-desc">${esc(sh.desc)}${where ? where(sh.id) : ''}${sceneParts(s, sh).map(p => `<i class="ps-q">«${esc(p.q)}»</i>`).join('')}</span><span class="muted">${sh.dur ? esc(sh.dur) + ' s' : ''}</span>${sh.img ? `<span class="ss-th" data-view="${sh.img}"><img data-img="${sh.img}" alt=""></span>` : '<span></span>'}</div>`).join('')}
    ${sceneInfo(s)}
    <button class="btn ghost sm" data-goshot="${s.id}">Editar planos de la escena ${s.num} →</button></div>`;
}
function renderRodaje() {
  const scenes = getScenes();
  P.days.forEach(d => d.scenes = d.scenes.filter(id => scenes.some(s => s.id === id)));
  const L = planDays(scenes), byId = L.byId, byShot = L.mode === 'shots';
  const dayOpts = (kind, id, cur) => `<select class="inp" data-move="${id}" data-kind="${kind}" title="Mover a…"><option value="">Sin asignar</option>${P.days.map((d, i) => `<option value="${d.id}" ${d.id === cur ? 'selected' : ''}>Día ${i + 1}</option>`).join('')}</select>`;
  // plan por escenas: avisa si un plano se graba otro día distinto al de su escena
  const split = !byShot && hasShotPlan() ? shotPlan(scenes) : null;
  const where = sid => split && (id => {
    const k = split.days.findIndex(a => a.includes(id)), own = P.days.findIndex(d => d.scenes.includes(sid));
    return k === own ? '' : ` <em class="ss-where">(en el plan por planos: ${k < 0 ? 'sin día' : 'Día ' + (k + 1)})</em>`;
  });
  const sceneStrip = (s, cur) => `<div class="strip ${stripClass(s)}" draggable="${!isRO()}" data-kind="scene" data-id="${s.id}">
    <span class="grip">⋮⋮</span><span class="n">${byShot ? 'E' : ''}${s.num}</span><span>${s.ie || '—'}</span><span class="loc" title="${esc(s.heading)}">${esc(s.loc)}</span>
    <span class="time-c">${esc(s.time) || '—'}</span><span>${fmtE(s.eighths)}</span><span class="chars">${esc(s.chars.join(', '))}</span>
    ${meta(s.id).shots.length ? `<button class="shots-b ${openShots.has(s.id) ? 'on' : ''}" data-shots="${s.id}" title="Ver los planos y la información de la escena">${meta(s.id).shots.length} planos ${openShots.has(s.id) ? '▴' : '▾'}</button>` : `<button class="shots-b none" data-goshot="${s.id}" title="Añadir planos en la pestaña Planos">+ planos</button>`}
    ${dayOpts('scene', s.id, cur)}</div>${openShots.has(s.id) ? stripShots(s, where(s.id)) : ''}`;
  const shotStrip = (id, cur, k, n) => {
    const { s, sh, i } = L.all.get(id), open = openDet.has(id), els = sceneElements(s), notes = P.scenes[s.id]?.notes;
    return `<div class="strip pstrip ${stripClass(s)}" draggable="${!isRO()}" data-kind="shot" data-id="${id}">
      <span class="grip">⋮⋮</span><span class="n" title="Escena ${s.num}"><small>ESC.</small>${s.num}</span>
      <div class="ps-main">
        <div class="ps-top"><b>Plano ${shotCode(s, i)}${sh.size ? ' · ' + esc(sh.size) : ''}</b>${shotTech(sh).map(x => `<span class="ps-tag">${esc(x)}</span>`).join('')}</div>
        <div class="ps-desc">${esc(sh.desc) || '<span class="muted">Sin descripción</span>'}</div>
        ${sceneParts(s, sh).map(p => `<i class="ps-q">«${esc(p.q)}»</i>`).join('')}
        <div class="ps-scene" title="${esc(s.heading)}">${esc([s.ie, sceneMoment(s)].filter(Boolean).join(' · '))}</div>
        ${els.length ? `<div class="ps-els">${els.map(x => `<span style="--c:${x.c}"><b>${x.l}:</b> ${esc(x.v.join(', '))}</span>`).join('')}</div>` : ''}
        ${notes ? `<div class="ps-notes">${esc(notes)}</div>` : ''}
      </div>
      <span class="ps-th">${sh.img ? `<span class="ss-th" data-view="${sh.img}"><img data-img="${sh.img}" alt=""></span>` : ''}</span>
      <div class="ps-acts">${dayOpts('shot', id, cur)}
        <div>${cur ? `<button class="iconbtn" data-smv="-1" title="Grabar antes" ${k ? '' : 'disabled'}>↑</button><button class="iconbtn" data-smv="1" title="Grabar después" ${k < n - 1 ? '' : 'disabled'}>↓</button>` : ''}
        <button class="shots-b ${open ? 'on' : ''}" data-det="${id}">Ver escena ${open ? '▴' : '▾'}</button></div></div></div>
      ${open ? `<div class="strip-shots">${sceneInfo(s)}<button class="btn ghost sm" data-goshot="${s.id}">Editar planos de la escena ${s.num} →</button></div>` : ''}`;
  };
  const zone = (x, cur) => byShot
    ? x.shots.map((id, k) => shotStrip(id, cur, k, x.shots.length)).join('') + x.bare.map(id => sceneStrip(byId[id], cur)).join('')
    : x.scenes.map(id => sceneStrip(byId[id], cur)).join('');
  const pages = ids => ids.reduce((a, id) => a + (byId[id]?.eighths || 0), 0);
  const secs = ids => ids.reduce((a, id) => a + num(L.all.get(id)?.sh.dur), 0);
  const summary = x => byShot
    ? `${x.shots.length} planos · ${x.scenes.length} esc.${secs(x.shots) ? ' · ' + fmtDur(secs(x.shots)) : ''}`
    : `${x.scenes.length} esc. · ${fmtE(pages(x.scenes))} pág. · ${x.shots.length} planos`;
  const anyOpen = byShot ? [...openDet].some(id => L.all.has(id)) : scenes.some(s => openShots.has(s.id));
  const empty = t => `<div class="empty">${t}</div>`;
  app.innerHTML = `<section class="main"><div class="main-narrow">
    <div class="row" style="margin-bottom:6px"><h1 class="vt">Plan de rodaje</h1>
      <span class="seg"><button class="btn sm ${byShot ? 'pri' : ''}" data-pm="shots">Por planos</button><button class="btn sm ${byShot ? '' : 'pri'}" data-pm="scenes">Por escenas</button></span><span class="spacer"></span>
      <button class="btn sm" data-xlsx title="Hoja con una fila por plano para anotar video, audio y notas">⬇ Excel de rodaje</button>
      <button class="btn sm" data-allshots>${byShot ? (anyOpen ? 'Plegar escenas' : 'Desplegar escenas') : (anyOpen ? 'Plegar planos' : 'Desplegar planos')}</button>
      <button class="btn sm" data-sortloc>Ordenar sin asignar por locación</button><button class="btn pri" data-addday>+ Día de rodaje</button></div>
    <p class="sub">Arrastra cada ${byShot ? 'plano' : 'escena'} al día en que se graba y en el orden que quieras (o usa el selector de la derecha). ${L.all.size} planos · ${scenes.length} escenas · ${fmtE(pages(scenes.map(s => s.id)))} páginas en total.</p>
    <div class="legend" style="margin-bottom:14px"><span style="--sc:#e9e6dc">INT · día</span><span style="--sc:#f5cf3d">EXT · día</span><span style="--sc:#4f7cff">INT · noche</span><span style="--sc:#3fbf7f">EXT · noche</span></div>
    <div class="days">
      ${L.days.map((x, i) => { const d = x.d; return `<div class="day" data-day="${d.id}">
        <div class="day-h"><b>Día ${i + 1}</b><input class="inp" type="date" data-date="${d.id}" value="${esc(d.date || '')}">
          <input class="inp" data-dnote="${d.id}" value="${esc(d.note || '')}" placeholder="Locación, llamado, notas…" style="flex:1;min-width:160px">
          <span class="muted">${summary(x)}</span>
          <button class="iconbtn" data-dmv="${i}" data-dir="-1" title="Subir día">↑</button><button class="iconbtn" data-dmv="${i}" data-dir="1" title="Bajar día">↓</button>
          <button class="iconbtn" data-delday="${d.id}" title="Borrar día">×</button></div>
        <div class="zone" data-zone="${d.id}">${zone(x, d.id) || empty(`Arrastra ${byShot ? 'planos' : 'escenas'} aquí`)}</div>
        <div class="day-end">Fin del día ${i + 1} — ${byShot ? x.shots.length + ' planos' : fmtE(pages(x.scenes)) + ' páginas'}</div></div>`; }).join('')}
      <div class="day"><div class="day-h"><b>Sin asignar</b><span class="muted">${byShot ? L.pool.shots.length + ' planos' + (L.pool.bare.length ? ` · ${L.pool.bare.length} esc. sin planos` : '') : L.pool.scenes.length + ' escenas'}</span></div>
        <div class="zone" data-zone="">${zone(L.pool, '') || empty('Todo tiene día. 🎬')}</div></div>
    </div></div></section>`;
  hydrate();
  const main = $('.main');
  const redraw = () => { save(); keepScroll(renderRodaje); };
  const move = (kind, id, dayId, index) => { if (kind === 'shot') movePlanShot(scenes, id, dayId, index); else movePlanScene(id, dayId, byShot ? null : index); redraw(); };
  main.addEventListener('click', e => {
    const pm = e.target.closest('[data-pm]');
    if (pm) { if (isRO()) (UI.pm ||= {})[P.id] = pm.dataset.pm; else { P.planMode = pm.dataset.pm; save(); } keepScroll(renderRodaje); return; }
    if (e.target.closest('[data-xlsx]')) { exportShootXlsx(); return; }
    const sb = e.target.closest('[data-shots]');
    if (sb) { const id = sb.dataset.shots; openShots.has(id) ? openShots.delete(id) : openShots.add(id); keepScroll(renderRodaje); return; }
    const dt = e.target.closest('[data-det]');
    if (dt) { const id = dt.dataset.det; openDet.has(id) ? openDet.delete(id) : openDet.add(id); keepScroll(renderRodaje); return; }
    const gs = e.target.closest('[data-goshot]');
    if (gs) { UI.sid = gs.dataset.goshot; UI.shotsAll = false; go('planos'); return; }
    if (e.target.closest('[data-allshots]')) {
      if (byShot) { if (anyOpen) openDet.clear(); else L.all.forEach((x, id) => openDet.add(id)); }
      else if (anyOpen) openShots.clear(); else scenes.forEach(s => meta(s.id).shots.length && openShots.add(s.id));
      keepScroll(renderRodaje); return;
    }
    const sm = e.target.closest('[data-smv]');
    if (sm) {
      const id = sm.closest('.strip').dataset.id, x = L.days.find(y => y.shots.includes(id)), j = x.shots.indexOf(id) + +sm.dataset.smv;
      if (j >= 0 && j < x.shots.length) move('shot', id, x.d.id, j); return;
    }
    if (e.target.closest('[data-addday]')) { P.days.push({ id: uid(), date: '', note: '', scenes: [], ...(hasShotPlan() ? { shots: [] } : {}) }); redraw(); return; }
    if (e.target.closest('[data-sortloc]')) {
      const ids = L.pool.scenes;
      if (!ids.length) return toast(`No hay ${byShot ? 'planos' : 'escenas'} sin asignar`);
      if (!confirm(`¿Crear un día de rodaje por cada locación con ${byShot ? 'los planos' : 'las escenas'} sin asignar?`)) return;
      const groups = {}; ids.map(id => byId[id]).sort((a, b) => a.loc.localeCompare(b.loc) || (a.ie > b.ie ? 1 : -1) || a.night - b.night).forEach(s => (groups[s.loc] ||= []).push(s.id));
      Object.entries(groups).forEach(([loc, sids]) => {
        if (byShot) fixShotPlan(scenes);
        const d = { id: uid(), date: '', note: loc, scenes: [], ...(hasShotPlan() || byShot ? { shots: [] } : {}) }; P.days.push(d);
        sids.forEach(sid => {
          const mine = byShot ? L.pool.shots.filter(id => L.all.get(id).s.id === sid) : [];
          if (mine.length) mine.forEach(id => movePlanShot(scenes, id, d.id)); else movePlanScene(sid, d.id);
        });
      });
      redraw(); return;
    }
    const dd = e.target.closest('[data-delday]');
    if (dd) {
      const x = L.days.find(y => y.d.id === dd.dataset.delday), d = x.d;
      if ((d.scenes.length || x.shots.length) && !confirm('¿Borrar este día? Lo que tenía vuelve a "Sin asignar".')) return;
      if (byShot && x.shots.length) { fixShotPlan(scenes); P.shotPool.push(...x.shots); }
      P.days = P.days.filter(y => y !== d); redraw(); return;
    }
    const dm = e.target.closest('[data-dmv]');
    if (dm) { const i = +dm.dataset.dmv, j = i + +dm.dataset.dir; if (j < 0 || j >= P.days.length) return; [P.days[i], P.days[j]] = [P.days[j], P.days[i]]; redraw(); }
  });
  main.addEventListener('change', e => {
    if (e.target.dataset.move !== undefined) move(e.target.dataset.kind, e.target.dataset.move, e.target.value || null);
    if (e.target.dataset.date) { P.days.find(d => d.id === e.target.dataset.date).date = e.target.value; save(); }
  });
  main.addEventListener('input', e => { if (e.target.dataset.dnote) { P.days.find(d => d.id === e.target.dataset.dnote).note = e.target.value; save(); } });
  // Arrastrar y soltar
  let drag = null; const line = document.createElement('div'); line.className = 'drop-line';
  main.addEventListener('dragstart', e => { const s = e.target.closest?.('.strip'); if (!s) return; drag = { id: s.dataset.id, kind: s.dataset.kind }; s.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', drag.id); });
  main.addEventListener('dragend', () => { $$('.dragging').forEach(x => x.classList.remove('dragging')); line.remove(); $$('.zone.over').forEach(z => z.classList.remove('over')); drag = null; });
  main.addEventListener('dragover', e => {
    const z = e.target.closest('.zone'); if (!z || !drag) return; e.preventDefault();
    $$('.zone.over').forEach(x => x !== z && x.classList.remove('over')); z.classList.add('over');
    const after = $$(`.strip[data-kind="${drag.kind}"]:not(.dragging)`, z).find(s => { const r = s.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; });
    if (z.dataset.zone) { if (after) z.insertBefore(line, after); else z.appendChild(line); }
  });
  main.addEventListener('drop', e => {
    const z = e.target.closest('.zone'); if (!z || !drag) return; e.preventDefault();
    let idx = null;
    if (z.dataset.zone) {
      idx = 0; let found = false;
      for (const n of z.children) { if (n === line) { found = true; break; } if (n.classList.contains('strip') && n.dataset.kind === drag.kind && n.dataset.id !== drag.id) idx++; }
      if (!found) idx = null;
    }
    move(drag.kind, drag.id, z.dataset.zone || null, idx);
  });
}

/* ---- Excel de rodaje: una fila por plano, con casillas en blanco para llenar grabando ---- */
const XL_DAY = ['E1E8F5', 'FBEFD9', 'E4F1E4', 'F3E4F1', 'E0F1F1', 'F6E6E0'];
const xmlEsc = v => String(v ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function shootRows(scenes) {
  const L = planDays(scenes), rows = [];
  const add = (label, x, group) => {
    const shotRow = id => { const { s, sh, i } = L.all.get(id); rows.push({ group, c: [label, s.num, sceneMoment(s), +shotCode(s, i), sh.size || '', [sh.desc, shotTech(sh).join(' · ')].filter(Boolean).join(' — ')] }); };
    const bareRow = id => { const s = L.byId[id]; rows.push({ group, c: [label, s.num, sceneMoment(s), '—', '', ''] }); };
    if (L.mode === 'shots') { x.shots.forEach(shotRow); x.bare.forEach(bareRow); }
    else x.scenes.forEach(id => { const list = P.scenes[id]?.shots || []; if (list.length) list.forEach(a => shotRow(a.id)); else bareRow(id); });
  };
  L.days.forEach((x, i) => add(dayName(x.d, i, { weekday: 'short', day: 'numeric', month: 'short' }), x, i));
  add('Sin asignar', L.pool, -1);
  return rows;
}
async function exportShootXlsx(asBytes) {
  syncNow(); flushSave();
  try { await loadScript(LIBS.zip); } catch (e) { toast(e.message); return; }
  const rows = shootRows(getScenes()); if (!rows.length) { toast('Aún no hay nada que exportar'); return; }
  const HEAD = ['Día', 'Esc.', 'Momento', 'Plano', 'Tipo de plano', 'Descripción', 'Video cámara', 'Audio', 'Notas', 'Adicionales'];
  const WIDTH = [30, 6, 30, 7, 22, 42, 22, 22, 34, 34];
  // rellenos 2…: cabecera, casillas para llenar, «sin asignar» y un color por día
  const fills = ['1F1F1F', 'FFF9DB', 'EDEDED', ...XL_DAY];
  const solid = c => `<fill><patternFill patternType="solid"><fgColor rgb="FF${c}"/><bgColor indexed="64"/></patternFill></fill>`;
  const font = (sz, bold, italic, color) => `<font>${bold ? '<b/>' : ''}${italic ? '<i/>' : ''}<sz val="${sz}"/>${color ? `<color rgb="FF${color}"/>` : ''}<name val="Arial"/></font>`;
  const fonts = [font(11), font(16, true), font(10, false, false, '595959'), font(9, false, true, '595959'), font(10, true, false, 'FFFFFF'), font(10), font(10, true)];
  const xf = (f, fill, h, v = 'center', border = 1) => `<xf numFmtId="0" fontId="${f}" fillId="${fill}" borderId="${border}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${h}" vertical="${v}" wrapText="1"/></xf>`;
  // estilos: 0 normal, 1 título, 2 subtítulo, 3 instrucciones, 4 cabecera, 5 casilla; luego tres por color (texto, centrado, plano)
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>', '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
    xf(3, 0, 'left', 'top', 0), xf(4, 2, 'center'), xf(5, 3, 'left')];
  [4, ...XL_DAY.map((_, i) => 5 + i)].forEach(f => xfs.push(xf(5, f, 'left'), xf(5, f, 'center'), xf(6, f, 'center')));
  const side = n => `<${n} style="thin"><color rgb="FFBFBFBF"/></${n}>`;
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const styles = `${head}<styleSheet xmlns="${NS}"><fonts count="${fonts.length}">${fonts.join('')}</fonts>
<fills count="${fills.length + 2}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fills.map(solid).join('')}</fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${side('left')}${side('right')}${side('top')}${side('bottom')}<diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const col = i => String.fromCharCode(65 + i);
  const cell = (ref, v, st) => v === '' || v == null ? `<c r="${ref}" s="${st}"/>` : typeof v === 'number' ? `<c r="${ref}" s="${st}"><v>${v}</v></c>` : `<c r="${ref}" s="${st}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
  const row = (n, cells, ht) => `<row r="${n}"${ht ? ` ht="${ht}" customHeight="1"` : ''}>${cells}</row>`;
  const today = new Date().toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric' });
  const data = [
    row(1, cell('A1', `${P.title} · Script de rodaje`, 1), 24),
    row(2, cell('A2', `${P.author || 'Glanx Studio'} · Basado en el plan de rodaje del ${today}`, 2)),
    row(3, cell('A3', 'Rellena las columnas con fondo amarillo claro (Video cámara, Audio, Notas, Adicionales). Ejemplo: Video = C0042.MP4 · Audio = ZOOM0012.WAV · Notas = toma 2 buena, luz cambió · Adicionales = 2da cam B-roll, repetir con lente 50mm', 3), 30),
    row(5, HEAD.map((h, i) => cell(col(i) + 5, h, 4)).join(''), 24),
    ...rows.map((r, k) => {
      const n = 6 + k, base = 6 + (r.group < 0 ? 0 : 1 + r.group % XL_DAY.length) * 3;
      const lines = Math.max(1, ...r.c.map((v, i) => Math.ceil(String(v ?? '').length / WIDTH[i])));
      return row(n, r.c.map((v, i) => cell(col(i) + n, v, base + (i === 1 ? 2 : i === 3 ? 1 : 0))).join('') + [6, 7, 8, 9].map(i => cell(col(i) + n, '', 5)).join(''), Math.max(32, lines * 13 + 6));
    })];
  const last = 5 + rows.length;
  const sheet = `${head}<worksheet xmlns="${NS}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:J${last}"/>
<sheetViews><sheetView workbookViewId="0"><pane xSplit="4" ySplit="5" topLeftCell="E6" activePane="bottomRight" state="frozen"/><selection pane="topRight"/><selection pane="bottomLeft"/><selection pane="bottomRight" activeCell="G6" sqref="G6"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>
<cols>${WIDTH.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${data.join('')}</sheetData>
<autoFilter ref="A5:J${last}"/><mergeCells count="1"><mergeCell ref="A3:J3"/></mergeCells>
<pageMargins left="0.3" right="0.3" top="0.4" bottom="0.4" header="0.2" footer="0.2"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`;
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PK = 'http://schemas.openxmlformats.org/package/2006', CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const z = new JSZip();
  z.file('[Content_Types].xml', `${head}<Types xmlns="${PK}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${CT}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${CT}.styles+xml"/></Types>`);
  z.file('_rels/.rels', `${head}<Relationships xmlns="${PK}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  z.file('xl/workbook.xml', `${head}<workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="Script de rodaje" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'Script de rodaje'!$A$5:$J$${last}</definedName><definedName name="_xlnm.Print_Titles" localSheetId="0">'Script de rodaje'!$5:$5</definedName></definedNames></workbook>`);
  z.file('xl/_rels/workbook.xml.rels', `${head}<Relationships xmlns="${PK}/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/styles" Target="styles.xml"/></Relationships>`);
  z.file('xl/styles.xml', styles); z.file('xl/worksheets/sheet1.xml', sheet);
  if (asBytes) return z.generateAsync({ type: 'uint8array' });
  const blob = await z.generateAsync({ type: 'blob', mimeType: CT + '.sheet' });
  download(`${slug(P.title)}-script-de-rodaje.xlsx`, blob, CT + '.sheet'); toast('Excel de rodaje descargado');
}

/* ================= PRESUPUESTO ================= */
function money(v) {
  const c = P.budget.currency;
  return new Intl.NumberFormat(CURRENCIES[c] || 'es-CO', { style: 'currency', currency: c, maximumFractionDigits: c === 'COP' ? 0 : 2 }).format(v || 0);
}
function budgetTotals() {
  const B = P.budget; let plan = 0, act = 0;
  const depts = B.depts.map(d => { const p = d.items.reduce((a, it) => a + num(it.qty) * num(it.cost), 0); const r = d.items.reduce((a, it) => a + num(it.actual), 0); plan += p; act += r; return { id: d.id, p, r }; });
  const cont = plan * num(B.contingency) / 100;
  return { depts, plan, cont, total: plan + cont, act };
}
function renderPresupuesto() {
  const B = P.budget; const T = budgetTotals(); const open = renderPresupuesto.open ||= new Set();
  app.innerHTML = `<section class="main"><div class="main-narrow">
    <div class="row" style="margin-bottom:6px"><h1 class="vt">Presupuesto</h1><span class="spacer"></span>
      <label class="muted">Moneda <select class="inp" data-cur style="width:auto;display:inline-block">${Object.keys(CURRENCIES).map(c => `<option ${B.currency === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
      ${B.currency === 'COP' ? `<label class="muted" title="Para la columna en dólares del Excel">1 USD = <input class="inp" type="number" min="0" step="any" data-usd value="${esc(B.usd || '')}" placeholder="tasa" style="width:90px;display:inline-block"></label>` : ''}
      <label class="muted">Imprevistos % <input class="inp" type="number" min="0" max="100" data-cont value="${esc(B.contingency)}" style="width:70px;display:inline-block"></label></div>
    <p class="sub">Valor previsto = cantidad × valor unitario. En "Real" apunta lo que de verdad se pagó.</p>
    <div class="row" style="margin-bottom:12px"><button class="btn sm" data-frombd>← Traer del desglose</button>
      <button class="btn sm" data-fit title="Ajusta los valores unitarios para que el total quede en el presupuesto inicial">Cuadrar al presupuesto inicial</button>
      ${B.fitUndo ? '<button class="btn sm" data-unfit>Deshacer el ajuste</button>' : ''}
      <button class="btn sm" data-tpl title="Rubros por etapas, como el formato del FDC">Plantilla de productora</button><button class="btn sm pri" data-xl="presupuesto">Excel</button><span class="spacer"></span>
      <span class="muted" data-k="perday">${perDay(T)}</span></div>
    <div class="kpis">
      <div class="kpi kpi-in"><span>Presupuesto inicial</span><input class="inp" type="number" min="0" step="any" data-target value="${esc(B.target || '')}" placeholder="¿Cuánto hay para el rodaje?"></div>
      <div class="kpi"><span>Previsto</span><b data-k="plan">${money(T.plan)}</b></div>
      <div class="kpi"><span>Con imprevistos</span><b data-k="total">${money(T.total)}</b></div>
      <div class="kpi"><span>Gastado real</span><b data-k="act">${money(T.act)}</b></div>
      <div class="kpi"><span>Disponible</span><b data-k="left" class="${T.total - T.act < 0 ? 'bad' : 'ok'}">${money(T.total - T.act)}</b></div>
      <div class="kpi"><span data-k="difl">${fitInfo(T).l}</span><b data-k="dif" class="${fitInfo(T).c}">${fitInfo(T).v}</b><small data-k="difs">${fitInfo(T).s}</small></div>
    </div>
    ${STAGES.map(([sk, sl], sn) => { const group = B.depts.map((d, di) => ({ d, di })).filter(x => stageOf(x.d) === sk); if (!group.length) return ''; return `
    <div class="stage-h"><b>${sn + 1}. ${sl}</b><span data-stage="${sk}">${money(group.reduce((a, x) => a + T.depts[x.di].p, 0))}</span></div>
    ${group.map(({ d, di }, dn) => { const t = T.depts[di]; const pct = t.p ? Math.min(100, t.r / t.p * 100) : (t.r ? 100 : 0); return `
    <details class="dept" data-dept="${d.id}" ${open.has(d.id) ? 'open' : ''}>
      <summary><span class="car">▸</span><span><span class="muted code">${sn + 1}.${dn + 1}</span> <b>${esc(d.name)}</b> <span class="muted">${d.items.length ? '· ' + d.items.length + ' conceptos' : ''}</span> <span class="muted pct" data-dpct="${d.id}">${T.plan && t.p ? Math.round(t.p / T.plan * 100) + ' %' : ''}</span></span>
        <span class="money" data-dp="${d.id}">${money(t.p)}</span><span class="money act muted" data-dr="${d.id}">${money(t.r)} real</span>
        <span class="bar"><i data-db="${d.id}" class="${t.r > t.p ? 'over' : ''}" style="width:${pct}%"></i></span></summary>
      <div class="items"><table><thead><tr><th>Concepto</th><th class="num" style="width:80px">Cant.</th><th style="width:100px">Unidad</th><th class="num" style="width:140px">Valor unitario</th><th class="num" style="width:130px">Previsto</th><th class="num" style="width:140px">Real</th><th style="width:30px"></th></tr></thead><tbody>
        ${d.items.map((it, ii) => `<tr data-ii="${ii}">
          <td><input class="inp ${it.src ? 'bd' : ''}" data-f="name" value="${esc(it.name)}" placeholder="Ej.: alquiler de cámara" ${it.src ? 'title="Viene del desglose"' : ''}></td>
          <td><input class="inp" type="number" min="0" step="any" data-f="qty" value="${esc(it.qty)}"></td>
          <td><input class="inp" data-f="unit" value="${esc(it.unit)}" placeholder="días" list="units"></td>
          <td><input class="inp" type="number" min="0" step="any" data-f="cost" value="${esc(it.cost)}"></td>
          <td class="num" data-ip="${ii}">${money(num(it.qty) * num(it.cost))}</td>
          <td><input class="inp" type="number" min="0" step="any" data-f="actual" value="${esc(it.actual)}"></td>
          <td><button class="iconbtn" data-xi="${ii}" title="Borrar">×</button></td></tr>`).join('')}
      </tbody></table>
      <div class="row" style="margin-top:8px"><button class="btn sm" data-additem>+ Concepto</button><span class="spacer"></span>
        <select class="inp" data-dstage style="width:auto" title="Etapa">${STAGES.map(([k, l]) => `<option value="${k}" ${k === sk ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <input class="inp" data-dname value="${esc(d.name)}" style="width:220px" title="Nombre del departamento"><button class="btn sm danger" data-deldept>Borrar departamento</button></div></div>
    </details>`; }).join('')}`; }).join('')}
    <div class="row" style="margin-top:10px"><button class="btn" data-adddept>+ Departamento</button></div>
    <datalist id="units">${['días', 'horas', 'semanas', 'meses', 'paquete', 'unidad', 'persona', 'jornada', 'global', 'km'].map(u => `<option value="${u}">`).join('')}</datalist>
  </div></section>`;
  const main = $('.main');
  main.addEventListener('toggle', e => { const d = e.target.closest('details.dept'); if (!d) return; d.open ? open.add(d.dataset.dept) : open.delete(d.dataset.dept); }, true);
  const deptOf = el => B.depts.find(d => d.id === el.closest('[data-dept]')?.dataset.dept);
  main.addEventListener('click', e => {
    if (e.target.closest('[data-frombd]')) { bdBudgetDialog(); return; }
    if (e.target.closest('[data-tpl]')) { addBudgetTemplate(); return; }
    if (e.target.closest('[data-fit]')) { fitBudget(); return; }
    if (e.target.closest('[data-unfit]')) { const m = new Map(B.fitUndo); B.depts.forEach(d => d.items.forEach(it => { if (m.has(it.id)) it.cost = m.get(it.id); })); delete B.fitUndo; save(); keepScroll(renderPresupuesto); toast('Ajuste deshecho'); return; }
    if (e.target.closest('[data-adddept]')) { const d = { id: uid(), name: 'Nuevo departamento', items: [] }; B.depts.push(d); open.add(d.id); save(); keepScroll(renderPresupuesto); return; }
    const d = deptOf(e.target); if (!d) return;
    if (e.target.closest('[data-additem]')) { d.items.push({ id: uid(), name: '', qty: 1, unit: '', cost: 0, actual: 0 }); save(); keepScroll(renderPresupuesto); $(`[data-dept="${d.id}"] tbody tr:last-child input`)?.focus(); }
    else if (e.target.closest('[data-xi]')) { d.items.splice(+e.target.closest('[data-xi]').dataset.xi, 1); save(); keepScroll(renderPresupuesto); }
    else if (e.target.closest('[data-deldept]')) { if (d.items.length && !confirm(`¿Borrar "${d.name}" y sus ${d.items.length} conceptos?`)) return; B.depts = B.depts.filter(x => x !== d); save(); keepScroll(renderPresupuesto); }
  });
  main.addEventListener('input', e => {
    const t = e.target;
    if (t.matches('[data-cont]')) B.contingency = num(t.value);
    else if (t.matches('[data-target]')) B.target = t.value;
    else if (t.matches('[data-usd]')) B.usd = t.value;
    else if (t.matches('[data-dname]')) { const d = deptOf(t); d.name = t.value; t.closest('details').querySelector('summary b').textContent = t.value; }
    else if (t.dataset.f) { const d = deptOf(t); const it = d.items[+t.closest('tr').dataset.ii]; it[t.dataset.f] = t.type === 'number' ? t.value : t.value; }
    else return;
    save(); updateBudget();
  });
  main.addEventListener('change', e => { if (e.target.matches('[data-dstage]')) { deptOf(e.target).stage = e.target.value; save(); keepScroll(renderPresupuesto); } else if (e.target.matches('[data-cur]')) { B.currency = e.target.value; save(); keepScroll(renderPresupuesto); } });
}
function updateBudget() {
  const T = budgetTotals();
  $('[data-k=plan]').textContent = money(T.plan); $('[data-k=total]').textContent = money(T.total); $('[data-k=act]').textContent = money(T.act);
  const l = $('[data-k=left]'); l.textContent = money(T.total - T.act); l.className = T.total - T.act < 0 ? 'bad' : 'ok';
  const f = fitInfo(T); $('[data-k=difl]').textContent = f.l; $('[data-k=dif]').textContent = f.v; $('[data-k=dif]').className = f.c; $('[data-k=difs]').textContent = f.s;
  $('[data-k=perday]').textContent = perDay(T);
  $$('[data-stage]').forEach(el => el.textContent = money(P.budget.depts.reduce((a, d, i) => a + (stageOf(d) === el.dataset.stage ? T.depts[i].p : 0), 0)));
  P.budget.depts.forEach((d, i) => { const c = $(`[data-dpct="${d.id}"]`); if (c) c.textContent = T.plan && T.depts[i].p ? Math.round(T.depts[i].p / T.plan * 100) + ' %' : ''; });
  P.budget.depts.forEach((d, i) => {
    const t = T.depts[i]; const pct = t.p ? Math.min(100, t.r / t.p * 100) : (t.r ? 100 : 0);
    $(`[data-dp="${d.id}"]`).textContent = money(t.p); $(`[data-dr="${d.id}"]`).textContent = money(t.r) + ' real';
    const b = $(`[data-db="${d.id}"]`); b.style.width = pct + '%'; b.classList.toggle('over', t.r > t.p);
    d.items.forEach((it, ii) => { const c = $(`[data-dept="${d.id}"] [data-ip="${ii}"]`); if (c) c.textContent = money(num(it.qty) * num(it.cost)); });
  });
}

function fitInfo(T) {
  const tg = num(P.budget.target);
  if (!tg) return { l: 'Frente al inicial', v: '—', c: '', s: 'Escribe el presupuesto inicial' };
  const d = tg - T.total, pct = Math.round(T.total / tg * 100);
  return d < 0 ? { l: 'Faltan', v: money(-d), c: 'bad', s: `El total es el ${pct} % del inicial` } : { l: 'Sobran', v: money(d), c: 'ok', s: `Usado el ${pct} % del inicial` };
}
const perDay = T => P.days.length ? `Por día de rodaje: ${money(T.total / P.days.length)} (${P.days.length} días)` : 'Crea los días en Plan de rodaje para ver el costo por día';
function fitBudget() {
  const B = P.budget, tg = num(B.target);
  if (!tg) { toast('Primero escribe el presupuesto inicial'); $('[data-target]')?.focus(); return; }
  const goal = tg / (1 + num(B.contingency) / 100);
  const items = B.depts.flatMap(d => d.items), paid = it => num(it.actual) > 0, val = it => num(it.qty) * num(it.cost);
  const fixed = items.filter(paid).reduce((a, it) => a + val(it), 0), flex = items.filter(it => !paid(it)).reduce((a, it) => a + val(it), 0);
  if (!flex) return toast('Pon primero precios a los conceptos: no hay valores que ajustar');
  const f = (goal - fixed) / flex;
  if (f <= 0) return toast('Lo ya pagado supera el presupuesto inicial');
  if (Math.abs(f - 1) < .001) return toast('Ya está cuadrado');
  if (!confirm(`Para que el total (con ${num(B.contingency)} % de imprevistos) quede en ${money(tg)}, los valores unitarios de los conceptos sin pagar ${f < 1 ? 'bajan' : 'suben'} un ${Math.abs(Math.round((f - 1) * 1000) / 10)} %.\n\nLo que ya tiene valor "Real" no se toca. Puedes deshacerlo después.`)) return;
  const rnd = v => B.currency === 'COP' ? Math.round(v / 100) * 100 : Math.round(v * 100) / 100;
  B.fitUndo = items.map(it => [it.id, it.cost]);
  items.filter(it => !paid(it)).forEach(it => it.cost = rnd(num(it.cost) * f));
  save(); keepScroll(renderPresupuesto); toast('Presupuesto cuadrado al inicial');
}

/* ================= MOODBOARD (tablero libre) =================
   Cada escena (y el proyecto, «General») tiene un tablero de 1600×900 donde se colocan libremente
   imágenes, títulos, textos, colores, notas y huecos para imágenes. Plantillas o tablero en blanco. */
const MB_W = 1600, MB_H = 900;
const MB_FONTS = {
  marker: { label: 'Marcador', css: "'Permanent Marker', cursive", w: 400 },
  hand: { label: 'Manuscrita', css: "'Caveat', cursive", w: 600 },
  sans: { label: 'Sans', css: "'Inter', sans-serif", w: 500 },
  sansb: { label: 'Sans negrita', css: "'Inter', sans-serif", w: 800 },
  serif: { label: 'Serif', css: "'Playfair Display', serif", w: 600 },
  type: { label: 'Máquina', css: "'Courier Prime', monospace", w: 400 }
};
const MB_BGS = { paper: { label: 'Papel', c: '#f1efea' }, white: { label: 'Blanco', c: '#ffffff' }, kraft: { label: 'Kraft', c: '#cdb48d' }, dark: { label: 'Negro', c: '#161616' } };
const MB_FRAMES = { none: 'Sin marco', white: 'Marco blanco', torn: 'Borde rasgado', tape: 'Con cinta' };
const MB_PALETTE = ['#efeee8', '#282828', '#ba3f1e', '#cd711c', '#5b6b2e', '#2f4b6e', '#d9b48f', '#8a2f3c'];
const MB = { sid: null, ids: [], scale: 1, hist: [], fut: [], histSid: null, editing: null, drag: null, remote: new Set(),
  cam: null, cams: {}, space: false, touches: new Map(), pinch: null, abort: null,
  get sel() { return this.ids.length === 1 ? this.ids[0] : null; }, set sel(v) { this.ids = v ? [v] : []; } };

function mbBoard(sid) {
  P.canvas ||= {};
  if (!P.canvas[sid]) {
    const cv = { bg: 'paper', items: [] };
    // tableros de la versión anterior (cuadrícula de imágenes): se colocan en el tablero
    const old = P.boards?.[sid] || [];
    old.forEach((it, i) => cv.items.push({ id: uid(), type: 'img', img: it.img, x: 40 + (i % 5) * 310, y: 40 + Math.floor(i / 5) * 270, w: 290, h: 230, rot: 0, frame: 'white' }));
    if (old.length) delete P.boards[sid];
    P.canvas[sid] = cv;
  }
  return P.canvas[sid];
}
const mbCv = () => mbBoard(MB.sid);
const mbFind = id => mbCv().items.find(i => i.id === id);

/* bordes rasgados: polígono irregular, siempre igual para el mismo elemento */
function tornPts(id, n = 10, amp = 2.4) {
  let seed = [...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  const pts = [];
  for (let i = 0; i <= n; i++) pts.push([i / n * 100, rnd() * amp]);
  for (let i = 1; i <= n; i++) pts.push([100 - rnd() * amp, i / n * 100]);
  for (let i = n - 1; i >= 0; i--) pts.push([i / n * 100, 100 - rnd() * amp]);
  for (let i = n - 1; i >= 1; i--) pts.push([rnd() * amp, i / n * 100]);
  return pts;
}
const tornCss = id => `polygon(${tornPts(id).map(([x, y]) => x.toFixed(1) + '% ' + y.toFixed(1) + '%').join(',')})`;
function contrastOf(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return '#1b1b1b';
  const n = parseInt(m[1], 16), r = n >> 16 & 255, g = n >> 8 & 255, b = n & 255;
  return (.299 * r + .587 * g + .114 * b) / 255 > .58 ? '#1b1b1b' : '#ffffff';
}
const txStyle = it => { const f = MB_FONTS[it.font] || MB_FONTS.sans; return `font-family:${f.css};font-weight:${f.w};font-size:${it.size || 20}px;color:${it.color || '#1b1b1b'};text-align:${it.align || 'left'}`; };

function mbItemHTML(it) {
  const st = `left:${it.x}px;top:${it.y}px;width:${it.w}px;${it.type === 'text' ? '' : `height:${it.h}px;`}transform:rotate(${it.rot || 0}deg)`;
  let inner = '';
  if (it.type === 'img') inner = `<div class="mb-frame f-${it.frame || 'none'}"${it.frame === 'torn' ? ` style="clip-path:${tornCss(it.id)}"` : ''}><img data-img="${it.img}" alt="" draggable="false"></div>${it.frame === 'tape' ? '<i class="mb-tape"></i>' : ''}`;
  else if (it.type === 'slot') inner = `<div class="mb-slot"><b>+</b><span>${esc(it.text || 'Imagen')}</span><small>arrastra o haz doble clic</small></div>`;
  else if (it.type === 'color') inner = `<div class="mb-sw" style="background:${it.color};clip-path:${tornCss(it.id)}"></div>${it.label !== false ? `<span class="mb-hex" style="color:${contrastOf(it.color)}">${esc(it.color)}</span>` : ''}`;
  else if (it.type === 'note') inner = `<div class="mb-note"><div class="mb-tx" style="${txStyle(it)}">${esc(it.text)}</div></div>`;
  else if (it.type === 'link') inner = mbLinkHTML(it);
  else inner = `<div class="mb-tx" style="${txStyle(it)}">${esc(it.text)}</div>`;
  return `<div class="mb-item mb-${it.type}${MB.ids.includes(it.id) ? ' sel' : ''}" data-id="${it.id}" style="${st}">${inner}</div>`;
}
/* ---------- Tableros aparte de las escenas ----------
   La lista vive en el «tablero» interno _tableros (un elemento por tablero): así se sincroniza en vivo
   sin tablas nuevas y las versiones anteriores de la app no la tocan. */
const MB_REG = '_tableros';
const mbReg = () => (P.canvas?.[MB_REG]?.items || []).filter(b => b.type === 'board');
function mbPath(id) {
  const all = mbReg(), out = []; let b = all.find(x => x.id === id);
  while (b && out.length < 8) { out.unshift(b.name); b = all.find(x => x.id === b.parent); }
  return out.join(' › ');
}
function mbNames(scenes = getScenes()) {
  const m = new Map([['general', 'General']]);
  scenes.forEach(s => m.set(s.id, `${s.num}. ${s.heading}`));
  mbReg().forEach(b => m.set(b.id, mbPath(b.id)));
  return m;
}
function mbSideHTML(scenes) {
  const all = mbReg(), ro = bodyRO();
  const tree = (parent, depth) => all.filter(b => (all.some(x => x.id === b.parent) ? b.parent : '') === parent).map(b =>
    `<button class="sc mb-tb ${UI.sid === b.id ? 'on' : ''}" data-sid="${b.id}" style="padding-left:${10 + depth * 16}px"><b>${depth ? '└' : '▦'}</b><span>${esc(b.name)}</span><i>${P.canvas?.[b.id]?.items.filter(i => i.type !== 'conn').length || ''}</i></button>`
    + (UI.sid === b.id && !ro ? `<div class="mb-tbacts" style="padding-left:${26 + depth * 16}px"><button data-tb="sub">+ Subtablero</button><button data-tb="ren">Renombrar</button><button data-tb="del">Borrar</button></div>` : '')
    + tree(b.id, depth + 1)).join('');
  return sceneList(scenes, { general: true, right: x => P.canvas?.[x.id]?.items.length || '' })
    + `<details class="mb-boards" ${mbPrefs().closed ? '' : 'open'}><summary>Tableros <span>${all.length}</span></summary><div class="scene-list">${tree('', 0) || '<p class="muted pad">Vestuario, utilería, locaciones… aparte de las escenas.</p>'}
      ${ro ? '' : '<button class="btn sm mb-tbnew" data-tb="new">+ Nuevo tablero</button>'}</div></details>`;
}
function mbSide() { const a = $('.side'); if (a) { const st = a.scrollTop; a.innerHTML = mbSideHTML(getScenes()); a.scrollTop = st; } }
const MB_BOARD_TPLS = ['vestuario', 'utileria', 'locaciones', 'paleta', 'referencias', 'blanco'];
function mbBoardDialog(parent, rename) {
  const d = $('#dialog'), scenes = getScenes(), parentName = parent && mbPath(parent);
  const from = scenes.filter(s => P.canvas?.[s.id]?.items.length);
  d.innerHTML = `<div class="dialog"><h3>${rename ? 'Renombrar tablero' : parent ? 'Nuevo subtablero de «' + esc(parentName) + '»' : 'Nuevo tablero'}</h3>
    ${rename ? '' : `<label>Empezar con</label><select class="inp" id="tbTpl">${MB_BOARD_TPLS.map(k => `<option value="${k}" ${parent && k === 'blanco' ? 'selected' : ''}>${MB_TPLS[k].label}</option>`).join('')}
      ${from.length ? `<optgroup label="Copiar el tablero de una escena">${from.map(s => `<option value="sc:${s.id}">${s.num}. ${esc(s.heading)}</option>`).join('')}</optgroup>` : ''}</select>`}
    <label>Nombre</label><input class="inp" id="tbName" value="${esc(rename?.name || '')}" placeholder="${parent ? 'Ej.: nombre del personaje' : 'Ej.: Vestuario'}" maxlength="60">
    <div class="row"><button class="btn" data-x>Cancelar</button><button class="btn pri" data-ok>${rename ? 'Guardar' : 'Crear'}</button></div></div>`;
  d.hidden = false; setTimeout(() => $('#tbName')?.focus(), 30);
  const ok = () => {
    const typed = $('#tbName').value.trim();
    if (rename) { if (!typed) return toast('Escribe un nombre'); rename.name = typed; d.hidden = true; save(); renderMoodboard(); return; }
    const k = $('#tbTpl').value, sc = k.startsWith('sc:') && scenes.find(s => s.id === k.slice(3));
    const name = typed || (sc ? sc.loc : k === 'blanco' ? '' : MB_TPLS[k].label.split(' (')[0]);
    if (!name) return toast('Escribe un nombre');
    const id = 't' + uid(); P.canvas ||= {};
    (P.canvas[MB_REG] ||= { bg: 'paper', items: [] }).items.push({ id, type: 'board', name, parent: parent || '' });
    P.canvas[id] = { bg: sc ? P.canvas[sc.id].bg : 'paper', items: sc ? mbCloneSet(P.canvas[sc.id].items, 0, 0) : MB_TPLS[k].build(name.toUpperCase()) };
    d.hidden = true; UI.sid = id; renderMoodboard(); save();
  };
  d.onclick = e => { if (e.target === d || e.target.closest('[data-x]')) d.hidden = true; else if (e.target.closest('[data-ok]')) ok(); };
  $('#tbName').onkeydown = e => { if (e.key === 'Enter') ok(); };
}
function mbBoardAct(k) {
  if (bodyRO()) return roWarn();
  const b = mbReg().find(x => x.id === UI.sid);
  if (k === 'new') return mbBoardDialog('');
  if (!b) return;
  if (k === 'sub') return mbBoardDialog(b.id);
  if (k === 'ren') return mbBoardDialog('', b);
  const ids = [b.id]; for (let i = 0; i < ids.length; i++) mbReg().forEach(x => { if (x.parent === ids[i] && !ids.includes(x.id)) ids.push(x.id); });
  const n = ids.reduce((a, id) => a + (P.canvas[id]?.items.length || 0), 0);
  if (!confirm(`¿Borrar el tablero «${b.name}»${ids.length > 1 ? ` y sus ${ids.length - 1} subtableros` : ''}?${n ? ` Se borran ${n} elementos.` : ''} No se puede deshacer.`)) return;
  P.canvas[MB_REG].items = P.canvas[MB_REG].items.filter(x => !ids.includes(x.id));
  ids.forEach(id => delete P.canvas[id]);
  UI.sid = 'general'; renderMoodboard(); save();
}

/* ---------- Geometría ---------- */
const mbIsNode = it => it.type !== 'conn';
const mbNodes = (cv = mbCv()) => cv.items.filter(mbIsNode);
function mbBox(it, board = $('#mbBoard')) {
  const h = it.type === 'text' ? (board?.querySelector(`[data-id="${it.id}"]`)?.offsetHeight || it.h || 40) : it.h;
  const a = (it.rot || 0) * Math.PI / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
  const W = it.w * c + h * s, H = it.w * s + h * c;
  return { x: it.x + it.w / 2 - W / 2, y: it.y + h / 2 - H / 2, w: W, h: H };
}
function mbUnion(boxes) {
  const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
  return { x, y, w: Math.max(...boxes.map(b => b.x + b.w)) - x, h: Math.max(...boxes.map(b => b.y + b.h)) - y };
}
// zona que ocupa el tablero: la hoja de 1600×900 si todo cabe en ella; si no, lo que haya, con margen
function mbRegion(items, board) {
  const sheet = { x: 0, y: 0, w: MB_W, h: MB_H }, nodes = items.filter(mbIsNode); if (!nodes.length) return sheet;
  const u = mbUnion(nodes.map(i => mbBox(i, board)));
  if (u.x >= -24 && u.y >= -24 && u.x + u.w <= MB_W + 24 && u.y + u.h <= MB_H + 24) return sheet;
  return { x: Math.floor(u.x - 40), y: Math.floor(u.y - 40), w: Math.ceil(u.w + 80), h: Math.ceil(u.h + 80) };
}

/* ---------- Cámara: zoom y desplazamiento ---------- */
const MB_PREF = 'glanx.mbprefs', MB_GRID = 20;
const mbPrefs = () => { try { return { snap: true, ...JSON.parse(localStorage.getItem(MB_PREF)) }; } catch { return { snap: true }; } };
const mbPrefSet = (k, v) => { try { localStorage.setItem(MB_PREF, JSON.stringify({ ...mbPrefs(), [k]: v })); } catch { } };
function mbApply() {
  const board = $('#mbBoard'), c = MB.cam; if (!board || !c) return;
  MB.scale = c.s; MB.cams[P.id + MB.sid] = c;
  board.style.transform = `translate(${c.x}px,${c.y}px) scale(${c.s})`; board.style.setProperty('--inv', 1 / c.s);
  const pref = mbPrefs(), grid = $('#mbGrid');
  if (grid) { const g = MB_GRID * c.s * (c.s < .45 ? 5 : 1); grid.hidden = !pref.grid; grid.style.backgroundSize = `${g}px ${g}px`; grid.style.backgroundPosition = `${c.x - g / 2}px ${c.y - g / 2}px`; }
  const z = $('#mbZoomPct'); if (z) z.textContent = Math.round(c.s * 100) + ' %';
  mbRulers(pref.rulers);
}
function mbZoom(s, cx, cy) {
  const r = $('#mbStage').getBoundingClientRect(), c = MB.cam;
  const px = cx == null ? r.width / 2 : cx - r.left, py = cy == null ? r.height / 2 : cy - r.top;
  s = Math.max(.05, Math.min(6, s));
  MB.cam = { x: px - (px - c.x) * s / c.s, y: py - (py - c.y) * s / c.s, s }; mbApply();
}
function mbFit() {
  const st = $('#mbStage'); if (!st) return;
  const W = st.clientWidth || 900, H = st.clientHeight || 520, r = mbRegion(mbCv().items, $('#mbBoard'));
  const s = Math.max(.05, Math.min(2, (W - 32) / r.w, (H - 32) / r.h));
  MB.cam = { s, x: (W - r.w * s) / 2 - r.x * s, y: (H - r.h * s) / 2 - r.y * s }; mbApply();
}
window.addEventListener('resize', () => { if ($('#mbBoard')) mbApply(); });
function mbRulers(on) {
  const h = $('#mbRulerH'), v = $('#mbRulerV'), st = $('#mbStage'); if (!h || !v || !st) return;
  h.hidden = v.hidden = !on; if (!on) return;
  const c = MB.cam, step = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find(x => x * c.s >= 56) || 10000;
  for (const [cv, horiz] of [[h, true], [v, false]]) {
    const len = horiz ? st.clientWidth : st.clientHeight, dpr = window.devicePixelRatio || 1;
    cv.width = (horiz ? len : 18) * dpr; cv.height = (horiz ? 18 : len) * dpr;
    cv.style.width = (horiz ? len : 18) + 'px'; cv.style.height = (horiz ? 18 : len) + 'px';
    const g = cv.getContext('2d'); if (!g) continue; g.scale(dpr, dpr);
    g.fillStyle = '#1b1c22'; g.fillRect(0, 0, horiz ? len : 18, horiz ? 18 : len);
    g.strokeStyle = '#6b6d78'; g.fillStyle = '#b6b8c2'; g.font = '9px Inter, sans-serif'; g.textBaseline = 'top';
    const off = horiz ? c.x : c.y, sub = step / 5;
    g.beginPath();
    for (let u = Math.floor(-off / c.s / sub) * sub; u * c.s + off <= len; u += sub) {
      const p = Math.round(u * c.s + off) + .5, major = Math.abs(u / step - Math.round(u / step)) < 1e-6, l = major ? 12 : 5;
      if (horiz) { g.moveTo(p, 18); g.lineTo(p, 18 - l); if (major) g.fillText(String(Math.round(u)), p + 3, 2); }
      else { g.moveTo(18, p); g.lineTo(18 - l, p); if (major) { g.save(); g.translate(2, p - 3); g.rotate(-Math.PI / 2); g.fillText(String(Math.round(u)), 0, 0); g.restore(); } }
    }
    g.stroke();
  }
}

/* ---------- Selección y grupos ---------- */
const mbSelItems = () => MB.ids.map(mbFind).filter(Boolean);
// un clic en un elemento de un grupo selecciona el grupo entero
function mbExpand(ids) {
  const items = mbCv().items, gs = new Set(ids.map(id => mbFind(id)?.g).filter(Boolean));
  return [...new Set([...ids, ...items.filter(i => i.g && gs.has(i.g)).map(i => i.id)])];
}
function mbSetSel(ids, quiet) {
  MB.ids = ids;
  $$('#mbBoard .mb-item').forEach(el => el.classList.toggle('sel', ids.includes(el.dataset.id)));
  if (!quiet) mbCtx();
  mbSyncSel(); mbDrawConns();
}
// copia un conjunto de elementos con ids, grupos y flechas nuevos
function mbCloneSet(items, dx, dy) {
  const ids = {}, gs = {};
  items.forEach(i => ids[i.id] = uid());
  return items.filter(i => i.type !== 'conn' || (ids[i.from] && ids[i.to])).map(i => {
    const n = { ...JSON.parse(JSON.stringify(mbClean(i))), id: ids[i.id] }; delete n.z;
    if (n.type === 'conn') { n.from = ids[n.from]; n.to = ids[n.to]; } else { n.x += dx; n.y += dy; }
    if (n.g) n.g = gs[n.g] ||= uid();
    return n;
  });
}
// los elegidos más las flechas que los unen entre sí
function mbWithConns(ids) {
  const set = new Set(ids);
  return mbCv().items.filter(i => set.has(i.id) || (i.type === 'conn' && set.has(i.from) && set.has(i.to)));
}
function mbDelete(ids) {
  const set = new Set(ids), cv = mbCv(); if (!set.size) return;
  mbHist(); cv.items = cv.items.filter(i => !set.has(i.id) && !(i.type === 'conn' && (set.has(i.from) || set.has(i.to))));
  MB.ids = []; save(); mbDraw();
}
function mbDuplicate() {
  const src = mbWithConns(MB.ids).filter(mbIsNode); if (!src.length) return;
  const made = mbCloneSet(mbWithConns(MB.ids), 24, 24);
  mbHist(); mbCv().items.push(...made); MB.ids = made.filter(mbIsNode).map(i => i.id); save(); mbDraw();
}
function mbOrder(front) {
  const items = mbCv().items, sel = items.filter(i => MB.ids.includes(i.id)); if (!sel.length) return;
  mbHist(); mbZ(items);
  const rest = items.filter(i => !MB.ids.includes(i.id)), zs = rest.map(i => i.z);
  let z = rest.length ? (front ? Math.max(...zs) + 1 : Math.min(...zs) - sel.length) : 0;
  sel.forEach(i => i.z = z++);
  mbCv().items = items.sort(byZ); save(); mbDraw();
}
function mbGroup(on) {
  const sel = mbSelItems().filter(mbIsNode); if (on && sel.length < 2) return toast('Selecciona dos o más elementos para agrupar');
  if (!on && !sel.some(i => i.g)) return;
  mbHist(); const g = uid(); sel.forEach(i => { if (on) i.g = g; else delete i.g; }); save(); mbDraw();
  toast(on ? 'Agrupado: se mueven juntos (Alt+clic elige uno solo)' : 'Desagrupado');
}
// alinear y distribuir: cada grupo cuenta como una sola pieza
function mbUnits() {
  const m = new Map();
  mbSelItems().filter(mbIsNode).forEach(i => { const k = i.g || i.id; if (!m.has(k)) m.set(k, []); m.get(k).push(i); });
  return [...m.values()].map(items => ({ items, box: mbUnion(items.map(i => mbBox(i))) }));
}
function mbAlign(how) {
  const U = mbUnits(); if (U.length < 2) return toast('Selecciona dos o más elementos');
  const all = mbUnion(U.map(u => u.box)); mbHist();
  const shift = (u, dx, dy) => u.items.forEach(i => { i.x = Math.round(i.x + dx); i.y = Math.round(i.y + dy); });
  if (how === 'dh' || how === 'dv') {
    if (U.length < 3) { MB.hist.pop(); return toast('Para distribuir hacen falta tres o más'); }
    const [p, d] = how === 'dh' ? ['x', 'w'] : ['y', 'h'];
    U.sort((a, b) => (a.box[p] + a.box[d] / 2) - (b.box[p] + b.box[d] / 2));
    const gap = (all[d] - U.reduce((a, u) => a + u.box[d], 0)) / (U.length - 1);
    let at = all[p];
    U.forEach(u => { shift(u, p === 'x' ? at - u.box.x : 0, p === 'y' ? at - u.box.y : 0); at += u.box[d] + gap; });
  } else U.forEach(u => {
    const b = u.box;
    shift(u, how === 'l' ? all.x - b.x : how === 'ch' ? all.x + all.w / 2 - (b.x + b.w / 2) : how === 'r' ? all.x + all.w - (b.x + b.w) : 0,
      how === 't' ? all.y - b.y : how === 'cv' ? all.y + all.h / 2 - (b.y + b.h / 2) : how === 'b' ? all.y + all.h - (b.y + b.h) : 0);
  });
  save(); mbDraw();
}

/* ---------- Imán y guías ---------- */
// busca el borde o centro más cercano; devuelve cuánto hay que correr y dónde dibujar la guía
function mbSnapAxis(points, targets, lim) {
  let best = null;
  for (const p of points) for (const t of targets) { const d = t - p; if (Math.abs(d) <= lim && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: t }; }
  return best;
}
function mbGuides(list) {
  const board = $('#mbBoard'); if (!board) return;
  board.querySelectorAll('.mb-guide').forEach(n => n.remove());
  for (const g of list) {
    const n = document.createElement('i'); n.className = 'mb-guide ' + (g.x != null ? 'v' : 'h');
    if (g.x != null) n.style.left = g.x + 'px'; else n.style.top = g.y + 'px';
    board.appendChild(n);
  }
}

/* ---------- Flechas que siguen a los elementos ---------- */
function mbConnGeom(c, boxOf) {
  const a = boxOf(c.from), b = boxOf(c.to); if (!a || !b) return null;
  const ac = { x: a.x + a.w / 2, y: a.y + a.h / 2 }, bc = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const horiz = Math.abs(bc.x - ac.x) / (a.w + b.w) >= Math.abs(bc.y - ac.y) / (a.h + b.h), gap = 8;
  let p0, p1, c0, c1;
  if (c.curve !== false) {
    const dir = horiz ? Math.sign(bc.x - ac.x) || 1 : Math.sign(bc.y - ac.y) || 1;
    p0 = horiz ? { x: ac.x + dir * (a.w / 2 + gap), y: ac.y } : { x: ac.x, y: ac.y + dir * (a.h / 2 + gap) };
    p1 = horiz ? { x: bc.x - dir * (b.w / 2 + gap), y: bc.y } : { x: bc.x, y: bc.y - dir * (b.h / 2 + gap) };
    const k = Math.max(30, Math.abs(horiz ? p1.x - p0.x : p1.y - p0.y) / 2) * dir;
    c0 = horiz ? { x: p0.x + k, y: p0.y } : { x: p0.x, y: p0.y + k };
    c1 = horiz ? { x: p1.x - k, y: p1.y } : { x: p1.x, y: p1.y - k };
  } else {
    const edge = (box, from, to) => { const dx = to.x - from.x, dy = to.y - from.y, t = Math.min((box.w / 2 + gap) / (Math.abs(dx) || 1e-9), (box.h / 2 + gap) / (Math.abs(dy) || 1e-9), .5); return { x: from.x + dx * t, y: from.y + dy * t }; };
    p0 = edge(a, ac, bc); p1 = edge(b, bc, ac); c0 = p1; c1 = p0;
  }
  const head = (tip, from) => { const an = Math.atan2(tip.y - from.y, tip.x - from.x); return [tip, ...[2.7, -2.7].map(d => ({ x: tip.x + Math.cos(an + d) * 15, y: tip.y + Math.sin(an + d) * 15 }))]; };
  const heads = c.arrows === 'none' ? [] : c.arrows === 'both' ? [head(p1, c1), head(p0, c0)] : [head(p1, c1)];
  return { p0, p1, c0, c1, heads };
}
const mbConnColor = (c, bg) => c.color || (bg === 'dark' ? '#e8e8e8' : '#3a3a3a');
function mbDrawConns() {
  const svg = $('#mbConns'); if (!svg) return;
  const cv = mbCv(), board = $('#mbBoard'), boxOf = id => { const i = mbFind(id); return i && mbIsNode(i) ? mbBox(i, board) : null; };
  const f = n => Math.round(n * 10) / 10;
  svg.innerHTML = cv.items.filter(i => i.type === 'conn').map(c => {
    const g = mbConnGeom(c, boxOf); if (!g) return '';
    const d = c.curve !== false ? `M${f(g.p0.x)} ${f(g.p0.y)}C${f(g.c0.x)} ${f(g.c0.y)} ${f(g.c1.x)} ${f(g.c1.y)} ${f(g.p1.x)} ${f(g.p1.y)}` : `M${f(g.p0.x)} ${f(g.p0.y)}L${f(g.p1.x)} ${f(g.p1.y)}`;
    const col = esc(mbConnColor(c, cv.bg));
    return `<g class="mb-conn${MB.ids.includes(c.id) ? ' sel' : ''}" data-conn="${c.id}"><path class="hit" d="${d}"/><path class="ln" d="${d}" stroke="${col}"${c.dash ? ' stroke-dasharray="10 8"' : ''}/>${g.heads.map(h => `<polygon fill="${col}" points="${h.map(p => f(p.x) + ',' + f(p.y)).join(' ')}"/>`).join('')}</g>`;
  }).join('');
}
function mbConnect(from, to) {
  if (!from || !to || from === to) return;
  const items = mbCv().items;
  const have = items.find(c => c.type === 'conn' && ((c.from === from && c.to === to) || (c.from === to && c.to === from)));
  if (have) { mbSetSel([have.id]); return toast('Ya estaban conectados'); }
  const c = { id: uid(), type: 'conn', from, to, x: 0, y: 0, w: 0, h: 0, rot: 0 };
  mbHist(); items.push(c); MB.ids = [c.id]; save(); mbDraw();
}

/* ---------- Dibujo y selección en pantalla ---------- */
function mbDraw() {
  const board = $('#mbBoard'); if (!board) return;
  const cv = mbCv();
  MB.ids = MB.ids.filter(id => mbFind(id));
  mbSetBg(cv.bg);
  board.innerHTML = mbNodes(cv).map(mbItemHTML).join('') + (cv.items.length ? '' : `<div class="mb-empty"><b>Tablero en blanco</b><span>Elige una plantilla arriba o añade imágenes, títulos, colores, notas y enlaces.</span></div>`)
    + `<svg id="mbConns" class="mb-conns" width="1" height="1"></svg><div id="mbSel" class="mb-sel" hidden><i class="mb-h mb-rs" data-h="rs" title="Tamaño (Mayús: libre)"></i><i class="mb-h mb-rt" data-h="rt" title="Girar"></i><i class="mb-h mb-ln" data-h="ln" title="Arrastra hasta otro elemento para conectarlos">↗</i></div>`;
  hydrate(board); mbCtx(); mbSyncSel(); mbDrawConns();
}
function mbSetBg(bg) { const st = $('#mbStage'); if (st) { st.className = st.className.replace(/\bbg-\w+/g, '').trim() + ' bg-' + (bg || 'paper'); } }
function mbPlace(el, it) {
  el.style.left = it.x + 'px'; el.style.top = it.y + 'px'; el.style.width = it.w + 'px';
  if (it.type !== 'text') el.style.height = it.h + 'px';
  el.style.transform = `rotate(${it.rot || 0}deg)`;
  mbSyncSel(); mbDrawConns();
}
/* marco de selección con tiradores, siempre por encima de todo */
function mbSyncSel() {
  const box = $('#mbSel'); if (!box) return;
  mbPeersDraw(); mbPresence();
  const sel = mbSelItems().filter(mbIsNode);
  const it = sel.length === 1 && MB.ids.length === 1 ? sel[0] : null;
  const el = it && $(`#mbBoard [data-id="${it.id}"]`);
  box.classList.toggle('multi', sel.length > 1);
  if (sel.length > 1) {
    const u = mbUnion(sel.map(i => mbBox(i)));
    box.hidden = false; Object.assign(box.style, { left: u.x + 'px', top: u.y + 'px', width: u.w + 'px', height: u.h + 'px', transform: 'none' }); return;
  }
  if (!el) { box.hidden = true; return; }
  box.hidden = false;
  box.style.left = it.x + 'px'; box.style.top = it.y + 'px'; box.style.width = it.w + 'px';
  box.style.height = (it.type === 'text' ? el.offsetHeight : it.h) + 'px';
  box.style.transform = `rotate(${it.rot || 0}deg)`;
  box.classList.toggle('editing', MB.editing === it.id);
}
function mbPoint(e) { const r = $('#mbBoard').getBoundingClientRect(); return { x: (e.clientX - r.left) / MB.scale, y: (e.clientY - r.top) / MB.scale }; }
function mbCenterPoint() { const r = $('#mbStage').getBoundingClientRect(); return mbPoint({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }); }

/* ---------- Barra para varios elementos o una flecha ---------- */
function mbCtxExtra(box) {
  const sel = mbSelItems();
  if (sel.length === 1 && sel[0].type === 'conn') {
    const c = sel[0];
    box.innerHTML = `<b class="mb-kind">Flecha</b><input type="color" data-ctx="color" value="${c.color || mbConnColor(c, mbCv().bg)}" title="Color">
      <select class="inp mb-inl" data-ctx="curve"><option value="1" ${c.curve !== false ? 'selected' : ''}>Curva</option><option value="" ${c.curve === false ? 'selected' : ''}>Recta</option></select>
      <select class="inp mb-inl" data-ctx="arrows">${[['end', 'Una punta'], ['both', 'Dos puntas'], ['none', 'Sin puntas']].map(([k, l]) => `<option value="${k}" ${(c.arrows || 'end') === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <label class="muted"><input type="checkbox" data-ctx="dash" ${c.dash ? 'checked' : ''}> punteada</label><button class="btn sm" data-ctxb="flip">Invertir</button>
      <span class="spacer"></span><button class="btn sm danger" data-ctxb="del" title="Supr">Borrar</button>`;
    return true;
  }
  if (sel.length < 2) return false;
  const grouped = sel.some(i => i.g);
  const al = [['l', '⇤', 'Alinear a la izquierda'], ['ch', '↔', 'Centrar en horizontal'], ['r', '⇥', 'Alinear a la derecha'], ['t', '⤒', 'Alinear arriba'], ['cv', '↕', 'Centrar en vertical'], ['b', '⤓', 'Alinear abajo']];
  box.innerHTML = `<b class="mb-kind">${sel.length} elementos</b><span class="muted">Alinear</span><span class="mb-seg">${al.map(([k, i, t]) => `<button class="btn sm" data-ctxb="al" data-v="${k}" title="${t}">${i}</button>`).join('')}</span>
    <button class="btn sm" data-ctxb="al" data-v="dh" title="Mismo espacio en horizontal">Distribuir ↔</button><button class="btn sm" data-ctxb="al" data-v="dv" title="Mismo espacio en vertical">Distribuir ↕</button>
    <button class="btn sm pri" data-ctxb="group" title="Ctrl+G">Agrupar</button>${grouped ? '<button class="btn sm" data-ctxb="ungroup" title="Ctrl+Mayús+G">Desagrupar</button>' : ''}
    ${sel.length === 2 ? '<button class="btn sm" data-ctxb="link2" title="Flecha del primero al segundo">Conectar</button>' : ''}
    <span class="spacer"></span><button class="btn sm" data-ctxb="copy">Copiar</button><button class="btn sm" data-ctxb="cut">Cortar</button><button class="btn sm" data-ctxb="dup" title="Ctrl+D">Duplicar</button><button class="btn sm" data-ctxb="front">Al frente</button><button class="btn sm" data-ctxb="back">Atrás</button><button class="btn sm danger" data-ctxb="del" title="Supr">Borrar</button>`;
  return true;
}

/* ---------- Ratón, dedos y rueda sobre el lienzo ---------- */
function mbDragWindow(onMove, onUp) {
  const up = e => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); MB.abort = null; onUp(e); };
  window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
  MB.abort = () => up({ type: 'pointercancel' });
}
function mbPan(e, onTap) {
  const o = { ...MB.cam }, sx = e.clientX, sy = e.clientY, id = e.pointerId; let moved = false;
  $('#mbStage').classList.add('panning');
  mbDragWindow(ev => {
    if (ev.pointerId !== id) return;
    if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return; moved = true;
    MB.cam = { s: o.s, x: o.x + ev.clientX - sx, y: o.y + ev.clientY - sy }; mbApply();
  }, ev => { $('#mbStage')?.classList.remove('panning'); if (!moved && ev.type === 'pointerup') onTap?.(); });
}
function mbBand(e) {
  const a = mbPoint(e), base = e.shiftKey || e.ctrlKey || e.metaKey ? [...MB.ids] : [];
  const band = document.createElement('div'); band.className = 'mb-band';
  mbSetSel(base);
  mbDragWindow(ev => {
    const b = mbPoint(ev), r = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
    if (!band.isConnected) $('#mbBoard').appendChild(band);
    Object.assign(band.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
    const hit = mbNodes().filter(i => { const q = mbBox(i); return q.x < r.x + r.w && q.x + q.w > r.x && q.y < r.y + r.h && q.y + q.h > r.y; }).map(i => i.id);
    mbSetSel([...new Set([...base, ...mbExpand(hit)])], true);
  }, () => { band.remove(); mbCtx(); });
}
function mbMoveDrag(e, it) {
  const ids = MB.ids.filter(id => { const x = mbFind(id); return x && mbIsNode(x); });
  const orig = new Map(ids.map(id => { const x = mbFind(id); return [id, { x: x.x, y: x.y }]; }));
  const sx = e.clientX, sy = e.clientY, s = MB.scale; let moved = false, start, targets;
  mbDragWindow(ev => {
    let dx = (ev.clientX - sx) / s, dy = (ev.clientY - sy) / s;
    if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
    if (!moved) {
      mbHist(); moved = true; MB.drag = it.id;
      start = mbUnion(ids.map(id => mbBox(mbFind(id))));
      const others = mbNodes().filter(x => !orig.has(x.id)).map(x => mbBox(x));
      targets = { x: others.flatMap(b => [b.x, b.x + b.w / 2, b.x + b.w]), y: others.flatMap(b => [b.y, b.y + b.h / 2, b.y + b.h]) };
    }
    const pref = mbPrefs(), guides = [];
    if (pref.snap && !ev.altKey) {
      const x = start.x + dx, y = start.y + dy;
      const gx = mbSnapAxis([x, x + start.w / 2, x + start.w], targets.x, 7 / s), gy = mbSnapAxis([y, y + start.h / 2, y + start.h], targets.y, 7 / s);
      if (gx) { dx += gx.d; guides.push({ x: gx.at }); } else if (pref.grid) dx += Math.round(x / MB_GRID) * MB_GRID - x;
      if (gy) { dy += gy.d; guides.push({ y: gy.at }); } else if (pref.grid) dy += Math.round(y / MB_GRID) * MB_GRID - y;
    }
    const moving = [];
    for (const [id, o] of orig) {
      const x = mbFind(id); if (!x) continue;
      x.x = Math.round(o.x + dx); x.y = Math.round(o.y + dy); moving.push(x);
      const el = $(`#mbBoard .mb-item[data-id="${id}"]`); if (el) { el.style.left = x.x + 'px'; el.style.top = x.y + 'px'; }
    }
    mbSyncSel(); mbDrawConns(); mbGuides(guides); mbSendMove(moving);
  }, () => { MB.drag = null; mbGuides([]); if (moved) save(); });
}
function mbHandleDrag(e, h) {
  const it = mbFind(MB.sel), el = it && $(`#mbBoard .mb-item[data-id="${it.id}"]`); if (!el) return;
  if (h === 'ln') {
    const from = mbBox(it), line = document.createElementNS('http://www.w3.org/2000/svg', 'line'); line.setAttribute('class', 'tmp');
    mbDragWindow(ev => {
      const p = mbPoint(ev); if (!line.isConnected) $('#mbConns').appendChild(line);
      for (const [k, v] of [['x1', from.x + from.w / 2], ['y1', from.y + from.h / 2], ['x2', p.x], ['y2', p.y]]) line.setAttribute(k, v);
    }, ev => {
      line.remove(); if (ev.type !== 'pointerup') return;
      const to = document.elementsFromPoint(ev.clientX, ev.clientY).map(n => n.closest?.('.mb-item')).find(n => n && n.dataset.id !== it.id);
      if (to) mbConnect(it.id, to.dataset.id);
    });
    return;
  }
  const s = MB.scale, sx = e.clientX, sy = e.clientY, o = { w: it.w, h: it.h || el.offsetHeight, rot: it.rot || 0 };
  const rc = el.getBoundingClientRect(), cx = rc.left + rc.width / 2, cy = rc.top + rc.height / 2, ratio = o.h / o.w;
  const targets = mbNodes().filter(x => x.id !== it.id).map(x => mbBox(x)).flatMap(b => [b.x, b.x + b.w]);
  let moved = false;
  mbDragWindow(ev => {
    const dx = (ev.clientX - sx) / s, dy = (ev.clientY - sy) / s;
    if (!moved && Math.hypot(dx, dy) * s < 3) return;
    if (!moved) { mbHist(); moved = true; MB.drag = it.id; }
    if (h === 'rs') {
      const a = o.rot * Math.PI / 180, lx = dx * Math.cos(a) + dy * Math.sin(a), ly = -dx * Math.sin(a) + dy * Math.cos(a);
      let w = o.w + lx; const guides = [], pref = mbPrefs();
      if (pref.snap && !ev.altKey && !o.rot) { const g = mbSnapAxis([it.x + w], targets, 7 / s); if (g) { w += g.d; guides.push({ x: g.at }); } else if (pref.grid) w = Math.round((it.x + w) / MB_GRID) * MB_GRID - it.x; }
      it.w = Math.max(30, Math.round(w));
      if (it.type !== 'text') it.h = (it.type === 'img') !== ev.shiftKey ? Math.round(it.w * ratio) : Math.max(24, Math.round(o.h + ly));
      mbGuides(guides);
    } else {
      let ang = Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180 / Math.PI + 90;
      if (ang > 180) ang -= 360;
      if (Math.abs(ang) < 3) ang = 0;
      it.rot = Math.round(ang * 10) / 10;
    }
    mbPlace(el, it); mbSendMove([it]);
  }, () => { MB.drag = null; mbGuides([]); if (moved) save(); });
}
function mbPointerDown(e) {
  if (e.button === 2) return;
  if (MB.space || e.button === 1 || bodyRO()) { e.preventDefault(); mbStopEdit(); return mbPan(e); }
  const h = e.target.closest('.mb-h')?.dataset.h;
  const el = e.target.closest('.mb-item');
  if (!h && el && MB.editing === el.dataset.id) return;
  mbStopEdit(); e.preventDefault();
  if (document.activeElement?.matches?.('input,select,textarea')) document.activeElement.blur(); // si no, Supr borraría en la caja y no en el tablero
  if (h) return mbHandleDrag(e, h);
  const add = e.shiftKey || e.ctrlKey || e.metaKey;
  const conn = e.target.closest('[data-conn]');
  if (conn) return mbSetSel([conn.dataset.conn]);
  if (!el) { if (e.pointerType === 'touch') return mbPan(e, () => mbSetSel([])); return mbBand(e); }
  const it = mbFind(el.dataset.id); if (!it) return;
  const group = e.altKey ? [it.id] : mbExpand([it.id]);
  if (add) { const on = MB.ids.includes(it.id); mbSetSel(on ? MB.ids.filter(i => !group.includes(i)) : [...new Set([...MB.ids.filter(i => mbIsNode(mbFind(i) || {})), ...group])]); if (on) return; }
  else if (e.altKey || !MB.ids.includes(it.id)) mbSetSel(group);
  mbMoveDrag(e, it);
}
function mbBindCanvas(stage) {
  stage.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') return mbPointerDown(e);
    MB.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (MB.touches.size === 1) return mbPointerDown(e);
    if (MB.touches.size === 2) { MB.abort?.(); const [a, b] = [...MB.touches.values()]; MB.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
  });
  stage.addEventListener('pointermove', e => {
    if (mbLive()) mbSendCur(mbPoint(e));
    if (!MB.touches.has(e.pointerId)) return;
    MB.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (MB.touches.size !== 2 || !MB.pinch) return;
    const [a, b] = [...MB.touches.values()], d = Math.hypot(a.x - b.x, a.y - b.y) || 1, x = (a.x + b.x) / 2, y = (a.y + b.y) / 2, p = MB.pinch;
    mbZoom(MB.cam.s * d / p.d, x, y); MB.cam = { ...MB.cam, x: MB.cam.x + x - p.x, y: MB.cam.y + y - p.y }; mbApply();
    MB.pinch = { d, x, y };
  });
  const lift = e => { MB.touches.delete(e.pointerId); if (MB.touches.size < 2) MB.pinch = null; };
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(t => stage.addEventListener(t, lift));
  stage.addEventListener('pointerleave', () => { if (mbLive()) mbSendCur(null); });
  // rueda: mover; Ctrl + rueda (o pellizco en el panel táctil): acercar al cursor
  stage.addEventListener('wheel', e => {
    e.preventDefault();
    const k = e.deltaMode === 1 ? 32 : 1, dx = e.deltaX * k, dy = e.deltaY * k;
    if (e.ctrlKey || e.metaKey) return mbZoom(MB.cam.s * Math.exp(-Math.max(-60, Math.min(60, dy)) * .004), e.clientX, e.clientY);
    MB.cam = { s: MB.cam.s, x: MB.cam.x - (e.shiftKey && !dx ? dy : dx), y: MB.cam.y - (e.shiftKey && !dx ? 0 : dy) }; mbApply();
  }, { passive: false });
}
function mbSpace(on) { MB.space = on; $('#mbStage')?.classList.toggle('pan', on); }
document.addEventListener('keyup', e => { if (e.key === ' ' && MB.space) { e.preventDefault(); mbSpace(false); } });
window.addEventListener('blur', () => mbSpace(false));

/* ---------- Plantillas ---------- */
const mbT = (text, x, y, w, o = {}) => ({ id: uid(), type: 'text', text, x, y, w, h: 40, rot: o.rot || 0, font: o.font || 'sans', size: o.size || 18, color: o.color || '#3a3a3a', align: o.align || 'left' });
const mbH = (text, x, y, w = 420, o = {}) => mbT(text, x, y, w, { font: 'marker', size: 38, color: '#1b1b1b', ...o });
// título de la plantilla: cabe en una línea (el marcador ocupa ~0,62 del tamaño por letra)
const mbTitle = (t, def, x = 340, w = 920) => mbH(t || def, x, 30, w, { size: Math.max(26, Math.min(50, Math.floor(w / (Math.max(8, (t || def).length) * .62)))), align: 'center' });
const mbS = (x, y, w, h, rot = 0, text = 'Imagen', frame = 'white') => ({ id: uid(), type: 'slot', x, y, w, h, rot, text, frame });
const mbC = (color, x, y, w, h, rot = 0) => ({ id: uid(), type: 'color', color, x, y, w, h, rot, label: true });
const mbN = (text, x, y, w = 240, h = 170, rot = 0) => ({ id: uid(), type: 'note', text, x, y, w, h, rot, font: 'hand', size: 28, color: '#2a2a2a' });
const MB_TPLS = {
  visual: { label: 'Moodboard visual (collage)', build: t => [
    mbTitle(t, 'MI MOODBOARD VISUAL'),
    mbH('FOTOS', 60, 110), mbT('retratos en b/n · luz natural · larga exposición', 60, 160, 440),
    mbS(50, 205, 230, 265, -2, 'Foto'), mbS(300, 215, 210, 245, 3, 'Foto'),
    mbH('COLORES', 600, 110), mbT('blanco, negro, cálidos, verde', 600, 160, 400),
    mbC('#efeee8', 590, 215, 170, 130, -3), mbC('#282828', 740, 205, 150, 150, 2), mbC('#ba3f1e', 870, 240, 150, 140, -2), mbC('#cd711c', 610, 335, 170, 120, 2), mbC('#5b6b2e', 790, 345, 170, 115, -1),
    mbH('ELEMENTOS', 1100, 110), mbT('recortes, garabatos, objetos', 1100, 160, 420),
    mbS(1100, 205, 220, 210, -3, 'Recorte', 'none'), mbS(1340, 225, 210, 225, 2, 'Garabato', 'none'),
    mbH('TIPOGRAFÍA', 60, 500), mbT('manuscrita · sans limpia · máquina', 60, 550, 440),
    mbT('se siente escrito a mano', 60, 598, 250, { font: 'hand', size: 34, rot: -2, color: '#1b1b1b' }),
    mbT('Menos es más.\nCuenta una sola cosa.', 60, 705, 270, { font: 'sansb', size: 30, color: '#111' }),
    mbT('INT. CASA - NOCHE', 330, 610, 210, { font: 'type', size: 20, color: '#1b1b1b' }),
    mbS(335, 665, 180, 190, 2, 'Muestra'),
    mbH('TEXTURA', 600, 500), mbT('grano, película, papel', 600, 550, 400),
    mbS(590, 600, 210, 255, -2, 'Textura', 'torn'), mbS(820, 620, 220, 235, 3, 'Textura', 'tape'),
    mbH('GRÁFICOS', 1100, 500), mbT('storytelling, mixed media', 1100, 550, 420),
    mbS(1095, 600, 200, 150, -2, 'Gráfico'), mbS(1320, 590, 230, 175, 2, 'Gráfico'), mbS(1180, 762, 250, 118, -1, 'Gráfico')
  ] },
  escena: { label: 'Escena (luz, color, encuadre…)', build: t => [
    mbTitle(t, 'ESCENA'),
    mbH('LUZ', 60, 110), mbT('dura o suave · de dónde viene · hora del día', 60, 160, 440),
    mbS(50, 205, 235, 255, -2, 'Luz'), mbS(305, 220, 205, 235, 2, 'Luz'),
    mbH('COLOR', 600, 110), mbT('paleta de la escena', 600, 160, 400),
    mbC('#1f2a36', 590, 215, 180, 140, -2), mbC('#c98b4a', 760, 205, 160, 150, 2), mbC('#6f7f6a', 610, 340, 170, 115, 1), mbC('#e9e1d3', 800, 345, 160, 115, -2),
    mbH('ENCUADRE', 1100, 110), mbT('planos clave · lentes · movimiento', 1100, 160, 440),
    mbS(1095, 205, 255, 170, -1, 'Plano 1'), mbS(1330, 265, 225, 165, 2, 'Plano 2'),
    mbH('LOCACIÓN', 60, 500), mbT('dónde se graba · cómo se ve', 60, 550, 440),
    mbS(50, 600, 255, 250, -2, 'Locación'), mbS(320, 620, 195, 225, 3, 'Locación'),
    mbH('VESTUARIO Y ARTE', 600, 500, 460), mbT('ropa · objetos · utilería', 600, 550, 420),
    mbS(590, 600, 200, 250, -2, 'Vestuario'), mbS(810, 615, 220, 230, 2, 'Objeto', 'tape'),
    mbH('REFERENCIAS', 1100, 500), mbT('películas, fotogramas, publicidad', 1100, 550, 440),
    mbS(1095, 600, 240, 150, -2, 'Película'), mbS(1350, 595, 200, 170, 2, 'Película'),
    mbN('¿Qué tiene que sentir quien la vea?', 1160, 765, 280, 115, -1)
  ] },
  personaje: { label: 'Personaje (casting, vestuario…)', build: t => [
    mbTitle(t, 'PERSONAJE'),
    mbH('ROSTRO / CASTING', 60, 110, 470), mbT('edad · rasgos · referencias de actores', 60, 160, 440),
    mbS(50, 205, 225, 270, -2, 'Rostro'), mbS(295, 215, 215, 255, 3, 'Rostro'),
    mbH('PALETA', 600, 110), mbT('colores que lo definen', 600, 160, 400),
    mbC('#2b2b2b', 590, 215, 175, 135, -2), mbC('#8a2f3c', 745, 205, 155, 150, 2), mbC('#d9b48f', 615, 340, 170, 115, 1), mbC('#2f4b6e', 800, 345, 160, 115, -2),
    mbH('VESTUARIO', 1100, 110), mbT('prendas · texturas · desgaste', 1100, 160, 440),
    mbS(1095, 205, 215, 265, -2, 'Vestuario'), mbS(1330, 220, 215, 250, 2, 'Vestuario'),
    mbH('ACTITUD', 60, 500), mbT('cómo se mueve, cómo habla', 60, 550, 440),
    mbN('Lo que quiere:\n\nLo que teme:', 60, 600, 250, 240, -2), mbS(330, 620, 185, 220, 2, 'Gesto'),
    mbH('ACCESORIOS', 600, 500), mbT('objetos que siempre lleva', 600, 550, 420),
    mbS(590, 600, 205, 240, -2, 'Objeto', 'torn'), mbS(815, 620, 215, 215, 3, 'Objeto', 'tape'),
    mbH('REFERENCIAS', 1100, 500), mbT('personajes parecidos en cine o series', 1100, 550, 440),
    mbS(1095, 600, 235, 160, -2, 'Referencia'), mbS(1345, 595, 205, 175, 2, 'Referencia'), mbS(1170, 770, 240, 110, -1, 'Referencia')
  ] },
  vestuario: { label: 'Vestuario', build: t => [mbTitle(t, 'VESTUARIO'),
    ...['Personaje 1', 'Personaje 2', 'Personaje 3', 'Personaje 4'].flatMap((n, i) => [mbH(n, 60 + i * 385, 120, 330, { size: 30 }), mbS(60 + i * 385, 180, 330, 400, 0, 'Prenda'), mbS(60 + i * 385, 600, 155, 150, -2, 'Detalle'), mbS(235 + i * 385, 605, 155, 150, 2, 'Accesorio')]),
    mbN('Quién lo consigue y para cuándo:', 60, 780, 330, 100, -1)] },
  utileria: { label: 'Utilería', build: t => [mbTitle(t, 'UTILERÍA'),
    ...[0, 1, 2, 3, 4, 5, 6, 7].flatMap(i => [mbS(60 + (i % 4) * 385, 130 + Math.floor(i / 4) * 370, 330, 270, 0, 'Objeto'), mbT('Objeto · quién lo trae · estado', 60 + (i % 4) * 385, 412 + Math.floor(i / 4) * 370, 330, { align: 'center' })])] },
  locaciones: { label: 'Locaciones', build: t => [mbTitle(t, 'LOCACIONES'),
    ...[0, 1, 2].flatMap(i => [mbH('Locación ' + (i + 1), 60 + i * 510, 120, 460, { size: 30 }), mbS(60 + i * 510, 180, 460, 300, 0, 'Vista general'), mbS(60 + i * 510, 500, 220, 170, -1, 'Detalle'), mbS(300 + i * 510, 500, 220, 170, 1, 'Luz'), mbN('Dirección:\nContacto:\nPermiso / costo:', 60 + i * 510, 695, 460, 170)])] },
  paleta: { label: 'Paleta', build: t => [mbTitle(t, 'PALETA'),
    ...['#1f2a36', '#2f4b6e', '#ba3f1e', '#cd711c', '#d9b48f', '#efeee8'].map((c, i) => mbC(c, 70 + i * 250, 140, 220, 220)),
    mbH('Dónde se ve cada color', 60, 420, 700, { size: 30 }), ...[0, 1, 2, 3].map(i => mbS(60 + i * 385, 490, 330, 360, 0, 'Referencia'))] },
  referencias: { label: 'Referencias', build: t => [mbTitle(t, 'REFERENCIAS'),
    ...[0, 1, 2, 3, 4, 5, 6, 7].map(i => mbS(60 + (i % 4) * 385, 130 + Math.floor(i / 4) * 370, 330, 330, 0, 'Referencia'))] },
  blanco: { label: 'En blanco', build: () => [] }
};

/* ---------- Enlaces (YouTube, Vimeo, Eye Candy, Pinterest, cualquier web) ---------- */
const ytId = u => (String(u).match(/(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/|v\/))([\w-]{11})/) || [])[1];
const vimeoId = u => (String(u).match(/vimeo\.com\/(?:video\/|channels\/[\w-]+\/)?(\d{6,})/) || [])[1];
const IMG_URL_RE = /\.(jpe?g|png|gif|webp|avif)(\?|#|$)/i;
const linkHost = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
const favicon = u => `https://www.google.com/s2/favicons?sz=64&domain=${encodeURIComponent(linkHost(u))}`;
function normUrl(t) {
  t = String(t || '').trim().replace(/^<|>$/g, '');
  if (!/^https?:\/\//i.test(t) && /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(t)) t = 'https://' + t;
  try { const u = new URL(t); return /^https?:$/.test(u.protocol) ? u.href : null; } catch { return null; }
}
const urlsIn = text => String(text || '').split(/\s+/).map(normUrl).filter(Boolean);
function mbLinkHTML(it) {
  const host = linkHost(it.url), title = it.title || host;
  const video = ytId(it.url) || vimeoId(it.url);
  if (it.mode === 'compact') return `<div class="mb-link compact"><img class="mb-fav" src="${favicon(it.url)}" alt="" referrerpolicy="no-referrer" draggable="false" onerror="this.style.visibility='hidden'"><div class="mb-lt"><b>${esc(title)}</b><span>${esc(host)}</span></div><i class="mb-arrow">${video ? '▶' : '↗'}</i></div>`;
  return `<div class="mb-link card"><div class="mb-lthumb">${it.thumb ? `<img src="${esc(it.thumb)}" alt="" referrerpolicy="no-referrer" draggable="false" onerror="this.remove()">` : `<span class="mb-lph">${it.loading ? 'Cargando vista previa…' : esc(host)}</span>`}${video ? '<i class="mb-play">▶</i>' : ''}</div>
    <div class="mb-lmeta"><img class="mb-fav" src="${favicon(it.url)}" alt="" referrerpolicy="no-referrer" draggable="false" onerror="this.style.visibility='hidden'"><div class="mb-lt"><b>${esc(title)}</b><span>${esc(it.site || host)}</span></div></div></div>`;
}
// Microlink (gratis, con límite diario) se usa de uno en uno
let mlQueue = Promise.resolve();
const microlink = url => (mlQueue = mlQueue.then(async () => {
  try { const r = await fetch('https://api.microlink.io/?url=' + encodeURIComponent(url)); const j = await r.json(); return j.status === 'success' ? j.data || {} : null; }
  catch { return null; }
  finally { await new Promise(res => setTimeout(res, 400)); }
}));
const getJson = async u => { try { const r = await fetch(u); return r.ok ? await r.json() : null; } catch { return null; } };
async function linkMeta(url) {
  const out = {}; const yt = ytId(url), vm = vimeoId(url);
  if (IMG_URL_RE.test(url)) return { thumb: url, site: linkHost(url) };
  if (yt) { // YouTube: miniatura directa y título por su oEmbed
    out.thumb = `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`; out.site = 'YouTube';
    const j = await getJson('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + yt));
    if (j) { out.title = j.title || ''; out.site = j.author_name ? 'YouTube · ' + j.author_name : 'YouTube'; }
    return out;
  }
  if (vm) { // Vimeo: su oEmbed
    out.site = 'Vimeo';
    const j = await getJson('https://vimeo.com/api/oembed.json?width=640&url=' + encodeURIComponent(url));
    if (j) { out.title = j.title || ''; out.thumb = j.thumbnail_url || ''; if (j.author_name && j.author_name !== 'Vimeo') out.site = 'Vimeo · ' + j.author_name; }
    return out;
  }
  // cualquier otra web: título e imagen con Microlink; si falla, queda solo el enlace
  const d = await microlink(url);
  if (d) { out.title = d.title || ''; out.site = d.publisher || ''; out.thumb = d.image?.url || d.logo?.url || ''; }
  else out.failed = true;
  return out;
}
async function mbFetchLink(it) {
  const sid = MB.sid; it.loading = true; mbRedrawItem(it);
  const m = await linkMeta(it.url);
  const cur = P.canvas?.[sid]?.items.find(x => x.id === it.id) || it;
  Object.assign(cur, { title: m.title || cur.title || '', site: m.site || cur.site || '', thumb: m.thumb || cur.thumb || '' }); delete cur.loading;
  if (m.failed && !cur.title) toast('No se pudo traer la vista previa de ' + linkHost(cur.url) + '. Puedes reintentar con ↻ o escribir el título.');
  save(); if (MB.sid === sid && $(`#mbBoard [data-id="${cur.id}"]`)) mbRedrawItem(cur);
}
function mbAddLinks(urls, pt) {
  urls = [...new Set(urls)].slice(0, 12); if (!urls.length) return;
  const c = pt || mbCenterPoint(); const made = [];
  urls.forEach((url, i) => made.push({ id: uid(), type: 'link', url, title: '', site: '', thumb: '', mode: 'card', x: Math.round(c.x - 150 + i * 30), y: Math.round(c.y - 120 + i * 30), w: 300, h: 233, rot: 0 }));
  mbHist(); mbCv().items.push(...made); MB.sel = made[made.length - 1].id; save(); mbDraw();
  made.forEach(mbFetchLink);
}
function mbLinkDialog() {
  const d = $('#dialog');
  d.innerHTML = `<div class="dialog"><h3>Añadir enlaces</h3>
    <label>Pega uno o varios enlaces (uno por línea): YouTube, Vimeo, Eye Candy, Pinterest, Instagram, cualquier web…</label>
    <textarea class="inp" id="dLinks" rows="4" placeholder="https://www.youtube.com/watch?v=…"></textarea>
    <div class="row"><button class="btn" data-x>Cancelar</button><button class="btn pri" data-ok>Añadir</button></div></div>`;
  d.hidden = false; setTimeout(() => $('#dLinks').focus(), 30);
  d.onclick = e => {
    if (e.target === d || e.target.closest('[data-x]')) d.hidden = true;
    if (e.target.closest('[data-ok]')) { const u = urlsIn($('#dLinks').value); d.hidden = true; if (u.length) mbAddLinks(u); else toast('No encontré ningún enlace válido'); }
  };
}
function mbOpenLink(it) {
  const yt = ytId(it.url), vm = vimeoId(it.url);
  if (yt || vm) {
    const src = yt ? `https://www.youtube-nocookie.com/embed/${yt}?autoplay=1&rel=0` : `https://player.vimeo.com/video/${vm}?autoplay=1`;
    const lb = $('#lightbox');
    lb.innerHTML = `<div class="lb-video"><iframe src="${src}" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen></iframe><a href="${esc(it.url)}" target="_blank" rel="noopener">Abrir en ${yt ? 'YouTube' : 'Vimeo'} ↗</a></div>`;
    lb.hidden = false; return;
  }
  window.open(it.url, '_blank', 'noopener');
}

/* ---------- Vista ---------- */
function renderMoodboard() {
  const scenes = getScenes(); ensureSid(scenes, true);
  const sid = UI.sid; const s = scenes.find(x => x.id === sid), tb = mbReg().find(b => b.id === sid);
  if (MB.histSid !== sid) { MB.hist = []; MB.fut = []; MB.histSid = sid; MB.sel = null; MB.remote.clear(); }
  MB.sid = sid; MB.editing = null; MB.touches.clear(); MB.pinch = null;
  const cv = mbBoard(sid), pref = mbPrefs();
  const tog = (k, l, t) => `<button data-mbv="${k}" class="${pref[k] ? 'on' : ''}" title="${t}">${l}</button>`;
  app.innerHTML = `<div class="layout"><aside class="side">${mbSideHTML(scenes)}</aside>
  <section class="main mb-main">
    <div class="mb-bar">
      <div class="row">
        <b class="mb-title">${s ? s.num + ' · ' + esc(s.heading) : tb ? '▦ ' + esc(mbPath(tb.id)) : 'Moodboard general'}</b><span class="spacer"></span>
        <button class="btn sm" data-mb="img">+ Imagen</button><button class="btn sm" data-mb="title">+ Título</button>
        <button class="btn sm" data-mb="text">+ Texto</button><button class="btn sm" data-mb="color">+ Color</button>
        <button class="btn sm" data-mb="note">+ Nota</button><button class="btn sm" data-mb="slot">+ Hueco</button><button class="btn sm" data-mb="link">+ Enlace</button>
        <select class="inp mb-inl" data-mbsel="tpl" title="Empezar desde una plantilla"><option value="">Plantilla…</option>${Object.entries(MB_TPLS).map(([k, t]) => `<option value="${k}">${t.label}</option>`).join('')}</select>
        <select class="inp mb-inl" data-mbsel="bg" title="Fondo">${Object.entries(MB_BGS).map(([k, b]) => `<option value="${k}" ${cv.bg === k ? 'selected' : ''}>Fondo: ${b.label}</option>`).join('')}</select>
        <button class="btn sm" data-mb="paste" id="mbPasteBtn" title="Pegar lo copiado (Ctrl+V)" ${mbClipGet() ? '' : 'hidden'}>Pegar</button>
        <button class="btn sm" data-mb="undo" title="Deshacer (Ctrl+Z)">↶</button><button class="btn sm" data-mb="redo" title="Rehacer (Ctrl+Y)">↷</button>
        <button class="btn sm pri" data-mb="png">Descargar PNG</button>
      </div>
      <div class="row mb-ctx" id="mbCtx"></div>
    </div>
    <div class="mb-view">
      <div class="mb-stage bg-${cv.bg}" id="mbStage"><div class="mb-grid" id="mbGrid" hidden></div><div class="mb-board" id="mbBoard"></div></div>
      <canvas class="mb-ruler h" id="mbRulerH" hidden></canvas><canvas class="mb-ruler v" id="mbRulerV" hidden></canvas>
      <div class="mb-zoom">${tog('grid', 'Cuadrícula', 'Mostrar la cuadrícula')}${tog('snap', 'Imán', 'Pegarse a otros elementos y a la cuadrícula (Alt lo suelta)')}${tog('rulers', 'Reglas', 'Mostrar las reglas')}<i></i>
        <button data-mbv="out" title="Alejar (−)">−</button><button data-mbv="one" id="mbZoomPct" title="Ver al 100 % (1)"></button><button data-mbv="in" title="Acercar (+)">+</button><button data-mbv="fit" title="Ver todo (0)">Ajustar a todo</button></div>
    </div>
    <p class="muted mb-help">Ctrl + rueda: zoom · rueda o Espacio + arrastrar: moverte · arrastra en el fondo para elegir varios (Mayús suma) · Ctrl+G agrupa · tirador ↗ para unir con flecha · Ctrl+C / X / V · Ctrl+D duplica · Supr borra · Ctrl+Z deshace</p>
  </section></div>`;
  $('.side').addEventListener('click', e => {
    const a = e.target.closest('[data-tb]'); if (a) return mbBoardAct(a.dataset.tb);
    const b = e.target.closest('[data-sid]'); if (b) { mbStopEdit(); UI.sid = b.dataset.sid; renderMoodboard(); }
  });
  $('.side').addEventListener('toggle', e => { if (e.target.matches('.mb-boards')) mbPrefSet('closed', !e.target.open); }, true);
  const saved = MB.cams[P.id + sid];
  mbDraw(); MB.cam = saved || null; if (saved) mbApply(); else mbFit();
  mbBind(); mbPresence();
  // las fuentes y las imágenes pueden llegar después: se reacomodan marco y flechas
  document.fonts?.ready?.then(() => { if ($('#mbBoard') && MB.sid === sid) { mbSyncSel(); mbDrawConns(); } });
  if (!cv.items.length) mbCtx(true);
}
function mbHist() { MB.hist.push(JSON.stringify(mbCv())); if (MB.hist.length > 60) MB.hist.shift(); MB.fut = []; }
function mbUndo(redo) {
  const from = redo ? MB.fut : MB.hist, to = redo ? MB.hist : MB.fut;
  if (!from.length) return toast(redo ? 'Nada que rehacer' : 'Nada que deshacer');
  const cur = mbCv(), snap = JSON.parse(from.pop());
  to.push(JSON.stringify(cur));
  // lo que cambiaron los socios no se deshace: se queda como está ahora
  for (const id of MB.remote) {
    const c = cur.items.find(x => x.id === id), i = snap.items.findIndex(x => x.id === id);
    if (c) { const cp = JSON.parse(JSON.stringify(c)); if (i >= 0) snap.items[i] = cp; else snap.items.push(cp); }
    else if (i >= 0) snap.items.splice(i, 1);
  }
  if (MB.remote.size) { snap.items.sort(byZ); mbZ(snap.items); }
  P.canvas[MB.sid] = snap;
  save(); mbDraw();
}
const mbSelect = id => mbSetSel(id ? [id] : []);
function mbAdd(it, edit) {
  mbHist(); mbCv().items.push(it); MB.sel = it.id; save(); mbDraw();
  if (edit) { const el = $(`#mbBoard [data-id="${it.id}"]`); if (el) mbEdit(el, it); }
}
function mbNew(kind) {
  const c = mbCenterPoint(); const j = () => Math.round((Math.random() - .5) * 60);
  const at = (w, h) => ({ x: Math.round(c.x - w / 2) + j(), y: Math.round(c.y - h / 2) + j() });
  if (kind === 'title') mbAdd({ id: uid(), type: 'text', text: 'TÍTULO', ...at(420, 60), w: 420, h: 60, rot: 0, font: 'marker', size: 44, color: '#1b1b1b', align: 'left' }, true);
  else if (kind === 'text') mbAdd({ id: uid(), type: 'text', text: 'Escribe aquí', ...at(300, 30), w: 300, h: 30, rot: 0, font: 'sans', size: 20, color: '#2b2b2b', align: 'left' }, true);
  else if (kind === 'color') { const used = mbCv().items.filter(i => i.type === 'color').map(i => i.color); const col = MB_PALETTE.find(p => !used.includes(p)) || MB_PALETTE[Math.floor(Math.random() * MB_PALETTE.length)]; mbAdd({ id: uid(), type: 'color', color: col, ...at(160, 120), w: 160, h: 120, rot: Math.round((Math.random() - .5) * 6), label: true }); }
  else if (kind === 'note') mbAdd({ id: uid(), type: 'note', text: 'Nota…', ...at(230, 190), w: 230, h: 190, rot: -2, font: 'hand', size: 28, color: '#2a2a2a' }, true);
  else if (kind === 'slot') mbAdd({ id: uid(), type: 'slot', text: 'Imagen', ...at(260, 200), w: 260, h: 200, rot: 0, frame: 'white' });
}
const loadImgEl = src => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = src; });
async function mbAddImages(files, pt) {
  files = files.filter(f => f.type.startsWith('image/')); if (!files.length) return;
  toast(`Guardando ${files.length} imagen(es)…`);
  const c = pt || mbCenterPoint(); const added = [];
  for (const [i, f] of files.entries()) {
    try {
      const id = await storeImage(f); const im = await loadImgEl(await imgGet(id));
      const r = im.height / im.width; const w = Math.round(r > 1 ? 340 / r : 340), h = Math.round(w * r); // lado mayor: 340
      added.push({ id: uid(), type: 'img', img: id, x: Math.round(c.x - w / 2 + i * 28), y: Math.round(c.y - h / 2 + i * 28), w, h, rot: 0, frame: 'none' });
    } catch { }
  }
  if (!added.length) return;
  mbHist(); mbCv().items.push(...added); MB.sel = added[added.length - 1].id; save(); mbDraw();
}
async function mbFillSlot(it, file) {
  try {
    const id = await storeImage(file); mbHist();
    Object.assign(it, { type: 'img', img: id, frame: it.frame || 'white' }); delete it.text;
    MB.sel = it.id; save(); mbDraw();
  } catch (err) { toast(err.message); }
}
async function mbReplaceImg(it) { const [f] = await pickFiles('image/*'); if (f) mbFillSlot(it, f); }

function mbEdit(el, it) {
  const tx = el.querySelector('.mb-tx'); if (!tx) return;
  if (bodyRO()) return roWarn();
  mbHist(); MB.editing = it.id; el.classList.add('editing');
  try { tx.contentEditable = 'plaintext-only'; } catch { tx.contentEditable = 'true'; }
  if (tx.contentEditable !== 'plaintext-only') tx.contentEditable = 'true';
  tx.focus();
  const r = document.createRange(); r.selectNodeContents(tx); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  tx.onblur = () => {
    tx.contentEditable = 'false'; el.classList.remove('editing'); MB.editing = null;
    const v = tx.innerText.replace(/\n$/, '');
    if (v !== it.text || typed) { it.text = v; save(); } else MB.hist.pop();
    mbSyncSel();
  };
  let typed = false;
  tx.onkeydown = ev => { if (ev.key === 'Escape') { ev.preventDefault(); tx.blur(); } ev.stopPropagation(); };
  // en la nube los socios ven lo que se escribe mientras se escribe
  tx.oninput = () => { mbSyncSel(); mbDrawConns(); if (mbLive()) { it.text = tx.innerText.replace(/\n$/, ''); typed = true; save(); } }; mbSyncSel();
}
function mbStopEdit() { if (MB.editing) document.activeElement?.blur?.(); }

/* ---------- Barra del elemento seleccionado ---------- */
function mbCtx(empty) {
  const box = $('#mbCtx'); if (!box) return;
  if (mbCtxExtra(box)) return;
  const it = mbFind(MB.sel);
  if (!it) { box.innerHTML = `<span class="muted">${empty ? 'Empieza con una <b>plantilla</b> (Moodboard visual, Escena, Personaje) o en blanco.' : 'Selecciona un elemento del tablero para editarlo.'}</span>`; return; }
  const font = () => `<select class="inp mb-inl" data-ctx="font">${Object.entries(MB_FONTS).map(([k, f]) => `<option value="${k}" ${it.font === k ? 'selected' : ''}>${f.label}</option>`).join('')}</select>
    <input class="inp mb-num" type="number" min="8" max="200" data-ctx="size" value="${it.size || 20}" title="Tamaño de letra">
    <input type="color" data-ctx="color" value="${it.color || '#1b1b1b'}" title="Color del texto">
    <span class="mb-seg">${['left', 'center', 'right'].map(a => `<button class="btn sm ${it.align === a ? 'on' : ''}" data-ctxb="align" data-v="${a}">${{ left: '⯇', center: '≡', right: '⯈' }[a]}</button>`).join('')}</span>
    <button class="btn sm" data-ctxb="edit">Escribir</button>`;
  let specific = '';
  if (it.type === 'text') specific = font();
  else if (it.type === 'note') specific = font();
  else if (it.type === 'img') specific = `<select class="inp mb-inl" data-ctx="frame">${Object.entries(MB_FRAMES).map(([k, l]) => `<option value="${k}" ${(it.frame || 'none') === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <button class="btn sm" data-ctxb="replace">Cambiar imagen</button><button class="btn sm" data-ctxb="view">Ver grande</button>`;
  else if (it.type === 'slot') specific = `<button class="btn sm pri" data-ctxb="replace">Poner imagen</button>
    <select class="inp mb-inl" data-ctx="frame">${Object.entries(MB_FRAMES).map(([k, l]) => `<option value="${k}" ${(it.frame || 'none') === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <input class="inp" data-ctx="text" value="${esc(it.text || '')}" placeholder="Etiqueta" style="width:130px">`;
  else if (it.type === 'color') specific = `<input type="color" data-ctx="color" value="${it.color}"><input class="inp" data-ctx="hex" value="${esc(it.color)}" style="width:96px">
    <label class="muted"><input type="checkbox" data-ctx="label" ${it.label !== false ? 'checked' : ''}> mostrar código</label>`;
  else if (it.type === 'link') specific = `<select class="inp mb-inl" data-ctx="mode"><option value="card" ${it.mode !== 'compact' ? 'selected' : ''}>Vista previa</option><option value="compact" ${it.mode === 'compact' ? 'selected' : ''}>Solo enlace</option></select>
    <button class="btn sm pri" data-ctxb="open">${ytId(it.url) || vimeoId(it.url) ? '▶ Reproducir' : 'Abrir ↗'}</button>
    <input class="inp" data-ctx="title" value="${esc(it.title || '')}" placeholder="Título" style="width:180px">
    <input class="inp" data-ctx="url" value="${esc(it.url)}" placeholder="https://…" style="width:220px">
    <button class="btn sm" data-ctxb="refresh" title="Volver a buscar la vista previa">↻</button>`;
  const names = { text: 'Texto', note: 'Nota', img: 'Imagen', slot: 'Hueco', color: 'Color', link: 'Enlace' };
  box.innerHTML = `<b class="mb-kind">${names[it.type]}</b>${specific}<span class="spacer"></span>
    <button class="btn sm" data-ctxb="copy" title="Copiar (Ctrl+C) para pegarlo aquí o en otra escena">Copiar</button><button class="btn sm" data-ctxb="cut" title="Cortar (Ctrl+X) para llevarlo a otra escena">Cortar</button><button class="btn sm" data-ctxb="dup" title="Ctrl+D">Duplicar</button><button class="btn sm" data-ctxb="front">Al frente</button><button class="btn sm" data-ctxb="back">Atrás</button>
    <button class="btn sm" data-ctxb="rot0" title="Quitar el giro">0°</button><button class="btn sm danger" data-ctxb="del" title="Supr">Borrar</button>`;
}
function mbRedrawItem(it) { const el = $(`#mbBoard [data-id="${it.id}"]`); if (!el) return mbDraw(); const t = document.createElement('template'); t.innerHTML = mbItemHTML(it); const n = t.content.firstChild; el.replaceWith(n); hydrate(n); mbSyncSel(); mbDrawConns(); }

/* ---------- Eventos ---------- */
function mbBind() {
  const stage = $('#mbStage'), main = $('.mb-main');
  main.addEventListener('click', async e => {
    const v = e.target.closest('[data-mbv]');
    if (v) {
      const k = v.dataset.mbv;
      if (k === 'fit') return mbFit();
      if (k === 'one') return mbZoom(1);
      if (k === 'in' || k === 'out') return mbZoom(MB.cam.s * (k === 'in' ? 1.25 : .8));
      const on = !mbPrefs()[k]; mbPrefSet(k, on); v.classList.toggle('on', on); return mbApply();
    }
    const b = e.target.closest('[data-mb]');
    if (b) {
      const k = b.dataset.mb;
      if (k === 'img') return mbAddImages(await pickFiles('image/*', true));
      if (k === 'undo') return mbUndo(false);
      if (k === 'redo') return mbUndo(true);
      if (k === 'png') return mbExportPng();
      if (k === 'link') return mbLinkDialog();
      if (k === 'paste') return mbPasteClip();
      return mbNew(k);
    }
    const c = e.target.closest('[data-ctxb]'); if (!c || !MB.ids.length) return;
    const k = c.dataset.ctxb, it = mbFind(MB.sel);
    if (k === 'copy' || k === 'cut') { const x = mbCopy(k === 'cut'); if (x) navigator.clipboard?.writeText(MB_MARK + x.t).catch(() => {}); return; }
    if (k === 'view') { if (it) openImage(await imgGet(it.img)); return; }
    if (k === 'open') return it && mbOpenLink(it);
    if (bodyRO()) return roWarn();
    if (k === 'dup') return mbDuplicate();
    if (k === 'front' || k === 'back') return mbOrder(k === 'front');
    if (k === 'del') return mbDelete(MB.ids);
    if (k === 'al') return mbAlign(c.dataset.v);
    if (k === 'group' || k === 'ungroup') return mbGroup(k === 'group');
    if (k === 'link2') return mbConnect(MB.ids[0], MB.ids[1]);
    if (!it) return;
    if (k === 'edit') return mbEdit($(`#mbBoard [data-id="${it.id}"]`), it);
    if (k === 'replace') return mbReplaceImg(it);
    if (k === 'refresh') return mbFetchLink(it);
    mbHist();
    if (k === 'align') it.align = c.dataset.v;
    else if (k === 'rot0') it.rot = 0;
    else if (k === 'flip') [it.from, it.to] = [it.to, it.from];
    save(); mbDraw();
  });
  main.addEventListener('focusin', e => { if (e.target.closest('[data-ctx]')) mbHist(); });
  const ctxInput = e => {
    const t = e.target.closest('[data-ctx]'); if (!t) return; const it = mbFind(MB.sel); if (!it) return;
    const k = t.dataset.ctx;
    if (it.type === 'conn') { it[k] = k === 'dash' ? t.checked : k === 'curve' ? !!t.value : t.value; save(); return mbDrawConns(); }
    if (k === 'size') it.size = Math.max(8, Math.min(200, num(t.value) || 20));
    else if (k === 'label') it.label = t.checked;
    else if (k === 'mode') { it.mode = t.value; if (it.mode === 'compact') it.h = 58; else { it.w = Math.max(it.w, 240); it.h = Math.round(it.w * 9 / 16 + 64); } }
    else if (k === 'url') { const u = normUrl(t.value); if (!u) return; it.url = u; if (e.type === 'change') { it.title = ''; it.thumb = ''; save(); return mbFetchLink(it); } }
    else if (k === 'hex') { const v = t.value.trim(); if (/^#?[0-9a-f]{6}$/i.test(v)) it.color = v[0] === '#' ? v.toLowerCase() : '#' + v.toLowerCase(); else return; }
    else it[k] = t.value;
    save(); mbRedrawItem(it);
    if (k === 'color' && it.type === 'color') { const h = $('[data-ctx="hex"]'); if (h) h.value = it.color; }
  };
  main.addEventListener('input', ctxInput); main.addEventListener('change', e => {
    const s = e.target.closest('[data-mbsel]');
    if (s) {
      const cv = mbCv();
      if (s.dataset.mbsel === 'bg') { mbHist(); cv.bg = s.value; save(); mbDraw(); }
      if (s.dataset.mbsel === 'tpl' && s.value) {
        const tpl = MB_TPLS[s.value]; s.value = '';
        if (cv.items.length && !confirm(`¿Cambiar el tablero por la plantilla «${tpl.label}»? Lo que hay se quita (puedes deshacer con Ctrl+Z).`)) return;
        const sc = getScenes().find(x => x.id === MB.sid);
        const tb = mbReg().find(x => x.id === MB.sid);
        mbHist(); cv.items = tpl.build(sc ? sc.heading : tb ? tb.name.toUpperCase() : (P.title || '').toUpperCase()); MB.sel = null; save(); mbDraw(); mbFit();
      }
      return;
    }
    ctxInput(e);
  });

  mbBindCanvas(stage);
  stage.addEventListener('dblclick', async e => {
    const el = e.target.closest('.mb-item'); if (!el) return; const it = mbFind(el.dataset.id); if (!it) return;
    if (bodyRO()) { if (it.type === 'img') openImage(await imgGet(it.img)); else if (it.type === 'link') mbOpenLink(it); return; }
    if (it.type === 'text' || it.type === 'note') mbEdit(el, it);
    else if (it.type === 'img' || it.type === 'slot') mbReplaceImg(it);
    else if (it.type === 'link') mbOpenLink(it);
  });
  // soltar archivos: sobre un hueco lo rellena; si no, se colocan donde caen
  stage.addEventListener('dragover', e => { const ty = [...e.dataTransfer.types]; if (ty.includes('Files') || ty.includes('text/uri-list')) { e.preventDefault(); stage.classList.add('over'); } });
  stage.addEventListener('dragleave', e => { if (!stage.contains(e.relatedTarget)) stage.classList.remove('over'); });
  stage.addEventListener('drop', e => {
    e.preventDefault(); stage.classList.remove('over');
    if (bodyRO()) return roWarn();
    const files = [...e.dataTransfer.files].filter(f => f.type.startsWith('image/'));
    if (!files.length) { const u = urlsIn((e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain')).split('\n').filter(l => !l.startsWith('#')).join(' ')); if (u.length) mbAddLinks(u, mbPoint(e)); return; }
    const slotEl = document.elementsFromPoint(e.clientX, e.clientY).map(n => n.closest?.('.mb-slot')?.closest('.mb-item')).find(Boolean);
    const slot = slotEl && mbFind(slotEl.dataset.id);
    if (slot) { mbFillSlot(slot, files[0]); if (files.length > 1) mbAddImages(files.slice(1), mbPoint(e)); }
    else mbAddImages(files, mbPoint(e));
  });
}
document.addEventListener('keydown', e => {
  if (!P || UI.view !== 'moodboard' || !$('#mbBoard') || MB.editing || !$('#lightbox').hidden || !$('#dialog').hidden) return;
  if (e.target.closest('input,textarea,select,[contenteditable="true"],[contenteditable="plaintext-only"]')) return;
  const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
  if (e.key === ' ') { e.preventDefault(); return mbSpace(true); }
  if (!mod && (e.key === '+' || e.key === '=')) return mbZoom(MB.cam.s * 1.25);
  if (!mod && e.key === '-') return mbZoom(MB.cam.s * .8);
  if (!mod && e.key === '0') return mbFit();
  if (!mod && e.key === '1') return mbZoom(1);
  if (mod && k === 'a') { e.preventDefault(); return mbSetSel(mbNodes().map(i => i.id)); }
  if (e.key === 'Escape') return mbSetSel([]);
  if (bodyRO()) return;
  if (mod && k === 'z') { e.preventDefault(); return mbUndo(e.shiftKey); }
  if (mod && k === 'y') { e.preventDefault(); return mbUndo(true); }
  if (!MB.ids.length) return;
  const it = mbFind(MB.sel);
  if (mod && k === 'g') { e.preventDefault(); return mbGroup(!e.shiftKey); }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); return mbDelete(MB.ids); }
  if (mod && k === 'd') { e.preventDefault(); return mbDuplicate(); }
  if (e.key === 'Enter' && it && (it.type === 'text' || it.type === 'note')) { e.preventDefault(); return mbEdit($(`#mbBoard [data-id="${it.id}"]`), it); }
  if (e.key.startsWith('Arrow')) {
    const sel = mbSelItems().filter(mbIsNode); if (!sel.length) return;
    e.preventDefault(); const d = e.shiftKey ? 10 : 1;
    for (const x of sel) {
      if (e.key === 'ArrowLeft') x.x -= d; if (e.key === 'ArrowRight') x.x += d; if (e.key === 'ArrowUp') x.y -= d; if (e.key === 'ArrowDown') x.y += d;
      const el = $(`#mbBoard .mb-item[data-id="${x.id}"]`); if (el) mbPlace(el, x);
    }
    mbSendMove(sel); save();
  }
});
/* ---------- Copiar, cortar y pegar elementos (entre escenas y entre guiones) ----------
   Lo copiado se guarda en este navegador; al portapapeles va solo una marca para saber que hay que pegarlo. */
const MB_CLIP = 'glanx.mbclip', MB_MARK = 'glanx-moodboard:';
function mbClipGet() { try { const c = JSON.parse(localStorage.getItem(MB_CLIP)); return c?.items?.length ? c : null; } catch { return null; } }
function mbCopy(cut) {
  const list = mbWithConns(MB.ids); if (!list.some(mbIsNode)) return null;
  if (cut && bodyRO()) { roWarn(); return null; }
  const c = { t: Date.now(), pid: P.id, items: list.map(i => mbClean(JSON.parse(JSON.stringify(i)))) };
  try { localStorage.setItem(MB_CLIP, JSON.stringify(c)); } catch { toast('No se pudo copiar: el navegador está lleno'); return null; }
  const b = $('#mbPasteBtn'); if (b) b.hidden = false;
  if (cut) mbDelete(MB.ids);
  toast(cut ? 'Cortado: abre otro tablero y pega con Ctrl+V o «Pegar»' : 'Copiado: pégalo con Ctrl+V o «Pegar», aquí o en otro tablero');
  return c;
}
async function mbPasteClip(c = mbClipGet()) {
  if (!c) return toast('No hay nada copiado');
  if (bodyRO()) return roWarn();
  // imágenes que vienen de otro guion de la nube: se suben a este para que las vean los socios
  if (P.cloud && c.pid !== P.id && (CL.editing || mbLive()))
    for (const x of c.items) if (x.img) { const d = await imgGet(x.img); if (d) await cloudPutImg(P.id, x.img, d).catch(() => {}); else toast('Una imagen no está en este navegador: ábrela antes en su escena y vuelve a copiarla'); }
  const cv = mbCv(), nodes = c.items.filter(mbIsNode); if (!nodes.length) return;
  let off = 0; // si ya está en ese sitio (pegar en el mismo tablero), se corre un poco
  while (nodes.some(x => cv.items.some(i => i.type === x.type && i.x === x.x + off && i.y === x.y + off))) off += 24;
  // si caería fuera de lo que se está viendo, se pega en el centro de la pantalla
  const u = mbUnion(nodes.map(x => mbBox(x, null))), mid = mbCenterPoint(), st = $('#mbStage').getBoundingClientRect();
  const a = mbPoint({ clientX: st.left, clientY: st.top }), b = mbPoint({ clientX: st.right, clientY: st.bottom });
  const seen = u.x < b.x && u.x + u.w > a.x && u.y < b.y && u.y + u.h > a.y;
  const made = mbCloneSet(c.items, seen ? off : Math.round(mid.x - u.x - u.w / 2), seen ? off : Math.round(mid.y - u.y - u.h / 2));
  mbHist(); cv.items.push(...made); MB.ids = made.filter(mbIsNode).map(i => i.id); save(); mbDraw();
}
['copy', 'cut'].forEach(ev => document.addEventListener(ev, e => {
  if (!P || UI.view !== 'moodboard' || !$('#mbBoard') || MB.editing || !$('#lightbox').hidden || !mbSelItems().some(mbIsNode)) return;
  if (e.target.closest?.('input,textarea,select,[contenteditable="true"],[contenteditable="plaintext-only"]') || String(getSelection())) return;
  const c = mbCopy(ev === 'cut'); if (!c) return;
  e.preventDefault(); e.clipboardData.setData('text/plain', MB_MARK + c.t);
}));
document.addEventListener('paste', e => {
  if (!P || UI.view !== 'moodboard' || !$('#mbBoard') || MB.editing || e.target.closest?.('input,textarea')) return;
  if (bodyRO()) return roWarn();
  const mark = e.clipboardData?.getData('text/plain') || '';
  if (mark.startsWith(MB_MARK)) {
    e.preventDefault(); const c = mbClipGet();
    if (c && String(c.t) === mark.slice(MB_MARK.length)) mbPasteClip(c); else toast('Lo copiado ya no está disponible: cópialo otra vez');
    return;
  }
  const files = [...(e.clipboardData?.items || [])].filter(i => i.type.startsWith('image/')).map(i => i.getAsFile()).filter(Boolean);
  if (files.length) {
    e.preventDefault();
    const sel = mbFind(MB.sel);
    if (sel && sel.type === 'slot') mbFillSlot(sel, files[0]); else mbAddImages(files);
    return;
  }
  const text = e.clipboardData?.getData('text/plain')?.trim();
  if (text && text.split(/\s+/).every(w => normUrl(w) && /[./]/.test(w))) { e.preventDefault(); return mbAddLinks(urlsIn(text)); }
  if (text) { e.preventDefault(); const c = mbCenterPoint(); mbAdd({ id: uid(), type: 'text', text: text.slice(0, 600), x: Math.round(c.x - 160), y: Math.round(c.y - 20), w: 320, h: 40, rot: 0, font: 'sans', size: 20, color: '#2b2b2b', align: 'left' }); }
});
/* ---------- Ver en grande: zoom a la rueda o con pellizco, arrastrar y doble clic ---------- */
const LV = { on: false, x: 0, y: 0, s: 1, fit: 1, pts: new Map(), moved: false };
function lvApply() {
  const im = $('#lightbox .lb-img'); if (!im) return;
  im.style.transform = `translate(${LV.x}px,${LV.y}px) scale(${LV.s})`;
  const p = $('#lbPct'); if (p) p.textContent = Math.round(LV.s * 100) + ' %';
}
// la imagen queda centrada mientras sea más pequeña que la pantalla
function lvClamp() {
  const im = $('#lightbox .lb-img'); if (!im?.naturalWidth) return;
  const w = im.naturalWidth * LV.s, h = im.naturalHeight * LV.s;
  LV.x = w <= innerWidth ? (innerWidth - w) / 2 : Math.min(0, Math.max(innerWidth - w, LV.x));
  LV.y = h <= innerHeight ? (innerHeight - h) / 2 : Math.min(0, Math.max(innerHeight - h, LV.y));
}
function lvZoom(s, cx = innerWidth / 2, cy = innerHeight / 2) {
  s = Math.max(LV.fit / 2, Math.min(8, s));
  LV.x = cx - (cx - LV.x) * s / LV.s; LV.y = cy - (cy - LV.y) * s / LV.s; LV.s = s; lvClamp(); lvApply();
}
function lvFit() {
  const im = $('#lightbox .lb-img'); if (!im?.naturalWidth) return;
  LV.fit = Math.min(1, (innerWidth - 48) / im.naturalWidth, (innerHeight - 110) / im.naturalHeight);
  LV.s = LV.fit; lvClamp(); lvApply();
}
function lvClose() { const lb = $('#lightbox'); LV.on = false; LV.pts.clear(); lb.hidden = true; lb.innerHTML = ''; lb.classList.remove('viewer'); }
function openImage(src) {
  if (!src) return;
  const lb = $('#lightbox'); lb.classList.add('viewer'); LV.on = true; LV.pts.clear();
  lb.innerHTML = `<img class="lb-img" alt="" draggable="false" title="Rueda: zoom · arrastra para moverte · doble clic: 100 % o ajustar">
    <div class="lb-bar"><button data-lv="out" title="Alejar (−)">−</button><span id="lbPct"></span><button data-lv="in" title="Acercar (+)">+</button><button data-lv="fit" title="Ajustar (0)">Ajustar</button><button data-lv="one">100 %</button></div>
    <button class="lb-x" title="Cerrar (Esc)">×</button>`;
  const im = lb.querySelector('.lb-img'); im.onload = lvFit; im.src = src; lb.hidden = false;
}
{
  const lb = $('#lightbox');
  lb.addEventListener('click', e => {
    if (e.target.closest('a')) return;
    if (!LV.on) { lb.hidden = true; lb.innerHTML = ''; return; }
    const b = e.target.closest('[data-lv]')?.dataset.lv;
    if (b) return b === 'fit' ? lvFit() : lvZoom(b === 'one' ? 1 : LV.s * (b === 'in' ? 1.3 : 1 / 1.3));
    if (e.target.closest('.lb-x') || (!e.target.closest('.lb-img, .lb-bar') && !LV.moved)) lvClose();
  });
  lb.addEventListener('dblclick', e => { if (!LV.on || !e.target.closest('.lb-img')) return; if (LV.s > LV.fit * 1.05) lvFit(); else lvZoom(LV.fit < .95 ? 1 : 2, e.clientX, e.clientY); });
  lb.addEventListener('wheel', e => { if (!LV.on) return; e.preventDefault(); const dy = e.deltaY * (e.deltaMode === 1 ? 32 : 1); lvZoom(LV.s * Math.exp(-Math.max(-60, Math.min(60, dy)) * .004), e.clientX, e.clientY); }, { passive: false });
  lb.addEventListener('pointerdown', e => { if (!LV.on || e.target.closest('button, .lb-bar')) return; e.preventDefault(); LV.pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (LV.pts.size === 1) LV.moved = false; });
  window.addEventListener('pointermove', e => {
    const p = LV.pts.get(e.pointerId); if (!p) return;
    const before = [...LV.pts.values()].map(q => ({ ...q }));
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 0) LV.moved = true;
    const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
    if (LV.pts.size === 1) { LV.x += dx; LV.y += dy; lvClamp(); return lvApply(); }
    const [a, b] = [...LV.pts.values()], d0 = Math.hypot(before[0].x - before[1].x, before[0].y - before[1].y) || 1;
    lvZoom(LV.s * Math.hypot(a.x - b.x, a.y - b.y) / d0, (a.x + b.x) / 2, (a.y + b.y) / 2);
  });
  ['pointerup', 'pointercancel'].forEach(t => window.addEventListener(t, e => LV.pts.delete(e.pointerId)));
  window.addEventListener('resize', () => { if (LV.on) lvFit(); });
  document.addEventListener('keydown', e => {
    if (!LV.on || lb.hidden) return;
    if (e.key === '+' || e.key === '=') lvZoom(LV.s * 1.3); else if (e.key === '-') lvZoom(LV.s / 1.3); else if (e.key === '0') lvFit(); else if (e.key === '1') lvZoom(1); else if (e.key === 'Escape') lvClose(); else return;
    e.preventDefault(); e.stopImmediatePropagation();
  }, true);
}
// ver en grande las imágenes de referencia (planos, plan de rodaje, lista completa)
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-view], .thumb img[data-img], .ss-th img[data-img], .pr-thumb');
  if (!t || e.target.closest('#mbBoard, [data-pick]')) return;
  e.stopPropagation(); openImage(await imgGet(t.dataset.view || t.dataset.img));
}, true);

/* ---------- Descargar como imagen ---------- */
function tornPath(g, id, w, h) {
  g.beginPath(); tornPts(id).forEach(([px, py], i) => { const X = px / 100 * w, Y = py / 100 * h; i ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.closePath();
}
function drawCover(g, im, x, y, w, h) {
  const r = Math.max(w / im.width, h / im.height), sw = w / r, sh = h / r;
  g.drawImage(im, (im.width - sw) / 2, (im.height - sh) / 2, sw, sh, x, y, w, h);
}
function drawTextBlock(g, it, x0, y0, w) {
  const f = MB_FONTS[it.font] || MB_FONTS.sans, size = it.size || 20, lh = size * 1.15;
  g.font = `${f.w} ${size}px ${f.css}`; g.fillStyle = it.color || '#1b1b1b'; g.textBaseline = 'top';
  const align = it.align || 'left'; g.textAlign = align;
  const ax = align === 'center' ? x0 + w / 2 : align === 'right' ? x0 + w : x0;
  let y = y0 + (lh - size) / 2;
  for (const para of String(it.text || '').split('\n')) {
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      const test = line + word;
      if (g.measureText(test.trimEnd()).width > w && line.trim()) { g.fillText(line.trimEnd(), ax, y); y += lh; line = word.trimStart(); }
      else line = test;
    }
    g.fillText(line.trimEnd(), ax, y); y += lh;
  }
}
function rrect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
function drawLinkCard(g, it, h, im) {
  const host = linkHost(it.url), title = it.title || host, video = ytId(it.url) || vimeoId(it.url);
  g.save(); g.shadowColor = 'rgba(0,0,0,.18)'; g.shadowBlur = 12; g.shadowOffsetY = 4; rrect(g, 0, 0, it.w, h, 10); g.fillStyle = '#fff'; g.fill(); g.restore();
  const ellipsis = (txt, max) => { if (g.measureText(txt).width <= max) return txt; while (txt.length > 1 && g.measureText(txt + '…').width > max) txt = txt.slice(0, -1); return txt + '…'; };
  if (it.mode === 'compact') {
    g.fillStyle = '#1b1b1b'; g.font = '700 15px Inter, sans-serif'; g.textBaseline = 'top'; g.textAlign = 'left';
    g.fillText(ellipsis(title, it.w - 60), 14, h / 2 - 17);
    g.fillStyle = '#777'; g.font = '500 12px Inter, sans-serif'; g.fillText(ellipsis(host, it.w - 60), 14, h / 2 + 3);
    g.fillStyle = '#999'; g.font = '600 16px Inter, sans-serif'; g.textAlign = 'right'; g.fillText(video ? '▶' : '↗', it.w - 12, h / 2 - 9);
    return;
  }
  const th = Math.max(20, h - 64);
  g.save(); rrect(g, 0, 0, it.w, h, 10); g.clip();
  g.fillStyle = '#e7e4dd'; g.fillRect(0, 0, it.w, th);
  if (im) drawCover(g, im, 0, 0, it.w, th);
  else { g.fillStyle = '#8d877b'; g.font = '600 14px Inter, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(host, it.w / 2, th / 2); }
  g.restore();
  if (video) { g.fillStyle = 'rgba(0,0,0,.6)'; g.beginPath(); g.arc(it.w / 2, th / 2, 24, 0, 7); g.fill(); g.fillStyle = '#fff'; g.beginPath(); g.moveTo(it.w / 2 - 8, th / 2 - 12); g.lineTo(it.w / 2 + 13, th / 2); g.lineTo(it.w / 2 - 8, th / 2 + 12); g.closePath(); g.fill(); }
  g.fillStyle = '#1b1b1b'; g.font = '700 15px Inter, sans-serif'; g.textBaseline = 'top'; g.textAlign = 'left';
  g.fillText(ellipsis(title, it.w - 24), 12, th + 12);
  g.fillStyle = '#777'; g.font = '500 12px Inter, sans-serif'; g.fillText(ellipsis(it.site || host, it.w - 24), 12, th + 34);
}
async function mbExportPng() {
  mbStopEdit(); toast('Preparando la imagen…');
  const c = await mbRenderCanvas(mbCv(), $('#mbBoard'), 2);
  const sc = getScenes().find(x => x.id === MB.sid);
  const tb = mbReg().find(x => x.id === MB.sid);
  c.toBlob(b => { download(`${slug(P.title)}-moodboard${sc ? '-escena-' + sc.num : tb ? '-' + slug(mbPath(tb.id)) : ''}.png`, b, 'image/png'); toast('Imagen descargada'); }, 'image/png');
}
async function mbRenderCanvas(cv, board, S = 2) {
  await document.fonts.ready;
  const R = mbRegion(cv.items.filter(i => i.type !== 'slot'), board); S = Math.min(S, 6000 / Math.max(R.w, R.h));
  const c = document.createElement('canvas'); c.width = Math.round(R.w * S); c.height = Math.round(R.h * S);
  const g = c.getContext('2d'); g.scale(S, S); g.translate(-R.x, -R.y);
  g.fillStyle = MB_BGS[cv.bg]?.c || '#fff'; g.fillRect(R.x, R.y, R.w, R.h);
  const grain = Math.min(60000, Math.round(R.w * R.h / 100));
  if (cv.bg === 'paper' || cv.bg === 'kraft') for (let i = 0; i < grain; i++) { g.fillStyle = `rgba(0,0,0,${Math.random() * .05})`; g.fillRect(R.x + Math.random() * R.w, R.y + Math.random() * R.h, 1.3, 1.3); }
  const ims = {};
  for (const it of cv.items) if (it.type === 'img' && it.img && !ims[it.img]) { try { ims[it.img] = await loadImgEl(await imgGet(it.img)); } catch { } }
  // miniaturas de enlaces: solo si la web lo permite (si no, la tarjeta sale sin imagen)
  const remote = src => new Promise(res => { const im = new Image(); im.crossOrigin = 'anonymous'; im.referrerPolicy = 'no-referrer'; im.onload = () => res(im); im.onerror = () => res(null); im.src = src; setTimeout(() => res(null), 8000); });
  for (const it of cv.items) if (it.type === 'link' && it.thumb && it.mode !== 'compact' && !ims['L' + it.id]) ims['L' + it.id] = await remote(it.thumb);
  for (const it of cv.items) {
    if (it.type === 'slot' || it.type === 'conn') continue; // los huecos vacíos no salen en la imagen
    const el = board?.querySelector(`[data-id="${it.id}"]`);
    const h = it.type === 'text' ? (el?.offsetHeight || it.h || 40) : it.h;
    g.save(); g.translate(it.x + it.w / 2, it.y + h / 2); g.rotate((it.rot || 0) * Math.PI / 180); g.translate(-it.w / 2, -h / 2);
    if (it.type === 'img' && ims[it.img]) {
      const im = ims[it.img], fr = it.frame || 'none';
      if (fr === 'white') {
        const pad = it.w * .04;
        g.save(); g.shadowColor = 'rgba(0,0,0,.2)'; g.shadowBlur = 16; g.shadowOffsetY = 5; g.fillStyle = '#fff'; g.fillRect(0, 0, it.w, h); g.restore();
        drawCover(g, im, pad, pad, it.w - pad * 2, h - pad * 2);
      } else if (fr === 'torn') { tornPath(g, it.id, it.w, h); g.clip(); drawCover(g, im, 0, 0, it.w, h); }
      else {
        g.save(); g.shadowColor = 'rgba(0,0,0,.14)'; g.shadowBlur = 10; g.shadowOffsetY = 3; g.fillStyle = '#ddd'; g.fillRect(0, 0, it.w, h); g.restore();
        drawCover(g, im, 0, 0, it.w, h);
        if (fr === 'tape') { g.save(); g.translate(it.w * .5, 1); g.rotate(-3 * Math.PI / 180); g.fillStyle = 'rgba(240,234,214,.8)'; g.fillRect(-it.w * .18, -13, it.w * .36, 26); g.restore(); }
      }
    } else if (it.type === 'color') {
      g.save(); g.shadowColor = 'rgba(0,0,0,.18)'; g.shadowBlur = 8; g.shadowOffsetY = 3; tornPath(g, it.id, it.w, h); g.fillStyle = it.color; g.fill(); g.restore();
      if (it.label !== false) { g.fillStyle = contrastOf(it.color); g.font = '600 13px Inter, sans-serif'; g.textBaseline = 'top'; g.textAlign = 'left'; g.fillText(it.color, 10, 9); }
    } else if (it.type === 'note') {
      g.save(); g.shadowColor = 'rgba(0,0,0,.18)'; g.shadowBlur = 10; g.shadowOffsetY = 4; g.fillStyle = '#fbe58a'; g.fillRect(0, 0, it.w, h); g.restore();
      g.save(); g.beginPath(); g.rect(0, 0, it.w, h); g.clip(); drawTextBlock(g, it, 14, 14, it.w - 28); g.restore();
    } else if (it.type === 'text') drawTextBlock(g, it, 0, 0, it.w);
    else if (it.type === 'link') drawLinkCard(g, it, h, ims['L' + it.id]);
    g.restore();
  }
  const boxOf = id => { const i = cv.items.find(x => x.id === id); return i && i.type !== 'conn' && i.type !== 'slot' ? mbBox(i, board) : null; };
  for (const k of cv.items.filter(i => i.type === 'conn')) {
    const q = mbConnGeom(k, boxOf); if (!q) continue;
    g.save(); g.strokeStyle = g.fillStyle = mbConnColor(k, cv.bg); g.lineWidth = 3; g.lineCap = 'round'; if (k.dash) g.setLineDash([10, 8]);
    g.beginPath(); g.moveTo(q.p0.x, q.p0.y); if (k.curve !== false) g.bezierCurveTo(q.c0.x, q.c0.y, q.c1.x, q.c1.y, q.p1.x, q.p1.y); else g.lineTo(q.p1.x, q.p1.y); g.stroke();
    q.heads.forEach(h => { g.beginPath(); h.forEach((pt, i) => i ? g.lineTo(pt.x, pt.y) : g.moveTo(pt.x, pt.y)); g.closePath(); g.fill(); });
    g.restore();
  }
  return c;
}

/* ================= NUBE (Supabase): cuentas, guiones compartidos, turno de edición y comentarios =================
   Un guion en la nube lo edita una sola persona a la vez (turno). Los demás lo ven en modo lectura, en vivo, y comentan. */
const SB_URL = 'https://egjzkvlcqqwqxcugsfed.supabase.co', SB_KEY = 'sb_publishable_4LS7xS-Tzm39nRtrFptIFQ_L3FahX4Q';
LIBS.sb = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.3/dist/umd/supabase.js';
const CL = { sb: null, user: null, token: null, ready: null, pid: null, row: null, role: null, editing: false, chan: null, beat: null, pushT: null, comments: [], showRes: false, draft: null, reply: null, lastAct: 0, open: false };
const turnRO = () => !!(P && P.cloud && !CL.editing); // sin el turno
const isRO = () => UI.view === 'guion' && slFail() ? true : turnRO() && !(UI.view === 'guion' && slLive()); // el guion en vivo no necesita turno
const myName = () => CL.user?.user_metadata?.name || CL.user?.email?.split('@')[0] || 'Alguien';
const LOCK_TTL = 90e3, IDLE_MAX = 10 * 60e3;
const lockFresh = r => !!(r?.lock_user && Date.now() - new Date(r.lock_at).getTime() < LOCK_TTL);
['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, () => CL.lastAct = Date.now(), true));

function cloudInit() {
  return CL.ready ||= (async () => {
    try { await loadScript(LIBS.sb); } catch { return null; }
    CL.sb = supabase.createClient(SB_URL, SB_KEY, { auth: { persistSession: true, storageKey: 'glanx.auth' } });
    const { data } = await CL.sb.auth.getSession();
    CL.user = data.session?.user || null; CL.token = data.session?.access_token || null;
    if (CL.user) setTimeout(() => { upsertProfile(); loadMentions(); mentionsLive(); }, 0);
    CL.sb.auth.onAuthStateChange((ev, s) => {
      const before = CL.user?.id; CL.user = s?.user || null; CL.token = s?.access_token || null;
      userBtn();
      if (before !== CL.user?.id) setTimeout(() => { upsertProfile(); loadMentions(); mentionsLive(); bell(); }, 0);
      if (before !== CL.user?.id) { if (!P) renderHome(); else if (P.cloud) { cloudLeave(); P = null; location.hash = '#/'; route(); } }
    });
    userBtn();
    return CL.sb;
  })();
}
function userBtn() {
  const b = $('#userBtn'); if (!b) return;
  b.textContent = CL.user ? '● ' + myName() : 'Entrar'; b.classList.toggle('on', !!CL.user);
  b.title = CL.user ? CL.user.email : 'Entra para trabajar en equipo';
  topButtons();
}
function topButtons() {
  const s = $('#shareBtn'), c = $('#cmtBtn'); if (!s) return;
  const cloud = !!P?.cloud;
  s.hidden = !P || !CL.user || (cloud && !CL.row);
  s.textContent = cloud ? 'Compartir' : 'Subir a la nube';
  c.hidden = !cloud;
  const n = CL.comments.filter(x => !x.parent_id && !x.resolved).length;
  c.innerHTML = `💬${n ? ` <b>${n}</b>` : ''}`; c.title = 'Comentarios';
}
const AUTH_ERR = m => /invalid login/i.test(m) ? 'Correo o contraseña incorrectos.' : /already registered|already exists/i.test(m) ? 'Ese correo ya tiene cuenta: entra con tu contraseña.'
  : /at least 6|password should/i.test(m) ? 'La contraseña debe tener al menos 6 caracteres.' : /not confirmed/i.test(m) ? 'Falta confirmar el correo (revisa tu bandeja).'
  : /rate limit|too many/i.test(m) ? 'Demasiados intentos: espera un momento.' : /valid email|invalid email/i.test(m) ? 'Ese correo no es válido.' : m;
async function loginDialog(msg) {
  if (!(await cloudInit())) return toast('No se pudo conectar (revisa internet)');
  const d = $('#dialog'); let signup = false;
  d.innerHTML = `<div class="dialog"><h3 id="lTitle">Entrar</h3>${msg ? `<p class="muted" style="margin:-6px 0 6px">${esc(msg)}</p>` : ''}
    <div id="lNameWrap" hidden><label>Tu nombre (lo verán tus socios)</label><input class="inp" id="lName" autocomplete="name"></div>
    <label>Correo</label><input class="inp" id="lEmail" type="email" autocomplete="email">
    <label>Contraseña</label><input class="inp" id="lPass" type="password" autocomplete="current-password">
    <p id="lErr" style="color:var(--bad);min-height:1.2em;margin:8px 0 0;font-size:13px"></p>
    <div class="row"><button class="btn ghost" data-mode>¿No tienes cuenta? Crear una</button><span class="spacer"></span><button class="btn" data-x>Cancelar</button><button class="btn pri" data-ok>Entrar</button></div></div>`;
  d.hidden = false; $('#lEmail').focus();
  const submit = async () => {
    const email = $('#lEmail').value.trim().toLowerCase(), password = $('#lPass').value, name = $('#lName').value.trim();
    if (!email || !password) { $('#lErr').textContent = 'Escribe tu correo y contraseña.'; return; }
    if (signup && !name) { $('#lErr').textContent = 'Escribe tu nombre.'; return; }
    $('#lErr').textContent = ''; $('[data-ok]', d).disabled = true;
    const r = signup ? await CL.sb.auth.signUp({ email, password, options: { data: { name } } }) : await CL.sb.auth.signInWithPassword({ email, password });
    $('[data-ok]', d).disabled = false;
    if (r.error) { $('#lErr').textContent = AUTH_ERR(r.error.message); return; }
    if (signup && !r.data.session) { $('#lErr').style.color = 'var(--ok)'; $('#lErr').textContent = 'Cuenta creada. Te llegó un correo para confirmarla: ábrelo y luego entra aquí.'; return; }
    d.hidden = true; toast(signup ? `¡Bienvenido, ${name}!` : 'Sesión iniciada');
  };
  d.onclick = e => {
    if (e.target === d || e.target.closest('[data-x]')) { d.hidden = true; return; }
    if (e.target.closest('[data-mode]')) {
      signup = !signup; $('#lNameWrap').hidden = !signup; $('#lTitle').textContent = signup ? 'Crear cuenta' : 'Entrar';
      e.target.closest('[data-mode]').textContent = signup ? 'Ya tengo cuenta' : '¿No tienes cuenta? Crear una';
      $('[data-ok]', d).textContent = signup ? 'Crear cuenta' : 'Entrar'; $('#lPass').autocomplete = signup ? 'new-password' : 'current-password'; $('#lErr').textContent = '';
      (signup ? $('#lName') : $('#lEmail')).focus(); return;
    }
    if (e.target.closest('[data-ok]')) submit();
  };
  d.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } };
}
function accountDialog() {
  const d = $('#dialog');
  d.innerHTML = `<div class="dialog"><h3>${esc(myName())}</h3><p class="muted" style="margin:0">${esc(CL.user.email)}</p>
    <p class="muted" style="font-size:12.5px">Tus guiones de la nube están en la página de inicio, en «En la nube».</p>
    <div class="row"><button class="btn danger" data-out>Cerrar sesión</button><span class="spacer"></span><button class="btn pri" data-x>Listo</button></div></div>`;
  d.hidden = false;
  d.onclick = async e => {
    if (e.target === d || e.target.closest('[data-x]')) { d.hidden = true; return; }
    if (e.target.closest('[data-out]')) { d.hidden = true; await cloudLeave(); await CL.sb.auth.signOut(); toast('Sesión cerrada'); location.hash = '#/'; }
  };
}

/* ---- imágenes en la nube ---- */
async function cloudPutImg(pid, id, dataUrl) {
  if (!CL.sb || !CL.user) return;
  const blob = await (await fetch(dataUrl)).blob();
  const { error } = await CL.sb.storage.from('img').upload(`${pid}/${id}`, blob, { contentType: blob.type, upsert: false });
  if (error && !/exists|duplicate/i.test(error.message)) console.warn('img', error.message);
}
async function cloudGetImg(pid, id) {
  if (!CL.sb || !CL.user) return null;
  const { data } = await CL.sb.storage.from('img').download(`${pid}/${id}`);
  if (!data) return null;
  return new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => res(null); r.readAsDataURL(data); });
}

/* ---- lista y subida ---- */
async function cloudList() {
  const { data, error } = await CL.sb.from('projects').select('id,title,owner,owner_email,updated_at,updated_by_name,lock_user,lock_name,lock_at').order('updated_at', { ascending: false });
  if (error) throw error; return data;
}
async function cloudHome() {
  const box = $('#cloudBox'); if (!box) return;
  const sb = await cloudInit();
  if (!$('#cloudBox')) return;
  if (!sb) { box.innerHTML = '<p class="muted">No se pudo conectar con la nube (revisa internet).</p>'; return; }
  if (!CL.user) {
    box.innerHTML = `<div class="note" style="margin:10px 0 0"><b>Trabajar en equipo:</b> entra con tu cuenta para abrir los guiones que compartes con tus socios, dejar comentarios y ver los cambios en vivo. <button class="btn sm pri" data-login style="margin-left:6px">Entrar o crear cuenta</button></div>`;
    $$('[data-up]').forEach(b => b.hidden = true); return;
  }
  $$('[data-up]').forEach(b => b.hidden = false);
  try {
    const list = await cloudList(); if (!$('#cloudBox')) return;
    const shown = list.filter(p => inFolder(p.id));
    $('#cloudCount').textContent = shown.length;
    box.innerHTML = `<div class="plist">${shown.map(p => `<div class="pcard cloud" data-copen="${p.id}" draggable="true">
        <span class="badge">☁ Nube</span>
        <h3>${esc(p.title)}</h3>
        <div class="meta">${p.owner === CL.user.id ? 'Tuyo' : 'De ' + esc(p.owner_email || '—')} · editado ${fmtDate(p.updated_at)}${p.updated_by_name ? ' por ' + esc(p.updated_by_name) : ''}</div>
        ${lockFresh(p) ? `<div class="lockpill">✎ ${p.lock_user === CL.user.id ? 'Lo estás editando tú' : esc(p.lock_name || 'Alguien') + ' está editando'}</div>` : ''}
        ${folderSelect(p.id)}
        <div class="acts">${p.owner === CL.user.id ? `<button class="btn sm danger" data-cdel="${p.id}">Borrar de la nube</button>` : ''}</div></div>`).join('')
      || `<p class="muted">${list.length ? 'No hay guiones de la nube en esta carpeta.' : 'Aún no hay guiones en la nube. Sube uno desde su tarjeta, en «Solo en este equipo».'}</p>`}</div>`;
  } catch (e) { box.innerHTML = `<p class="muted">No se pudo leer la nube: ${esc(e.message)}</p>`; }
}
async function cloudUpload(id) {
  if (!CL.user) return loginDialog('Entra para subir el guion a la nube.');
  syncNow(); flushSave();
  const p = loadProject(id); if (!p) return;
  if (!confirm(`¿Subir «${p.title}» a la nube? Luego podrás compartirlo con tus socios.`)) return;
  toast('Subiendo a la nube…');
  p.cloud = true;
  const { error } = await CL.sb.from('projects').insert({ id: p.id, owner: CL.user.id, owner_email: CL.user.email, title: p.title, data: p,
    updated_by: CL.user.id, updated_by_name: myName(), lock_user: CL.user.id, lock_name: myName(), lock_at: new Date().toISOString() });
  if (error) { toast('No se pudo subir: ' + error.message); return; }
  for (const img of imageIds(p)) { const d = await imgGet(img); if (d) await cloudPutImg(p.id, img, d).catch(() => {}); }
  writeProject(p);
  if (P?.id === p.id) { P = null; CL.pid = null; route(); } else location.hash = `#/p/${p.id}/guion`;
  toast('Listo: el guion está en la nube. Usa «Compartir» para invitar a tus socios.');
}

/* ---- abrir, turno de edición, guardar ---- */
async function cloudOpen(id) {
  await cloudInit();
  if (!CL.user) { loginDialog('Este guion está en la nube: entra para abrirlo.'); if (!P) location.hash = '#/'; return; }
  CL.pid = id; CL.editing = false; CL.row = null; CL.comments = [];
  const { data, error } = await CL.sb.from('projects').select('*').eq('id', id).maybeSingle();
  if (CL.pid !== id) return;
  if (error || !data) {
    CL.pid = null;
    if (P?.id === id) { delete P.cloud; writeProject(P); toast('Este guion ya no está en la nube o no te lo compartieron: queda solo en este navegador.'); render(); }
    else { toast('No tienes acceso a ese guion'); location.hash = '#/'; }
    return;
  }
  CL.role = data.owner === CL.user.id ? 'owner' : (await CL.sb.rpc('project_role', { pid: id })).data || 'viewer';
  applyRow(data);
  await mbLiveLoad();
  await slLoad();
  if (CL.pid !== id) return;
  cloudChannel(id);
  await loadPeople(); await loadComments();
  if (CL.role !== 'viewer') await tryLock(true); else rerender();
  if (CL.goC?.project_id === id) setTimeout(() => focusComment(CL.goC), 300);
  clearInterval(CL.tick); CL.tick = setInterval(cloudTick, 15e3);
}
function cloudChannel(id) {
  CL.chan = CL.sb.channel('p-' + id, { config: { presence: { key: MBL.cid }, broadcast: { self: false } } })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'projects', filter: `id=eq.${id}` }, ev => onRemoteRow(ev.new))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'comments', filter: `project_id=eq.${id}` }, () => loadComments());
  if (MBL.ready) CL.chan
    .on('postgres_changes', { event: '*', schema: 'public', table: 'mb_items', filter: `project_id=eq.${id}` }, ev => mbRemote(ev.new))
    .on('broadcast', { event: 'mv' }, ({ payload }) => mbRemoteMove(payload))
    .on('broadcast', { event: 'cur' }, ({ payload }) => mbRemoteCur(payload))
    .on('presence', { event: 'sync' }, () => { mbCursPrune(); mbPeersDraw(); slPeersDraw(); cloudBar(); });
  if (slOn()) CL.chan.on('postgres_changes', { event: '*', schema: 'public', table: 'script_lines', filter: `project_id=eq.${id}` }, ev => slApply(ev.new));
  CL.chan.subscribe(st => {
    if (st !== 'SUBSCRIBED' || CL.pid !== id) return;
    if (MBL.subOnce) { mbReload(); slReload(); } // al reconectar se trae lo que haya cambiado mientras tanto
    MBL.subOnce = true; MBL.lastTrack = ''; mbPresence();
  });
}
// si la conexión en vivo se cayó (pestaña en segundo plano, wifi…), se reabre y se trae lo que cambió
async function cloudRejoin() {
  if (!CL.pid || !CL.chan || ['joined', 'joining'].includes(CL.chan.state)) return;
  const id = CL.pid;
  try { await CL.sb.removeChannel(CL.chan); } catch { }
  if (CL.pid !== id) return;
  cloudChannel(id); loadComments();
  if (!CL.editing && await refetch()) safeRerender();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) cloudRejoin(); });
window.addEventListener('online', () => cloudRejoin());
function applyRow(row) {
  CL.row = row;
  const keep = MBL.ready && P?.id === row.id ? P.canvas : null; // el moodboard vive en mb_items, no en el guion
  const p = normalizeProject(row.data); p.cloud = true; p.title = row.title || p.title; p.updated = new Date(row.updated_at).getTime();
  if (keep) { p.canvas = keep; p.boards = {}; }
  if (slOn() && P.id === row.id) p.blocks = P.blocks; // en vivo, el texto sale de script_lines
  autoVersion(localStorage.getItem(PKEY(p.id)), p);
  P = p; writeProject(P);
}
async function refetch() {
  const { data } = await CL.sb.from('projects').select('*').eq('id', CL.pid).maybeSingle();
  if (data && P?.id === data.id) { applyRow(data); return true; }
  return false;
}
async function onRemoteRow(row) {
  if (!CL.row || row.id !== CL.pid) return;
  const changed = row.updated_at !== CL.row.updated_at && row.updated_by !== CL.user.id;
  Object.assign(CL.row, { lock_user: row.lock_user, lock_name: row.lock_name, lock_at: row.lock_at, updated_at: row.updated_at, updated_by_name: row.updated_by_name, title: row.title });
  if (changed && !CL.editing) {
    const sig = () => getScenes().map(s => s.id + s.heading).join('|'), before = UI.view === 'moodboard' && P ? sig() : null;
    await refetch();
    if (UI.view === 'guion' && slOn()) { $('#projTitle').value = P.title; cloudBar(); return; }
    // en el moodboard solo se repinta si cambiaron las escenas (no por cada letra del guion)
    if (before !== null && UI.view === 'moodboard' && before === sig()) { cloudBar(); return; }
    safeRerender(); return;
  }
  cloudBar();
}
async function tryLock(first) {
  const { data } = await CL.sb.rpc('acquire_lock', { pid: CL.pid, nm: myName() });
  if (!data || data.error) { CL.editing = false; cloudBar(); if (first) rerender(); return false; }
  const mine = data.lock_user === CL.user.id, was = CL.editing;
  Object.assign(CL.row, data);
  if (mine && !was) { await refetch(); CL.editing = true; CL.lastAct = Date.now(); clearInterval(CL.beat); CL.beat = setInterval(heartbeat, 30e3); }
  if (!mine) CL.editing = false;
  if (first || mine !== was) rerender(); else cloudBar();
  return mine;
}
async function heartbeat() {
  if (!CL.editing) return clearInterval(CL.beat);
  if (Date.now() - CL.lastAct > IDLE_MAX) { await cloudRelease(); toast('Dejaste de editar por inactividad: el guion quedó libre para tus socios.'); return; }
  const { data } = await CL.sb.rpc('acquire_lock', { pid: CL.pid, nm: myName() });
  if (data && data.lock_user !== CL.user.id) { CL.editing = false; clearInterval(CL.beat); Object.assign(CL.row, data); toast('Perdiste el turno de edición: ' + (data.lock_name || 'otra persona') + ' está editando.'); rerender(); }
  else if (data) Object.assign(CL.row, data);
}
async function cloudRelease() {
  if (!CL.pid) return;
  if (CL.pushT) { clearTimeout(CL.pushT); CL.pushT = null; await cloudPush(); }
  clearInterval(CL.beat);
  if (CL.editing) { CL.editing = false; await CL.sb.rpc('release_lock', { pid: CL.pid }); if (CL.row) CL.row.lock_user = null; }
  rerender();
}
function cloudAfterSave() {
  if (!P?.cloud || !CL.editing || P.id !== CL.pid) return;
  clearTimeout(CL.pushT); setSaved('Guardando en la nube…'); CL.pushT = setTimeout(cloudPush, 900);
}
async function cloudPush() {
  CL.pushT = null; if (!P?.cloud || !CL.editing) return;
  const at = new Date().toISOString();
  const { data, error } = await CL.sb.from('projects').update({ data: cloudData(), title: P.title, updated_at: at, updated_by: CL.user.id, updated_by_name: myName() }).eq('id', P.id).select('id');
  if (error) { setSaved('Sin conexión: se reintentará', true); CL.pushT = setTimeout(cloudPush, 8000); return; }
  if (!data?.length) { CL.editing = false; clearInterval(CL.beat); toast('No se guardó en la nube: ya no tienes el turno de edición.'); await refetch(); rerender(); return; }
  CL.row.updated_at = at; setSaved('Guardado en la nube');
}
async function cloudLeave() {
  const pid = CL.pid; if (!pid) return;
  if (CL.pushT) { clearTimeout(CL.pushT); await cloudPush(); }
  if (MBL.t) { clearTimeout(MBL.t); await mbSync(); }
  await slPush();
  clearInterval(CL.beat); clearInterval(CL.tick);
  if (CL.editing) CL.sb.rpc('release_lock', { pid }).then(() => {}, () => {});
  if (CL.chan) CL.sb.removeChannel(CL.chan);
  mbLiveReset(); slReset();
  Object.assign(CL, { pid: null, row: null, editing: false, chan: null, comments: [], draft: null, reply: null });
  $('#cloudBar').hidden = true; cmtClose();
}
window.addEventListener('pagehide', () => {
  if (!CL.editing || !CL.pid || !CL.token) return;
  const h = { apikey: SB_KEY, Authorization: 'Bearer ' + CL.token, 'Content-Type': 'application/json' };
  if (CL.pushT) { const body = JSON.stringify({ data: cloudData(), title: P.title, updated_at: new Date().toISOString(), updated_by: CL.user.id, updated_by_name: myName() });
    if (body.length < 60000) fetch(`${SB_URL}/rest/v1/projects?id=eq.${encodeURIComponent(CL.pid)}`, { method: 'PATCH', keepalive: true, headers: h, body }); }
  fetch(`${SB_URL}/rest/v1/rpc/release_lock`, { method: 'POST', keepalive: true, headers: h, body: JSON.stringify({ pid: CL.pid }) });
});
function cloudTick() { if (!CL.pid) return clearInterval(CL.tick); cloudRejoin(); cloudBar(); }
function rerender() {
  if (!P) return;
  const sc = ['.main', '.paper-scroll', '.side', '.mb-stage'].map(s => [s, $(s)?.scrollTop]);
  if ($('#dialog').hidden === false) { cloudBar(); return; }
  render();
  sc.forEach(([s, v]) => { if (v != null && $(s)) $(s).scrollTop = v; });
}
// no recargar mientras alguien selecciona texto o escribe un comentario
function safeRerender() {
  const sel = getSelection(), busy = (sel.rangeCount && !sel.isCollapsed) || document.activeElement?.closest?.('#cmt,#dialog,#mbCtx') || MB.editing || MB.drag;
  clearTimeout(CL.rrT);
  if (busy) { CL.rrT = setTimeout(safeRerender, 1500); return; }
  rerender();
}
function cloudBar() {
  const b = $('#cloudBar'); if (!b) return; topButtons();
  if (!P?.cloud || !CL.row) { b.hidden = true; return; }
  const r = CL.row, other = lockFresh(r) && r.lock_user !== CL.user.id;
  let h;
  if (UI.view === 'moodboard' && MBL.ready) {
    const who = mbPeers().filter(p => p.view === 'moodboard').map(p => `<span class="pchip" style="--c:${p.color}">${esc(p.name)}</span>`).join('');
    h = CL.role === 'viewer' ? `<span class="dot"></span><span>Solo lectura: ves el moodboard en vivo y puedes comentar.</span>${who}`
      : `<span class="dot ed"></span><span>Moodboard en vivo: todos lo editan a la vez.</span>${who ? `<span class="muted">Aquí:</span>${who}` : ''}`;
  } else if (UI.view === 'guion' && slOn()) {
    const who = slPeers().map(p => `<span class="pchip" style="--c:${p.color}">${esc(p.name)}</span>`).join('');
    h = (CL.role === 'viewer' ? `<span class="dot"></span><span>Solo lectura: ves el guion en vivo y puedes comentar.</span>`
      : `<span class="dot ed"></span><span>Guion en vivo: todos escriben a la vez, cada quien en su línea.</span>`) + (who ? `<span class="muted">Aquí:</span>${who}` : '');
  } else if (CL.editing) h = `<span class="dot ed"></span><span>Estás editando. Tus socios lo ven en modo lectura.</span><button class="btn sm" data-release>Dejar de editar</button>`;
  else if (CL.role === 'viewer') h = `<span class="dot"></span><span>Solo lectura: puedes ver y comentar.</span>`;
  else if (other) h = `<span class="dot ro"></span><span><b>${esc(r.lock_name || 'Alguien')}</b> está editando. Estás en modo lectura: ves sus cambios en vivo y puedes comentar.</span>`;
  else h = `<span class="dot free"></span><span>Nadie está editando.</span><button class="btn sm pri" data-take>Editar</button>`;
  b.innerHTML = h; b.hidden = false;
  document.body.classList.toggle('ro', bodyRO());
}
$('#cloudBar').addEventListener('click', async e => {
  if (e.target.closest('[data-release]')) { await cloudRelease(); toast('Listo: el guion quedó libre para tus socios'); }
  if (e.target.closest('[data-take]')) { const ok = await tryLock(); if (!ok) toast('Otra persona tomó el turno antes'); }
});
let roToastAt = 0;
function roWarn() {
  if (Date.now() - CL.lastAct > 1500 || Date.now() - roToastAt < 4000) return;
  roToastAt = Date.now();
  toast(CL.role === 'viewer' ? 'Solo lectura: puedes comentar' : lockFresh(CL.row) ? `Modo lectura: ${CL.row.lock_name || 'otra persona'} está editando` : 'Pulsa «Editar» (abajo) para tomar el turno');
}

/* ---- Moodboard en vivo ----
   Cada elemento del tablero es una fila de mb_items: todos los socios con permiso lo editan a la vez, sin turno.
   Al soltar un elemento se guarda solo ese; mientras se arrastra, los demás lo ven moverse (broadcast).
   También se ven los cursores y lo que tiene seleccionado cada uno (presence). */
const MBL = { cid: uid(), ready: false, base: new Map(), t: null, busy: false, again: false, subOnce: false, lastTrack: '', curs: {}, wt: null };
const mbLive = () => !!(P?.cloud && MBL.ready && CL.pid === P.id && CL.role && CL.role !== 'viewer');
const bodyRO = () => isRO() && !(UI.view === 'moodboard' && mbLive());
const byZ = (a, b) => (a.z ?? 1e15) - (b.z ?? 1e15); // lo que aún no tiene z (recién creado) va arriba
const mbKey = (sid, id) => sid + '|' + id;
const PEER_COLORS = ['#ff6b4a', '#3e9bff', '#2fbf71', '#b56cff', '#f5a623', '#ff4fa3', '#00b8c4'];
const colorOf = s => PEER_COLORS[[...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 3) % PEER_COLORS.length];
function cloudData() { if (!MBL.ready) return P; const d = { ...P }; delete d.canvas; return d; }
// orden de capas: cada elemento lleva z; lo que no lo tiene (o quedó desordenado) se numera tras el anterior
function mbZ(items) { let prev = -Infinity; for (const it of items) { if (typeof it.z !== 'number' || it.z <= prev) it.z = prev === -Infinity ? 0 : prev + 1; prev = it.z; } }
const mbClean = it => { const o = { ...it }; delete o.loading; return o; };

async function mbLiveLoad() {
  const pid = CL.pid; if (!pid || !CL.sb) return;
  const { data, error } = await CL.sb.from('mb_items').select('sid,id,data,deleted').eq('project_id', pid);
  if (CL.pid !== pid || P?.id !== pid) return;
  if (error) { console.warn('moodboard en vivo no disponible:', error.message); MBL.ready = false; return; }
  const base = new Map();
  if (!data.length) {
    // primera vez en vivo: se suben los tableros que ya tenía el guion
    if (CL.role === 'viewer') { MBL.ready = true; MBL.base = base; return; }
    for (const sid of Object.keys(P.boards || {})) if (P.boards[sid]?.length) mbBoard(sid);
    const rows = [];
    for (const [sid, cv] of Object.entries(P.canvas || {})) {
      mbZ(cv.items);
      if (cv.bg && cv.bg !== 'paper') rows.push({ sid, id: '_board', data: { bg: cv.bg } });
      for (const it of cv.items) rows.push({ sid, id: it.id, data: mbClean(it) });
    }
    if (rows.length) {
      const at = new Date().toISOString();
      const { error: e2 } = await CL.sb.from('mb_items').upsert(rows.map(r => ({ project_id: pid, ...r, deleted: false, client: MBL.cid, updated_at: at })), { ignoreDuplicates: true });
      if (e2) { console.warn('mb seed', e2.message); MBL.ready = false; return; }
      rows.forEach(r => base.set(mbKey(r.sid, r.id), JSON.stringify(r.data)));
    }
    P.boards = {}; MBL.base = base; MBL.ready = true; return;
  }
  const canvas = {};
  for (const r of data) {
    if (r.deleted) continue;
    const cv = canvas[r.sid] ||= { bg: 'paper', items: [] };
    if (r.id === '_board') cv.bg = r.data?.bg || 'paper'; else cv.items.push(r.data);
    base.set(mbKey(r.sid, r.id), JSON.stringify(r.data));
  }
  for (const cv of Object.values(canvas)) cv.items.sort(byZ);
  P.canvas = canvas; P.boards = {}; MBL.base = base; MBL.ready = true;
  try { writeProject(P); } catch { }
}
async function mbReload() {
  if (MBL.t) { clearTimeout(MBL.t); await mbSync(); }
  await mbLiveLoad();
  if (UI.view === 'moodboard' && $('#mbBoard') && !MB.editing && !MB.drag) { mbSide(); mbDraw(); }
}
function mbLiveReset() {
  clearTimeout(MBL.t); clearTimeout(MBL.wt);
  Object.assign(MBL, { ready: false, base: new Map(), t: null, busy: false, again: false, subOnce: false, lastTrack: '', curs: {} });
}

/* guardar: se compara cada tablero con lo último que hay en la nube y se suben solo las diferencias */
function mbQueue() { clearTimeout(MBL.t); MBL.t = setTimeout(mbSync, 150); }
async function mbSync() {
  MBL.t = null; if (!mbLive()) return;
  if (MBL.busy) { MBL.again = true; return; }
  const pid = P.id, rows = [], seen = new Set();
  for (const [sid, cv] of Object.entries(P.canvas || {})) {
    mbZ(cv.items);
    const bk = mbKey(sid, '_board'), bj = JSON.stringify({ bg: cv.bg || 'paper' });
    if ((cv.bg || 'paper') !== 'paper' || MBL.base.has(bk)) { seen.add(bk); if (MBL.base.get(bk) !== bj) rows.push({ sid, id: '_board', data: { bg: cv.bg || 'paper' }, j: bj }); }
    for (const it of cv.items) {
      const k = mbKey(sid, it.id), d = mbClean(it), j = JSON.stringify(d); seen.add(k);
      if (MBL.base.get(k) !== j) rows.push({ sid, id: it.id, data: d, j });
    }
  }
  for (const k of MBL.base.keys()) if (!seen.has(k)) { const i = k.indexOf('|'); rows.push({ sid: k.slice(0, i), id: k.slice(i + 1), data: {}, del: true }); }
  if (!rows.length) { setSaved('Guardado en la nube'); return; }
  MBL.busy = true;
  const at = new Date().toISOString();
  const { error } = await CL.sb.from('mb_items').upsert(rows.map(r => ({ project_id: pid, sid: r.sid, id: r.id, data: r.data, deleted: !!r.del, client: MBL.cid, updated_at: at, updated_by: CL.user.id })));
  MBL.busy = false;
  if (P?.id !== pid) return;
  if (error) { setSaved('Sin conexión: se reintentará', true); MBL.t = setTimeout(mbSync, 5000); return; }
  rows.forEach(r => r.del ? MBL.base.delete(mbKey(r.sid, r.id)) : MBL.base.set(mbKey(r.sid, r.id), r.j));
  setSaved('Guardado en la nube');
  if (MBL.again) { MBL.again = false; mbQueue(); }
}

/* cambios que llegan de los socios */
function mbRemote(r) {
  if (!r || r.project_id !== CL.pid || !P?.canvas || r.client === MBL.cid) return;
  const k = mbKey(r.sid, r.id);
  if (r.deleted) MBL.base.delete(k); else MBL.base.set(k, JSON.stringify(r.data));
  const cv = P.canvas[r.sid] ||= { bg: 'paper', items: [] };
  const here = UI.view === 'moodboard' && MB.sid === r.sid && $('#mbBoard');
  clearTimeout(MBL.wt); MBL.wt = setTimeout(() => { try { if (P) writeProject(P); } catch { } }, 1500);
  if (r.id === '_board') {
    cv.bg = r.deleted ? 'paper' : r.data?.bg || 'paper';
    if (here) { mbSetBg(cv.bg); mbDrawConns(); const s = $('[data-mbsel="bg"]'); if (s) s.value = cv.bg; }
    return;
  }
  if (MB.sid === r.sid) MB.remote.add(r.id);
  const i = cv.items.findIndex(x => x.id === r.id);
  if (r.deleted) { if (i >= 0) cv.items.splice(i, 1); if (MB.sid === r.sid && MB.ids.includes(r.id)) MB.ids = MB.ids.filter(x => x !== r.id); }
  else if (i >= 0) {
    const it = cv.items[i], txt = it.text;
    for (const key of Object.keys(it)) delete it[key];
    Object.assign(it, r.data);
    if (MB.editing === r.id) it.text = txt; // lo que estoy escribiendo no se pisa
  } else cv.items.push(r.data);
  cv.items.sort(byZ); mbZ(cv.items);
  if (r.sid === MB_REG && UI.view === 'moodboard' && $('#mbBoard')) {
    // lista de tableros: si borraron el que estoy viendo, vuelvo al general
    if (!mbNames().has(MB.sid) && r.deleted && MB.sid === r.id) { UI.sid = 'general'; renderMoodboard(); toast('Un socio borró el tablero que estabas viendo'); }
    else mbSide();
  }
  if (here) mbLiveDraw(r.id);
}
function mbLiveDraw(id) {
  const board = $('#mbBoard'); if (!board) return;
  const cv = mbCv(), it = cv.items.find(x => x.id === id), el = board.querySelector(`.mb-item[data-id="${id}"]`);
  if (!it || it.type === 'conn') { el?.remove(); if (!cv.items.length && !MB.editing) mbDraw(); else { board.querySelector('.mb-empty')?.remove(); if (!document.activeElement?.closest?.('#mbCtx')) mbCtx(); mbSyncSel(); mbDrawConns(); } return; }
  if (MB.editing === id) { if (el) mbPlace(el, it); return; }
  const t = document.createElement('template'); t.innerHTML = mbItemHTML(it); const n = t.content.firstChild;
  el?.remove(); board.querySelector('.mb-empty')?.remove();
  const nel = cv.items.slice(cv.items.indexOf(it) + 1).map(x => board.querySelector(`.mb-item[data-id="${x.id}"]`)).find(Boolean);
  board.insertBefore(n, nel || $('#mbConns'));
  hydrate(n);
  if (MB.sel === id && !document.activeElement?.closest?.('#mbCtx')) mbCtx();
  mbSyncSel(); mbDrawConns();
}

/* arrastre en directo */
function throttle(fn, ms) {
  let last = 0, t = null, args;
  return (...a) => {
    args = a; const now = Date.now();
    if (now - last >= ms) { last = now; fn(...args); }
    else if (!t) t = setTimeout(() => { t = null; last = Date.now(); fn(...args); }, ms - (now - last));
  };
}
const mbSendMove = throttle(list => {
  if (!mbLive() || !CL.chan) return;
  // al mover muchos a la vez no se transmite el arrastre: llegan al soltar
  if (list.length <= 6) list.forEach(it => CL.chan.send({ type: 'broadcast', event: 'mv', payload: { sid: MB.sid, id: it.id, x: it.x, y: it.y, w: it.w, h: it.h, rot: it.rot || 0 } }));
}, 70);
function mbRemoteMove(m) {
  if (!m || !P?.canvas?.[m.sid]) return;
  const it = P.canvas[m.sid].items.find(x => x.id === m.id); if (!it || MB.drag === it.id) return;
  Object.assign(it, { x: m.x, y: m.y, w: m.w, h: m.h, rot: m.rot });
  if (UI.view === 'moodboard' && MB.sid === m.sid) { const el = $(`#mbBoard .mb-item[data-id="${m.id}"]`); if (el) mbPlace(el, it); }
}

/* quién está, cursores y selección de cada uno */
function mbPeers() {
  if (!CL.chan || !MBL.subOnce) return [];
  const st = CL.chan.presenceState(), out = [];
  for (const [k, metas] of Object.entries(st)) if (k !== MBL.cid && metas[0]) out.push({ k, ...metas[0] });
  return out;
}
function mbPresence() {
  if (!CL.chan || !MBL.subOnce || !CL.user || !MBL.ready) return;
  const on = UI.view === 'moodboard';
  const st = { name: myName(), color: colorOf(CL.user.id), view: UI.view, sid: on ? MB.sid : null, sel: on ? MB.sel : null, ...slPresence() };
  const j = JSON.stringify(st); if (j === MBL.lastTrack) return;
  MBL.lastTrack = j; Promise.resolve(CL.chan.track(st)).catch(() => { MBL.lastTrack = ''; });
}
const mbSendCur = throttle(pt => {
  if (!CL.chan || !MBL.subOnce) return;
  CL.chan.send({ type: 'broadcast', event: 'cur', payload: { k: MBL.cid, sid: MB.sid, x: pt ? Math.round(pt.x) : null, y: pt ? Math.round(pt.y) : null, name: myName(), color: colorOf(CL.user.id) } });
}, 60);
function mbRemoteCur(c) {
  if (!c?.k) return;
  clearTimeout(MBL.curs[c.k]?.t);
  if (c.x == null) delete MBL.curs[c.k];
  else MBL.curs[c.k] = { ...c, t: setTimeout(() => { delete MBL.curs[c.k]; mbCursDraw(); }, 8000) };
  mbCursDraw();
}
function mbCursPrune() {
  const live = new Set(Object.keys(CL.chan?.presenceState() || {}));
  for (const k of Object.keys(MBL.curs)) if (!live.has(k)) { clearTimeout(MBL.curs[k].t); delete MBL.curs[k]; }
  mbCursDraw();
}
function mbCursDraw() {
  const board = $('#mbBoard'); if (!board) return;
  const want = Object.values(MBL.curs).filter(c => c.sid === MB.sid && UI.view === 'moodboard');
  board.querySelectorAll('.mb-cur').forEach(n => { if (!want.some(c => c.k === n.dataset.k)) n.remove(); });
  for (const c of want) {
    let n = board.querySelector(`.mb-cur[data-k="${c.k}"]`);
    if (!n) { n = document.createElement('div'); n.className = 'mb-cur'; n.dataset.k = c.k; n.innerHTML = `<svg viewBox="0 0 16 20" width="16" height="20"><path d="M1 1l13 10-6 1 3 6-3 1-3-6-4 4z"/></svg><span></span>`; board.appendChild(n); }
    n.style.left = c.x + 'px'; n.style.top = c.y + 'px'; n.style.setProperty('--c', c.color);
    n.querySelector('span').textContent = c.name;
  }
}
function mbPeersDraw() {
  const board = $('#mbBoard'); if (!board) return;
  board.querySelectorAll('.mb-psel').forEach(n => n.remove());
  for (const p of mbPeers()) {
    if (p.view !== 'moodboard' || p.sid !== MB.sid || !p.sel) continue;
    const it = mbFind(p.sel), el = it && board.querySelector(`.mb-item[data-id="${it.id}"]`); if (!el) continue;
    const d = document.createElement('div'); d.className = 'mb-psel';
    d.style.cssText = `left:${it.x}px;top:${it.y}px;width:${it.w}px;height:${it.type === 'text' ? el.offsetHeight : it.h}px;transform:rotate(${it.rot || 0}deg);--c:${p.color}`;
    d.innerHTML = `<span>${esc(p.name)}</span>`; board.appendChild(d);
  }
  mbCursDraw();
}

/* ---- compartir ---- */
async function shareDialog() {
  if (!P.cloud) return cloudUpload(P.id);
  const d = $('#dialog'), owner = CL.role === 'owner';
  const load = async () => (await CL.sb.from('project_members').select('*').eq('project_id', P.id).order('added_at')).data || [];
  const draw = list => {
    d.innerHTML = `<div class="dialog"><h3>Compartir «${esc(P.title)}»</h3>
      <div class="mem"><span><b>${esc(CL.row.owner_email || '—')}</b></span><span class="muted">Dueño</span></div>
      ${list.map(m => `<div class="mem"><span>${esc(m.email)}</span>${owner ? `<select class="inp" data-role="${esc(m.email)}" style="width:auto"><option value="editor" ${m.role === 'editor' ? 'selected' : ''}>Puede editar</option><option value="viewer" ${m.role === 'viewer' ? 'selected' : ''}>Solo ver y comentar</option></select><button class="iconbtn" data-rmm="${esc(m.email)}" title="Quitar">×</button>` : `<span class="muted">${m.role === 'editor' ? 'Puede editar' : 'Solo ver'}</span>`}</div>`).join('')}
      ${owner ? `<label>Invitar por correo</label><div class="row" style="margin:0;flex-wrap:nowrap"><input class="inp" id="mEmail" type="email" placeholder="correo@ejemplo.com"><select class="inp" id="mRole" style="width:auto"><option value="editor">Puede editar</option><option value="viewer">Solo ver y comentar</option></select><button class="btn pri" data-addm>Invitar</button></div>
      <p class="muted" style="font-size:12.5px;margin:8px 0 0">Tu socio entra en <b>${esc((location.host + location.pathname).replace(/(\/index\.html|\/)$/, ''))}</b>, crea su cuenta <b>con ese mismo correo</b> y verá el guion en «En la nube».</p>` : '<p class="muted" style="font-size:12.5px">Solo el dueño puede invitar.</p>'}
      <div class="row"><button class="btn pri" data-x>Listo</button></div></div>`;
  };
  draw(await load()); d.hidden = false;
  d.onclick = async e => {
    if (e.target === d || e.target.closest('[data-x]')) { d.hidden = true; return; }
    if (e.target.closest('[data-addm]')) {
      const email = $('#mEmail').value.trim().toLowerCase();
      if (!/^\S+@\S+\.\S+$/.test(email)) return toast('Escribe un correo válido');
      if (email === CL.user.email) return toast('Ese eres tú');
      const { error } = await CL.sb.from('project_members').upsert({ project_id: P.id, email, role: $('#mRole').value });
      if (error) return toast('No se pudo invitar: ' + error.message);
      toast('Invitado: ' + email); draw(await load()); loadPeople();
    }
    const rm = e.target.closest('[data-rmm]');
    if (rm && confirm(`¿Quitar a ${rm.dataset.rmm}?`)) { await CL.sb.from('project_members').delete().eq('project_id', P.id).eq('email', rm.dataset.rmm); draw(await load()); }
  };
  d.onchange = async e => { const s = e.target.closest('[data-role]'); if (s) { await CL.sb.from('project_members').update({ role: s.value }).eq('project_id', P.id).eq('email', s.dataset.role); toast('Permiso cambiado'); } };
}

/* ---- comentarios ---- */
const VIEW_LABEL = { guion: 'Guion', desglose: 'Desglose', planos: 'Planos', rodaje: 'Plan de rodaje', presupuesto: 'Presupuesto', moodboard: 'Moodboard' };
async function loadComments() {
  if (!CL.pid) return;
  const { data } = await CL.sb.from('comments').select('*').eq('project_id', CL.pid).order('created_at');
  CL.comments = data || []; topButtons(); markCommented(); if (CL.open) cmtRender();
}
function sceneOfBlock(bid) { let sid = null; for (const b of P.blocks) { if (b.t === 'scene') sid = b.id; if (b.id === bid) return sid; } return null; }
function cmtWhere(c) {
  const sc = c.sid && getScenes().find(s => s.id === c.sid);
  return (VIEW_LABEL[c.view] || 'General') + (sc ? ` · Escena ${sc.num}` : '');
}
function markCommented() {
  const open = new Set(CL.comments.filter(c => !c.parent_id && !c.resolved && c.block).map(c => c.block));
  $$('#ed > .el').forEach(el => el.classList.toggle('has-cmt', open.has(el.dataset.id)));
  placeMarks();
}
// flechas en el margen del guion: señalan la línea comentada; clic = abre esos comentarios
function placeMarks() {
  const paper = $('.paper'), ed = $('#ed'); if (!paper || !ed) return;
  let lay = $('#cmarks', paper); if (!lay) { lay = document.createElement('div'); lay.id = 'cmarks'; paper.appendChild(lay); }
  if (!P?.cloud) { lay.innerHTML = ''; return; }
  const by = new Map();
  CL.comments.filter(c => !c.parent_id && !c.resolved && c.block).forEach(c => { if (!by.has(c.block)) by.set(c.block, []); by.get(c.block).push(c); });
  const pr = paper.getBoundingClientRect(); let lastTop = -99;
  lay.innerHTML = [...by].map(([bid, list]) => {
    const el = ed.querySelector(`[data-id="${bid}"]`); if (!el) return '';
    let top = el.getBoundingClientRect().top - pr.top - 2; if (top < lastTop + 30) top = lastTop + 30; lastTop = top;
    const who = [...new Set(list.map(c => c.author_name || '—'))].join(', ');
    return `<button class="cmark ${CL.focus === bid ? 'on' : ''}" data-cmark="${bid}" style="top:${top}px" title="${esc(who)}: ${esc(list[0].body.slice(0, 80))}"><span class="arr"></span><svg viewBox="0 0 16 16" width="13" height="13"><path d="M2 3h12v8H7l-3 3v-3H2z" fill="currentColor"/></svg>${list.length}</button>`;
  }).join('');
}
document.addEventListener('click', e => {
  const m = e.target.closest('[data-cmark]'); if (!m) return;
  CL.focus = m.dataset.cmark; cmtOpen(); placeMarks();
  setTimeout(() => $('.cm.focus')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 60);
});
window.addEventListener('resize', () => placeMarks());
function cmtOpen(draft) {
  if (!P?.cloud) return toast('Sube el guion a la nube para comentar');
  CL.open = true; if (draft) CL.draft = draft;
  CL.draft ||= { view: UI.view, sid: ['desglose', 'planos', 'moodboard', 'guion'].includes(UI.view) ? (UI.sid === 'general' ? null : UI.sid) : null };
  $('#cmt').hidden = false; document.body.classList.add('cmt-open'); cmtRender(); setTimeout(placeMarks, 0);
  loadPeople().catch(() => {});
  setTimeout(() => $('#cmtTxt')?.focus(), 30);
}
function cmtClose() { CL.open = false; CL.focus = null; CL.focusC = null; setTimeout(placeMarks, 0); const c = $('#cmt'); if (c) c.hidden = true; document.body.classList.remove('cmt-open'); }
const ago = t => { const s = (Date.now() - new Date(t)) / 1000; return s < 60 ? 'ahora' : s < 3600 ? `hace ${Math.floor(s / 60)} min` : s < 86400 ? `hace ${Math.floor(s / 3600)} h` : fmtDate(t); };
function cmtRender() {
  const box = $('#cmt'); if (!box || !CL.open || !CL.user) return;
  const all = CL.comments, roots = all.filter(c => !c.parent_id).reverse();
  const shown = roots.filter(c => CL.showRes || !c.resolved), nres = roots.filter(c => c.resolved).length;
  const canMod = c => c.author === CL.user.id || CL.role === 'owner';
  const one = c => `<div class="cm-body">${bodyHTML(c.body)}</div><div class="cm-meta"><b>${esc(c.author_name || '—')}</b> · ${ago(c.created_at)}${canMod(c) ? ` · <a data-cdelc="${c.id}">borrar</a>` : ''}</div>`;
  const d = CL.draft;
  box.innerHTML = `<div class="cm-h"><b>Comentarios</b><span class="spacer"></span>${nres ? `<label class="muted"><input type="checkbox" data-showres ${CL.showRes ? 'checked' : ''}> Resueltos (${nres})</label>` : ''}<button class="iconbtn" data-cclose title="Cerrar">×</button></div>
    <div class="cm-new">${d ? `<div class="cm-where">En: ${esc(cmtWhere(d))}${d.quote ? `<q>${esc(d.quote)}</q>` : ''}<button class="iconbtn" data-cnodraft title="Quitar">×</button></div>` : ''}
      <textarea class="inp" id="cmtTxt" rows="3" placeholder="Escribe un comentario… Usa @ para mencionar a alguien (Ctrl+Enter envía)"></textarea>
      <div class="row" style="margin-top:6px"><span class="muted" style="font-size:11.5px">Selecciona texto del guion para comentar esa parte.</span><span class="spacer"></span><button class="btn pri sm" data-csend>Comentar</button></div></div>
    <div class="cm-list">${shown.map(c => `<div class="cm ${c.resolved ? 'res' : ''} ${(CL.focus && c.block === CL.focus) || CL.focusC === c.id ? 'focus' : ''}" data-cid="${c.id}">
        <div class="cm-where link" data-cgo="${c.id}">${esc(cmtWhere(c))}${c.quote ? `<q>${esc(c.quote)}</q>` : ''}</div>${one(c)}
        ${all.filter(r => r.parent_id === c.id).map(r => `<div class="cm-reply">${one(r)}</div>`).join('')}
        ${CL.reply === c.id ? `<div class="cm-reply"><textarea class="inp" id="cmtRep" rows="2" placeholder="Responder…"></textarea><div class="row" style="margin-top:4px;justify-content:flex-end"><button class="btn sm" data-crcancel>Cancelar</button><button class="btn sm pri" data-crsend="${c.id}">Responder</button></div></div>` : ''}
        <div class="cm-acts"><a data-crep="${c.id}">Responder</a><a data-cres="${c.id}">${c.resolved ? 'Reabrir' : '✓ Resuelto'}</a></div></div>`).join('')
      || '<p class="muted" style="padding:10px">Aún no hay comentarios.</p>'}</div>`;
  if (CL.reply) $('#cmtRep')?.focus();
}
async function cmtSend(body, parent) {
  body = body.trim(); if (!body) return;
  const base = parent ? { parent_id: parent.id, view: parent.view, sid: parent.sid, block: parent.block } : { ...(CL.draft || { view: UI.view }) };
  const mentions = mentionsIn(body);
  const { error } = await CL.sb.from('comments').insert({ ...base, project_id: P.id, body, mentions, author: CL.user.id, author_name: myName() });
  if (error) return toast('No se pudo comentar: ' + error.message);
  if (!parent) CL.draft = null; CL.reply = null; await loadComments();
  if (mentions.length) toast('Avisado: ' + CL.people.filter(p => mentions.includes(p.email)).map(p => p.name).join(', '));
}
function cmtGo(c) {
  const show = () => {
    if (c.block) { const el = $(`#ed [data-id="${c.block}"]`); if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1600); } }
  };
  if (c.sid && (getScenes().some(s => s.id === c.sid) || mbReg().some(b => b.id === c.sid))) UI.sid = c.sid;
  if (c.view && c.view !== UI.view) { go(c.view); setTimeout(show, 120); } else { if (c.view !== 'guion') rerender(); show(); }
}
$('#cmt').addEventListener('click', async e => {
  const t = e.target, id = x => CL.comments.find(c => c.id === x);
  if (t.closest('[data-cclose]')) return cmtClose();
  if (t.closest('[data-cnodraft]')) { CL.draft = { view: UI.view }; return cmtRender(); }
  if (t.closest('[data-csend]')) return cmtSend($('#cmtTxt').value);
  if (t.closest('[data-crep]')) { CL.reply = t.closest('[data-crep]').dataset.crep; return cmtRender(); }
  if (t.closest('[data-crcancel]')) { CL.reply = null; return cmtRender(); }
  if (t.closest('[data-crsend]')) return cmtSend($('#cmtRep').value, id(t.closest('[data-crsend]').dataset.crsend));
  if (t.closest('[data-cres]')) { const c = id(t.closest('[data-cres]').dataset.cres); const { error } = await CL.sb.from('comments').update({ resolved: !c.resolved }).eq('id', c.id); if (error) toast(error.message); return loadComments(); }
  if (t.closest('[data-cdelc]')) { if (!confirm('¿Borrar este comentario?')) return; await CL.sb.from('comments').delete().eq('id', t.closest('[data-cdelc]').dataset.cdelc); return loadComments(); }
  if (t.closest('[data-cgo]')) return cmtGo(id(t.closest('[data-cgo]').dataset.cgo));
});
$('#cmt').addEventListener('change', e => { if (e.target.matches('[data-showres]')) { CL.showRes = e.target.checked; cmtRender(); } });
$('#cmt').addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (e.target.id === 'cmtTxt') cmtSend(e.target.value); if (e.target.id === 'cmtRep') cmtSend(e.target.value, CL.comments.find(c => c.id === CL.reply)); }
  e.stopPropagation();
});
// botón flotante «Comentar» al seleccionar texto del guion
document.addEventListener('mouseup', () => setTimeout(() => {
  const pop = $('#cmtpop'); if (!pop) return;
  const sel = getSelection(), ed = $('#ed');
  const ok = P?.cloud && ed && sel.rangeCount && !sel.isCollapsed && ed.contains(sel.anchorNode) && sel.toString().trim();
  if (!ok) { pop.hidden = true; return; }
  const r = sel.getRangeAt(0).getBoundingClientRect();
  pop.hidden = false; pop.style.left = Math.min(innerWidth - 130, r.right + 6) + 'px'; pop.style.top = Math.max(60, r.top - 36) + 'px';
}, 0));
$('#cmtpop').addEventListener('mousedown', e => {
  e.preventDefault();
  const sel = getSelection(); const el = (sel.anchorNode?.nodeType === 1 ? sel.anchorNode : sel.anchorNode?.parentElement)?.closest('.el');
  const quote = sel.toString().trim().replace(/\s+/g, ' ').slice(0, 200);
  $('#cmtpop').hidden = true;
  cmtOpen({ view: 'guion', sid: el ? sceneOfBlock(el.dataset.id) : null, block: el?.dataset.id || null, quote });
});
$('#cmtBtn').addEventListener('click', () => CL.open ? cmtClose() : cmtOpen());
$('#shareBtn').addEventListener('click', () => shareDialog());
$('#userBtn').addEventListener('click', async () => { await cloudInit(); CL.user ? accountDialog() : loginDialog(); });
app.addEventListener('click', async e => {
  if (P) return;
  const t = e.target;
  if (t.closest('[data-login]')) { e.stopPropagation(); return loginDialog(); }
  const up = t.closest('[data-up]'); if (up) { e.stopPropagation(); return cloudUpload(up.dataset.up); }
  const del = t.closest('[data-cdel]');
  if (del) {
    e.stopPropagation();
    if (!confirm('¿Borrar este guion de la nube? Tus socios dejarán de verlo. La copia de este navegador se queda.')) return;
    const { error } = await CL.sb.from('projects').delete().eq('id', del.dataset.cdel);
    if (error) return toast(error.message);
    const lp = loadProject(del.dataset.cdel); if (lp) { delete lp.cloud; writeProject(lp); }
    return renderHome();
  }
  const co = !t.closest('select') && t.closest('[data-copen]'); if (co) { e.stopPropagation(); location.hash = `#/p/${co.dataset.copen}/guion`; }
}, true);
/* ---- menciones (@persona) y avisos ---- */
async function upsertProfile() {
  if (!CL.user) return;
  await CL.sb.from('profiles').upsert({ id: CL.user.id, email: CL.user.email.toLowerCase(), name: myName() });
}
async function loadPeople() {
  if (!CL.pid) return;
  const mem = (await CL.sb.from('project_members').select('email').eq('project_id', CL.pid)).data || [];
  const emails = [...new Set([CL.row?.owner_email, ...mem.map(m => m.email)].filter(Boolean).map(e => e.toLowerCase()))];
  const prof = emails.length ? (await CL.sb.from('profiles').select('email,name').in('email', emails)).data || [] : [];
  CL.people = emails.map(e => ({ email: e, name: (prof.find(p => (p.email || '').toLowerCase() === e)?.name || e.split('@')[0]).trim() }));
}
const mentionsIn = body => (CL.people || []).filter(p => p.email !== CL.user.email.toLowerCase() && (body.includes('@' + p.name) || fold(body).includes('@' + fold(p.email.split('@')[0])))).map(p => p.email);
function bodyHTML(body) {
  let h = esc(body);
  [...(CL.people || [])].sort((a, b) => b.name.length - a.name.length).forEach(p => {
    const me = p.email === CL.user?.email?.toLowerCase();
    h = h.split('@' + esc(p.name)).join(`<span class="ment ${me ? 'me' : ''}" title="${esc(p.email)}">@${esc(p.name)}</span>`);
  });
  return h.replace(/\n/g, '<br>');
}
// lista al escribir @ en un comentario
const MP = { ta: null, items: [], i: 0, at: 0 };
function mentUpdate(ta) {
  const pop = $('#mentpop'); const pre = ta.value.slice(0, ta.selectionStart); const m = /(^|\s)@([^\s@]{0,30})$/.exec(pre);
  if (!m) { pop.hidden = true; MP.items = []; return; }
  const others = (CL.people || []).filter(p => p.email !== CL.user.email.toLowerCase());
  if (!others.length) {
    MP.items = []; pop.innerHTML = `<div class="ac-h" style="padding:8px 10px;font-size:12px;max-width:300px;white-space:normal">Aún no hay nadie más en este guion. Usa <b>Compartir</b> (arriba) para invitar a tus socios y podrás mencionarlos.</div>`;
    const r = ta.getBoundingClientRect(); pop.hidden = false; pop.style.left = r.left + 'px'; pop.style.top = (r.bottom + 4) + 'px'; pop.style.width = r.width + 'px'; return;
  }
  const q = fold(m[2]);
  MP.items = CL.people.filter(p => p.email !== CL.user.email.toLowerCase() && (fold(p.name).includes(q) || fold(p.email).includes(q))).slice(0, 6);
  if (!MP.items.length) { pop.hidden = true; return; }
  MP.ta = ta; MP.at = pre.length - m[2].length - 1; MP.i = Math.min(MP.i, MP.items.length - 1);
  pop.innerHTML = `<div class="ac-h">Mencionar a…</div>` + MP.items.map((p, i) => `<button data-mp="${i}" class="${i === MP.i ? 'on' : ''}"><b>${esc(p.name)}</b><span>${esc(p.email)}</span></button>`).join('');
  const r = ta.getBoundingClientRect(); pop.hidden = false;
  pop.style.left = r.left + 'px'; pop.style.top = (r.bottom + 4) + 'px'; pop.style.width = r.width + 'px';
}
function mentPick(i) {
  const p = MP.items[i], ta = MP.ta; if (!p || !ta) return;
  const v = ta.value, end = ta.selectionStart, ins = '@' + p.name + ' ';
  ta.value = v.slice(0, MP.at) + ins + v.slice(end);
  const c = MP.at + ins.length; ta.setSelectionRange(c, c); ta.focus();
  $('#mentpop').hidden = true; MP.items = [];
}
document.addEventListener('mousedown', e => { const b = e.target.closest('[data-mp]'); if (b) { e.preventDefault(); mentPick(+b.dataset.mp); } else if (!e.target.closest('#cmt')) $('#mentpop').hidden = true; });
$('#cmt').addEventListener('input', e => { if (e.target.matches('textarea')) mentUpdate(e.target); });
$('#cmt').addEventListener('keydown', e => {
  if (!MP.items.length || $('#mentpop').hidden) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); MP.i = (MP.i + (e.key === 'ArrowDown' ? 1 : MP.items.length - 1)) % MP.items.length; mentUpdate(e.target); e.stopImmediatePropagation(); }
  else if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') { e.preventDefault(); mentPick(MP.i); e.stopImmediatePropagation(); }
  else if (e.key === 'Escape') { $('#mentpop').hidden = true; MP.items = []; e.stopImmediatePropagation(); }
}, true);

// campana: menciones a mí en cualquier proyecto
async function loadMentions() {
  if (!CL.user) return;
  const me = CL.user.email.toLowerCase();
  const [{ data }, { data: prof }] = await Promise.all([
    CL.sb.from('comments').select('id,project_id,view,sid,block,quote,body,author,author_name,created_at,resolved,projects(title)').contains('mentions', [me]).order('created_at', { ascending: false }).limit(40),
    CL.sb.from('profiles').select('mentions_seen_at').eq('id', CL.user.id).maybeSingle()]);
  CL.mentions = (data || []).filter(c => c.author !== CL.user.id);
  CL.seenAt = prof?.mentions_seen_at ? new Date(prof.mentions_seen_at).getTime() : 0;
  bell();
}
function bell() {
  const b = $('#bellBtn'); if (!b) return;
  b.hidden = !CL.user;
  const n = (CL.mentions || []).filter(c => new Date(c.created_at).getTime() > CL.seenAt).length;
  b.innerHTML = `<svg viewBox="0 0 16 16" width="15" height="15"><path d="M8 1.5a4 4 0 0 0-4 4v2.6L2.6 10.5v1h10.8v-1L12 8.1V5.5a4 4 0 0 0-4-4zM6.3 12.5a1.8 1.8 0 0 0 3.4 0z" fill="currentColor"/></svg>${n ? `<b>${n}</b>` : ''}`;
  b.title = n ? `${n} menciones nuevas` : 'Menciones';
}
function bellDialog() {
  const d = $('#dialog'), list = CL.mentions || [];
  d.innerHTML = `<div class="dialog wide"><h3>Te mencionaron</h3><div class="ment-list">${list.map(c => `<button class="ment-it ${new Date(c.created_at).getTime() > CL.seenAt ? 'new' : ''}" data-mgo="${c.id}">
      <span class="muted">${esc(c.author_name || '—')} · ${ago(c.created_at)} · <b>${esc(c.projects?.title || 'Guion')}</b> · ${esc(VIEW_LABEL[c.view] || 'General')}${c.resolved ? ' · resuelto' : ''}</span>
      ${c.quote ? `<q>${esc(c.quote)}</q>` : ''}<span class="ment-body">${esc(c.body)}</span></button>`).join('') || '<p class="muted">Nadie te ha mencionado todavía.</p>'}</div>
    <div class="row"><button class="btn pri" data-x>Cerrar</button></div></div>`;
  d.hidden = false;
  CL.sb.from('profiles').update({ mentions_seen_at: new Date().toISOString() }).eq('id', CL.user.id).then(() => { CL.seenAt = Date.now(); bell(); });
  d.onclick = e => {
    if (e.target === d || e.target.closest('[data-x]')) { d.hidden = true; return; }
    const it = e.target.closest('[data-mgo]'); if (!it) return;
    const c = list.find(x => x.id === it.dataset.mgo); d.hidden = true;
    CL.goC = c;
    if (P?.id === c.project_id && CL.pid === c.project_id) focusComment(c);
    else location.hash = `#/p/${c.project_id}/${c.view || 'guion'}`;
  };
}
function focusComment(c) {
  CL.goC = null; CL.focus = c.block || null; CL.focusC = c.id; CL.showRes ||= !!c.resolved;
  cmtOpen(); cmtGo(c);
  setTimeout(() => $(`.cm[data-cid="${c.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 400);
}
let mentChan = null;
function mentionsLive() {
  if (mentChan) { CL.sb.removeChannel(mentChan); mentChan = null; }
  if (!CL.user) return;
  const me = CL.user.email.toLowerCase();
  mentChan = CL.sb.channel('ment-' + CL.user.id).on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'comments' }, ev => {
    const c = ev.new; if (!c.mentions?.includes(me) || c.author === CL.user.id) return;
    toast(`🔔 ${c.author_name || 'Alguien'} te mencionó: «${c.body.slice(0, 60)}»`); loadMentions();
  }).subscribe();
}
$('#bellBtn').addEventListener('click', () => bellDialog());

/* ================= Comentarios sobre la app (tabla feedback: se envían, no se leen desde la web) ================= */
const FB_KINDS = [['idea', 'Una idea o sugerencia'], ['error', 'Algo falla'], ['gusta', 'Algo que me gusta'], ['otro', 'Otra cosa']];
let fbDraft = { kind: 'idea', message: '', email: '' };
async function feedbackDialog() {
  await cloudInit();
  const d = $('#dialog');
  d.innerHTML = `<div class="dialog wide"><h3>Ayúdanos a mejorar</h3>
    <label>¿De qué se trata?</label><select class="inp" id="fbKind">${FB_KINDS.map(([v, t]) => `<option value="${v}" ${v === fbDraft.kind ? 'selected' : ''}>${t}</option>`).join('')}</select>
    <label>Cuéntanos</label><textarea class="inp" id="fbMsg" rows="6" maxlength="4000" placeholder="Qué estabas haciendo, qué pasó o qué te gustaría que hiciera…">${esc(fbDraft.message)}</textarea>
    <label>Tu correo (opcional, por si quieres respuesta)</label><input class="inp" id="fbEmail" type="email" maxlength="200" autocomplete="email" value="${esc(fbDraft.email || CL.user?.email || '')}">
    <p id="fbErr" style="color:var(--bad);min-height:1.2em;margin:8px 0 0;font-size:13px"></p>
    <div class="row"><button class="btn" data-x>Cancelar</button><button class="btn pri" data-ok>Enviar</button></div></div>`;
  d.hidden = false; $('#fbMsg').focus();
  const keep = () => { fbDraft = { kind: $('#fbKind').value, message: $('#fbMsg').value, email: $('#fbEmail').value.trim() }; };
  d.oninput = () => { if ($('#fbMsg')) keep(); };
  d.onkeydown = null;
  d.onclick = async e => {
    if (e.target === d || e.target.closest('[data-x]')) { d.hidden = true; return; }
    const ok = e.target.closest('[data-ok]'); if (!ok) return;
    keep();
    const message = fbDraft.message.trim();
    if (message.length < 5) { $('#fbErr').textContent = 'Escribe un poco más antes de enviar.'; return; }
    if (!CL.sb) { $('#fbErr').textContent = 'No hay conexión: revisa internet e inténtalo de nuevo.'; return; }
    $('#fbErr').textContent = ''; ok.disabled = true;
    const { error } = await CL.sb.from('feedback').insert({
      kind: fbDraft.kind, message, email: fbDraft.email || null, name: CL.user ? myName() : null,
      user_id: CL.user?.id || null, view: P ? UI.view : 'inicio', app_v: APP_V, agent: navigator.userAgent.slice(0, 300),
    });
    ok.disabled = false;
    if (error) { $('#fbErr').textContent = 'No se pudo enviar. Tu texto sigue aquí: inténtalo en un momento.'; return; }
    fbDraft = { kind: 'idea', message: '', email: '' }; d.hidden = true; toast('¡Gracias! Recibimos tu comentario.');
  };
}
document.addEventListener('click', e => { if (e.target.closest('[data-fb]')) feedbackDialog(); });

/* ================= Ficha de escena, locaciones y elenco ================= */
const sceneMeta = s => P.scenes[s.id] || {};
const locOf = s => (sceneMeta(s).loc || (s.loc === '—' ? '' : s.loc) || '').trim();
const setOf = s => (sceneMeta(s).set || locOf(s)).trim();
const dayNight = s => (/AMANECER|ATARDECER|ANOCHECER/i.exec(s.time)?.[0].toUpperCase()) || (s.night ? 'NOCHE' : /D[IÍ]A|DAY|MAÑANA|TARDE|MEDIOD/i.test(s.time) ? 'DÍA' : '');
function descOf(s) {
  const own = (sceneMeta(s).desc || '').trim(); if (own) return own;
  const a = (s.blocks.find(b => b.t === 'action' && b.x.trim())?.x || '').trim();
  return a.length > 220 ? a.slice(0, 217) + '…' : a;
}
const upList = list => { const m = new Map(); list.forEach(v => { const k = String(v).trim().toUpperCase(); if (k && !m.has(k)) m.set(k, String(v).trim()); }); return [...m.values()]; };
const catList = (s, ...keys) => upList(keys.flatMap(k => sceneMeta(s).bd?.[k] || []));
const sceneCast = s => upList([...s.chars, ...(sceneMeta(s).bd?.cast || [])]).map(x => x.toUpperCase());
function castSummary(scenes) {
  const m = new Map();
  scenes.forEach(s => sceneCast(s).forEach(n => { if (!m.has(n)) m.set(n, { name: n, sc: [] }); m.get(n).sc.push(s.num); }));
  return [...m.values()].sort((a, b) => b.sc.length - a.sc.length || a.name.localeCompare(b.name));
}
function locSummary(scenes) {
  const m = new Map();
  scenes.forEach(s => {
    const name = (locOf(s) || 'SIN LOCACIÓN').toUpperCase();
    if (!m.has(name)) m.set(name, { name, sets: new Map(), sc: [] });
    const l = m.get(name), set = setOf(s); l.sc.push(s.num); if (set) l.sets.set(set.toUpperCase(), set);
  });
  return [...m.values()];
}
const ROLES = ['principal', 'secundario', 'figurante', 'extra'];
function bdCastView(scenes) {
  const locs = locSummary(scenes), cast = castSummary(scenes);
  if (!scenes.length) return '<p class="muted">Escribe al menos una escena en la pestaña Guion.</p>';
  return `<p class="sub">Estas dos tablas salen en la segunda hoja del Excel de desglose.</p>
    <div class="card tbl-card"><table class="sum"><thead><tr><th style="width:24%">Locación</th><th style="width:24%">Sets</th><th style="width:90px">Escenas</th><th>Observaciones</th></tr></thead><tbody>
    ${locs.map(l => `<tr><td><b>${esc(l.name)}</b></td><td>${esc([...l.sets.values()].join(', '))}</td><td class="muted">${l.sc.join(', ')}</td><td><input class="inp" data-locnote="${esc(l.name)}" value="${esc(P.locNotes?.[l.name] || '')}" placeholder="Cómo debe ser, permisos, ubicación…"></td></tr>`).join('')}
    </tbody></table></div>
    <div class="card tbl-card"><table class="sum"><thead><tr><th style="width:24%">Personaje</th><th style="width:160px">Denominación</th><th style="width:90px">Cant. escenas</th><th>Breve perfil</th></tr></thead><tbody>
    ${cast.map(c => `<tr><td><b>${esc(c.name)}</b></td><td><select class="inp" data-role="${esc(c.name)}"><option value=""></option>${ROLES.map(r => `<option ${P.cast?.[c.name]?.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select></td><td class="muted">${c.sc.length}</td><td><input class="inp" data-profile="${esc(c.name)}" value="${esc(P.cast?.[c.name]?.profile || '')}" placeholder="Edad, físico, carácter…"></td></tr>`).join('') || '<tr><td colspan="4" class="muted">Aún no hay personajes.</td></tr>'}
    </tbody></table></div>`;
}
function bdFicha(s) {
  const m = meta(s.id);
  return `<div class="ficha">
    <label>Locación<input class="inp" data-ficha="loc" value="${esc(m.loc || '')}" placeholder="${esc(s.loc)}"></label>
    <label>Set<input class="inp" data-ficha="set" value="${esc(m.set || '')}" placeholder="${esc(locOf(s))}"></label>
    <label>Día dramático<input class="inp" data-ficha="dday" value="${esc(m.dday || '')}" placeholder="1, 2, 3…"></label>
    <label class="wide">Descripción corta de la escena<input class="inp" data-ficha="desc" value="${esc(m.desc || '')}" placeholder="${esc(descOf(s) || 'Qué pasa en la escena')}"></label>
  </div>`;
}
function bdFieldInput(t) {
  if (t.dataset.ficha) meta(UI.sid)[t.dataset.ficha] = t.value;
  else if (t.dataset.locnote != null) (P.locNotes ||= {})[t.dataset.locnote] = t.value;
  else if (t.dataset.role != null) ((P.cast ||= {})[t.dataset.role] ||= {}).role = t.value;
  else if (t.dataset.profile != null) ((P.cast ||= {})[t.dataset.profile] ||= {}).profile = t.value;
  else return false;
  save(); return true;
}

/* ================= Escaleta (tarjetas para reordenar) ================= */
function scriptUnits() {
  let cur = { type: 'pre', id: null, blocks: [] }; const units = [cur];
  for (const b of P.blocks) {
    if (b.t === 'scene' || b.t === 'act') { cur = { type: b.t, id: b.id, blocks: [b] }; units.push(cur); }
    else cur.blocks.push(b);
  }
  return units;
}
let escSnapAt = 0, escDrag = null;
function moveScene(id, targetId, after) {
  if (isRO()) return roWarn();
  if (id === targetId) return;
  syncNow();
  const units = scriptUnits(), i = units.findIndex(u => u.id === id); if (i < 0) return;
  const [u] = units.splice(i, 1), j = units.findIndex(x => x.id === targetId); if (j < 0) return;
  units.splice(j + (after ? 1 : 0), 0, u);
  const blocks = units.flatMap(x => x.blocks);
  if (blocks.every((b, k) => b === P.blocks[k])) return;
  if (Date.now() - escSnapAt > 5 * 60e3) { escSnapAt = Date.now(); saveVersion(P, 'Antes de reordenar la escaleta', true); }
  const order = scriptUnits().map(x => x.id), pid = P.id;
  P.blocks = blocks; save(); rerender();
  undoToast('Escena movida', () => {
    if (P?.id !== pid || isRO()) return;
    syncNow();
    const at = x => { const i = order.indexOf(x.id); return i < 0 ? order.length : i; };
    P.blocks = scriptUnits().sort((a, b) => at(a) - at(b)).flatMap(x => x.blocks); save(); rerender();
  });
}
/* arrastrar en la lista lateral de escenas (guion, desglose y planos) */
{
  let from = null;
  const item = e => e.target.closest?.('.scene-list .sc[data-sid]');
  const mark = () => $$('.sc.drop-a,.sc.drop-b').forEach(x => x.classList.remove('drop-a', 'drop-b'));
  const lower = (el, e) => { const r = el.getBoundingClientRect(); return e.clientY > r.top + r.height / 2; };
  app.addEventListener('dragstart', e => { const b = item(e); if (!b?.draggable) return; from = b.dataset.sid; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/glanx-scene', from); });
  app.addEventListener('dragover', e => { const b = from && item(e); if (!b) return; e.preventDefault(); mark(); b.classList.add(lower(b, e) ? 'drop-a' : 'drop-b'); });
  app.addEventListener('drop', e => { const b = from && item(e); if (!b) return; e.preventDefault(); const id = from; from = null; mark(); moveScene(id, b.dataset.sid, lower(b, e)); });
  app.addEventListener('dragend', () => { from = null; mark(); });
}
const ESC_COLORS = ['#f2b544', '#ef5b5b', '#ff6fae', '#a970ff', '#3e9bff', '#40c4aa', '#9bd149'];
const ESC_W = 270, ESC_GAP = 24, ESC_ROW = 390;
// imagen de la tarjeta: la elegida, si no la del primer plano, si no la del moodboard de la escena
const escImage = id => P.scenes[id]?.img || P.scenes[id]?.shots?.find(x => x.img)?.img || P.canvas?.[id]?.items?.find(x => x.img)?.img || P.boards?.[id]?.find(x => x.img)?.img || '';
const escMode = () => UI.escMode || (UI.escMode = localStorage.getItem('glanx.escMode') === 'mural' ? 'mural' : 'orden');

/* ---- crear, duplicar y borrar escenas ---- */
function putUnits(blocks, msg) { // cambia el guion dejando «Deshacer»
  const was = P.blocks, pid = P.id;
  P.blocks = blocks; save(); rerender();
  if (msg) undoToast(msg, () => { if (P?.id !== pid || isRO()) return; syncNow(); P.blocks = slOn() ? slUndoBlocks(was, blocks) : was; save(); rerender(); });
}
function placeNear(id, nearId) { // en el mural, la tarjeta nueva queda junto a la de origen
  const p = P.escPos?.[nearId]; if (p) P.escPos[id] = { x: p.x + 40, y: p.y + 40 };
}
function addScene(afterId) {
  if (isRO()) return roWarn();
  syncNow();
  const id = uid(), unit = [{ id, t: 'scene', x: 'INT. LUGAR - DÍA' }, { id: uid(), t: 'action', x: '' }];
  const units = scriptUnits(), i = units.findIndex(u => u.id === afterId);
  units.splice(i < 0 ? units.length : i + 1, 0, { id, type: 'scene', blocks: unit });
  placeNear(id, afterId); UI.escFocus = id; UI.escTag = '';
  putUnits(units.flatMap(u => u.blocks));
}
function duplicateScene(sid) {
  if (isRO()) return roWarn();
  syncNow();
  const units = scriptUnits(), i = units.findIndex(u => u.id === sid); if (i < 0) return;
  const ids = {}, blocks = units[i].blocks.map(b => { ids[b.id] = uid(); return { ...b, id: ids[b.id] }; });
  const id = ids[sid], m = JSON.parse(JSON.stringify(meta(sid)));
  (m.shots || []).forEach(sh => { sh.id = uid(); sh.parts = (sh.parts || []).filter(p => ids[p.b]).map(p => ({ ...p, b: ids[p.b] })); });
  P.scenes[id] = m; placeNear(id, sid);
  units.splice(i + 1, 0, { id, type: 'scene', blocks });
  putUnits(units.flatMap(u => u.blocks), 'Escena duplicada');
}
function deleteScene(sid) {
  if (isRO()) return roWarn();
  syncNow();
  const units = scriptUnits(), u = units.find(x => x.id === sid); if (!u) return;
  saveVersion(P, 'Antes de borrar una escena', true);
  const rest = units.filter(x => x !== u).flatMap(x => x.blocks);
  putUnits(rest.length ? rest : [{ id: uid(), t: 'action', x: '' }], 'Escena borrada con su texto');
}

/* ---- mural: posiciones libres que no cambian el guion ---- */
function escPositions(scenes) {
  const pos = P.escPos || {}, cols = 4, placed = scenes.filter(s => pos[s.id]);
  const base = placed.length ? Math.max(...placed.map(s => pos[s.id].y)) + ESC_ROW : 0;
  let k = 0;
  return Object.fromEntries(scenes.map(s => [s.id, pos[s.id] || { x: (k % cols) * (ESC_W + ESC_GAP), y: base + Math.floor(k++ / cols) * ESC_ROW }]));
}
// orden de lectura del mural: por filas, de izquierda a derecha
function muralOrder(scenes) {
  const pos = escPositions(scenes), list = scenes.map(s => ({ id: s.id, ...pos[s.id] })).sort((a, b) => a.y - b.y), rows = [];
  for (const c of list) { const r = rows[rows.length - 1]; if (r && c.y - r[0].y < 180) r.push(c); else rows.push([c]); }
  return rows.flatMap(r => r.sort((a, b) => a.x - b.x).map(c => c.id));
}
function applyMuralOrder() {
  if (isRO()) return roWarn();
  syncNow();
  const scenes = getScenes(), order = muralOrder(scenes);
  if (order.every((id, i) => scenes[i].id === id)) return toast('El guion ya está en ese orden');
  saveVersion(P, 'Antes de aplicar el orden del mural', true);
  const units = scriptUnits(), byId = new Map(units.map(u => [u.id, u])); let k = 0;
  // los actos se quedan en su sitio; las escenas se reparten en el orden del mural
  putUnits(units.map(u => u.type === 'scene' ? byId.get(order[k++]) : u).flatMap(u => u.blocks), 'Guion reordenado según el mural');
}

function renderEscaleta() {
  const scenes = getScenes(), byId = Object.fromEntries(scenes.map(s => [s.id, s]));
  const dayOf = id => { const L = P.days.findIndex(d => d.scenes?.includes(id)); return L < 0 ? '' : 'Día ' + (L + 1); };
  const units = scriptUnits().filter(u => u.type !== 'pre'), mural = escMode() === 'mural', ro = isRO();
  const tags = new Map(); scenes.forEach(s => { const m = P.scenes[s.id]; if (m?.tag && !tags.has(m.tag)) tags.set(m.tag, m.color || '#8e909b'); });
  if (UI.escTag && !tags.has(UI.escTag)) UI.escTag = '';
  const pos = mural ? escPositions(scenes) : null;
  const card = s => {
    const m = meta(s.id), img = escImage(s.id), raw = s.blocks && P.blocks.find(b => b.id === s.id)?.x || '';
    return `<article class="esc-card ${s.night ? 'night' : 'day'}${UI.escTag && m.tag !== UI.escTag ? ' dim' : ''}" data-esc="${s.id}" style="${m.color ? `--c:${m.color};` : ''}${mural ? `left:${pos[s.id].x}px;top:${pos[s.id].y}px` : ''}">
      <header><span class="esc-grip" draggable="${!ro && !mural}" title="Arrastra para mover"><span class="grip">⋮⋮</span><b>${s.num}</b></span><input class="esc-head" data-head="${s.id}" value="${esc(raw)}" placeholder="INT. LUGAR - DÍA" spellcheck="false"></header>
      <div class="esc-pic">${img ? `<img class="esc-img" data-img="${img}" data-big="${img}" alt="" draggable="false">` : ''}<span class="esc-pic-acts"><button data-pic="${s.id}">${img ? 'Cambiar' : '+ Imagen'}</button>${m.img ? `<button data-unpic="${s.id}">Quitar</button>` : ''}</span></div>
      <textarea class="inp" data-desc="${s.id}" rows="3" placeholder="${esc(descOf(s) || '¿Qué pasa en esta escena?')}">${esc(m.desc || '')}</textarea>
      <div class="esc-chars">${esc(sceneCast(s).join(', ')) || '<span class="muted">Sin personajes</span>'}</div>
      <div class="esc-tags"><input class="inp" data-tagname="${s.id}" value="${esc(m.tag || '')}" placeholder="Etiqueta (coro, acto 1…)" list="escTagList">
        <span class="esc-dots">${ESC_COLORS.map(c => `<button data-color="${c}" class="${m.color === c ? 'on' : ''}" style="background:${c}" title="Color" aria-label="Color"></button>`).join('')}</span></div>
      <footer><span>${fmtE(s.eighths)} pág.${m.shots.length ? ` · ${m.shots.length} planos` : ''}${dayOf(s.id) ? ' · ' + dayOf(s.id) : ''}</span><span class="spacer"></span>
        ${mural ? '' : '<button class="iconbtn" data-escmv="-1" title="Mover antes">←</button><button class="iconbtn" data-escmv="1" title="Mover después">→</button>'}
        <button class="iconbtn" data-escadd="${s.id}" title="Nueva escena después de esta">＋</button><button class="iconbtn" data-escdup="${s.id}" title="Duplicar escena">⧉</button><button class="iconbtn" data-escdel="${s.id}" title="Borrar escena">×</button>
        <button class="btn sm" data-open-scene="${s.id}">Abrir</button></footer>
    </article>`;
  };
  const empty = '<p class="muted">Aún no hay escenas. Pulsa «+ Escena» para empezar a armar la historia.</p>';
  const bar = `<div class="row esc-bar"><h1 class="vt">Escaleta</h1>
      <span class="seg"><button class="btn sm ${mural ? '' : 'pri'}" data-escmode="orden">Orden</button><button class="btn sm ${mural ? 'pri' : ''}" data-escmode="mural">Mural libre</button></span>
      <button class="btn sm" data-escadd="">+ Escena</button><span class="spacer"></span>
      ${mural ? '<button class="btn sm" data-escgrid title="Vuelve a acomodar las tarjetas según el guion">Acomodar</button><button class="btn sm pri" data-escapply title="Ordena el guion leyendo el mural por filas, de izquierda a derecha">Aplicar este orden al guion</button>' : `<span class="muted">${scenes.length} escenas · ${totalPages()} pág.</span>`}</div>
    ${tags.size ? `<div class="fbar esc-filter"><button class="fchip ${UI.escTag ? '' : 'on'}" data-esctag="">Todas</button>${[...tags].map(([t, c]) => `<button class="fchip ${UI.escTag === t ? 'on' : ''}" data-esctag="${esc(t)}"><i style="background:${c}"></i>${esc(t)}</button>`).join('')}</div>` : ''}
    <p class="sub">${mural ? 'Acomoda las tarjetas como quieras: el guion no cambia hasta que pulses «Aplicar este orden al guion» (se lee por filas, de izquierda a derecha). Arrastra el fondo para moverte; Ctrl + rueda para acercar.' : 'Arrastra una tarjeta por su número (o usa las flechas) y el guion se reordena con ella, con su desglose y planos.'}</p>
    <datalist id="escTagList">${[...tags.keys(), ...['Intro', 'Verso', 'Coro', 'Puente', 'Final', 'Acto 1', 'Acto 2', 'Acto 3'].filter(t => !tags.has(t))].map(t => `<option value="${esc(t)}">`).join('')}</datalist>`;
  app.innerHTML = mural
    ? `<section class="main esc-main mural">${bar}<div class="esc-board"><div class="esc-world">${scenes.map(card).join('')}</div>
        <div class="esc-zoom"><button data-z="out" title="Alejar">−</button><span id="escPct"></span><button data-z="in" title="Acercar">+</button><button data-z="fit">Ver todo</button></div>${scenes.length ? '' : empty}</div></section>`
    : `<section class="main esc-main"><div class="main-narrow" style="max-width:1250px">${bar}
        <div class="esc-grid">${units.map(u => u.type === 'act' ? `<div class="esc-act" data-esc="${u.id}">${esc(u.blocks[0].x || 'ACTO')}</div>` : byId[u.id] ? card(byId[u.id]) : '').join('') || empty}</div></div></section>`;
  hydrate();
  const main = $('.main');
  if (mural) escBoard(scenes);
  if (ro) $$('.esc-head,.esc-card textarea,.esc-tags input', main).forEach(x => x.readOnly = true);
  if (UI.escFocus) { const i = $(`[data-head="${UI.escFocus}"]`, main); UI.escFocus = null; if (i) { i.closest('.esc-card').scrollIntoView({ block: 'nearest', inline: 'nearest' }); i.focus({ preventScroll: true }); i.select(); } }

  main.addEventListener('input', e => {
    const t = e.target; if (isRO()) return;
    if (t.dataset.desc) meta(t.dataset.desc).desc = t.value;
    else if (t.dataset.head) { const b = P.blocks.find(x => x.id === t.dataset.head); b.x = t.value; delete b.h; }
    else return;
    save();
  });
  main.addEventListener('change', e => {
    const id = e.target.dataset.tagname; if (!id || isRO()) return;
    const m = meta(id), name = e.target.value.trim(); m.tag = name;
    if (name) { // la misma etiqueta usa el mismo color
      const same = Object.entries(P.scenes).find(([k, x]) => k !== id && x.tag === name && x.color && byId[k]);
      if (same) m.color = same[1].color; else if (!m.color) m.color = ESC_COLORS[tags.size % ESC_COLORS.length];
    }
    save(); setTimeout(() => { if (UI.view === 'escaleta') keepScroll(renderEscaleta); }, 0);
  });
  main.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('.esc-head,[data-tagname]')) e.target.blur(); });
  main.addEventListener('click', async e => {
    const t = a => e.target.closest(`[data-${a}]`), idOf = () => e.target.closest('[data-esc]')?.dataset.esc;
    if (t('escmode')) { UI.escMode = t('escmode').dataset.escmode; localStorage.setItem('glanx.escMode', UI.escMode); return renderEscaleta(); }
    if (t('esctag')) { UI.escTag = t('esctag').dataset.esctag; return keepScroll(renderEscaleta); }
    if (t('open-scene')) { UI.sid = UI.jump = t('open-scene').dataset.openScene; return go('guion'); }
    if (t('big')) return openImage(await imgGet(t('big').dataset.big));
    if (t('escadd')) return addScene(t('escadd').dataset.escadd);
    if (t('escdup')) return duplicateScene(t('escdup').dataset.escdup);
    if (t('escdel')) return deleteScene(t('escdel').dataset.escdel);
    if (t('escapply')) return applyMuralOrder();
    if (t('escgrid')) { if (isRO()) return roWarn(); const was = P.escPos; P.escPos = {}; UI.escCam = null; save(); renderEscaleta(); return undoToast('Tarjetas acomodadas', () => { P.escPos = was; UI.escCam = null; save(); rerender(); }); }
    if (isRO()) return;
    if (t('color')) { const m = meta(idOf()), c = t('color').dataset.color; m.color = m.color === c ? '' : c;
      if (m.tag) Object.values(P.scenes).forEach(x => { if (x.tag === m.tag) x.color = m.color; });
      save(); return keepScroll(renderEscaleta); }
    if (t('pic')) { const id = t('pic').dataset.pic, [f] = await pickFiles('image/*'); if (!f) return; try { meta(id).img = await storeImage(f); } catch (err) { return toast(err.message); } save(); return keepScroll(renderEscaleta); }
    if (t('unpic')) { const m = meta(t('unpic').dataset.unpic), was = m.img; m.img = ''; save(); keepScroll(renderEscaleta); return undoToast('Imagen quitada', () => { m.img = was; save(); rerender(); }); }
    const mv = t('escmv'); if (!mv) return;
    const id = idOf(), all = scriptUnits().filter(u => u.type !== 'pre'), to = all[all.findIndex(u => u.id === id) + +mv.dataset.escmv];
    if (to) moveScene(id, to.id, +mv.dataset.escmv > 0);
  });
  if (mural) return;
  const mark = () => $$('.drop-a,.drop-b', main).forEach(x => x.classList.remove('drop-a', 'drop-b'));
  const side = (el, e) => { const r = el.getBoundingClientRect(); return el.classList.contains('esc-act') ? e.clientY > r.top + r.height / 2 : e.clientX > r.left + r.width / 2; };
  main.addEventListener('dragstart', e => {
    const h = e.target.closest?.('.esc-grip'); if (!h) return;
    const c = h.closest('.esc-card'); escDrag = c.dataset.esc; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/glanx-scene', escDrag); e.dataTransfer.setDragImage(c, 20, 14);
  });
  main.addEventListener('dragover', e => { const t = e.target.closest('[data-esc]'); if (!escDrag || !t) return; e.preventDefault(); mark(); t.classList.add(side(t, e) ? 'drop-a' : 'drop-b'); });
  main.addEventListener('drop', e => { const t = e.target.closest('[data-esc]'); if (!escDrag || !t) return; e.preventDefault(); const id = escDrag; escDrag = null; mark(); moveScene(id, t.dataset.esc, side(t, e)); });
  main.addEventListener('dragend', () => { escDrag = null; mark(); });
}
/* lienzo del mural: mover tarjetas, desplazarse y acercar */
function escBoard(scenes) {
  const board = $('.esc-board'), world = $('.esc-world');
  const apply = () => { const c = UI.escCam; world.style.transform = `translate(${c.x}px,${c.y}px) scale(${c.z})`; board.style.backgroundPosition = `${c.x}px ${c.y}px`; board.style.backgroundSize = `${24 * c.z}px ${24 * c.z}px`; $('#escPct').textContent = Math.round(c.z * 100) + ' %'; };
  const zoom = (z, cx = board.clientWidth / 2, cy = board.clientHeight / 2) => {
    const c = UI.escCam, nz = Math.max(.25, Math.min(1.6, z));
    c.x = cx - (cx - c.x) * nz / c.z; c.y = cy - (cy - c.y) * nz / c.z; c.z = nz; apply();
  };
  const fit = () => {
    const cards = $$('.esc-card', world); if (!cards.length) { UI.escCam = { x: 20, y: 20, z: 1 }; return apply(); }
    const x0 = Math.min(...cards.map(c => c.offsetLeft)), y0 = Math.min(...cards.map(c => c.offsetTop));
    const w = Math.max(...cards.map(c => c.offsetLeft + c.offsetWidth)) - x0, h = Math.max(...cards.map(c => c.offsetTop + c.offsetHeight)) - y0;
    const z = Math.max(.35, Math.min(1, (board.clientWidth - 40) / w, (board.clientHeight - 40) / h));
    UI.escCam = { z, x: Math.max(20, (board.clientWidth - w * z) / 2) - x0 * z, y: 20 - y0 * z }; apply();
  };
  if (!UI.escCam || UI.escCam.pid !== P.id) { fit(); UI.escCam.pid = P.id; } else apply();
  board.addEventListener('click', e => {
    const b = e.target.closest('[data-z]'); if (!b) return;
    if (b.dataset.z === 'fit') { fit(); UI.escCam.pid = P.id; } else zoom(UI.escCam.z * (b.dataset.z === 'in' ? 1.2 : 1 / 1.2));
  });
  board.addEventListener('wheel', e => {
    if (e.target.closest('textarea') && !e.ctrlKey) return;
    e.preventDefault(); const r = board.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) zoom(UI.escCam.z * Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * .004), e.clientX - r.left, e.clientY - r.top);
    else { UI.escCam.x -= e.shiftKey ? e.deltaY : e.deltaX; UI.escCam.y -= e.shiftKey ? 0 : e.deltaY; apply(); }
  }, { passive: false });
  let drag = null;
  board.addEventListener('pointerdown', e => {
    if (e.button > 1 || e.target.closest('input,textarea,button,select,.esc-zoom')) return;
    const card = !isRO() && e.button === 0 && e.target.closest('.esc-card');
    if (e.target.closest('.esc-card') && !card) return;
    drag = { card, x: e.clientX, y: e.clientY, moved: false, ox: card ? card.offsetLeft : UI.escCam.x, oy: card ? card.offsetTop : UI.escCam.y };
    board.setPointerCapture(e.pointerId); e.preventDefault(); document.activeElement?.blur?.();
  });
  board.addEventListener('pointermove', e => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    if (drag.card) { drag.card.classList.add('moving'); drag.card.style.left = drag.ox + dx / UI.escCam.z + 'px'; drag.card.style.top = drag.oy + dy / UI.escCam.z + 'px'; }
    else { UI.escCam.x = drag.ox + dx; UI.escCam.y = drag.oy + dy; apply(); }
  });
  const end = e => {
    if (!drag) return; const d = drag; drag = null;
    if (!d.moved) { const img = e.type === 'pointerup' && document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-big]'); if (img) imgGet(img.dataset.big).then(openImage); return; }
    if (!d.card) return;
    d.card.classList.remove('moving');
    // al mover una por primera vez se fijan todas, para que las demás no salten
    const all = escPositions(scenes); all[d.card.dataset.esc] = { x: Math.round(d.card.offsetLeft), y: Math.round(d.card.offsetTop) };
    P.escPos = all; save();
  };
  board.addEventListener('pointerup', end); board.addEventListener('pointercancel', end);
}

/* ================= Diálogos por personaje ================= */
function dialogueData(scenes = getScenes()) {
  const map = new Map();
  const get = n => map.get(n) || map.set(n, { name: n, lines: [], words: 0, sc: new Set() }).get(n);
  for (const s of scenes) {
    sceneCast(s).forEach(n => get(n).sc.add(s.num));
    let who = '', paren = '', prev = null;
    for (const b of s.blocks) {
      if (b.t === 'character') { who = cleanChar(b.x); paren = ''; }
      else if (b.t === 'paren') paren = b.x.trim();
      else if (b.t === 'dialogue' && who && b.x.trim()) {
        const c = get(who), text = b.x.trim(); c.sc.add(s.num);
        c.lines.push({ s, paren, text, cue: prev && prev.who !== who ? prev : null });
        c.words += text.split(/\s+/).length; prev = { who, text }; paren = '';
      } else who = '';
    }
  }
  return [...map.values()].sort((a, b) => b.words - a.words || b.sc.size - a.sc.size);
}
const talkTime = w => fmtDur(w / 150 * 60);
function dialogueSheet(c) {
  let last = null;
  return c.lines.map(l => {
    const head = l.s === last ? '' : `<h4>${l.s.num}. ${esc(l.s.heading)}</h4>`; last = l.s;
    return `${head}<div class="dlg-l">${l.cue ? `<div class="dlg-cue"><b>${esc(l.cue.who)}:</b> ${esc(l.cue.text.length > 110 ? '…' + l.cue.text.slice(-107) : l.cue.text)}</div>` : ''}<div class="dlg-t">${l.paren ? `<i>${esc(l.paren)}</i> ` : ''}${esc(l.text)}</div></div>`;
  }).join('') || '<p class="muted">Este personaje no tiene diálogos.</p>';
}
function dialogueTable(data) {
  const total = data.reduce((a, c) => a + c.words, 0) || 1;
  return `<table class="sum"><thead><tr><th>Personaje</th><th class="num">Intervenciones</th><th class="num">Palabras</th><th class="num">% del diálogo</th><th class="num">Tiempo aprox.</th><th>Escenas</th></tr></thead><tbody>
    ${data.map(c => `<tr data-who="${esc(c.name)}"><td><b>${esc(c.name)}</b></td><td class="num">${c.lines.length}</td><td class="num">${c.words}</td><td class="num">${Math.round(c.words / total * 100)} %</td><td class="num">${c.words ? talkTime(c.words) : '—'}</td><td class="muted">${[...c.sc].sort((a, b) => a - b).join(', ')}</td></tr>`).join('')}</tbody></table>`;
}
function renderDialogos() {
  const scenes = getScenes(), data = dialogueData(scenes), c = data.find(x => x.name === UI.who);
  if (!c) UI.who = null;
  app.innerHTML = `<div class="layout"><aside class="side"><div class="side-head">Personajes <span>${data.length}</span></div><div class="scene-list">
      <button class="sc ${!c ? 'on' : ''}" data-who=""><b>★</b><span>Todos (resumen)</span><i></i></button>
      ${data.map(x => `<button class="sc ${x === c ? 'on' : ''}" data-who="${esc(x.name)}"><b></b><span>${esc(x.name)}</span><i>${x.lines.length || ''}</i></button>`).join('')}</div></aside>
    <section class="main"><div class="main-narrow">
      <div class="row" style="margin-bottom:14px"><h1 class="vt">${c ? esc(c.name) : 'Diálogos por personaje'}</h1><span class="spacer"></span>
        <button class="btn sm" data-dlgpdf>${c ? 'Hoja de ensayo (PDF)' : 'PDF'}</button><button class="btn sm" data-xl="dialogos">Excel</button></div>
      ${c ? `<p class="sub">${c.lines.length} intervenciones · ${c.words} palabras · ${talkTime(c.words)} hablando aprox. · ${c.sc.size} escenas. En gris, el pie: lo último que dice la otra persona antes de cada réplica.</p><div class="card dlg">${dialogueSheet(c)}</div>`
        : data.length ? `<p class="sub">Toca un personaje para ver solo sus diálogos con el pie de cada uno. El tiempo se calcula a 150 palabras por minuto.</p><div class="card tbl-card dlg-sum">${dialogueTable(data)}</div>` : '<p class="muted">Aún no hay personajes. En el guion usa el tipo «Personaje» y debajo «Diálogo».</p>'}
    </div></section></div>`;
  $('.layout').addEventListener('click', e => {
    if (e.target.closest('[data-dlgpdf]')) return exportPDF(['dialogos']);
    const w = e.target.closest('[data-who]'); if (w) { UI.who = w.dataset.who || null; renderDialogos(); }
  });
}

/* ---- para el PDF ---- */
function prEscaleta(scenes) {
  return scenes.length ? `<table class="pr-table"><thead><tr><th>Esc.</th><th>Imagen</th><th>Encabezado</th><th>Qué pasa</th><th>Personajes</th><th>Pág.</th></tr></thead><tbody>${scenes.map(s => { const m = P.scenes[s.id] || {}, img = escImage(s.id); return `<tr><td class="pr-strip ${stripClass(s)}"><b>${s.num}</b></td><td>${img ? `<img class="pr-thumb" data-img="${img}" alt="">` : ''}</td><td>${esc(s.heading)}${m.tag ? `<div class="pr-el"><b${m.color ? ` style="border-bottom:3px solid ${m.color}"` : ''}>${esc(m.tag)}</b></div>` : ''}</td><td>${esc(descOf(s))}</td><td>${esc(sceneCast(s).join(', '))}</td><td>${fmtE(s.eighths)}</td></tr>`; }).join('')}</tbody></table>` : '<p>Aún no hay escenas.</p>';
}
function prDialogos(scenes) {
  const data = dialogueData(scenes), c = UI.view === 'dialogos' && data.find(x => x.name === UI.who);
  if (c) return `<h2>${esc(c.name)}</h2><div class="dlg">${dialogueSheet(c)}</div>`;
  return data.length ? dialogueTable(data) : '<p>Aún no hay personajes.</p>';
}

/* ================= Excel (.xlsx) ================= */
const XS = { // estilo: [negrita, tamaño, color de letra, relleno, alineación, formato, borde]
  title: [1, 15, '', '', 'left', 0, 0], sub: [0, 10, '595959', '', 'left', 0, 0],
  head: [1, 10, 'FFFFFF', '1F1F1F', 'center', 0, 1], txt: [0, 10, '', '', 'left', 0, 1], ctr: [0, 10, '', '', 'center', 0, 1],
  num: [0, 10, '', '', 'right', 0, 1], money: [0, 10, '', '', 'right', 'm', 1], bold: [1, 10, '', '', 'left', 0, 1], boldm: [1, 10, '', '', 'right', 'm', 1],
  stage: [1, 11, 'FFFFFF', '3A3A3A', 'left', 0, 1], stagem: [1, 11, 'FFFFFF', '3A3A3A', 'right', 'm', 1],
  cat: [1, 10, '', 'FBE6B8', 'left', 0, 1], catm: [1, 10, '', 'FBE6B8', 'right', 'm', 1],
  tot: [1, 12, '', 'F2B544', 'left', 0, 1], totm: [1, 12, '', 'F2B544', 'right', 'm', 1], input: [0, 10, '', 'FFF9DB', 'right', 'm', 1]
};
const colName = i => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + i % 26);
async function xlsxBlob(sheets, decimals) {
  await loadScript(LIBS.zip);
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PK = 'http://schemas.openxmlformats.org/package/2006', CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const names = Object.keys(XS), fonts = ['<font><sz val="10"/><name val="Arial"/></font>'], fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  const idx = (arr, x) => { let i = arr.indexOf(x); if (i < 0) i = arr.push(x) - 1; return i; };
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>', ...names.map(k => {
    const [b, sz, color, fill, h, fmt, border] = XS[k];
    const f = idx(fonts, `<font>${b ? '<b/>' : ''}<sz val="${sz}"/>${color ? `<color rgb="FF${color}"/>` : ''}<name val="Arial"/></font>`);
    const fl = fill ? idx(fills, `<fill><patternFill patternType="solid"><fgColor rgb="FF${fill}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const nf = fmt === 'm' ? (decimals ? 4 : 3) : fmt;
    return `<xf numFmtId="${nf}" fontId="${f}" fillId="${fl}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${h}" vertical="${border ? 'top' : 'center'}" wrapText="${border ? 1 : 0}"/></xf>`;
  })];
  const side = n => `<${n} style="thin"><color rgb="FFBFBFBF"/></${n}>`;
  const styles = `${head}<styleSheet xmlns="${NS}"><fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${side('left')}${side('right')}${side('top')}${side('bottom')}<diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const xmlCell = (ref, c) => {
    if (c == null) return '';
    const o = typeof c === 'object' ? c : { v: c };
    const st = names.indexOf(o.s || (typeof o.v === 'number' ? 'num' : 'txt')) + 1;
    if (o.f) return `<c r="${ref}" s="${st}"><f>${xmlEsc(o.f)}</f>${typeof o.v === 'number' ? `<v>${o.v}</v>` : ''}</c>`;
    if (o.v === '' || o.v == null) return `<c r="${ref}" s="${st}"/>`;
    return typeof o.v === 'number' ? `<c r="${ref}" s="${st}"><v>${o.v}</v></c>` : `<c r="${ref}" s="${st}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(o.v)}</t></is></c>`;
  };
  const sheetXml = sh => {
    const rows = sh.rows.map((r, i) => {
      if (!r) return '';
      const lines = Math.max(1, ...r.map((c, k) => { const v = c && typeof c === 'object' ? c.v : c; const s = c?.s || ''; return typeof v === 'string' && !['title', 'sub', 'stage'].includes(s) ? v.split('\n').reduce((a, l) => a + Math.max(1, Math.ceil(l.length * 1.05 / (sh.cols[k] || 10))), 0) : 1; }));
      return `<row r="${i + 1}"${lines > 1 ? ` ht="${Math.min(400, lines * 13 + 3)}" customHeight="1"` : ''}>${r.map((c, k) => xmlCell(colName(k) + (i + 1), c)).join('')}</row>`;
    }).join('');
    const [col, row] = sh.freeze || [0, 0];
    const pane = row ? `<pane ${col ? `xSplit="${col}" ` : ''}ySplit="${row}" topLeftCell="${colName(col)}${row + 1}" activePane="${col ? 'bottomRight' : 'bottomLeft'}" state="frozen"/>` : '';
    return `${head}<worksheet xmlns="${NS}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="13.5"/>
<cols>${sh.cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${rows}</sheetData>
${sh.merges?.length ? `<mergeCells count="${sh.merges.length}">${sh.merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : ''}
${sh.list ? `<dataValidations count="1"><dataValidation type="list" allowBlank="1" showErrorMessage="0" sqref="${sh.list.ref}"><formula1>"${sh.list.values.join(',')}"</formula1></dataValidation></dataValidations>` : ''}
<pageMargins left="0.3" right="0.3" top="0.4" bottom="0.4" header="0.2" footer="0.2"/><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`;
  };
  const z = new JSZip();
  z.file('[Content_Types].xml', `${head}<Types xmlns="${PK}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT}.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${CT}.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="${CT}.styles+xml"/></Types>`);
  z.file('_rels/.rels', `${head}<Relationships xmlns="${PK}/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  z.file('xl/workbook.xml', `${head}<workbook xmlns="${NS}" xmlns:r="${R}"><sheets>${sheets.map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr fullCalcOnLoad="1"/></workbook>`);
  z.file('xl/_rels/workbook.xml.rels', `${head}<Relationships xmlns="${PK}/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${R}/styles" Target="styles.xml"/></Relationships>`);
  z.file('xl/styles.xml', styles);
  sheets.forEach((s, i) => z.file(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)));
  return z.generateAsync({ type: 'blob', mimeType: CT + '.sheet' });
}
const headRow = list => list.map(v => ({ v, s: 'head' }));
const todayLong = () => new Date().toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric' });
const XL_DOCS = {
  // formato de «desglose general» de productora: una fila por escena, más locaciones y actores
  desglose() {
    const scenes = getScenes(); if (!scenes.length) return null;
    const join = a => a.join(' - ');
    const main = { name: 'DESGLOSE GENERAL', cols: [6, 24, 20, 11, 8, 15, 46, 26, 22, 34, 24, 24, 24, 20, 30], freeze: [3, 3], rows: [
      [null, { v: `Escenas en guion: ${scenes.length}`, s: 'title' }, null, null, null, null, { v: 'DESGLOSE GENERAL', s: 'title' }],
      [null, { v: `${P.author || 'Glanx Studio'} · ${todayLong()}`, s: 'sub' }, null, null, null, null, { v: `PROYECTO: ${P.title.toUpperCase()}`, s: 'title' }],
      headRow(['ESC', 'LOCACIÓN', 'SET', 'DÍA/NOCHE', 'INT/EXT', 'DÍA DRAMÁTICO', 'DESCRIPCIÓN', 'PERSONAJES', 'EXTRAS', 'REQUERIMIENTOS DE ARTE', 'ANIMALES Y VEHÍCULOS EN ESCENA', 'EFECTOS VISUALES', 'EFECTOS SONOROS', 'EQUIPO ESPECIAL', 'NOTAS']),
      ...scenes.map(s => [{ v: s.num, s: 'ctr' }, locOf(s).toUpperCase(), setOf(s), { v: dayNight(s), s: 'ctr' }, { v: s.ie, s: 'ctr' }, { v: sceneMeta(s).dday || '', s: 'ctr' }, descOf(s),
        sceneCast(s).join('\n'), join(catList(s, 'extras')), join(catList(s, 'props', 'art', 'wardrobe', 'makeup')), join(catList(s, 'animals', 'vehicles')), join(catList(s, 'sfx', 'vfx')), join(catList(s, 'sound')), join(catList(s, 'equip')), sceneMeta(s).notes || ''])
    ] };
    const locs = locSummary(scenes), cast = castSummary(scenes), n = Math.max(locs.length, cast.length);
    const second = { name: 'LOCACIONES Y ACTORES', cols: [28, 36, 36, 3, 28, 15, 12, 50], freeze: [0, 2], rows: [
      [{ v: `PROYECTO: ${P.title.toUpperCase()}`, s: 'title' }],
      [...headRow(['Locaciones', 'Sets', 'Observaciones']), null, ...headRow(['Personajes', 'Denominación', 'Cantidad de escenas', 'Breve perfil'])],
      ...Array.from({ length: n }, (_, i) => {
        const l = locs[i], c = cast[i], info = c && P.cast?.[c.name];
        return [l ? l.name : null, l ? [...l.sets.values()].map((x, k) => `${k + 1}. ${x}`).join('\n') : null, l ? P.locNotes?.[l.name] || '' : null, null,
          c ? c.name : null, c ? info?.role || '' : null, c ? { v: c.sc.length, s: 'ctr' } : null, c ? info?.profile || '' : null];
      })
    ] };
    return { file: 'desglose-general', sheets: [main, second] };
  },
  // formato de presupuesto por etapas (como el del FDC), con fórmulas
  presupuesto() {
    const B = P.budget, cop = B.currency === 'COP', rate = num(B.usd);
    const m = (v, s = 'money', f) => ({ v, s, f });
    const rows = [], cols = [8, 58, 12, 11, 17, 17, 18, 19, ...(cop ? [16] : []), 17];
    const REAL = cop ? 'J' : 'I';
    const put = r => rows.push(r) && rows.length;
    put([null, { v: `PRESUPUESTO — ${P.title.toUpperCase()}`, s: 'title' }]);
    put([null, { v: `${P.author || 'Glanx Studio'} · ${todayLong()} · Moneda: ${B.currency}`, s: 'sub' }]);
    put(cop ? [null, { v: '1 dólar (USD) =', s: 'bold' }, m(rate || '', 'input')] : null);
    put([null, { v: 'RESUMEN', s: 'head' }, { v: 'Previsto', s: 'head' }, { v: 'Real', s: 'head' }]);
    const sumAt = {}; STAGES.forEach(([k]) => { sumAt[k] = put(null); });
    const rSub = put(null), rCont = put(null), rTot = put(null), rIni = put(null), rDif = put(null);
    put(null);
    const headAt = put(headRow(['COD.', 'Ítem', 'Unidad', 'Cantidad', 'Vr. unitario', 'Vr. total', 'Total ítem', 'Subtotales', ...(cop ? ['Total en dólares'] : []), 'Gastado real']));
    const usd = (r, col, v, st) => cop ? [{ v: rate ? v / rate : '', s: st, f: `IF($C$3>0,${col}${r}/$C$3,"")` }] : [];
    const first = rows.length + 1, stageAt = {};
    STAGES.forEach(([key, label], si) => {
      const depts = B.depts.filter(d => stageOf(d) === key);
      const at = put(null); stageAt[key] = at;
      const catRows = [];
      depts.forEach((d, di) => {
        const cr = put(null); catRows.push(cr);
        const from = rows.length + 1;
        d.items.forEach((it, ii) => {
          const r = rows.length + 1, total = num(it.qty) * num(it.cost);
          put([{ v: `${si + 1}.${di + 1}.${ii + 1}`, s: 'ctr' }, it.name, { v: it.unit, s: 'ctr' }, num(it.qty), m(num(it.cost)), m(total, 'money', `D${r}*E${r}`), { v: '' }, { v: '' }, ...(cop ? [{ v: rate ? total / rate : '', s: 'money', f: `IF($C$3>0,F${r}/$C$3,"")` }] : []), m(num(it.actual))]);
        });
        const to = rows.length, p = d.items.reduce((a, it) => a + num(it.qty) * num(it.cost), 0), real = d.items.reduce((a, it) => a + num(it.actual), 0);
        const sum = col => to >= from ? `SUM(${col}${from}:${col}${to})` : '0';
        rows[cr - 1] = [{ v: `${si + 1}.${di + 1}`, s: 'cat' }, { v: d.name.toUpperCase(), s: 'cat' }, { v: '', s: 'cat' }, { v: '', s: 'cat' }, { v: '', s: 'cat' }, { v: '', s: 'cat' }, m(p, 'catm', sum('F')), { v: '', s: 'cat' }, ...usd(cr, 'G', p, 'catm'), m(real, 'catm', sum(REAL))];
      });
      const p = depts.reduce((a, d) => a + d.items.reduce((x, it) => x + num(it.qty) * num(it.cost), 0), 0);
      const real = depts.reduce((a, d) => a + d.items.reduce((x, it) => x + num(it.actual), 0), 0);
      const add = col => catRows.length ? catRows.map(r => col + r).join('+') : '0';
      const e = { v: '', s: 'stage' };
      rows[at - 1] = [{ v: si + 1, s: 'stage' }, { v: label.toUpperCase(), s: 'stage' }, e, e, e, e, e, m(p, 'stagem', add('G')), ...usd(at, 'H', p, 'stagem'), m(real, 'stagem', add(REAL))];
      rows[sumAt[key] - 1] = [null, label.toUpperCase(), m(p, 'money', `H${at}`), m(real, 'money', `${REAL}${at}`)];
    });
    const T = budgetTotals(), a = sumAt[STAGES[0][0]], z = sumAt[STAGES[STAGES.length - 1][0]];
    rows[rSub - 1] = [null, { v: 'SUBTOTAL', s: 'bold' }, m(T.plan, 'boldm', `SUM(C${a}:C${z})`), m(T.act, 'boldm', `SUM(D${a}:D${z})`)];
    rows[rCont - 1] = [null, `Imprevistos (${num(B.contingency)} %)`, m(T.cont, 'money', `C${rSub}*${num(B.contingency) / 100}`)];
    rows[rTot - 1] = [null, { v: 'TOTAL', s: 'tot' }, m(T.total, 'totm', `C${rSub}+C${rCont}`), m(T.act, 'totm', `D${rSub}`)];
    rows[rIni - 1] = [null, 'Presupuesto inicial', m(num(B.target) || '', 'input')];
    rows[rDif - 1] = [null, 'Sobra (+) o falta (−) frente al inicial', m(num(B.target) ? num(B.target) - T.total : '', 'money', `IF(N(C${rIni})>0,C${rIni}-C${rTot},"")`)];
    return { file: 'presupuesto', decimals: !cop, sheets: [{ name: 'Presupuesto', cols, rows, freeze: [0, 0], list: rows.length >= first ? { ref: `C${first}:C${rows.length}`, values: ['Días', 'Semanas', 'Meses', 'Jornada', 'Persona', 'Paquete', 'Unidad', 'Global', 'Km', 'Horas'] } : null }] };
  },
  planos() {
    const scenes = getScenes(), rows = [];
    scenes.forEach(s => meta(s.id).shots.forEach((sh, i) => rows.push([{ v: s.num, s: 'ctr' }, s.heading, { v: +shotCode(s, i), s: 'ctr' }, sh.size, sh.angle || '', sh.lens, sh.move, sh.desc, sceneParts(s, sh).map(p => p.q).join(' … '), sh.dur ? num(sh.dur) : '', { v: sh.img ? 'Sí' : '', s: 'ctr' }])));
    if (!rows.length) return null;
    return { file: 'lista-de-planos', sheets: [{ name: 'Lista de planos', cols: [6, 34, 7, 24, 22, 11, 20, 46, 46, 10, 8], freeze: [3, 3], rows: [
      [{ v: `${P.title} · Lista de planos`, s: 'title' }], [{ v: `${P.author || 'Glanx Studio'} · ${todayLong()}`, s: 'sub' }],
      headRow(['Esc.', 'Encabezado', 'Plano', 'Tipo de plano', 'Angulación', 'Lente', 'Movimiento', 'Descripción', 'Parte del guion', 'Dur. (s)', 'Ref.']), ...rows] }] };
  },
  dialogos() {
    const data = dialogueData(); if (!data.length) return null;
    return { file: 'dialogos', sheets: [
      { name: 'Resumen', cols: [30, 15, 12, 12, 40], freeze: [0, 1], rows: [headRow(['Personaje', 'Intervenciones', 'Palabras', 'Minutos', 'Escenas']),
        ...data.map(c => [{ v: c.name, s: 'bold' }, c.lines.length, c.words, Math.round(c.words / 150 * 100) / 100, [...c.sc].sort((a, b) => a - b).join(', ')])] },
      { name: 'Réplicas', cols: [24, 6, 34, 50, 20, 70], freeze: [0, 1], rows: [headRow(['Personaje', 'Esc.', 'Encabezado', 'Pie (lo anterior)', 'Acotación', 'Diálogo']),
        ...data.flatMap(c => c.lines.map(l => [c.name, { v: l.s.num, s: 'ctr' }, l.s.heading, l.cue ? `${l.cue.who}: ${l.cue.text}` : '', l.paren, l.text]))] }
    ] };
  }
};
async function exportXl(kind, asBlob) {
  if (kind === 'rodaje') return exportShootXlsx();
  syncNow(); flushSave();
  const doc = XL_DOCS[kind](); if (!doc) { if (!asBlob) toast('Aún no hay nada que exportar'); return null; }
  try {
    const blob = await xlsxBlob(doc.sheets, doc.decimals);
    if (asBlob) return blob;
    download(`${slug(P.title)}-${doc.file}.xlsx`, blob, blob.type); toast('Excel descargado');
  } catch (e) { toast(e.message || 'No se pudo crear el Excel'); }
}
document.addEventListener('click', e => { const b = e.target.closest('[data-xl]'); if (!b || !P) return; $('#dialog').hidden = true; exportXl(b.dataset.xl); });

/* ================= Presupuesto: etapas y plantilla de productora ================= */
const STAGES = [['des', 'Desarrollo'], ['pre', 'Preproducción'], ['pro', 'Producción'], ['pos', 'Posproducción'], ['dis', 'Promoción y distribución']];
const stageOf = d => d.stage || (/desarrollo|guion/i.test(d.name) ? 'des' : /posproducc|postproducc|m[uú]sica/i.test(d.name) ? 'pos' : /promoc|distrib/i.test(d.name) ? 'dis' : 'pro');
// rubros del formato de presupuesto de ficción del Fondo para el Desarrollo Cinematográfico (Colombia): etapa|categoría|rubros
const FDC = `des|Guion|Adquisición de derechos de adaptación de obras literarias;Adquisición de derechos de guión;Reescrituras de guion;Honorarios de guionistas;Asesorías/Script doctor;Guión dibujado (Storyboard);Traducciones;Fotocopias guion /encuadernación
des|Productores|Productor(es) ejecutivo(s);Asistente productor(es) ejecutivo(s);Productor de campo;Asistente productor de campo;Jefe de desarrollo;Gerente de producción;Productor de línea;Coordinador de producción;Asistente coordinador de producción
des|Gestión|Elaboración piezas audiovisuales/teaser para la consecución de patrocinio;Elaboración de copias de las piezas audiovisuales, discos duros, cassettes.;Elaboración e impresión portafolio y piezas gráficas;Gastos de representación, presentaciones a inversionistas etc.;Inscripciones a talleres, festivales y mercados
des|Logística|Transporte personas terrestre;Transporte personas aéreo;Transporte personas fluvial;Alimentación;Alojamiento;Gastos de viaje;Cafetería;Lavandería;Enfermero;Alquiler de radios;Seguridad;Seguros de equipos;Seguros de responsabilidad civil;Aseo, baños portátiles
des|Seguros, aspectos jurídicos y financieros|Asesoría legal y gastos legales;Gastos fiduciaria;Gastos de timbre y notaría;Gastos de gravámenes financieros, transacciones y otros;Seguros de responsabilidad civil;Seguros de equipos;Pólizas de cumplimiento
des|Gastos administrativos y de oficina|Arriendo oficina;Servicios públicos (luz, agua, gas);Telefonía e internet;Insumos de oficina;Alquiler equipo de oficina;Gastos de correo y mensajería local e internacional;Fotocopias
des|Personal administrativo y servicios|Secretaria(s);Mensajero (s);Contador(es) y asistente contable;Aseo y cafetería
pre|Productores|Gerente de producción;Productor de línea;Asistente(s) de producción
pre|Producción de campo|Productor de campo;Asistente(s) de producción de campo
pre|Dirección y cabezas de equipo|Director;Asistente de dirección;Director de fotografía;Director de arte;Sonidista;Continuista
pre|Casting|Director de casting;Asistente de casting;Alquiler locaciones para casting
pre|Ensayos|Pruebas maquillaje, vestuario y escenografía;Alquiler locaciones para ensayo
pre|Pruebas cámara|Pruebas cámara
pre|Logística|Transporte personas y carga terrestre;Transporte personas y carga aéreo;Transporte personas y carga fluvial;Alimentación;Alojamiento;Gastos de viaje
pre|Seguros, aspectos jurídicos y financieros|Asesoría legal y gastos legales;Gastos fiduciaria;Gastos de timbre y notaría;Gastos de gravámenes financieros, transacciones y otros;Seguros de responsabilidad civil;Seguros de equipos;Pólizas de cumplimiento
pre|Gastos administrativos y de oficina|Arriendo oficina;Servicios públicos (luz, agua, gas);Telefonía e internet;Insumos de oficina;Alquiler equipo de oficina;Gastos de correo y mensajería local e internacional;Fotocopias
pre|Personal administrativo y servicios|Secretaria(s);Mensajero (s);Contador(es) y asistente contable;Aseo y cafetería
pro|Personal dirección|Director(es);Asistente de dirección;Otros asistentes de dirección;Continuista (Script);Foto fija;Detrás de cámaras;Practicantes
pro|Personal producción|Coordinador de Producción;Asistente coordinador de producción
pro|Personal producción de campo|Productor de campo;Asistente de producción de campo;Otros asistentes de producción de campo
pro|Elenco|Protagónicos;Secundarios;Figurantes;Extras;Dobles
pro|Personal departamento de fotografía|Director de fotografía;Operador de cámara;Asistente de cámara I (foquista);Asistente de cámara II;Asistente de cámara III (Video assist);Técnico de imagen digital (DIT);Luminotécnico (Gaffer);Asistente de luces I;Asistente de luces II;Otros asistentes de luces;Maquinista;Electricista;Operador Steady Cam
pro|Personal departamento de arte|Director de arte;Asistente de arte I;Otros asistentes de arte;Productor de arte;Coordinador de efectos especiales;Escenógrafo;Equipo de elaboración de escenografías;Ambientador;Asistente(s) de ambientación;Utilero;Asistente(s) de utilería;Diseñador de vestuario;Vestuarista;Asistente(s) de vestuario;Maquillador;Asistente(s) de maquillaje
pro|Personal departamento de sonido|Sonidista;Asistiente de sonido;Microfonista
pro|Equipo de rodaje, accesorios y materiales|Pruebas cámara;Alquiler equipos para Teaser;Alquiler Cámara y accesorios;Alquiler óptica y accesorios;Alquiler paquete de luces y grip;Alquiler otros equipos (grúas, jibs, dollies, cabezas, camera car, monturas vehículos, otros);Alquiler planta o generador;Material virgen (latas);Discos duros u otros medios de almacenamiento;Compras misceláneas de rodaje, accesorios y materiales
pro|Materiales de arte, escenografía, utilería, maquillaje y vestuario|FX (efectos especiales en escena: disparos, explosiones, juegos pirotécnicos, vehículos, etc.);Compras y alquileres ambientación (incluye vehículos en escena);Compras y alquileres escenografía;Compras y alquileres utilería;Compras y alquileres vestuario;Compras y alquileres maquillaje;Pruebas maquillaje, vestuario y escenografía;Restauración y limpieza
pro|Materiales de sonido|Alquiler paquete de sonido;Compras misceláneas de sonido
pro|Locaciones|Alquiler de locaciones;Reparación y daños en locaciones
pro|Logística|Transporte personas y carga terrestre;Transporte personas y carga aéreo nacional;Radios;Enfermería y primeros auxilios;Seguridad;Alimentación;Alojamiento equipo de rodaje y actores;Lavandería equipo de rodaje y actores;Cafetería;Aseo, baños portátiles
pro|Seguros, aspectos jurídicos y financieros|Asesoría legal y gastos legales;Gastos fiduciaria;Gastos de timbre y notaría;Gastos de gravámenes financieros, transacciones y otros;Seguros de responsabilidad civil;Seguros de equipos;Pólizas de cumplimiento
pro|Gastos administrativos y de oficina|Arriendo oficina;Servicios públicos (luz, agua, gas);Telefonía e internet;Insumos de oficina;Alquiler equipo de oficina;Gastos de correo y mensajería local e internacional;Fotocopias
pro|Personal administrativo y servicios|Secretaria(s);Mensajero (s);Contador(es) y asistente contable;Aseo y cafetería
pos|Edición|Edición o montaje;Asistente de edición I;Otros asistentes de edición;Alquiler de equipos de edición
pos|Laboratorio|Coordinador de postproducción;Revelado negativo 16mm, 35 mm.;Telecine o transfer;Digitalización o escaner en alta resolución;Restauración y limpieza
pos|Finalización|Conformación;Corte de negativo;Etalonaje o dosificado;Interpositivo, Internegativo;Colorización;Estereoscopía;Subtitulación (subtitulación, subtitulación DCP, spotting list, traducciones);Composición (diseño de títulos y créditos);Coordinador de efectos visuales;Efectos visuales
pos|Delivery (incluye película y tráiler)|Data to film;Copia 0 y posteriores;Codificación DCP - DCI;Master DCP;Archivo master (HDCamSR u otros);Materiales para depósito legal;Delivery formatos varios;Master HDCamSR
pos|Sonido (incluye película y tráiler)|Montaje/edición de sonido;Grabación y edición foley (incluye artista y sala);Doblaje;Mezcla final y codificación (mezclador);Mezcla final y codificación (sala de Mezcla);Licencia codificación;Estudio de grabación (alquiler, honorarios personal de estudio, otros)
pos|Música|Derechos música original (composición y producción temas originales y música incidental);Estudio de grabación (alquiler, honorarios personal de estudio, otros);Honorarios músicos (intérpretes);Derechos temas musicales existentes
pos|Trailer|Elaboración trailer
pos|Logística|Transporte personas aéreo nacional o internacional;Gastos de envío;Alojamiento nacional o internacional;Gastos de viaje
pos|Seguros, aspectos jurídicos y financieros|Asesoría legal y gastos legales;Gastos fiduciaria;Gastos de timbre y notaría;Gastos de gravámenes financieros, transacciones y otros;Seguros de responsabilidad civil;Seguros de equipos;Pólizas de cumplimiento
pos|Gastos administrativos y de oficina|Arriendo oficina;Servicios públicos (luz, agua, gas);Telefonía e internet;Insumos de oficina;Alquiler equipo de oficina;Gastos de correo y mensajería local e internacional;Fotocopias
pos|Personal administrativo y servicios|Secretaria(s);Mensajero (s);Contador(es) y asistente contable;Aseo y cafetería
dis|Exhibición|Fijación o almacenamiento de la película en discos duros;Fijación o almacenamiento del tráiler y/o teaser en discos duros;Generación de Key Delivery Message (KDM) del largometraje;Servicio de envío digital;Servicio de publicación satelital del trailer y del largometraje;Virtual Print Fee (VPF);Clasificación película
dis|Publicidad y pauta|Publicidad y/o pauta medios impresos (periódicos y revistas);Publicidad y/o pauta en radio;Publicidad y/o pauta en televisión;Publicidad y/o pauta en internet y medios alternativos;Diseño y montaje de página web;Diseñador de piezas promocionales;Impresión material promocional;Agencia creación campaña promoción;Elaboración copia digital del trailer y del teaser para salas
dis|Honorarios|Diseño y/o creación de campaña de promoción;Concepto y diseño material promocional;Diseño página Web;Jefe de comunicaciones;Jefe de prensa;Jefe de redes sociales;Personal relaciones públicas;Personal prensa;Realización de trailer y/o teaser para salas
dis|Premier|Gastos logística, bebidas y pasabocas
dis|Festivales|Inscripciones a festivales y muestras internacionales y mercados
dis|Logística|Transporte personas y carga terrestre;Transporte personas nacional;Alojamiento nacional;Gastos de viaje;Transporte de las copias para su exhibición en Colombia, nacionalización y servicios administrativos (SIA)
dis|Seguros, aspectos jurídicos y financieros|Asesoría legal y gastos legales;Gastos fiduciaria;Gastos de timbre y notaría;Gastos de gravámenes financieros, transacciones y otros;Seguros de responsabilidad civil;Seguros de equipos;Pólizas de cumplimiento
dis|Gastos administrativos y de oficina|Arriendo oficina;Servicios públicos (luz, agua, gas);Telefonía e internet;Insumos de oficina;Alquiler equipo de oficina;Gastos de correo y mensajería local e internacional;Fotocopias
dis|Personal administrativo y servicios|Secretaria(s);Mensajero (s);Contador(es) y asistente contable;Aseo y cafetería`;
function addBudgetTemplate() {
  if (isRO()) return roWarn();
  if (!confirm('¿Añadir las categorías y rubros del formato de productora (por etapas, como el del FDC)?\n\nQuedan en cero para que pongas precios. Los departamentos vacíos se quitan; los que ya tienen conceptos se conservan.')) return;
  saveVersion(P, 'Antes de añadir la plantilla de presupuesto', true);
  const B = P.budget; B.depts = B.depts.filter(d => d.items.length);
  let n = 0;
  FDC.split('\n').forEach(line => {
    const [stage, name, items] = line.split('|');
    let d = B.depts.find(x => x.name.toLowerCase() === name.toLowerCase() && stageOf(x) === stage);
    if (!d) B.depts.push(d = { id: uid(), name, stage, items: [] });
    items.split(';').forEach(it => { if (!d.items.some(x => x.name === it)) { d.items.push({ id: uid(), name: it, qty: 0, unit: '', cost: 0, actual: 0 }); n++; } });
  });
  save(); keepScroll(renderPresupuesto); toast(`${n} rubros añadidos en cero`);
}

/* ================= Historial de versiones (en este navegador) ================= */
const VER_KEYS = ['title', 'author', 'contact', 'logline', 'blocks', 'scenes', 'escPos', 'days', 'shotPool', 'planMode', 'budget', 'cast', 'locNotes'];
let _vdb = null;
const VDB = () => _vdb ||= new Promise((res, rej) => {
  const r = indexedDB.open('glanx-versiones', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('v', { keyPath: 'key' }).createIndex('pid', 'pid');
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
async function vtx(mode, fn) {
  const db = await VDB();
  return new Promise((res, rej) => {
    const tx = db.transaction('v', mode); let out; const r = fn(tx.objectStore('v'));
    if (r) r.onsuccess = () => out = r.result;
    tx.oncomplete = () => res(out); tx.onerror = () => rej(tx.error);
  });
}
const verList = async pid => ((await vtx('readonly', st => st.index('pid').getAll(pid))) || []).sort((a, b) => b.at - a.at);
const textLen = p => (p.blocks || []).reduce((a, b) => a + (b.x || '').length, 0);
let verQueue = Promise.resolve();
function saveVersion(p, label = '', auto = false) {
  if (!p?.id || !Array.isArray(p.blocks)) return Promise.resolve(false);
  const copy = {}; VER_KEYS.forEach(k => { if (p[k] !== undefined) copy[k] = p[k]; });
  const data = JSON.stringify(copy), pid = p.id; // se copia ya: el guion puede cambiar mientras se guarda
  const at = Date.now(), by = P?.cloud && CL.user ? myName() : '';
  const scenes = p.blocks.filter(b => b.t === 'scene').length, words = p.blocks.reduce((a, b) => a + (b.x.trim() ? b.x.trim().split(/\s+/).length : 0), 0);
  return verQueue = verQueue.then(async () => {
    const list = await verList(pid);
    if (auto && list[0]?.data === data) return false;
    await vtx('readwrite', st => { st.put({ key: `${pid}|${at}|${uid()}`, pid, at, auto, label, by, scenes, words, data }); });
    const old = [{ auto: true }, ...list].filter(v => v.auto).slice(60);
    if (old.length) await vtx('readwrite', st => { old.forEach(v => st.delete(v.key)); });
    return true;
  }).catch(() => false);
}
const verState = {};
// se guarda cómo estaba antes: al empezar a editar, cada 5 minutos y antes de un borrado grande
function autoVersion(prevRaw, next) {
  if (!prevRaw || !next) return;
  const last = verState[next.id] || 0; let prev;
  try { prev = JSON.parse(prevRaw); } catch { return; }
  const big = textLen(prev) - textLen(next) > 300;
  if (!big && Date.now() - last < 5 * 60e3) return;
  verState[next.id] = Date.now();
  saveVersion(prev, big ? 'Antes de un borrado grande' : '', true);
}
async function restoreVersion(v) {
  if (turnRO()) return roWarn();
  syncNow(); flushSave();
  await saveVersion(P, 'Antes de restaurar', true);
  const d = JSON.parse(v.data);
  VER_KEYS.forEach(k => { if (d[k] !== undefined) P[k] = d[k]; else delete P[k]; });
  normalizeProject(P); UI.sid = null; save(); render();
  toast('Versión restaurada. Lo que había antes quedó guardado en el historial.');
}
async function versionsDialog() {
  syncNow(); flushSave(); await verQueue;
  const d = $('#dialog'), pid = P.id; let list = await verList(pid);
  const info = v => `${v.scenes} escenas · ${v.words} palabras${v.by ? ' · ' + esc(v.by) : ''}`;
  const listView = () => {
    d.innerHTML = `<div class="dialog wide ver"><h3>Historial de versiones</h3>
      <p class="muted" style="margin:0 0 10px">Se guarda solo al empezar a editar, cada 5 minutos y antes de borrados grandes (máximo 60). Las que guardas con nombre no se borran. El historial vive en <b>este navegador</b> y no incluye el moodboard.</p>
      <div class="row ver-new"><input class="inp" data-vname placeholder="Nombre de la versión (ej.: Borrador 2)"><button class="btn sm pri" data-vsave>Guardar versión ahora</button></div>
      <div class="ver-list">${list.map((v, i) => `<div class="ver-row"><div><b>${fmtDate(v.at)}</b>${v.label ? ` <span class="pill">${esc(v.label)}</span>` : ''}<div class="muted">${info(v)}</div></div><button class="btn sm" data-vsee="${i}">Ver</button></div>`).join('') || '<p class="muted">Todavía no hay versiones guardadas de este guion.</p>'}</div>
      <div class="row"><button class="btn" data-x>Cerrar</button></div></div>`;
  };
  const seeView = i => {
    const v = list[i], p = JSON.parse(v.data);
    d.innerHTML = `<div class="dialog wide ver"><h3>${fmtDate(v.at)}${v.label ? ' · ' + esc(v.label) : ''}</h3>
      <p class="muted" style="margin:0 0 8px">${info(v)}</p>
      <div class="ver-view excerpt script mini">${p.blocks.filter(b => b.x.trim()).map(b => `<div class="el" data-t="${b.t}">${fmtHTML(b)}</div>`).join('') || '(Vacío)'}</div>
      <div class="row"><button class="btn" data-vback>← Volver</button><button class="btn" data-vcopy="${i}" title="Crea otro guion con esta versión, sin tocar el actual">Abrir como copia</button>${turnRO() ? '' : `<button class="btn pri" data-vrestore="${i}">Restaurar esta versión</button>`}</div></div>`;
  };
  listView(); d.hidden = false;
  d.onclick = async e => {
    if (e.target === d || e.target.closest('[data-x]')) { d.hidden = true; return; }
    const t = a => e.target.closest(`[data-${a}]`);
    if (t('vsave')) { await saveVersion(P, $('[data-vname]', d).value.trim() || 'Guardada a mano'); list = await verList(pid); listView(); toast('Versión guardada'); }
    else if (t('vsee')) seeView(+t('vsee').dataset.vsee);
    else if (t('vback')) listView();
    else if (t('vrestore')) { if (!confirm('¿Reemplazar el guion actual (y su desglose, planos, plan y presupuesto) por esta versión? El actual queda guardado en el historial.')) return; d.hidden = true; restoreVersion(list[+t('vrestore').dataset.vrestore]); }
    else if (t('vcopy')) {
      const v = list[+t('vcopy').dataset.vcopy], src = normalizeProject({ ...JSON.parse(v.data), id: pid });
      const copy = await cloneProject(src, `${src.title} (versión ${new Date(v.at).toLocaleDateString('es-CO', { day: 'numeric', month: 'short' })})`);
      writeProject(copy); d.hidden = true; location.hash = `#/p/${copy.id}/guion`;
    }
  };
}
async function dropProject(id) { // borra el guion de este navegador con sus imágenes y versiones
  const src = loadProject(id), vers = await verList(id).catch(() => []);
  const ids = new Set(src ? imageIds(src) : []);
  vers.forEach(v => imageIds(JSON.parse(v.data)).forEach(x => ids.add(x)));
  ids.forEach(x => imgDel(x).catch(() => {}));
  if (vers.length) vtx('readwrite', st => { vers.forEach(v => st.delete(v.key)); }).catch(() => {});
}

/* ================= Carpetas de la pantalla de inicio ================= */
const FKEY = 'glanx.folders';
function folders() { try { return { list: [], of: {}, ...JSON.parse(localStorage.getItem(FKEY)) }; } catch { return { list: [], of: {} }; } }
const saveFolders = f => localStorage.setItem(FKEY, JSON.stringify(f));
const folderOf = (f, pid) => f.list.some(x => x.id === f.of[pid]) ? f.of[pid] : 'none';
function inFolder(pid) { return !UI.folder || UI.folder === 'all' || folderOf(folders(), pid) === UI.folder; }
function setFolder(pid, fid) { const f = folders(); if (fid && fid !== 'none' && fid !== 'all') f.of[pid] = fid; else delete f.of[pid]; saveFolders(f); }
function folderBar() {
  const f = folders(); if (UI.folder !== 'none' && !f.list.some(x => x.id === UI.folder)) UI.folder = 'all';
  const chip = (id, label) => `<button class="fchip ${(UI.folder || 'all') === id ? 'on' : ''}" data-folder="${id}">${label}</button>`;
  const cur = f.list.find(x => x.id === UI.folder);
  return `<div class="fbar">${chip('all', 'Todos')}${f.list.map(x => chip(x.id, '📁 ' + esc(x.name))).join('')}${f.list.length ? chip('none', 'Sin carpeta') : ''}
    <button class="fchip add" data-fnew>+ Nueva carpeta</button>
    ${cur ? `<span class="spacer"></span><button class="btn sm" data-fren>Renombrar</button><button class="btn sm danger" data-fdel>Borrar carpeta</button>` : ''}</div>`;
}
function folderSelect(pid) {
  const f = folders(); if (!f.list.length) return '';
  const cur = folderOf(f, pid);
  return `<select class="inp fsel" data-fmove="${pid}" title="Mover a carpeta"><option value="none">Sin carpeta</option>${f.list.map(x => `<option value="${x.id}" ${cur === x.id ? 'selected' : ''}>📁 ${esc(x.name)}</option>`).join('')}</select>`;
}
function askName(title, value, done) {
  const d = $('#dialog');
  d.innerHTML = `<div class="dialog"><h3>${title}</h3><input class="inp" data-n value="${esc(value)}" maxlength="60" placeholder="Ej.: Cortos, Clientes, 2027…"><div class="row"><button class="btn" data-x>Cancelar</button><button class="btn pri" data-ok>Guardar</button></div></div>`;
  d.hidden = false; const i = $('[data-n]', d); i.focus(); i.select();
  const ok = () => { const v = i.value.trim(); if (!v) return i.focus(); d.hidden = true; done(v); };
  i.addEventListener('keydown', e => { if (e.key === 'Enter') ok(); if (e.key === 'Escape') d.hidden = true; });
  d.onclick = e => { if (e.target === d || e.target.closest('[data-x]')) d.hidden = true; else if (e.target.closest('[data-ok]')) ok(); };
}
app.addEventListener('click', e => {
  if (P) return;
  const t = e.target, f = folders();
  const chip = t.closest('[data-folder]'); if (chip) { UI.folder = chip.dataset.folder; renderHome(); return; }
  if (t.closest('[data-fnew]')) askName('Nueva carpeta', '', name => { const x = { id: 'f' + uid(), name }; f.list.push(x); saveFolders(f); renderHome(); toast('Carpeta creada: arrastra un guion encima o usa su menú «Sin carpeta»'); });
  else if (t.closest('[data-fren]')) { const x = f.list.find(y => y.id === UI.folder); askName('Renombrar carpeta', x.name, name => { x.name = name; saveFolders(f); renderHome(); }); }
  else if (t.closest('[data-fdel]')) {
    if (!confirm('¿Borrar la carpeta? Los guiones no se borran: quedan sin carpeta.')) return;
    f.list = f.list.filter(x => x.id !== UI.folder); saveFolders(f); UI.folder = 'all'; renderHome();
  }
});
app.addEventListener('change', e => { const s = e.target.closest?.('[data-fmove]'); if (!P && s) { setFolder(s.dataset.fmove, s.value); renderHome(); } });
app.addEventListener('dragstart', e => { const c = !P && e.target.closest?.('.pcard'); if (c) e.dataTransfer.setData('text/glanx-pid', c.dataset.open || c.dataset.copen); });
app.addEventListener('dragover', e => { const c = !P && e.target.closest?.('[data-folder]'); if (c && c.dataset.folder !== 'all' && e.dataTransfer.types.includes('text/glanx-pid')) { e.preventDefault(); c.classList.add('over'); } });
app.addEventListener('dragleave', e => e.target.closest?.('[data-folder]')?.classList.remove('over'));
app.addEventListener('drop', e => {
  const c = !P && e.target.closest?.('[data-folder]'), pid = c && e.dataTransfer.getData('text/glanx-pid'); if (!pid || c.dataset.folder === 'all') return;
  e.preventDefault(); setFolder(pid, c.dataset.folder); renderHome(); toast('Guion movido');
});

/* ================= Ayuda ================= */
const HELP = [
  ['Empezar', '¿Cómo creo o importo un guion?', 'En la pantalla de inicio usa «+ Nuevo guion» o «Importar archivo». Se importan PDF, Word (.docx), Final Draft (.fdx), Fountain, .txt y los respaldos .json. También puedes arrastrar el archivo a la página. Para Google Docs: Archivo › Descargar › Word o PDF.'],
  ['Empezar', '¿Dónde se guardan mis guiones?', 'Los de «Solo en este equipo» viven en este navegador: si borras los datos del navegador se pierden, así que descarga respaldos (Exportar › Respaldo completo .json). Los de «En la nube» se guardan en internet y los ven las personas con quien los compartas.'],
  ['Empezar', '¿Cómo organizo mis guiones en carpetas?', 'En el inicio pulsa «+ Nueva carpeta». Luego arrastra la tarjeta de un guion encima de la carpeta o elige la carpeta en el menú de la tarjeta. Las carpetas son tuyas y se guardan en este navegador: tus socios no las ven.'],
  ['Guion', '¿Cómo cambio el tipo de línea (escena, acción, personaje…)?', 'Enter pasa al siguiente elemento lógico, Tab cambia el tipo de la línea y Ctrl+0 a Ctrl+8 eligen el tipo directamente. También está el menú de tipos arriba a la izquierda del editor.'],
  ['Guion', '¿Cómo se numeran las escenas?', 'Solas: cada encabezado de escena (por ejemplo «INT. CASA - NOCHE») es una escena nueva, en orden.'],
  ['Guion', 'Borré algo por error, ¿cómo lo recupero?', 'Menú Exportar › Historial de versiones. Elige la fecha, pulsa «Ver» y luego «Restaurar esta versión» o «Abrir como copia». Para deshacer algo recién escrito también sirve Ctrl+Z.'],
  ['Escaleta', '¿Para qué sirve la escaleta?', 'Es el esqueleto de la historia: una tarjeta por escena con lo que pasa. Sirve para armarla antes de escribir, revisar el orden y explicar el proyecto.'],
  ['Escaleta', '¿Cómo creo, duplico o borro escenas?', 'Con «+ Escena» o los botones ＋, ⧉ y × de cada tarjeta. El encabezado se escribe en la misma tarjeta. Al borrar se va la escena con su texto; sale «Deshacer» y queda en el historial.'],
  ['Escaleta', '¿Cómo reordeno escenas?', 'En la vista «Orden» arrastra la tarjeta por su número, o arrastra la escena en la lista lateral (Guion, Desglose o Planos). Se mueve la escena completa con su desglose y planos.'],
  ['Escaleta', '¿Qué es el mural libre?', 'Un lienzo para acomodar las tarjetas como quieras, sin cambiar el guion. Cuando te guste, «Aplicar este orden al guion» lo reordena leyendo por filas, de izquierda a derecha.'],
  ['Escaleta', '¿Cómo funcionan las imágenes y etiquetas?', 'La tarjeta muestra la imagen del primer plano o del moodboard de la escena; puedes elegir otra. Escribe una etiqueta o toca un color: las tarjetas con la misma etiqueta comparten color y puedes filtrarlas.'],
  ['Desglose', '¿Cómo etiqueto elementos?', 'Selecciona palabras en el texto de la escena y elige la categoría, o escríbelas en la categoría y pulsa Enter. Arriba completas locación, set, día dramático y descripción. «Locaciones y actores» reúne las observaciones y perfiles.'],
  ['Planos', '¿Cómo armo la lista de planos?', 'Elige la escena y pulsa «+ Plano»: tipo de plano, angulación, lente, movimiento, descripción, duración e imagen de referencia. Si seleccionas texto de la escena puedes asignarlo a un plano.'],
  ['Planos', '¿Cómo quito o cambio la imagen de referencia?', 'Debajo de la miniatura están «Cambiar» y «Quitar». Al quitarla aparece «Deshacer» durante unos segundos. Haz clic en la miniatura para verla en grande.'],
  ['Plan de rodaje', '¿Cómo reparto el rodaje en días?', 'Crea días y arrastra escenas o planos a cada uno. Puedes trabajar «Por planos» o «Por escenas». El «Excel de rodaje» trae una fila por plano con casillas para video, audio y notas.'],
  ['Presupuesto', '¿Cómo funciona el presupuesto?', 'Está dividido por etapas (desarrollo, preproducción, producción, posproducción y distribución). Previsto = cantidad × valor unitario; en «Real» anotas lo pagado. «Plantilla de productora» añade los rubros del formato por etapas y «Excel» lo descarga con fórmulas.'],
  ['Diálogos', '¿Cómo preparo un ensayo?', 'En la pestaña Diálogos toca un personaje: verás solo sus réplicas con el pie de cada una. «Hoja de ensayo (PDF)» la imprime y «Excel» descarga todo.'],
  ['Moodboard', '¿Qué puedo poner en el moodboard?', 'Imágenes (arrastradas, pegadas o subidas), notas, texto y flechas, en un tablero por escena o en tableros aparte.'],
  ['Exportar', '¿Qué puedo descargar?', 'En «Exportar todo o por secciones» eliges PDF, un .zip con los archivos, o cada Excel: desglose general, presupuesto, lista de planos, script de rodaje y diálogos. El guion también sale en Fountain y Final Draft.'],
  ['Equipo', '¿Cómo trabajo con mis socios?', 'Entra con tu cuenta, sube el guion a la nube y pulsa «Compartir» para invitar por correo, como editor o solo lectura. En el guion edita una persona a la vez; los demás ven los cambios y pueden comentar. El moodboard sí es simultáneo.'],
  ['Equipo', '¿Qué hago si algo falla o quiero proponer algo?', 'Usa el botón «Opinar» de arriba: llega directo al equipo de Glanx.']
];
function helpDialog() {
  const d = $('#dialog'), fold = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const items = q => {
    const words = fold(q).split(/\s+/).filter(Boolean);
    const found = HELP.filter(h => words.every(w => fold(h.join(' ')).includes(w)));
    return found.map(([sec, q2, a]) => `<details ${words.length && found.length < 4 ? 'open' : ''}><summary><span class="pill">${sec}</span> ${q2}</summary><p>${a}</p></details>`).join('') || '<p class="muted">No encontré nada con esas palabras. Pregúntanos con «Opinar».</p>';
  };
  d.innerHTML = `<div class="dialog wide help"><h3>Ayuda</h3><input class="inp" data-q type="search" placeholder="Busca: imagen, presupuesto, recuperar, compartir…"><div class="help-list">${items('')}</div><div class="row"><button class="btn" data-fb>Preguntar o proponer algo</button><button class="btn pri" data-x>Cerrar</button></div></div>`;
  d.hidden = false;
  $('[data-q]', d).addEventListener('input', e => { $('.help-list', d).innerHTML = items(e.target.value); });
  $('[data-q]', d).focus();
  d.onclick = e => { if (e.target === d || e.target.closest('[data-x]')) d.hidden = true; };
}
$('#helpBtn').addEventListener('click', helpDialog);

/* ---- aviso con botón «Deshacer» ---- */
function undoToast(msg, undo) {
  const t = $('#undoBar') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'undoBar', className: 'undo-bar' }));
  t.innerHTML = `<span>${esc(msg)}</span><button class="btn sm pri">Deshacer</button>`; t.hidden = false;
  clearTimeout(undoToast.t); undoToast.t = setTimeout(() => t.hidden = true, 8000);
  t.querySelector('button').onclick = () => { t.hidden = true; undo(); };
}

/* ---- aviso de versión nueva: compara con la que hay publicada ---- */
async function checkVersion() {
  try {
    const h = await (await fetch('index.html?_=' + Date.now(), { cache: 'no-store' })).text();
    const v = /app\.js\?v=(\w+)/.exec(h)?.[1];
    if (v && v !== APP_V && !$('#newver')) {
      const b = document.createElement('div'); b.id = 'newver'; b.className = 'newver';
      b.innerHTML = 'Hay una versión nueva de la app. <button class="btn sm pri">Actualizar</button>';
      b.querySelector('button').onclick = () => { syncNow(); flushSave(); location.reload(); };
      document.body.appendChild(b);
    }
  } catch {}
}
setInterval(checkVersion, 5 * 60e3);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkVersion(); });
setTimeout(checkVersion, 8000);
cloudInit();

/* ================= Ejemplo ================= */
function sampleProject() {
  const text = `INT. APARTAMENTO DE LUCÍA - NOCHE

La luz del pasillo parpadea. LUCÍA (28) revisa en su celular la cámara de seguridad del edificio. En la pantalla, la puerta de su apartamento está abierta.

Mira la puerta real: cerrada.

LUCÍA
(en voz baja)
¿Quién dejó la puerta abierta?

Un golpe seco en la cocina. El celular se apaga solo.

CORTE A:

EXT. CALLE DEL BARRIO - NOCHE

Llovizna. Lucía sale corriendo del edificio con la chaqueta mal puesta. Un TAXI amarillo espera con el motor encendido.

TAXISTA
¿Para dónde, mona?

LUCÍA
Para donde sea. Arranque.

INT. TAXI - NOCHE - CONTINUO

Lucía respira. Por el retrovisor, los ojos del taxista no parpadean. En el asiento de al lado, el mismo celular de la cocina, encendido.

LUCÍA
Ese... ese es mi celular.

FUNDE A NEGRO.`;
  const p = newProject('La puerta (ejemplo)');
  p.blocks = parseScript(text); p.author = 'Glanx Studio';
  p.logline = 'Una mujer descubre por la cámara de seguridad que alguien entró a su casa, y huir solo la acerca más.';
  const sc = p.blocks.filter(b => b.t === 'scene');
  p.scenes[sc[0].id] = { bd: { props: ['celular', 'puerta'], sfx: ['luz que parpadea'], sound: ['golpe seco'] }, notes: 'Grabar el pasillo con tubo LED a la vista para el parpadeo.', shots: [
    { id: uid(), size: 'Plano detalle', lens: '50mm', move: 'Fijo', desc: 'Pantalla del celular: la puerta abierta en la cámara', dur: '3', img: null },
    { id: uid(), size: 'Plano medio', lens: '35mm', move: 'Cámara en mano', desc: 'Lucía levanta la vista hacia la puerta', dur: '4', img: null },
    { id: uid(), size: 'Plano general', lens: '24mm', move: 'Dolly in', desc: 'La puerta cerrada, lento hacia ella', dur: '5', img: null }] };
  p.scenes[sc[1].id] = { bd: { vehicles: ['taxi amarillo'], sfx: ['lluvia'], wardrobe: ['chaqueta de Lucía'] }, notes: '', shots: [] };
  p.days = [{ id: uid(), date: '', note: 'Apartamento (Chapinero)', scenes: [sc[0].id] }];
  p.budget.depts[4].items.push({ id: uid(), name: 'Alquiler de cámara y lentes', qty: 2, unit: 'días', cost: 450000, actual: 0 });
  p.budget.depts[3].items.push({ id: uid(), name: 'Actriz principal', qty: 2, unit: 'jornada', cost: 350000, actual: 350000 });
  p.budget.depts[11].items.push({ id: uid(), name: 'Almuerzos equipo (8 personas)', qty: 16, unit: 'persona', cost: 18000, actual: 0 });
  return p;
}

route();
