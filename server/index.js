'use strict';
/* Medismart own server (replaces Firebase for the shop + warehouse apps).
   - Login: username@u.medismart.app + password (bcrypt), signed token (JWT)
   - Storage: one Postgres table `docs` (path -> JSON document), same paths the apps already use
   - Rules: the same rules as firestore.rules, checked here (see authorize())
   - Live link: WebSocket /ws pushes document and query changes
   Config comes from the environment (DATABASE_URL, JWT_SECRET, PORT, GEMINI_API_KEY optional). */
const express = require('express');
const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 24) { console.error('JWT_SECRET missing or too short'); process.exit(1); }
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 12 });
const EMAIL_RE = /^[a-z0-9][a-z0-9._-]{2,29}@u\.medismart\.app$/;

/* ------------------------------------------------------------------ storage helpers */
async function init() {
  await pool.query(`create table if not exists auth_users(uid text primary key, email text unique not null, hash text not null, created timestamptz default now())`);
  await pool.query(`create table if not exists docs(path text primary key, coll text not null, id text not null, data jsonb not null, ver bigint not null default 1, updated timestamptz default now())`);
  await pool.query(`create index if not exists docs_coll on docs(coll)`);
}
function split(path) { const i = path.lastIndexOf('/'); return { coll: path.slice(0, i), id: path.slice(i + 1) }; }
function okPath(p) { return typeof p === 'string' && p.length < 400 && /^[A-Za-z0-9_~.\-]+(\/[A-Za-z0-9_~.\-]+)*$/.test(p) && p.split('/').length % 2 === 0; }
function okColl(p) { return typeof p === 'string' && p.length < 400 && /^[A-Za-z0-9_~.\-]+(\/[A-Za-z0-9_~.\-]+)*$/.test(p) && p.split('/').length % 2 === 1; }
function uid20() { return crypto.randomBytes(15).toString('base64').replace(/[+/=]/g, 'x').slice(0, 20); }
function fixTs(v) {
  if (Array.isArray(v)) return v.map(fixTs);
  if (v && typeof v === 'object') { if (v.__ts === true) return Date.now(); const o = {}; for (const k of Object.keys(v)) o[k] = fixTs(v[k]); return o; }
  return v;
}
/* a lookup that remembers answers for one request (rules read profiles / shops many times) */
function memo(runner) {
  const m = new Map();
  return async (path) => { if (!m.has(path)) m.set(path, runner(path)); return m.get(path); };
}
const readDoc = (c) => async (path) => { const r = await c.query('select data, ver from docs where path=$1', [path]); return r.rows[0] ? { data: r.rows[0].data, ver: Number(r.rows[0].ver) } : null; };

