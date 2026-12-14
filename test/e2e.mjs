import { createRequire } from 'module'; const puppeteer = createRequire('/opt/npm-tools/')('puppeteer');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const URL = 'http://localhost:8090';
const b = await puppeteer.launch({ args: ['--no-sandbox'] });
const ctx = await b.createBrowserContext();
const p = await ctx.newPage();
await p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
p.on('pageerror', (e) => console.log('PAGEERR', e.message));
p.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLE', m.text()); });
const shot = (n) => p.screenshot({ path: `/tmp/mt/shots/${n}.png`, fullPage: true });
const click = async (text, sel = 'button,a') => {
  const ok = await p.evaluate((t, s) => { const el = [...document.querySelectorAll(s)].find((e) => e.textContent.includes(t) && e.offsetParent !== null); if (el) el.click(); return !!el; }, text, sel);
  if (!ok) console.log('NOT FOUND', text); await sleep(400);
};
await p.goto(URL); await sleep(800);
await p.type('input[autocomplete=username]', 'tech'); await p.type('input[type=password]', 'test1234');
await click('Se connecter'); await sleep(1200);
await shot('01-accueil');
await p.goto(URL + '/#/releves'); await sleep(600); await shot('02-releves');
await click('Démarrer la tournée'); await sleep(500);
await shot('03-saisie');
await p.type('.big-num', '47,5'); await sleep(200); await shot('04-hors-limites');
await click('Enregistrer'); await sleep(300);
console.log('toast?', await p.evaluate(() => document.querySelector('.toast')?.textContent));
await p.type('textarea', 'Ballon en relance, revérifier dans 1 h'); await click('Enregistrer'); await sleep(800);
console.log('after save hash', await p.evaluate(() => location.hash));
// hors ligne
await p.setOfflineMode(true); await sleep(300);
await p.type('.big-num', '55'); await click('Enregistrer'); await sleep(800);
console.log('hash', await p.evaluate(() => location.hash), 'sync', await p.evaluate(() => document.querySelector('.sync').textContent));
await p.goto(URL + '/#/rondes').catch(() => {}); await sleep(800);
await shot('05-rondes-offline');
await p.evaluate(() => { location.hash = '#/rondes/1'; }); await sleep(800);
// répondre : tout OK sauf le 2e NOK
await p.evaluate(() => { document.querySelectorAll('.item').forEach((it, i) => { const s = it.querySelector(i === 1 ? '.seg.nok' : '.seg.ok'); s?.click(); }); });
await sleep(300);
const nums = await p.$$('.num-line input'); await nums[0].type('1,1'); await nums[1].type('7,4');
await p.evaluate(() => { const t = document.querySelector('.item.is-nok textarea'); t.value = 'BAES hall HS'; t.dispatchEvent(new Event('input')); });
await shot('06-ronde');
await click('Valider la ronde'); await sleep(500);
const m = await p.$('.modal'); if (m) { await shot('06b-confirm'); await click('Valider la ronde', '.modal button'); }
await sleep(800);
console.log('sync offline', await p.evaluate(() => document.querySelector('.sync').textContent));
await p.evaluate(() => { location.hash = '#/'; }); await sleep(600); await shot('07-accueil-offline');
await p.setOfflineMode(false); await p.evaluate(() => window.dispatchEvent(new Event('online'))); await sleep(2000);
console.log('sync online', await p.evaluate(() => document.querySelector('.sync').textContent));
await p.evaluate(() => { location.hash = '#/anomalies'; }); await sleep(1000); await shot('08-anomalies');
await p.evaluate(() => { location.hash = '#/semainier'; }); await sleep(1000); await shot('09-semainier');
await p.evaluate(() => { location.hash = '#/anomalies/nouvelle'; }); await sleep(600);
await p.type('input[type=text]', 'Fuite robinet douche 3'); await click('urgente'); await click('Enregistrer'); await sleep(1500);
await p.evaluate(() => { location.hash = '#/historique'; }); await sleep(1000); await shot('10-historique');

// manager sur desktop
const ctx2 = await b.createBrowserContext(); const q = await ctx2.newPage(); await q.setViewport({ width: 1280, height: 860 });
q.on('pageerror', (e) => console.log('PAGEERR2', e.message));
await q.goto(URL); await sleep(600);
await q.type('input[autocomplete=username]', 'admin'); await q.type('input[type=password]', 'test1234');
await q.evaluate(() => document.querySelector('form').requestSubmit()); await sleep(1200);
await q.goto(URL + '/#/pilotage'); await sleep(1200); await q.screenshot({ path: '/tmp/mt/shots/11-pilotage.png', fullPage: true });
await q.goto(URL + '/#/pilotage/validation'); await sleep(1000); await q.screenshot({ path: '/tmp/mt/shots/12-validation.png', fullPage: true });
await q.evaluate(() => document.querySelector('a.anom')?.click()); await sleep(1000); await q.screenshot({ path: '/tmp/mt/shots/13-ronde-detail.png', fullPage: true });
await q.goto(URL + '/#/admin?t=listes&id=1'); await sleep(1000); await q.screenshot({ path: '/tmp/mt/shots/14-admin-liste.png', fullPage: true });
await q.goto(URL + '/#/admin'); await sleep(800);
await q.type('input[placeholder="Prénom Nom"]', 'Jérôme Dupont'); await q.select('.form.inline select', 'tech');
await q.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Créer').click()); await sleep(800);
await q.screenshot({ path: '/tmp/mt/shots/15-admin-temp.png' });
await q.goto(URL + '/#/semainier'); await sleep(1000); await q.screenshot({ path: '/tmp/mt/shots/16-semainier-desktop.png', fullPage: true });
await b.close();
