// Usage : node src/cli.js create-admin <identifiant> "<Nom>" <INITIALES>
// Le mot de passe est saisi au clavier (jamais en argument).
import bcrypt from 'bcryptjs';
import readline from 'node:readline';
import { db, audit } from './db.js';

function ask(q, hidden) {
  return new Promise((res) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(s); else rl.output.write(''); };
    rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write('\n'); res(a); });
  });
}
const [cmd, login, name, initials] = process.argv.slice(2);
if (cmd === 'has-admin') process.exit(db.prepare("SELECT 1 FROM users WHERE role = 'admin' AND active = 1").get() ? 0 : 1);
if (cmd !== 'create-admin' || !login || !name || !initials) {
  console.log('Usage : node src/cli.js create-admin <identifiant> "<Nom>" <INITIALES>');
  process.exit(1);
}
const p1 = await ask('Mot de passe (8 caractères min.) : ', true);
const p2 = await ask('Confirme le mot de passe : ', true);
if (p1 !== p2 || p1.length < 8) { console.log('Mots de passe différents ou trop courts.'); process.exit(1); }
const hash = bcrypt.hashSync(p1, 10);
const ex = db.prepare('SELECT id FROM users WHERE login = ?').get(login.toLowerCase());
if (ex) db.prepare("UPDATE users SET pass_hash = ?, role = 'admin', active = 1, must_change = 0 WHERE id = ?").run(hash, ex.id);
else db.prepare("INSERT INTO users (login, name, initials, role, pass_hash, must_change) VALUES (?,?,?,'admin',?,0)").run(login.toLowerCase(), name, initials.toUpperCase(), hash);
audit(null, 'admin créé (console)', { login });
console.log(`Compte administrateur « ${login.toLowerCase()} » prêt.`);
