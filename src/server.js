import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyCookie from '@fastify/cookie';
import fastifyMultipart from '@fastify/multipart';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, audit, seedIfEmpty, PHOTO_DIR, DATA_DIR } from './db.js';
import { dayKey, periodKey, weekKey, mondayOf, addDays, parseDay, monthKey, SLOTS, pointSlots, slotAt } from '../public/js/period.js';
import { exportXlsx } from './export.js';
import { applyEcsPreset, applySemainierPreset, applyExpansiveDefaults, applyLeakLinkPreset } from './presets.js';
import * as EX from './expansive.js';
import * as LB from './logbook.js';
import * as JOBS from './jobs.js';
import * as LK from './leaks.js';
import { monthReport } from './report.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8090);
const HOST = process.env.BIND || '127.0.0.1';
const SECURE = process.env.COOKIE_SECURE !== '0';
const SESSION_DAYS = 60;
// Version = empreinte des fichiers du client : change à chaque mise à jour, ce qui renouvelle le cache hors ligne.
const VERSION = (() => {
  const hash = crypto.createHash('sha1');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).forEach((e) => {
    const f = path.join(d, e.name);
    if (e.isDirectory()) walk(f); else hash.update(e.name).update(fs.readFileSync(f));
  });
  walk(path.join(ROOT, 'public'));
  return hash.digest('hex').slice(0, 10);
})();
const SW = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8').replace('__VERSION__', VERSION);

seedIfEmpty();
applyEcsPreset();
applySemainierPreset();
applyExpansiveDefaults();
applyLeakLinkPreset();

const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'warn' }, bodyLimit: 2 * 1024 * 1024, trustProxy: true });
await app.register(fastifyCookie);
await app.register(fastifyMultipart, { limits: { fileSize: 12 * 1024 * 1024, files: 1 } });
await app.register(fastifyStatic, { root: path.join(ROOT, 'public'), index: 'index.html', setHeaders(res, p) {
  if (/sw\.js$|index\.html$|manifest/.test(p)) res.setHeader('Cache-Control', 'no-cache');
} });

const ROLE_RANK = { tech: 1, manager: 2, admin: 3 };
const now = () => new Date();
const iso = (d = now()) => d.toISOString();
const uuidOk = (u) => typeof u === 'string' && /^[0-9a-f-]{16,40}$/i.test(u);
const num = (v) => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
const fr = (v) => String(v).replace('.', ',');
const str = (v, max = 2000) => String(v ?? '').trim().slice(0, max);
class HttpError extends Error { constructor(code, msg) { super(msg); this.statusCode = code; } }
const fail = (code, msg) => { throw new HttpError(code, msg); };

app.setErrorHandler((err, req, reply) => {
  const code = err.statusCode || 500;
  if (code >= 500) req.log.error(err);
  reply.code(code).send({ error: code >= 500 ? 'Erreur serveur' : err.message });
});

// ------------------------------------------------------------------ sessions
function userFromReq(req) {
  const t = req.cookies.mt_session;
  if (!t) return null;
  const s = db.prepare('SELECT s.*, u.id uid, u.login, u.name, u.initials, u.role, u.must_change, u.active FROM sessions s JOIN users u ON u.id = s.user_id WHERE token = ?').get(t);
  if (!s || s.expires_at < Date.now() || !s.active) return null;
  if (s.expires_at - Date.now() < (SESSION_DAYS - 1) * 86400000) {
    db.prepare('UPDATE sessions SET expires_at = ? WHERE token = ?').run(Date.now() + SESSION_DAYS * 86400000, t);
  }
  return { id: s.uid, login: s.login, name: s.name, initials: s.initials, role: s.role, must_change: !!s.must_change };
}
function guard(minRole = 'tech', { allowMustChange = false } = {}) {
  return async (req) => {
    if (req.method !== 'GET' && !/json|multipart/.test(req.headers['content-type'] || '') && req.headers['x-requested-with'] !== 'mt') fail(400, 'Requête refusée');
    const u = userFromReq(req);
    if (!u) fail(401, 'Session expirée, reconnecte-toi.');
    if (u.must_change && !allowMustChange) fail(403, 'Mot de passe à changer');
    if (ROLE_RANK[u.role] < ROLE_RANK[minRole]) fail(403, 'Accès réservé');
    req.user = u;
  };
}
const tech = guard('tech'), manager = guard('manager'), admin = guard('admin');
function setSession(reply, userId, ua) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (token, user_id, expires_at, user_agent) VALUES (?,?,?,?)').run(token, userId, Date.now() + SESSION_DAYS * 86400000, str(ua, 200));
  reply.setCookie('mt_session', token, { path: '/', httpOnly: true, sameSite: 'strict', secure: SECURE, maxAge: SESSION_DAYS * 86400 });
}

// Anti force brute : 8 essais / 15 min par identifiant + IP.
const attempts = new Map();
function throttle(key) {
  const t = Date.now(), a = (attempts.get(key) || []).filter((x) => t - x < 15 * 60000);
  if (a.length >= 8) fail(429, 'Trop de tentatives, réessaie dans 15 minutes.');
  a.push(t); attempts.set(key, a);
}

app.get('/sw.js', async (req, reply) => reply.type('application/javascript').header('Cache-Control', 'no-cache').send(SW));
app.get('/robots.txt', async (req, reply) => reply.type('text/plain').send('User-agent: *\nDisallow: /\n'));
// Lien de téléchargement temporaire créé par « deploy/backup.sh --lien » (fichier supprimé au bout de 30 min).
app.get('/sauvegarde/:f', async (req, reply) => {
  const f = req.params.f;
  if (!/^dl-[A-Za-z0-9]{16,}\.tar\.gz$/.test(f) || !fs.existsSync(path.join(DATA_DIR, f))) return reply.code(404).send('Introuvable');
  reply.header('Content-Disposition', 'attachment; filename="maintenance-sauvegarde.tar.gz"').type('application/gzip');
  return fs.createReadStream(path.join(DATA_DIR, f));
});
app.get('/update.json', async (req, reply) => {
  try { return reply.type('application/json').header('Cache-Control', 'no-cache').send(fs.readFileSync(path.join(DATA_DIR, 'update.json'))); }
  catch { return { state: 'inconnu' }; }
});
app.get('/api/health', async () => ({ ok: true, version: VERSION }));

app.post('/api/login', async (req, reply) => {
  const login = str(req.body?.login, 64), pass = String(req.body?.password ?? '');
  throttle(`${login.toLowerCase()}|${req.ip}`);
  const u = db.prepare('SELECT * FROM users WHERE login = ? AND active = 1').get(login);
  if (!u || !bcrypt.compareSync(pass, u.pass_hash)) fail(401, 'Identifiant ou mot de passe incorrect.');
  attempts.delete(`${login.toLowerCase()}|${req.ip}`);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  setSession(reply, u.id, req.headers['user-agent']);
  audit(u.id, 'connexion');
  return { ok: true, must_change: !!u.must_change };
});
app.post('/api/logout', async (req, reply) => {
  if (req.cookies.mt_session) db.prepare('DELETE FROM sessions WHERE token = ?').run(req.cookies.mt_session);
  reply.clearCookie('mt_session', { path: '/' });
  return { ok: true };
});
app.post('/api/password', { preHandler: guard('tech', { allowMustChange: true }) }, async (req) => {
  const { current, next } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!bcrypt.compareSync(String(current ?? ''), u.pass_hash)) fail(400, 'Mot de passe actuel incorrect.');
  if (typeof next !== 'string' || next.length < 8) fail(400, 'Le nouveau mot de passe doit faire au moins 8 caractères.');
  if (next === current) fail(400, "Choisis un mot de passe différent de l'actuel.");
  db.prepare('UPDATE users SET pass_hash = ?, must_change = 0 WHERE id = ?').run(bcrypt.hashSync(next, 10), u.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token <> ?').run(u.id, req.cookies.mt_session);
  audit(u.id, 'mot de passe changé');
  return { ok: true };
});

