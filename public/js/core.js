import { kv, outbox, photos } from './store.js';
import { dayKey, weekKey, monthKey, periodKey, taskState, pointSlots, slotAt, SLOTS } from './period.js';

// ------------------------------------------------------------------ DOM
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'value') el.value = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
export const $ = (s, r = document) => r.querySelector(s);
export function toast(msg, kind = '') {
  const t = h('div', { class: `toast ${kind}` }, msg);
  document.body.append(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 3200);
}
export function modal(title, body, actions = []) {
  return new Promise((resolve) => {
    const close = (v) => { bg.remove(); resolve(v); };
    const bg = h('div', { class: 'modal-bg', onclick: (e) => { if (e.target === bg) close(null); } },
      h('div', { class: 'modal', role: 'dialog' },
        h('div', { class: 'modal-head' }, h('h3', {}, title), h('button', { class: 'icon-btn', 'aria-label': 'Fermer', onclick: () => close(null) }, '✕')),
        h('div', { class: 'modal-body' }, body),
        actions.length ? h('div', { class: 'modal-foot' }, actions.map((a) => h('button', { class: `btn ${a.class || ''}`, onclick: async () => {
          if (a.onclick) { const r = await a.onclick(); if (r === false) return; close(r ?? a.value); } else close(a.value);
        } }, a.label))) : null));
    document.body.append(bg);
    const f = bg.querySelector('input,textarea,select'); if (f) setTimeout(() => f.focus(), 50);
  });
}
// Accepte ISO, Date, nombre, ou le format SQLite « AAAA-MM-JJ HH:MM:SS » (UTC).
export const toDate = (s) => typeof s === 'string' && /^\d{4}-\d\d-\d\d \d/.test(s) ? new Date(s.replace(' ', 'T') + 'Z') : new Date(s);
export const fmtTime = (s) => toDate(s).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
export const fmtDate = (s) => toDate(s).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
export const fmtDateTime = (s) => `${fmtDate(s)} ${fmtTime(s)}`;
export const fmtDayLong = (d) => d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
export const fmtNum = (v) => (v === null || v === undefined || v === '' ? '' : String(v).replace('.', ','));
export const parseNum = (v) => { const s = String(v ?? '').trim().replace(',', '.'); return s === '' || Number.isNaN(Number(s)) ? null : Number(s); };
export function limitsText(o, unit = '°C') {
  const a = [];
  if (o.min !== null && o.min !== undefined) a.push(`≥ ${fmtNum(o.min)}`);
  if (o.max !== null && o.max !== undefined) a.push(`≤ ${fmtNum(o.max)}`);
  return a.length ? `${a.join(' et ')} ${unit}`.trim() : '';
}
export const outOfRange = (o, v) => v !== null && ((o.min !== null && o.min !== undefined && v < o.min) || (o.max !== null && o.max !== undefined && v > o.max));

// ------------------------------------------------------------------ API
export class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
export async function api(path, { method = 'GET', body, form } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method, credentials: 'same-origin',
      headers: form ? { 'x-requested-with': 'mt' } : body !== undefined ? { 'content-type': 'application/json' } : {},
      body: form || (body !== undefined ? JSON.stringify(body) : undefined),
    });
  } catch { throw new ApiError(0, 'Pas de connexion au serveur.'); }
  if (res.status === 401 && path !== '/api/login') { state.me = null; emit('auth'); }
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : res;
  if (!res.ok) throw new ApiError(res.status, data.error || `Erreur ${res.status}`);
  return data;
}

// ------------------------------------------------------------------ état
export const state = { me: null, points: [], checklists: [], status: null, queue: [], syncing: false, lastSync: null, online: navigator.onLine, syncError: '' };
const listeners = {};
export function on(ev, fn) { (listeners[ev] ||= []).push(fn); }
export function emit(ev, data) { (listeners[ev] || []).forEach((f) => f(data)); }
export const isManager = () => ['manager', 'admin'].includes(state.me?.role);
export const isAdmin = () => state.me?.role === 'admin';

