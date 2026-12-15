// Lecture des OT Expansive pour le site du club, via une session ouverte par un agent depuis l'appli.
// Le mot de passe ne fait que transiter : seule la session (cookies / jeton) est conservée jusqu'à expiration.
import { db, audit } from './db.js';

const meta = (k) => db.prepare('SELECT v FROM meta WHERE k = ?').get(k)?.v || '';
const setMeta = (k, v) => db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run(k, v);

db.exec(`CREATE TABLE IF NOT EXISTS expansive_wo (
  id INTEGER PRIMARY KEY,
  ref TEXT, summary TEXT, description TEXT, state TEXT, status TEXT, priority TEXT, location TEXT, engineer TEXT, contractor TEXT,
  created_at TEXT, updated_at TEXT, due_date TEXT, completed_at TEXT, closed_at TEXT,
  bucket TEXT, seen_at TEXT
)`);

export function config() {
  const u = meta('expansive_form_url');
  const m = u.match(/^(https?:\/\/[^/]+)\/external\/work-order-form\/[^/]+\/(\d+)/);
  return m ? { origin: m[1], site: m[2] } : null;
}

// ------------------------------------------------------------------ cookies
function parseSetCookies(res) {
  let list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  if (!list.length) { const raw = res.headers.get('set-cookie'); if (raw) list = raw.split(/,(?=\s*[A-Za-z0-9_\-]+=)/); }
  return list.map((c) => c.split(';')[0].trim()).filter((c) => c.includes('='));
}
function mergeCookies(jar, res) {
  const map = new Map(jar.map((c) => [c.split('=')[0], c]));
  for (const c of parseSetCookies(res)) map.set(c.split('=')[0], c);
  return [...map.values()];
}
const xsrf = (jar) => { const c = jar.find((x) => x.startsWith('XSRF-TOKEN=')); return c ? decodeURIComponent(c.slice(11)) : ''; };
function findToken(o, depth = 0) {
  if (!o || typeof o !== 'object' || depth > 4) return '';
  for (const [k, v] of Object.entries(o)) {
    if (/^(access_token|token|plainTextToken)$/.test(k) && typeof v === 'string' && v.length > 20) return v;
    const t = findToken(v, depth + 1); if (t) return t;
  }
  return '';
}

