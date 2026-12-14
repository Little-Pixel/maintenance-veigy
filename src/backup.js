// Sauvegarde à chaud de la base SQLite (cohérente même pendant l'utilisation).
import { db, DATA_DIR } from './db.js';
import path from 'node:path';
const out = process.argv[2] || path.join(DATA_DIR, 'maintenance-backup.db');
await db.backup(out);
console.log(out);
