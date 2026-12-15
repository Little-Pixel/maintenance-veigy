import { h, $, toast, modal, api, state, enqueue, sync, emit, pointDone, pointStatus, checklistDone, todo, fmtTime, fmtDate, fmtDateTime, fmtDayLong, fmtNum, parseNum, limitsText, outOfRange, isManager, semainierSummary } from './core.js';
import { kv, photos, uuid, shrinkImage } from './store.js';
import { sendToExpansive, expansiveAvailable } from './expansive.js';
import { FREQ_LABEL, DAYS, dueDay, dayKey, mondayOf, addDays, parseDay, periodKey, taskState, SLOTS, pointSlots, slotAt } from './period.js';

const STATE_LABEL = { done: 'Fait', late: 'En retard', due: "Aujourd'hui", upcoming: 'À venir' };
const badge = (s) => h('span', { class: `badge ${s}` }, STATE_LABEL[s]);
const go = (hash) => { location.hash = hash; };
function freqHint(o) {
  if (o.frequency === 'weekly') return `Hebdo · ${DAYS[(o.due_day || 1) - 1].toLowerCase()}`;
  if (o.frequency === 'monthly') return `Mensuel · le ${o.due_day}`;
  return 'Quotidien';
}

// ------------------------------------------------------------------ photo (champ réutilisable)
export function photoField(onChange, label = 'Ajouter une photo') {
  let current = null;
  const input = h('input', { type: 'file', accept: 'image/*', class: 'hidden' });
  const preview = h('div', { class: 'photo-preview' });
  const btn = h('button', { type: 'button', class: 'btn ghost small', onclick: () => input.click() }, '📷 ', label);
  input.addEventListener('change', async () => {
    const f = input.files[0]; if (!f) return;
    btn.disabled = true;
    try {
      const blob = await shrinkImage(f);
      const id = uuid();
      await photos.add(id, blob);
      current = id;
      preview.replaceChildren(h('img', { src: URL.createObjectURL(blob), alt: '' }),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Retirer la photo', onclick: () => { current = null; preview.replaceChildren(); onChange(null); } }, '✕'));
      onChange(id);
    } catch { toast("Impossible de lire cette photo.", 'err'); }
    finally { btn.disabled = false; input.value = ''; }
  });
  const el = h('div', { class: 'photo-field' }, btn, input, preview);
  el.set = async (id) => {
    if (!id) return;
    const p = await photos.get(id);
    if (p?.blob) { current = id; preview.replaceChildren(h('img', { src: URL.createObjectURL(p.blob), alt: '' }), h('button', { type: 'button', class: 'icon-btn', onclick: () => { current = null; preview.replaceChildren(); onChange(null); } }, '✕')); }
  };
  return el;
}
export const photoImg = (id) => id ? h('a', { href: `/api/photos/${id}`, target: '_blank', class: 'photo-thumb' }, h('img', { src: `/api/photos/${id}`, alt: 'Photo', loading: 'lazy' })) : null;

// ------------------------------------------------------------------ traitement d'une anomalie (procédure club)
// « See it, Fix it » (corrigé sur place) ou OT Expansive n°, priorité H / M / B.
export function treatmentField(a, onChange = () => {}) {
  a.priority ||= 'M';
  const otIn = h('input', { type: 'text', inputmode: 'numeric', placeholder: "N° d'OT (si déjà créé)", value: a.ot_number || '', oninput: (e) => { a.ot_number = e.target.value.trim(); onChange(); } });
  const otBox = h('div', { class: 'ot-box' });
  const form = state.settings?.expansive_form_url;
  const renderOt = () => otBox.replaceChildren(...(a.treatment === 'ot' ? [
    otIn,
    h('small', { class: 'muted' }, form ? "Pas encore d'OT ? Laisse vide : tu pourras l'envoyer à Expansive en 1 clic depuis le registre des anomalies." : "Le n° peut être ajouté plus tard depuis le registre des anomalies.")] : []));
  const tBtns = [['fix', '✔ Corrigé sur place (See it, Fix it)'], ['ot', '🔧 OT Expansive']].map(([k, l]) => h('button', { type: 'button', class: `seg tr ${a.treatment === k ? 'on' : ''}`, 'data-k': k, onclick: () => {
    a.treatment = k; tBtns.forEach((b) => b.classList.toggle('on', b.dataset.k === k)); renderOt(); onChange();
  } }, l));
  const pBtns = [['H', 'Haute'], ['M', 'Moyenne'], ['B', 'Basse']].map(([k, l]) => h('button', { type: 'button', class: `seg prio-${k} ${a.priority === k ? 'on' : ''}`, 'data-k': k, onclick: () => {
    a.priority = k; pBtns.forEach((b) => b.classList.toggle('on', b.dataset.k === k)); onChange();
  } }, l));
  renderOt();
  return h('div', { class: 'treatment' }, h('div', { class: 'label' }, 'Traitement'), h('div', { class: 'segs wrap' }, tBtns), otBox,
    h('div', { class: 'label' }, 'Priorité'), h('div', { class: 'segs' }, pBtns));
}

// ------------------------------------------------------------------ accueil
export function viewHome() {
  const now = new Date(), all = todo(now);
  // Les points à créneaux (matin / midi / soir) sont regroupés en une ligne « tournée » par créneau.
  const slotted = all.filter((i) => i.type === 'point' && i.slots?.length);
  const tours = [];
  for (const sl of Object.keys(SLOTS)) {
    const pts = slotted.filter((i) => i.slots.some((x) => x.slot === sl));
    if (!pts.length) continue;
    const info = pts.map((i) => i.slots.find((x) => x.slot === sl));
    const tourCl = state.checklists.find((c) => c.tour_slot === sl);
    const clDone = tourCl && checklistDone(tourCl, now);
    const n = info.filter((x) => x.done).length + (clDone ? 1 : 0), total = pts.length + (tourCl ? 1 : 0), past = info[0].past, current = info[0].current;
    const st = n === total ? 'done' : past ? 'late' : current ? 'due' : 'upcoming';
    const oor = info.some((x) => x.done?.out_of_range);
    const last = info.map((x) => x.done).filter(Boolean).sort((a, b) => a.taken_at.localeCompare(b.taken_at)).pop();
    tours.push({ type: 'tour', slot: sl, n, total, cl: tourCl, state: st, oor, last, obj: { frequency: 'daily' } });
  }
  const sem = semainierSummary(now).map((x) => ({ type: 'sem', ...x, obj: { frequency: 'daily' } }));
  const items = all.filter((i) => !(i.type === 'point' && i.slots?.length)).concat(tours, sem);
  const open = items.filter((i) => i.state === 'late' || i.state === 'due');
  const done = items.filter((i) => i.state === 'done' && (i.obj.frequency === 'daily' || i.done && dayKey(new Date(i.done.taken_at || i.done.done_at)) === dayKey(now)));
  const upcoming = items.filter((i) => i.state === 'upcoming');
  const row = (i) => {
    if (i.type === 'tour') {
      return h('button', { class: `task ${i.state} ${i.oor ? 'warn' : ''}`, onclick: () => go(`#/releves?c=${i.slot}`) },
        h('span', { class: 'task-ico' }, '🌡️'),
        h('span', { class: 'task-main' }, h('b', {}, `Relevés ECS · ${SLOTS[i.slot].label.toLowerCase()}`), h('small', {}, `${i.n} / ${i.total} ${i.cl ? 'points + contrôles' : 'points relevés'}${i.oor ? ' · ⚠️ hors limites' : ''}`)),
        i.state === 'done' && i.last ? h('span', { class: 'done-info' }, i.last.initials, ' ', fmtTime(i.last.taken_at)) : badge(i.state));
    }
    if (i.type === 'sem') {
      return h('button', { class: `task ${i.state}`, onclick: () => go('#/semainier') },
        h('span', { class: 'task-ico' }, '📋'),
        h('span', { class: 'task-main' }, h('b', {}, `Semainier · ${i.label.toLowerCase()}`), h('small', {}, `${i.n} / ${i.total} tâches${i.section === 'ouverture' ? ' · avant 10h00' : ''}`)),
        i.state === 'done' ? h('span', { class: 'done-info' }, '✓') : badge(i.state));
    }
    const o = i.obj, isP = i.type === 'point';
    const sub = isP ? [o.zone, limitsText(o)].filter(Boolean).join(' · ') : `${o.items.length} points de contrôle`;
    const right = i.done ? h('span', { class: 'done-info' }, isP ? `${fmtNum(i.done.value)} °C · ` : '', i.done.initials, ' ', fmtTime(i.done.taken_at || i.done.done_at)) : badge(i.state);
    return h('button', { class: `task ${i.state} ${i.done?.out_of_range || i.done?.nok_count ? 'warn' : ''}`, onclick: () => go(isP ? `#/releves/${o.id}` : `#/rondes/${o.id}`) },
      h('span', { class: 'task-ico' }, isP ? '🌡️' : '✅'),
      h('span', { class: 'task-main' }, h('b', {}, isP ? `${o.code} · ${o.label}` : o.name), h('small', {}, freqHint(o), sub ? ` · ${sub}` : '')),
      right);
  };
  const late = open.filter((i) => i.state === 'late').length;
  return h('div', { class: 'view' },
    h('div', { class: 'hello' }, h('h2', {}, `Bonjour ${state.me.name.split(' ')[0]}`), h('p', { class: 'muted cap' }, fmtDayLong(now))),
    h('div', { class: 'stats' },
      h('div', { class: 'stat' }, h('b', {}, open.length), h('span', {}, 'à faire')),
      h('div', { class: `stat ${late ? 'bad' : ''}` }, h('b', {}, late), h('span', {}, 'en retard')),
      h('div', { class: 'stat good' }, h('b', {}, done.length), h('span', {}, "faits aujourd'hui"))),
    h('section', {}, h('h3', {}, 'À faire'), open.length ? open.map(row) : h('p', { class: 'empty' }, '👍 Tout est à jour.')),
    done.length ? h('section', {}, h('h3', {}, "Fait aujourd'hui"), done.map(row)) : null,
    upcoming.length ? h('section', {}, h('h3', {}, 'Plus tard cette semaine / ce mois'), upcoming.map(row)) : null,
    h('div', { class: 'quick' },
      h('button', { class: 'btn', onclick: () => go('#/releves') }, '🌡️ Relevés de température'),
      h('button', { class: 'btn ghost', onclick: () => go('#/semainier') }, '📋 Semainier du jour'),
      h('button', { class: 'btn ghost', onclick: () => go('#/anomalies/nouvelle') }, '⚠️ Signaler une anomalie')));
}

// ------------------------------------------------------------------ relevés
export function viewPoints(params = new URLSearchParams()) {
  const now = new Date();
  const usedSlots = Object.keys(SLOTS).filter((sl) => state.points.some((p) => pointSlots(p).includes(sl)));
  const slot = usedSlots.includes(params.get('c')) ? params.get('c') : usedSlots.length ? slotAt(now, usedSlots) : null;
  const groups = { daily: [], weekly: [], monthly: [] };
  for (const p of state.points) groups[p.frequency].push(p);
  const doneFor = (p) => (pointSlots(p).length ? (pointSlots(p).includes(slot) ? pointDone(p, now, slot) : undefined) : pointDone(p, now));
  const stateFor = (p, d) => {
    if (!pointSlots(p).length) return taskState(p, d, now);
    if (d) return 'done';
    const cur = slotAt(now, pointSlots(p)), sl = pointSlots(p);
    return sl.indexOf(slot) < sl.indexOf(cur) ? 'late' : slot === cur ? 'due' : 'upcoming';
  };
  const card = (p) => {
    const d = doneFor(p); if (d === undefined) return null;
    const st = stateFor(p, d);
    return h('button', { class: `task ${st} ${d?.out_of_range ? 'warn' : ''}`, onclick: () => go(`#/releves/${p.id}${slot && pointSlots(p).length ? `?c=${slot}` : ''}`) },
      h('span', { class: 'task-ico code' }, p.code),
      h('span', { class: 'task-main' }, h('b', {}, p.label), h('small', {}, [p.zone, limitsText(p), p.frequency !== 'daily' ? freqHint(p) : ''].filter(Boolean).join(' · '))),
      d ? h('span', { class: 'done-info' }, h('b', {}, `${fmtNum(d.value)} °C`), h('br'), `${d.initials} ${fmtTime(d.taken_at)}${d.pending ? ' ⏳' : ''}`) : badge(st));
  };
  const tourCl = slot ? state.checklists.find((c) => c.tour_slot === slot) : null;
  const clDone = tourCl && checklistDone(tourCl, now);
  const clCard = tourCl ? h('button', { class: `task ${clDone ? 'done' : 'due'} ${clDone?.nok_count ? 'warn' : ''}`, onclick: () => go(`#/rondes/${tourCl.id}?c=${slot}`) },
    h('span', { class: 'task-ico' }, '✅'),
    h('span', { class: 'task-main' }, h('b', {}, tourCl.name), h('small', {}, tourCl.items.map((i) => i.label).join(' · '))),
    clDone ? h('span', { class: 'done-info' }, clDone.nok_count ? h('b', { class: 'bad-txt' }, `${clDone.nok_count} NOK`) : 'OK', h('br'), `${clDone.initials} ${fmtTime(clDone.done_at)}`) : badge('due')) : null;
  const todoPts = state.points.filter((p) => { const d = doneFor(p); return d === null && stateFor(p, d) !== 'upcoming'; });
  const first = todoPts[0];
  const slotPts = state.points.filter((p) => pointSlots(p).includes(slot));
  const nDone = slotPts.filter((p) => doneFor(p)).length;
  return h('div', { class: 'view' },
    h('div', { class: 'view-head' }, h('h2', {}, 'Relevés de température'),
      first ? h('button', { class: 'btn small', onclick: () => go(`#/releves/${first.id}?tournee=1${slot ? `&c=${slot}` : ''}`) }, `▶ Démarrer la tournée${slot ? ` du ${SLOTS[slot].label.toLowerCase()}` : ''}`)
        : tourCl && !clDone ? h('button', { class: 'btn small', onclick: () => go(`#/rondes/${tourCl.id}?c=${slot}`) }, '▶ Faire les contrôles') : null),
    usedSlots.length ? h('div', { class: 'tabs' }, usedSlots.map((sl) => h('a', { class: sl === slot ? 'on' : '', href: `#/releves?c=${sl}` }, SLOTS[sl].label,
      sl === slotAt(now, usedSlots) ? ' •' : ''))) : null,
    slot ? h('p', { class: 'muted' }, `${nDone} / ${slotPts.length} points relevés ce ${SLOTS[slot].label.toLowerCase()}`) : null,
    clCard ? h('section', {}, h('h3', {}, `Contrôles de la tournée du ${SLOTS[slot].label.toLowerCase()}`), clCard) : null,
    Object.entries(groups).filter(([, a]) => a.length).map(([f, a]) => {
      const cards = a.map(card).filter(Boolean);
      return cards.length ? h('section', {}, h('h3', {}, f === 'daily' ? "Aujourd'hui" : f === 'weekly' ? 'Cette semaine' : 'Ce mois-ci'), cards) : null;
    }),
    !state.points.length ? h('p', { class: 'empty' }, "Aucun point de relevé configuré. Un administrateur peut les ajouter dans Admin.") : null,
    h('p', { class: 'muted center' }, h('a', { href: '#/historique' }, 'Voir l\'historique des relevés')));
}

export function viewReading(id, params) {
  const p = state.points.find((x) => x.id === Number(id));
  if (!p) return h('div', { class: 'view' }, h('p', {}, 'Point introuvable.'));
  const tour = params.get('tournee') === '1';
  const sl = pointSlots(p);
  let slot = sl.length ? (sl.includes(params.get('c')) ? params.get('c') : slotAt(new Date(), sl)) : '';
  const last = pointDone(p, new Date(), slot || null);
  const notDone = (x) => (pointSlots(x).length ? pointSlots(x).includes(slot) && !pointDone(x, new Date(), slot) : !pointDone(x) && taskState(x, null) !== 'upcoming');
  const q = (x) => `?tournee=1${slot ? `&c=${slot}` : ''}`;
  let photo = null;
  const input = h('input', { class: 'big-num', type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: '--,-', 'aria-label': 'Température en °C' });
  const verdict = h('div', { class: 'verdict' });
  const comment = h('textarea', { rows: 2, placeholder: 'Commentaire (obligatoire si hors limites)' });
  const save = h('button', { class: 'btn big', disabled: true }, 'Enregistrer');
  const check = () => {
    const v = parseNum(input.value);
    save.disabled = v === null;
    if (v === null) { verdict.className = 'verdict'; verdict.textContent = limitsText(p) ? `Attendu : ${limitsText(p)}` : ''; return; }
    const bad = outOfRange(p, v);
    verdict.className = `verdict ${bad ? 'bad' : 'good'}`;
    verdict.textContent = bad ? `⚠️ Hors limites (attendu ${limitsText(p)}) — une anomalie sera ouverte` : '✓ Conforme';
  };
  input.addEventListener('input', check);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save.click(); });
  save.addEventListener('click', async () => {
    const v = parseNum(input.value);
    if (v === null || v < -50 || v > 120) return toast('Valeur invalide', 'err');
    if (outOfRange(p, v) && !comment.value.trim()) { comment.focus(); return toast('Ajoute un commentaire : valeur hors limites.', 'err'); }
    save.disabled = true;
    await enqueue({ kind: 'reading', uuid: uuid(), point_id: p.id, slot, value: v, comment: comment.value.trim(), taken_at: new Date().toISOString(), photo });
    toast(`${p.code} : ${fmtNum(v)} °C enregistré`, 'ok');
    if (tour) {
      const idx = state.points.indexOf(p);
      const next = state.points.slice(idx + 1).find(notDone);
      if (next) return go(`#/releves/${next.id}${q()}`);
      const tc = slot && state.checklists.find((c) => c.tour_slot === slot);
      if (tc && !checklistDone(tc)) { toast('Relevés terminés — reste les contrôles', 'ok'); return go(`#/rondes/${tc.id}?c=${slot}`); }
      toast('Tournée terminée 👍', 'ok');
    }
    go(slot ? `#/releves?c=${slot}` : '#/releves');
  });
  setTimeout(() => { check(); input.focus(); }, 30);
  const remaining = tour ? state.points.filter(notDone).length : 0;
  const slotChips = sl.length ? h('div', { class: 'segs' }, sl.map((x) => h('button', { type: 'button', class: `seg ${x === slot ? 'on slot' : ''}`, onclick: () => go(`#/releves/${p.id}?${tour ? 'tournee=1&' : ''}c=${x}`) }, SLOTS[x].label))) : null;
  return h('div', { class: 'view narrow' },
    h('a', { class: 'back', href: slot ? `#/releves?c=${slot}` : '#/releves' }, '‹ Relevés'),
    tour ? h('p', { class: 'muted' }, `Tournée${slot ? ` du ${SLOTS[slot].label.toLowerCase()}` : ''} · ${remaining} point(s) restant(s)`) : null,
    h('div', { class: 'card' },
      h('div', { class: 'point-head' }, h('span', { class: 'code-big' }, p.code), h('div', {}, h('h2', {}, p.label), h('p', { class: 'muted' }, [p.zone, p.kind, freqHint(p)].filter(Boolean).join(' · ')))),
      slotChips,
      p.instruction ? h('p', { class: 'instruction' }, 'ℹ️ ', p.instruction) : null,
      last ? h('p', { class: 'muted' }, `Déjà relevé ${slot ? `ce ${SLOTS[slot].label.toLowerCase()}` : 'sur la période'} : ${fmtNum(last.value)} °C par ${last.initials} à ${fmtTime(last.taken_at)}. Un nouveau relevé s'ajoutera à l'historique.`) : null,
      h('label', { class: 'num-wrap' }, input, h('span', {}, '°C')),
      verdict, comment,
      photoField((id) => { photo = id; }),
      save,
      tour ? h('button', { class: 'btn ghost', onclick: () => {
        const idx = state.points.indexOf(p);
        const next = state.points.slice(idx + 1).find(notDone);
        go(next ? `#/releves/${next.id}${q()}` : slot ? `#/releves?c=${slot}` : '#/releves');
      } }, 'Passer ce point') : null));
}

