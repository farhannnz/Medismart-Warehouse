/* Medismart VPS backend: a small Firebase-compatible client (firebase.auth(), firebase.firestore()) that talks to our own
   server (/api and /ws on the same host). Loaded by backend.js instead of the Firebase scripts when the app runs on the VPS.
   Only the parts of the Firebase API that cloud.js uses are implemented. Same file in the shop and the warehouse app. */
(function () {
'use strict';
var BASE = (window.MS_VPS_API || '') + '/api', AUTH_KEY = 'ms_vps_auth' + ((location.pathname.split('/')[1] || '').match(/^(shop|warehouse)$/) ? '_' + RegExp.$1 : '');
function rid() { var a = new Uint8Array(15); crypto.getRandomValues(a); return btoa(String.fromCharCode.apply(null, a)).replace(/[+/=]/g, 'x').slice(0, 20); }
function mkErr(code, msg) { var e = new Error(msg || code); e.code = code; return e; }

/* ---------------- http ---------------- */
function http(path, body, token, method) {
  var h = { 'Content-Type': 'application/json' }; if (token) h.Authorization = 'Bearer ' + token;
  return fetch(BASE + path, { method: method || 'POST', headers: h, body: method === 'GET' ? undefined : JSON.stringify(body || {}) }).then(function (r) {
    return r.text().then(function (t) {
      var j = null; try { j = t ? JSON.parse(t) : {}; } catch (e) { j = null; }
      if (!r.ok) { var er = (j && j.error) || {}; throw mkErr(er.code || (r.status === 401 || r.status === 403 ? 'permission-denied' : 'unavailable'), er.message || ('Server error ' + r.status)); }
      return j || {};
    });
  }, function () { throw mkErr('unavailable', 'network request failed (offline)'); });
}

/* ---------------- auth ---------------- */
var apps = {}, defaultApp = null;
function Auth(app, persist) {
  this.app = app; this.persist = persist; this.cbs = []; this.currentUser = null; this.ready = null;
  var self = this;
  if (persist) {
    var s = null; try { s = JSON.parse(localStorage.getItem(AUTH_KEY) || 'null'); } catch (e) { s = null; }
    if (s && s.token) {
      this.token = s.token; this.currentUser = this._user(s.uid, s.email);
      /* a rejected token means signed out; a network error keeps the user (offline start) */
      this.ready = http('/auth/me', null, s.token, 'GET').catch(function (e) { if (e.code && e.code !== 'unavailable') { self._set(null); } });
    }
  }
}
Auth.prototype._user = function (uid, email) {
  var self = this;
  return {
    uid: uid, email: email, _pw: '',
    reauthenticateWithCredential: function (cred) { var u = this; return http('/auth/signin', { email: email, password: cred.password }).then(function () { u._pw = cred.password; }); },
    updatePassword: function (np) { return http('/auth/password', { oldPassword: this._pw, newPassword: np }, self.token); }
  };
};
Auth.prototype._set = function (s) {
  if (s) { this.token = s.token; this.currentUser = this._user(s.uid, s.email); if (this.persist) try { localStorage.setItem(AUTH_KEY, JSON.stringify(s)); } catch (e) { } }
  else { this.token = null; this.currentUser = null; if (this.persist) try { localStorage.removeItem(AUTH_KEY); } catch (e) { } }
  var u = this.currentUser; this.cbs.slice().forEach(function (f) { try { f(u); } catch (e) { console.error(e); } });
  if (this.persist && defaultDb) defaultDb._ws.reset();
};
Auth.prototype.onAuthStateChanged = function (cb) {
  var self = this, on = true;
  Promise.resolve(this.ready).then(function () { if (on) cb(self.currentUser); });
  this.cbs.push(cb);
  return function () { on = false; self.cbs = self.cbs.filter(function (f) { return f !== cb; }); };
};
Auth.prototype.signInWithEmailAndPassword = function (email, pw) {
  var self = this;
  return http('/auth/signin', { email: email, password: pw }).then(function (r) { self._set(r); return { user: self.currentUser }; });
};
Auth.prototype.createUserWithEmailAndPassword = function (email, pw) {
  var self = this, main = defaultApp && defaultApp.auth();
  /* the signed-in admin's token authorises making a login for somebody else */
  return http('/auth/signup', { email: email, password: pw }, main && main.token).then(function (r) { self._set(r); return { user: self.currentUser }; });
};
Auth.prototype.resetUserPassword = function (uid, pw) { return http('/auth/reset', { uid: uid, password: pw }, this.token); };
Auth.prototype.signOut = function () { this._set(null); return Promise.resolve(); };
Auth.prototype.setPersistence = function () { return Promise.resolve(); };

/* ---------------- firestore ---------------- */
function Snap(db, path, exists, data, ver) {
  this.id = path.slice(path.lastIndexOf('/') + 1); this.ref = new DocRef(db, path); this.exists = !!exists; this._d = data; this.ver = ver || 0;
  this.metadata = { hasPendingWrites: false, fromCache: false };
}
Snap.prototype.data = function () { return this.exists ? JSON.parse(JSON.stringify(this._d)) : undefined; };

function DocRef(db, path) { this._db = db; this.path = path; this.id = path.slice(path.lastIndexOf('/') + 1); }
DocRef.prototype.get = function () {
  var db = this._db, p = this.path;
  return http('/fs/get', { path: p }, db._token()).then(function (r) { return new Snap(db, p, r.exists, r.data, r.ver); });
};
DocRef.prototype.set = function (data) { return this._db._commit([], [{ op: 'set', path: this.path, data: data }]); };
DocRef.prototype.update = function (data) { return this._db._commit([], [{ op: 'update', path: this.path, data: data }]); };
DocRef.prototype.delete = function () { return this._db._commit([], [{ op: 'delete', path: this.path }]); };
DocRef.prototype.collection = function (n) { return new Query(this._db, this.path + '/' + n, []); };
DocRef.prototype.onSnapshot = function (cb, err) { return this._db._ws.subDoc(this, cb, err); };

function QSnap(db, docs, changes) {
  this._db = db; this.docs = docs; this.size = docs.length; this.empty = !docs.length; this._ch = changes || docs.map(function (d) { return { type: 'added', doc: d }; });
}
QSnap.prototype.forEach = function (f) { this.docs.forEach(f); };
QSnap.prototype.docChanges = function () { return this._ch; };

function Query(db, coll, where) { this._db = db; this.coll = coll; this.where_ = where; this.path = coll; }
Query.prototype.where = function (f, op, v) { return new Query(this._db, this.coll, this.where_.concat([[f, op, v]])); };
Query.prototype.doc = function (id) { return new DocRef(this._db, this.coll + '/' + (id || rid())); };
Query.prototype.add = function (data) { var ref = this.doc(); return this._db._commit([], [{ op: 'create', path: ref.path, data: data }]).then(function () { return ref; }); };
Query.prototype.get = function () {
  var db = this._db, coll = this.coll;
  return http('/fs/query', { coll: coll, where: this.where_ }, db._token()).then(function (r) {
    return new QSnap(db, r.docs.map(function (d) { return new Snap(db, coll + '/' + d.id, true, d.data, d.ver); }));
  });
};
Query.prototype.onSnapshot = function (cb, err) { return this._db._ws.subQuery(this, cb, err); };

function Db() { this._ws = new Live(this); }
Db.prototype._token = function () { var a = defaultApp && defaultApp.auth(); return a && a.token; };
Db.prototype.settings = function () { };
Db.prototype.collection = function (n) { return new Query(this, n, []); };
Db.prototype.doc = function (p) { return new DocRef(this, p); };
Db.prototype._commit = function (reads, writes) {
  return http('/fs/commit', { reads: reads, writes: writes }, this._token());
};
Db.prototype.batch = function () {
  var db = this, w = [];
  var b = {
    set: function (ref, d) { w.push({ op: 'set', path: ref.path, data: d }); return b; },
    update: function (ref, d) { w.push({ op: 'update', path: ref.path, data: d }); return b; },
    delete: function (ref) { w.push({ op: 'delete', path: ref.path }); return b; },
    commit: function () { return db._commit([], w).then(function (r) { if (r.conflict) throw mkErr('aborted', 'conflict'); }); }
  };
  return b;
};
Db.prototype.runTransaction = function (fn) {
  var db = this, tries = 0;
  function attempt() {
    var reads = {}, writes = [];
    var tx = {
      get: function (ref) {
        return http('/fs/get', { path: ref.path }, db._token()).then(function (r) { reads[ref.path] = r.exists ? r.ver : 0; return new Snap(db, ref.path, r.exists, r.data, r.ver); });
      },
      set: function (ref, d) { writes.push({ op: 'set', path: ref.path, data: d }); return tx; },
      update: function (ref, d) { writes.push({ op: 'update', path: ref.path, data: d }); return tx; },
      delete: function (ref) { writes.push({ op: 'delete', path: ref.path }); return tx; }
    };
    return Promise.resolve(fn(tx)).then(function (out) {
      var rl = Object.keys(reads).map(function (p) { return { path: p, ver: reads[p] }; });
      return db._commit(rl, writes).then(function (r) {
        if (r.conflict) { if (++tries < 6) return attempt(); throw mkErr('aborted', 'Too much contention on these documents'); }
        return out;
      });
    });
  }
  return attempt();
};

/* live updates over a WebSocket (reconnects by itself and re-asks for everything) */
function Live(db) { this.db = db; this.ws = null; this.subs = {}; this.open = false; this.retry = 1000; this.timer = null; }
Live.prototype._url = function () {
  var t = this.db._token(); if (!t) return null;
  var base = window.MS_VPS_API || (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host;
  base = base.replace(/^http/, 'ws');
  return base + '/ws?token=' + encodeURIComponent(t);
};
Live.prototype._connect = function () {
  var self = this; if (self.ws || self.timer) return;
  var u = self._url(); if (!u) return;
  var ws; try { ws = new WebSocket(u); } catch (e) { return self._later(); }
  self.ws = ws;
  ws.onopen = function () { self.open = true; self.retry = 1000; Object.keys(self.subs).forEach(function (id) { self._send(self.subs[id], true); }); };
  ws.onmessage = function (ev) { var m; try { m = JSON.parse(ev.data); } catch (e) { return; } var s = self.subs[m.id]; if (s) s.on(m); };
  ws.onclose = function () { self.ws = null; self.open = false; if (Object.keys(self.subs).length) self._later(); };
  ws.onerror = function () { try { ws.close(); } catch (e) { } };
};
Live.prototype._later = function () { var self = this; if (self.timer) return; self.timer = setTimeout(function () { self.timer = null; self._connect(); }, self.retry); self.retry = Math.min(self.retry * 2, 15000); };
Live.prototype.reset = function () {   /* sign-in changed: drop the socket, reconnect with the new token */
  if (this.ws) { var w = this.ws; this.ws = null; this.open = false; try { w.close(); } catch (e) { } }
  clearTimeout(this.timer); this.timer = null; this.retry = 1000;
  if (Object.keys(this.subs).length) this._connect();
};
Live.prototype._send = function (s) {
  if (!this.open) return;
  try { this.ws.send(JSON.stringify(s.msg)); } catch (e) { }
};
Live.prototype._add = function (msg, on) {
  var self = this, id = rid(); msg.id = id; msg.t = 'sub';
  var s = { msg: msg, on: on }; this.subs[id] = s;
  this._connect(); this._send(s);
  return function () { delete self.subs[id]; if (self.open) try { self.ws.send(JSON.stringify({ t: 'unsub', id: id })); } catch (e) { } };
};
Live.prototype.subDoc = function (ref, cb, err) {
  var db = this.db;
  return this._add({ kind: 'doc', path: ref.path }, function (m) { cb(new Snap(db, ref.path, m.exists, m.data, m.ver)); });
};
Live.prototype.subQuery = function (q, cb, err) {
  var db = this.db, cur = {};
  return this._add({ kind: 'query', coll: q.coll, where: q.where_ }, function (m) {
    var ch = [];
    m.changes.forEach(function (c) {
      if (c.type === 'removed') { var old = cur[c.id]; delete cur[c.id]; if (old) ch.push({ type: 'removed', doc: old }); return; }
      var s = new Snap(db, q.coll + '/' + c.id, true, c.data, c.ver); cur[c.id] = s; ch.push({ type: c.type, doc: s });
    });
    cb(new QSnap(db, Object.keys(cur).map(function (k) { return cur[k]; }), ch));
  });
};

/* ---------------- the firebase object ---------------- */
var defaultDb = null;
function App(name, opts) { this.name = name; this.options = opts; this._auth = null; }
App.prototype.auth = function () { return this._auth || (this._auth = new Auth(this, this === defaultApp)); };
App.prototype.delete = function () { return Promise.resolve(); };
var fb = {
  initializeApp: function (opts, name) {
    var n = name || '[DEFAULT]'; if (apps[n]) return apps[n];
    var a = apps[n] = new App(n, opts); if (!name) defaultApp = a; return a;
  },
  auth: function () { return defaultApp.auth(); },
  firestore: function () { return defaultDb || (defaultDb = new Db()); }
};
fb.auth.Auth = { Persistence: { NONE: 'none', LOCAL: 'local' } };
fb.auth.EmailAuthProvider = { credential: function (email, password) { return { email: email, password: password }; } };
fb.firestore.FieldValue = { serverTimestamp: function () { return { __ts: true }; } };
window.firebase = fb;
window.MS_FIREBASE = window.MS_FIREBASE || { vps: true };
})();
