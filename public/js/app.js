import { h, $, toast, api, state, on, emit, loadBootstrap, sync, refreshStatus, isManager, isAdmin, fmtTime } from './core.js';
import { kv } from './store.js';
import * as T from './views-terrain.js';
import * as P from './views-pilotage.js';
import * as S from './views-semainier.js';
import * as O from './views-ot.js';
import * as N from './views-notes.js';
import * as F from './views-fuites.js';
import * as V from './views-v2.js';

const app = $('#app');

// ------------------------------------------------------------------ connexion
function loginScreen(msg = '') {
  const login = h('input', { type: 'text', autocomplete: 'username', autocapitalize: 'none', autocorrect: 'off', placeholder: 'prenom.nom' });
  const pass = h('input', { type: 'password', autocomplete: 'current-password' });
  const err = h('p', { class: 'bad-txt' }, msg);
  const form = h('form', { class: 'card form login', onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = '';
    try { await api('/api/login', { method: 'POST', body: { login: login.value.trim(), password: pass.value } }); start(); }
    catch (x) { err.textContent = x.message; pass.value = ''; pass.focus(); }
  } },
  h('div', { class: 'brand' }, h('img', { src: '/icons/icon-192.png', alt: '' }), h('div', {}, h('h1', {}, 'Maintenance'), h('p', { class: 'muted' }, 'Relevés · rondes · anomalies'))),
  h('label', {}, 'Identifiant', login), h('label', {}, 'Mot de passe', pass), err,
  h('button', { class: 'btn big', type: 'submit' }, 'Se connecter'),
  h('p', { class: 'muted small' }, 'Pas de compte ou mot de passe oublié ? Demande à ton responsable.'));
  app.replaceChildren(h('div', { class: 'login-wrap' }, form));
  setTimeout(() => login.focus(), 50);
}
function mustChangeScreen() {
  const cur = h('input', { type: 'password', autocomplete: 'current-password' });
  const n1 = h('input', { type: 'password', autocomplete: 'new-password' });
  const n2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const err = h('p', { class: 'bad-txt' });
  app.replaceChildren(h('div', { class: 'login-wrap' }, h('form', { class: 'card form login', onsubmit: async (e) => {
    e.preventDefault();
    if (n1.value !== n2.value) { err.textContent = 'Les deux mots de passe sont différents.'; return; }
    try { await api('/api/password', { method: 'POST', body: { current: cur.value, next: n1.value } }); toast('Mot de passe enregistré', 'ok'); start(); }
    catch (x) { err.textContent = x.message; }
  } },
  h('h2', {}, `Bienvenue ${state.me.name.split(' ')[0]}`),
  h('p', {}, 'Choisis ton mot de passe personnel (8 caractères minimum).'),
  h('label', {}, 'Mot de passe provisoire', cur), h('label', {}, 'Nouveau mot de passe', n1), h('label', {}, 'Confirmer', n2), err,
  h('button', { class: 'btn big', type: 'submit' }, 'Valider'))));
}

// ------------------------------------------------------------------ coque
// Interface simplifiée (essai) : 5 onglets sur téléphone, le reste dans « Plus ».
const NAV2 = [
  ['#/', '🏠', 'Accueil', () => true],
  ['#/releves', '🌡️', 'Relevés', () => true],
  ['#/semainier/semaine', '▦', 'Semaine', () => true, 'desk'],
  ['#/fuites', '💧', 'Fuites', () => true],
  ['#/notes', '📣', 'Transmis.', () => true, 'desk'],
  ['#/anomalies', '🔧', 'OT', () => true],
  ['#/rondes', '✅', 'Rondes', () => true, 'desk'],
  ['#/pilotage/mois', '📊', 'Ce mois', isManager, 'desk'],
  ['#/pilotage', '🧭', 'Pilotage', isManager, 'desk'],
  ['#/admin', '⚙️', 'Admin', isAdmin, 'desk'],
  ['#/plus', '☰', 'Plus', () => true, 'mob'],
  ['#/compte', '👤', 'Compte', () => true, 'desk'],
];
const NAV = [
  ['#/', '🏠', 'Accueil', () => true],
  ['#/releves', '🌡️', 'Relevés', () => true],
  ['#/semainier', '📋', 'Semainier', () => true],
  ['#/fuites', '💧', 'Fuites', () => true],
  ['#/notes', '📣', 'Transmis.', () => true],
  ['#/anomalies', '🔧', 'OT', () => true],
  ['#/rondes', '✅', 'Rondes', () => true, 'desk'],
  ['#/pilotage', '📊', 'Pilotage', isManager, 'desk'],
  ['#/admin', '⚙️', 'Admin', isAdmin, 'desk'],
  ['#/compte', '👤', 'Compte', () => true],
];
function shell() {
  const syncBtn = h('button', { class: 'sync', onclick: () => sync(), 'aria-live': 'polite' });
  const updSync = () => {
    const n = state.queue.length, err = state.queue.some((q) => q.error) || state.syncError;
    syncBtn.className = `sync ${state.syncing ? 'busy' : !state.online ? 'off' : n ? 'wait' : err ? 'err' : 'ok'}`;
    syncBtn.textContent = state.syncing ? '⟳ Envoi…' : !state.online ? `Hors ligne${n ? ` · ${n} en attente` : ''}` : n ? `${n} en attente` : err ? '⚠ Erreur' : `✓ À jour${state.lastSync ? ' ' + fmtTime(state.lastSync) : ''}`;
    syncBtn.title = state.syncError || '';
  };
  on('sync', updSync); on('change', updSync); updSync();
  const nav = h('nav', { class: 'nav' }, (V.ui2() ? NAV2 : NAV).filter((n) => n[3]()).map(([href, ico, label, , cls]) => h('a', { href, 'data-href': href, class: cls || '' }, h('span', {}, ico), h('small', {}, label))));
  const badge = () => {
    const n = (state.notes || []).filter((x) => !x.read_at).length;
    for (const sel of ['a[data-href="#/notes"] span', 'a[data-href="#/plus"] span']) { const a = nav.querySelector(sel); if (a) a.dataset.badge = n ? String(n) : ''; }
  };
  on('notes', badge);
  app.replaceChildren(h('header', { class: 'top' }, h('a', { class: 'logo', href: '#/' }, h('img', { src: '/icons/icon-192.png', alt: '' }), 'Maintenance'), syncBtn), h('main', { id: 'main' }), nav);
}

