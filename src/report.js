// Synthèse mensuelle : ce que l'appli a collecté sur un mois, en chiffres (pilotage + e-mail du 1er).
import { db } from './db.js';
import { pointSlots } from '../public/js/period.js';

const pad = (n) => String(n).padStart(2, '0');
const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);

export function monthReport(month) {
  const [y, m] = month.split('-').map(Number);
  const first = `${month}-01`, lastDay = new Date(y, m, 0).getDate(), last = `${month}-${pad(lastDay)}`;
  const today = new Date(); const tk = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  const end = last < tk ? last : tk; // mois en cours : jusqu'à aujourd'hui
  const nDays = end < first ? 0 : Number(end.slice(8)) - 0;
  const days = [...Array(nDays)].map((_, i) => `${month}-${pad(i + 1)}`);

  // Relevés de température
  const points = db.prepare("SELECT * FROM points WHERE active = 1 AND frequency = 'daily'").all();
  const slotsPerDay = points.reduce((s, p) => s + Math.max(1, pointSlots(p).length), 0);
  const readings = db.prepare("SELECT point_id, day, slot, out_of_range, photo_check FROM readings WHERE voided_by IS NULL AND day BETWEEN ? AND ?").all(first, end);
  const doneSlots = new Set(readings.map((r) => `${r.point_id}|${r.day}|${r.slot}`)).size;
  const usedSlots = [...new Set(points.flatMap((p) => pointSlots(p)))];
  const toursExpected = nDays * usedSlots.length;
  const photoChecks = new Set(readings.filter((r) => r.photo_check).map((r) => `${r.day}|${r.slot}`)).size;
  const oorList = db.prepare(`SELECT p.code, COUNT(*) n FROM readings r JOIN points p ON p.id = r.point_id WHERE r.voided_by IS NULL AND r.out_of_range = 1 AND r.day BETWEEN ? AND ? GROUP BY p.code ORDER BY n DESC`).all(first, end);

  // Semainier (tâches cochées à la main) et contre-visites
  const tasks = db.prepare('SELECT * FROM week_tasks WHERE active = 1').all().filter((t) => !t.link || t.link === 'leaks');
  let expected = 0;
  for (const d of days) { const wd = new Date(`${d}T12:00:00`).getDay() || 7; expected += tasks.filter((t) => t.days.includes(String(wd))).length; }
  const done = db.prepare("SELECT COUNT(DISTINCT task_id || '|' || day) n FROM task_done WHERE voided_by IS NULL AND day BETWEEN ? AND ? AND task_id IN (SELECT id FROM week_tasks WHERE link = '' OR link = 'leaks')").get(first, end).n;
  const cv = db.prepare("SELECT SUM(check_ok = 1) ok, SUM(check_ok = 0) ko FROM task_done WHERE voided_by IS NULL AND check_at IS NOT NULL AND day BETWEEN ? AND ?").get(first, end);
  const missed = [];
  for (const t of tasks) {
    let exp = 0, got = 0;
    for (const d of days) {
      const wd = new Date(`${d}T12:00:00`).getDay() || 7;
      if (!t.days.includes(String(wd))) continue;
      exp++; if (db.prepare('SELECT 1 FROM task_done WHERE task_id = ? AND day = ? AND voided_by IS NULL').get(t.id, d)) got++;
    }
    if (exp && got < exp) missed.push({ label: t.label, missed: exp - got, expected: exp });
  }
  missed.sort((a, b) => b.missed - a.missed);

  // Rondes / contrôles
  const runs = db.prepare(`SELECT c.name, c.frequency, COUNT(DISTINCT r.period) n, SUM(r.nok_count) nok FROM runs r JOIN checklists c ON c.id = r.checklist_id
    WHERE substr(r.done_at,1,10) BETWEEN ? AND ? GROUP BY c.id`).all(first, end);
  const checklists = db.prepare("SELECT name, frequency FROM checklists WHERE active = 1").all();
  const rondes = checklists.map((c) => { const r = runs.find((x) => x.name === c.name); return { name: c.name, done: r?.n || 0, expected: c.frequency === 'daily' ? nDays : null, nok: r?.nok || 0 }; });

  // Fuites
  const leaksNew = db.prepare('SELECT COUNT(*) n FROM leaks WHERE substr(created_at,1,10) BETWEEN ? AND ?').get(first, end).n;
  const li = db.prepare('SELECT COUNT(*) n, SUM(important) imp, SUM(tray_emptied) tray, SUM(resolved) res FROM leak_interventions WHERE substr(at,1,10) BETWEEN ? AND ?').get(first, end);
  const checks = db.prepare('SELECT COUNT(DISTINCT substr(at,1,10)) days, SUM(wet) wet FROM leak_checks WHERE substr(at,1,10) BETWEEN ? AND ?').get(first, end);
  const topLeaks = db.prepare(`SELECT l.title, l.level, COUNT(*) n FROM leak_interventions i JOIN leaks l ON l.id = i.leak_id WHERE substr(i.at,1,10) BETWEEN ? AND ? AND l.deleted_at IS NULL GROUP BY l.id ORDER BY n DESC LIMIT 5`).all(first, end);

  // OT
  const otSent = db.prepare('SELECT COUNT(*) n FROM anomalies WHERE expansive_sent_at IS NOT NULL AND substr(expansive_sent_at,1,10) BETWEEN ? AND ?').get(first, end).n;
  const fixed = db.prepare("SELECT COUNT(*) n FROM anomalies WHERE treatment = 'fix' AND substr(created_at,1,10) BETWEEN ? AND ?").get(first, end).n;
  const ex = db.prepare("SELECT bucket, COUNT(*) n FROM expansive_wo GROUP BY bucket").all();

  return {
    month, first, end, nDays,
    temperature: { done: doneSlots, expected: nDays * slotsPerDay, rate: pct(doneSlots, nDays * slotsPerDay), out_of_range: oorList.reduce((s, x) => s + x.n, 0), by_point: oorList,
      photo_checks: photoChecks, tours_expected: toursExpected, photo_rate: pct(photoChecks, toursExpected) },
    semainier: { done, expected, rate: pct(done, expected), cv_ok: cv.ok || 0, cv_ko: cv.ko || 0, missed: missed.slice(0, 6) },
    rondes,
    fuites: { new: leaksNew, interventions: li.n || 0, important: li.imp || 0, trays: li.tray || 0, repaired: li.res || 0, control_days: checks.days || 0, wet: checks.wet || 0, top: topLeaks },
    ot: { sent: otSent, fixed_on_site: fixed, expansive: Object.fromEntries(ex.map((x) => [x.bucket, x.n])) },
    infos: db.prepare('SELECT COUNT(*) n FROM day_infos WHERE day BETWEEN ? AND ?').get(first, end).n,
    notes: db.prepare('SELECT COUNT(*) n FROM notes WHERE deleted_at IS NULL AND substr(at,1,10) BETWEEN ? AND ?').get(first, end).n,
    events: db.prepare('SELECT COUNT(*) n FROM events WHERE cancelled_at IS NULL AND start_day <= ? AND end_day >= ?').get(end, first).n,
  };
}