// ------------------------------------------------------------------ référentiel
function config() {
  const points = db.prepare('SELECT * FROM points WHERE active = 1 ORDER BY sort, code').all();
  const checklists = db.prepare('SELECT * FROM checklists WHERE active = 1 ORDER BY sort, name').all();
  const items = db.prepare('SELECT i.* FROM checklist_items i JOIN checklists c ON c.id = i.checklist_id WHERE i.active = 1 AND c.active = 1 ORDER BY i.sort, i.id').all();
  for (const c of checklists) c.items = items.filter((i) => i.checklist_id === c.id);
  const weekTasks = db.prepare('SELECT * FROM week_tasks WHERE active = 1 ORDER BY sort, id').all();
  return { points, checklists, weekTasks, settings: settings() };
}
function settings() {
  const m = Object.fromEntries(db.prepare("SELECT k, v FROM meta WHERE k LIKE 'expansive_%'").all().map((r) => [r.k, r.v]));
  return { expansive_form_url: m.expansive_form_url || '', expansive_login_url: m.expansive_login_url || '', expansive_email: m.expansive_email || '' };
}
function eventsBetween(from, to) {
  return db.prepare(`SELECT e.id, e.uuid, e.title, e.details, e.zone, e.start_day, e.end_day, e.start_time, e.end_time, e.created_by, e.created_at, u.name created_name, u.initials
    FROM events e JOIN users u ON u.id = e.created_by WHERE e.cancelled_at IS NULL AND e.start_day <= ? AND e.end_day >= ? ORDER BY e.start_day, COALESCE(e.start_time, '00:00')`).all(to, from);
}
// Anomalie : traitement « See it, Fix it » (corrigé sur place) ou OT Expansive n°, priorité H / M / B.
const PRIO_HMB = { H: 'haute', M: 'normale', B: 'basse' };
function treatmentFields(a) {
  const treatment = ['fix', 'ot'].includes(a.treatment) ? a.treatment : '';
  const ot_number = treatment === 'ot' ? str(a.ot_number, 30) : '';
  const priority = PRIO_HMB[a.priority] || (['basse', 'normale', 'haute', 'urgente'].includes(a.priority) ? a.priority : 'normale');
  return { treatment, ot_number, priority };
}
function applyTreatment(anomalyUuid, t, uid, at) {
  if (!t.treatment) return;
  if (t.treatment === 'fix') db.prepare("UPDATE anomalies SET treatment = 'fix', status = 'clôturée', closed_by = ?, closed_at = ?, closure_note = CASE WHEN closure_note = '' THEN 'See it, Fix it : corrigé sur place' ELSE closure_note END WHERE uuid = ?").run(uid, at, anomalyUuid);
  else db.prepare("UPDATE anomalies SET treatment = 'ot', ot_number = ?, status = CASE WHEN status = 'ouverte' THEN 'en cours' ELSE status END WHERE uuid = ?").run(t.ot_number, anomalyUuid);
}
app.get('/api/bootstrap', { preHandler: guard('tech', { allowMustChange: true }) }, async (req) => ({
  me: req.user, version: VERSION, server_time: iso(), ...config(),
}));

// État d'avancement pour une date : ce qui est fait dans la période courante de chaque tâche.
function statusFor(d) {
  const day = dayKey(d), mon = mondayOf(d), week = weekKey(d), month = monthKey(d);
  const weekStart = dayKey(mon), weekEnd = dayKey(addDays(mon, 6));
  const monthStart = `${month}-01`, monthEnd = `${month}-31`;
  const readings = db.prepare(`SELECT r.id, r.uuid, r.point_id, r.slot, r.photo, r.photo_check, r.comment, r.value, r.out_of_range, r.taken_at, r.day, u.initials
    FROM readings r JOIN users u ON u.id = r.user_id
    WHERE r.voided_by IS NULL AND r.day BETWEEN ? AND ? ORDER BY r.taken_at`).all(weekStart < monthStart ? weekStart : monthStart, weekEnd > monthEnd ? weekEnd : monthEnd);
  const runs = db.prepare(`SELECT r.id, r.uuid, r.checklist_id, r.period, r.done_at, r.nok_count, r.validated_at, u.initials
    FROM runs r JOIN users u ON u.id = r.user_id WHERE r.period IN (?,?,?) OR (r.period BETWEEN ? AND ?)`).all(day, week, month, weekStart, weekEnd);
  const tasks = db.prepare(`SELECT t.id, t.uuid, t.task_id, t.day, t.done_at, t.ot, t.comment, t.user_id, t.check_ok, t.check_comment, t.check_at, u.initials, c.name check_name
    FROM task_done t JOIN users u ON u.id = t.user_id LEFT JOIN users c ON c.id = t.check_by WHERE t.voided_by IS NULL AND t.day BETWEEN ? AND ? ORDER BY t.done_at`).all(weekStart, weekEnd);
  const infos = db.prepare('SELECT i.id, i.uuid, i.day, i.at, i.text, u.initials, u.name FROM day_infos i JOIN users u ON u.id = i.user_id WHERE i.day BETWEEN ? AND ? ORDER BY i.at').all(weekStart, weekEnd);
  const visas = db.prepare('SELECT v.kind, v.at, u.name FROM week_visas v JOIN users u ON u.id = v.user_id WHERE v.week = ?').all(week);
  const events = eventsBetween(weekStart, weekEnd);
  return { day, week, month, weekStart, readings, runs, tasks, infos, visas, events };
}
app.get('/api/status', { preHandler: tech }, async (req) => {
  const d = req.query.day ? parseDay(String(req.query.day)) : now();
  return statusFor(d);
});

// ------------------------------------------------------------------ synchronisation (idempotente par uuid)
const insReading = db.prepare(`INSERT OR IGNORE INTO readings (uuid, point_id, value, min, max, out_of_range, comment, user_id, taken_at, day, slot, photo, photo_check)
  VALUES (@uuid,@point_id,@value,@min,@max,@out_of_range,@comment,@user_id,@taken_at,@day,@slot,@photo,@photo_check)`);
