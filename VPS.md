# Medismart on the VPS (own server, no Firebase)

Both apps can run on our own Hostinger VPS. The browser code is the same; `js/backend.js` picks the backend:
on a host ending `.sslip.io` (or one you add to `VPS_HOSTS`) it loads `js/vps-firebase.js` (our server), anywhere else it
loads Firebase exactly as before (so the Vercel apps with the old data are untouched).

| What | Where |
|---|---|
| Main address | https://200-141-9-9.sslip.io (home page with two buttons) |
| Shop | https://200-141-9-9.sslip.io/shop/ |
| Warehouse | https://200-141-9-9.sslip.io/warehouse/ |
| Old subdomain links | shop.200-141-9-9.sslip.io, warehouse.200-141-9-9.sslip.io (still work) |
| Server | Ubuntu 26.04, 200.141.9.9, `ssh -i ~/.ssh/argoya_vps root@200.141.9.9` |
| App files | `/opt/medismart/web/shop`, `/opt/medismart/web/warehouse` (served by nginx) |
| Server code | `/opt/medismart/server` (Node 22, service `medismart`, port 3000 on localhost only) |
| Secrets | `/opt/medismart/server/.env` (root/app-only: DATABASE_URL, JWT_SECRET, optional GEMINI_API_KEY) |
| Database | Postgres 18, database `medismart` (tables `docs`, `auth_users`), listens on localhost only |
| Backups | `/usr/local/bin/medismart-backup` daily 02:30 -> `/var/backups/medismart/*.dump` (30 days) |

Data starts empty. `node seed-admin.js [username]` makes the one warehouse admin and prints the password once.
After that, the admin makes shops (Warehouse -> Shops & Logins -> New shop) as described in SETUP.md.

## How it works
`server/index.js` offers the same document model the apps already use (paths like `apps/warehouse/parts/items~0`,
`exchange/{id}`, `users/{uid}`, `shops/{id}`), stored as JSON in Postgres, plus:
- login by username + password (bcrypt, signed token), 12 wrong tries per 5 minutes per user and IP
- the rules of `firestore.rules`, checked on the server for every read and write (`authorize()`)
- optimistic transactions (two computers saving at once get a conflict and the app merges, as before)
- WebSocket `/ws`: requests, dispatches, returns, catalog and shop data reach the other app at once
- `/api/bill-ai`: the supplier-bill reader (needs `GEMINI_API_KEY` in `.env`, then `systemctl restart medismart`)

## Update the apps or the server
From the project folders on the laptop (Git Bash), then hard-refresh the browser:
```
tar czf - -C Medismart index.html css js | ssh -i ~/.ssh/argoya_vps root@200.141.9.9 'rm -rf /opt/medismart/web/shop/* && tar xzf - -C /opt/medismart/web/shop && chmod -R o+rX /opt/medismart/web'
tar czf - -C Medismart-Warehouse index.html css js | ssh -i ~/.ssh/argoya_vps root@200.141.9.9 'rm -rf /opt/medismart/web/warehouse/* && tar xzf - -C /opt/medismart/web/warehouse && chmod -R o+rX /opt/medismart/web'
tar czf - -C Medismart-Warehouse/server package.json index.js seed-admin.js | ssh -i ~/.ssh/argoya_vps root@200.141.9.9 'cd /opt/medismart/server && tar xzf - && chown -R medismart:medismart . && systemctl restart medismart'
```

## Restore a backup
```
ssh root@200.141.9.9
systemctl stop medismart
sudo -u postgres pg_restore --clean --if-exists -d medismart /var/backups/medismart/medismart-YYYY-MM-DD.dump
systemctl start medismart
```
Also copy the backups off the server (the server's own disk is the only place they live): run `server/pull-backups.ps1` on the laptop; it saves them to `Documents\ArogyaBharti-Backups`.

## Use your own domain (domain.com/shop and domain.com/warehouse)
1. In Hostinger DNS: A record `@` (and `www`) -> 200.141.9.9.
2. On the server: in `/etc/nginx/sites-available/medismart-main` change `server_name` to `yourdomain.com www.yourdomain.com`, `nginx -t && systemctl reload nginx`, then
   `certbot --nginx -d yourdomain.com -d www.yourdomain.com --redirect`.
3. Add the domain to `VPS_HOSTS` in `js/backend.js` (both apps), redeploy the app files.
Logins stay the same (stored in the database). Staff sign in once more on the new address. Shop and warehouse keep separate sign-ins on the same domain (storage keys are per path).

## Known limits (honest list)
- Data is stored as JSON documents (as it was in Firestore), not as separate SQL tables for bills and strips. Fine for a few shops and years of bills; very large volumes need the table redesign discussed earlier.
- Password reset: People/Logins screen -> open a login -> *New password*; in the warehouse Shops screen each shop login has a *Reset password* button. (Warehouse admin: anyone; shop admin: staff of the own shop.)
- Offline mode, the local copy and the merge logic are the apps' own (unchanged) code.
- The old Firebase system (project `medical-98864`) is untouched and keeps its own data.
