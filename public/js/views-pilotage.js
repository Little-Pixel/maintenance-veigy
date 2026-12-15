import { h, toast, modal, api, state, emit, fmtTime, fmtDate, fmtDateTime, fmtNum, parseNum, limitsText, isAdmin, isManager, sync, SECTIONS, CATEGORIES, taskNotes } from './core.js';
import { clearAll } from './store.js';
import { FREQ_LABEL, DAYS, dayKey, addDays, SLOTS, pointSlots } from './period.js';
import { photoImg } from './views-terrain.js';
import { ui2, setUi2 } from './views-v2.js';

const go = (hash) => { location.hash = hash; };
const offline = (e, back = '#/') => h('div', { class: 'view' }, h('a', { class: 'back', href: back }, '‹ Retour'), h('p', { class: 'empty' }, e.status === 0 ? 'Cet écran nécessite une connexion.' : e.message));

// ------------------------------------------------------------------ tableau de bord
export async function viewDashboard() {
  let d;
  try { d = await api('/api/dashboard'); } catch (e) { return offline(e); }
  const cur = d.weeks[d.weeks.length - 1];
  const rate = (w) => (w.expected ? Math.round((w.done / w.expected) * 100) : 100);
  const openA = d.anomalies.reduce((s, a) => s + a.n, 0);
  const urgent = d.anomalies.filter((a) => ['urgente', 'haute'].includes(a.priority)).reduce((s, a) => s + a.n, 0);
  const max = Math.max(1, ...d.weeks.map((w) => w.expected));
  // Points quotidiens non relevés aujourd'hui
  const todayIds = new Set(d.status.readings.filter((r) => r.day === d.status.day).map((r) => r.point_id));
  const missing = d.points.filter((p) => p.frequency === 'daily' && !todayIds.has(p.id));
  return h('div', { class: 'view wide' },
    h('div', { class: 'view-head' }, h('h2', {}, 'Pilotage'), h('a', { class: 'btn small', href: '#/pilotage/mois' }, '📊 Synthèse du mois')),
    h('div', { class: 'stats' },
      h('div', { class: `stat ${rate(cur) < 80 ? 'bad' : 'good'}` }, h('b', {}, `${rate(cur)} %`), h('span', {}, 'réalisé cette semaine')),
      d.expansive?.connected ? h('a', { class: `stat ${d.expansive.attente ? 'warn' : 'good'}`, href: '#/anomalies' }, h('b', {}, d.expansive.attente), h('span', {}, `OT en attente · ${d.expansive.en_cours} en cours`))
        : h('a', { class: 'stat warn', href: '#/anomalies' }, h('b', {}, '—'), h('span', {}, 'Expansive non connecté')),
      d.expansive?.to_send ? h('a', { class: 'stat bad', href: '#/anomalies' }, h('b', {}, d.expansive.to_send), h('span', {}, 'NOK à envoyer à Expansive')) : null,
      h('a', { class: `stat ${d.pending ? 'warn' : 'good'}`, href: '#/pilotage/validation' }, h('b', {}, d.pending), h('span', {}, 'rondes à contre-valider')),
      h('div', { class: `stat ${d.oor.length ? 'bad' : 'good'}` }, h('b', {}, d.oor.length), h('span', {}, 'hors limites (7 j)'))),
    h('div', { class: 'grid2' },
      h('section', { class: 'card' }, h('h3', {}, 'Taux de réalisation par semaine'),
        h('div', { class: 'bars' }, d.weeks.map((w) => h('div', { class: 'bar-col', title: `${w.done}/${w.expected}` },
          h('div', { class: 'bar-track' }, h('div', { class: `bar ${rate(w) < 80 ? 'bad' : ''}`, style: { height: `${(w.done / max) * 100}%` } })),
          h('b', {}, `${rate(w)} %`), h('small', {}, `S${w.week.slice(-2)}`)))),
        h('small', { class: 'muted' }, 'Relevés et rondes quotidiens / hebdomadaires réalisés ÷ attendus (semaine en cours : jusqu\'à aujourd\'hui).')),
      h('section', { class: 'card' }, h('h3', {}, "Relevés quotidiens manquants aujourd'hui"),
        missing.length ? missing.map((p) => h('div', { class: 'line' }, h('b', {}, p.code), ' ', p.label, h('small', { class: 'muted' }, ` · ${p.zone}`)))
          : h('p', { class: 'good-txt' }, '✓ Tous les points quotidiens sont relevés.'))),
    h('div', { class: 'grid2' },
      h('section', { class: 'card' }, h('h3', {}, 'Hors limites (7 derniers jours)'),
        d.oor.length ? d.oor.map((r) => h('div', { class: 'line' }, h('b', { class: 'bad-txt' }, `${fmtNum(r.value)} °C`), ` ${r.code} ${r.label} · ${fmtDateTime(r.taken_at)} · ${r.initials}`))
          : h('p', { class: 'good-txt' }, '✓ Aucun.')),
      h('section', { class: 'card' }, h('h3', {}, 'OT Expansive les plus anciens'),
        !d.expansive?.connected ? h('p', { class: 'muted' }, 'Expansive non connecté.')
          : d.expansive.oldest.length ? d.expansive.oldest.map((w) => h('a', { class: 'line', href: `${d.expansive.origin}/work-order/${w.id}`, target: '_blank', rel: 'noopener' },
            h('b', {}, w.ref), ` ${w.summary} · ${w.state} · ${Math.floor((Date.now() - new Date(w.created_at)) / 86400000)} j`))
            : h('p', { class: 'good-txt' }, '✓ Aucun OT ouvert.'))),
    h('div', { class: 'quick' },
      h('a', { class: 'btn', href: '#/pilotage/validation' }, '✔ Contre-validation'),
      h('a', { class: 'btn ghost', href: '#/pilotage/export' }, '⬇ Export Excel'),
      h('a', { class: 'btn ghost', href: '#/historique' }, '📈 Historique températures')));
}