const insEvent = db.prepare(`INSERT OR IGNORE INTO events (uuid, title, details, zone, start_day, end_day, start_time, end_time, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`);
const insLeak = db.prepare(`INSERT OR IGNORE INTO leaks (uuid, level, x, y, title, zone, description, important, photo, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
const insLeakInt = db.prepare(`INSERT OR IGNORE INTO leak_interventions (uuid, leak_id, user_id, at, important, action, resolved, photo, tray_emptied) VALUES (?,?,?,?,?,?,?,?,?)`);
const insLeakCheck = db.prepare(`INSERT OR IGNORE INTO leak_checks (uuid, leak_id, user_id, at, wet) VALUES (?,?,?,?,?)`);
const insNote = db.prepare(`INSERT OR IGNORE INTO notes (uuid, text, important, pinned_until, photo, user_id, at) VALUES (?,?,?,?,?,?,?)`);
const insAnomaly = db.prepare(`INSERT OR IGNORE INTO anomalies (uuid, title, description, zone, priority, source, source_ref, photo, created_by, created_at)
  VALUES (@uuid,@title,@description,@zone,@priority,@source,@source_ref,@photo,@created_by,@created_at)`);
const insRun = db.prepare(`INSERT OR IGNORE INTO runs (uuid, checklist_id, period, user_id, started_at, done_at, comment, nok_count)
  VALUES (@uuid,@checklist_id,@period,@user_id,@started_at,@done_at,@comment,@nok_count)`);
const insAnswer = db.prepare(`INSERT INTO run_answers (run_id, item_id, label, status, value, comment, photo, treatment, ot_number, priority) VALUES (?,?,?,?,?,?,?,?,?,?)`);
const insTaskDone = db.prepare(`INSERT OR IGNORE INTO task_done (uuid, task_id, day, user_id, done_at, ot, comment) VALUES (?,?,?,?,?,?,?)`);
const insInfo = db.prepare(`INSERT OR IGNORE INTO day_infos (uuid, day, user_id, at, text) VALUES (?,?,?,?,?)`);

function clientTime(v) {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return now();
  if (d.getTime() > Date.now() + 10 * 60000) return now(); // horloge du téléphone en avance
  return d;
}
function photoRef(p) { return uuidOk(p) && db.prepare('SELECT 1 FROM photos WHERE uuid = ?').get(p) ? p : null; }
function derivedUuid(base, suffix) { return crypto.createHash('sha1').update(base + suffix).digest('hex').slice(0, 32); }

app.post('/api/sync', { preHandler: tech }, async (req) => {
  const body = req.body || {}, uid = req.user.id, accepted = [], rejected = [];
  const tx = db.transaction(() => {
    for (const r of (body.readings || []).slice(0, 500)) {
      try {
        if (!uuidOk(r.uuid)) fail(400, 'uuid');
        const p = db.prepare('SELECT * FROM points WHERE id = ?').get(r.point_id);
        if (!p) fail(400, 'Point inconnu');
        const value = num(r.value); if (value === null || value < -50 || value > 120) fail(400, 'Valeur invalide');
        const t = clientTime(r.taken_at);
        const oor = (p.min !== null && value < p.min) || (p.max !== null && value > p.max) ? 1 : 0;
        const sl = pointSlots(p), slot = sl.includes(r.slot) ? r.slot : sl.length ? slotAt(t, sl) : '';
        const res = insReading.run({ uuid: r.uuid, point_id: p.id, value, min: p.min, max: p.max, out_of_range: oor, comment: str(r.comment), user_id: uid, taken_at: iso(t), day: dayKey(t), slot, photo: photoRef(r.photo), photo_check: r.photo_check ? 1 : 0 });
        if (res.changes && oor) {
          const lim = p.min !== null && value < p.min ? `min ${fr(p.min)} °C` : `max ${fr(p.max)} °C`;
          insAnomaly.run({ uuid: derivedUuid(r.uuid, 'a'), title: `${p.code} ${p.label} : ${fr(value)} °C (${lim})${slot ? ` · relevé du ${SLOTS[slot].label.toLowerCase()}` : ''}`, description: str(r.comment), zone: p.zone, priority: 'haute', source: 'température', source_ref: r.uuid, photo: photoRef(r.photo), created_by: uid, created_at: iso(t) });
        }
        accepted.push(r.uuid);
      } catch (e) { rejected.push({ uuid: r.uuid, error: e.message }); }
    }
    for (const a of (body.anomalies || []).slice(0, 200)) {
      try {
        if (!uuidOk(a.uuid)) fail(400, 'uuid');
        if (!str(a.title)) fail(400, 'Titre manquant');
        const tr = treatmentFields(a), at = iso(clientTime(a.created_at));
        const res = insAnomaly.run({ uuid: a.uuid, title: str(a.title, 200), description: str(a.description), zone: str(a.zone, 100), priority: tr.priority, source: 'manuel', source_ref: null, photo: photoRef(a.photo), created_by: uid, created_at: at });
        if (res.changes) applyTreatment(a.uuid, tr, uid, at);
        accepted.push(a.uuid);
      } catch (e) { rejected.push({ uuid: a.uuid, error: e.message }); }
    }
    for (const r of (body.runs || []).slice(0, 100)) {
      try {
        if (!uuidOk(r.uuid)) fail(400, 'uuid');
        if (db.prepare('SELECT 1 FROM runs WHERE uuid = ?').get(r.uuid)) { accepted.push(r.uuid); continue; }
        const c = db.prepare('SELECT * FROM checklists WHERE id = ?').get(r.checklist_id);
        if (!c) fail(400, 'Liste inconnue');
        const t = clientTime(r.done_at);
        const items = new Map(db.prepare('SELECT * FROM checklist_items WHERE checklist_id = ?').all(c.id).map((i) => [i.id, i]));
        const answers = [];
        for (const a of r.answers || []) {
          const it = items.get(Number(a.item_id)); if (!it) continue;
          let status = a.status, value = str(a.value, 500);
          if (it.type === 'check') { if (!['ok', 'nok', 'na'].includes(status)) fail(400, `Réponse manquante : ${it.label}`); value = ''; }
          else if (it.type === 'number') {
            const v = num(value);
            if (v === null) status = 'na';
            else status = (it.min !== null && v < it.min) || (it.max !== null && v > it.max) ? 'nok' : 'value';
          } else status = value ? 'value' : 'na';
          answers.push({ it, status, value, comment: str(a.comment), photo: photoRef(a.photo), tr: treatmentFields(a) });
        }
        const nok = answers.filter((a) => a.status === 'nok');
        const run = insRun.run({ uuid: r.uuid, checklist_id: c.id, period: periodKey(c.frequency, t), user_id: uid, started_at: r.started_at ? iso(clientTime(r.started_at)) : null, done_at: iso(t), comment: str(r.comment), nok_count: nok.length });
        for (const a of answers) {
          const tr = a.status === 'nok' ? a.tr : { treatment: '', ot_number: '', priority: '' };
          insAnswer.run(run.lastInsertRowid, a.it.id, a.it.label, a.status, a.value, a.comment, a.photo, tr.treatment, tr.ot_number, tr.priority);
        }
        for (const a of nok) {
          const detail = a.it.type === 'number' ? ` : ${fr(a.value)} ${a.it.unit}`.trimEnd() : '';
          const au = derivedUuid(r.uuid, `i${a.it.id}`);
          insAnomaly.run({ uuid: au, title: `${a.it.label}${detail}`, description: a.comment, zone: a.it.section || '', priority: a.tr.priority, source: c.name, source_ref: r.uuid, photo: a.photo, created_by: uid, created_at: iso(t) });
          applyTreatment(au, a.tr, uid, iso(t));
        }
        accepted.push(r.uuid);
      } catch (e) { rejected.push({ uuid: r.uuid, error: e.message }); }
    }
    for (const k of (body.tasks || []).slice(0, 300)) {
      try {
        if (!uuidOk(k.uuid)) fail(400, 'uuid');
        const task = db.prepare('SELECT * FROM week_tasks WHERE id = ?').get(k.task_id);
        if (!task) fail(400, 'Tâche inconnue');
        const t = clientTime(k.done_at);
        insTaskDone.run(k.uuid, task.id, dayKey(t), uid, iso(t), str(k.ot, 200), str(k.comment, 500));
        accepted.push(k.uuid);
      } catch (e) { rejected.push({ uuid: k.uuid, error: e.message }); }
    }
    for (const e of (body.events || []).slice(0, 100)) {
      try {
        if (!uuidOk(e.uuid)) fail(400, 'uuid');
        const title = str(e.title, 150), sd = str(e.start_day, 10), ed = str(e.end_day, 10) || sd;
        if (!title) fail(400, 'Titre manquant');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(sd) || !/^\d{4}-\d{2}-\d{2}$/.test(ed) || ed < sd) fail(400, 'Dates invalides');
        const tm = (x) => (/^\d{2}:\d{2}$/.test(x || '') ? x : null);
        insEvent.run(e.uuid, title, str(e.details, 1000), str(e.zone, 100), sd, ed, tm(e.start_time), tm(e.end_time), uid, iso());
        accepted.push(e.uuid);
      } catch (err) { rejected.push({ uuid: e.uuid, error: err.message }); }
    }
    for (const l of (body.leaks || []).slice(0, 100)) {
      try {
        if (!uuidOk(l.uuid)) fail(400, 'uuid');
        const x = num(l.x), y = num(l.y);
        if (!['rdc', 'etage'].includes(l.level) || x === null || y === null || x < 0 || x > 1 || y < 0 || y > 1) fail(400, 'Position invalide');
        if (!str(l.title)) fail(400, 'Titre manquant');
        insLeak.run(l.uuid, l.level, x, y, str(l.title, 150), str(l.zone, 100), str(l.description, 1000), l.important ? 1 : 0, photoRef(l.photo), uid, iso(clientTime(l.created_at)));
        accepted.push(l.uuid);
      } catch (err) { rejected.push({ uuid: l.uuid, error: err.message }); }
    }
    for (const i of (body.leak_ints || []).slice(0, 200)) {
      try {
        if (!uuidOk(i.uuid)) fail(400, 'uuid');
        const leak = uuidOk(i.leak_uuid) ? db.prepare('SELECT id FROM leaks WHERE uuid = ?').get(i.leak_uuid) : db.prepare('SELECT id FROM leaks WHERE id = ?').get(i.leak_id);
        if (!leak) fail(400, 'Fuite inconnue');
        insLeakInt.run(i.uuid, leak.id, uid, iso(clientTime(i.at)), i.important ? 1 : 0, str(i.action, 1000), i.resolved ? 1 : 0, photoRef(i.photo), i.tray_emptied ? 1 : 0);
        accepted.push(i.uuid);
      } catch (err) { rejected.push({ uuid: i.uuid, error: err.message }); }
    }
    for (const c of (body.leak_checks || []).slice(0, 300)) {
      try {
        if (!uuidOk(c.uuid)) fail(400, 'uuid');
        const leak = uuidOk(c.leak_uuid) ? db.prepare('SELECT id FROM leaks WHERE uuid = ?').get(c.leak_uuid) : db.prepare('SELECT id FROM leaks WHERE id = ?').get(c.leak_id);
        if (!leak) fail(400, 'Fuite inconnue');
        const at = iso(clientTime(c.at));
        const r = insLeakCheck.run(c.uuid, leak.id, uid, at, c.wet ? 1 : 0);
        // plaque mouillée constatée = la fuite est active : on l'inscrit comme intervention
        if (r.changes && c.wet) insLeakInt.run(derivedUuid(c.uuid, 'w'), leak.id, uid, at, 0, `Contrôle visuel : faux plafond mouillé${c.comment ? ' — ' + str(c.comment, 300) : ''}`, 0, null, 0);
        accepted.push(c.uuid);
      } catch (err) { rejected.push({ uuid: c.uuid, error: err.message }); }
    }
    for (const n of (body.notes || []).slice(0, 100)) {
      try {
        if (!uuidOk(n.uuid)) fail(400, 'uuid');
        if (!str(n.text)) fail(400, 'Texte vide');
        const pin = /^\d{4}-\d{2}-\d{2}$/.test(n.pinned_until || '') ? n.pinned_until : null;
        const r = insNote.run(n.uuid, str(n.text, 3000), n.important ? 1 : 0, pin, photoRef(n.photo), uid, iso(clientTime(n.at)));
        if (r.changes) db.prepare('INSERT OR IGNORE INTO note_reads (note_id, user_id, at) VALUES (?,?,?)').run(r.lastInsertRowid, uid, iso());
        accepted.push(n.uuid);
      } catch (err) { rejected.push({ uuid: n.uuid, error: err.message }); }
    }
    for (const n of (body.infos || []).slice(0, 100)) {
      try {
        if (!uuidOk(n.uuid)) fail(400, 'uuid');
        if (!str(n.text)) fail(400, 'Texte vide');
        const t = clientTime(n.at);
        insInfo.run(n.uuid, dayKey(t), uid, iso(t), str(n.text, 1000));
        accepted.push(n.uuid);
      } catch (e) { rejected.push({ uuid: n.uuid, error: e.message }); }
    }
  });
  tx();
  return { accepted, rejected, status: statusFor(now()) };
});

// ------------------------------------------------------------------ semainier
app.post('/api/tasks/:id/void', { preHandler: tech }, async (req) => {
  const t = db.prepare('SELECT * FROM task_done WHERE id = ? AND voided_by IS NULL').get(req.params.id);
  if (!t) fail(404, 'Introuvable');
  if (ROLE_RANK[req.user.role] < 2 && (t.user_id !== req.user.id || t.day !== dayKey())) fail(403, 'Tu ne peux décocher que tes propres tâches du jour.');
  db.prepare('UPDATE task_done SET voided_by = ?, voided_at = ? WHERE id = ?').run(req.user.id, iso(), t.id);
  audit(req.user.id, 'tâche décochée', { id: t.id });
  return { ok: true };
});
app.post('/api/tasks/:id/check', { preHandler: manager }, async (req) => {
  const ok = req.body?.ok ? 1 : 0, comment = str(req.body?.comment, 500);
  if (!ok && !comment) fail(400, "Décris l'écart constaté.");
  const r = db.prepare('UPDATE task_done SET check_by = ?, check_at = ?, check_ok = ?, check_comment = ? WHERE id = ? AND voided_by IS NULL').run(req.user.id, iso(), ok, comment, req.params.id);
  if (!r.changes) fail(404, 'Introuvable');
  audit(req.user.id, 'contre-visite', { id: req.params.id, ok });
  return { ok: true };
});
app.post('/api/week-visa', { preHandler: manager }, async (req) => {
  const week = str(req.body?.week, 10), kind = req.body?.kind;
  if (!/^\d{4}-W\d{2}$/.test(week) || !['maintenance', 'hs'].includes(kind)) fail(400, 'Requête invalide');
  db.prepare('INSERT OR REPLACE INTO week_visas (week, kind, user_id, at) VALUES (?,?,?,?)').run(week, kind, req.user.id, iso());
  audit(req.user.id, 'visa hebdomadaire', { week, kind });
  return { ok: true };
});
app.post('/api/anomalies/:id/treatment', { preHandler: tech }, async (req) => {
  const a = db.prepare('SELECT * FROM anomalies WHERE id = ?').get(req.params.id);
  if (!a) fail(404, 'Introuvable');
  const tr = treatmentFields(req.body || {});
  if (!tr.treatment) fail(400, 'Choisis un traitement.');
  if (tr.treatment === 'ot' && !tr.ot_number) fail(400, "Indique le n° d'OT Expansive.");
  db.prepare('UPDATE anomalies SET priority = ? WHERE id = ?').run(tr.priority, a.id);
  applyTreatment(a.uuid, tr, req.user.id, iso());
  db.prepare('INSERT INTO anomaly_notes (anomaly_id, user_id, text, status, at) VALUES (?,?,?,?,?)').run(a.id, req.user.id, tr.treatment === 'fix' ? 'See it, Fix it : corrigé sur place' : `OT Expansive n° ${tr.ot_number}`, null, iso());
  return { ok: true };
});
// L'OT est créé par le navigateur directement chez Expansive ; on note ici l'envoi (Expansive ne renvoie pas le n°).
app.post('/api/anomalies/:id/expansive', { preHandler: tech }, async (req) => {
  const a = db.prepare('SELECT * FROM anomalies WHERE id = ?').get(req.params.id);
  if (!a) fail(404, 'Introuvable');
  const detail = str(req.body?.detail, 400);
  db.prepare("UPDATE anomalies SET expansive_sent_at = ?, expansive_sent_by = ?, expansive_summary = ?, treatment = 'ot', status = CASE WHEN status = 'ouverte' THEN 'en cours' ELSE status END WHERE id = ?").run(iso(), req.user.id, str(req.body?.summary, 190), a.id);
  setTimeout(() => EX.sync().catch(() => {}), 60000);
  db.prepare('INSERT INTO anomaly_notes (anomaly_id, user_id, text, status, at) VALUES (?,?,?,?,?)').run(a.id, req.user.id, `OT envoyé à Expansive depuis l'appli${detail ? ' — ' + detail : ''}. N° à reporter dès réception de l'e-mail de confirmation.`, null, iso());
  audit(req.user.id, 'OT Expansive envoyé', { id: a.id });
  return { ok: true };
});
app.post('/api/anomalies/:id/ot-number', { preHandler: tech }, async (req) => {
  const n = str(req.body?.ot_number, 30);
  if (!n) fail(400, "Indique le n° d'OT.");
  const r = db.prepare("UPDATE anomalies SET ot_number = ?, treatment = 'ot' WHERE id = ?").run(n, req.params.id);
  if (!r.changes) fail(404, 'Introuvable');
  db.prepare('INSERT INTO anomaly_notes (anomaly_id, user_id, text, status, at) VALUES (?,?,?,?,?)').run(req.params.id, req.user.id, `N° d'OT Expansive : ${n}`, null, iso());
  return { ok: true };
});
// OT créé depuis l'écran « Nouvel OT » (sans anomalie préalable) : trace locale pour le rapprochement du n°.
app.post('/api/expansive/sent', { preHandler: tech }, async (req) => {
  const summary = str(req.body?.summary, 190);
  if (!summary) fail(400, 'Résumé manquant');
  const u = crypto.randomUUID();
  db.prepare(`INSERT INTO anomalies (uuid, title, description, zone, priority, source, created_by, created_at, treatment, status, expansive_sent_at, expansive_sent_by, expansive_summary)
    VALUES (?,?,?,?,?, 'OT direct', ?, ?, 'ot', 'en cours', ?, ?, ?)`).run(u, summary, str(req.body?.description), str(req.body?.zone, 100), treatmentFields(req.body || {}).priority, req.user.id, iso(), iso(), req.user.id, summary);
  setTimeout(() => EX.sync().catch(() => {}), 60000);
  return { ok: true };
});
// ------------------------------------------------------------------ Expansive (lecture)
app.get('/api/expansive', { preHandler: tech }, async () => {
  const st = EX.state();
  const pending = db.prepare(`SELECT a.*, u.name created_name, u.initials FROM anomalies a JOIN users u ON u.id = a.created_by
    WHERE a.status <> 'clôturée' AND a.treatment <> 'fix' ORDER BY a.created_at DESC LIMIT 200`).all();
  return { ...st, local: pending };
});
app.post('/api/expansive/login', { preHandler: tech }, async (req) => {
  const u = str(req.body?.username, 200), p = String(req.body?.password ?? '');
  if (!u || !p) fail(400, 'E-mail et mot de passe Expansive requis.');
  try {
    const r = await EX.login(u, p, req.user.id);
    if (!r.otp_required) await EX.sync();
    return { ok: true, ...r };
  } catch (e) { fail(400, e.message); }
});
app.post('/api/expansive/otp', { preHandler: tech }, async (req) => {
  try { await EX.otp(str(req.body?.otp, 12), req.user.id); await EX.sync(); return { ok: true }; } catch (e) { fail(400, e.message); }
});
app.post('/api/expansive/refresh', { preHandler: tech }, async () => {
  const r = await EX.sync();
  if (!r.ok && r.error) fail(400, r.error);
  return { ok: true };
});
app.post('/api/expansive/logout', { preHandler: manager }, async (req) => { EX.logout(req.user.id); return { ok: true }; });
app.post('/api/anomalies/:id/fixed', { preHandler: tech }, async (req) => {
  const a = db.prepare('SELECT * FROM anomalies WHERE id = ?').get(req.params.id);
  if (!a) fail(404, 'Introuvable');
  applyTreatment(a.uuid, { treatment: 'fix' }, req.user.id, iso());
  if (str(req.body?.note)) db.prepare('UPDATE anomalies SET closure_note = ? WHERE id = ?').run(str(req.body.note), a.id);
  return { ok: true };
});
app.post('/api/anomalies/:id/visa', { preHandler: manager }, async (req) => {
  const r = db.prepare('UPDATE anomalies SET mod_visa_by = ?, mod_visa_at = ? WHERE id = ? AND mod_visa_at IS NULL').run(req.user.id, iso(), req.params.id);
  if (!r.changes) fail(404, 'Déjà visée ou introuvable');
  return { ok: true };
});