const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const color = (r) => (r === null ? '#555' : r >= 95 ? '#1d7a46' : r >= 80 ? '#9a5b00' : '#b42318');
const fmt = (r) => (r === null ? '—' : `${r} %`);
export function reportHtml(r) {
  const [y, m] = r.month.split('-').map(Number);
  const row = (label, val, sub = '') => `<tr><td style="padding:4px 10px 4px 0;color:#555">${label}</td><td style="padding:4px 0"><b>${val}</b> <span style="color:#777">${sub}</span></td></tr>`;
  const kpi = (label, rate, sub) => `<td style="padding:8px 12px;border:1px solid #dde3e6;border-radius:8px;text-align:center"><div style="font-size:22px;font-weight:700;color:${color(rate)}">${fmt(rate)}</div><div style="font-size:12px;color:#555">${label}</div><div style="font-size:11px;color:#888">${sub}</div></td>`;
  return `<div style="font-family:Segoe UI,Arial,sans-serif;color:#17262c;max-width:680px">
<h2 style="margin:0 0 4px">Synthèse maintenance — ${MOIS[m - 1]} ${y}</h2><p style="color:#777;margin:0 0 12px">David Lloyd Veigy · ${r.nDays} jour(s) couverts</p>
<table style="border-collapse:separate;border-spacing:6px"><tr>
${kpi('Relevés ECS', r.temperature.rate, `${r.temperature.done}/${r.temperature.expected}`)}
${kpi('Contrôles photo', r.temperature.photo_rate, `${r.temperature.photo_checks}/${r.temperature.tours_expected} tournées`)}
${kpi('Semainier', r.semainier.rate, `${r.semainier.done}/${r.semainier.expected} tâches`)}
</tr></table>
<h3 style="margin:16px 0 4px">Températures</h3><table>${row('Hors limites', r.temperature.out_of_range, r.temperature.by_point.map((p) => `${p.code} ×${p.n}`).join(', '))}</table>
<h3 style="margin:16px 0 4px">Semainier &amp; contrôles</h3><table>
${row('Contre-visites', `${r.semainier.cv_ok + r.semainier.cv_ko}`, r.semainier.cv_ko ? `dont ${r.semainier.cv_ko} non conforme(s)` : 'toutes conformes')}
${r.rondes.map((x) => row(x.name, x.expected ? `${x.done}/${x.expected}` : x.done, x.nok ? `${x.nok} NOK` : '')).join('')}
${r.semainier.missed.length ? row('Tâches les plus oubliées', '', r.semainier.missed.map((t) => `${t.label} (${t.missed}/${t.expected})`).join(' · ')) : ''}
</table>
<h3 style="margin:16px 0 4px">Fuites</h3><table>
${row('Nouvelles fuites', r.fuites.new)}${row('Interventions', r.fuites.interventions, `dont ${r.fuites.important} importante(s), ${r.fuites.trays} bac(s) vidé(s), ${r.fuites.repaired} réparation(s)`)}
${row('Contrôles visuels', `${r.fuites.control_days} jour(s)`, r.fuites.wet ? `${r.fuites.wet} plaque(s) mouillée(s) constatée(s)` : '')}
${r.fuites.top.length ? row('Fuites les plus sollicitées', '', r.fuites.top.map((l) => `${l.title} (${l.n})`).join(' · ')) : ''}
</table>
<h3 style="margin:16px 0 4px">OT</h3><table>
${row('OT envoyés à Expansive depuis l\'appli', r.ot.sent)}${row('Corrigés sur place (See it, Fix it)', r.ot.fixed_on_site)}
${r.ot.expansive.attente !== undefined ? row('Expansive aujourd\'hui', `${r.ot.expansive.attente || 0} en attente · ${r.ot.expansive['en cours'] || 0} en cours`) : ''}
</table>
<p style="color:#888;font-size:12px;margin-top:16px">Interventions prestataires : ${r.events} · Infos du jour : ${r.infos} · Transmissions : ${r.notes}</p></div>`;
}