// ------------------------------------------------------------------ contre-validation
export async function viewValidation(params) {
  const all = params.get('tout') === '1';
  let runs;
  try { runs = await api(`/api/runs?from=${dayKey(addDays(new Date(), -60))}${all ? '' : '&pending=1'}`); } catch (e) { return offline(e, '#/pilotage'); }
  const clean = runs.filter((r) => !r.validated_at && !r.nok_count);
  return h('div', { class: 'view' },
    h('a', { class: 'back', href: '#/pilotage' }, '‹ Pilotage'),
    h('div', { class: 'view-head' }, h('h2', {}, 'Contre-validation des rondes'),
      clean.length ? h('button', { class: 'btn small', onclick: async () => {
        if (!(await modal('Validation groupée', h('p', {}, `Valider les ${clean.length} rondes sans non-conformité ?`), [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Valider', value: true }]))) return;
        try { const r = await api('/api/runs/validate-many', { method: 'POST', body: { ids: clean.map((x) => x.id) } }); toast(`${r.validated} ronde(s) validée(s)`, 'ok'); emit('route'); } catch (e) { toast(e.message, 'err'); }
      } }, `Valider les ${clean.length} sans NOK`) : null),
    h('div', { class: 'tabs' }, h('a', { class: all ? '' : 'on', href: '#/pilotage/validation' }, 'À valider'), h('a', { class: all ? 'on' : '', href: '#/pilotage/validation?tout=1' }, 'Toutes (60 j)')),
    runs.length ? runs.map((r) => h('a', { class: `anom ${r.nok_count ? 'prio-haute' : ''} ${r.validated_at ? 'closed' : ''}`, href: `#/pilotage/ronde/${r.id}` },
      h('div', {}, r.nok_count ? h('span', { class: 'prio haute' }, `${r.nok_count} NOK`) : h('span', { class: 'badge done' }, 'OK'), ' ', h('b', {}, r.checklist)),
      h('small', {}, `${fmtDateTime(r.done_at)} · ${r.user_name}${r.validated_at ? ` · validée par ${r.validated_name}` : ''}`)))
      : h('p', { class: 'empty' }, 'Rien à valider 👍'));
}
export async function viewRunDetail(id) {
  let r;
  try { r = await api(`/api/runs/${id}`); } catch (e) { return offline(e, '#/pilotage/validation'); }
  const comment = h('textarea', { rows: 2, placeholder: 'Commentaire de validation (facultatif)' });
  const label = { ok: 'OK', nok: 'NOK', na: 'N.A.', value: '' };
  let sec = null;
  return h('div', { class: 'view narrow' },
    h('a', { class: 'back', href: '#/pilotage/validation' }, '‹ Contre-validation'),
    h('h2', {}, r.checklist),
    h('p', { class: 'muted' }, `${fmtDateTime(r.done_at)} · ${r.user_name} · période ${r.period}${r.started_at ? ` · durée ${Math.max(1, Math.round((new Date(r.done_at) - new Date(r.started_at)) / 60000))} min` : ''}`),
    h('div', { class: 'card' }, r.answers.map((a) => {
      const head = a.section !== sec ? (sec = a.section, h('h3', {}, a.section)) : null;
      return [head, h('div', { class: `answer ${a.status}` },
        h('span', {}, a.label),
        h('b', {}, a.status === 'value' || (a.type === 'number' && a.value) ? `${fmtNum(a.value)} ${a.unit}` : label[a.status], a.type === 'number' && a.status === 'nok' ? ' ⚠️' : ''),
        a.comment ? h('small', { class: 'pre' }, a.comment) : null, photoImg(a.photo))];
    })),
    r.comment ? h('p', { class: 'notice pre' }, r.comment) : null,
    r.validated_at ? h('div', { class: 'notice good' }, `Validée par ${r.validated_name} le ${fmtDateTime(r.validated_at)}`, r.validation_comment ? h('p', {}, r.validation_comment) : null)
      : h('div', { class: 'card form' }, comment, h('button', { class: 'btn big', onclick: async () => {
        try { await api(`/api/runs/${r.id}/validate`, { method: 'POST', body: { comment: comment.value } }); toast('Ronde validée', 'ok'); go('#/pilotage/validation'); } catch (e) { toast(e.message, 'err'); }
      } }, 'Contre-valider')));
}

// ------------------------------------------------------------------ export
export async function viewExport() {
  let years = [];
  try { years = (await api('/api/logbook/templates')).years; } catch { /* hors ligne */ }
  const now = new Date();
  const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const monthIn = h('input', { type: 'month', value: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}` });
  const logbook = h('div', { class: 'card form' }, h('h3', {}, 'Carnet ECS du club (à imprimer)'),
    years.length ? [
      h('p', { class: 'muted small' }, `Ton modèle « LOGBOOK A3 » rempli avec les relevés : températures P1–P13 par créneau, initiales, purges, pression, compteur, observations (hors limites en rouge). Modèle(s) disponible(s) : ${years.join(', ')}.`),
      h('div', { class: 'row-btns' },
        h('button', { class: 'btn ghost small', onclick: () => { monthIn.value = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`; } }, 'Mois dernier'),
        h('button', { class: 'btn ghost small', onclick: () => { monthIn.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`; } }, 'Ce mois')),
      h('label', {}, 'Mois', monthIn),
      h('div', { class: 'row-btns' },
        h('button', { class: 'btn', onclick: () => { location.href = `/api/export/logbook?month=${monthIn.value}`; } }, '⬇ Carnet du mois (3 pages A3)'),
        h('button', { class: 'btn ghost', onclick: () => { location.href = `/api/export/logbook?month=${monthIn.value}&scope=year`; } }, "⬇ Carnet de l'année"))]
      : h('p', { class: 'muted' }, isAdmin() ? 'Dépose d\'abord ton modèle Excel du carnet dans Admin › Réglages.' : 'Le modèle du carnet n\'a pas encore été déposé par un administrateur.'));
  return renderExport(logbook);
}
function renderExport(logbook) {
  const from = h('input', { type: 'date', value: dayKey(new Date(new Date().getFullYear(), new Date().getMonth(), 1)) });
  const to = h('input', { type: 'date', value: dayKey() });
  const preset = (a, b) => { from.value = dayKey(a); to.value = dayKey(b); };
  const n = new Date();
  return h('div', { class: 'view narrow' },
    h('a', { class: 'back', href: '#/pilotage' }, '‹ Pilotage'),
    h('h2', {}, 'Exports'),
    logbook,
    h('div', { class: 'card form' }, h('h3', {}, 'Registre complet (analyse)'),
      h('div', { class: 'row-btns' },
        h('button', { class: 'btn ghost small', onclick: () => preset(new Date(n.getFullYear(), n.getMonth(), 1), n) }, 'Ce mois'),
        h('button', { class: 'btn ghost small', onclick: () => preset(new Date(n.getFullYear(), n.getMonth() - 1, 1), new Date(n.getFullYear(), n.getMonth(), 0)) }, 'Mois dernier'),
        h('button', { class: 'btn ghost small', onclick: () => preset(new Date(n.getFullYear(), 0, 1), n) }, 'Depuis janvier')),
      h('label', {}, 'Du', from), h('label', {}, 'Au', to),
      h('p', { class: 'muted small' }, 'Le classeur contient : registre des températures (jours × points, hors limites en rouge), relevés détaillés, rondes, détail des rondes, anomalies.'),
      h('button', { class: 'btn big', onclick: () => { location.href = `/api/export?from=${from.value}&to=${to.value}`; } }, '⬇ Télécharger le registre (.xlsx)')));
}

// ------------------------------------------------------------------ admin
export async function viewAdmin(params) {
  const tab = params.get('t') || 'comptes';
  const tabs = h('div', { class: 'tabs' }, [['comptes', 'Comptes'], ['points', 'Points de relevé'], ['listes', 'Rondes / listes'], ['semainier', 'Semainier'], ['reglages', 'Réglages'], ['journal', 'Journal']]
    .map(([k, l]) => h('a', { class: tab === k ? 'on' : '', href: `#/admin?t=${k}` }, l)));
  let body;
  try {
    body = tab === 'comptes' ? await adminUsers() : tab === 'points' ? await adminPoints() : tab === 'listes' ? await adminLists(params)
      : tab === 'semainier' ? await adminWeekTasks() : tab === 'reglages' ? await adminSettings() : await adminAudit();
  } catch (e) { return offline(e); }
  return h('div', { class: 'view wide' }, h('h2', {}, 'Administration'), tabs, body);
}
const ROLE = { tech: 'Technicien', manager: 'Manager', admin: 'Administrateur' };
function showTemp(login, pw) {
  return modal('Mot de passe provisoire', h('div', {},
    h('p', {}, `Identifiant : `, h('b', {}, login)),
    h('p', {}, 'Mot de passe provisoire : ', h('code', { class: 'big-code' }, pw)),
    h('p', { class: 'muted small' }, "À transmettre à la personne. Il ne sera plus affiché ; elle devra choisir son propre mot de passe à la première connexion.")),
  [{ label: 'Copier', class: 'ghost', onclick: async () => { try { await navigator.clipboard.writeText(pw); toast('Copié', 'ok'); } catch { /* */ } return false; } }, { label: 'OK', value: true }]);
}
async function adminUsers() {
  const users = await api('/api/admin/users');
  const login = h('input', { type: 'text', placeholder: 'prenom.nom', autocapitalize: 'none' });
  const name = h('input', { type: 'text', placeholder: 'Prénom Nom' });
  const ini = h('input', { type: 'text', placeholder: 'PN', maxlength: 4, style: { width: '5em' } });
  const role = h('select', {}, Object.entries(ROLE).map(([k, l]) => h('option', { value: k }, l)));
  name.addEventListener('input', () => { if (!ini.dataset.touched) ini.value = name.value.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 3).toUpperCase(); if (!login.dataset.touched) login.value = name.value.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, '.').replace(/[^a-z0-9._-]/g, ''); });
  ini.addEventListener('input', () => { ini.dataset.touched = 1; }); login.addEventListener('input', () => { login.dataset.touched = 1; });
  return h('div', {},
    h('section', { class: 'card form inline' }, h('h3', {}, 'Nouveau compte'),
      h('div', { class: 'row' }, name, ini, login, role,
        h('button', { class: 'btn', onclick: async () => {
          try { const r = await api('/api/admin/users', { method: 'POST', body: { login: login.value, name: name.value, initials: ini.value, role: role.value } }); await showTemp(login.value.toLowerCase(), r.temp_password); emit('route'); }
          catch (e) { toast(e.message, 'err'); }
        } }, 'Créer'))),
    h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, ['Nom', 'Init.', 'Identifiant', 'Rôle', 'Dernière connexion', ''].map((t) => h('th', {}, t)))),
      h('tbody', {}, users.map((u) => {
        const sel = h('select', { onchange: async () => { try { await api(`/api/admin/users/${u.id}`, { method: 'PUT', body: { role: sel.value } }); toast('Rôle modifié', 'ok'); } catch (e) { toast(e.message, 'err'); sel.value = u.role; } } },
          Object.entries(ROLE).map(([k, l]) => h('option', { value: k, selected: k === u.role }, l)));
        return h('tr', { class: u.active ? '' : 'voided' },
          h('td', {}, u.name, u.must_change && u.active ? h('small', { class: 'muted' }, ' (1re connexion en attente)') : null), h('td', {}, u.initials), h('td', {}, u.login),
          h('td', {}, u.active ? sel : ROLE[u.role]), h('td', {}, u.last_login ? fmtDateTime(u.last_login) : '—'),
          h('td', { class: 'actions' },
            h('button', { class: 'link', onclick: async () => {
              const n = h('input', { type: 'text', value: u.name }), i = h('input', { type: 'text', value: u.initials, maxlength: 4 }), lg = h('input', { type: 'text', value: u.login, autocapitalize: 'none' });
              const ok = await modal(`Modifier ${u.login}`, h('div', { class: 'form' }, h('label', {}, 'Prénom Nom', n), h('label', {}, 'Initiales', i), h('label', {}, 'Identifiant de connexion', lg),
                h('p', { class: 'muted small' }, "Le mot de passe ne change pas. Les saisies déjà faites afficheront le nouveau nom.")),
              [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Enregistrer', onclick: async () => {
                if (!n.value.trim() || !i.value.trim()) { toast('Nom et initiales obligatoires', 'err'); return false; }
                try { await api(`/api/admin/users/${u.id}`, { method: 'PUT', body: { name: n.value.trim(), initials: i.value.trim(), login: lg.value.trim() } }); return true; } catch (e) { toast(e.message, 'err'); return false; }
              } }]);
              if (ok) { toast('Compte modifié', 'ok'); if (u.id === state.me.id) emit('config'); emit('route'); }
            } }, 'Modifier'),
            u.active ? h('button', { class: 'link', onclick: async () => {
              if (!(await modal('Réinitialiser', h('p', {}, `Générer un nouveau mot de passe provisoire pour ${u.name} ? Ses appareils seront déconnectés.`), [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Réinitialiser', value: true }]))) return;
              try { const r = await api(`/api/admin/users/${u.id}/reset`, { method: 'POST', body: {} }); await showTemp(u.login, r.temp_password); emit('route'); } catch (e) { toast(e.message, 'err'); }
            } }, 'Mot de passe') : null,
            h('button', { class: 'link', onclick: async () => {
              try { await api(`/api/admin/users/${u.id}`, { method: 'PUT', body: { active: !u.active } }); emit('route'); } catch (e) { toast(e.message, 'err'); }
            } }, u.active ? 'Désactiver' : 'Réactiver')));
      }))),
    h('p', { class: 'muted small' }, 'Technicien : saisies et anomalies. Manager : + pilotage, contre-validation, exports, annulation de relevés. Administrateur : + comptes et paramétrage.'));
}

function freqFields(o) {
  const freq = h('select', {}, Object.entries(FREQ_LABEL).map(([k, l]) => h('option', { value: k, selected: o.frequency === k }, l)));
  const day = h('select', {});
  const fill = () => {
    const f = freq.value;
    day.replaceChildren(...(f === 'weekly' ? DAYS.map((d, i) => h('option', { value: i + 1, selected: o.due_day === i + 1 }, d))
      : f === 'monthly' ? [...Array(31)].map((_, i) => h('option', { value: i + 1, selected: o.due_day === i + 1 }, `le ${i + 1}`)) : [h('option', { value: 1 }, '—')]));
    day.disabled = f === 'daily';
  };
  freq.addEventListener('change', fill); fill();
  return { freq, day };
}
async function adminPoints() {
  const { points } = await api('/api/admin/config');
  const edit = async (p = { frequency: 'daily', due_day: 1, active: 1, kind: 'ECS', min: null, max: null }) => {
    const f = {
      code: h('input', { value: p.code || '', placeholder: 'P1', maxlength: 12 }), label: h('input', { value: p.label || '', placeholder: 'Douche vestiaire femmes' }),
      zone: h('input', { value: p.zone || '', placeholder: 'Vestiaires' }), kind: h('input', { value: p.kind || '', list: 'kinds' }),
      min: h('input', { value: fmtNum(p.min), inputmode: 'decimal', placeholder: 'aucun' }), max: h('input', { value: fmtNum(p.max), inputmode: 'decimal', placeholder: 'aucun' }),
      instruction: h('textarea', { rows: 2, value: p.instruction || '', placeholder: 'Laisser couler 1 minute avant la mesure.' }),
      sort: h('input', { type: 'number', value: p.sort ?? points.length + 1, style: { width: '5em' } }), active: h('input', { type: 'checkbox', checked: p.active !== 0 }),
    };
    const { freq, day } = freqFields(p);
    const slotBoxes = Object.entries(SLOTS).map(([k, v]) => h('label', { class: 'check' }, h('input', { type: 'checkbox', value: k, checked: pointSlots(p).includes(k) }), ` ${v.label}`));
    const slotWrap = h('div', { class: 'label' }, 'Relevés par jour (laisser vide pour 1 seul relevé)', h('div', { class: 'row' }, slotBoxes));
    const syncSlots = () => { slotWrap.style.display = freq.value === 'daily' ? '' : 'none'; };
    freq.addEventListener('change', syncSlots); syncSlots();
    const kinds = h('datalist', { id: 'kinds' }, ['ECS départ', 'ECS retour', "Point d'usage", 'Eau froide', 'Chambre froide', 'Réfrigérateur', 'Air', 'Autre'].map((k) => h('option', { value: k })));
    await modal(p.id ? `Modifier ${p.code}` : 'Nouveau point', h('div', { class: 'form' },
      h('div', { class: 'row' }, h('label', {}, 'Code', f.code), h('label', { class: 'grow' }, 'Libellé', f.label)),
      h('div', { class: 'row' }, h('label', { class: 'grow' }, 'Zone', f.zone), h('label', { class: 'grow' }, 'Type', f.kind, kinds)),
      h('div', { class: 'row' }, h('label', {}, 'Minimum °C', f.min), h('label', {}, 'Maximum °C', f.max)),
      h('div', { class: 'row' }, h('label', {}, 'Fréquence', freq), h('label', {}, 'Jour prévu', day), h('label', {}, 'Ordre', f.sort)),
      slotWrap,
      h('label', {}, 'Consigne affichée au technicien', f.instruction),
      h('label', { class: 'check' }, f.active, ' Actif')),
    [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Enregistrer', onclick: async () => {
      try {
        await api('/api/admin/points', { method: 'POST', body: { id: p.id, code: f.code.value, label: f.label.value, zone: f.zone.value, kind: f.kind.value, min: parseNum(f.min.value), max: parseNum(f.max.value),
          frequency: freq.value, due_day: Number(day.value), instruction: f.instruction.value, sort: Number(f.sort.value), active: f.active.checked,
          slots: slotBoxes.map((l) => l.firstChild).filter((c) => c.checked).map((c) => c.value) } });
        toast('Point enregistré', 'ok'); emit('route'); emit('config'); return true;
      } catch (e) { toast(e.message, 'err'); return false; }
    } }]);
  };
  return h('div', {},
    h('div', { class: 'view-head' }, h('p', { class: 'muted' }, 'Un point désactivé disparaît des tournées mais garde son historique.'), h('button', { class: 'btn small', onclick: () => edit() }, '+ Nouveau point')),
    h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, ['Code', 'Libellé', 'Zone', 'Seuils', 'Fréquence', ''].map((t) => h('th', {}, t)))),
      h('tbody', {}, points.map((p) => h('tr', { class: p.active ? '' : 'voided' },
        h('td', {}, h('b', {}, p.code)), h('td', {}, p.label), h('td', {}, p.zone), h('td', {}, limitsText(p)),
        h('td', {}, FREQ_LABEL[p.frequency], p.frequency === 'weekly' ? ` (${DAYS[p.due_day - 1]})` : p.frequency === 'monthly' ? ` (le ${p.due_day})` : '',
          pointSlots(p).length ? ` · ${pointSlots(p).map((x) => SLOTS[x].label.toLowerCase()).join(', ')}` : ''),
        h('td', {}, h('button', { class: 'link', onclick: () => edit(p) }, 'Modifier')))))));
}