// ------------------------------------------------------------------ calendrier
app.get('/api/events', { preHandler: tech }, async (req) => {
  const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : dayKey(addDays(now(), -31));
  const to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to : dayKey(addDays(now(), 62));
  const tasks = db.prepare(`SELECT day, COUNT(*) n FROM task_done WHERE voided_by IS NULL AND day BETWEEN ? AND ? GROUP BY day`).all(from, to);
  return { events: eventsBetween(from, to), tasksDone: Object.fromEntries(tasks.map((t) => [t.day, t.n])) };
});
app.post('/api/events/:id/cancel', { preHandler: tech }, async (req) => {
  const e = db.prepare('SELECT * FROM events WHERE id = ? AND cancelled_at IS NULL').get(req.params.id);
  if (!e) fail(404, 'Introuvable');
  if (e.created_by !== req.user.id && ROLE_RANK[req.user.role] < 2) fail(403, "Seul l'auteur ou un manager peut annuler.");
  db.prepare('UPDATE events SET cancelled_by = ?, cancelled_at = ? WHERE id = ?').run(req.user.id, iso(), e.id);
  audit(req.user.id, 'intervention annulée', { id: e.id, title: e.title });
  return { ok: true };
});
// ------------------------------------------------------------------ fuites
app.get('/api/leaks', { preHandler: tech }, async () => ({ ...LK.list(), plans: LK.plans() }));
app.get('/api/leaks/:id', { preHandler: tech }, async (req) => { const l = LK.detail(req.params.id); if (!l) fail(404, 'Introuvable'); return l; });
app.post('/api/leaks/:id/delete', { preHandler: admin }, async (req) => {
  const r = db.prepare('UPDATE leaks SET deleted_by = ?, deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(req.user.id, iso(), req.params.id);
  if (!r.changes) fail(404, 'Introuvable');
  audit(req.user.id, 'fuite supprimée du plan', { id: req.params.id });
  return { ok: true };
});
app.post('/api/leaks/:id/move', { preHandler: admin }, async (req) => {
  const x = num(req.body?.x), y = num(req.body?.y);
  if (x === null || y === null || x < 0 || x > 1 || y < 0 || y > 1) fail(400, 'Position invalide');
  const level = ['rdc', 'etage'].includes(req.body?.level) ? req.body.level : null;
  const r = db.prepare('UPDATE leaks SET x = ?, y = ?, level = COALESCE(?, level) WHERE id = ? AND deleted_at IS NULL').run(x, y, level, req.params.id);
  if (!r.changes) fail(404, 'Introuvable');
  audit(req.user.id, 'fuite replacée', { id: req.params.id, level });
  return { ok: true };
});
app.post('/api/leaks/:id/edit', { preHandler: admin }, async (req) => {
  const l = db.prepare('SELECT * FROM leaks WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
  if (!l) fail(404, 'Introuvable');
  const b = req.body || {};
  const title = str(b.title, 150);
  if (!title) fail(400, 'Intitulé obligatoire.');
  const photo = b.photo === null ? null : b.photo ? photoRef(b.photo) || l.photo : l.photo;
  db.prepare('UPDATE leaks SET title = ?, zone = ?, description = ?, important = ?, photo = ? WHERE id = ?').run(title, str(b.zone, 100), str(b.description, 1000), b.important ? 1 : 0, photo, l.id);
  audit(req.user.id, 'fuite modifiée', { id: l.id, title });
  return { ok: true };
});
app.get('/api/plans/:name', { preHandler: tech }, async (req, reply) => {
  if (!LK.PLAN_NAMES.includes(req.params.name)) fail(404, 'Introuvable');
  const f = path.join(LK.PLAN_DIR, `${req.params.name}.img`);
  if (!fs.existsSync(f)) fail(404, 'Plan non déposé');
  const buf = fs.readFileSync(f);
  const type = buf[0] === 0x89 ? 'image/png' : buf.slice(8, 12).toString() === 'WEBP' ? 'image/webp' : 'image/jpeg';
  reply.header('Cache-Control', 'private, max-age=86400').type(type);
  return buf;
});
app.post('/api/admin/plans/:name', { preHandler: admin }, async (req) => {
  if (!LK.PLAN_NAMES.includes(req.params.name)) fail(404, 'Introuvable');
  const part = await req.file(); if (!part) fail(400, 'Aucun fichier');
  const buf = await part.toBuffer();
  const ok = (buf[0] === 0xff && buf[1] === 0xd8) || buf[0] === 0x89 || buf.slice(8, 12).toString() === 'WEBP';
  if (!ok) fail(400, 'Image PNG, JPEG ou WebP attendue.');
  fs.writeFileSync(path.join(LK.PLAN_DIR, `${req.params.name}.img`), buf);
  audit(req.user.id, 'plan déposé', { name: req.params.name });
  return { ok: true };
});
app.post('/api/admin/leak-rules', { preHandler: admin }, async (req) => {
  for (const [k, lo, hi] of [['leak_risk_count', 2, 50], ['leak_risk_days', 1, 365], ['leak_risk_important', 1, 50], ['leak_check_days', 1, 60]]) {
    const v = Number(req.body?.[k]); if (!(v >= lo && v <= hi)) fail(400, 'Valeur invalide');
    db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run(k, String(Math.round(v)));
  }
  return { ok: true };
});

// ------------------------------------------------------------------ transmissions
app.get('/api/notes', { preHandler: tech }, async (req) => {
  const since = dayKey(addDays(now(), -30));
  const rows = db.prepare(`SELECT n.*, u.name user_name, u.initials, (SELECT at FROM note_reads r WHERE r.note_id = n.id AND r.user_id = ?) read_at
    FROM notes n JOIN users u ON u.id = n.user_id WHERE n.deleted_at IS NULL AND (substr(n.at,1,10) >= ? OR n.pinned_until >= ?) ORDER BY n.at DESC LIMIT 300`).all(req.user.id, since, dayKey());
  const readers = db.prepare('SELECT r.note_id, u.initials FROM note_reads r JOIN users u ON u.id = r.user_id WHERE r.note_id IN (SELECT id FROM notes WHERE substr(at,1,10) >= ?)').all(since);
  for (const n of rows) n.readers = readers.filter((r) => r.note_id === n.id).map((r) => r.initials);
  return rows;
});
app.post('/api/notes/read', { preHandler: tech }, async (req) => {
  const ids = (req.body?.ids || []).map(Number).filter(Boolean).slice(0, 300);
  const st = db.prepare('INSERT OR IGNORE INTO note_reads (note_id, user_id, at) VALUES (?,?,?)');
  db.transaction(() => { for (const id of ids) st.run(id, req.user.id, iso()); })();
  return { ok: true };
});
app.post('/api/notes/:id/delete', { preHandler: tech }, async (req) => {
  const n = db.prepare('SELECT * FROM notes WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
  if (!n) fail(404, 'Introuvable');
  if (n.user_id !== req.user.id && ROLE_RANK[req.user.role] < 2) fail(403, "Seul l'auteur ou un manager peut retirer une transmission.");
  db.prepare('UPDATE notes SET deleted_by = ?, deleted_at = ? WHERE id = ?').run(req.user.id, iso(), n.id);
  return { ok: true };
});

// ------------------------------------------------------------------ photos
app.post('/api/photos', { preHandler: tech }, async (req) => {
  const part = await req.file();
  if (!part) fail(400, 'Aucun fichier');
  const id = String(part.fields.uuid?.value || '');
  if (!uuidOk(id)) fail(400, 'uuid');
  if (!/^image\/(jpeg|png|webp)$/.test(part.mimetype)) fail(400, 'Format non supporté');
  const buf = await part.toBuffer();
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8, isPng = buf[0] === 0x89 && buf[1] === 0x50, isWebp = buf.slice(8, 12).toString() === 'WEBP';
  if (!isJpeg && !isPng && !isWebp) fail(400, 'Fichier image invalide');
  const file = path.join(PHOTO_DIR, `${id}.img`);
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, buf);
    db.prepare('INSERT OR IGNORE INTO photos (uuid, user_id, bytes) VALUES (?,?,?)').run(id, req.user.id, buf.length);
  }
  return { ok: true };
});
app.get('/api/photos/:id', { preHandler: tech }, async (req, reply) => {
  const id = req.params.id;
  if (!uuidOk(id)) fail(404, 'Introuvable');
  const file = path.join(PHOTO_DIR, `${id}.img`);
  if (!fs.existsSync(file)) fail(404, 'Introuvable');
  const buf = fs.readFileSync(file);
  const type = buf[0] === 0x89 ? 'image/png' : buf.slice(8, 12).toString() === 'WEBP' ? 'image/webp' : 'image/jpeg';
  reply.header('Cache-Control', 'private, max-age=31536000, immutable').type(type);
  return buf;
});

// ------------------------------------------------------------------ consultation
app.get('/api/readings', { preHandler: tech }, async (req) => {
  const from = str(req.query.from, 10) || dayKey(addDays(now(), -30)), to = str(req.query.to, 10) || dayKey();
  const pid = num(req.query.point);
  return db.prepare(`SELECT r.*, u.initials, u.name user_name, p.code, p.label, v.name voided_name FROM readings r
    JOIN users u ON u.id = r.user_id JOIN points p ON p.id = r.point_id LEFT JOIN users v ON v.id = r.voided_by
    WHERE r.day BETWEEN ? AND ? AND (? IS NULL OR r.point_id = ?) ORDER BY r.taken_at DESC LIMIT 2000`).all(from, to, pid, pid);
});
app.post('/api/readings/:id/void', { preHandler: manager }, async (req) => {
  const reason = str(req.body?.reason, 300);
  if (!reason) fail(400, "Indique le motif de l'annulation.");
  const r = db.prepare('UPDATE readings SET voided_by = ?, voided_reason = ? WHERE id = ? AND voided_by IS NULL').run(req.user.id, reason, req.params.id);
  if (!r.changes) fail(404, 'Relevé introuvable ou déjà annulé');
  audit(req.user.id, 'relevé annulé', { id: req.params.id, reason });
  return { ok: true };
});

app.get('/api/runs', { preHandler: tech }, async (req) => {
  const from = str(req.query.from, 10) || dayKey(addDays(now(), -30)), to = str(req.query.to, 10) || dayKey();
  const where = ['substr(r.done_at,1,10) BETWEEN ? AND ?'], args = [from, to];
  if (req.query.pending === '1') where.push('r.validated_at IS NULL');
  if (num(req.query.checklist)) { where.push('r.checklist_id = ?'); args.push(num(req.query.checklist)); }
  return db.prepare(`SELECT r.*, c.name checklist, c.frequency, u.initials, u.name user_name, v.name validated_name FROM runs r
    JOIN checklists c ON c.id = r.checklist_id JOIN users u ON u.id = r.user_id LEFT JOIN users v ON v.id = r.validated_by
    WHERE ${where.join(' AND ')} ORDER BY r.done_at DESC LIMIT 1000`).all(...args);
});
app.get('/api/runs/:id', { preHandler: tech }, async (req) => {
  const r = db.prepare(`SELECT r.*, c.name checklist, c.frequency, u.name user_name, u.initials, v.name validated_name FROM runs r
    JOIN checklists c ON c.id = r.checklist_id JOIN users u ON u.id = r.user_id LEFT JOIN users v ON v.id = r.validated_by WHERE r.id = ? OR r.uuid = ?`).get(req.params.id, req.params.id);
  if (!r) fail(404, 'Introuvable');
  r.answers = db.prepare(`SELECT a.*, i.section, i.type, i.unit FROM run_answers a JOIN checklist_items i ON i.id = a.item_id WHERE a.run_id = ? ORDER BY i.sort, i.id`).all(r.id);
  return r;
});
app.post('/api/runs/:id/validate', { preHandler: manager }, async (req) => {
  const r = db.prepare("UPDATE runs SET validated_by = ?, validated_at = ?, validation_comment = ? WHERE id = ? AND validated_at IS NULL").run(req.user.id, iso(), str(req.body?.comment, 500), req.params.id);
  if (!r.changes) fail(404, 'Déjà validé ou introuvable');
  audit(req.user.id, 'ronde validée', { id: req.params.id });
  return { ok: true };
});
app.post('/api/runs/validate-many', { preHandler: manager }, async (req) => {
  const ids = (req.body?.ids || []).map(Number).filter(Boolean).slice(0, 500);
  const st = db.prepare('UPDATE runs SET validated_by = ?, validated_at = ? WHERE id = ? AND validated_at IS NULL AND nok_count = 0');
  let n = 0; db.transaction(() => { for (const id of ids) n += st.run(req.user.id, iso(), id).changes; })();
  audit(req.user.id, 'rondes validées', { n });
  return { ok: true, validated: n };
});

app.get('/api/anomalies', { preHandler: tech }, async (req) => {
  const st = req.query.status === 'toutes' ? '' : req.query.status === 'clôturée' ? "WHERE a.status = 'clôturée'" : "WHERE a.status <> 'clôturée'";
  return db.prepare(`SELECT a.*, u.name created_name, u.initials, c.name closed_name, m.initials visa_initials FROM anomalies a JOIN users u ON u.id = a.created_by LEFT JOIN users c ON c.id = a.closed_by LEFT JOIN users m ON m.id = a.mod_visa_by
    ${st} ORDER BY CASE a.priority WHEN 'urgente' THEN 0 WHEN 'haute' THEN 1 WHEN 'normale' THEN 2 ELSE 3 END, a.created_at DESC LIMIT 500`).all();
});
app.get('/api/anomalies/:id', { preHandler: tech }, async (req) => {
  const a = db.prepare(`SELECT a.*, u.name created_name, c.name closed_name, m.name visa_name FROM anomalies a JOIN users u ON u.id = a.created_by LEFT JOIN users c ON c.id = a.closed_by LEFT JOIN users m ON m.id = a.mod_visa_by WHERE a.id = ?`).get(req.params.id);
  if (!a) fail(404, 'Introuvable');
  a.notes = db.prepare('SELECT n.*, u.name user_name FROM anomaly_notes n JOIN users u ON u.id = n.user_id WHERE anomaly_id = ? ORDER BY n.at').all(a.id);
  return a;
});
app.post('/api/anomalies/:id/note', { preHandler: tech }, async (req) => {
  const a = db.prepare('SELECT * FROM anomalies WHERE id = ?').get(req.params.id);
  if (!a) fail(404, 'Introuvable');
  const text = str(req.body?.text), status = req.body?.status;
  const photo = photoRef(req.body?.photo);
  if (status === 'clôturée') {
    if (!text) fail(400, 'Décris ce qui a été fait pour clôturer.');
    db.prepare("UPDATE anomalies SET status = 'clôturée', closed_by = ?, closed_at = ?, closure_note = ?, closure_photo = ? WHERE id = ?").run(req.user.id, iso(), text, photo, a.id);
  } else if (status === 'en cours' || status === 'ouverte') {
    db.prepare('UPDATE anomalies SET status = ?, closed_by = NULL, closed_at = NULL WHERE id = ?').run(status, a.id);
  } else if (!text) fail(400, 'Note vide');
  db.prepare('INSERT INTO anomaly_notes (anomaly_id, user_id, text, status, at) VALUES (?,?,?,?,?)').run(a.id, req.user.id, text || `Statut : ${status}`, status || null, iso());
  return { ok: true };
});

// ------------------------------------------------------------------ tableau de bord
app.get('/api/dashboard', { preHandler: manager }, async () => {
  const d = now(), st = statusFor(d), cfg = config();
  const from = dayKey(addDays(d, -29));
  const daily = db.prepare(`SELECT day, COUNT(*) n, SUM(out_of_range) oor FROM readings WHERE voided_by IS NULL AND day >= ? GROUP BY day`).all(from);
  const oor = db.prepare(`SELECT r.*, p.code, p.label, u.initials FROM readings r JOIN points p ON p.id = r.point_id JOIN users u ON u.id = r.user_id
    WHERE r.voided_by IS NULL AND r.out_of_range = 1 AND r.day >= ? ORDER BY r.taken_at DESC LIMIT 20`).all(dayKey(addDays(d, -7)));
  const pending = db.prepare('SELECT COUNT(*) n FROM runs WHERE validated_at IS NULL').get().n;
  const anomalies = db.prepare(`SELECT priority, COUNT(*) n FROM anomalies WHERE status <> 'clôturée' GROUP BY priority`).all();
  const oldest = db.prepare(`SELECT id, title, created_at, priority FROM anomalies WHERE status <> 'clôturée' ORDER BY created_at LIMIT 5`).all();
  // Taux de réalisation des 4 dernières semaines (relevés + listes)
  const weeks = [];
  for (let i = 3; i >= 0; i--) {
    const mon = mondayOf(addDays(d, -7 * i)), wk = weekKey(mon), ws = dayKey(mon), we = dayKey(addDays(mon, 6));
    const lastDay = i === 0 ? dayKey(d) : we;
    const nDays = Math.round((parseDay(lastDay) - parseDay(ws)) / 86400000) + 1;
    let expected = 0, done = 0;
    for (const p of cfg.points) {
      if (p.frequency === 'daily') {
        expected += nDays * Math.max(1, pointSlots(p).length);
        done += db.prepare("SELECT COUNT(DISTINCT day || '|' || slot) n FROM readings WHERE point_id = ? AND voided_by IS NULL AND day BETWEEN ? AND ?").get(p.id, ws, lastDay).n;
      } else if (p.frequency === 'weekly') {
        expected += 1; done += db.prepare('SELECT COUNT(*) > 0 n FROM readings WHERE point_id = ? AND voided_by IS NULL AND day BETWEEN ? AND ?').get(p.id, ws, we).n;
      }
    }
    for (const c of cfg.checklists) {
      if (c.frequency === 'daily') {
        expected += nDays;
        done += db.prepare('SELECT COUNT(DISTINCT period) n FROM runs WHERE checklist_id = ? AND period BETWEEN ? AND ?').get(c.id, ws, lastDay).n;
      } else if (c.frequency === 'weekly') {
        expected += 1; done += db.prepare('SELECT COUNT(*) > 0 n FROM runs WHERE checklist_id = ? AND period = ?').get(c.id, wk).n;
      }
    }
    weeks.push({ week: wk, start: ws, expected, done });
  }
  const ex = EX.state();
  const exItems = ex.items.filter((w) => w.bucket !== 'réalisé');
  const expansive = { connected: ex.connected, last_sync: ex.last_sync, origin: ex.origin,
    attente: exItems.filter((w) => w.bucket === 'attente').length, en_cours: exItems.filter((w) => w.bucket === 'en cours').length,
    done30: ex.items.filter((w) => w.bucket === 'réalisé').length, oldest: exItems.slice().sort((x, y) => String(x.created_at).localeCompare(String(y.created_at))).slice(0, 6),
    to_send: db.prepare("SELECT COUNT(*) n FROM anomalies WHERE status <> 'clôturée' AND treatment <> 'fix' AND expansive_sent_at IS NULL AND ot_number = ''").get().n };
  return { status: st, ...cfg, daily, oor, pending, anomalies, oldest, weeks, expansive };
});

// ------------------------------------------------------------------ exports Excel
app.get('/api/export', { preHandler: manager }, async (req, reply) => {
  const from = str(req.query.from, 10) || dayKey(addDays(now(), -30)), to = str(req.query.to, 10) || dayKey();
  const buf = await exportXlsx(from, to);
  audit(req.user.id, 'export', { from, to });
  reply.header('Content-Disposition', `attachment; filename="registre-maintenance_${from}_${to}.xlsx"`)
    .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  return buf;
});

// ------------------------------------------------------------------ carnet ECS (modèle du club rempli)
app.get('/api/export/logbook', { preHandler: manager }, async (req, reply) => {
  const month = /^\d{4}-\d{2}$/.test(String(req.query.month)) ? String(req.query.month) : monthKey();
  try {
    const { buf, name } = await LB.buildLogbook(month, req.query.scope === 'year' ? 'year' : 'month');
    audit(req.user.id, 'export carnet ECS', { month, scope: req.query.scope || 'month' });
    reply.header('Content-Disposition', `attachment; filename="${name}"`).type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return buf;
  } catch (e) { fail(400, e.message); }
});
app.get('/api/report', { preHandler: manager }, async (req) => monthReport(/^\d{4}-\d{2}$/.test(String(req.query.month)) ? String(req.query.month) : monthKey()));
app.get('/api/logbook/templates', { preHandler: manager }, async () => ({ years: LB.templates() }));
app.post('/api/admin/logbook-template', { preHandler: admin }, async (req) => {
  const part = await req.file();
  if (!part) fail(400, 'Aucun fichier');
  const buf = await part.toBuffer();
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) fail(400, 'Fichier .xlsx attendu.');
  try { const year = await LB.saveTemplate(buf); audit(req.user.id, 'modèle carnet ECS déposé', { year }); return { ok: true, year }; }
  catch (e) { fail(400, e.message); }
});

