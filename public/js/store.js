// Stockage local (IndexedDB) : référentiel en cache, file d'envoi hors ligne, brouillons, photos.
const DB_NAME = 'maintenance', DB_VER = 1;
let dbp;
function open() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('kv');
      d.createObjectStore('outbox', { keyPath: 'uuid' });
      d.createObjectStore('photos', { keyPath: 'uuid' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await open();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then((v) => { out = v; });
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const kv = {
  get: (k) => tx('kv', 'readonly', (s) => req(s.get(k))),
  set: (k, v) => tx('kv', 'readwrite', (s) => { s.put(v, k); }),
  del: (k) => tx('kv', 'readwrite', (s) => { s.delete(k); }),
};
export const outbox = {
  add: (item) => tx('outbox', 'readwrite', (s) => { s.put({ ...item, queued_at: new Date().toISOString() }); }),
  all: () => tx('outbox', 'readonly', (s) => req(s.getAll())),
  remove: (uuids) => tx('outbox', 'readwrite', (s) => { uuids.forEach((u) => s.delete(u)); }),
  update: (item) => tx('outbox', 'readwrite', (s) => { s.put(item); }),
};
export const photos = {
  add: (uuid, blob) => tx('photos', 'readwrite', (s) => { s.put({ uuid, blob, uploaded: false }); }),
  get: (uuid) => tx('photos', 'readonly', (s) => req(s.get(uuid))),
  pending: () => tx('photos', 'readonly', (s) => req(s.getAll())).then((a) => a.filter((p) => !p.uploaded)),
  markUploaded: (uuid) => tx('photos', 'readwrite', async (s) => {
    const p = await req(s.get(uuid)); if (p) s.put({ uuid, uploaded: true, at: Date.now() });
  }),
  // Les photos envoyées depuis plus de 2 jours n'ont plus besoin d'être gardées sur l'appareil.
  prune: () => tx('photos', 'readwrite', async (s) => {
    for (const p of await req(s.getAll())) if (p.uploaded && Date.now() - (p.at || 0) > 2 * 86400000) s.delete(p.uuid);
  }),
};
export async function clearAll() {
  const d = await open(); d.close(); dbp = null;
  await new Promise((res) => { const r = indexedDB.deleteDatabase(DB_NAME); r.onsuccess = r.onerror = r.onblocked = () => res(); });
}

export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// Réduit une photo (iPhone : 4000 px, plusieurs Mo) à 1600 px JPEG avant stockage.
export async function shrinkImage(file, max = 1600) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.8));
  } finally { URL.revokeObjectURL(url); }
}
