// Interface simplifiée (essai) : accueil = semainier du jour + alertes, menu « Plus », synthèse du mois.
import { h, api, state, isManager, isAdmin, fmtDateTime, eventsForDay, eventTime, dayKey } from './core.js';
import { viewDay } from './views-semainier.js';

export const ui2 = () => { try { return localStorage.getItem('ui2') === '1'; } catch { return false; } };
export function setUi2(on) { try { localStorage.setItem('ui2', on ? '1' : '0'); } catch { /* */ } location.hash = '#/'; location.reload(); }

// ------------------------------------------------------------------ accueil
export async function viewHome2(params) {
  const { loadNotes, unread, markRead, noteCard } = await import('./views-notes.js');
  const notes = await loadNotes();
  const toRead = unread(notes);
  const tk = dayKey(new Date());
  let staleLeaks = [], checkDays = 3, toSend = 0;
  try { const ld = await api('/api/leaks'); staleLeaks = ld.leaks.filter((l) => l.stale); checkDays = ld.rules.check_days; } catch { /* hors ligne */ }
  try { const ex = await api('/api/expansive'); toSend = (ex.local || []).filter((a) => !a.expansive_sent_at && !a.ot_number).length; } catch { /* */ }
  const pinned = notes.filter((n) => n.read_at && n.pinned_until && n.pinned_until >= tk);
  const alerts = [];
  if (toRead.length) alerts.push(h('div', { class: 'alert-item' }, h('b', {}, `📣 ${toRead.length} transmission(s) à lire`), toRead.slice(0, 3).map((n) => noteCard(n, { compact: true })),
    h('div', { class: 'row-btns' }, h('button', { class: 'btn small', onclick: async () => { await markRead(notes); location.reload(); } }, "✔ J'ai lu"), h('a', { class: 'btn small ghost', href: '#/notes' }, 'Tout voir'))));
  if (pinned.length) alerts.push(h('div', { class: 'alert-item' }, h('b', {}, '📌 À retenir'), pinned.map((n) => noteCard(n, { compact: true }))));
  if (staleLeaks.length) alerts.push(h('a', { class: 'alert-item link-item bad', href: '#/fuites' }, h('b', {}, `💧 ${staleLeaks.length} fuite(s) à risque non contrôlée(s) depuis ${checkDays} j`), h('small', {}, staleLeaks.map((l) => l.title).join(' · '))));
  if (toSend) alerts.push(h('a', { class: 'alert-item link-item', href: '#/anomalies' }, h('b', {}, `🔧 ${toSend} NOK à envoyer à Expansive`), h('small', {}, 'Créer l\'OT ou marquer « corrigé sur place »')));
  const day = await viewDay(params);
  // l'en-tête du semainier est remplacé par celui de l'accueil
  day.querySelector('.view-head')?.remove();
  day.querySelector('.tabs')?.remove();
  day.querySelector('.week-nav')?.remove();
  day.querySelector('.legend')?.remove();
  [...day.querySelectorAll('p.muted.small')].slice(0, 1).forEach((e) => e.remove());
  return h('div', { class: 'view' },
    h('div', { class: 'hello' }, h('h2', {}, `Bonjour ${state.me.name.split(' ')[0]}`), h('p', { class: 'muted cap' }, new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }))),
    alerts.length ? h('section', { class: 'card alerts' }, h('h3', {}, 'Alertes'), alerts) : null,
    day);
}

// ------------------------------------------------------------------ menu « Plus »
export async function viewPlus() {
  const unreadN = (state.notes || []).filter((n) => !n.read_at).length;
  const tile = (href, ico, label, sub, badge) => h('a', { class: 'tile', href }, h('span', { class: 'tile-ico' }, ico, badge ? h('i', {}, badge) : null), h('b', {}, label), sub ? h('small', {}, sub) : null);
  return h('div', { class: 'view narrow' },
    h('h2', {}, 'Plus'),
    h('div', { class: 'tiles' },
      tile('#/notes', '📣', 'Transmissions', 'Infos entre agents', unreadN || ''),
      tile('#/semainier/semaine', '▦', 'Semaine', 'Vue de la semaine, visas'),
      tile('#/semainier/calendrier', '📅', 'Calendrier', 'Interventions prestataires'),
      tile('#/rondes', '✅', 'Rondes', 'Tournée H&S, contrôles'),
      tile('#/historique', '📈', 'Historique', 'Courbes de température'),
      isManager() ? tile('#/pilotage/mois', '📊', 'Ce mois-ci', 'Synthèse et résultats') : null,
      isManager() ? tile('#/pilotage', '🧭', 'Pilotage', 'Contre-validation, exports') : null,
      isAdmin() ? tile('#/admin', '⚙️', 'Admin', 'Comptes, paramétrage') : null,
      tile('#/compte', '👤', 'Mon compte', state.me.name)));
}

