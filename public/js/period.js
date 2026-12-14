// Périodes partagées serveur / client (dates locales, Europe/Paris côté serveur via TZ).
export const pad = (n) => String(n).padStart(2, '0');
export const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const monthKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
export function parseDay(k) { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d, 12); }
export function isoWeek(d = new Date()) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  const w = Math.ceil(((t - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7);
  return { year: y, week: w };
}
export const weekKey = (d = new Date()) => { const { year, week } = isoWeek(d); return `${year}-W${pad(week)}`; };
export function mondayOf(d = new Date()) {
  const m = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12);
  m.setDate(m.getDate() - ((m.getDay() || 7) - 1));
  return m;
}
export function addDays(d, n) { const r = new Date(d); r.setDate(r.getDate() + n); return r; }
export function periodKey(freq, d = new Date()) {
  if (freq === 'weekly') return weekKey(d);
  if (freq === 'monthly') return monthKey(d);
  return dayKey(d);
}
// Date (jour) d'échéance d'une tâche pour la période contenant d.
export function dueDay(task, d = new Date()) {
  if (task.frequency === 'weekly') return dayKey(addDays(mondayOf(d), (task.due_day || 1) - 1));
  if (task.frequency === 'monthly') {
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    return `${monthKey(d)}-${pad(Math.min(task.due_day || 1, last))}`;
  }
  return dayKey(d);
}
// 'done' | 'late' | 'due' (à faire aujourd'hui) | 'upcoming'
export function taskState(task, done, now = new Date()) {
  if (done) return 'done';
  const today = dayKey(now), due = dueDay(task, now);
  if (due < today) return 'late';
  if (due === today) return 'due';
  return 'upcoming';
}
export const FREQ_LABEL = { daily: 'Quotidien', weekly: 'Hebdomadaire', monthly: 'Mensuel' };
export const DAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];

// Créneaux de relevé (ex. carnet ECS : matin / midi / soir). Un point sans créneau = 1 relevé par période.
export const SLOTS = { matin: { label: 'Matin', from: 0 }, midi: { label: 'Midi', from: 11 }, soir: { label: 'Soir', from: 16 } };
export const pointSlots = (p) => (p.slots ? p.slots.split(',').filter((s) => SLOTS[s]) : []);
export function slotAt(d = new Date(), allowed = Object.keys(SLOTS)) {
  let cur = allowed[0];
  for (const s of allowed) if (d.getHours() >= SLOTS[s].from) cur = s;
  return cur;
}