/* ------------------------------------------------------------------ rules (same as firestore.rules) */
async function authorize(op, path, uid, resource, newData, q) {
  const seg = path.split('/');
  const prof = uid ? await q('users/' + uid) : null, p = prof ? prof.data : null;
  const active = !!(p && p.active === true);
  const isWh = active && p.app === 'warehouse';
  const isOwner = isWh && p.role === 'Admin';
  const isShopUser = active && p.app === 'shop';
  const isShopAdmin = isShopUser && p.role === 'Admin';
  const R = resource || {}, N = newData || {};
  if (seg[0] === 'config' && seg[1] === 'owner' && seg.length === 2) {
    if (op === 'read') return true;
    if (op === 'create') return !!uid && !(await q('config/owner')) && N.uid === uid;
    return false;
  }
  if (!uid) return false;
  if (seg[0] === 'users' && seg.length === 2) {
    if (op === 'read') return uid === seg[1] || isOwner || (isWh && R.app === 'warehouse') || (isShopUser && R.shopId === p.shopId);
    if (op === 'create') return (uid === seg[1] && !(await q('config/owner')) && N.app === 'warehouse' && N.role === 'Admin') || isOwner ||
      (isShopAdmin && N.app === 'shop' && N.shopId === p.shopId && N.role === 'Staff');
    if (op === 'update') return isOwner || (isShopAdmin && R.shopId === p.shopId && R.role === 'Staff' && N.shopId === p.shopId && N.role === 'Staff' && N.app === 'shop');
    return false;
  }
  if (seg[0] === 'shops') {
    if (seg.length === 2) { if (op === 'read') return isWh || (isShopUser && p.shopId === seg[1]); return isOwner; }
    if (seg.length === 4 && seg[2] === 'days') {
      if (op === 'read') return isWh || (isShopUser && p.shopId === seg[1]);
      return isShopUser && p.shopId === seg[1];
    }
    return false;
  }
  if (seg[0] === 'apps' && seg.length >= 2) {
    const doc = seg[1];
    let shopDocOk = false;
    if (isShopUser) { const sh = await q('shops/' + p.shopId); shopDocOk = !!(sh && sh.data.active === true && sh.data.doc === doc); }
    if (op === 'read') return (isWh && doc === 'warehouse') || isOwner || shopDocOk;
    return (isWh && doc === 'warehouse') || shopDocOk;
  }
  if (seg[0] === 'exchange' && seg.length === 2) {
    if (op === 'read') return isWh || (isShopUser && (seg[1] === 'catalog' || R.shopId === p.shopId));
    if (op === 'create') return isWh || (isShopUser && N.shopId === p.shopId);
    if (op === 'update') return isWh || (isShopUser && R.shopId === p.shopId && N.shopId === p.shopId);
    return false;
  }
  return false;
}

/* ------------------------------------------------------------------ queries */
async function runQuery(c, coll, where) {
  const params = [coll]; let sql = 'select id, data, ver from docs where coll=$1';
  for (const w of where || []) {
    const f = String(w[0]), op = w[1], v = w[2];
    if (!/^[A-Za-z0-9_.]+$/.test(f)) throw httpErr(400, 'invalid-argument', 'bad field');
    params.push(f); const kf = '$' + params.length;
    if (op === '==') { params.push(JSON.stringify(v === undefined ? null : v)); sql += ` and data->${kf} = $${params.length}::jsonb`; }
    else if (op === '>=' || op === '<=' || op === '>' || op === '<') { params.push(String(v)); sql += ` and data->>${kf} ${op} $${params.length}`; }
    else throw httpErr(400, 'invalid-argument', 'bad operator');
  }
  sql += ' order by id limit 50000';
  return (await c.query(sql, params)).rows.map(r => ({ id: r.id, data: r.data, ver: Number(r.ver) }));
}
async function readableQuery(c, uid, coll, where) {
  const rows = await runQuery(c, coll, where), q = memo(readDoc(c)), out = [];
  for (const r of rows) if (await authorize('read', coll + '/' + r.id, uid, r.data, null, q)) out.push(r);
  return out;
}
function httpErr(status, code, message) { const e = new Error(message || code); e.status = status; e.code = code; return e; }

/* ------------------------------------------------------------------ live link (WebSocket) */
const conns = new Set();
async function evalSub(conn, sub) {
  const c = pool, q = memo(readDoc(c));
  if (sub.kind === 'doc') {
    const d = await q(sub.path);
    let ok = !!d && await authorize('read', sub.path, conn.uid, d.data, null, q);
    const ver = ok ? d.ver : 0;
    if (sub.ver === ver && sub.sent) return;
    sub.ver = ver; sub.sent = true;
    send(conn, { t: 'doc', id: sub.id, exists: ok, data: ok ? d.data : null, ver });
    return;
  }
  const rows = await readableQuery(c, conn.uid, sub.coll, sub.where), now = new Map(), changes = [];
  for (const r of rows) {
    now.set(r.id, r.ver);
    if (!sub.last.has(r.id)) changes.push({ type: 'added', id: r.id, data: r.data, ver: r.ver });
    else if (sub.last.get(r.id) !== r.ver) changes.push({ type: 'modified', id: r.id, data: r.data, ver: r.ver });
  }
  for (const id of sub.last.keys()) if (!now.has(id)) changes.push({ type: 'removed', id });
  sub.last = now;
  if (changes.length || !sub.sent) { sub.sent = true; send(conn, { t: 'q', id: sub.id, changes }); }
}
function send(conn, msg) { try { if (conn.ws.readyState === 1) conn.ws.send(JSON.stringify(msg)); } catch (e) { /* closed */ } }
function queueEval(conn, sub) {
  sub.chain = (sub.chain || Promise.resolve()).then(() => evalSub(conn, sub)).catch(e => console.warn('sub', e.message));
  return sub.chain;
}
function broadcast(paths) {
  const colls = new Set(paths.map(p => split(p).coll)), set = new Set(paths);
  for (const conn of conns) for (const sub of conn.subs.values()) {
    if (sub.kind === 'doc' ? set.has(sub.path) : colls.has(sub.coll)) queueEval(conn, sub);
  }
}

