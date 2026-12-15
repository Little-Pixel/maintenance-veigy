// OT Expansive : NOK à envoyer, création d'OT, et suivi des OT du club lus dans Expansive.
import { h, toast, modal, api, state, emit, fmtDateTime, fmtDate, isManager } from './core.js';
import { kv } from './store.js';
import { sendToExpansive, expansiveAvailable } from './expansive.js';
import { photoField } from './views-terrain.js';

const go = (hash) => { location.hash = hash; };
const ageDays = (d) => Math.max(0, Math.floor((Date.now() - new Date(d).getTime()) / 86400000));
const bc = (p) => (String(p || '').match(/^(BC\d)/) || [])[1] || (p ? String(p).split(' ')[0] : '');
const prioClass = (p) => ({ BC1: 'urgente', BC2: 'haute', BC3: 'normale', BC4: 'basse' }[bc(p)] || 'normale');

export function newOT() {
  if (!expansiveAvailable()) return toast('Lien du formulaire Expansive non configuré (Admin › Réglages).', 'err');
  return sendToExpansive({ title: '', description: '', zone: '', priority: 'normale', created_name: state.me.name, created_at: new Date().toISOString() }, { direct: true, photoField });
}

async function connect() {
  const user = h('input', { type: 'email', autocomplete: 'username', placeholder: 'prenom.nom@davidlloyd.fr' });
  const pass = h('input', { type: 'password', autocomplete: 'current-password' });
  const ok = await modal('Connecter Expansive', h('div', { class: 'form' },
    h('p', { class: 'muted small' }, "Tes identifiants Expansive habituels. Le mot de passe n'est pas enregistré : l'appli garde seulement la session, jusqu'à ce qu'Expansive la fasse expirer."),
    h('label', {}, 'E-mail / identifiant Expansive', user), h('label', {}, 'Mot de passe', pass)),
  [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Se connecter', onclick: async () => {
    try {
      const r = await api('/api/expansive/login', { method: 'POST', body: { username: user.value.trim(), password: pass.value } });
      pass.value = '';
      if (r.otp_required) {
        const code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', placeholder: '123456' });
        const ok2 = await modal('Code de vérification', h('div', { class: 'form' }, h('p', {}, "Saisis le code de ton application d'authentification."), code),
          [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Valider', onclick: async () => {
            try { await api('/api/expansive/otp', { method: 'POST', body: { otp: code.value.trim() } }); return true; } catch (e) { toast(e.message, 'err'); return false; }
          } }]);
        if (!ok2) return true;
      }
      toast(`Expansive connecté (${r.user})`, 'ok');
      return true;
    } catch (e) { pass.value = ''; toast(e.message, 'err'); return false; }
  } }]);
  if (ok) emit('route');
}

function woDetail(w, origin, linked) {
  modal(`${w.ref} — ${w.summary}`, h('div', {},
    h('p', {}, h('span', { class: `prio ${prioClass(w.priority)}` }, bc(w.priority)), ' ', h('span', { class: 'badge due' }, w.state)),
    h('p', { class: 'muted' }, [w.location, w.engineer ? `Intervenant : ${w.engineer}` : '', w.contractor].filter(Boolean).join(' · ')),
    h('p', { class: 'muted small' }, `Créé le ${fmtDateTime(w.created_at)}${w.due_date ? ` · échéance ${fmtDate(w.due_date)}` : ''}${w.completed_at ? ` · réalisé le ${fmtDateTime(w.completed_at)}` : ''}`),
    linked ? h('p', { class: 'notice' }, `Issu de l'appli : ${linked.source} — ${linked.title}`) : null,
    w.description ? h('p', { class: 'pre' }, w.description) : null,
    origin ? h('a', { class: 'btn ghost', href: `${origin}/work-order/${w.id}`, target: '_blank', rel: 'noopener' }, 'Ouvrir dans Expansive ↗') : null),
  [{ label: 'Fermer', value: null }]);
}