export async function loadBootstrap() {
  try {
    const b = await api('/api/bootstrap');
    Object.assign(state, { me: b.me, points: b.points, checklists: b.checklists, weekTasks: b.weekTasks || [], settings: b.settings || {}, version: b.version });
    await kv.set('bootstrap', b);
  } catch (e) {
    if (e.status) throw e; // 401 / 403 : pas de cache
    const b = await kv.get('bootstrap');
    if (!b) throw e;
    Object.assign(state, { me: b.me, points: b.points, checklists: b.checklists, weekTasks: b.weekTasks || [], settings: b.settings || {}, version: b.version });
  }
  state.status = (await kv.get('status')) || null;
  state.lastSync = (await kv.get('lastSync')) || null;
  state.queue = await outbox.all();
}

// ------------------------------------------------------------------ file d'envoi
export async function enqueue(item) {
  await outbox.add(item);
  state.queue = await outbox.all();
  emit('change');
  sync();
}
let syncAgain = false;
export async function sync() {
  if (state.syncing) { syncAgain = true; return; }
  if (!state.me) return;
  state.syncing = true; emit('sync');
  try {
    for (const p of await photos.pending()) {
      const fd = new FormData();
      fd.append('uuid', p.uuid);
      fd.append('file', p.blob, `${p.uuid}.jpg`);
      await api('/api/photos', { method: 'POST', form: fd });
      await photos.markUploaded(p.uuid);
    }
    const q = await outbox.all();
    const body = { readings: q.filter((x) => x.kind === 'reading'), runs: q.filter((x) => x.kind === 'run'), anomalies: q.filter((x) => x.kind === 'anomaly'), tasks: q.filter((x) => x.kind === 'task'), infos: q.filter((x) => x.kind === 'info'), events: q.filter((x) => x.kind === 'event'), notes: q.filter((x) => x.kind === 'note'), leaks: q.filter((x) => x.kind === 'leak'), leak_ints: q.filter((x) => x.kind === 'leak_int'), leak_checks: q.filter((x) => x.kind === 'leak_check') };
    const r = await api('/api/sync', { method: 'POST', body });
    await outbox.remove(r.accepted);
    for (const rej of r.rejected) {
      const it = q.find((x) => x.uuid === rej.uuid);
      if (it) await outbox.update({ ...it, error: rej.error });
    }
    state.status = r.status; await kv.set('status', r.status);
    state.lastSync = new Date().toISOString(); await kv.set('lastSync', state.lastSync);
    state.syncError = r.rejected.length ? `${r.rejected.length} saisie(s) refusée(s) par le serveur` : '';
    state.online = true;
    photos.prune().catch(() => {});
  } catch (e) {
    state.online = e.status !== 0 ? navigator.onLine : false;
    state.syncError = e.status === 0 ? '' : e.message;
  } finally {
    state.queue = await outbox.all();
    state.syncing = false;
    emit('sync'); emit('change');
    if (syncAgain) { syncAgain = false; setTimeout(sync, 300); }
  }
}
export async function refreshStatus() {
  try { state.status = await api('/api/status'); await kv.set('status', state.status); state.online = true; emit('change'); }
  catch (e) { if (e.status === 0) state.online = false; }
}

