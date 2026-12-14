// Semainier maintenance : routine du jour (cases + initiales + heure), infos du jour, contre-visite, vue semaine, visas.
import { h, toast, modal, api, state, enqueue, emit, refreshStatus, fmtTime, fmtDate, fmtDateTime, isManager,
  SECTIONS, CATEGORIES, weekday, taskNote, tasksForDay, taskDone, linkedState } from './core.js';
import { uuid } from './store.js';
import { DAYS, dayKey, parseDay, addDays, mondayOf, weekKey } from './period.js';

const go = (hash) => { location.hash = hash; };

// Données de la semaine contenant d : semaine en cours = état local (hors ligne), sinon serveur.
async function weekStatus(d) {
  if (weekKey(d) === weekKey(new Date())) return { status: state.status, live: true };
  try { return { status: await api(`/api/status?day=${dayKey(d)}`), live: false }; }
  catch { return { status: null, live: false, offline: true }; }
}

function cellInfo(t, d, status, live) {
  const dk = dayKey(d), today = dayKey(), past = dk < today, isToday = dk === today;
  if (t.link) {
    const l = linkedState(t, d, status, live);
    if (!l) return { st: 'na' };
    return { st: l.done ? 'done' : past ? 'late' : isToday ? 'due' : 'upcoming', linked: l, recs: [] };
  }
  const recs = taskDone(t, dk, status, live);
  return { st: recs.length ? 'done' : past ? 'late' : isToday ? 'due' : 'upcoming', recs };
}

