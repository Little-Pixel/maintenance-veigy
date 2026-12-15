// Remplit le carnet ECS du club (modèle Excel « LOGBOOK A3 », une feuille par mois et par créneau)
// avec les relevés de l'appli. Le modèle est déposé dans Admin › Réglages et reste sur le serveur.
import ExcelJS from 'exceljs';
import fs from 'node:fs';
import path from 'node:path';
import { db, DATA_DIR } from './db.js';

const TPL_DIR = path.join(DATA_DIR, 'templates');
fs.mkdirSync(TPL_DIR, { recursive: true });
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_FR = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];
const SLOT_OF = { MORNING: 'matin', MIDDAY: 'midi', EVENING: 'soir' };
const pad = (n) => String(n).padStart(2, '0');
const fr = (v) => String(v).replace('.', ',');

export function templates() {
  return fs.readdirSync(TPL_DIR).map((f) => f.match(/^logbook-(\d{4})\.xlsx$/)?.[1]).filter(Boolean).sort();
}

// Contrôle et enregistrement d'un modèle déposé ; renvoie l'année détectée.
export async function saveTemplate(buf) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf); } catch { throw new Error("Fichier Excel illisible."); }
  const sheets = wb.worksheets.map((w) => w.name);
  const missing = MONTHS.flatMap((m) => Object.keys(SLOT_OF).map((s) => `${m}-${s}`)).filter((n) => !sheets.includes(n));
  if (missing.length > 6) throw new Error("Ce fichier n'a pas la structure du carnet (feuilles « Jan-MORNING » … « Dec-EVENING »).");
  let year = null;
  for (const w of wb.worksheets) { const m = String(w.getCell('A1').value || '').match(/\b(20\d\d)\b/); if (m) { year = m[1]; break; } }
  if (!year) throw new Error("Impossible de trouver l'année du carnet (titre en A1).");
  fs.writeFileSync(path.join(TPL_DIR, `logbook-${year}.xlsx`), buf);
  return year;
}

function headerMap(ws) {
  const map = { points: {}, init: null, purge1: null, purge2: null, pressure: null, meter: null, obs: null };
  ws.getRow(3).eachCell((cell, col) => {
    const t = String(cell.value?.richText ? cell.value.richText.map((r) => r.text).join('') : cell.value || '').toUpperCase();
    const p = t.match(/^P(\d{1,2})\b/);
    if (p) map.points[`P${p[1]}`] = col;
    else if (/^INIT/.test(t)) map.init = col;
    else if (/PURGE/.test(t) && /1/.test(t)) map.purge1 = col;
    else if (/PURGE/.test(t) && /2/.test(t)) map.purge2 = col;
    else if (/PRESSURE|PRESSION/.test(t)) map.pressure = col;
    else if (/METER|COMPTEUR/.test(t)) map.meter = col;
    else if (/OBSERVATION/.test(t)) map.obs = col;
  });
  return map;
}
function dayRows(ws) {
  const rows = {};
  for (let r = 4; r <= Math.min(ws.rowCount, 45); r++) {
    const m = String(ws.getCell(r, 1).value || '').match(/^\s*[A-Za-zéû]{2,4}\.?\s+(\d{1,2})\b/);
    if (m) rows[Number(m[1])] = r;
  }
  return rows;
}
const mark = (s) => (s === 'ok' ? '✓' : s === 'nok' ? '✗' : s === 'na' ? 'N.A.' : '');

