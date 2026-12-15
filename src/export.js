import ExcelJS from 'exceljs';
import { db } from './db.js';
import { SLOTS, pointSlots } from '../public/js/period.js';

const HEAD = { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E5F' } } };
const BAD = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8D7D3' } };
// Excel n'a pas de fuseau : on écrit l'heure locale (serveur en Europe/Paris) comme si c'était de l'UTC.
const fmtDate = (s) => {
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()));
};
const ST = { ok: 'OK', nok: 'NON CONFORME', na: 'N.A.', value: '' };

function sheet(wb, name, cols) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = cols;
  ws.getRow(1).eachCell((c) => { c.font = HEAD.font; c.fill = HEAD.fill; });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  return ws;
}

export async function exportXlsx(from, to) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Registre maintenance';
  wb.created = new Date();

  // 1. Registre croisé jours × points (une feuille par créneau : matin / midi / soir, comme le carnet papier)
  const points = db.prepare('SELECT * FROM points ORDER BY active DESC, sort, code').all();
  const readings = db.prepare(`SELECT r.*, p.code, p.label, p.zone, u.name user_name, u.initials, v.name voided_name FROM readings r
    JOIN points p ON p.id = r.point_id JOIN users u ON u.id = r.user_id LEFT JOIN users v ON v.id = r.voided_by
    WHERE r.day BETWEEN ? AND ? ORDER BY r.taken_at`).all(from, to);
  const groups = [];
  for (const sl of Object.keys(SLOTS)) {
    const pts = points.filter((p) => pointSlots(p).includes(sl));
    if (pts.length) groups.push({ name: `Registre ${SLOTS[sl].label.toLowerCase()}`, slot: sl, pts });
  }
  const plain = points.filter((p) => !pointSlots(p).length);
  if (plain.length || !groups.length) groups.push({ name: groups.length ? 'Registre autres points' : 'Registre températures', slot: '', pts: plain });
  for (const g of groups) {
    const grid = sheet(wb, g.name, [{ header: 'Date', key: 'day', width: 12 }, { header: 'Init.', key: 'ini', width: 8 },
      ...g.pts.map((p) => ({ header: `${p.code} ${p.label}`, key: `p${p.id}`, width: 13 }))]);
    grid.getRow(1).height = 45; grid.getRow(1).alignment = { wrapText: true, vertical: 'middle' };
    const byDay = new Map();
    for (const r of readings) {
      if (r.voided_by || (r.slot || '') !== g.slot || !g.pts.some((p) => p.id === r.point_id)) continue;
      if (!byDay.has(r.day)) byDay.set(r.day, { vals: {}, ini: new Set() });
      const e = byDay.get(r.day); e.vals[`p${r.point_id}`] = r; e.ini.add(r.initials); // dernier relevé du créneau
    }
    for (const [day, e] of [...byDay.entries()].sort()) {
      const row = grid.addRow({ day: fmtDate(`${day}T12:00:00`), ini: [...e.ini].join(' ') });
      row.getCell(1).numFmt = 'dd/mm/yyyy';
      g.pts.forEach((p, i) => {
        const r = e.vals[`p${p.id}`]; if (!r) return;
        const c = row.getCell(i + 3);
        c.value = r.value; c.numFmt = '0.0';
        c.note = `${r.initials} ${new Date(r.taken_at).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' })}${r.comment ? ' — ' + r.comment : ''}`;
        if (r.out_of_range) c.fill = BAD;
      });
    }
    const lim = grid.addRow({ day: 'Seuils (°C)' });
    g.pts.forEach((p, i) => { lim.getCell(i + 3).value = [p.min !== null ? `≥ ${p.min}` : '', p.max !== null ? `≤ ${p.max}` : ''].filter(Boolean).join(' / '); });
    lim.font = { italic: true, color: { argb: 'FF666666' } };
  }

  // 2. Journal détaillé des relevés
  const log = sheet(wb, 'Relevés (détail)', [
    { header: 'Date et heure', key: 'at', width: 18 }, { header: 'Créneau', key: 'slot', width: 9 }, { header: 'Point', key: 'code', width: 8 }, { header: 'Libellé', key: 'label', width: 28 },
    { header: 'Zone', key: 'zone', width: 18 }, { header: 'Valeur (°C)', key: 'value', width: 11 }, { header: 'Min', key: 'min', width: 7 }, { header: 'Max', key: 'max', width: 7 },
    { header: 'Conforme', key: 'ok', width: 10 }, { header: 'Commentaire', key: 'comment', width: 34 }, { header: 'Relevé par', key: 'user', width: 20 },
    { header: 'Annulé (motif)', key: 'voided', width: 30 }]);
  for (const r of readings) {
    const row = log.addRow({ at: fmtDate(r.taken_at), slot: SLOTS[r.slot]?.label || '', code: r.code, label: r.label, zone: r.zone, value: r.value, min: r.min, max: r.max,
      ok: r.out_of_range ? 'NON' : 'Oui', comment: r.comment, user: r.user_name, voided: r.voided_by ? `${r.voided_name} : ${r.voided_reason}` : '' });
    row.getCell('at').numFmt = 'dd/mm/yyyy hh:mm';
    if (r.out_of_range) row.getCell('ok').fill = BAD;
    if (r.voided_by) row.font = { strike: true, color: { argb: 'FF999999' } };
  }

  // 3. Rondes et listes
  const runs = db.prepare(`SELECT r.*, c.name checklist, u.name user_name, v.name validated_name FROM runs r JOIN checklists c ON c.id = r.checklist_id
    JOIN users u ON u.id = r.user_id LEFT JOIN users v ON v.id = r.validated_by WHERE substr(r.done_at,1,10) BETWEEN ? AND ? ORDER BY r.done_at`).all(from, to);
  const rs = sheet(wb, 'Rondes', [{ header: 'Réalisée le', key: 'at', width: 18 }, { header: 'Liste', key: 'cl', width: 32 }, { header: 'Période', key: 'period', width: 11 },
    { header: 'Par', key: 'user', width: 20 }, { header: 'Non-conformités', key: 'nok', width: 14 }, { header: 'Commentaire', key: 'comment', width: 34 },
    { header: 'Validée par', key: 'val', width: 20 }, { header: 'Validée le', key: 'vat', width: 18 }]);
  for (const r of runs) {
    const row = rs.addRow({ at: fmtDate(r.done_at), cl: r.checklist, period: r.period, user: r.user_name, nok: r.nok_count, comment: r.comment, val: r.validated_name || '', vat: r.validated_at ? fmtDate(r.validated_at) : '' });
    row.getCell('at').numFmt = row.getCell('vat').numFmt = 'dd/mm/yyyy hh:mm';
    if (r.nok_count) row.getCell('nok').fill = BAD;
  }
  const answers = db.prepare(`SELECT a.*, r.done_at, c.name checklist, i.section, i.unit, u.name user_name FROM run_answers a JOIN runs r ON r.id = a.run_id
    JOIN checklists c ON c.id = r.checklist_id JOIN checklist_items i ON i.id = a.item_id JOIN users u ON u.id = r.user_id
    WHERE substr(r.done_at,1,10) BETWEEN ? AND ? ORDER BY r.done_at, i.sort`).all(from, to);
  const ds = sheet(wb, 'Rondes (détail)', [{ header: 'Réalisée le', key: 'at', width: 18 }, { header: 'Liste', key: 'cl', width: 28 }, { header: 'Section', key: 'sec', width: 16 },
    { header: 'Point de contrôle', key: 'label', width: 40 }, { header: 'Résultat', key: 'st', width: 15 }, { header: 'Valeur', key: 'val', width: 12 },
    { header: 'Commentaire', key: 'comment', width: 34 }, { header: 'Par', key: 'user', width: 20 }]);
  for (const a of answers) {
    const row = ds.addRow({ at: fmtDate(a.done_at), cl: a.checklist, sec: a.section, label: a.label, st: ST[a.status] ?? a.status, val: a.value ? `${String(a.value).replace('.', ',')} ${a.unit}`.trim() : '', comment: a.comment, user: a.user_name });
    row.getCell('at').numFmt = 'dd/mm/yyyy hh:mm';
    if (a.status === 'nok') row.getCell('st').fill = BAD;
  }

  // 4. Semainier (tâches cochées, contre-visites) et infos du jour
  const DAYS = ['', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
  const SECT = { ouverture: 'Ouverture', midi: 'Midi', soir: 'Soir' };
  const done = db.prepare(`SELECT d.*, t.label, t.section, u.name user_name, u.initials, c.name check_name, v.name void_name FROM task_done d JOIN week_tasks t ON t.id = d.task_id
    JOIN users u ON u.id = d.user_id LEFT JOIN users c ON c.id = d.check_by LEFT JOIN users v ON v.id = d.voided_by WHERE d.day BETWEEN ? AND ? ORDER BY d.done_at`).all(from, to);
  const ws = sheet(wb, 'Semainier', [{ header: 'Jour', key: 'day', width: 12 }, { header: 'Moment', key: 'sec', width: 11 }, { header: 'Tâche', key: 'label', width: 36 },
    { header: 'Fait par', key: 'user', width: 20 }, { header: 'Heure', key: 'at', width: 9 }, { header: 'N° OT', key: 'ot', width: 16 }, { header: 'Commentaire', key: 'comment', width: 28 },
    { header: 'Contre-visite', key: 'cv', width: 34 }, { header: 'Décochée', key: 'void', width: 20 }]);
  for (const d of done) {
    const row = ws.addRow({ day: fmtDate(`${d.day}T12:00:00`), sec: SECT[d.section], label: d.label, user: d.user_name,
      at: new Date(d.done_at).toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' }), ot: d.ot, comment: d.comment,
      cv: d.check_at ? `${d.check_ok ? 'Conforme' : 'NON CONFORME'} — ${d.check_name}${d.check_comment ? ' : ' + d.check_comment : ''}` : '', void: d.voided_by ? d.void_name : '' });
    row.getCell('day').numFmt = 'ddd dd/mm/yyyy';
    if (d.check_at && !d.check_ok) row.getCell('cv').fill = BAD;
    if (d.voided_by) row.font = { strike: true, color: { argb: 'FF999999' } };
  }
  const infos = db.prepare('SELECT i.*, u.name FROM day_infos i JOIN users u ON u.id = i.user_id WHERE i.day BETWEEN ? AND ? ORDER BY i.at').all(from, to);
  const is = sheet(wb, 'Infos du jour', [{ header: 'Date et heure', key: 'at', width: 18 }, { header: 'Par', key: 'name', width: 20 }, { header: 'Intervention / info', key: 'text', width: 80 }]);
  for (const i of infos) { const r = is.addRow({ at: fmtDate(i.at), name: i.name, text: i.text }); r.getCell('at').numFmt = 'dd/mm/yyyy hh:mm'; }
  const visas = db.prepare('SELECT v.*, u.name FROM week_visas v JOIN users u ON u.id = v.user_id ORDER BY v.week').all();
  if (visas.length) {
    const vs = sheet(wb, 'Visas hebdo', [{ header: 'Semaine', key: 'week', width: 10 }, { header: 'Visa', key: 'kind', width: 26 }, { header: 'Par', key: 'name', width: 20 }, { header: 'Le', key: 'at', width: 18 }]);
    for (const v of visas) { const r = vs.addRow({ week: v.week, kind: v.kind === 'hs' ? 'H&S Manager' : 'Responsable maintenance', name: v.name, at: fmtDate(v.at) }); r.getCell('at').numFmt = 'dd/mm/yyyy hh:mm'; }
  }

  // 4b. Fuites (registre + interventions sur la période)
  const LV = { rdc: 'RDC', etage: 'Étage 1' };
  const leaks = db.prepare(`SELECT l.*, u.name created_name, (SELECT COUNT(*) FROM leak_interventions i WHERE i.leak_id = l.id) n,
    (SELECT COUNT(*) FROM leak_interventions i WHERE i.leak_id = l.id AND i.important = 1) imp FROM leaks l JOIN users u ON u.id = l.created_by ORDER BY l.created_at`).all();
  if (leaks.length) {
    const fs1 = sheet(wb, 'Fuites', [{ header: 'N°', key: 'id', width: 6 }, { header: 'Niveau', key: 'lv', width: 9 }, { header: 'Fuite', key: 'title', width: 34 }, { header: 'Zone', key: 'zone', width: 18 },
      { header: 'Signalée le', key: 'at', width: 18 }, { header: 'Par', key: 'by', width: 18 }, { header: 'Interventions', key: 'n', width: 13 }, { header: 'Dont importantes', key: 'imp', width: 15 }, { header: 'Supprimée', key: 'del', width: 12 }]);
    for (const l of leaks) { const r = fs1.addRow({ id: l.id, lv: LV[l.level], title: l.title, zone: l.zone, at: fmtDate(l.created_at), by: l.created_name, n: l.n, imp: l.imp, del: l.deleted_at ? 'oui' : '' }); r.getCell('at').numFmt = 'dd/mm/yyyy hh:mm'; }
    const ints = db.prepare(`SELECT i.*, l.title, l.level, u.name FROM leak_interventions i JOIN leaks l ON l.id = i.leak_id JOIN users u ON u.id = i.user_id WHERE substr(i.at,1,10) BETWEEN ? AND ? ORDER BY i.at`).all(from, to);
    const fs2 = sheet(wb, 'Interventions fuites', [{ header: 'Date et heure', key: 'at', width: 18 }, { header: 'Fuite', key: 'title', width: 34 }, { header: 'Niveau', key: 'lv', width: 9 },
      { header: 'Intervenant', key: 'name', width: 18 }, { header: 'Importante', key: 'imp', width: 11 }, { header: 'Bac vidé', key: 'tray', width: 9 }, { header: 'Réparée', key: 'res', width: 9 }, { header: 'Action', key: 'action', width: 50 }]);
    for (const i of ints) { const r = fs2.addRow({ at: fmtDate(i.at), title: i.title, lv: LV[i.level], name: i.name, imp: i.important ? 'OUI' : '', tray: i.tray_emptied ? 'oui' : '', res: i.resolved ? 'oui' : '', action: i.action }); r.getCell('at').numFmt = 'dd/mm/yyyy hh:mm'; if (i.important) r.getCell('imp').fill = BAD; }
  }

  // 5. Anomalies (créées sur la période ou encore ouvertes)
  const an = db.prepare(`SELECT a.*, u.name created_name, c.name closed_name, m.name visa_name FROM anomalies a JOIN users u ON u.id = a.created_by LEFT JOIN users c ON c.id = a.closed_by LEFT JOIN users m ON m.id = a.mod_visa_by
    WHERE substr(a.created_at,1,10) BETWEEN ? AND ? OR a.status <> 'clôturée' ORDER BY a.created_at`).all(from, to);
  const as = sheet(wb, 'Anomalies', [{ header: 'N°', key: 'id', width: 6 }, { header: 'Ouverte le', key: 'at', width: 18 }, { header: 'Titre', key: 'title', width: 40 },
    { header: 'Zone', key: 'zone', width: 18 }, { header: 'Priorité', key: 'prio', width: 10 }, { header: 'Origine', key: 'src', width: 22 }, { header: 'Description', key: 'desc', width: 34 },
    { header: 'Signalée par', key: 'by', width: 20 }, { header: 'Traitement', key: 'tr', width: 24 }, { header: 'Visa MOD', key: 'visa', width: 18 }, { header: 'Statut', key: 'st', width: 11 }, { header: 'Clôturée le', key: 'cat', width: 18 },
    { header: 'Clôturée par', key: 'cby', width: 20 }, { header: 'Action réalisée', key: 'note', width: 40 }]);
  for (const a of an) {
    const row = as.addRow({ id: a.id, at: fmtDate(a.created_at), title: a.title, zone: a.zone, prio: { haute: 'H', urgente: 'H', normale: 'M', basse: 'B' }[a.priority], src: a.source, desc: a.description, by: a.created_name,
      tr: a.treatment === 'fix' ? 'See it, Fix it' : a.treatment === 'ot' ? `OT Expansive n° ${a.ot_number || '?'}` : '', visa: a.visa_name || '',
      st: a.status, cat: a.closed_at ? fmtDate(a.closed_at) : '', cby: a.closed_name || '', note: a.closure_note });
    row.getCell('at').numFmt = row.getCell('cat').numFmt = 'dd/mm/yyyy hh:mm';
    if (a.status !== 'clôturée') row.getCell('st').fill = BAD;
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
