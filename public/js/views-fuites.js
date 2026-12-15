// Registre des fuites sur les plans du club : signaler, intervenir, repérer les fuites « à risque ».
import { h, toast, modal, api, state, enqueue, emit, sync, fmtDateTime, isAdmin } from './core.js';
import { kv, uuid } from './store.js';
import { photoField, photoImg } from './views-terrain.js';
import { sendToExpansive, expansiveAvailable } from './expansive.js';

const go = (hash) => { location.hash = hash; };
const LEVELS = { rdc: 'Rez-de-chaussée', etage: 'Étage 1' };
// Passage plan 2D (coordonnées 0–1) → vue axonométrique (0–1), calé sur les plans fournis (repères structurels).
const AXO = { rdc: [0.92105, 0.21486, -0.02701, -0.25755, 0.54609, 0.54347], etage: [0.77861, 0.19778, -0.01951, -0.20854, 0.5469, 0.10951] };
const toAxo = (lv, x, y) => { const p = AXO[lv]; return [p[0] * x + p[1] * y + p[2], p[3] * x + p[4] * y + p[5]]; };

async function load() {
  let d;
  try { d = await api('/api/leaks'); await kv.set('leaks', d); } catch { d = (await kv.get('leaks')) || { leaks: [], rules: { count: 3, days: 30, important: 2 }, plans: [] }; d.offline = true; }
  // saisies en attente d'envoi
  for (const q of state.queue.filter((x) => x.kind === 'leak')) d.leaks.unshift({ ...q, id: null, pending: true, n: 0, imp: 0, n_recent: 0, imp_recent: 0, resolved: false, risk: false, initials: state.me.initials, created_name: state.me.name });
  for (const q of state.queue.filter((x) => x.kind === 'leak_int')) {
    const l = d.leaks.find((x) => (q.leak_uuid && x.uuid === q.leak_uuid) || (q.leak_id && x.id === q.leak_id));
    if (l) { l.n++; l.n_recent++; l.last_check_at = q.at; if (q.important) { l.imp++; l.imp_recent++; } if (q.tray_emptied) l.tray_recent = (l.tray_recent || 0) + 1; l.resolved = !!q.resolved; l.last_at = q.at; l.last_initials = state.me.initials; l.risk = l.n_recent >= d.rules.count || l.imp_recent >= d.rules.important; }
  }
  for (const l of d.leaks) l._rules = d.rules;
  return d;
}
const stateOf = (l) => (l.risk ? 'risk' : l.resolved ? 'ok' : 'active');
const STATE_LABEL = { risk: 'À risque', ok: 'Réparée', active: 'Active' };

function marker(l, x, y, small = false) {
  return h('button', { class: `leak ${stateOf(l)} ${small ? 'small' : ''} ${l.pending ? 'pending' : ''}`, style: { left: `${x * 100}%`, top: `${y * 100}%` }, title: l.title,
    onclick: (e) => { e.stopPropagation(); leakPanel(l); } }, l.n ? h('span', {}, l.n) : null);
}