function fillSheet(ws, year, monthIdx, slot) {
  const H = headerMap(ws), rows = dayRows(ws);
  const ym = `${year}-${pad(monthIdx + 1)}`;
  const points = db.prepare('SELECT id, code, min, max FROM points').all();
  const byId = new Map(points.map((p) => [p.id, p]));
  const readings = db.prepare(`SELECT r.*, u.initials FROM readings r JOIN users u ON u.id = r.user_id
    WHERE r.voided_by IS NULL AND r.slot = ? AND r.day LIKE ? ORDER BY r.taken_at`).all(slot, `${ym}-%`);
  const tour = db.prepare('SELECT id FROM checklists WHERE tour_slot = ?').get(slot);
  const runs = tour ? db.prepare(`SELECT r.id, r.period, r.comment, u.initials FROM runs r JOIN users u ON u.id = r.user_id WHERE r.checklist_id = ? AND r.period LIKE ? ORDER BY r.done_at`).all(tour.id, `${ym}-%`) : [];
  let filled = 0;
  for (const [day, row] of Object.entries(rows)) {
    const dk = `${ym}-${pad(day)}`;
    const dayR = readings.filter((r) => r.day === dk);
    const run = runs.filter((r) => r.period === dk).pop();
    if (!dayR.length && !run) continue;
    filled++;
    const inits = new Set(), obs = [];
    const last = new Map();
    for (const r of dayR) last.set(r.point_id, r);
    for (const r of last.values()) {
      const p = byId.get(r.point_id); if (!p) continue;
      const col = H.points[p.code]; if (!col) continue;
      const cell = ws.getCell(row, col);
      cell.value = r.value;
      inits.add(r.initials);
      if (r.out_of_range) {
        cell.style = JSON.parse(JSON.stringify(cell.style || {})); // style propre à la cellule (exceljs partage les styles)
        cell.font = { ...(cell.font || {}), bold: true, color: { argb: 'FFC00000' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } }; // surligné jaune : visible même dans les colonnes déjà rouges
        const lim = r.min !== null && r.value < r.min ? `< ${fr(r.min)}` : `> ${fr(r.max)}`;
        obs.push(`${p.code} ${fr(r.value)} °C ${lim}${r.comment ? ' : ' + r.comment : ''}`);
      } else if (r.comment) obs.push(`${p.code} : ${r.comment}`);
    }
    if (run) {
      inits.add(run.initials);
      for (const a of db.prepare('SELECT label, status, value, comment FROM run_answers WHERE run_id = ?').all(run.id)) {
        const l = a.label.toLowerCase();
        const col = /purge/.test(l) && /1/.test(l) ? H.purge1 : /purge/.test(l) && /2/.test(l) ? H.purge2 : /pression/.test(l) ? H.pressure : /compteur/.test(l) ? H.meter : null;
        if (col) ws.getCell(row, col).value = a.status === 'value' || (a.value !== '' && a.status === 'nok') ? Number(a.value) : mark(a.status);
        if (a.status === 'nok') obs.push(`${a.label} NOK${a.comment ? ' : ' + a.comment : ''}`);
      }
      if (run.comment) obs.push(run.comment);
    }
    if (H.init) ws.getCell(row, H.init).value = [...inits].join(' ');
    if (H.obs && obs.length) {
      const c = ws.getCell(row, H.obs);
      c.value = obs.join(' | ');
      c.style = JSON.parse(JSON.stringify(c.style || {}));
      c.alignment = { ...(c.alignment || {}), shrinkToFit: true, wrapText: false, vertical: 'middle' }; // reste dans la case à l'impression
    }
  }
  return filled;
}

// scope 'month' : les 3 feuilles du mois seulement (à imprimer) ; 'year' : tout le carnet rempli.
export async function buildLogbook(month, scope = 'month') {
  const [year, m] = month.split('-');
  const file = path.join(TPL_DIR, `logbook-${year}.xlsx`);
  if (!fs.existsSync(file)) throw new Error(`Aucun modèle de carnet pour ${year}. Dépose-le dans Admin › Réglages.`);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const monthIdx = Number(m) - 1;
  const months = scope === 'year' ? MONTHS.map((_, i) => i) : [monthIdx];
  for (const i of months) for (const [suffix, slot] of Object.entries(SLOT_OF)) {
    const ws = wb.getWorksheet(`${MONTHS[i]}-${suffix}`);
    if (ws) fillSheet(ws, year, i, slot);
  }
  if (scope !== 'year') {
    const keep = new Set(Object.keys(SLOT_OF).map((s) => `${MONTHS[monthIdx]}-${s}`));
    for (const ws of [...wb.worksheets]) if (!keep.has(ws.name)) wb.removeWorksheet(ws.id);
    wb.views = [{ activeTab: 0, firstSheet: 0 }];
  }
  // exceljs omet les colonnes de largeur 9 (sa valeur par défaut) : on force la largeur d'origine.
  for (const ws of wb.worksheets) ws.columns.forEach((c) => { if (c && c.width === 9) c.width = 9.0001; });
  const name = scope === 'year' ? `Carnet-ECS-${year}.xlsx` : `Carnet-ECS-${MONTHS_FR[monthIdx]}-${year}.xlsx`;
  return { buf: Buffer.from(await wb.xlsx.writeBuffer()), name };
}