// ------------------------------------------------------------------ rondes / listes
export function viewChecklists() {
  const now = new Date();
  return h('div', { class: 'view' },
    h('div', { class: 'view-head' }, h('h2', {}, 'Rondes et contrôles'), h('a', { class: 'btn small ghost', href: '#/semainier' }, '📋 Semainier')),
    ['daily', 'weekly', 'monthly'].map((f) => {
      const list = state.checklists.filter((c) => c.frequency === f && !c.tour_slot);
      if (!list.length) return null;
      return h('section', {}, h('h3', {}, FREQ_LABEL[f]), list.map((c) => {
        const d = checklistDone(c, now), st = taskState(c, d, now);
        return h('button', { class: `task ${st} ${d?.nok_count ? 'warn' : ''}`, onclick: () => go(`#/rondes/${c.id}`) },
          h('span', { class: 'task-ico' }, '✅'),
          h('span', { class: 'task-main' }, h('b', {}, c.name), h('small', {}, `${freqHint(c)} · ${c.items.length} points`)),
          d ? h('span', { class: 'done-info' }, d.nok_count ? h('b', { class: 'bad-txt' }, `${d.nok_count} NOK`) : 'OK', h('br'), `${d.initials} ${fmtTime(d.done_at)}${d.pending ? ' ⏳' : ''}`) : badge(st));
      }));
    }),
    !state.checklists.length ? h('p', { class: 'empty' }, 'Aucune liste configurée.') : null);
}