// ------------------------------------------------------------------ avancement (serveur + saisies en attente)
function inPeriod(freq, dateIso, now = new Date()) {
  const d = new Date(dateIso);
  return periodKey(freq, d) === periodKey(freq, now);
}
// Dernier relevé d'un point sur sa période (et sur le créneau donné pour les points à créneaux).
export function pointDone(p, now = new Date(), slot = null) {
  const sl = pointSlots(p);
  if (sl.length && !slot) slot = slotAt(now, sl);
  const okSlot = (x) => !sl.length || (x.slot || slotAt(new Date(x.taken_at), sl)) === slot;
  const local = state.queue.filter((q) => q.kind === 'reading' && q.point_id === p.id && inPeriod(p.frequency, q.taken_at, now) && okSlot(q))
    .map((q) => ({ ...q, pending: true, initials: state.me.initials, out_of_range: outOfRange(p, q.value) ? 1 : 0 }));
  const srv = (state.status?.readings || []).filter((r) => r.point_id === p.id && inPeriod(p.frequency, r.taken_at, now) && okSlot(r));
  const all = [...srv, ...local].sort((a, b) => a.taken_at.localeCompare(b.taken_at));
  return all[all.length - 1] || null;
}
// État d'un point : pour les points à créneaux, un créneau antérieur oublié aujourd'hui = en retard.
export function pointStatus(p, now = new Date()) {
  const sl = pointSlots(p);
  if (!sl.length) { const done = pointDone(p, now); return { done, state: taskState(p, done, now), slots: [] }; }
  const cur = slotAt(now, sl), idx = sl.indexOf(cur);
  const slots = sl.map((s, i) => ({ slot: s, done: pointDone(p, now, s), past: i < idx, current: i === idx }));
  const done = slots[idx].done;
  const missed = slots.some((x) => x.past && !x.done);
  return { done, slot: cur, slots, state: missed ? 'late' : done ? 'done' : 'due' };
}
export function checklistDone(c, now = new Date()) {
  const per = periodKey(c.frequency, now);
  const local = state.queue.find((q) => q.kind === 'run' && q.checklist_id === c.id && periodKey(c.frequency, new Date(q.done_at)) === per);
  if (local) return { ...local, pending: true, initials: state.me.initials };
  return (state.status?.runs || []).find((r) => r.checklist_id === c.id && r.period === per) || null;
}
// ------------------------------------------------------------------ semainier
export const SECTIONS = { ouverture: { label: 'Ouverture', hint: 'à terminer avant 10h00', until: 10 }, midi: { label: 'Midi / début d\'après-midi', hint: '', until: 16 }, soir: { label: 'Soir', hint: '', until: 24 } };
export const CATEGORIES = { securite: 'Sécurité', piscine: 'Piscine / eau', legionelle: 'Légionelle (ECS)', batiment: 'Bâtiment', activites: 'Activités', exterieur: 'Extérieur / déchets', ot: 'OT Expansive' };
export const weekday = (d) => d.getDay() || 7;
// Tâche reliée qui se coche toute seule (relevés, ronde) ; « leaks » se coche à la main avec contrôle visuel.
export const autoLink = (t) => !!t.link && t.link !== 'leaks';
export const taskNotes = (t) => { try { return JSON.parse(t.notes || '{}'); } catch { return {}; } };
export const taskNote = (t, d) => { const n = taskNotes(t); return n[weekday(d)] ?? n['*'] ?? ''; };
export const tasksForDay = (d, list = state.weekTasks) => list.filter((t) => t.days.includes(String(weekday(d))));
// Coches d'un jour (serveur + saisies en attente) ; status = données de la semaine concernée.
export function taskDone(t, dk, status = state.status, withQueue = true) {
  const srv = (status?.tasks || []).filter((x) => x.task_id === t.id && x.day === dk);
  const local = withQueue ? state.queue.filter((q) => q.kind === 'task' && q.task_id === t.id && dayKey(new Date(q.done_at)) === dk).map((q) => ({ ...q, pending: true, initials: state.me.initials })) : [];
  return [...srv, ...local];
}
// Tâche liée à un autre module : relevés d'un créneau, ou ronde du jour.
export function linkedState(t, d, status = state.status, withQueue = true) {
  const dk = dayKey(d);
  if (t.link.startsWith('temp:')) {
    const sl = t.link.slice(5);
    const pts = state.points.filter((p) => pointSlots(p).includes(sl));
    if (!pts.length) return null;
    const rs = (status?.readings || []).filter((r) => r.day === dk).concat(withQueue ? state.queue.filter((q) => q.kind === 'reading' && dayKey(new Date(q.taken_at)) === dk).map((q) => ({ ...q, initials: state.me.initials })) : []);
    const done = pts.filter((p) => rs.some((r) => r.point_id === p.id && (r.slot || slotAt(new Date(r.taken_at), pointSlots(p))) === sl));
    const last = rs.filter((r) => pts.some((p) => p.id === r.point_id)).sort((a, b) => a.taken_at.localeCompare(b.taken_at)).pop();
    const tour = state.checklists.find((c) => c.tour_slot === sl);
    const tourDone = tour ? !!((status?.runs || []).find((r) => r.checklist_id === tour.id && r.period === dk) || (withQueue && state.queue.find((q) => q.kind === 'run' && q.checklist_id === tour.id && dayKey(new Date(q.done_at)) === dk))) : true;
    return { n: done.length + (tour && tourDone ? 1 : 0), total: pts.length + (tour ? 1 : 0), done: done.length === pts.length && tourDone, last, href: `#/releves?c=${sl}` };
  }
  if (t.link.startsWith('checklist:')) {
    const id = Number(t.link.slice(10));
    const r = (status?.runs || []).find((x) => x.checklist_id === id && x.period === dk)
      || (withQueue ? state.queue.filter((q) => q.kind === 'run' && q.checklist_id === id && dayKey(new Date(q.done_at)) === dk).map((q) => ({ ...q, initials: state.me.initials }))[0] : null);
    return { n: r ? 1 : 0, total: 1, done: !!r, last: r ? { initials: r.initials, taken_at: r.done_at, nok: r.nok_count } : null, href: `#/rondes/${id}` };
  }
  return null;
}
export function semainierSummary(now = new Date()) {
  const dk = dayKey(now), out = [];
  for (const [sec, info] of Object.entries(SECTIONS)) {
    const list = tasksForDay(now).filter((t) => t.section === sec && !autoLink(t));
    if (!list.length) continue;
    const n = list.filter((t) => taskDone(t, dk).length).length;
    const startH = sec === 'ouverture' ? 0 : sec === 'midi' ? 11 : 16;
    const st = n === list.length ? 'done' : now.getHours() >= info.until ? 'late' : now.getHours() >= startH ? 'due' : 'upcoming';
    out.push({ section: sec, label: info.label, n, total: list.length, state: st });
  }
  return out;
}

