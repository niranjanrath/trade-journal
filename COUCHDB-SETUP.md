# CouchDB setup for Trade Journal

Do this once, in a terminal, with your CouchDB **admin** account. The app itself never sees admin credentials.

```bash
COUCH=http://192.168.1.20:5984         # your CouchDB address (http is fine on your home network)
ADMIN=admin:YOUR_ADMIN_PASSWORD        # only used in this terminal

# 1. one database for this app (same name as in app-config.js)
curl -u "$ADMIN" -X PUT "$COUCH/trade-journal"

# 2. a dedicated user for this app only
curl -u "$ADMIN" -X PUT "$COUCH/_users/org.couchdb.user:trade-user" \
  -H 'Content-Type: application/json' \
  -d '{"name":"trade-user","password":"CHOOSE_A_PASSWORD","roles":[],"type":"user"}'

# 3. only that user may read/write the database
curl -u "$ADMIN" -X PUT "$COUCH/trade-journal/_security" \
  -H 'Content-Type: application/json' \
  -d '{"admins":{"names":[],"roles":[]},"members":{"names":["trade-user"],"roles":[]}}'

# 4. CORS for the address that hosts the app (scheme + host only, no path)
ORIGIN=http://192.168.1.20:8080   # EXACTLY the address you open the app from (scheme + host + port), e.g. https://YOURNAME.github.io
for kv in 'chttpd/enable_cors:true' "cors/origins:$ORIGIN" 'cors/credentials:true' \
          'cors/methods:GET, PUT, POST, HEAD, DELETE' \
          'cors/headers:accept, authorization, content-type, origin, referer'; do
  curl -u "$ADMIN" -X PUT "$COUCH/_node/_local/_config/${kv%%:*}" -d "\"${kv#*:}\""
done
```

Notes

- Home network setup: serve the app from the NAS over `http://` and use the plain `http://` CouchDB address. The app accepts http for private addresses only (192.168.x.x, 10.x.x.x, `nas.local`, plain names like `nas`); this is set by `allowHttp` in `app-config.js`.
- If you open the app from GitHub Pages (https), the browser blocks an http CouchDB (mixed content). In that case give CouchDB an https address (NAS reverse proxy with a certificate, Tailscale, or a tunnel).
- Over plain http the password is not encrypted in transit: fine inside your home network, do not do it over the internet.
- Service workers (offline start and installing the app) only work on https or localhost. Served over plain http from the NAS the app still works and keeps all data locally, but reloading it while the NAS is off will fail; for that, serve the app over https.
- CORS only lets the browser talk to CouchDB; it is not security. The user and `_security` rules in steps 2 and 3 are what protect the data.
- Testing from your computer with `python3 -m http.server` works too: add `http://localhost:8080` as another allowed origin (comma separated) and use an https CouchDB address.
- In the app: Settings, CouchDB sync, enter the server address (for example `https://nas.example.com:6984`), `trade-user` and its password, then Connect. The database name `trade-journal` is added automatically.
- Credentials live in memory only, so you reconnect each time you open the app. Your trades stay on the device and keep working offline.

## Reusing `database-sync.js` in another app

Copy `database-sync.js` unchanged. Add the app's own `app-config.js` (local and remote database name, conflict rules) and a small data layer like `trade-store.js`. Use a separate CouchDB database and user for each app.