// ------------------------------------------------------------------ routeur
let routeToken = 0;
async function route() {
  if (!state.me) return;
  const [path, qs] = (location.hash.slice(1) || '/').split('?');
  const params = new URLSearchParams(qs || '');
  const seg = path.split('/').filter(Boolean);
  const token = ++routeToken;
  document.querySelectorAll('.nav a').forEach((a) => {
    const href = a.dataset.href.slice(1);
    a.classList.toggle('on', href === '/' ? path === '/' : (path === href || path.startsWith(href + '/') && !document.querySelector(`.nav a[data-href="#${path}"]`)) || (href === '/releves' && path.startsWith('/historique')) || (href === '/compte' && /^\/(pilotage|admin)/.test(path) && window.innerWidth < 900) || (href === '/plus' && /^\/(notes|rondes|semainier|pilotage|admin|compte|historique)/.test(path)));
  });
  const main = $('#main');
  let view;
  try {
    const [a, b] = seg;
    if (!a) view = V.ui2() ? await V.viewHome2(params) : await T.viewHome();
    else if (a === 'plus') view = await V.viewPlus();
    else if (a === 'notes') view = await N.viewNotes();
    else if (a === 'fuites') view = await F.viewFuites(params);
    else if (a === 'releves') view = b ? await T.viewReading(b, params) : T.viewPoints(params);
    else if (a === 'historique') view = await T.viewHistory(params);
    else if (a === 'rondes') view = b ? await T.viewRun(b, params) : T.viewChecklists();
    else if (a === 'semainier') view = b === 'semaine' ? await S.viewWeekGrid(params) : b === 'calendrier' ? await S.viewCalendar(params) : await S.viewDay(params);
    else if (a === 'anomalies') view = await O.viewOT(params);
    else if (a === 'pilotage' && isManager()) view = b === 'validation' ? await P.viewValidation(params) : b === 'ronde' ? await P.viewRunDetail(seg[2]) : b === 'export' ? await P.viewExport() : b === 'mois' ? await V.viewMonth(params) : await P.viewDashboard();
    else if (a === 'admin' && isAdmin()) view = await P.viewAdmin(params);
    else if (a === 'compte') view = P.viewAccount();
    else view = h('div', { class: 'view' }, h('p', {}, 'Page introuvable. '), h('a', { href: '#/' }, 'Accueil'));
  } catch (e) {
    console.error(e);
    view = h('div', { class: 'view' }, h('p', { class: 'bad-txt' }, `Erreur : ${e.message}`));
  }
  if (token !== routeToken) return;
  const keepScroll = main.dataset.path === location.hash;
  const y = window.scrollY;
  main.replaceChildren(view);
  main.dataset.path = location.hash;
  window.scrollTo(0, keepScroll ? y : 0);
}
// Les écrans « liste » se mettent à jour quand une synchro aboutit ; pas les formulaires en cours de saisie.
const LIVE = /^#?\/?(releves|rondes|semainier|anomalies|notes)?\/?(\?.*)?$/;
on('route', route);
on('change', () => { if (LIVE.test(location.hash || '#/') && !document.activeElement?.matches('input,textarea,select')) route(); });
on('auth', () => loginScreen('Session expirée, reconnecte-toi.'));
on('config', async () => { try { await loadBootstrap(); } catch { /* */ } });

// ------------------------------------------------------------------ démarrage
async function start() {
  try { await loadBootstrap(); }
  catch (e) { if (e.status === 401 || e.status === 403 || !state.me) return loginScreen(e.status === 0 ? 'Pas de connexion : la première connexion doit se faire avec du réseau.' : ''); }
  if (state.me.must_change) return mustChangeScreen();
  shell();
  route();
  sync();
  N.loadNotes().then(() => emit('notes')).catch(() => {});
}
window.addEventListener('hashchange', route);
window.addEventListener('online', () => { state.online = true; sync(); });
window.addEventListener('offline', () => { state.online = false; emit('sync'); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.me) { sync(); } });
setInterval(() => { if (state.me && document.visibilityState === 'visible') state.queue.length ? sync() : refreshStatus(); }, 60000);
// À minuit, l'écran d'accueil doit repasser sur la nouvelle journée.
let lastDay = new Date().getDate();
setInterval(() => { const d = new Date().getDate(); if (d !== lastDay) { lastDay = d; emit('change'); } }, 30000);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').then((reg) => {
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) {
          const b = h('button', { class: 'update-banner', onclick: () => location.reload() }, 'Nouvelle version disponible — toucher pour mettre à jour');
          document.body.append(b);
        }
      });
    });
  }).catch(() => {});
}
start();