async function adminLists(params) {
  const { checklists } = await api('/api/admin/config');
  const id = params.get('id');
  if (id) return listEditor(id === 'new' ? { name: '', description: '', frequency: 'daily', due_day: 1, active: 1, items: [] } : checklists.find((c) => c.id === Number(id)));
  return h('div', {},
    h('div', { class: 'view-head' }, h('p', { class: 'muted' }, 'Ronde H&S, semainier, contrôles mensuels… chaque liste a sa fréquence.'), h('a', { class: 'btn small', href: '#/admin?t=listes&id=new' }, '+ Nouvelle liste')),
    h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, ['Liste', 'Fréquence', 'Points', ''].map((t) => h('th', {}, t)))),
      h('tbody', {}, checklists.map((c) => h('tr', { class: c.active ? '' : 'voided' },
        h('td', {}, h('b', {}, c.name), c.description ? h('small', { class: 'muted' }, h('br'), c.description) : null),
        h('td', {}, FREQ_LABEL[c.frequency], c.frequency === 'weekly' ? ` (${DAYS[c.due_day - 1]})` : c.frequency === 'monthly' ? ` (le ${c.due_day})` : ''),
        h('td', {}, c.items.filter((i) => i.active).length),
        h('td', {}, h('a', { class: 'link', href: `#/admin?t=listes&id=${c.id}` }, 'Modifier')))))));
}
function listEditor(c) {
  if (!c) return h('p', {}, 'Liste introuvable.');
  const items = c.items.filter((i) => i.active).map((i) => ({ ...i }));
  const name = h('input', { value: c.name, placeholder: "Ronde H&S d'ouverture" });
  const desc = h('input', { value: c.description, placeholder: 'Consigne générale (facultatif)' });
  const active = h('input', { type: 'checkbox', checked: c.active !== 0 });
  const { freq, day } = freqFields(c);
  const tourSel = h('select', {}, [['', 'Non (liste séparée dans Rondes)'], ...Object.entries(SLOTS).map(([k, v]) => [k, `Oui, tournée du ${v.label.toLowerCase()}`])].map(([v, l]) => h('option', { value: v, selected: (c.tour_slot || '') === v }, l)));
  const list = h('div', { class: 'items-editor' });
  const render = () => list.replaceChildren(...items.map((it, k) => {
    const inp = (key, attrs = {}) => h('input', { value: key === 'min' || key === 'max' ? fmtNum(it[key]) : it[key] ?? '', oninput: (e) => { it[key] = key === 'min' || key === 'max' ? parseNum(e.target.value) : e.target.value; }, ...attrs });
    const type = h('select', { onchange: (e) => { it.type = e.target.value; render(); } }, [['check', 'OK / NOK / N.A.'], ['number', 'Valeur chiffrée'], ['text', 'Texte libre']].map(([v, l]) => h('option', { value: v, selected: it.type === v }, l)));
    return h('div', { class: 'item-row' },
      h('div', { class: 'row' }, inp('section', { placeholder: 'Section', class: 'sec' }), inp('label', { placeholder: 'Point de contrôle', class: 'grow' }), type),
      it.type === 'number' ? h('div', { class: 'row' }, inp('unit', { placeholder: 'Unité', style: { width: '6em' } }), inp('min', { placeholder: 'Min', inputmode: 'decimal', style: { width: '6em' } }), inp('max', { placeholder: 'Max', inputmode: 'decimal', style: { width: '6em' } })) : null,
      h('div', { class: 'row' }, inp('help', { placeholder: 'Aide (facultatif)', class: 'grow' }),
        h('button', { class: 'icon-btn', title: 'Monter', disabled: k === 0, onclick: () => { [items[k - 1], items[k]] = [items[k], items[k - 1]]; render(); } }, '↑'),
        h('button', { class: 'icon-btn', title: 'Descendre', disabled: k === items.length - 1, onclick: () => { [items[k + 1], items[k]] = [items[k], items[k + 1]]; render(); } }, '↓'),
        h('button', { class: 'icon-btn danger', title: 'Supprimer', onclick: () => { items.splice(k, 1); render(); } }, '🗑')));
  }));
  render();
  return h('div', {},
    h('a', { class: 'back', href: '#/admin?t=listes' }, '‹ Listes'),
    h('div', { class: 'card form' },
      h('div', { class: 'row' }, h('label', { class: 'grow' }, 'Nom', name), h('label', {}, 'Fréquence', freq), h('label', {}, 'Jour prévu', day)),
      h('label', {}, 'Description', desc),
      h('label', {}, 'Intégrée à la tournée de relevés', tourSel),
      h('label', { class: 'check' }, active, ' Active')),
    h('h3', {}, 'Points de contrôle'), list,
    h('button', { class: 'btn ghost', onclick: () => { const last = items[items.length - 1]; items.push({ section: last?.section || '', label: '', type: 'check', unit: '', help: '', min: null, max: null }); render(); list.lastChild?.querySelector('.grow')?.focus(); } }, '+ Ajouter un point'),
    h('div', { class: 'quick' }, h('button', { class: 'btn big', onclick: async () => {
      try {
        await api('/api/admin/checklists', { method: 'POST', body: { id: c.id, name: name.value, description: desc.value, frequency: freq.value, due_day: Number(day.value), active: active.checked, tour_slot: tourSel.value, items } });
        toast('Liste enregistrée', 'ok'); emit('config'); go('#/admin?t=listes');
      } catch (e) { toast(e.message, 'err'); }
    } }, 'Enregistrer la liste')),
    h('p', { class: 'muted small' }, 'Supprimer un point déjà utilisé le retire des prochaines rondes sans effacer l\'historique.'));
}
async function adminWeekTasks() {
  const { weekTasks, checklists } = await api('/api/admin/config');
  const linkOpts = [['', 'Aucun (case à cocher)'], ...Object.entries(SLOTS).map(([k, v]) => [`temp:${k}`, `Relevés de température — ${v.label.toLowerCase()} (automatique)`]),
    ...checklists.map((c) => [`checklist:${c.id}`, `Ronde « ${c.name} » (automatique)`]), ['leaks', 'Contrôle des fuites (validation avec contrôle visuel)']];
  const edit = async (t = { section: 'ouverture', category: 'batiment', days: '1234567', notes: '{}', needs_time: 0, needs_ot: 0, link: '', active: 1, sort: weekTasks.length + 1 }) => {
    const label = h('input', { value: t.label || '' }), help = h('input', { value: t.help || '', placeholder: 'Précision affichée sous la tâche' });
    const section = h('select', {}, Object.entries(SECTIONS).map(([k, v]) => h('option', { value: k, selected: t.section === k }, v.label)));
    const cat = h('select', {}, Object.entries(CATEGORIES).map(([k, v]) => h('option', { value: k, selected: t.category === k }, v)));
    const link = h('select', {}, linkOpts.map(([v, l]) => h('option', { value: v, selected: t.link === v }, l)));
    const notes = taskNotes(t);
    const dayBoxes = DAYS.map((d, i) => h('input', { type: 'checkbox', checked: t.days.includes(String(i + 1)) }));
    const noteAll = h('input', { value: notes['*'] || '', placeholder: 'ex. 18h00' });
    const noteDay = DAYS.map((d, i) => h('input', { value: notes[i + 1] || '', placeholder: '—' }));
    const needsTime = h('input', { type: 'checkbox', checked: !!t.needs_time }), needsOt = h('input', { type: 'checkbox', checked: !!t.needs_ot });
    const active = h('input', { type: 'checkbox', checked: t.active !== 0 }), sort = h('input', { type: 'number', value: t.sort ?? 0, style: { width: '5em' } });
    await modal(t.id ? 'Modifier la tâche' : 'Nouvelle tâche', h('div', { class: 'form' },
      h('label', {}, 'Tâche', label), h('label', {}, 'Précision', help),
      h('div', { class: 'row' }, h('label', {}, 'Moment', section), h('label', {}, 'Catégorie', cat), h('label', {}, 'Ordre', sort)),
      h('label', {}, 'Lien automatique', link),
      h('div', { class: 'label' }, 'Jours', h('div', { class: 'days-grid' }, DAYS.map((d, i) => h('label', { class: 'check' }, dayBoxes[i], ` ${d.slice(0, 3)}`)))),
      h('div', { class: 'label' }, 'Heure / mention affichée (tous les jours, ou jour par jour)', noteAll, h('div', { class: 'days-grid' }, DAYS.map((d, i) => h('label', {}, d.slice(0, 3), noteDay[i])))),
      h('label', { class: 'check' }, needsTime, ' ⏱ Heure réglementaire (affichée dans la vue semaine)'),
      h('label', { class: 'check' }, needsOt, " Demander les n° d'OT au moment de cocher"),
      h('label', { class: 'check' }, active, ' Active')),
    [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Enregistrer', onclick: async () => {
      const n = {}; if (noteAll.value.trim()) n['*'] = noteAll.value.trim(); noteDay.forEach((x, i) => { if (x.value.trim()) n[i + 1] = x.value.trim(); });
      try {
        await api('/api/admin/week-tasks', { method: 'POST', body: { id: t.id, label: label.value, help: help.value, section: section.value, category: cat.value, link: link.value,
          days: dayBoxes.map((b, i) => (b.checked ? i + 1 : '')).join(''), notes: n, needs_time: needsTime.checked, needs_ot: needsOt.checked, active: active.checked, sort: Number(sort.value) } });
        toast('Tâche enregistrée', 'ok'); emit('config'); emit('route'); return true;
      } catch (e) { toast(e.message, 'err'); return false; }
    } }]);
  };
  const dayStr = (t) => (t.days === '1234567' ? 'tous les jours' : [...t.days].map((d) => DAYS[d - 1].slice(0, 3)).join(' '));
  return h('div', {},
    h('div', { class: 'view-head' }, h('p', { class: 'muted' }, "Tâches du semainier. Une tâche liée se coche toute seule quand les relevés ou la ronde correspondants sont faits."), h('button', { class: 'btn small', onclick: () => edit() }, '+ Nouvelle tâche')),
    h('table', { class: 'table' }, h('thead', {}, h('tr', {}, ['Moment', 'Tâche', 'Jours', 'Lien', ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, weekTasks.map((t) => h('tr', { class: t.active ? '' : 'voided' },
        h('td', {}, SECTIONS[t.section].label), h('td', { class: `tname cat-${t.category}` }, t.label, t.needs_time ? ' ⏱' : ''), h('td', {}, dayStr(t)),
        h('td', { class: 'small' }, t.link ? (linkOpts.find((o) => o[0] === t.link)?.[1] || t.link) : ''),
        h('td', {}, h('button', { class: 'link', onclick: () => edit(t) }, 'Modifier')))))));
}
async function adminSettings() {
  const { settings } = await api('/api/admin/config');
  const form = h('input', { type: 'url', value: settings.expansive_form_url || '' }), login = h('input', { type: 'url', value: settings.expansive_login_url || '' });
  const email = h('input', { type: 'email', value: settings.expansive_email || '' });
  let years = [];
  try { years = (await api('/api/logbook/templates')).years; } catch { /* */ }
  const file = h('input', { type: 'file', accept: '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const tpl = h('div', { class: 'card form', style: { maxWidth: '720px' } }, h('h3', {}, 'Modèle du carnet ECS'),
    h('p', { class: 'muted small' }, `Le fichier « LOGBOOK A3 » vierge de l'année (feuilles Jan-MORNING … Dec-EVENING). Il reste sur le serveur. Déjà déposé : ${years.length ? years.join(', ') : 'aucun'}.`),
    file, h('button', { class: 'btn', onclick: async () => {
      if (!file.files[0]) return toast('Choisis le fichier', 'err');
      const fd = new FormData(); fd.append('file', file.files[0]);
      try { const r = await api('/api/admin/logbook-template', { method: 'POST', form: fd }); toast(`Modèle ${r.year} enregistré`, 'ok'); emit('route'); } catch (e) { toast(e.message, 'err'); }
    } }, 'Déposer le modèle'));
  const mail = await mailSettingsCard();
  const plansCard = await plansSettingsCard();
  return h('div', {}, tpl, plansCard, mail, h('div', { class: 'card form', style: { maxWidth: '720px' } }, h('h3', {}, 'Expansive (OT)'),
    h('label', {}, 'Lien du formulaire de création d\'OT (sans connexion)', form),
    h('label', {}, 'Lien de connexion pour le suivi', login),
    h('label', {}, "E-mail du demandeur pour les OT envoyés depuis l'appli (reçoit les n° d'OT)", email),
    h('p', { class: 'muted small' }, "Ces liens apparaissent dans le registre des anomalies et au moment de traiter un NOK."),
    h('button', { class: 'btn', onclick: async () => {
      try { await api('/api/admin/settings', { method: 'POST', body: { expansive_form_url: form.value.trim(), expansive_login_url: login.value.trim(), expansive_email: email.value.trim() } }); toast('Réglages enregistrés', 'ok'); emit('config'); } catch (e) { toast(e.message, 'err'); }
    } }, 'Enregistrer')));
}
async function plansSettingsCard() {
  let d = { plans: [], rules: { count: 3, days: 30, important: 2 } };
  try { d = await api('/api/leaks'); } catch { /* */ }
  const up = (name, label) => {
    const f = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
    return h('div', { class: 'row' }, h('label', { class: 'grow' }, `${label} ${d.plans.includes(name) ? '✓ déposé' : '— manquant'}`, f),
      h('button', { class: 'btn small', onclick: async () => {
        if (!f.files[0]) return toast('Choisis le fichier', 'err');
        const fd = new FormData(); fd.append('file', f.files[0]);
        try { await api(`/api/admin/plans/${name}`, { method: 'POST', form: fd }); toast('Plan enregistré', 'ok'); emit('route'); } catch (e) { toast(e.message, 'err'); }
      } }, 'Déposer'));
  };
  const cd = h('input', { type: 'number', min: 1, value: d.rules.check_days || 3, style: { width: '5em' } });
  const c = h('input', { type: 'number', min: 2, value: d.rules.count, style: { width: '5em' } }), dd = h('input', { type: 'number', min: 1, value: d.rules.days, style: { width: '5em' } }), im = h('input', { type: 'number', min: 1, value: d.rules.important, style: { width: '5em' } });
  return h('div', { class: 'card form', style: { maxWidth: '720px' } }, h('h3', {}, 'Plans du club (registre des fuites)'),
    h('p', { class: 'muted small' }, 'Les 3 images fournies (plan_rdc, plan_etage, plan_vue3d). Utilise ces fichiers-là : les fuites de la vue 3D sont positionnées d\'après eux.'),
    up('rdc', 'Plan RDC'), up('etage', 'Plan étage 1'), up('axo', 'Vue 3D (axonométrique)'),
    h('div', { class: 'label' }, 'Fuite « à risque » si, sur', h('div', { class: 'row' }, h('label', {}, 'jours', dd), h('label', {}, 'interventions ≥', c), h('label', {}, 'ou importantes ≥', im))),
    h('label', {}, "Rappel à l'accueil si une fuite à risque n'est pas contrôlée depuis (jours)", cd),
    h('button', { class: 'btn small', onclick: async () => {
      try { await api('/api/admin/leak-rules', { method: 'POST', body: { leak_risk_count: c.value, leak_risk_days: dd.value, leak_risk_important: im.value, leak_check_days: cd.value } }); toast('Règle enregistrée', 'ok'); } catch (e) { toast(e.message, 'err'); }
    } }, 'Enregistrer la règle'));
}
async function mailSettingsCard() {
  const { settings: m, log } = await api('/api/admin/mail');
  const f = {
    smtp_host: h('input', { value: m.smtp_host, placeholder: 'ex. smtp-relay.brevo.com / smtp.office365.com' }),
    smtp_port: h('input', { value: m.smtp_port || '587', inputmode: 'numeric', style: { width: '6em' } }),
    smtp_user: h('input', { value: m.smtp_user, autocomplete: 'off' }),
    smtp_pass: h('input', { type: 'password', autocomplete: 'new-password', placeholder: m.has_pass ? '•••••••• (inchangé si vide)' : '' }),
    mail_from: h('input', { value: m.mail_from, placeholder: 'Maintenance Veigy <adresse@…>' }),
    mail_to: h('input', { value: m.mail_to, placeholder: 'toi@davidlloyd.fr, autre@…' }),
    photo_retention_days: h('input', { type: 'number', min: 1, value: m.photo_retention_days, style: { width: '6em' } }),
  };
  const logbook = h('input', { type: 'checkbox', checked: m.mail_monthly_logbook !== '0' }), registre = h('input', { type: 'checkbox', checked: m.mail_monthly_registre === '1' });
  const prev = new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1);
  const month = h('input', { type: 'month', value: `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}` });
  const save = async () => api('/api/admin/mail', { method: 'POST', body: { ...Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value.trim()])), mail_monthly_logbook: logbook.checked ? '1' : '0', mail_monthly_registre: registre.checked ? '1' : '0' } });
  const act = (label, fn, cls = 'ghost') => h('button', { class: `btn small ${cls}`, onclick: async (e) => { e.target.disabled = true; try { await fn(); } catch (err) { toast(err.message, 'err'); } finally { e.target.disabled = false; } } }, label);
  return h('div', { class: 'card form', style: { maxWidth: '720px' } }, h('h3', {}, 'E-mail et envois automatiques'),
    h('p', { class: 'muted small' }, "Le 1er de chaque mois à 6 h, le carnet ECS du mois précédent part aux destinataires. Il faut un compte d'envoi (SMTP) : Office 365 du club si l'IT l'autorise, ou un service gratuit comme Brevo."),
    h('div', { class: 'row' }, h('label', { class: 'grow' }, 'Serveur SMTP', f.smtp_host), h('label', {}, 'Port', f.smtp_port)),
    h('div', { class: 'row' }, h('label', {}, 'Identifiant SMTP', f.smtp_user), h('label', {}, 'Mot de passe SMTP', f.smtp_pass)),
    h('label', {}, 'Expéditeur', f.mail_from), h('label', {}, 'Destinataires (séparés par des virgules)', f.mail_to),
    h('div', { class: 'label' }, 'Envoi du 1er du mois', h('label', { class: 'check' }, logbook, ' Carnet ECS du mois (3 feuilles A3)'), h('label', { class: 'check' }, registre, ' Registre complet du mois (relevés, rondes, semainier, OT)')),
    h('label', {}, 'Conservation des photos (jours)', f.photo_retention_days),
    h('div', { class: 'row-btns' },
      act('Enregistrer', async () => { await save(); f.smtp_pass.value = ''; toast('Réglages enregistrés', 'ok'); }, ''),
      act('Envoyer un e-mail de test', async () => { await save(); await api('/api/admin/mail/test', { method: 'POST', body: {} }); toast('E-mail de test envoyé', 'ok'); emit('route'); })),
    h('div', { class: 'row' }, h('label', {}, 'Envoyer maintenant le carnet de', month),
      act('Envoyer', async () => { await save(); await api('/api/admin/mail/monthly', { method: 'POST', body: { month: month.value } }); toast('Carnet envoyé', 'ok'); emit('route'); })),
    log.length ? h('details', {}, h('summary', {}, `Historique des envois (${log.length})`),
      log.map((l) => h('div', { class: 'line small' }, h('b', { class: l.ok ? 'good-txt' : 'bad-txt' }, l.ok ? '✓' : '✗'), ` ${fmtDateTime(l.at)} · ${l.kind}${l.ref ? ' ' + l.ref : ''} · ${l.recipients} · ${l.detail}`))) : null);
}
async function adminAudit() {
  const rows = await api('/api/admin/audit');
  return h('table', { class: 'table' }, h('thead', {}, h('tr', {}, ['Date', 'Qui', 'Action', 'Détail'].map((t) => h('th', {}, t)))),
    h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, fmtDateTime(r.at)), h('td', {}, r.name || 'console'), h('td', {}, r.action), h('td', { class: 'small' }, r.detail)))));
}

