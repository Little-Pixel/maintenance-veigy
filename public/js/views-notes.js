// Transmissions : consignes et infos entre agents, affichées à la prise de poste.
import { h, toast, modal, api, state, enqueue, emit, fmtDateTime, isManager } from './core.js';
import { kv, uuid } from './store.js';
import { photoField, photoImg } from './views-terrain.js';

export async function loadNotes() {
  try { const n = await api('/api/notes'); await kv.set('notes', n); state.notes = n; }
  catch { state.notes = (await kv.get('notes')) || state.notes || []; }
  const local = state.queue.filter((q) => q.kind === 'note').map((q) => ({ ...q, pending: true, user_name: state.me.name, initials: state.me.initials, read_at: q.at, readers: [state.me.initials] }));
  emit('notes');
  return [...local, ...state.notes];
}
export const unread = (list) => list.filter((n) => !n.read_at && !n.pending);
export async function markRead(list) {
  const ids = unread(list).map((n) => n.id);
  if (!ids.length) return;
  try { await api('/api/notes/read', { method: 'POST', body: { ids } }); for (const n of state.notes || []) if (ids.includes(n.id)) n.read_at = new Date().toISOString(); emit('notes'); } catch { /* hors ligne */ }
}
const today = () => new Date().toISOString().slice(0, 10);
export function noteCard(n, { compact = false } = {}) {
  const pinned = n.pinned_until && n.pinned_until >= today();
  return h('div', { class: `note-card ${n.important ? 'imp' : ''} ${!n.read_at && !n.pending ? 'unread' : ''}` },
    h('div', { class: 'note-meta' }, n.important ? h('span', { class: 'prio haute' }, 'Important') : null, pinned ? h('span', { class: 'badge due' }, `📌 jusqu'au ${n.pinned_until.split('-').reverse().join('/')}`) : null,
      h('small', { class: 'muted' }, ` ${n.user_name} · ${fmtDateTime(n.at)}${n.pending ? ' ⏳' : ''}`)),
    h('p', { class: 'pre' }, compact && n.text.length > 220 ? n.text.slice(0, 220) + '…' : n.text),
    compact ? null : photoImg(n.photo),
    compact ? null : h('div', { class: 'note-foot' }, h('small', { class: 'muted' }, n.readers?.length ? `Lu par : ${n.readers.join(', ')}` : ''),
      !n.pending && n.id && (n.user_id === state.me.id || isManager()) ? h('button', { class: 'link', onclick: async () => {
        if (!(await modal('Retirer la transmission', h('p', {}, 'Elle ne sera plus affichée aux agents.'), [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Retirer', class: 'danger', value: true }]))) return;
        try { await api(`/api/notes/${n.id}/delete`, { method: 'POST', body: {} }); toast('Transmission retirée', 'ok'); emit('route'); } catch (e) { toast(e.message, 'err'); }
      } }, 'Retirer') : null));
}
export async function viewNotes() {
  const list = await loadNotes();
  let photo = null;
  const text = h('textarea', { rows: 3, placeholder: "Info à transmettre : intervention en cours, consigne, matériel en panne, suite à donner…" });
  const imp = h('input', { type: 'checkbox' });
  const pin = h('input', { type: 'date', min: today() });
  const pinned = list.filter((n) => n.pinned_until && n.pinned_until >= today());
  const rest = list.filter((n) => !pinned.includes(n));
  const view = h('div', { class: 'view narrow' },
    h('h2', {}, 'Transmissions'),
    h('section', { class: 'card form' },
      text,
      h('div', { class: 'row' }, h('label', { class: 'check' }, imp, ' Important'), h('label', {}, 'Afficher en tête jusqu\'au (facultatif)', pin)),
      photoField((id) => { photo = id; }),
      h('button', { class: 'btn', onclick: async () => {
        if (!text.value.trim()) return toast('Écris ta transmission.', 'err');
        await enqueue({ kind: 'note', uuid: uuid(), text: text.value.trim(), important: imp.checked, pinned_until: pin.value || null, photo, at: new Date().toISOString() });
        toast('Transmission publiée', 'ok');
        setTimeout(() => emit('route'), 600);
      } }, 'Publier')),
    pinned.length ? h('section', {}, h('h3', {}, '📌 Épinglées'), pinned.map((n) => noteCard(n))) : null,
    h('section', {}, h('h3', {}, '30 derniers jours'), rest.length ? rest.map((n) => noteCard(n)) : h('p', { class: 'empty' }, 'Aucune transmission.')));
  setTimeout(() => markRead(list), 1500);
  return view;
}