async function tick(t) {
  let ot = '', comment = '';
  if (t.needs_ot) {
    const inp = h('input', { type: 'text', placeholder: 'ex. 123456, 123789' });
    const c = h('textarea', { rows: 2, placeholder: 'Commentaire (facultatif)' });
    const ok = await modal(t.label, h('div', { class: 'form' }, h('label', {}, "N° d'OT traités", inp), c),
      [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Cocher', value: true }]);
    if (!ok) return;
    ot = inp.value.trim(); comment = c.value.trim();
  }
  await enqueue({ kind: 'task', uuid: uuid(), task_id: t.id, done_at: new Date().toISOString(), ot, comment });
  toast(`✓ ${t.label} — ${fmtTime(new Date())}`, 'ok');
}

async function recordDetail(t, r) {
  const mine = r.user_id === state.me.id || r.pending;
  const canVoid = !r.pending && r.id && ((mine && r.day === dayKey()) || isManager());
  const body = h('div', {},
    h('p', {}, `Fait par ${r.initials} à ${fmtTime(r.done_at)}${r.pending ? ' (en attente d\'envoi)' : ''}`),
    r.ot ? h('p', {}, `OT : ${r.ot}`) : null, r.comment ? h('p', { class: 'pre' }, r.comment) : null,
    r.check_at ? h('p', { class: r.check_ok ? 'good-txt' : 'bad-txt' }, `Contre-visite ${r.check_name} : ${r.check_ok ? 'conforme' : 'non conforme'}${r.check_comment ? ' — ' + r.check_comment : ''}`) : null);
  const res = await modal(t.label, body, [
    canVoid ? { label: 'Décocher', class: 'ghost danger', value: 'void' } : null,
    isManager() && r.id && !r.check_at ? { label: 'Contre-visite', class: 'ghost', value: 'check' } : null,
    { label: 'Fermer', value: null }].filter(Boolean));
  if (res === 'void') {
    try { await api(`/api/tasks/${r.id}/void`, { method: 'POST', body: {} }); toast('Tâche décochée', 'ok'); await refresh(); } catch (e) { toast(e.message, 'err'); }
  } else if (res === 'check') await counterVisit(t, r);
}
async function counterVisit(t, r) {
  const c = h('textarea', { rows: 2, placeholder: 'Écart constaté (obligatoire si non conforme)' });
  const res = await modal(`Contre-visite : ${t.label}`, h('div', {}, h('p', { class: 'muted' }, `Cochée par ${r.initials} à ${fmtTime(r.done_at)}. Va vérifier sur place.`), c),
    [{ label: 'Non conforme', class: 'danger', value: 'ko' }, { label: 'Conforme', value: 'ok' }]);
  if (!res) return;
  if (res === 'ko' && !c.value.trim()) return toast("Décris l'écart constaté.", 'err');
  try { await api(`/api/tasks/${r.id}/check`, { method: 'POST', body: { ok: res === 'ok', comment: c.value.trim() } }); toast('Contre-visite enregistrée', 'ok'); await refresh(); }
  catch (e) { toast(e.message, 'err'); }
}
async function refresh() {
  try { await refreshStatus(); } finally { emit('route'); }
}

// ------------------------------------------------------------------ vue du jour
export async function viewDay(params) {
  const d = params.get('j') ? parseDay(params.get('j')) : new Date();
  const dk = dayKey(d), isToday = dk === dayKey();
  const { status, live, offline } = await weekStatus(d);
  if (offline) return h('div', { class: 'view' }, h('a', { class: 'back', href: '#/semainier' }, "‹ Aujourd'hui"), h('p', { class: 'empty' }, 'Historique indisponible hors connexion.'));
  const tasks = tasksForDay(d);
  const row = (t) => {
    const info = cellInfo(t, d, status, live), note = taskNote(t, d);
    const rec = info.recs?.[info.recs.length - 1];
    let right;
    if (info.linked) right = info.linked.done ? h('span', { class: 'done-info' }, '✓ ', info.linked.last ? `${info.linked.last.initials} ${fmtTime(info.linked.last.taken_at)}` : '', info.linked.last?.nok ? h('b', { class: 'bad-txt' }, ` ${info.linked.last.nok} NOK`) : null)
      : h('span', { class: 'done-info' }, info.linked.total > 1 ? `${info.linked.n}/${info.linked.total}` : 'à faire', ' ›');
    else if (rec) right = h('span', { class: 'done-info' }, h('b', {}, `✓ ${rec.initials}`), h('br'), `${fmtTime(rec.done_at)}${rec.pending ? ' ⏳' : ''}`, rec.check_at ? h('span', { class: rec.check_ok ? 'good-txt' : 'bad-txt' }, rec.check_ok ? ' ✔CV' : ' ✖CV') : null);
    else right = isToday ? h('span', { class: 'tick' }, '☐') : h('span', { class: `badge ${info.st}` }, info.st === 'late' ? 'Non fait' : '—');
    return h('button', { class: `wtask cat-${t.category} ${info.st}`, onclick: async () => {
      if (info.linked) return go(info.linked.href + (info.linked.href.includes('rondes') ? '?from=semainier' : ''));
      if (rec) return recordDetail(t, rec);
      if (!isToday) return toast('On ne coche que les tâches du jour.', 'err');
      await tick(t);
    } },
    h('span', { class: 'task-main' }, h('b', {}, t.label, t.needs_time ? ' ⏱' : ''), note ? h('span', { class: 'note-chip' }, note) : null,
      t.help ? h('small', {}, t.help) : null, rec?.ot ? h('small', {}, `OT : ${rec.ot}`) : null),
    right);
  };
  const infos = (status?.infos || []).filter((i) => i.day === dk).concat(live ? state.queue.filter((q) => q.kind === 'info' && dayKey(new Date(q.at)) === dk).map((q) => ({ ...q, initials: state.me.initials, pending: true })) : []);
  const infoIn = h('textarea', { rows: 2, placeholder: 'Entreprise extérieure (nom, heure, zone), installation temporaire, zone condamnée, livraison, consigne du jour…' });
  const doneRecs = tasks.filter((t) => !t.link).flatMap((t) => taskDone(t, dk, status, false).map((r) => ({ t, r })));
  const checked = doneRecs.filter((x) => x.r.check_at);
  const now = new Date();
  return h('div', { class: 'view' },
    h('div', { class: 'view-head' }, h('h2', {}, 'Semainier'), h('a', { class: 'btn small ghost', href: `#/semainier/semaine?j=${dk}` }, '▦ Vue semaine')),
    h('div', { class: 'week-nav' },
      h('a', { class: 'btn small ghost', href: `#/semainier?j=${dayKey(addDays(d, -1))}` }, '‹'),
      h('span', { class: 'cap' }, d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })),
      isToday ? h('span', { class: 'btn small ghost disabled' }, '›') : h('a', { class: 'btn small ghost', href: dayKey(addDays(d, 1)) === dayKey() ? '#/semainier' : `#/semainier?j=${dayKey(addDays(d, 1))}` }, '›')),
    h('div', { class: 'legend' }, Object.entries(CATEGORIES).map(([k, l]) => h('span', { class: `cat-${k}` }, l))),
    h('p', { class: 'muted small' }, isToday ? 'Touche une tâche pour la cocher : tes initiales et l\'heure sont enregistrées. ⏱ = l\'heure compte (réglementaire).' : 'Journée passée : consultation seule.'),
    Object.entries(SECTIONS).map(([sec, info]) => {
      const list = tasks.filter((t) => t.section === sec);
      if (!list.length) return null;
      const n = list.filter((t) => cellInfo(t, d, status, live).st === 'done').length;
      const lateSec = isToday && sec === 'ouverture' && now.getHours() >= 10 && n < list.length;
      return h('section', {}, h('h3', {}, info.label, info.hint ? h('span', { class: `sec-hint ${lateSec ? 'bad-txt' : ''}` }, ` — ${info.hint}`) : null, h('span', { class: 'sec-count' }, ` ${n}/${list.length}`)), list.map(row));
    }),
    !tasks.length ? h('p', { class: 'empty' }, 'Aucune tâche prévue ce jour.') : null,
    h('section', { class: 'card' }, h('h3', {}, 'Interventions & infos du jour'),
      infos.length ? infos.map((i) => h('div', { class: 'note' }, h('small', { class: 'muted' }, `${i.initials} · ${fmtTime(i.at)}${i.pending ? ' ⏳' : ''}`), h('p', { class: 'pre' }, i.text))) : h('p', { class: 'muted' }, 'Rien de noté.'),
      isToday ? [infoIn, h('button', { class: 'btn small', onclick: async () => {
        if (!infoIn.value.trim()) return;
        await enqueue({ kind: 'info', uuid: uuid(), text: infoIn.value.trim(), at: new Date().toISOString() });
        toast('Info ajoutée', 'ok');
      } }, 'Ajouter')] : null),
    isManager() ? h('section', { class: 'card' }, h('h3', {}, 'Contre-visite aléatoire'),
      h('p', { class: 'muted small' }, 'MOD ou H&S Manager : repasser sur 1 ou 2 tâches cochées du jour et consigner le résultat.'),
      checked.map(({ t, r }) => h('div', { class: 'line' }, h('b', { class: r.check_ok ? 'good-txt' : 'bad-txt' }, r.check_ok ? '✔ Conforme' : '✖ Non conforme'), ` ${t.label} (${r.initials} ${fmtTime(r.done_at)}) — ${r.check_name} ${fmtTime(r.check_at)}${r.check_comment ? ' : ' + r.check_comment : ''}`)),
      doneRecs.filter((x) => !x.r.check_at).length ? h('button', { class: 'btn small', onclick: async () => {
        const pool = doneRecs.filter((x) => !x.r.check_at);
        const pick = pool.sort(() => Math.random() - 0.5)[0];
        await counterVisit(pick.t, pick.r);
      } }, '🎲 Tirer une tâche au sort') : h('p', { class: 'muted small' }, 'Aucune tâche cochée à contrôler.')) : null);
}

