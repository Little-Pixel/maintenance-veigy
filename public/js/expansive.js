// Création d'un OT Expansive depuis l'appli, via l'API publique du formulaire « all-clubs » (sans connexion).
// L'appel part du navigateur (Expansive autorise les autres origines). Expansive ne renvoie pas le n° d'OT :
// il arrive par e-mail au demandeur et se reporte ensuite dans le registre.
import { h, toast, modal, api, state, emit } from './core.js';
import { kv, photos } from './store.js';

function endpoint() {
  const u = state.settings?.expansive_form_url || '';
  const m = u.match(/^(https?:\/\/[^/]+)\/external\/work-order-form\/([^/]+)\/(\d+)/);
  return m ? { base: `${m[1]}/api/work_order_form/external/${m[2]}`, site: m[3] } : null;
}
async function getJson(url) {
  const r = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error(`Expansive ${r.status}`);
  return r.json();
}
async function lists(ep) {
  const cached = await kv.get('expansive-lists');
  if (cached && cached.site === ep.site && Date.now() - cached.at < 7 * 86400000) return cached;
  const [types, prios, locs] = await Promise.all([
    getJson(`${ep.base}/work_order_form_request_types`), getJson(`${ep.base}/work_order_priorities`), getJson(`${ep.base}/locations?filter[site_id]=${ep.site}`)]);
  const flat = [];
  const walk = (n, p = '') => { for (const c of n || []) { flat.push({ id: c.id, path: p + c.name, leaf: !(c.children || []).length }); walk(c.children, p + c.name + ' › '); } };
  walk(locs.data);
  const out = { site: ep.site, at: Date.now(), types: types.data.filter((t) => t.enabled !== false).map((t) => ({ id: t.id, name: t.name })),
    prios: prios.data.map((p) => ({ id: p.id, name: p.name })), locs: flat };
  await kv.set('expansive-lists', out);
  return out;
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
// Mots du club → emplacements Expansive
const LOC_HINTS = [
  [/vestiaire.*(homme|masc)|hommes/, 'male changing room'], [/vestiaire.*(femme|fem)|femmes/, 'female changing room'], [/famil/, 'family changing room'],
  [/pmr|handicap/, 'disabled toilets'], [/local ecs|ecs|ballon|chaufferie|boucle|legionel|cta|ventil|chauffage/, 'hvac plant room'],
  [/local (technique )?piscine|filtre|bac tampon/, 'pool plant room'], [/piscine|bassin/, 'pool'], [/jacuzzi|spa|hammam|sauna/, 'spa retreat'],
  [/accueil|reception/, 'reception main area'], [/gym|plateau|cardio|muscu/, 'gym'], [/parking/, 'car park'], [/badminton/, 'badminton'],
  [/padel/, 'padel'], [/squash/, 'squash'], [/tennis/, 'tennis courts indoor'], [/kids|enfant/, 'dl kids'], [/bureau/, 'david lloyd offices'],
  [/cuisine/, 'kitchen'], [/bar|club ?room|restaurant/, 'club room'], [/toit|terrasse/, 'roof'], [/couloir/, 'corridors']];
const TYPE_HINTS = [
  [/legionel|ecs|eau|fuite|robinet|douche|wc|toilette|plomb|evier|lavabo|chasse/, 'water & plumbing'], [/piscine|bassin|filtre|chlore|ph\b/, 'swimming pools'],
  [/incendie|extincteur|baes|alarme|desenfum|sprinkler/, 'fire protection'], [/electri|prise|eclairage|lumiere|ampoule|disjonct|neon/, 'electrical'],
  [/porte|serrure|badge|acces|ferme-porte/, 'doors & access'], [/chauffage|clim|ventil|cta|temperature air/, 'heating & air'], [/sauna|hammam|vapeur/, 'sauna & steam'],
  [/poubelle|dechet|carton/, 'waste'], [/nuisible|rat|souris|insecte|guepe/, 'pest control'], [/evacuation|siphon|bouche/, 'drainage'], [/camera|alarme intrusion|securite/, 'security'],
  [/tapis|velo|appareil|machine|haltere/, 'gym equipment'], [/ascenseur/, 'lifts']];
function guess(list, text, hints, field) {
  const t = norm(text);
  for (const [re, key] of hints) if (re.test(t)) { const hit = list.find((x) => norm(x[field]).includes(key)); if (hit) return hit.id; }
  return null;
}
const PRIO_MAP = { haute: 'bc2', urgente: 'bc1 - critical', normale: 'bc3', basse: 'bc4' };

export const expansiveAvailable = () => !!endpoint();

// a = anomalie de l'appli (NOK, hors limites…) ; opts.direct = nouvel OT saisi directement (a.id absent).
export async function sendToExpansive(a, opts = {}) {
  const ep = endpoint();
  if (!ep) return toast("Lien du formulaire Expansive non configuré (Admin › Réglages).", 'err');
  let L;
  try { L = await lists(ep); } catch { return toast("Expansive injoignable (réseau ?). Réessaie plus tard ou utilise le formulaire.", 'err'); }
  const text = `${a.zone} ${a.title} ${a.description} ${a.source}`;
  const summary = h('input', { type: 'text', value: a.title.slice(0, 150), maxlength: 190 });
  const desc = h('textarea', { rows: 4, placeholder: 'Ce qui ne va pas, où exactement, risque…', value: opts.direct ? (a.description || '') : [a.description, a.zone ? `Zone : ${a.zone}` : '', `Signalé par ${a.created_name} le ${new Date(a.created_at).toLocaleString('fr-FR')} — appli maintenance Veigy`].filter(Boolean).join('\n') });
  if (opts.direct) summary.placeholder = 'Ex. : fuite sous lavabo vestiaire hommes';
  const locId = guess(L.locs, text, LOC_HINTS, 'path') || L.locs.find((x) => norm(x.path).includes('general area'))?.id;
  const loc = h('select', {}, h('option', { value: '' }, '— Choisir l\'emplacement —'), L.locs.map((x) => h('option', { value: x.id, selected: x.id === locId }, x.path)));
  const typeId = guess(L.types, text, TYPE_HINTS, 'name') || L.types.find((x) => /buildings/i.test(x.name))?.id;
  const type = h('select', {}, L.types.map((x) => h('option', { value: x.id, selected: x.id === typeId }, x.name)));
  const pid = L.prios.find((x) => norm(x.name).startsWith(PRIO_MAP[a.priority] || 'bc3'))?.id;
  const prio = h('select', {}, L.prios.map((x) => h('option', { value: x.id, selected: x.id === pid }, x.name)));
  const withPhoto = h('input', { type: 'checkbox', checked: !!a.photo });
  let localPhoto = null;
  const photoBox = opts.direct && opts.photoField ? opts.photoField((id) => { localPhoto = id; }) : null;
  if (opts.direct) { summary.addEventListener('change', () => {
    const t = `${summary.value} ${desc.value}`;
    const l = guess(L.locs, t, LOC_HINTS, 'path'); if (l) loc.value = l;
    const ty = guess(L.types, t, TYPE_HINTS, 'name'); if (ty) type.value = ty;
  }); }
  const email = state.settings?.expansive_email || '';
  const ok = await modal("Créer l'OT sur Expansive", h('div', { class: 'form' },
    h('label', {}, 'Résumé', summary), h('label', {}, 'Description', desc),
    h('label', {}, 'Emplacement (Veigy)', loc), h('label', {}, 'Type de demande', type), h('label', {}, 'Priorité Expansive', prio),
    a.photo ? h('label', { class: 'check' }, withPhoto, ' Joindre la photo') : null, photoBox,
    h('p', { class: 'muted small' }, `Demandeur : ${state.me.name} — ${email}. Le n° d'OT se rattache tout seul quand Expansive est connecté (sinon il arrive par e-mail sur cette adresse).`)),
  [{ label: 'Annuler', class: 'ghost', value: false }, { label: "Envoyer l'OT", onclick: () => {
    if (!summary.value.trim()) { toast('Résumé obligatoire', 'err'); return false; }
    if (!loc.value) { toast("Choisis l'emplacement", 'err'); return false; }
    return true;
  } }]);
  if (!ok) return;
  const build = async (photo) => {
    const fd = new FormData();
    fd.append('requester_name', `${state.me.name} (appli maintenance)`);
    fd.append('requester_email', email);
    fd.append('site_id', ep.site);
    fd.append('primary_location_id', loc.value);
    fd.append('work_order_priority_id', prio.value);
    fd.append('work_order_form_request_type_id', type.value);
    fd.append('summary', summary.value.trim());
    fd.append('description', desc.value.trim());
    if (photo && localPhoto) {
      const p = await photos.get(localPhoto);
      if (p?.blob) fd.append('files[0]', p.blob, 'photo.jpg');
    } else if (photo && a.photo) {
      const blob = await fetch(`/api/photos/${a.photo}`, { credentials: 'same-origin' }).then((r) => (r.ok ? r.blob() : null)).catch(() => null);
      if (blob) fd.append('files[0]', blob, `photo-anomalie-${a.id}.jpg`);
    }
    return fd;
  };
  let res, photoDropped = false;
  try {
    const wantPhoto = withPhoto.checked || !!localPhoto;
    res = await fetch(ep.base, { method: 'POST', body: await build(wantPhoto), headers: { Accept: 'application/json' } });
    if (res.status === 422 && wantPhoto) {
      const msg = await res.text();
      if (/file/i.test(msg)) { photoDropped = true; res = await fetch(ep.base, { method: 'POST', body: await build(false), headers: { Accept: 'application/json' } }); }
      else throw new Error(msg);
    }
  } catch (e) { return toast(`Envoi impossible : ${e.message.slice(0, 120)}`, 'err'); }
  if (res.status !== 201 && res.status !== 200) {
    let m = `Erreur Expansive ${res.status}`;
    try { const j = await res.json(); if (j.message) m = [].concat(j.message).join(' '); } catch { /* */ }
    return toast(m, 'err');
  }
  const L2 = (sel) => sel.options[sel.selectedIndex]?.text || '';
  try {
    if (opts.direct) await api('/api/expansive/sent', { method: 'POST', body: { summary: summary.value.trim(), description: desc.value.trim(), zone: L2(loc) } });
    else await api(`/api/anomalies/${a.id}/expansive`, { method: 'POST', body: { summary: summary.value.trim(), detail: `${L2(prio)} · ${L2(loc)} · ${L2(type)}${photoDropped ? ' (photo non acceptée)' : ''}` } });
  } catch { /* l'OT est parti : on ne bloque pas */ }
  toast(photoDropped ? 'OT envoyé à Expansive (sans la photo)' : 'OT envoyé à Expansive ✓', 'ok');
  emit('route');
}
