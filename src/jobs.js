// Tâches automatiques : envoi mensuel du carnet ECS par e-mail, purge des photos anciennes.
import nodemailer from 'nodemailer';
import fs from 'node:fs';
import path from 'node:path';
import { db, PHOTO_DIR, audit } from './db.js';
import { buildLogbook, templates } from './logbook.js';
import { exportXlsx } from './export.js';
import { monthReport, reportHtml } from './report.js';

const meta = (k, d = '') => db.prepare('SELECT v FROM meta WHERE k = ?').get(k)?.v ?? d;
const setMeta = (k, v) => db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run(k, String(v));
const pad = (n) => String(n).padStart(2, '0');
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

export const MAIL_KEYS = ['smtp_host', 'smtp_port', 'smtp_user', 'smtp_pass', 'mail_from', 'mail_to', 'mail_monthly_logbook', 'mail_monthly_registre', 'photo_retention_days'];
export function mailSettings({ withSecret = false } = {}) {
  const s = Object.fromEntries(MAIL_KEYS.map((k) => [k, meta(k)]));
  s.photo_retention_days ||= '10';
  if (s.mail_monthly_logbook === '') s.mail_monthly_logbook = '1';
  if (!withSecret) { s.has_pass = !!s.smtp_pass; delete s.smtp_pass; }
  return s;
}
export function saveMailSettings(b) {
  for (const k of MAIL_KEYS) {
    if (!(k in b)) continue;
    if (k === 'smtp_pass' && !b[k]) continue; // champ vide = mot de passe inchangé
    setMeta(k, String(b[k] ?? '').trim().slice(0, 500));
  }
}
const recipients = () => meta('mail_to').split(/[,;\s]+/).map((x) => x.trim()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));

export async function sendMail({ subject, html, attachments = [], kind = 'manuel', ref = '', to }) {
  const s = mailSettings({ withSecret: true });
  const dest = to || recipients();
  if (!s.smtp_host || !dest.length) throw new Error('E-mail non configuré (Admin › Réglages › E-mail).');
  const port = Number(s.smtp_port || 587);
  const tr = nodemailer.createTransport({ host: s.smtp_host, port, secure: port === 465, auth: s.smtp_user ? { user: s.smtp_user, pass: s.smtp_pass } : undefined, connectionTimeout: 20000 });
  try {
    await tr.sendMail({ from: s.mail_from || s.smtp_user, to: dest.join(', '), subject, html, attachments });
    db.prepare('INSERT INTO mail_log (at, kind, ref, recipients, ok, detail) VALUES (?,?,?,?,1,?)').run(new Date().toISOString(), kind, ref, dest.join(', '), subject);
  } catch (e) {
    db.prepare('INSERT INTO mail_log (at, kind, ref, recipients, ok, detail) VALUES (?,?,?,?,0,?)').run(new Date().toISOString(), kind, ref, dest.join(', '), e.message.slice(0, 300));
    throw new Error(`Envoi impossible : ${e.message}`);
  }
}

// Carnet ECS du mois (3 feuilles A3) + éventuellement le registre complet, envoyés aux destinataires.
export async function sendMonthly(month, kind = 'carnet-mensuel') {
  const [y, m] = month.split('-').map(Number);
  const label = `${MOIS[m - 1]} ${y}`;
  const s = mailSettings();
  const attachments = [], notes = [];
  if (s.mail_monthly_logbook !== '0') {
    if (templates().includes(String(y))) { const { buf, name } = await buildLogbook(month, 'month'); attachments.push({ filename: name, content: buf }); }
    else notes.push(`⚠️ Pas de modèle de carnet ${y} déposé dans l'appli : carnet non joint.`);
  }
  if (s.mail_monthly_registre === '1') {
    const last = new Date(y, m, 0).getDate();
    attachments.push({ filename: `registre-maintenance_${month}.xlsx`, content: await exportXlsx(`${month}-01`, `${month}-${pad(last)}`) });
  }
  if (!attachments.length && !notes.length) throw new Error('Aucun document à envoyer (vérifie les options).');
  await sendMail({ kind, ref: month, attachments,
    subject: `Carnet ECS — ${label} — David Lloyd Veigy`,
    html: `<p>Bonjour,</p><p>Ci-joint les relevés de ${label} générés par l'appli maintenance, prêts à imprimer (A3 paysage). La synthèse du mois est ci-dessous.</p>${notes.map((n) => `<p>${n}</p>`).join('')}<hr>${reportHtml(monthReport(month))}<p style="color:#888">Envoi automatique — appli maintenance Veigy.</p>` });
}

// Purge des photos au-delà de la durée de conservation.
export function purgePhotos() {
  const days = Math.max(1, Number(meta('photo_retention_days', '10')) || 10);
  const limit = new Date(Date.now() - days * 86400000).toISOString().replace('T', ' ').slice(0, 19);
  const old = db.prepare('SELECT uuid FROM photos WHERE received_at < ?').all(limit);
  for (const p of old) { try { fs.unlinkSync(path.join(PHOTO_DIR, `${p.uuid}.img`)); } catch { /* déjà supprimée */ } }
  if (old.length) { db.prepare('DELETE FROM photos WHERE received_at < ?').run(limit); audit(null, 'photos purgées', { n: old.length, days }); }
  return old.length;
}

async function tick() {
  const now = new Date();
  // Le 1er du mois à partir de 6 h (rattrapage jusqu'au 3 si le serveur était arrêté)
  if (now.getDate() <= 3 && now.getHours() >= 6 && recipients().length && meta('smtp_host')) {
    const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const month = `${prev.getFullYear()}-${pad(prev.getMonth() + 1)}`;
    const done = db.prepare("SELECT 1 FROM mail_log WHERE kind = 'carnet-mensuel' AND ref = ? AND ok = 1").get(month);
    const lastTry = db.prepare("SELECT at FROM mail_log WHERE kind = 'carnet-mensuel' AND ref = ? ORDER BY id DESC LIMIT 1").get(month);
    if (!done && (!lastTry || Date.now() - new Date(lastTry.at).getTime() > 3600000)) await sendMonthly(month).catch(() => {});
  }
  const today = now.toISOString().slice(0, 10);
  if (meta('photos_purged_on') !== today && now.getHours() >= 3) { purgePhotos(); setMeta('photos_purged_on', today); }
}
setInterval(() => { tick().catch(() => {}); }, 10 * 60000).unref();
setTimeout(() => { tick().catch(() => {}); }, 30000).unref();
