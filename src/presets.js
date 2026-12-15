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

// Semainier maintenance v4 + tournée H&S quotidienne (10 points) + liens Expansive.
const HS_ITEMS = [
  ['Environnement', 'Éclairage, chauffage et ventilation fonctionnels et adéquats dans les locaux techniques.'],
  ['Sorties de secours', 'Issues et dégagements libres de tout obstacle et de tout combustible. Portes de secours ouvertes pour tester leur fonctionnement.'],
  ['Sécurité incendie', 'Extincteurs à leur emplacement, signalés, non posés au sol, prêts à l\'emploi. Portes coupe-feu fermées.'],
  ['Signalisation de sécurité', 'En place, en bon état, lisible : sorties de secours, déclencheurs manuels (bris de glace), fléchage d\'évacuation.'],
  ['Communications', 'Radios du club et téléphones d\'urgence de la zone fonctionnels.'],
  ['Prises & équipements électriques', 'En bon état, sans défaut visible. Matériel défectueux mis hors service et réparé.'],
  ['Premiers secours', 'Trousse complète selon la liste en vigueur. Éléments manquants ou périmés remplacés.'],
  ['Équipement de travail', 'Accès et usage restreints aux personnes autorisées. Outils et machines en bon état, utilisés pour leur usage prévu.'],
  ['Stockage produits chimiques', 'Zone sécurisée contre tout accès non autorisé. Produits réactifs stockés séparément.'],
  ['EPI', 'EPI pour produits piscine et entretien disponibles pour le personnel formé, facilement accessibles, bien rangés.'],
];
const ALL = '1234567';
// [section, catégorie, libellé, aide, jours, notes {jour: texte}, heure, n° OT, lien]
const TASKS = [
  ['ouverture', 'securite', 'Tournée H&S quotidienne', 'Fiche « Tournée H&S » — rapport au MOD', ALL, {}, 1, 0, 'checklist:hs'],
  ['ouverture', 'piscine', 'Analyses bassins + drop test', 'LE PLUS TÔT POSSIBLE en matinée → cahier d\'analyse & logbook DL', ALL, {}, 1, 0, ''],
  ['ouverture', 'piscine', 'Ouverture SPA', 'Prêt pour 9h00', ALL, { '*': '9h00' }, 0, 0, ''],
  ['ouverture', 'legionelle', 'Flush des points d\'eau', '→ registre', ALL, {}, 1, 0, ''],
  ['ouverture', 'legionelle', 'Prise de température (matin)', '→ registre', ALL, {}, 1, 0, 'temp:matin'],
  ['ouverture', 'piscine', 'Lavage filtre bassin EXTÉRIEUR', '', '147', {}, 0, 0, ''],
  ['ouverture', 'piscine', 'Lavage filtre bassin INTÉRIEUR', '', '246', {}, 0, 0, ''],
  ['ouverture', 'piscine', 'Lavage filtres Jacuzzi', '', '246', {}, 0, 0, ''],
  ['ouverture', 'piscine', 'Nettoyage des deux filtres à boue', '', '7', {}, 0, 0, ''],
  ['ouverture', 'piscine', 'Anti-algues EXTÉRIEUR', '', '14', {}, 0, 0, ''],
  ['ouverture', 'piscine', 'Anti-algues INTÉRIEUR', '', '14', {}, 0, 0, ''],
  ['ouverture', 'legionelle', 'Remise en place des têtes de douche', 'Nettoyées le samedi', '7', {}, 0, 0, ''],
  ['ouverture', 'exterieur', 'Poubelles parking', '', ALL, {}, 0, 0, ''],
  ['ouverture', 'exterieur', 'Débarrassage cartons cuisine', '', ALL, { 4: 'Déchetterie fermée' }, 0, 0, ''],
  ['ouverture', 'batiment', 'Réassort savon & crème', 'Vestiaires / sanitaires', ALL, {}, 0, 0, ''],
  ['ouverture', 'batiment', 'Contrôle fuites faux plafonds', 'Fuite = anomalie au registre / OT', ALL, {}, 0, 0, ''],
  ['ouverture', 'ot', 'OT Expansive — par priorité', 'Noter les n° d\'OT traités', ALL, {}, 0, 1, ''],
  ['midi', 'piscine', 'Analyses bassins', 'LE PLUS TÔT POSSIBLE dans l\'après-midi → cahier d\'analyse', ALL, {}, 1, 0, ''],
  ['midi', 'legionelle', 'Prise de température (midi)', '→ registre', ALL, {}, 1, 0, 'temp:midi'],
  ['soir', 'activites', 'Installation badminton', '', '123456', { '*': '18h00', 6: '14h00' }, 0, 0, ''],
  ['soir', 'activites', 'Rangement badminton', '', '123457', { '*': '21h30', 7: 'Fermeture' }, 0, 0, ''],
  ['soir', 'legionelle', 'Nettoyage des têtes de douche', '', '6', {}, 0, 0, ''],
  ['soir', 'legionelle', 'Prise de température (soir)', '→ registre', ALL, {}, 1, 0, 'temp:soir'],
  ['soir', 'piscine', 'Fermeture SPA + passage raclette', 'En fin de journée', ALL, { '*': 'Fermeture' }, 0, 0, ''],
];