/* ------------------------------------------------------------------ app */
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '80mb' }));
const fails = new Map();   /* login brake: 12 wrong tries per 5 minutes per ip+username */
function brake(key, bad) {
  const now = Date.now(), r = (fails.get(key) || []).filter(t => now - t < 300000);
  if (bad) { r.push(now); fails.set(key, r); } else if (!fails.has(key)) return false;
  return r.length >= 12;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of fails) if (!v.some(t => now - t < 300000)) fails.delete(k); }, 600000).unref();

function who(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return null;
  try { return jwt.verify(h.slice(7), SECRET).uid; } catch (e) { return null; }
}
function wrap(fn) {
  return (req, res) => Promise.resolve(fn(req, res)).catch(e => {
    if (!e.status) console.error(e);
    res.status(e.status || 500).json({ error: { code: e.code || 'internal', message: e.status ? e.message : 'Server error' } });
  });
}
const sign = (uid) => jwt.sign({ uid }, SECRET, { expiresIn: '60d' });

app.get('/api/health', wrap(async (req, res) => { await pool.query('select 1'); res.json({ ok: true }); }));

/* ---- auth */
app.post('/api/auth/signin', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), pw = String(req.body.password || '');
  const key = req.ip + '|' + email;
  if (brake(key, false)) throw httpErr(429, 'auth/too-many-requests', 'Too many tries');
  const r = await pool.query('select uid, hash from auth_users where email=$1', [email]);
  const ok = r.rows[0] && await bcrypt.compare(pw, r.rows[0].hash);
  if (!ok) { brake(key, true); throw httpErr(401, 'auth/invalid-credential', 'Wrong username or password'); }
  fails.delete(key);
  res.json({ uid: r.rows[0].uid, email, token: sign(r.rows[0].uid) });
}));
app.get('/api/auth/me', wrap(async (req, res) => {
  const uid = who(req); if (!uid) throw httpErr(401, 'auth/invalid-credential', 'Sign in again');
  const r = await pool.query('select email from auth_users where uid=$1', [uid]);
  if (!r.rows[0]) throw httpErr(401, 'auth/user-not-found', 'Sign in again');
  res.json({ uid, email: r.rows[0].email });
}));
/* creating a login: the first warehouse admin (before any owner exists), the warehouse admin, or a shop admin */
app.post('/api/auth/signup', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), pw = String(req.body.password || '');
  if (!EMAIL_RE.test(email)) throw httpErr(400, 'auth/invalid-email', 'Bad username');
  if (pw.length < 6) throw httpErr(400, 'auth/weak-password', 'Use at least 6 characters');
  const q = memo(readDoc(pool)), caller = who(req);
  let allowed = !(await q('config/owner'));
  if (!allowed && caller) {
    const p = (await q('users/' + caller));
    allowed = !!(p && p.data.active === true && p.data.role === 'Admin' && (p.data.app === 'warehouse' || p.data.app === 'shop'));
  }
  if (!allowed) throw httpErr(403, 'permission-denied', 'Not allowed');
  const uid = uid20(), hash = await bcrypt.hash(pw, 11);
  try { await pool.query('insert into auth_users(uid,email,hash) values($1,$2,$3)', [uid, email, hash]); }
  catch (e) { if (e.code === '23505') throw httpErr(409, 'auth/email-already-in-use', 'That username is already taken'); throw e; }
  res.json({ uid, email, token: sign(uid) });
}));
app.post('/api/auth/password', wrap(async (req, res) => {
  const uid = who(req); if (!uid) throw httpErr(401, 'auth/invalid-credential', 'Sign in again');
  const oldP = String(req.body.oldPassword || ''), newP = String(req.body.newPassword || '');
  if (newP.length < 6) throw httpErr(400, 'auth/weak-password', 'Use at least 6 characters');
  const r = await pool.query('select hash from auth_users where uid=$1', [uid]);
  if (!r.rows[0] || !(await bcrypt.compare(oldP, r.rows[0].hash))) throw httpErr(401, 'auth/invalid-credential', 'Wrong password');
  await pool.query('update auth_users set hash=$2 where uid=$1', [uid, await bcrypt.hash(newP, 11)]);
  res.json({ ok: true });
}));
/* an admin sets a new password for someone (warehouse admin: anyone; shop admin: staff of the same shop) */
app.post('/api/auth/reset', wrap(async (req, res) => {
  const caller = who(req); if (!caller) throw httpErr(401, 'auth/invalid-credential', 'Sign in again');
  const target = String(req.body.uid || ''), pw = String(req.body.password || '');
  if (pw.length < 6) throw httpErr(400, 'auth/weak-password', 'Use at least 6 characters');
  const q = memo(readDoc(pool)), me = await q('users/' + caller), t = await q('users/' + target);
  if (!me || !t || me.data.active !== true || me.data.role !== 'Admin') throw httpErr(403, 'permission-denied', 'Not allowed');
  const owner = me.data.app === 'warehouse';
  if (!owner && !(me.data.app === 'shop' && t.data.shopId === me.data.shopId && t.data.role === 'Staff')) throw httpErr(403, 'permission-denied', 'Not allowed');
  await pool.query('update auth_users set hash=$2 where uid=$1', [target, await bcrypt.hash(pw, 11)]);
  res.json({ ok: true });
}));