// ------------------------------------------------------------------ synthèse du mois
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
export async function viewMonth(params) {
  const now = new Date();
  const m = /^\d{4}-\d{2}$/.test(params.get('m') || '') ? params.get('m') : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  let r;
  try { r = await api(`/api/report?month=${m}`); } catch (e) { return h('div', { class: 'view' }, h('p', { class: 'empty' }, e.status === 0 ? 'Synthèse indisponible hors connexion.' : e.message)); }
  const [y, mo] = m.split('-').map(Number);
  const prev = `${new Date(y, mo - 2, 1).getFullYear()}-${String(new Date(y, mo - 2, 1).getMonth() + 1).padStart(2, '0')}`;
  const next = `${new Date(y, mo, 1).getFullYear()}-${String(new Date(y, mo, 1).getMonth() + 1).padStart(2, '0')}`;
  const cls = (rate) => (rate === null ? '' : rate >= 95 ? 'good' : rate >= 80 ? 'warn' : 'bad');
  const kpi = (label, rate, sub, href) => h(href ? 'a' : 'div', { class: `stat ${cls(rate)}`, href }, h('b', {}, rate === null ? '—' : `${rate} %`), h('span', {}, label), h('small', { class: 'muted' }, sub));
  const num = (label, val, sub, c = '') => h('div', { class: `stat ${c}` }, h('b', {}, val), h('span', {}, label), sub ? h('small', { class: 'muted' }, sub) : null);
  const bar = (a, b) => h('div', { class: 'progress' }, h('div', { style: { width: `${b ? Math.min(100, (a / b) * 100) : 0}%` } }));
  return h('div', { class: 'view wide' },
    h('div', { class: 'view-head' }, h('h2', {}, 'Ce mois-ci'),
      h('div', { class: 'week-nav' }, h('a', { class: 'btn small ghost', href: `#/pilotage/mois?m=${prev}` }, '‹'), h('span', { class: 'cap' }, `${MOIS[mo - 1]} ${y}`),
        h('a', { class: 'btn small ghost', href: `#/pilotage/mois?m=${next}` }, '›'))),
    h('p', { class: 'muted small' }, r.nDays ? `${r.nDays} jour(s) couverts (${r.end < `${m}-28` ? "jusqu'à aujourd'hui" : 'mois complet'}).` : 'Mois à venir.'),
    h('div', { class: 'stats' },
      kpi('Relevés ECS réalisés', r.temperature.rate, `${r.temperature.done} / ${r.temperature.expected}`, '#/historique'),
      kpi('Contrôles photo', r.temperature.photo_rate, `${r.temperature.photo_checks} / ${r.temperature.tours_expected} tournées`),
      kpi('Semainier', r.semainier.rate, `${r.semainier.done} / ${r.semainier.expected} tâches`, '#/semainier/semaine'),
      num('Hors limites', r.temperature.out_of_range, r.temperature.by_point.map((p) => `${p.code}×${p.n}`).join(' ') || 'aucun', r.temperature.out_of_range ? 'bad' : 'good')),
    h('div', { class: 'grid2' },
      h('section', { class: 'card' }, h('h3', {}, 'Rondes & contrôles'),
        r.rondes.map((x) => h('div', { class: 'line' }, h('b', {}, x.name), ` — ${x.expected ? `${x.done}/${x.expected}` : `${x.done} fois`}`, x.nok ? h('span', { class: 'bad-txt' }, ` · ${x.nok} NOK`) : null, x.expected ? bar(x.done, x.expected) : null)),
        h('div', { class: 'line' }, h('b', {}, 'Contre-visites'), ` — ${r.semainier.cv_ok + r.semainier.cv_ko}`, r.semainier.cv_ko ? h('span', { class: 'bad-txt' }, ` dont ${r.semainier.cv_ko} non conforme(s)`) : r.semainier.cv_ok ? h('span', { class: 'good-txt' }, ' toutes conformes') : null)),
      h('section', { class: 'card' }, h('h3', {}, 'Tâches du semainier les plus oubliées'),
        r.semainier.missed.length ? r.semainier.missed.map((t) => h('div', { class: 'line' }, h('b', {}, t.label), ` — oubliée ${t.missed} fois sur ${t.expected}`, bar(t.expected - t.missed, t.expected)))
          : h('p', { class: 'good-txt' }, '✓ Aucune tâche oubliée.'))),
    h('div', { class: 'grid2' },
      h('section', { class: 'card' }, h('h3', {}, '💧 Fuites'),
        h('div', { class: 'stats mini' }, num('nouvelles', r.fuites.new), num('interventions', r.fuites.interventions), num('importantes', r.fuites.important, '', r.fuites.important ? 'bad' : ''), num('bacs vidés', r.fuites.trays)),
        h('p', { class: 'small' }, `Contrôles visuels : ${r.fuites.control_days} jour(s)${r.fuites.wet ? ` · ${r.fuites.wet} plaque(s) mouillée(s)` : ''} · ${r.fuites.repaired} réparation(s)`),
        r.fuites.top.length ? h('div', {}, h('small', { class: 'muted' }, 'Les plus sollicitées :'), r.fuites.top.map((l) => h('div', { class: 'line small' }, `${l.title} — ${l.n} intervention(s)`))) : null,
        h('a', { class: 'btn small ghost', href: '#/fuites' }, 'Ouvrir le registre')),
      h('section', { class: 'card' }, h('h3', {}, '🔧 OT'),
        h('div', { class: 'stats mini' }, num('envoyés à Expansive', r.ot.sent), num('corrigés sur place', r.ot.fixed_on_site),
          r.ot.expansive.attente !== undefined ? num('en attente (Expansive)', r.ot.expansive.attente || 0, `${r.ot.expansive['en cours'] || 0} en cours`) : null),
        h('p', { class: 'muted small' }, `Prestataires : ${r.events} intervention(s) · ${r.infos} info(s) du jour · ${r.notes} transmission(s)`),
        h('a', { class: 'btn small ghost', href: '#/anomalies' }, 'Voir les OT'))),
    h('div', { class: 'quick' }, h('a', { class: 'btn', href: '#/pilotage/export' }, '⬇ Carnet ECS & exports'), h('a', { class: 'btn ghost', href: '#/pilotage' }, '🧭 Pilotage du jour')),
    h('p', { class: 'muted small' }, 'Cette synthèse est aussi envoyée dans l\'e-mail du 1er du mois, avec le carnet ECS.'));
}