export async function viewRun(id, params = new URLSearchParams()) {
  const c = state.checklists.find((x) => x.id === Number(id));
  if (!c) return h('div', { class: 'view' }, h('p', {}, 'Liste introuvable.'));
  const back = c.tour_slot ? `#/releves?c=${c.tour_slot}` : params.get('from') === 'semainier' ? '#/semainier' : '#/rondes';
  const done = checklistDone(c);
  const draftKey = `draft-run-${c.id}-${periodKey(c.frequency)}`;
  const draft = (await kv.get(draftKey)) || { started_at: new Date().toISOString(), answers: {}, comment: '' };
  const saveDraft = () => kv.set(draftKey, draft);
  const progress = h('div', { class: 'progress' }, h('div'));
  const counter = h('span', { class: 'muted' });
  const required = c.items.filter((i) => i.type === 'check');
  const refresh = () => {
    const n = required.filter((i) => draft.answers[i.id]?.status).length;
    progress.firstChild.style.width = `${required.length ? (n / required.length) * 100 : 100}%`;
    counter.textContent = `${n} / ${required.length} répondus`;
  };
  const itemEl = (it) => {
    const a = (draft.answers[it.id] ||= {});
    const box = h('div', { class: 'item' });
    const extra = h('div', { class: 'item-extra' });
    const commentEl = h('textarea', { rows: 2, placeholder: 'Ce qui ne va pas (obligatoire si NOK)', value: a.comment || '', oninput: (e) => { a.comment = e.target.value; saveDraft(); } });
    const ph = photoField((pid) => { a.photo = pid; saveDraft(); });
    if (a.photo) ph.set(a.photo);
    const tr = treatmentField(a, saveDraft);
    const showExtra = (show) => { extra.replaceChildren(...(show ? [commentEl, tr, ph] : [])); };
    const head = h('div', { class: 'item-head' }, h('b', {}, it.label), it.help ? h('small', { class: 'muted' }, it.help) : null);
    if (it.type === 'check') {
      const btns = ['ok', 'nok', 'na'].map((s) => h('button', { type: 'button', class: `seg ${s} ${a.status === s ? 'on' : ''}`, onclick: () => {
        a.status = s; saveDraft(); btns.forEach((b) => b.classList.toggle('on', b.dataset.s === s)); box.classList.toggle('is-nok', s === 'nok'); showExtra(s === 'nok'); refresh();
        if (s === 'nok') setTimeout(() => commentEl.focus(), 50);
      }, 'data-s': s }, s === 'ok' ? 'OK' : s === 'nok' ? 'NOK' : 'N.A.'));
      box.append(head, h('div', { class: 'segs' }, btns), extra);
      box.classList.toggle('is-nok', a.status === 'nok'); showExtra(a.status === 'nok');
    } else if (it.type === 'number') {
      const lim = limitsText(it, it.unit);
      const v = h('span', { class: 'verdict small' });
      const inp = h('input', { type: 'text', inputmode: 'decimal', value: a.value || '', placeholder: lim || 'Valeur', oninput: (e) => {
        a.value = e.target.value; saveDraft();
        const n = parseNum(a.value), bad = outOfRange(it, n);
        v.className = `verdict small ${n === null ? '' : bad ? 'bad' : 'good'}`; v.textContent = n === null ? '' : bad ? `Hors limites (${lim})` : '✓';
        box.classList.toggle('is-nok', !!bad); showExtra(!!bad);
      } });
      box.append(head, h('div', { class: 'num-line' }, inp, h('span', {}, it.unit), v), extra);
      inp.dispatchEvent(new Event('input'));
    } else {
      box.append(head, h('textarea', { rows: 2, value: a.value || '', oninput: (e) => { a.value = e.target.value; saveDraft(); } }));
    }
    return box;
  };
  const sections = [];
  let cur = null;
  for (const it of c.items) {
    if (!cur || cur.name !== it.section) { cur = { name: it.section, items: [] }; sections.push(cur); }
    cur.items.push(it);
  }
  const gComment = h('textarea', { rows: 2, placeholder: 'Commentaire général (facultatif)', value: draft.comment, oninput: (e) => { draft.comment = e.target.value; saveDraft(); } });
  const submit = h('button', { class: 'btn big', onclick: async () => {
    const missing = required.filter((i) => !draft.answers[i.id]?.status);
    if (missing.length) { toast(`Il reste ${missing.length} point(s) sans réponse.`, 'err'); return; }
    const nokNoComment = c.items.filter((i) => {
      const a = draft.answers[i.id] || {};
      const bad = (i.type === 'check' && a.status === 'nok') || (i.type === 'number' && outOfRange(i, parseNum(a.value)));
      return bad && (!String(a.comment || '').trim() || !a.treatment);
    });
    if (nokNoComment.length) { const a = draft.answers[nokNoComment[0].id] || {}; toast(`${!String(a.comment || '').trim() ? 'Ajoute un commentaire' : 'Choisis le traitement'} : ${nokNoComment[0].label}`, 'err'); return; }
    const answers = c.items.map((i) => {
      const a = draft.answers[i.id] || {};
      return { item_id: i.id, status: a.status, value: i.type === 'number' ? (parseNum(a.value) ?? '') : a.value || '', comment: a.comment || '', photo: a.photo || null,
        treatment: a.treatment || '', ot_number: a.ot_number || '', priority: a.priority || 'M' };
    });
    const nok = answers.filter((a, k) => a.status === 'nok' || (c.items[k].type === 'number' && outOfRange(c.items[k], parseNum(a.value)))).length;
    if (nok && !(await modal('Confirmer', h('p', {}, `${nok} non-conformité(s) : une anomalie sera ouverte pour chacune.`), [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Valider la ronde', value: true }]))) return;
    submit.disabled = true;
    await enqueue({ kind: 'run', uuid: uuid(), checklist_id: c.id, started_at: draft.started_at, done_at: new Date().toISOString(), comment: draft.comment, answers, nok_count: nok });
    await kv.del(draftKey);
    toast(c.tour_slot ? 'Contrôles enregistrés' : 'Ronde enregistrée', 'ok');
    go(back);
  } }, 'Valider la ronde');
  const view = h('div', { class: 'view narrow' },
    h('a', { class: 'back', href: back }, c.tour_slot ? '‹ Relevés' : back === '#/semainier' ? '‹ Semainier' : '‹ Rondes'),
    h('h2', {}, c.name),
    h('p', { class: 'muted' }, freqHint(c), c.description ? ` · ${c.description}` : ''),
    done ? h('div', { class: 'notice' }, `Déjà réalisée sur cette période par ${done.initials} à ${fmtTime(done.done_at)}${done.pending ? ' (en attente d\'envoi)' : ''}. Tu peux en faire une nouvelle si besoin.`) : null,
    h('div', { class: 'sticky-progress' }, progress, counter),
    sections.map((s) => h('section', { class: 'card' }, s.name ? h('h3', {}, s.name) : null, s.items.map(itemEl))),
    gComment, submit,
    h('p', { class: 'muted small center' }, 'Tes réponses sont gardées sur l\'appareil tant que la ronde n\'est pas validée.'));
  refresh();
  view.addEventListener('click', () => setTimeout(refresh, 0));
  return view;
}

// ------------------------------------------------------------------ registre des anomalies
// Suivi détaillé des OT : dans Expansive. Ici : registre du club (constat, traitement, n° d'OT, visa MOD).
const PRIO_LABEL = { haute: 'H', normale: 'M', basse: 'B', urgente: 'H' };
const prioBadge = (p) => h('span', { class: `prio ${p}` }, PRIO_LABEL[p] || p);
function treatmentBadge(a) {
  if (a.treatment === 'fix') return h('span', { class: 'badge done' }, 'Corrigé (See it, Fix it)');
  if (a.treatment === 'ot') return h('span', { class: `badge ${a.status === 'clôturée' ? 'done' : 'due'}` }, a.ot_number ? `OT n° ${a.ot_number}` : a.expansive_sent_at ? 'OT envoyé — n° à reporter' : 'OT à envoyer');
  return h('span', { class: `badge ${a.status === 'clôturée' ? 'done' : 'late'}` }, a.status === 'clôturée' ? 'Clôturée' : 'À traiter');
}
function expansiveLinks() {
  const s = state.settings || {};
  return h('div', { class: 'row-btns' },
    s.expansive_form_url ? h('a', { class: 'btn small ghost', href: s.expansive_form_url, target: '_blank', rel: 'noopener' }, 'Créer un OT Expansive ↗') : null,
    s.expansive_login_url ? h('a', { class: 'btn small ghost', href: s.expansive_login_url, target: '_blank', rel: 'noopener' }, 'Suivi des OT sur Expansive ↗') : null);
}
export async function viewAnomalies(params) {
  const filter = params.get('f') || 'ouvertes';
  let list = [], offline = false;
  try { list = await api(`/api/anomalies?status=${filter === 'closes' ? 'clôturée' : 'ouvertes'}`); await kv.set(`anomalies-${filter}`, list); }
  catch { offline = true; list = (await kv.get(`anomalies-${filter}`)) || []; }
  const pending = state.queue.filter((q) => q.kind === 'anomaly');
  return h('div', { class: 'view' },
    h('div', { class: 'view-head' }, h('h2', {}, 'Registre des anomalies'), h('a', { class: 'btn small', href: '#/anomalies/nouvelle' }, '+ Nouvelle anomalie')),
    expansiveLinks(),
    h('div', { class: 'tabs' },
      h('a', { class: filter === 'ouvertes' ? 'on' : '', href: '#/anomalies' }, 'En cours (à traiter / OT)'),
      h('a', { class: filter === 'closes' ? 'on' : '', href: '#/anomalies?f=closes' }, 'Clôturées')),
    offline ? h('p', { class: 'notice' }, 'Hors connexion : liste de la dernière synchronisation.') : null,
    pending.length && filter === 'ouvertes' ? pending.map((a) => h('div', { class: 'anom pending' }, h('b', {}, a.title), h('small', {}, '⏳ En attente d\'envoi'))) : null,
    list.length ? list.map((a) => h('a', { class: `anom prio-${a.priority} ${a.status === 'clôturée' ? 'closed' : ''}`, href: `#/anomalies/${a.id}` },
      h('div', {}, prioBadge(a.priority), ' ', treatmentBadge(a), h('b', {}, a.title)),
      h('small', {}, `n°${a.id} · ${fmtDateTime(a.created_at)} · ${a.initials}${a.zone ? ' · ' + a.zone : ''}${a.source !== 'manuel' ? ' · ' + a.source : ''}${a.mod_visa_at ? ` · visa MOD ${a.visa_initials}` : ''}`)))
      : h('p', { class: 'empty' }, filter === 'closes' ? 'Aucune anomalie clôturée.' : 'Aucune anomalie en cours 👍'));
}
export function viewNewAnomaly() {
  let photo = null;
  const tr = { priority: 'M' };
  const title = h('input', { type: 'text', placeholder: 'Ex. : fuite sous lavabo vestiaire hommes', maxlength: 200 });
  const zone = h('input', { type: 'text', placeholder: 'Zone / point n°', list: 'zones' });
  const zones = h('datalist', { id: 'zones' }, [...new Set(state.points.map((p) => p.zone).concat(state.checklists.flatMap((c) => c.items.map((i) => i.section))).filter(Boolean))].map((z) => h('option', { value: z })));
  const desc = h('textarea', { rows: 3, placeholder: 'Anomalie constatée, risque, mesure prise…' });
  return h('div', { class: 'view narrow' },
    h('a', { class: 'back', href: '#/anomalies' }, '‹ Registre'),
    h('h2', {}, 'Nouvelle anomalie'),
    h('div', { class: 'card form' },
      h('label', {}, 'Anomalie constatée', title), h('label', {}, 'Zone', zone, zones),
      h('label', {}, 'Commentaire', desc),
      treatmentField(tr),
      photoField((id) => { photo = id; }),
      h('button', { class: 'btn big', onclick: async (e) => {
        if (!title.value.trim()) { title.focus(); return toast('Décris l\'anomalie en une ligne.', 'err'); }
        if (!tr.treatment) return toast('Choisis le traitement : corrigé sur place ou OT Expansive.', 'err');
        e.target.disabled = true;
        await enqueue({ kind: 'anomaly', uuid: uuid(), title: title.value.trim(), zone: zone.value.trim(), description: desc.value.trim(), photo, created_at: new Date().toISOString(), ...tr });
        toast('Anomalie enregistrée', 'ok');
        go('#/anomalies');
      } }, 'Enregistrer')));
}
export async function viewAnomaly(id) {
  let a;
  try { a = await api(`/api/anomalies/${id}`); } catch (e) { return h('div', { class: 'view' }, h('a', { class: 'back', href: '#/anomalies' }, '‹ Registre'), h('p', { class: 'empty' }, e.status === 0 ? 'Le détail nécessite une connexion.' : e.message)); }
  const closed = a.status === 'clôturée';
  const note = h('textarea', { rows: 2, placeholder: 'Action réalisée, intervenant, suite…' });
  const post = async (path, body, msg) => {
    try { await api(path, { method: 'POST', body }); toast(msg, 'ok'); emit('route'); } catch (e) { toast(e.message, 'err'); }
  };
  const tr = { treatment: a.treatment || '', ot_number: a.ot_number || '', priority: { haute: 'H', urgente: 'H', normale: 'M', basse: 'B' }[a.priority] };
  const canSend = !closed && a.treatment !== 'fix' && !a.ot_number && !a.expansive_sent_at && expansiveAvailable();
  const needsTreatment = !closed && !a.expansive_sent_at && (!a.treatment || (a.treatment === 'ot' && !a.ot_number));
  const otNum = h('input', { type: 'text', inputmode: 'numeric', placeholder: "N° reçu par e-mail" });
  return h('div', { class: 'view narrow' },
    h('a', { class: 'back', href: '#/anomalies' }, '‹ Registre'),
    h('div', { class: 'card' },
      h('div', {}, prioBadge(a.priority), ' ', treatmentBadge(a)),
      h('h2', {}, a.title),
      h('p', { class: 'muted' }, `n°${a.id} · ${a.created_name} · ${fmtDateTime(a.created_at)}`, a.zone ? ` · ${a.zone}` : '', a.source !== 'manuel' ? ` · origine : ${a.source}` : ''),
      a.description ? h('p', { class: 'pre' }, a.description) : null,
      photoImg(a.photo),
      closed ? h('div', { class: 'notice good' }, h('b', {}, `Clôturée par ${a.closed_name} le ${fmtDateTime(a.closed_at)}`), h('p', { class: 'pre' }, a.closure_note), photoImg(a.closure_photo)) : null,
      a.mod_visa_at ? h('p', { class: 'good-txt' }, `✓ Visa MOD : ${a.visa_name} le ${fmtDateTime(a.mod_visa_at)}`)
        : isManager() ? h('button', { class: 'btn small ghost', onclick: () => post(`/api/anomalies/${a.id}/visa`, {}, 'Visa MOD enregistré') }, 'Viser (MOD)') : null),
    canSend ? h('section', { class: 'card' }, h('h3', {}, 'Expansive'),
      h('p', { class: 'muted small' }, "Crée l'OT directement chez Expansive, avec la photo, sans ressaisir le formulaire."),
      h('button', { class: 'btn', onclick: () => sendToExpansive(a) }, "🔧 Envoyer l'OT à Expansive")) : null,
    a.expansive_sent_at && !a.ot_number && !closed ? h('section', { class: 'card form' }, h('h3', {}, "N° d'OT Expansive"),
      h('p', { class: 'muted small' }, `OT envoyé le ${fmtDateTime(a.expansive_sent_at)}. Reporte le n° reçu par e-mail.`), otNum,
      h('button', { class: 'btn', onclick: () => otNum.value.trim() ? post(`/api/anomalies/${a.id}/ot-number`, { ot_number: otNum.value.trim() }, 'N° enregistré') : toast('Saisis le n°', 'err') }, 'Enregistrer le n°')) : null,
    needsTreatment ? h('section', { class: 'card form' }, h('h3', {}, canSend ? 'Ou : traitement manuel' : 'Traitement'), treatmentField(tr),
      h('button', { class: 'btn', onclick: () => {
        if (!tr.treatment) return toast('Choisis le traitement.', 'err');
        if (tr.treatment === 'ot' && !tr.ot_number) return toast("Saisis le n° d'OT Expansive.", 'err');
        post(`/api/anomalies/${a.id}/treatment`, tr, 'Traitement enregistré');
      } }, 'Enregistrer le traitement')) : null,
    a.treatment === 'ot' && state.settings?.expansive_login_url ? h('a', { class: 'btn ghost', href: state.settings.expansive_login_url, target: '_blank', rel: 'noopener' }, `Suivre l'OT ${a.ot_number || ''} sur Expansive ↗`) : null,
    a.notes.length ? h('section', {}, h('h3', {}, 'Suivi'), a.notes.map((n) => h('div', { class: 'note' }, h('small', { class: 'muted' }, `${n.user_name} · ${fmtDateTime(n.at)}`), h('p', { class: 'pre' }, n.text)))) : null,
    h('section', { class: 'card form' },
      h('h3', {}, closed ? 'Rouvrir' : 'Note / clôture'),
      note,
      h('div', { class: 'row-btns' },
        closed ? h('button', { class: 'btn ghost', onclick: () => post(`/api/anomalies/${a.id}/note`, { text: note.value.trim(), status: 'ouverte' }, 'Rouverte') }, 'Rouvrir') : [
          h('button', { class: 'btn ghost', onclick: () => note.value.trim() ? post(`/api/anomalies/${a.id}/note`, { text: note.value.trim() }, 'Note ajoutée') : toast('Note vide', 'err') }, 'Ajouter une note'),
          h('button', { class: 'btn', onclick: () => note.value.trim() ? post(`/api/anomalies/${a.id}/note`, { text: note.value.trim(), status: 'clôturée' }, 'Anomalie clôturée') : toast('Décris ce qui a été fait pour clôturer.', 'err') }, 'Clôturer')])));
}

// ------------------------------------------------------------------ historique relevés + courbe
export async function viewHistory(params) {
  const pid = Number(params.get('p') || state.points[0]?.id || 0);
  const days = Number(params.get('j') || 30);
  const from = dayKey(addDays(new Date(), -days + 1));
  let rows;
  try { rows = await api(`/api/readings?from=${from}&point=${pid}`); }
  catch (e) { return h('div', { class: 'view' }, h('a', { class: 'back', href: '#/releves' }, '‹ Relevés'), h('p', { class: 'empty' }, e.status === 0 ? 'Historique indisponible hors connexion.' : e.message)); }
  const p = state.points.find((x) => x.id === pid);
  const sel = h('select', { onchange: (e) => go(`#/historique?p=${e.target.value}&j=${days}`) }, state.points.map((x) => h('option', { value: x.id, selected: x.id === pid }, `${x.code} · ${x.label}`)));
  const per = h('select', { onchange: (e) => go(`#/historique?p=${pid}&j=${e.target.value}`) }, [7, 30, 90, 365].map((n) => h('option', { value: n, selected: n === days }, `${n} jours`)));
  const valid = rows.filter((r) => !r.voided_by);
  return h('div', { class: 'view' },
    h('a', { class: 'back', href: '#/releves' }, '‹ Relevés'),
    h('h2', {}, 'Historique des relevés'),
    h('div', { class: 'filters' }, sel, per),
    p ? chart(valid, p, from) : null,
    h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Date'), h('th', {}, 'Créneau'), h('th', {}, 'Valeur'), h('th', {}, 'Par'), h('th', {}, 'Commentaire'), isManager() ? h('th', {}) : null)),
      h('tbody', {}, rows.map((r) => h('tr', { class: `${r.out_of_range ? 'bad' : ''} ${r.voided_by ? 'voided' : ''}` },
        h('td', {}, fmtDateTime(r.taken_at)), h('td', {}, SLOTS[r.slot]?.label || ''), h('td', {}, `${fmtNum(r.value)} °C`), h('td', {}, r.initials),
        h('td', {}, r.comment, r.voided_by ? h('small', { class: 'muted' }, ` Annulé par ${r.voided_name} : ${r.voided_reason}`) : ''),
        isManager() ? h('td', {}, r.voided_by ? '' : h('button', { class: 'link', onclick: async () => {
          const inp = h('input', { type: 'text', placeholder: 'Motif (ex. erreur de saisie)' });
          const ok = await modal('Annuler ce relevé ?', h('div', {}, h('p', {}, `${fmtNum(r.value)} °C le ${fmtDateTime(r.taken_at)}. Le relevé reste visible barré dans l'historique.`), inp),
            [{ label: 'Retour', class: 'ghost', value: false }, { label: 'Annuler le relevé', class: 'danger', onclick: async () => {
              if (!inp.value.trim()) { toast('Motif obligatoire', 'err'); return false; }
              try { await api(`/api/readings/${r.id}/void`, { method: 'POST', body: { reason: inp.value.trim() } }); return true; } catch (e) { toast(e.message, 'err'); return false; }
            } }]);
          if (ok) emit('route');
        } }, 'Annuler')) : null))),
      !rows.length ? h('tbody', {}, h('tr', {}, h('td', { colspan: 6, class: 'empty' }, 'Aucun relevé sur la période.'))) : null));
}
function chart(rows, p, from) {
  const narrow = window.innerWidth < 600, W = narrow ? 360 : 640, H = narrow ? 220 : 200, L = 30, R = 8, T = 10, B = 22;
  const t0 = parseDay(from).getTime() - 12 * 3600000, t1 = Date.now();
  const vals = rows.map((r) => r.value).concat([p.min, p.max].filter((x) => x !== null));
  if (!vals.length) return null;
  let lo = Math.floor(Math.min(...vals) - 3), hi = Math.ceil(Math.max(...vals) + 3);
  const x = (t) => L + ((t - t0) / (t1 - t0)) * (W - L - R), y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const ns = 'http://www.w3.org/2000/svg', el = (tag, a) => { const e = document.createElementNS(ns, tag); for (const k in a) e.setAttribute(k, a[k]); return e; };
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': `Courbe ${p.code}` });
  // zone conforme
  const okLo = p.min ?? lo, okHi = p.max ?? hi;
  svg.append(el('rect', { x: L, y: y(okHi), width: W - L - R, height: Math.max(0, y(okLo) - y(okHi)), class: 'ok-band' }));
  for (let v = lo; v <= hi; v += Math.max(1, Math.round((hi - lo) / 5))) {
    svg.append(el('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'grid' }));
    const t = el('text', { x: L - 4, y: y(v) + 4, 'text-anchor': 'end', class: 'axis' }); t.textContent = v; svg.append(t);
  }
  [p.min, p.max].forEach((v) => { if (v !== null) svg.append(el('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'limit' })); });
  const pts = rows.slice().sort((a, b) => a.taken_at.localeCompare(b.taken_at));
  if (pts.length > 1) svg.append(el('polyline', { points: pts.map((r) => `${x(new Date(r.taken_at).getTime())},${y(r.value)}`).join(' '), class: 'line' }));
  for (const r of pts) {
    const c = el('circle', { cx: x(new Date(r.taken_at).getTime()), cy: y(r.value), r: 3.5, class: r.out_of_range ? 'dot bad' : 'dot' });
    const tt = el('title', {}); tt.textContent = `${fmtDateTime(r.taken_at)} : ${fmtNum(r.value)} °C (${r.initials})`; c.append(tt); svg.append(c);
  }
  const l1 = el('text', { x: L, y: H - 6, class: 'axis' }); l1.textContent = fmtDate(t0 + 12 * 3600000);
  const l2 = el('text', { x: W - R, y: H - 6, 'text-anchor': 'end', class: 'axis' }); l2.textContent = "aujourd'hui";
  svg.append(l1, l2);
  return h('div', { class: 'card chart-card' }, h('small', { class: 'muted' }, `${p.code} · ${p.label} · zone verte = conforme (${limitsText(p)})`), svg);
}
