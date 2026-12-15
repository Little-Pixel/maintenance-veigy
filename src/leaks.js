// Registre des fuites : positions sur les plans, interventions, qualification « à risque ».
import fs from 'node:fs';
import path from 'node:path';
import { db, DATA_DIR } from './db.js';

export const PLAN_DIR = path.join(DATA_DIR, 'plans');
fs.mkdirSync(PLAN_DIR, { recursive: true });
export const PLAN_NAMES = ['rdc', 'etage', 'axo'];
const meta = (k, d) => db.prepare('SELECT v FROM meta WHERE k = ?').get(k)?.v ?? d;

export function riskRules() {
  return { count: Number(meta('leak_risk_count', '3')) || 3, days: Number(meta('leak_risk_days', '30')) || 30, important: Number(meta('leak_risk_important', '2')) || 2 };
}
export function plans() { return PLAN_NAMES.filter((n) => fs.existsSync(path.join(PLAN_DIR, `${n}.img`))); }

export function list({ withDeleted = false } = {}) {
  const r = riskRules();
  const since = new Date(Date.now() - r.days * 86400000).toISOString();
  const leaks = db.prepare(`SELECT l.*, u.name created_name, u.initials FROM leaks l JOIN users u ON u.id = l.created_by ${withDeleted ? '' : 'WHERE l.deleted_at IS NULL'} ORDER BY l.created_at DESC`).all();
  const stats = db.prepare(`SELECT leak_id, COUNT(*) n, SUM(important) imp, SUM(CASE WHEN at >= ? THEN 1 ELSE 0 END) n_recent, SUM(CASE WHEN at >= ? THEN important ELSE 0 END) imp_recent, SUM(CASE WHEN at >= ? THEN tray_emptied ELSE 0 END) tray_recent, MAX(at) last_at
    FROM leak_interventions GROUP BY leak_id`).all(since, since, since);
  const last = db.prepare(`SELECT i.leak_id, i.resolved, i.at, u.initials FROM leak_interventions i JOIN users u ON u.id = i.user_id
    WHERE i.id IN (SELECT MAX(id) FROM leak_interventions GROUP BY leak_id)`).all();
  const S = new Map(stats.map((s) => [s.leak_id, s])), L = new Map(last.map((x) => [x.leak_id, x]));
  for (const l of leaks) {
    const s = S.get(l.id) || { n: 0, imp: 0, n_recent: 0, imp_recent: 0, tray_recent: 0, last_at: null };
    const lt = L.get(l.id);
    Object.assign(l, { n: s.n, imp: s.imp, n_recent: s.n_recent, imp_recent: s.imp_recent, tray_recent: s.tray_recent || 0, last_at: s.last_at, last_initials: lt?.initials || '',
      resolved: lt ? !!lt.resolved : false, risk: s.n_recent >= r.count || s.imp_recent >= r.important });
  }
  return { leaks, rules: r };
}
export function detail(id) {
  const l = db.prepare('SELECT l.*, u.name created_name FROM leaks l JOIN users u ON u.id = l.created_by WHERE l.id = ?').get(id);
  if (!l) return null;
  l.interventions = db.prepare('SELECT i.*, u.name user_name, u.initials FROM leak_interventions i JOIN users u ON u.id = i.user_id WHERE i.leak_id = ? ORDER BY i.at DESC').all(id);
  return l;
}