// ------------------------------------------------------------------ calendrier
export const eventOn = (e, dk) => e.start_day <= dk && e.end_day >= dk;
export function eventsForDay(dk, list = state.status?.events || []) {
  const local = state.queue.filter((q) => q.kind === 'event').map((q) => ({ ...q, pending: true, initials: state.me.initials }));
  return [...list, ...local].filter((e) => eventOn(e, dk)).sort((a, b) => (a.start_time || '00:00').localeCompare(b.start_time || '00:00'));
}
export function eventTime(e, dk) {
  if (!e.start_time) return e.start_day === e.end_day ? 'Journée' : `Journée (${e.start_day === dk ? 'début' : e.end_day === dk ? 'fin' : 'suite'})`;
  if (e.start_day !== e.end_day) return dk === e.start_day ? `dès ${e.start_time.replace(':', 'h')}` : dk === e.end_day ? `jusqu'à ${(e.end_time || '21:30').replace(':', 'h')}` : 'Journée';
  return `${e.start_time.replace(':', 'h')}${e.end_time ? '–' + e.end_time.replace(':', 'h') : ''}`;
}

export function todo(now = new Date()) {
  const items = [];
  for (const p of state.points) {
    const st = pointStatus(p, now);
    items.push({ type: 'point', obj: p, done: st.done, state: st.state, slots: st.slots, slot: st.slot });
  }
  for (const c of state.checklists.filter((x) => !x.tour_slot)) {
    const done = checklistDone(c, now);
    items.push({ type: 'checklist', obj: c, done, state: taskState(c, done, now) });
  }
  return items;
}
export { dayKey, weekKey, monthKey };
