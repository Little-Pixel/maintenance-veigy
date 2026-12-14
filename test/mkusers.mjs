import bcrypt from 'bcryptjs';
import { db } from '../src/db.js';
const h = bcrypt.hashSync('test1234', 10);
for (const [l,n,i,r] of [['admin','Alexis Muffat','AM','admin'],['tech','Jean Technicien','JT','tech'],['mgr','Marie Manager','MM','manager']])
  db.prepare("INSERT OR IGNORE INTO users (login,name,initials,role,pass_hash,must_change) VALUES (?,?,?,?,?,0)").run(l,n,i,r,h);
console.log('ok');