// ------------------------------------------------------------------ compte
export function viewAccount() {
  const cur = h('input', { type: 'password', autocomplete: 'current-password' });
  const n1 = h('input', { type: 'password', autocomplete: 'new-password' });
  const n2 = h('input', { type: 'password', autocomplete: 'new-password' });
  const ios = /iphone|ipad|macintosh/i.test(navigator.userAgent) && 'ontouchend' in document;
  return h('div', { class: 'view narrow' },
    h('h2', {}, 'Mon compte'),
    h('div', { class: 'card' }, h('p', {}, h('b', {}, state.me.name), ` (${state.me.initials}) · ${ROLE[state.me.role]}`), h('p', { class: 'muted small' }, `Identifiant : ${state.me.login}`)),
    isManager() ? h('div', { class: 'quick mobile-only' }, h('a', { class: 'btn', href: '#/pilotage' }, '📊 Pilotage'), isAdmin() ? h('a', { class: 'btn ghost', href: '#/admin' }, '⚙️ Administration') : null) : null,
    h('div', { class: 'card' }, h('h3', {}, 'Interface'),
      h('p', { class: 'small' }, ui2() ? "Tu utilises l'interface simplifiée (essai) : accueil = semainier du jour + alertes, 5 onglets." : "Essaie l'interface simplifiée : l'accueil devient le semainier du jour avec les alertes en tête, et le menu passe à 5 onglets."),
      h('button', { class: `btn ${ui2() ? 'ghost' : ''}`, onclick: () => setUi2(!ui2()) }, ui2() ? "Revenir à l'interface actuelle" : "Essayer l'interface simplifiée"),
      h('p', { class: 'muted small' }, 'Réglage propre à cet appareil.')),
    h('div', { class: 'card' }, h('h3', {}, 'Synchronisation'),
      h('p', {}, state.queue.length ? `${state.queue.length} saisie(s) en attente d'envoi.` : 'Tout est envoyé.'),
      state.queue.filter((q) => q.error).map((q) => h('p', { class: 'bad-txt small' }, `Refusée : ${q.error}`)),
      h('p', { class: 'muted small' }, state.lastSync ? `Dernière synchronisation : ${fmtDateTime(state.lastSync)}` : 'Jamais synchronisé.'),
      h('button', { class: 'btn ghost', onclick: () => sync() }, 'Synchroniser maintenant')),
    h('div', { class: 'card form' }, h('h3', {}, 'Changer mon mot de passe'),
      h('label', {}, 'Mot de passe actuel', cur), h('label', {}, 'Nouveau (8 caractères min.)', n1), h('label', {}, 'Confirmer', n2),
      h('button', { class: 'btn', onclick: async () => {
        if (n1.value !== n2.value) return toast('Les deux mots de passe sont différents.', 'err');
        try { await api('/api/password', { method: 'POST', body: { current: cur.value, next: n1.value } }); toast('Mot de passe changé', 'ok'); cur.value = n1.value = n2.value = ''; } catch (e) { toast(e.message, 'err'); }
      } }, 'Changer')),
    h('div', { class: 'card' }, h('h3', {}, "Installer l'application"),
      ios ? h('p', {}, 'Sur iPhone / iPad : dans Safari, touche ', h('b', {}, 'Partager'), ' puis ', h('b', {}, "Sur l'écran d'accueil"), '.')
        : h('p', {}, 'Sur PC (Chrome / Edge) : icône « Installer » à droite de la barre d\'adresse. Sur Android : menu ⋮ puis « Installer l\'application ».')),
    h('button', { class: 'btn ghost danger', onclick: async () => {
      if (state.queue.length && !(await modal('Saisies non envoyées', h('p', {}, `${state.queue.length} saisie(s) ne sont pas encore envoyées et seront perdues. Se déconnecter quand même ?`), [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Se déconnecter', class: 'danger', value: true }]))) return;
      try { await api('/api/logout', { method: 'POST', body: {} }); } catch { /* hors ligne */ }
      await clearAll(); location.hash = '#/'; location.reload();
    } }, 'Se déconnecter'),
    h('p', { class: 'muted small center' }, `Version ${state.version || ''}`));
}