async function call(path, { method = 'GET', body, session } = {}) {
  const cfg = config(); if (!cfg) throw new Error('Expansive non configuré');
  const s = session || JSON.parse(meta('expansive_session') || 'null');
  if (!s) throw Object.assign(new Error('Non connecté à Expansive'), { auth: true });
  const headers = { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest', Referer: `${cfg.origin}/dashboard`, Origin: cfg.origin, 'User-Agent': 'Mozilla/5.0 (appli maintenance club)' };
  if (s.cookies.length) headers.Cookie = s.cookies.join('; ');
  const x = xsrf(s.cookies); if (x) headers['X-XSRF-TOKEN'] = x;
  if (s.bearer) headers.Authorization = `Bearer ${s.bearer}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${cfg.origin}/api/${path.replace(/^\//, '')}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
  s.cookies = mergeCookies(s.cookies, res);
  if (!session) setMeta('expansive_session', JSON.stringify(s));
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* */ }
  if (res.status === 401 || res.status === 419) throw Object.assign(new Error('Session Expansive expirée'), { auth: true });
  if (!res.ok) throw Object.assign(new Error((json && [].concat(json.message || []).join(' ')) || `Expansive ${res.status}`), { status: res.status, json });
  return json;
}

// ------------------------------------------------------------------ connexion
export async function login(username, password, userId) {
  const cfg = config(); if (!cfg) throw new Error('Expansive non configuré (Admin › Réglages)');
  const s = { cookies: [], bearer: '', at: new Date().toISOString(), by: userId };
  const r0 = await fetch(`${cfg.origin}/api/csrf-cookie`, { headers: { Accept: 'application/json', Referer: `${cfg.origin}/login` }, redirect: 'manual' });
  s.cookies = mergeCookies(s.cookies, r0);
  let data;
  try { data = await call('login', { method: 'POST', body: { username, password }, session: s }); }
  catch (e) {
    if (e.status === 422 || e.status === 401 || e.auth) throw new Error(e.json ? [].concat(e.json.message || 'Identifiants refusés par Expansive').join(' ') : 'Identifiants refusés par Expansive');
    if (e.status === 403) throw new Error("Expansive refuse la connexion depuis le serveur (protection anti-robot). Il faudra une clé API officielle.");
    throw e;
  }
  s.bearer = findToken(data);
  const user = data?.data || data || {};
  s.user_name = user.name || user.username || username;
  const otp = JSON.stringify(data || {}).match(/"(otp_required|requires_otp|two_factor[a-z_]*|mfa_required)"\s*:\s*true/i);
  setMeta('expansive_session', JSON.stringify(s));
  setMeta('expansive_sync_error', '');
  audit(userId, 'connexion Expansive', { as: s.user_name });
  return { otp_required: !!otp, user: s.user_name };
}
export async function otp(code, userId) {
  await call('auth/otp/authenticate', { method: 'POST', body: { otp: String(code) } });
  audit(userId, 'connexion Expansive (code)');
}
export function logout(userId) {
  setMeta('expansive_session', '');
  audit(userId, 'déconnexion Expansive');
}

// ------------------------------------------------------------------ synchronisation
const BUCKETS = [
  ['attente', 'Triaging,Sourcing'],
  ['en cours', 'In Progress,Review'],
];
function row(w, bucket) {
  const name = (x) => (x && typeof x === 'object' ? x.name || x.display_name || '' : x || '');
  return { id: w.id, ref: w.display_reference || `#${w.id}`, summary: w.summary || '', description: w.description || '', state: name(w.state), status: w.state?.status || '',
    priority: name(w.work_order_priority), location: name(w.primary_location), engineer: name(w.engineer), contractor: name(w.contractor),
    created_at: w.created_at, updated_at: w.updated_at, due_date: w.due_date, completed_at: w.service_completed_at || w.completed_at, closed_at: w.closed_at, bucket };
}
async function list(filter) {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const q = new URLSearchParams({ ...filter, per_page: '100', page: String(page), sort: '-created_at' });
    const j = await call(`work_order?${q}`);
    out.push(...(j?.data || []));
    if (!j?.meta || page >= j.meta.last_page) break;
  }
  return out;
}
let syncing = null;
export function sync() {
  if (syncing) return syncing;
  syncing = (async () => {
    const cfg = config();
    if (!cfg || !meta('expansive_session')) return { ok: false };
    const base = { 'filter[site_id]': cfg.site, 'filter[WorkOrderType.supertype]': 'Reactive' };
    try {
      const rows = [];
      for (const [bucket, st] of BUCKETS) for (const w of await list({ ...base, 'filter[State.status]': st })) rows.push(row(w, bucket));
      for (const w of await list({ ...base, 'filter[service_completed_at]': 'range:-30d/now' })) if (!rows.some((r) => r.id === w.id)) rows.push(row(w, 'réalisé'));
      const now = new Date().toISOString();
      const ins = db.prepare(`INSERT OR REPLACE INTO expansive_wo (id, ref, summary, description, state, status, priority, location, engineer, contractor, created_at, updated_at, due_date, completed_at, closed_at, bucket, seen_at)
        VALUES (@id,@ref,@summary,@description,@state,@status,@priority,@location,@engineer,@contractor,@created_at,@updated_at,@due_date,@completed_at,@closed_at,@bucket,@seen_at)`);
      db.transaction(() => {
        db.prepare('DELETE FROM expansive_wo').run();
        for (const r of rows) ins.run({ ...r, seen_at: now });
        // Rapprochement : OT envoyés depuis l'appli → n° d'OT (même résumé, créé dans l'heure qui suit l'envoi)
        for (const a of db.prepare("SELECT id, expansive_summary, expansive_sent_at FROM anomalies WHERE expansive_sent_at IS NOT NULL AND ot_number = '' AND expansive_summary <> ''").all()) {
          const t = new Date(a.expansive_sent_at).getTime();
          const hit = rows.find((r) => r.summary.trim() === a.expansive_summary.trim() && Math.abs(new Date(r.created_at).getTime() - t) < 3600000);
          if (hit) db.prepare('UPDATE anomalies SET ot_number = ? WHERE id = ?').run(String(hit.id), a.id);
        }
        // OT réalisés côté Expansive → anomalie clôturée côté appli
        for (const r of rows.filter((x) => x.bucket === 'réalisé')) {
          db.prepare(`UPDATE anomalies SET status = 'clôturée', closed_at = ?, closure_note = ? WHERE ot_number = ? AND status <> 'clôturée'`).run(r.completed_at || now, `Réalisé dans Expansive (${r.state})`, String(r.id));
        }
      })();
      setMeta('expansive_last_sync', now);
      setMeta('expansive_sync_error', '');
      return { ok: true, n: rows.length };
    } catch (e) {
      setMeta('expansive_sync_error', e.message);
      if (e.auth) setMeta('expansive_session', '');
      return { ok: false, error: e.message || 'Erreur de synchronisation' };
    }
  })();
  // Attention : si la fonction rend la main sans attendre (pas de session), un finally interne
  // s'exécuterait avant l'affectation et laisserait « syncing » bloqué. On libère donc ici.
  const p = syncing;
  p.finally(() => { if (syncing === p) syncing = null; });
  return p;
}
export function state() {
  const s = JSON.parse(meta('expansive_session') || 'null');
  const cfg = config();
  return { configured: !!cfg, connected: !!s, user: s?.user_name || '', since: s?.at || '', last_sync: meta('expansive_last_sync'), error: meta('expansive_sync_error'),
    origin: cfg?.origin || '', items: db.prepare("SELECT * FROM expansive_wo ORDER BY CASE bucket WHEN 'attente' THEN 0 WHEN 'en cours' THEN 1 ELSE 2 END, created_at DESC").all() };
}
setInterval(() => { sync().catch(() => {}); }, 15 * 60000).unref();
setTimeout(() => { sync().catch(() => {}); }, 20000).unref();