/* ---- documents */
app.post('/api/fs/get', wrap(async (req, res) => {
  const path = req.body.path; if (!okPath(path)) throw httpErr(400, 'invalid-argument', 'bad path');
  const uid = who(req), q = memo(readDoc(pool)), d = await q(path);
  if (!d || !(await authorize('read', path, uid, d.data, null, q))) {
    if (d && !uid) throw httpErr(401, 'permission-denied', 'Sign in');
    return res.json({ exists: false });
  }
  res.json({ exists: true, data: d.data, ver: d.ver });
}));
app.post('/api/fs/query', wrap(async (req, res) => {
  const coll = req.body.coll; if (!okColl(coll)) throw httpErr(400, 'invalid-argument', 'bad collection');
  const uid = who(req); if (!uid) throw httpErr(401, 'permission-denied', 'Sign in');
  res.json({ docs: await readableQuery(pool, uid, coll, req.body.where) });
}));
app.post('/api/fs/commit', wrap(async (req, res) => {
  const uid = who(req); if (!uid) throw httpErr(401, 'permission-denied', 'Sign in');
  const reads = Array.isArray(req.body.reads) ? req.body.reads : [], writes = Array.isArray(req.body.writes) ? req.body.writes : [];
  if (writes.length > 1000) throw httpErr(400, 'invalid-argument', 'too many writes');
  const c = await pool.connect(), touched = [];
  try {
    await c.query('begin');
    const q = memo(readDoc(c));                       /* rules see the state from before this commit */
    for (const r of reads) {
      if (!okPath(r.path)) throw httpErr(400, 'invalid-argument', 'bad path');
      const row = (await c.query('select ver from docs where path=$1 for update', [r.path])).rows[0];
      if ((row ? Number(row.ver) : 0) !== Number(r.ver || 0)) { await c.query('rollback'); return res.json({ conflict: true }); }
    }
    for (const w of writes) {
      if (!okPath(w.path)) throw httpErr(400, 'invalid-argument', 'bad path');
      const { coll, id } = split(w.path);
      const cur = (await c.query('select data, ver from docs where path=$1 for update', [w.path])).rows[0];
      if (w.op === 'delete') {
        if (!(await authorize('delete', w.path, uid, cur && cur.data, null, q))) throw httpErr(403, 'permission-denied', 'Not allowed');
        await c.query('delete from docs where path=$1', [w.path]); touched.push(w.path); continue;
      }
      if (w.op === 'create' && cur) throw httpErr(409, 'already-exists', 'Document exists');
      if (w.op === 'update' && !cur) throw httpErr(404, 'not-found', 'No document to update');
      let data = fixTs(w.data && typeof w.data === 'object' ? w.data : {});
      if (w.op === 'update') data = Object.assign({}, cur.data, data);
      const kind = cur ? 'update' : 'create';
      if (!(await authorize(kind, w.path, uid, cur && cur.data, data, q))) throw httpErr(403, 'permission-denied', 'Not allowed');
      await c.query(`insert into docs(path,coll,id,data,ver) values($1,$2,$3,$4,1)
        on conflict(path) do update set data=excluded.data, ver=docs.ver+1, updated=now()`, [w.path, coll, id, JSON.stringify(data)]);
      touched.push(w.path);
    }
    await c.query('commit');
  } catch (e) { try { await c.query('rollback'); } catch (x) { /* already */ } throw e; }
  finally { c.release(); }
  res.json({ ok: true });
  if (touched.length) broadcast(touched);
}));

