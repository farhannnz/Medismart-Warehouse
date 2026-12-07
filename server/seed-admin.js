'use strict';
/* Makes the first warehouse admin on a fresh server and prints the password once.
   Usage: node seed-admin.js [username]   (default username: admin)
   Does nothing if an owner already exists. */
const crypto = require('crypto');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');

(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const username = (process.argv[2] || 'admin').toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(username)) { console.error('Bad username'); process.exit(1); }
  await pool.query(`create table if not exists auth_users(uid text primary key, email text unique not null, hash text not null, created timestamptz default now())`);
  await pool.query(`create table if not exists docs(path text primary key, coll text not null, id text not null, data jsonb not null, ver bigint not null default 1, updated timestamptz default now())`);
  const own = await pool.query(`select 1 from docs where path='config/owner'`);
  if (own.rows.length) { console.log('An owner already exists. Nothing changed.'); await pool.end(); return; }
  const pw = crypto.randomBytes(12).toString('base64').replace(/[+/=]/g, '').slice(0, 12) + '#7';
  const uid = crypto.randomBytes(15).toString('base64').replace(/[+/=]/g, 'x').slice(0, 20);
  await pool.query('insert into auth_users(uid,email,hash) values($1,$2,$3)', [uid, username + '@u.medismart.app', await bcrypt.hash(pw, 11)]);
  const put = (path, data) => pool.query(`insert into docs(path,coll,id,data) values($1,$2,$3,$4)`, [path, path.slice(0, path.lastIndexOf('/')), path.slice(path.lastIndexOf('/') + 1), JSON.stringify(data)]);
  await put('users/' + uid, { username, name: 'Administrator', app: 'warehouse', role: 'Admin', shopId: '', rights: {}, active: true, at: Date.now(), by: 'seed' });
  await put('config/owner', { uid, at: Date.now() });
  console.log('Warehouse admin created.\nUsername: ' + username + '\nPassword: ' + pw);
  await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
