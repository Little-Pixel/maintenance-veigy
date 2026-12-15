import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
export const PHOTO_DIR = path.join(DATA_DIR, 'photos');
fs.mkdirSync(PHOTO_DIR, { recursive: true });

export const db = new Database(path.join(DATA_DIR, 'maintenance.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  login TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  initials TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('tech','manager','admin')),
  pass_hash TEXT NOT NULL,
  must_change INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  user_agent TEXT
);
CREATE TABLE IF NOT EXISTS points (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL,
  label TEXT NOT NULL,
  zone TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'ECS',
  frequency TEXT NOT NULL DEFAULT 'daily' CHECK (frequency IN ('daily','weekly','monthly')),
  due_day INTEGER NOT NULL DEFAULT 1,
  min REAL, max REAL,
  instruction TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS readings (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  point_id INTEGER NOT NULL REFERENCES points(id),
  value REAL NOT NULL,
  min REAL, max REAL,
  out_of_range INTEGER NOT NULL DEFAULT 0,
  comment TEXT NOT NULL DEFAULT '',
  user_id INTEGER NOT NULL REFERENCES users(id),
  taken_at TEXT NOT NULL,
  day TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  voided_by INTEGER REFERENCES users(id),
  voided_reason TEXT
);
CREATE INDEX IF NOT EXISTS readings_point_day ON readings(point_id, day);
CREATE INDEX IF NOT EXISTS readings_day ON readings(day);
CREATE TABLE IF NOT EXISTS checklists (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  frequency TEXT NOT NULL DEFAULT 'daily' CHECK (frequency IN ('daily','weekly','monthly')),
  due_day INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS checklist_items (
  id INTEGER PRIMARY KEY,
  checklist_id INTEGER NOT NULL REFERENCES checklists(id) ON DELETE CASCADE,
  section TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL,
  help TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'check' CHECK (type IN ('check','number','text')),
  unit TEXT NOT NULL DEFAULT '',
  min REAL, max REAL,
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  checklist_id INTEGER NOT NULL REFERENCES checklists(id),
  period TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  started_at TEXT, done_at TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  comment TEXT NOT NULL DEFAULT '',
  nok_count INTEGER NOT NULL DEFAULT 0,
  validated_by INTEGER REFERENCES users(id),
  validated_at TEXT,
  validation_comment TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS runs_cl_period ON runs(checklist_id, period);
CREATE TABLE IF NOT EXISTS run_answers (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES checklist_items(id),
  label TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok','nok','na','value')),
  value TEXT NOT NULL DEFAULT '',
  comment TEXT NOT NULL DEFAULT '',
  photo TEXT
);
CREATE TABLE IF NOT EXISTS anomalies (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  zone TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'normale' CHECK (priority IN ('basse','normale','haute','urgente')),
  source TEXT NOT NULL DEFAULT 'manuel',
  source_ref TEXT,
  photo TEXT,
  status TEXT NOT NULL DEFAULT 'ouverte' CHECK (status IN ('ouverte','en cours','clôturée')),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  closed_by INTEGER REFERENCES users(id),
  closed_at TEXT,
  closure_note TEXT NOT NULL DEFAULT '',
  closure_photo TEXT
);
CREATE TABLE IF NOT EXISTS anomaly_notes (
  id INTEGER PRIMARY KEY,
  anomaly_id INTEGER NOT NULL REFERENCES anomalies(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  at TEXT NOT NULL DEFAULT (datetime('now')),
  text TEXT NOT NULL,
  status TEXT
);
CREATE TABLE IF NOT EXISTS photos (
  uuid TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  bytes INTEGER NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  user_id INTEGER,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
`;
db.exec(SCHEMA);

// Migrations (colonnes ajoutées après la première version)
const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
if (!cols('points').includes('slots')) db.exec("ALTER TABLE points ADD COLUMN slots TEXT NOT NULL DEFAULT ''");
if (!cols('readings').includes('slot')) db.exec("ALTER TABLE readings ADD COLUMN slot TEXT NOT NULL DEFAULT ''");
db.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)');
if (!cols('checklists').includes('tour_slot')) db.exec("ALTER TABLE checklists ADD COLUMN tour_slot TEXT NOT NULL DEFAULT ''");
for (const [c, def] of [['treatment', "TEXT NOT NULL DEFAULT ''"], ['ot_number', "TEXT NOT NULL DEFAULT ''"], ['mod_visa_by', 'INTEGER'], ['mod_visa_at', 'TEXT'], ['expansive_sent_at', 'TEXT'], ['expansive_sent_by', 'INTEGER'], ['expansive_summary', "TEXT NOT NULL DEFAULT ''"]]) {
  if (!cols('anomalies').includes(c)) db.exec(`ALTER TABLE anomalies ADD COLUMN ${c} ${def}`);
}
for (const [c, def] of [['treatment', "TEXT NOT NULL DEFAULT ''"], ['ot_number', "TEXT NOT NULL DEFAULT ''"], ['priority', "TEXT NOT NULL DEFAULT ''"]]) {
  if (!cols('run_answers').includes(c)) db.exec(`ALTER TABLE run_answers ADD COLUMN ${c} ${def}`);
}
if (!cols('readings').includes('photo')) db.exec('ALTER TABLE readings ADD COLUMN photo TEXT');
if (!cols('readings').includes('photo_check')) db.exec('ALTER TABLE readings ADD COLUMN photo_check INTEGER NOT NULL DEFAULT 0');
// Calendrier (interventions prestataires, infos à venir) et transmissions entre agents
db.exec(`
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  zone TEXT NOT NULL DEFAULT '',
  start_day TEXT NOT NULL,
  end_day TEXT NOT NULL,
  start_time TEXT,
  end_time TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  cancelled_by INTEGER REFERENCES users(id),
  cancelled_at TEXT
);
CREATE INDEX IF NOT EXISTS events_days ON events(start_day, end_day);
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  text TEXT NOT NULL,
  important INTEGER NOT NULL DEFAULT 0,
  pinned_until TEXT,
  photo TEXT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  deleted_by INTEGER REFERENCES users(id),
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS note_reads (
  note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  PRIMARY KEY (note_id, user_id)
);
CREATE TABLE IF NOT EXISTS mail_log (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL DEFAULT '',
  recipients TEXT NOT NULL,
  ok INTEGER NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
`);
// Registre des fuites (positionnées sur les plans du club) et interventions
db.exec(`
CREATE TABLE IF NOT EXISTS leaks (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  level TEXT NOT NULL CHECK (level IN ('rdc','etage')),
  x REAL NOT NULL, y REAL NOT NULL,
  title TEXT NOT NULL,
  zone TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  important INTEGER NOT NULL DEFAULT 0,
  photo TEXT,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  deleted_by INTEGER REFERENCES users(id),
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS leak_interventions (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  leak_id INTEGER NOT NULL REFERENCES leaks(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  important INTEGER NOT NULL DEFAULT 0,
  action TEXT NOT NULL DEFAULT '',
  resolved INTEGER NOT NULL DEFAULT 0,
  photo TEXT
);
CREATE INDEX IF NOT EXISTS leak_int_leak ON leak_interventions(leak_id, at);
`);
db.exec(`CREATE TABLE IF NOT EXISTS leak_checks (
  id INTEGER PRIMARY KEY, uuid TEXT NOT NULL UNIQUE, leak_id INTEGER NOT NULL REFERENCES leaks(id),
  user_id INTEGER NOT NULL REFERENCES users(id), at TEXT NOT NULL, wet INTEGER NOT NULL DEFAULT 0
); CREATE INDEX IF NOT EXISTS leak_checks_leak ON leak_checks(leak_id, at);`);
if (!cols('leak_interventions').includes('tray_emptied')) db.exec('ALTER TABLE leak_interventions ADD COLUMN tray_emptied INTEGER NOT NULL DEFAULT 0');
// Semainier : tâches planifiées par jour de semaine, cochées avec initiales + heure.
db.exec(`
CREATE TABLE IF NOT EXISTS week_tasks (
  id INTEGER PRIMARY KEY,
  section TEXT NOT NULL DEFAULT 'ouverture' CHECK (section IN ('ouverture','midi','soir')),
  category TEXT NOT NULL DEFAULT 'batiment',
  label TEXT NOT NULL,
  help TEXT NOT NULL DEFAULT '',
  days TEXT NOT NULL DEFAULT '1234567',
  notes TEXT NOT NULL DEFAULT '{}',
  needs_time INTEGER NOT NULL DEFAULT 0,
  needs_ot INTEGER NOT NULL DEFAULT 0,
  link TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS task_done (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  task_id INTEGER NOT NULL REFERENCES week_tasks(id),
  day TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  done_at TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  ot TEXT NOT NULL DEFAULT '',
  comment TEXT NOT NULL DEFAULT '',
  voided_by INTEGER REFERENCES users(id), voided_at TEXT,
  check_by INTEGER REFERENCES users(id), check_at TEXT, check_ok INTEGER, check_comment TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS task_done_day ON task_done(day);
CREATE TABLE IF NOT EXISTS day_infos (
  id INTEGER PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  day TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS week_visas (
  week TEXT NOT NULL,
  kind TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  PRIMARY KEY (week, kind)
);
`);

export function audit(userId, action, detail = '') {
  db.prepare('INSERT INTO audit (user_id, action, detail, at) VALUES (?,?,?,?)').run(userId ?? null, action, typeof detail === 'string' ? detail : JSON.stringify(detail), new Date().toISOString());
}

// Contenu de départ : voir presets.js (carnet ECS).
export function seedIfEmpty() {}