// ------------------------------------------------------------------ administration
const ROLES = ['tech', 'manager', 'admin'];
function tempPassword() {
  const w = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(crypto.randomBytes(10), (b) => w[b % w.length]).join('').replace(/(.{5})(.{5})/, '$1-$2');
}
app.get('/api/admin/users', { preHandler: admin }, async () =>
  db.prepare(`SELECT u.id, u.login, u.name, u.initials, u.role, u.active, u.must_change, u.created_at,
    (SELECT MAX(at) FROM audit a WHERE a.user_id = u.id AND a.action = 'connexion') last_login FROM users u ORDER BY u.active DESC, u.name`).all());
app.post('/api/admin/users', { preHandler: admin }, async (req) => {
  const b = req.body || {};
  const login = str(b.login, 40).toLowerCase(), name = str(b.name, 80), initials = str(b.initials, 4).toUpperCase();
  if (!/^[a-z0-9._-]{2,40}$/.test(login)) fail(400, 'Identifiant : lettres minuscules, chiffres, point ou tiret.');
  if (!name || !initials) fail(400, 'Nom et initiales obligatoires.');
  if (!ROLES.includes(b.role)) fail(400, 'Rôle invalide');
  if (db.prepare('SELECT 1 FROM users WHERE login = ?').get(login)) fail(400, 'Cet identifiant existe déjà.');
  const temp = tempPassword();
  db.prepare('INSERT INTO users (login, name, initials, role, pass_hash, must_change) VALUES (?,?,?,?,?,1)').run(login, name, initials, b.role, bcrypt.hashSync(temp, 10));
  audit(req.user.id, 'compte créé', { login, role: b.role });
  return { ok: true, temp_password: temp };
});
app.put('/api/admin/users/:id', { preHandler: admin }, async (req) => {
  const b = req.body || {}, u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) fail(404, 'Introuvable');
  const role = ROLES.includes(b.role) ? b.role : u.role, active = b.active === undefined ? u.active : b.active ? 1 : 0;
  if (u.id === req.user.id && (role !== 'admin' || !active)) fail(400, 'Tu ne peux pas retirer tes propres droits admin.');
  let login = u.login;
  if (b.login !== undefined && str(b.login, 40).toLowerCase() !== u.login) {
    login = str(b.login, 40).toLowerCase();
    if (!/^[a-z0-9._-]{2,40}$/.test(login)) fail(400, 'Identifiant : lettres minuscules, chiffres, point ou tiret.');
    if (db.prepare('SELECT 1 FROM users WHERE login = ? AND id <> ?').get(login, u.id)) fail(400, 'Cet identifiant existe déjà.');
  }
  db.prepare('UPDATE users SET login = ?, name = ?, initials = ?, role = ?, active = ? WHERE id = ?').run(login, str(b.name, 80) || u.name, str(b.initials, 4).toUpperCase() || u.initials, role, active, u.id);
  if (!active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  audit(req.user.id, 'compte modifié', { login: u.login, role, active });
  return { ok: true };
});
app.post('/api/admin/users/:id/reset', { preHandler: admin }, async (req) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) fail(404, 'Introuvable');
  const temp = tempPassword();
  db.prepare('UPDATE users SET pass_hash = ?, must_change = 1 WHERE id = ?').run(bcrypt.hashSync(temp, 10), u.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  audit(req.user.id, 'mot de passe réinitialisé', { login: u.login });
  return { ok: true, temp_password: temp };
});

