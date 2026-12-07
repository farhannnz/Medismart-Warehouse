/* People & shops (same file in the shop and the warehouse app).
   - Users & rights: everyone has their own online login. Shop admin makes staff; warehouse admin makes shops + shop admins.
   - Warehouse: Shops page (wshops) and Profit & Loss of all shops (wpnl). */
(function () {
'use strict';
var PD = window.PD, esc = PD.esc, $ = PD.$, C = PD.cloud;
var APP = C.app;
function busy(btn, on) { if (btn) { btn.disabled = on; btn.style.opacity = on ? .6 : ''; } }
function allRights() { var r = {}; PD.RIGHTS.forEach(function (x) { r[x[0]] = true; }); return r; }

/* ---------- my password ---------- */
PD.changeMyPassword = function () {
  var f = [{ k: 'old', label: 'Current password', type: 'password' }, { k: 'n1', label: 'New password (6+ characters)', type: 'password' }, { k: 'n2', label: 'Repeat new password', type: 'password' }];
  PD.modal({ title: 'Change my password', size: 'sm', body: PD.formHTML(f, {}, ''), foot: [{ label: 'Cancel' }, { label: 'Change', cls: 'p', keep: true, fn: function (api, btn) {
    try { var v = PD.readForm(api.body, f); if (v.n1 !== v.n2) throw new Error('New passwords do not match'); busy(btn, true);
      C.changePassword(v.old, v.n1).then(function () { PD.log('Password changed'); PD.save(); PD.toast('Password changed', 'ok'); api.close(); }, function (e) { busy(btn, false); PD.err(e); });
    } catch (e) { PD.err(e); }
    return false;
  } }] });
};

/* ---------- users & rights (Settings tab) ---------- */
PD.peopleView = function (el) {
  var me = PD.user, admin = me.role === 'Admin';
  el.innerHTML = '<div class="card"><div class="bd mut">Loading logins…</div></div>';
  C.refreshUsers().then(draw, function (e) { PD.err(e); draw(); });
  function draw() {
    var D = PD.DB, rows = D.users.filter(function (u) { return !u.old; });
    var rep = PD.report(el, { id: 'users2', title: APP === 'shop' ? 'Logins of this shop' : 'Warehouse logins', load: function () { return { cols: [
      { k: 'name', label: 'Name', fmt: function (v) { return '<b>' + esc(v) + '</b>'; } }, { k: 'username', label: 'Username' },
      { k: 'role', label: 'Role', fmt: function (v) { return '<span class="badge ' + (v === 'Admin' ? 'brand' : '') + '">' + v + '</span>'; } },
      { k: 'rights', label: 'Access', raw: function (r) { return r.role === 'Admin' ? 'Everything' : PD.RIGHTS.filter(function (x) { return r.rights && r.rights[x[0]]; }).map(function (x) { return x[1]; }).join(', '); }, fmt: function (v, r) { return '<small class="mut">' + esc(r.role === 'Admin' ? 'Everything' : PD.RIGHTS.filter(function (x) { return r.rights && r.rights[x[0]]; }).map(function (x) { return x[1]; }).join(', ')) + '</small>'; } },
      { k: 'allowPurchase', label: 'Own purchase', fmt: function (v) { return v ? '<span class="badge ok">allowed</span>' : '<small class="mut">off</small>'; } },
      { k: 'active', label: 'Status', fmt: function (v) { return v === false ? '<span class="badge bad">switched off</span>' : '<span class="badge ok">active</span>'; } }],
      rows: rows, note: 'Each person signs in with their own username + password on any computer or phone. Forgot a password? Open the login and type a new password (or they change it themselves from File → Change My Password).' }; },
      drill: admin ? function (r) { edit(r); } : null });
    PD.$('#r-act', el).insertAdjacentHTML('afterbegin', (admin ? '<button class="btn p sm" id="nu">' + PD.icon('plus') + 'Add staff login</button>' : '') + '<button class="btn sm" id="cp">' + PD.icon('lock') + 'Change my password</button>');
    if ($('#nu', el)) $('#nu', el).onclick = function () { edit(null); };
    $('#cp', el).onclick = PD.changeMyPassword;
    function rightsBox(cur) { return '<h4 style="margin:16px 0 8px">What can this person open?</h4><div class="form c3" id="rg">' + PD.RIGHTS.map(function (r) { return '<label class="chk"><input type="checkbox" data-rt="' + r[0] + '"' + (cur.rights && cur.rights[r[0]] ? ' checked' : '') + '> ' + esc(r[1]) + '</label>'; }).join('') + '</div>'; }
    function edit(u) {
      var isNew = !u, isAdm = u && u.role === 'Admin';
      var f = [{ k: 'name', label: 'Full name', req: true }].concat(isNew ? [{ k: 'username', label: 'Username (small letters, no spaces)', req: true }, { k: 'pass', label: 'Password (6+ characters)', type: 'password', req: true }] : [{ k: 'username', label: 'Username', readonly: true }, { k: 'newpass', label: 'New password (leave empty to keep the old one)', type: 'password' }]).concat(isAdm ? [] : [{ k: 'active', label: 'Login switched on', type: 'checkbox' }]);
      var cur = u || { role: 'Staff', active: true, rights: { dashboard: true, billing: true, salesret: true, explore: true } };
      PD.modal({ title: isNew ? 'Add staff login' : 'Edit ' + u.name, size: 'lg', body: PD.formHTML(f, Object.assign({}, cur, { pass: '' })) + (isAdm ? '<p class="hint">Admins can open everything. Only the warehouse admin can change an admin login.</p>' : rightsBox(cur)), foot: [{ label: 'Cancel' }, { label: isNew ? 'Create login' : 'Save', cls: 'p', keep: true, fn: function (api, btn) {
        try {
          var v = PD.readForm(api.body, f), rights = {}; PD.$$('[data-rt]', api.body).forEach(function (c) { rights[c.dataset.rt] = c.checked; });
          if (u && u.id === me.id && v.active === false) throw new Error('You cannot switch off your own login');
          busy(btn, true);
          var job = isNew ? C.createUser({ username: v.username, password: v.pass, name: v.name, app: APP, role: 'Staff', shopId: C.shopId, rights: rights })
            : C.updateUser(u.id, isAdm ? { name: v.name } : { name: v.name, rights: rights, active: v.active !== false }).then(function () { return v.newpass ? C.resetPassword(u.id, v.newpass) : null; });
          job.then(function () { PD.log(isNew ? 'Login created' : 'Login changed', isNew ? v.username : u.username); PD.toast(isNew ? 'Login created: ' + String(v.username).toLowerCase() : 'Saved', 'ok'); api.close(); PD.peopleView(el); }, function (e) { busy(btn, false); PD.err(e); });
        } catch (e) { PD.err(e); }
        return false;
      } }] });
    }
  }
};

if (APP !== 'warehouse') return;

/* ---------- warehouse: shops and their logins ---------- */
PD.views.wshops = { render: function (host) {
  if (PD.user.role !== 'Admin') { host.innerHTML = '<div class="card"><div class="bd">Only the warehouse admin can manage shops.</div></div>'; return; }
  host.innerHTML = '<div class="card"><div class="bd mut">Loading shops…</div></div>';
  Promise.all([C.listShops(), C.listAllUsers()]).then(function (x) { draw(x[0], x[1]); if (C.syncShops) C.syncShops(); }, function (e) { PD.err(e); host.innerHTML = '<div class="card"><div class="bd">Could not load shops: ' + esc(e.message || e) + '</div></div>'; });
  function draw(shops, users) {
    var hasOld = shops.some(function (s) { return s.doc === 'shop'; });
    PD.report(host, { id: 'wshops', title: 'Shops (' + shops.length + ')', load: function () { return { cols: [
      { k: 'code', label: 'Code' }, { k: 'name', label: 'Shop', fmt: function (v) { return '<b>' + esc(v) + '</b>'; } },
      { k: 'admins', label: 'Shop admin login(s)', raw: function (r) { return users.filter(function (u) { return u.shopId === r.id && u.role === 'Admin'; }).map(function (u) { return u.username; }).join(', '); }, fmt: function (v, r) { return esc(users.filter(function (u) { return u.shopId === r.id && u.role === 'Admin'; }).map(function (u) { return u.username + (u.active === false ? ' (off)' : ''); }).join(', ')); } },
      { k: 'staff', label: 'Staff', align: 'r', raw: function (r) { return users.filter(function (u) { return u.shopId === r.id && u.role !== 'Admin'; }).length; }, fmt: function (v, r) { return users.filter(function (u) { return u.shopId === r.id && u.role !== 'Admin'; }).length; } },
      { k: 'doc', label: 'Data', fmt: function (v) { return v === 'shop' ? '<span class="badge">existing shop data</span>' : '<small class="mut">own</small>'; } },
      { k: 'active', label: 'Status', fmt: function (v) { return v === false ? '<span class="badge bad">switched off</span>' : '<span class="badge ok">active</span>'; } }],
      rows: shops, note: 'Click a shop to rename it, switch it off, or manage its logins. A shop admin signs in to the shop app and creates their own staff.' }; },
      drill: function (r) { open(r); } });
    PD.$('#r-act', host).insertAdjacentHTML('afterbegin', '<button class="btn p sm" id="ns">' + PD.icon('plus') + 'New shop</button>');
    $('#ns', host).onclick = function () {
      var f = [{ k: 'name', label: 'Shop name', req: true, full: true }, { k: 'code', label: 'Code (short)' }, { k: 'address', label: 'Address / area' }]
        .concat(hasOld ? [] : [{ k: 'existing', label: 'This is the shop that was already running (use its existing bills, stock and accounts)', type: 'checkbox', full: true }])
        .concat([{ k: 'adminName', label: 'Shop admin: full name', req: true }, { k: 'username', label: 'Shop admin: username (small letters, no spaces)', req: true }, { k: 'pass', label: 'Shop admin: password (6+ characters)', type: 'password', req: true }]);
      PD.modal({ title: 'New shop', size: 'lg', body: PD.formHTML(f, { code: 'S' + (shops.length + 1), existing: !hasOld && !shops.length }) + '<p class="hint">The shop admin signs in to the shop app with this username and password, then adds their own staff.</p>', foot: [{ label: 'Cancel' }, { label: 'Create shop', cls: 'p', keep: true, fn: function (api, btn) {
        try { var v = PD.readForm(api.body, f); busy(btn, true);
          C.createShop({ name: v.name, code: v.code, address: v.address, existing: !!v.existing, adminName: v.adminName, username: v.username, password: v.pass }).then(function (r) {
            PD.log('Shop created', r.shop.name + ' / admin ' + r.admin.username); PD.toast('Shop "' + r.shop.name + '" created. Admin login: ' + r.admin.username, 'ok'); api.close(); PD.views.wshops.render(host);
          }, function (e) { busy(btn, false); PD.err(e); });
        } catch (e) { PD.err(e); }
        return false;
      } }] });
    };
    function open(s) {
      var mine = users.filter(function (u) { return u.shopId === s.id; });
      var f = [{ k: 'name', label: 'Shop name', req: true }, { k: 'code', label: 'Code' }, { k: 'address', label: 'Address / area' }, { k: 'active', label: 'Shop switched on (off = nobody of this shop can sign in)', type: 'checkbox', full: true }, { k: 'allowPurchase', label: 'Allow this shop its own purchases from outside suppliers (each one still needs your authorization)', type: 'checkbox', full: true }];
      var m = PD.modal({ title: s.name, size: 'lg', body: PD.formHTML(f, s) + '<h4 style="margin:16px 0 8px">Logins of this shop</h4><table class="t"><thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>' +
        (mine.map(function (u) { return '<tr><td>' + esc(u.name) + '</td><td>' + esc(u.username) + '</td><td>' + esc(u.role) + '</td><td>' + (u.active === false ? '<span class="badge bad">off</span>' : '<span class="badge ok">on</span>') + '</td><td class="r"><button class="btn sm" data-tg="' + u.id + '">' + (u.active === false ? 'Switch on' : 'Switch off') + '</button> <button class="btn sm" data-rp="' + u.id + '">Reset password</button></td></tr>'; }).join('') || '<tr><td colspan="5" class="mut">No logins</td></tr>') +
        '</tbody></table><div class="row" style="margin-top:8px"><button class="btn sm" id="na">' + PD.icon('plus') + 'Add another admin login</button></div><p class="hint">Forgot a password? Press Reset password and type a new one.</p>',
        foot: [{ label: 'Close' }, { label: 'Save shop', cls: 'p', keep: true, fn: function (api, btn) {
          try { var v = PD.readForm(api.body, f); busy(btn, true);
            C.updateShop(s.id, { name: v.name, code: v.code, address: v.address, active: !!v.active, allowPurchase: !!v.allowPurchase }).then(function () { PD.log('Shop changed', v.name); PD.toast('Saved', 'ok'); api.close(); PD.views.wshops.render(host); }, function (e) { busy(btn, false); PD.err(e); });
          } catch (e) { PD.err(e); }
          return false;
        } }] });
      PD.on(m.body, 'click', '[data-tg]', function (e, t) {
        var u = mine.find(function (x) { return x.id === t.dataset.tg; }); busy(t, true);
        C.updateUser(u.id, { active: u.active === false }).then(function () { u.active = u.active === false; PD.log('Login ' + (u.active ? 'switched on' : 'switched off'), u.username); m.close(); open(s); }, function (er) { busy(t, false); PD.err(er); });
      });
      PD.on(m.body, 'click', '[data-rp]', function (e, t) {
        var u = mine.find(function (x) { return x.id === t.dataset.rp; });
        PD.prompt('New password for ' + u.username, 'Type the new password (6+ characters)').then(function (pw) {
          if (!pw) return; busy(t, true);
          C.resetPassword(u.id, pw).then(function () { busy(t, false); PD.log('Password reset', u.username); PD.toast('New password set for ' + u.username, 'ok'); }, function (er) { busy(t, false); PD.err(er); });
        });
      });
      $('#na', m.body).onclick = function () {
        var g = [{ k: 'name', label: 'Full name', req: true }, { k: 'username', label: 'Username', req: true }, { k: 'pass', label: 'Password (6+ characters)', type: 'password', req: true }];
        PD.modal({ title: 'New admin login for ' + s.name, size: 'md', body: PD.formHTML(g, {}), foot: [{ label: 'Cancel' }, { label: 'Create', cls: 'p', keep: true, fn: function (api, btn) {
          try { var v = PD.readForm(api.body, g); busy(btn, true);
            C.createUser({ username: v.username, password: v.pass, name: v.name, app: 'shop', role: 'Admin', shopId: s.id, rights: {} }).then(function (p) { users.push(p); PD.log('Shop admin created', s.name + ' / ' + p.username); PD.toast('Login created: ' + p.username, 'ok'); api.close(); m.close(); open(s); }, function (e) { busy(btn, false); PD.err(e); });
          } catch (e) { PD.err(e); }
          return false;
        } }] });
      };
    }
  }
} };

/* ---------- warehouse: profit & loss on goods SOLD TO SHOPS (shops' own customer sales are NOT included) ---------- */
PD.views.wpnl = { render: function (host, arg) {
  var from = (arg && arg.from) || PD.today().slice(0, 8) + '01', to = (arg && arg.to) || PD.today();
  host.innerHTML = '<div class="card"><div class="bd row" style="gap:10px;align-items:flex-end;flex-wrap:wrap"><div class="fld" style="min-width:150px"><label>From</label><input class="in sm" type="date" id="plf" value="' + from + '"></div><div class="fld" style="min-width:150px"><label>To</label><input class="in sm" type="date" id="plt" value="' + to + '"></div>' +
    '<button class="btn p sm" id="plg">Show</button><span class="hint">Only the warehouse: what you sold to shops minus what it cost you (returns from shops deducted). Shops\' own sales to customers are not counted here. Sales are without GST.</span></div></div><div id="plr" style="margin-top:10px"></div>';
  $('#plg', host).onclick = function () { PD.views.wpnl.render(host, { from: $('#plf', host).value, to: $('#plt', host).value }); };
  var out = $('#plr', host);
  var shops = (PD.svc.wShops ? PD.svc.wShops() : (PD.DB.shops || [])).slice();
  var rows = shops.map(function (s) {
    var w = PD.svc.wMargin(from, to, s.id);
    return { code: s.code, name: s.name, bills: w.bills, sales: w.sales, returns: w.returns, netCost: PD.r2(w.cost - w.retCost), grossList: w.grossList != null ? w.grossList : w.gross, gain: w.schemeGain || 0, gross: w.gross, margin: (w.sales - w.returns) > 0 ? PD.r2(w.gross / (w.sales - w.returns) * 100) : 0 };
  }).filter(function (r) { return r.bills || r.sales || r.returns; });
  var t = PD.svc.wMargin(from, to);
  var stock = PD.svc.wStockValue ? PD.svc.wStockValue() : null;
  var tm = (t.sales - t.returns) > 0 ? PD.r2(t.gross / (t.sales - t.returns) * 100) : 0;
  var kpi = '<div class="grid g4" style="margin-bottom:10px">' +
    [['Sold to shops (ex GST)', PD.n2(t.sales), ''], ['Returns from shops', PD.n2(t.returns), ''], ['Cost of medicines', PD.n2(t.cost - t.retCost), ''], ['Warehouse profit / loss', PD.n2(t.gross), t.gross < 0 ? '#c62828' : '#2e7d32']].map(function (k) { return '<div class="card"><div class="bd"><div class="mut">' + k[0] + '</div><div style="font-size:22px;font-weight:700' + (k[2] ? ';color:' + k[2] : '') + '">₹ ' + k[1] + '</div>' + (k[0].indexOf('profit') > -1 ? '<div class="mut">Margin ' + tm + '%</div>' : '') + '</div></div>'; }).join('') + '</div>';
  out.innerHTML = kpi + '<div id="plt2"></div>';
  PD.report($('#plt2', out), { id: 'wpnl', title: 'Warehouse Profit & Loss (shop-wise): ' + PD.fmtDate(from) + ' to ' + PD.fmtDate(to), load: function () { return { cols: [
    { k: 'code', label: 'Code' }, { k: 'name', label: 'Shop', fmt: function (v) { return '<b>' + esc(v) + '</b>'; } }, { k: 'bills', label: 'Bills', align: 'r', sum: true, fmtSum: function (x) { return String(Math.round(x)); } },
    { k: 'sales', label: 'Sold to shop (ex GST)', align: 'r', sum: true, fmt: PD.n2 }, { k: 'returns', label: 'Returns', align: 'r', sum: true, fmt: PD.n2 },
    { k: 'netCost', label: 'Real cost of medicines', align: 'r', sum: true, fmt: PD.n2 }, { k: 'grossList', label: 'Profit at bill rate', align: 'r', sum: true, fmt: PD.n2 }, { k: 'gain', label: 'Scheme / free / discount gain', align: 'r', sum: true, fmt: PD.n2 },
    { k: 'gross', label: 'Warehouse profit / loss', align: 'r', sum: true, fmt: function (v) { return '<b style="color:' + (v < 0 ? '#c62828' : '#2e7d32') + '">' + PD.n2(v) + '</b>'; }, raw: function (r) { return r.gross; } },
    { k: 'margin', label: 'Margin %', align: 'r', fmt: function (v) { return PD.n2(v) + '%'; } }],
    rows: rows, note: 'Profit / loss = sold to shops − returns − real cost. Free strips, discounts and schemes you got from suppliers show as gain.' + (stock != null ? ' Stock in the warehouse now (at cost): ₹' + PD.n2(stock) + '.' : '') }; } });
} };
})();
