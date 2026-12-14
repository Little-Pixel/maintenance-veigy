// Paramétrage du carnet ECS / légionelle (13 points P1–P13, 3 relevés par jour, contrôles du matin).
// Appliqué une seule fois. Sur une base déjà utilisée (relevés ou rondes enregistrés), rien n'est remplacé.
import { db, audit } from './db.js';

const POINTS = [
  ['P1', 'Arrivée 1', 'Arrivée'], ['P2', 'Arrivée 2', 'Arrivée'], ['P3', 'Arrivée 3', 'Arrivée'], ['P4', 'Arrivée 4', 'Arrivée'],
  ['P5', 'Échangeur 1', 'Échangeur'], ['P6', 'Échangeur 2', 'Échangeur'],
  ['P7', 'Ballon 1 (a)', 'Ballon'], ['P8', 'Ballon 1 (b)', 'Ballon'], ['P9', 'Ballon 2 (a)', 'Ballon'], ['P10', 'Ballon 2 (b)', 'Ballon'],
  ['P11', 'Réseau', 'Réseau'],
  ['P12', 'Retour de boucle ECS', 'Retour boucle', 50, '⚠️ Point critique : doit rester au-dessus de 50 °C en permanence. Toute anomalie : prévenir immédiatement le responsable technique.'],
  ['P13', 'Pompe de retour + sonde', 'Retour boucle', 50, '⚠️ Point critique (nouveau, suite retour Beacon) : petite pompe de retour + sonde sur tuyau vertical, à gauche du ballon de gauche. Doit rester au-dessus de 50 °C en permanence.'],
];

export function applyEcsPreset() {
  if (db.prepare("SELECT v FROM meta WHERE k = 'preset-ecs'").get()) return false;
  const used = db.prepare('SELECT (SELECT COUNT(*) FROM readings) + (SELECT COUNT(*) FROM runs) n').get().n;
  db.transaction(() => {
    db.prepare("INSERT INTO meta (k, v) VALUES ('preset-ecs', ?)").run(new Date().toISOString());
    if (used) return;
    db.prepare('DELETE FROM checklist_items').run();
    db.prepare('DELETE FROM checklists').run();
    db.prepare('DELETE FROM points').run();
    const P = db.prepare("INSERT INTO points (code,label,zone,kind,frequency,due_day,min,max,instruction,sort,slots) VALUES (?,?,'Local ECS',?,'daily',1,?,NULL,?,?,'matin,midi,soir')");
    POINTS.forEach(([code, label, kind, min, instr], i) => P.run(code, label, kind, min ?? null, instr || '', i + 1));
    const c = db.prepare("INSERT INTO checklists (name,description,frequency,due_day,sort) VALUES (?,?,'daily',1,1)")
      .run('Contrôles ECS du matin', 'Avec la tournée du matin : purge des ballons, pression réseau, compteur.').lastInsertRowid;
    const I = db.prepare('INSERT INTO checklist_items (checklist_id,section,label,help,type,unit,min,max,sort) VALUES (?,?,?,?,?,?,?,?,?)');
    I.run(c, 'Purges', 'Purge ballon 1 réalisée', '', 'check', '', null, null, 0);
    I.run(c, 'Purges', 'Purge ballon 2 réalisée', '', 'check', '', null, null, 1);
    I.run(c, 'Relevés', 'Pression réseau', '', 'number', '%', null, null, 2);
    I.run(c, 'Relevés', "Compteur d'eau", '', 'number', 'm³', null, null, 3);
  })();
  audit(null, 'paramétrage carnet ECS', used ? 'ignoré : base déjà utilisée' : '13 points + contrôles du matin');
  return !used;
}