app.get('/api/admin/config', { preHandler: admin }, async () => {
  const points = db.prepare('SELECT * FROM points ORDER BY active DESC, sort, code').all();
  const checklists = db.prepare('SELECT * FROM checklists ORDER BY active DESC, sort, name').all();
  const items = db.prepare('SELECT * FROM checklist_items ORDER BY sort, id').all();
  for (const c of checklists) c.items = items.filter((i) => i.checklist_id === c.id);
  const weekTasks = db.prepare('SELECT * FROM week_tasks ORDER BY active DESC, sort, id').all();
  return { points, checklists, weekTasks, settings: settings() };
});
app.post('/api/admin/week-tasks', { preHandler: admin }, async (req) => {
  const b = req.body || {};
  const notes = {};
  for (const [k, v] of Object.entries(b.notes || {})) if (/^[1-7*]$/.test(k) && str(v, 40)) notes[k] = str(v, 40);
  const link = /^(temp:(matin|midi|soir)|checklist:\d+|leaks)?$/.test(b.link || '') ? b.link || '' : '';
  const row = { section: ['ouverture', 'midi', 'soir'].includes(b.section) ? b.section : 'ouverture', category: str(b.category, 20) || 'batiment', label: str(b.label, 150), help: str(b.help, 300),
    days: [...new Set(String(b.days || '').replace(/[^1-7]/g, ''))].sort().join(''), notes: JSON.stringify(notes), needs_time: b.needs_time ? 1 : 0, needs_ot: b.needs_ot ? 1 : 0, link,
    sort: Math.round(num(b.sort) || 0), active: b.active === false ? 0 : 1 };
  if (!row.label) fail(400, 'Libellé obligatoire.');
  if (!row.days) fail(400, 'Choisis au moins un jour.');
  if (b.id) db.prepare('UPDATE week_tasks SET section=@section,category=@category,label=@label,help=@help,days=@days,notes=@notes,needs_time=@needs_time,needs_ot=@needs_ot,link=@link,sort=@sort,active=@active WHERE id=@id').run({ ...row, id: b.id });
  else row.id = db.prepare('INSERT INTO week_tasks (section,category,label,help,days,notes,needs_time,needs_ot,link,sort,active) VALUES (@section,@category,@label,@help,@days,@notes,@needs_time,@needs_ot,@link,@sort,@active)').run(row).lastInsertRowid;
  audit(req.user.id, 'tâche semainier enregistrée', row);
  return { ok: true };
});
app.post('/api/admin/settings', { preHandler: admin }, async (req) => {
  for (const k of ['expansive_form_url', 'expansive_login_url', 'expansive_email']) {
    const v = str(req.body?.[k], 300);
    if (k === 'expansive_email') { if (v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) fail(400, 'Adresse e-mail invalide.'); }
    else if (v && !/^https:\/\//.test(v)) fail(400, 'Adresse https:// attendue.');
    db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run(k, v);
  }
  return { ok: true };
});
const FREQS = ['daily', 'weekly', 'monthly'];
function dueDayFor(freq, v) { const n = Math.round(num(v) || 1); return freq === 'weekly' ? Math.min(7, Math.max(1, n)) : freq === 'monthly' ? Math.min(31, Math.max(1, n)) : 1; }
app.post('/api/admin/points', { preHandler: admin }, async (req) => {
  const b = req.body || {};
  const f = FREQS.includes(b.frequency) ? b.frequency : 'daily';
  const row = { code: str(b.code, 12), label: str(b.label, 120), zone: str(b.zone, 80), kind: str(b.kind, 40) || 'ECS', frequency: f, due_day: dueDayFor(f, b.due_day),
    min: num(b.min), max: num(b.max), instruction: str(b.instruction, 500), sort: Math.round(num(b.sort) || 0), active: b.active === false ? 0 : 1,
    slots: f === 'daily' ? (Array.isArray(b.slots) ? b.slots : []).filter((x) => SLOTS[x]).join(',') : '' };
  if (!row.code || !row.label) fail(400, 'Code et libellé obligatoires.');
  if (row.min !== null && row.max !== null && row.min > row.max) fail(400, 'Le minimum dépasse le maximum.');
  if (b.id) db.prepare(`UPDATE points SET code=@code,label=@label,zone=@zone,kind=@kind,frequency=@frequency,due_day=@due_day,min=@min,max=@max,instruction=@instruction,sort=@sort,active=@active,slots=@slots WHERE id=@id`).run({ ...row, id: b.id });
  else row.id = db.prepare(`INSERT INTO points (code,label,zone,kind,frequency,due_day,min,max,instruction,sort,active,slots) VALUES (@code,@label,@zone,@kind,@frequency,@due_day,@min,@max,@instruction,@sort,@active,@slots)`).run(row).lastInsertRowid;
  audit(req.user.id, 'point enregistré', row);
  return { ok: true, id: b.id || row.id };
});
app.post('/api/admin/checklists', { preHandler: admin }, async (req) => {
  const b = req.body || {};
  const f = FREQS.includes(b.frequency) ? b.frequency : 'daily';
  const row = { name: str(b.name, 120), description: str(b.description, 500), frequency: f, due_day: dueDayFor(f, b.due_day), sort: Math.round(num(b.sort) || 0), active: b.active === false ? 0 : 1,
    tour_slot: f === 'daily' && SLOTS[b.tour_slot] ? b.tour_slot : '' };
  if (!row.name) fail(400, 'Nom obligatoire.');
  const items = Array.isArray(b.items) ? b.items : [];
  let id = b.id;
  db.transaction(() => {
    if (id) db.prepare('UPDATE checklists SET name=@name,description=@description,frequency=@frequency,due_day=@due_day,sort=@sort,active=@active,tour_slot=@tour_slot WHERE id=@id').run({ ...row, id });
    else id = db.prepare('INSERT INTO checklists (name,description,frequency,due_day,sort,active,tour_slot) VALUES (@name,@description,@frequency,@due_day,@sort,@active,@tour_slot)').run(row).lastInsertRowid;
    // Les items déjà utilisés ne sont jamais supprimés (historique) : on les désactive.
    const keep = new Set();
    items.forEach((it, i) => {
      const r = { checklist_id: id, section: str(it.section, 80), label: str(it.label, 200), help: str(it.help, 500), type: ['check', 'number', 'text'].includes(it.type) ? it.type : 'check',
        unit: str(it.unit, 12), min: num(it.min), max: num(it.max), sort: i, active: it.active === false ? 0 : 1 };
      if (!r.label) return;
      if (it.id && db.prepare('SELECT 1 FROM checklist_items WHERE id = ? AND checklist_id = ?').get(it.id, id)) {
        db.prepare('UPDATE checklist_items SET section=@section,label=@label,help=@help,type=@type,unit=@unit,min=@min,max=@max,sort=@sort,active=@active WHERE id=@id').run({ ...r, id: it.id });
        keep.add(Number(it.id));
      } else keep.add(Number(db.prepare('INSERT INTO checklist_items (checklist_id,section,label,help,type,unit,min,max,sort,active) VALUES (@checklist_id,@section,@label,@help,@type,@unit,@min,@max,@sort,@active)').run(r).lastInsertRowid));
    });
    for (const it of db.prepare('SELECT id FROM checklist_items WHERE checklist_id = ?').all(id)) {
      if (keep.has(it.id)) continue;
      const used = db.prepare('SELECT 1 FROM run_answers WHERE item_id = ? LIMIT 1').get(it.id);
      if (used) db.prepare('UPDATE checklist_items SET active = 0 WHERE id = ?').run(it.id);
      else db.prepare('DELETE FROM checklist_items WHERE id = ?').run(it.id);
    }
  })();
  audit(req.user.id, 'liste enregistrée', { id, name: row.name });
  return { ok: true, id };
});
app.get('/api/admin/mail', { preHandler: admin }, async () => ({ settings: JOBS.mailSettings(), log: db.prepare('SELECT * FROM mail_log ORDER BY id DESC LIMIT 30').all() }));
app.post('/api/admin/mail', { preHandler: admin }, async (req) => {
  const b = req.body || {};
  if (b.photo_retention_days !== undefined) { const d = Number(b.photo_retention_days); if (!(d >= 1 && d <= 3650)) fail(400, 'Durée de conservation invalide.'); }
  JOBS.saveMailSettings(b);
  audit(req.user.id, 'réglages e-mail modifiés');
  return { ok: true };
});
app.post('/api/admin/mail/test', { preHandler: admin }, async (req) => {
  try { await JOBS.sendMail({ kind: 'test', subject: "Test d'envoi — appli maintenance Veigy", html: `<p>Ceci est un e-mail de test envoyé par ${req.user.name} depuis l'appli maintenance.</p>` }); return { ok: true }; }
  catch (e) { fail(400, e.message); }
});
app.post('/api/admin/mail/monthly', { preHandler: admin }, async (req) => {
  const month = /^\d{4}-\d{2}$/.test(String(req.body?.month)) ? req.body.month : null;
  if (!month) fail(400, 'Mois invalide');
  try { await JOBS.sendMonthly(month, 'carnet-manuel'); return { ok: true }; } catch (e) { fail(400, e.message); }
});
app.post('/api/admin/photos/purge', { preHandler: admin }, async () => ({ ok: true, deleted: JOBS.purgePhotos() }));
app.get('/api/admin/audit', { preHandler: admin }, async () =>
  db.prepare('SELECT a.*, u.name FROM audit a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 300').all());

// SPA : toute autre route renvoie l'application.
app.setNotFoundHandler((req, reply) => {
  if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Introuvable' });
  return reply.sendFile('index.html');
});

await app.listen({ port: PORT, host: HOST });
console.log(`Maintenance ${VERSION} prêt sur http://${HOST}:${PORT}`);
