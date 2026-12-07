/* ================= GUION EN VIVO, LÍNEA POR LÍNEA =================
   Cada línea del guion es una fila de script_lines: varios escriben a la vez en líneas distintas, sin turno.
   La línea donde alguien está escribiendo queda reservada para esa persona (se avisa con presence).
   El resto de pestañas sigue funcionando con turno de edición.
   Si las líneas no se pueden cargar, el guion queda en solo lectura para no pisar lo de los demás.
   Este archivo carga antes que app.js: aquí solo se declaran cosas. */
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