/* ---- supplier-bill reader (was the Vercel function api/bill-ai.js) */
app.post('/api/bill-ai', wrap(async (req, res) => {
  if (!who(req)) throw httpErr(401, 'permission-denied', 'Sign in');
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw httpErr(501, 'unimplemented', 'GEMINI_API_KEY is not set on the server');
  const body = req.body;
  if (!body || !Array.isArray(body.contents) || body.contents.length !== 1) throw httpErr(400, 'invalid-argument', 'Bad request');
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: body.contents, generationConfig: { responseMimeType: 'application/json', temperature: 0 } })
  });
  res.status(r.status).type('json').send(await r.text());
}));

/* ------------------------------------------------------------------ start */
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
server.on('upgrade', (req, socket, head) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname !== '/ws') return socket.destroy();
  let uid = null; try { uid = jwt.verify(u.searchParams.get('token') || '', SECRET).uid; } catch (e) { /* anonymous */ }
  if (!uid) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
  wss.handleUpgrade(req, socket, head, ws => {
    const conn = { ws, uid, subs: new Map(), alive: true };
    conns.add(conn);
    ws.on('pong', () => { conn.alive = true; });
    ws.on('message', raw => {
      let m; try { m = JSON.parse(raw); } catch (e) { return; }
      if (m.t === 'sub') {
        if (conn.subs.size > 60) return;
        let sub;
        if (m.kind === 'doc' && okPath(m.path)) sub = { id: m.id, kind: 'doc', path: m.path, ver: -1, sent: false };
        else if (m.kind === 'query' && okColl(m.coll) && Array.isArray(m.where) && m.where.length < 8) sub = { id: m.id, kind: 'query', coll: m.coll, where: m.where, last: new Map(), sent: false };
        if (sub) { conn.subs.set(m.id, sub); queueEval(conn, sub); }
      } else if (m.t === 'unsub') conn.subs.delete(m.id);
    });
    ws.on('close', () => conns.delete(conn));
    ws.on('error', () => conns.delete(conn));
  });
});
setInterval(() => { for (const conn of conns) { if (!conn.alive) { conn.ws.terminate(); conns.delete(conn); continue; } conn.alive = false; try { conn.ws.ping(); } catch (e) { /* gone */ } } }, 25000).unref();

init().then(() => server.listen(Number(process.env.PORT || 3000), '127.0.0.1', () => console.log('medismart server on', process.env.PORT || 3000)))
  .catch(e => { console.error(e); process.exit(1); });