async function createAt(level, x, y) {
  let photo = null;
  const title = h('input', { type: 'text', placeholder: 'Ex. : fuite plafond douches hommes', maxlength: 150 });
  const zone = h('input', { type: 'text', placeholder: 'Local / repère (facultatif)' });
  const desc = h('textarea', { rows: 2, placeholder: 'Constat : goutte à goutte, flaque, tache au plafond…' });
  const imp = h('input', { type: 'checkbox' });
  const ok = await modal(`Nouvelle fuite — ${LEVELS[level]}`, h('div', { class: 'form' },
    h('label', {}, 'Fuite', title), h('label', {}, 'Zone', zone), h('label', {}, 'Constat', desc),
    h('label', { class: 'check' }, imp, ' Fuite importante'), photoField((id) => { photo = id; })),
  [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Enregistrer', onclick: () => { if (!title.value.trim()) { toast('Décris la fuite en une ligne.', 'err'); return false; } return true; } }]);
  if (!ok) return;
  await enqueue({ kind: 'leak', uuid: uuid(), level, x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000, title: title.value.trim(), zone: zone.value.trim(),
    description: desc.value.trim(), important: imp.checked, photo, created_at: new Date().toISOString() });
  toast('Fuite ajoutée au plan', 'ok');
  emit('route');
}

// Contrôle visuel quotidien des fuites (validation de la tâche du semainier, ou depuis le registre).
export async function leakControl(task = null) {
  const d = await load();
  const follow = d.leaks.filter((l) => !l.resolved || l.risk).sort((a, b) => (b.risk - a.risk) || (a.level > b.level ? 1 : -1));
  const seen = h('input', { type: 'checkbox' });
  const status = new Map(follow.map((l) => [l.uuid, false]));
  const rows = follow.map((l) => {
    const btns = [['ras', 'RAS'], ['wet', 'Mouillé']].map(([k, lbl]) => h('button', { type: 'button', class: `seg ${k === 'ras' ? 'ok on' : 'nok'}`, 'data-k': k, onclick: () => {
      status.set(l.uuid, k === 'wet'); btns.forEach((b) => b.classList.toggle('on', b.dataset.k === k));
    } }, lbl));
    return h('div', { class: 'item' }, h('div', { class: 'item-head' }, h('b', {}, l.risk ? '⚠️ ' : '', l.title), h('small', { class: 'muted' }, `${LEVELS[l.level]}${l.zone ? ' · ' + l.zone : ''}${l.last_check_at ? ` · vu le ${fmtDateTime(l.last_check_at)}` : ''}`)),
      h('div', { class: 'segs' }, btns));
  });
  const comment = h('textarea', { rows: 2, placeholder: 'Remarque (facultatif) : nouvelle tache, bac presque plein…' });
  const ok = await modal('Contrôle des fuites', h('div', { class: 'form' },
    h('label', { class: 'check big-check' }, seen, " J'ai effectué le contrôle visuel des faux plafonds"),
    h('p', { class: 'muted small' }, "Un contrôle visuel suffit : plaques de faux plafond mouillées ou non. Pas besoin d'ouvrir les bacs."),
    follow.length ? h('div', {}, h('h3', {}, `Fuites suivies (${follow.length})`), rows) : h('p', { class: 'muted' }, 'Aucune fuite active au registre.'),
    comment,
    h('p', { class: 'muted small' }, 'Pour une nouvelle fuite, signale-la sur le plan (onglet Fuites).')),
  [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Valider le contrôle', onclick: () => { if (!seen.checked) { toast('Coche « contrôle visuel effectué » pour valider.', 'err'); return false; } return true; } }]);
  if (!ok) return false;
  const at = new Date().toISOString();
  const wet = follow.filter((l) => status.get(l.uuid));
  for (const l of follow) await enqueue({ kind: 'leak_check', uuid: uuid(), leak_id: l.id || null, leak_uuid: l.uuid, at, wet: status.get(l.uuid), comment: status.get(l.uuid) ? comment.value.trim() : '' });
  if (task) await enqueue({ kind: 'task', uuid: uuid(), task_id: task.id, done_at: at, ot: '', comment: `Contrôle visuel effectué — ${follow.length - wet.length} RAS${wet.length ? `, ${wet.length} mouillé(s) : ${wet.map((l) => l.title).join(', ')}` : ''}${comment.value.trim() ? ' — ' + comment.value.trim() : ''}` });
  toast(wet.length ? `Contrôle enregistré — ${wet.length} fuite(s) mouillée(s) inscrite(s) en intervention` : 'Contrôle des fuites enregistré', 'ok');
  emit('route');
  return true;
}

async function intervene(l, opts = {}) {
  let photo = null;
  const action = h('textarea', { rows: 3, placeholder: 'Ce qui a été fait : serpillière, resserrage, joint changé, seau posé…' });
  const imp = h('input', { type: 'checkbox' }), res = h('input', { type: 'checkbox' }), tray = h('input', { type: 'checkbox', checked: !!opts.tray });
  const ok = await modal(`Intervention — ${l.title}`, h('div', { class: 'form' },
    h('p', { class: 'muted small' }, `${state.me.name} (${state.me.initials}) · ${new Date().toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })} — enregistrés automatiquement.`),
    h('label', { class: 'check' }, tray, ' 🪣 Bac de rétention vidé'),
    h('label', {}, 'Action réalisée (facultatif si bac vidé)', action),
    h('label', { class: 'check' }, imp, ' Fuite importante (volume, risque de chute, dégâts)'),
    h('label', { class: 'check' }, res, ' Fuite réparée / stoppée'),
    photoField((id) => { photo = id; })),
  [{ label: 'Annuler', class: 'ghost', value: false }, { label: "Enregistrer l'intervention", value: true }]);
  if (!ok) return;
  await enqueue({ kind: 'leak_int', uuid: uuid(), leak_id: l.id || null, leak_uuid: l.uuid, at: new Date().toISOString(), important: imp.checked, action: action.value.trim() || (tray.checked ? 'Bac de rétention vidé' : ''), resolved: res.checked, tray_emptied: tray.checked, photo });
  toast('Intervention enregistrée', 'ok');
  emit('route');
}

async function leakPanel(l) {
  let d = l;
  if (l.id) { try { d = { ...l, ...(await api(`/api/leaks/${l.id}`)) }; } catch { /* hors ligne : résumé seulement */ } }
  const st = stateOf(l);
  const res = await modal(l.title, h('div', {},
    h('p', {}, h('span', { class: `leak-badge ${st}` }, STATE_LABEL[st]), ` ${LEVELS[l.level]}${l.zone ? ' · ' + l.zone : ''}`),
    h('div', { class: 'leak-stats' },
      h('div', {}, h('b', {}, l.n), h('small', {}, 'interventions')), h('div', {}, h('b', {}, l.n_recent), h('small', {}, 'sur 30 j')), h('div', {}, h('b', {}, l.imp), h('small', {}, 'importantes')), h('div', {}, h('b', {}, l.tray_recent || 0), h('small', {}, 'bacs vidés 30 j'))),
    l.risk ? h('p', { class: 'notice bad' }, '⚠️ Fuite à risque : interventions trop fréquentes. Une réparation de fond (OT Expansive) est à prévoir.') : null,
    l.last_check_at ? h('p', { class: l.stale ? 'bad-txt small' : 'muted small' }, `Dernier contrôle : ${fmtDateTime(l.last_check_at)} (${l.last_check_initials || '?'})${l.stale ? ` — plus de ${l._rules?.check_days || 3} jours !` : ''}`) : null,
    h('p', { class: 'muted small' }, `Signalée par ${l.created_name || l.initials} le ${fmtDateTime(l.created_at)}${l.important ? ' · importante' : ''}${l.pending ? ' · en attente d\'envoi' : ''}`),
    l.description ? h('p', { class: 'pre' }, l.description) : null, photoImg(d.photo),
    d.interventions?.length ? h('div', {}, h('h3', {}, 'Interventions'), d.interventions.map((i) => h('div', { class: `line ${i.important ? 'imp' : ''}` },
      h('b', {}, `${fmtDateTime(i.at)} · ${i.initials}`), i.important ? h('span', { class: 'prio haute' }, 'importante') : null, i.tray_emptied ? h('span', { class: 'badge due' }, '🪣 bac vidé') : null, i.resolved ? h('span', { class: 'badge done' }, 'réparée') : null,
      i.action ? h('div', { class: 'small pre' }, i.action) : null, photoImg(i.photo)))) : null),
  [isAdmin() && l.id ? { label: 'Supprimer du plan', class: 'ghost danger', value: 'del' } : null,
    isAdmin() && l.id ? { label: '✏️ Modifier', class: 'ghost', value: 'edit' } : null,
    isAdmin() && l.id ? { label: '📍 Replacer', class: 'ghost', value: 'move' } : null,
    expansiveAvailable() && l.id ? { label: 'OT Expansive', class: 'ghost', value: 'ot' } : null,
    { label: '👁 Contrôlé RAS', class: 'ghost', value: 'seen' },
    { label: '🪣 Bac vidé', class: 'ghost', value: 'tray' },
    { label: '💧 Intervenir', value: 'int' }].filter(Boolean));
  if (res === 'int') return intervene(l);
  if (res === 'tray') return intervene(l, { tray: true });
  if (res === 'seen') { await enqueue({ kind: 'leak_check', uuid: uuid(), leak_id: l.id || null, leak_uuid: l.uuid, at: new Date().toISOString(), wet: false }); toast('Contrôle visuel enregistré (RAS)', 'ok'); return emit('route'); }
  if (res === 'edit') return editLeak(l, d);
  if (res === 'move') { sessionStorage.setItem('leak-move', String(l.id)); return go(`#/fuites?v=${l.level}&move=${l.id}`); }
  if (res === 'ot') return sendToExpansive({ id: null, title: `Fuite : ${l.title}`, description: `${l.description}\nFuite ${l.risk ? 'À RISQUE — ' : ''}${l.n} intervention(s) dont ${l.imp} importante(s).`, zone: `${LEVELS[l.level]} ${l.zone}`, priority: l.risk ? 'haute' : 'normale', created_name: state.me.name, created_at: new Date().toISOString() }, { direct: true, photoField });
  if (res === 'del') {
    if (!(await modal('Supprimer la fuite', h('p', {}, `Retirer « ${l.title} » du plan ? Son historique reste dans l'export Excel.`), [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Supprimer', class: 'danger', value: true }]))) return;
    try { await api(`/api/leaks/${l.id}/delete`, { method: 'POST', body: {} }); toast('Fuite retirée du plan', 'ok'); emit('route'); } catch (e) { toast(e.message, 'err'); }
  }
}

async function editLeak(l, d) {
  let photo, photoTouched = false;
  const title = h('input', { type: 'text', value: l.title, maxlength: 150 });
  const zone = h('input', { type: 'text', value: l.zone || '' });
  const desc = h('textarea', { rows: 3, value: l.description || '' });
  const imp = h('input', { type: 'checkbox', checked: !!l.important });
  const level = h('select', {}, Object.entries(LEVELS).map(([k, v]) => h('option', { value: k, selected: l.level === k }, v)));
  const removePhoto = h('input', { type: 'checkbox' });
  const ok = await modal(`Modifier la fuite n°${l.id}`, h('div', { class: 'form' },
    h('label', {}, 'Intitulé', title), h('label', {}, 'Zone', zone), h('label', {}, 'Description', desc),
    h('label', { class: 'check' }, imp, ' Fuite importante'),
    h('label', {}, 'Niveau (pour le déplacer d\'un plan à l\'autre, puis « Replacer »)', level),
    d.photo ? h('div', {}, h('small', { class: 'muted' }, 'Photo actuelle :'), photoImg(d.photo), h('label', { class: 'check' }, removePhoto, ' Retirer la photo')) : null,
    photoField((id) => { photo = id; photoTouched = true; }, d.photo ? 'Remplacer la photo' : 'Ajouter une photo')),
  [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Enregistrer', onclick: () => { if (!title.value.trim()) { toast('Intitulé obligatoire.', 'err'); return false; } return true; } }]);
  if (!ok) return;
  try {
    if (photoTouched && photo) await sync(); // envoie d'abord la nouvelle photo au serveur
    await api(`/api/leaks/${l.id}/edit`, { method: 'POST', body: { title: title.value.trim(), zone: zone.value.trim(), description: desc.value.trim(), important: imp.checked,
      photo: removePhoto.checked && !photo ? null : photo || undefined } });
    if (level.value !== l.level) { sessionStorage.setItem('leak-move', String(l.id)); toast('Modifié — touche maintenant son emplacement sur le plan ' + LEVELS[level.value], 'ok'); return go(`#/fuites?v=${level.value}&move=${l.id}`); }
    toast('Fuite modifiée', 'ok'); emit('route');
  } catch (e) { toast(e.message, 'err'); }
}

function legend(d) {
  return h('div', { class: 'leak-legend' },
    h('span', {}, h('i', { class: 'leak active' }), 'Active'), h('span', {}, h('i', { class: 'leak risk' }), 'À risque'), h('span', {}, h('i', { class: 'leak ok' }), 'Réparée'),
    h('small', { class: 'muted' }, `À risque : ≥ ${d.rules.count} interventions ou ≥ ${d.rules.important} importantes en ${d.rules.days} j. Le chiffre = nombre d'interventions.`));
}

export async function viewFuites(params) {
  const d = await load();
  const tab = params.get('v') || 'axo';
  const showOk = params.get('ok') === '1';
  const visible = d.leaks.filter((l) => showOk || !l.resolved || l.risk);
  const hasPlan = (n) => (d.plans || []).includes(n);
  const counts = (lv) => { const a = d.leaks.filter((l) => l.level === lv && (!l.resolved || l.risk)); return `${a.length} active(s)${a.filter((l) => l.risk).length ? ` · ${a.filter((l) => l.risk).length} à risque` : ''}`; };
  const tabs = h('div', { class: 'tabs' }, [['axo', 'Vue 3D'], ['rdc', 'RDC'], ['etage', 'Étage 1'], ['liste', 'Liste']].map(([k, lbl]) => h('a', { class: tab === k ? 'on' : '', href: `#/fuites?v=${k}${showOk ? '&ok=1' : ''}` }, lbl)));
  const toggle = h('label', { class: 'check small' }, h('input', { type: 'checkbox', checked: showOk, onchange: (e) => go(`#/fuites?v=${tab}${e.target.checked ? '&ok=1' : ''}`) }), ' Afficher les fuites réparées');
  let body;
  if (!d.plans?.length && tab !== 'liste') body = h('p', { class: 'empty' }, isAdmin() ? 'Dépose les plans du club dans Admin › Réglages › Plans.' : "Les plans du club n'ont pas encore été déposés par un administrateur.");
  else if (tab === 'axo') {
    body = hasPlan('axo') ? h('div', {},
      h('div', { class: 'plan-wrap' }, h('div', { class: 'plan axo' }, h('img', { src: '/api/plans/axo', alt: 'Vue axonométrique du club', draggable: false }),
        visible.map((l) => { const [u, v] = toAxo(l.level, l.x, l.y); return marker(l, u, v, true); }),
        h('a', { class: 'axo-label et', href: '#/fuites?v=etage' }, `ÉTAGE 1 › ${counts('etage')}`), h('a', { class: 'axo-label rdc', href: '#/fuites?v=rdc' }, `RDC › ${counts('rdc')}`))),
      h('p', { class: 'muted small' }, 'Touche une fuite pour intervenir, ou un niveau pour ouvrir son plan et signaler une nouvelle fuite.'))
      : h('p', { class: 'empty' }, 'Vue 3D non déposée.');
  } else if (tab === 'rdc' || tab === 'etage') {
    let creating = false;
    const moveId = Number(params.get('move')) || null;
    const moving = moveId ? d.leaks.find((x) => x.id === moveId) : null;
    const zoomKey = `plan-zoom-${tab}`;
    const plan = h('div', { class: `plan ${moving ? 'creating' : ''}`, style: { width: `${(Number(sessionStorage.getItem(zoomKey)) || 1) * 100}%` } },
      h('img', { src: `/api/plans/${tab}`, alt: `Plan ${LEVELS[tab]}`, draggable: false }),
      visible.filter((l) => l.level === tab).map((l) => marker(l, l.x, l.y)));
    const hint = h('div', { class: 'create-hint hidden' }, '👆 Touche l\'emplacement de la fuite sur le plan', h('button', { class: 'link', onclick: (e) => { e.stopPropagation(); creating = false; hint.classList.add('hidden'); plan.classList.remove('creating'); } }, 'annuler'));
    plan.addEventListener('click', async (e) => {
      const r = plan.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      if (moving) {
        try { await api(`/api/leaks/${moving.id}/move`, { method: 'POST', body: { x, y, level: tab } }); toast('Fuite replacée', 'ok'); go(`#/fuites?v=${tab}`); } catch (err) { toast(err.message, 'err'); }
        return;
      }
      if (!creating) return;
      creating = false; hint.classList.add('hidden'); plan.classList.remove('creating');
      createAt(tab, x, y);
    });
    const zoom = (k) => { const z = Math.min(4, Math.max(1, (Number(sessionStorage.getItem(zoomKey)) || 1) * k)); sessionStorage.setItem(zoomKey, z); plan.style.width = `${z * 100}%`; };
    body = hasPlan(tab) ? h('div', {},
      h('div', { class: 'row-btns' },
        h('button', { class: 'btn', onclick: () => { creating = true; hint.classList.remove('hidden'); plan.classList.add('creating'); } }, '＋ Signaler une fuite'),
        h('button', { class: 'btn small ghost', onclick: () => zoom(1.5), 'aria-label': 'Zoom avant' }, '＋'), h('button', { class: 'btn small ghost', onclick: () => zoom(1 / 1.5), 'aria-label': 'Zoom arrière' }, '－')),
      moving ? h('div', { class: 'create-hint' }, `📍 Touche le nouvel emplacement de « ${moving.title} »`, h('a', { class: 'link', href: `#/fuites?v=${tab}` }, 'annuler')) : null,
      hint, h('div', { class: 'plan-wrap' }, plan))
      : h('p', { class: 'empty' }, `Plan ${LEVELS[tab]} non déposé.`);
  } else {
    const rows = d.leaks.slice().sort((a, b) => (b.risk - a.risk) || ((a.resolved ? 1 : 0) - (b.resolved ? 1 : 0)) || String(b.last_at || b.created_at).localeCompare(String(a.last_at || a.created_at)));
    body = rows.length ? rows.filter((l) => showOk || !l.resolved || l.risk).map((l) => h('button', { class: `anom leak-row ${stateOf(l)}`, onclick: () => leakPanel(l) },
      h('div', {}, h('span', { class: `leak-badge ${stateOf(l)}` }, STATE_LABEL[stateOf(l)]), h('b', {}, l.title)),
      h('small', {}, `${LEVELS[l.level]}${l.zone ? ' · ' + l.zone : ''} · ${l.n} intervention(s), ${l.n_recent} sur 30 j, ${l.imp} importante(s), ${l.tray_recent || 0} bac(s) vidé(s) sur 30 j${l.last_at ? ` · dernière ${fmtDateTime(l.last_at)} ${l.last_initials}` : ''}`)))
      : h('p', { class: 'empty' }, 'Aucune fuite enregistrée.');
  }
  const totals = { active: d.leaks.filter((l) => !l.resolved && !l.risk).length, risk: d.leaks.filter((l) => l.risk).length, month: d.leaks.reduce((s, l) => s + l.n_recent, 0) };
  return h('div', { class: 'view wide' },
    h('div', { class: 'view-head' }, h('h2', {}, 'Registre des fuites'), h('div', { class: 'row-btns' }, h('button', { class: 'btn small', onclick: () => leakControl() }, '👁 Contrôle visuel'), toggle)),
    d.offline ? h('p', { class: 'notice' }, 'Hors connexion : données de la dernière synchronisation.') : null,
    h('div', { class: 'stats' },
      h('div', { class: `stat ${totals.risk ? 'bad' : 'good'}` }, h('b', {}, totals.risk), h('span', {}, 'à risque')),
      h('div', { class: 'stat warn' }, h('b', {}, totals.active), h('span', {}, 'actives')),
      h('div', { class: 'stat' }, h('b', {}, totals.month), h('span', {}, `interventions (${d.rules.days} j)`))),
    tabs, body, tab !== 'liste' ? legend(d) : null);
}