export function applySemainierPreset() {
  if (db.prepare("SELECT v FROM meta WHERE k = 'preset-semainier-v4'").get()) return;
  db.transaction(() => {
    db.prepare("INSERT INTO meta (k, v) VALUES ('preset-semainier-v4', ?)").run(new Date().toISOString());
    db.prepare("UPDATE checklists SET tour_slot = 'matin' WHERE name = 'Contrôles ECS du matin'").run();
    let hs = db.prepare("SELECT id FROM checklists WHERE name = 'Tournée H&S quotidienne'").get()?.id;
    if (!hs) {
      hs = db.prepare("INSERT INTO checklists (name, description, frequency, due_day, sort) VALUES (?, ?, 'daily', 1, 0)")
        .run('Tournée H&S quotidienne', 'À réaliser chaque matin avant 10h00 sur l\'ensemble du club, puis à rapporter au Manager en Duty. Tout NOK = une anomalie (See it, Fix it ou OT Expansive).').lastInsertRowid;
      const I = db.prepare("INSERT INTO checklist_items (checklist_id, section, label, help, type, sort) VALUES (?, '', ?, ?, 'check', ?)");
      HS_ITEMS.forEach(([l, h], i) => I.run(hs, `${i + 1}. ${l}`, h, i));
    }
    if (!db.prepare('SELECT COUNT(*) n FROM week_tasks').get().n) {
      const T = db.prepare('INSERT INTO week_tasks (section, category, label, help, days, notes, needs_time, needs_ot, link, sort) VALUES (?,?,?,?,?,?,?,?,?,?)');
      TASKS.forEach((t, i) => T.run(t[0], t[1], t[2], t[3], t[4], JSON.stringify(t[5]), t[6], t[7], t[8] === 'checklist:hs' ? `checklist:${hs}` : t[8], i));
    }
    const M = db.prepare('INSERT OR IGNORE INTO meta (k, v) VALUES (?, ?)');
    M.run('expansive_form_url', 'https://davidlloyd.expansivefm.net/external/work-order-form/all-clubs/41542/');
    M.run('expansive_login_url', 'https://davidlloyd.expansivefm.net/login');
  })();
}
export function applyLeakLinkPreset() {
  if (db.prepare("SELECT v FROM meta WHERE k = 'preset-leak-link'").get()) return;
  db.prepare("INSERT INTO meta (k, v) VALUES ('preset-leak-link', ?)").run(new Date().toISOString());
  db.prepare("UPDATE week_tasks SET link = 'leaks', help = 'Contrôle visuel des faux plafonds sur les fuites suivies (registre des fuites)' WHERE label LIKE 'Contrôle fuites%' AND link = ''").run();
}
export function applyExpansiveDefaults() {
  db.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('expansive_email', 'Maintenance.Veigy@davidlloyd.fr')").run();
  audit(null, 'paramétrage semainier v4', 'tâches + tournée H&S');
}