// ------------------------------------------------------------------ vue semaine (comme la feuille A3)
export async function viewWeekGrid(params) {
  const ref = params.get('j') ? parseDay(params.get('j')) : new Date();
  const mon = mondayOf(ref), wk = weekKey(ref);
  const { status, live, offline } = await weekStatus(ref);
  if (offline) return h('div', { class: 'view' }, h('a', { class: 'back', href: '#/semainier' }, '‹ Semainier'), h('p', { class: 'empty' }, 'Historique indisponible hors connexion.'));
  const days = [...Array(7)].map((_, i) => addDays(mon, i));
  const today = dayKey();
  const cell = (t, d) => {
    if (!t.days.includes(String(weekday(d)))) return h('td', { class: 'off' });
    const info = cellInfo(t, d, status, live), note = taskNote(t, d);
    let txt = '';
    if (info.linked) txt = info.linked.done ? `✓ ${info.linked.last?.initials || ''} ${info.linked.last ? fmtTime(info.linked.last.taken_at) : ''}` : info.linked.total > 1 && info.linked.n ? `${info.linked.n}/${info.linked.total}` : '';
    else if (info.recs.length) { const r = info.recs[info.recs.length - 1]; txt = `✓ ${r.initials} ${t.needs_time ? fmtTime(r.done_at) : ''}${r.ot ? ` OT ${r.ot}` : ''}${r.check_at ? (r.check_ok ? ' ✔' : ' ✖') : ''}`; }
    return h('td', { class: `${info.st} ${dayKey(d) === today ? 'today' : ''}` }, note ? h('small', { class: 'note-chip' }, note) : null, txt, !txt && info.st === 'late' ? '✗' : '');
  };
  const visas = status?.visas || [];
  const visa = (kind, label) => {
    const v = visas.find((x) => x.kind === kind);
    return h('div', { class: 'visa' }, h('b', {}, label), ' : ', v ? `${v.name} — ${fmtDateTime(v.at)}` : isManager() ? h('button', { class: 'btn small ghost', onclick: async () => {
      if (!(await modal('Visa hebdomadaire', h('p', {}, `Viser la semaine ${wk} en tant que ${label} ?`), [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Viser', value: true }]))) return;
      try { await api('/api/week-visa', { method: 'POST', body: { week: wk, kind } }); toast('Visa enregistré', 'ok'); await refresh(); } catch (e) { toast(e.message, 'err'); }
    } }, 'Viser') : '—');
  };
  const infos = status?.infos || [];
  return h('div', { class: 'view wide' },
    h('a', { class: 'back', href: '#/semainier' }, "‹ Aujourd'hui"),
    h('div', { class: 'view-head' }, h('h2', {}, `Semainier — semaine ${wk.slice(-2)}`),
      h('div', { class: 'week-nav' },
        h('a', { class: 'btn small ghost', href: `#/semainier/semaine?j=${dayKey(addDays(mon, -7))}` }, '‹'),
        h('span', {}, `du ${fmtDate(mon)} au ${fmtDate(addDays(mon, 6))}`),
        h('a', { class: 'btn small ghost', href: `#/semainier/semaine?j=${dayKey(addDays(mon, 7))}` }, '›'))),
    h('div', { class: 'grid-scroll' }, h('table', { class: 'table wgrid' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Tâche'), days.map((d) => h('th', { class: dayKey(d) === today ? 'today' : '' }, DAYS[weekday(d) - 1].slice(0, 3), ' ', d.getDate(), '/', d.getMonth() + 1)))),
      Object.entries(SECTIONS).map(([sec, info]) => {
        const list = state.weekTasks.filter((t) => t.section === sec);
        if (!list.length) return null;
        return h('tbody', {}, h('tr', { class: 'sec-row' }, h('td', { colspan: 8 }, info.label, info.hint ? ` — ${info.hint}` : '')),
          list.map((t) => h('tr', {}, h('td', { class: `tname cat-${t.category}` }, t.label, t.needs_time ? ' ⏱' : ''), days.map((d) => cell(t, d)))));
      }))),
    h('section', { class: 'card' }, h('h3', {}, 'Interventions & infos de la semaine'),
      infos.length ? infos.map((i) => h('div', { class: 'line' }, h('b', {}, `${fmtDate(i.at)} ${fmtTime(i.at)} ${i.initials}`), ' ', i.text)) : h('p', { class: 'muted' }, 'Rien de noté.')),
    h('section', { class: 'card' }, h('h3', {}, 'Visas hebdomadaires'), visa('maintenance', 'Responsable maintenance'), visa('hs', 'H&S Manager')),
    h('p', { class: 'muted small' }, 'Une case cochée engage l\'agent qui l\'a signée : une tâche cochée mais non réalisée sera relevée en contre-visite.'));
}