export async function viewOT(params) {
  let d, offline = false;
  try { d = await api('/api/expansive'); await kv.set('expansive-view', d); }
  catch { offline = true; d = (await kv.get('expansive-view')) || { items: [], local: [] }; }
  if (params.get('nouveau') === '1') setTimeout(() => { history.replaceState(null, '', '#/anomalies'); newOT(); }, 50);
  const tab = params.get('t') || 'attente';
  const pendingQueue = state.queue.filter((q) => q.kind === 'run' && q.nok_count);
  const toSend = (d.local || []).filter((a) => !a.expansive_sent_at && !a.ot_number);
  const waitingNum = (d.local || []).filter((a) => a.expansive_sent_at && !a.ot_number);
  const linkedBy = new Map((d.local || []).filter((a) => a.ot_number).map((a) => [String(a.ot_number), a]));
  const items = d.items || [];
  const counts = { attente: items.filter((w) => w.bucket === 'attente').length, 'en cours': items.filter((w) => w.bucket === 'en cours').length, 'réalisé': items.filter((w) => w.bucket === 'réalisé').length };
  const list = items.filter((w) => w.bucket === (tab === 'realise' ? 'réalisé' : tab === 'cours' ? 'en cours' : 'attente'));
  const post = async (path, body, msg) => { try { await api(path, { method: 'POST', body }); toast(msg, 'ok'); emit('route'); } catch (e) { toast(e.message, 'err'); } };

  const statusCard = h('section', { class: `card ex-status ${d.connected ? 'ok' : 'off'}` },
    d.connected ? [
      h('p', {}, h('b', {}, '● Expansive connecté'), ` — compte ${d.user}`, h('br'), h('small', { class: 'muted' }, d.last_sync ? `Actualisé ${fmtDateTime(d.last_sync)} · automatique toutes les 15 min` : 'Première synchronisation en cours…')),
      d.error ? h('p', { class: 'bad-txt small' }, d.error) : null,
      h('div', { class: 'row-btns' },
        h('button', { class: 'btn small ghost', onclick: async (e) => { e.target.disabled = true; await post('/api/expansive/refresh', {}, 'OT actualisés'); } }, '⟳ Actualiser'),
        isManager() ? h('button', { class: 'btn small ghost', onclick: () => post('/api/expansive/logout', {}, 'Session Expansive fermée') }, 'Déconnecter') : null)]
      : [h('p', {}, h('b', {}, '○ Expansive non connecté'), d.error ? h('small', { class: 'bad-txt' }, ` (${d.error})`) : null),
        h('p', { class: 'muted small' }, 'Pour suivre les OT ici, un agent connecte la session Expansive (à refaire quand elle expire).'),
        h('button', { class: 'btn small', onclick: connect }, 'Connecter Expansive')]);

  return h('div', { class: 'view' },
    h('div', { class: 'view-head' }, h('h2', {}, 'OT Expansive'), h('button', { class: 'btn small', onclick: newOT }, '+ Nouvel OT')),
    offline ? h('p', { class: 'notice' }, 'Hors connexion : données de la dernière synchronisation.') : statusCard,
    toSend.length || pendingQueue.length ? h('section', {}, h('h3', {}, `À envoyer à Expansive (${toSend.length})`),
      pendingQueue.length ? h('p', { class: 'muted small' }, `⏳ ${pendingQueue.length} ronde(s) avec NOK en attente de synchronisation.`) : null,
      toSend.map((a) => h('div', { class: `anom prio-${a.priority}` },
        h('div', {}, h('span', { class: `prio ${a.priority}` }, { haute: 'H', urgente: 'H', normale: 'M', basse: 'B' }[a.priority] || 'M'), h('b', {}, a.title)),
        h('small', {}, `${fmtDateTime(a.created_at)} · ${a.initials}${a.source && a.source !== 'manuel' ? ' · ' + a.source : ''}${a.zone ? ' · ' + a.zone : ''}`),
        a.description ? h('small', { class: 'pre' }, a.description) : null,
        h('div', { class: 'row-btns' },
          h('button', { class: 'btn small', onclick: () => sendToExpansive(a) }, "🔧 Créer l'OT"),
          h('button', { class: 'btn small ghost', onclick: async () => {
            const n = h('textarea', { rows: 2, placeholder: 'Ce qui a été fait' });
            const ok = await modal('Corrigé sur place', h('div', {}, h('p', {}, a.title), n), [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Corrigé (See it, Fix it)', value: true }]);
            if (ok) post(`/api/anomalies/${a.id}/fixed`, { note: n.value.trim() }, 'Noté comme corrigé');
          } }, '✔ Corrigé sur place'))))) : null,
    waitingNum.length ? h('section', {}, h('h3', {}, 'Envoyés — en attente du n° Expansive'),
      waitingNum.map((a) => h('div', { class: 'anom pending' }, h('b', {}, a.title), h('small', {}, `Envoyé le ${fmtDateTime(a.expansive_sent_at)} · le n° se rattache tout seul à la prochaine actualisation`),
        h('button', { class: 'link', onclick: async () => {
          const n = h('input', { type: 'text', inputmode: 'numeric', placeholder: 'ex. 238500' });
          const ok = await modal("N° d'OT Expansive", h('div', {}, h('p', {}, a.title), n), [{ label: 'Annuler', class: 'ghost', value: false }, { label: 'Enregistrer', value: true }]);
          if (ok && n.value.trim()) post(`/api/anomalies/${a.id}/ot-number`, { ot_number: n.value.trim().replace(/^#/, '') }, 'N° enregistré');
        } }, 'Saisir le n° à la main')))) : null,
    h('div', { class: 'tabs' },
      h('a', { class: tab === 'attente' ? 'on' : '', href: '#/anomalies' }, `⏳ En attente (${counts.attente})`),
      h('a', { class: tab === 'cours' ? 'on' : '', href: '#/anomalies?t=cours' }, `🔄 En cours (${counts['en cours']})`),
      h('a', { class: tab === 'realise' ? 'on' : '', href: '#/anomalies?t=realise' }, `🏁 Réalisés 30 j (${counts['réalisé']})`)),
    list.length ? list.map((w) => {
      const linked = linkedBy.get(String(w.id));
      return h('button', { class: `anom wo prio-${prioClass(w.priority)}`, onclick: () => woDetail(w, d.origin, linked) },
        h('div', {}, h('span', { class: `prio ${prioClass(w.priority)}` }, bc(w.priority)), h('b', {}, `${w.ref} ${w.summary}`)),
        h('small', {}, [w.state, w.location, w.engineer, w.bucket === 'réalisé' ? `réalisé le ${fmtDate(w.completed_at)}` : `ouvert depuis ${ageDays(w.created_at)} j`].filter(Boolean).join(' · '),
          linked ? h('span', { class: 'good-txt' }, ` · depuis l'appli (${linked.source})`) : null));
    }) : h('p', { class: 'empty' }, d.connected || items.length ? 'Aucun OT dans cette liste.' : 'Connecte Expansive pour afficher les OT du club.'),
    d.origin ? h('p', { class: 'muted small center' }, h('a', { href: `${d.origin}/dashboard`, target: '_blank', rel: 'noopener' }, 'Tableau de bord Expansive ↗')) : null);
}
