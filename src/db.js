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

export function audit(userId, action, detail = '') {
  db.prepare('INSERT INTO audit (user_id, action, detail, at) VALUES (?,?,?,?)').run(userId ?? null, action, typeof detail === 'string' ? detail : JSON.stringify(detail), new Date().toISOString());
}

// Contenu de départ (modifiable dans l'app) : seulement si la base est vide.
export function seedIfEmpty() {
  if (db.prepare('SELECT COUNT(*) n FROM points').get().n || db.prepare('SELECT COUNT(*) n FROM checklists').get().n) return;
  const P = db.prepare('INSERT INTO points (code,label,zone,kind,frequency,due_day,min,max,instruction,sort) VALUES (?,?,?,?,?,?,?,?,?,?)');
  const tx = db.transaction(() => {
    P.run('P1', 'Départ production ECS', 'Local technique', 'ECS départ', 'daily', 1, 55, null, 'Lire le thermomètre en sortie de ballon.', 1);
    P.run('P2', 'Retour boucle ECS', 'Local technique', 'ECS retour', 'daily', 1, 50, null, 'Lire le thermomètre sur le retour de boucle.', 2);
    P.run('P3', 'Douche la plus éloignée', 'Vestiaires', "Point d'usage", 'weekly', 1, 50, null, "Laisser couler 1 minute avant la mesure.", 3);
    P.run('F1', 'Eau froide arrivée', 'Local technique', 'Eau froide', 'weekly', 1, null, 20, 'Laisser couler 2 minutes avant la mesure.', 4);
    const C = db.prepare('INSERT INTO checklists (name,description,frequency,due_day,sort) VALUES (?,?,?,?,?)');
    const I = db.prepare('INSERT INTO checklist_items (checklist_id,section,label,help,type,unit,min,max,sort) VALUES (?,?,?,?,?,?,?,?,?)');
    let c = C.run("Ronde H&S d'ouverture", 'À faire chaque matin avant ouverture.', 'daily', 1, 1).lastInsertRowid;
    [['Issues de secours', 'Issues de secours dégagées et déverrouillées', '', 'check'],
     ['Issues de secours', 'Éclairage de sécurité (BAES) fonctionnel', '', 'check'],
     ['Incendie', 'Extincteurs en place, accessibles, plombés', '', 'check'],
     ['Piscine', 'Matériel de sauvetage en place', '', 'check'],
     ['Piscine', 'Chlore libre', 'Valeur relevée au bassin intérieur', 'number', 'mg/L', 0.4, 1.4],
     ['Piscine', 'pH', '', 'number', '', 6.9, 7.7],
     ['Locaux', 'Sols secs, pas de risque de chute', '', 'check'],
    ].forEach((r, i) => I.run(c, r[0], r[1], r[2], r[3], r[4] || '', r[5] ?? null, r[6] ?? null, i));
    c = C.run('Tâches hebdomadaires maintenance', 'Semainier : à faire dans la semaine, idéalement le jour indiqué.', 'weekly', 1, 2).lastInsertRowid;
    [['Légionelle', 'Purge des points peu utilisés', '', 'check'],
     ['Légionelle', 'Détartrage / désinfection des pommeaux selon planning', '', 'check'],
     ['Technique', 'Contrôle visuel CTA / filtres', '', 'check'],
     ['Technique', 'Relevé compteur eau', '', 'number', 'm³'],
    ].forEach((r, i) => I.run(c, r[0], r[1], r[2], r[3], r[4] || '', r[5] ?? null, r[6] ?? null, i));
    c = C.run('Contrôles mensuels', '', 'monthly', 1, 3).lastInsertRowid;
    [['Sécurité', "Essai du système d'alarme incendie", '', 'check'],
     ['Sécurité', 'Contrôle trousses de secours / DAE', '', 'check'],
    ].forEach((r, i) => I.run(c, r[0], r[1], r[2], r[3], '', null, null, i));
  });
  tx();
}
