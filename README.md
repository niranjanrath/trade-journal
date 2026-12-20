# Trade Journal (offline-first)

HTML, CSS and JavaScript. Data lives in a local PouchDB (IndexedDB) and optionally syncs with your own CouchDB.

## Run

Serve the folder over http(s), for example `python3 -m http.server 8080`, then open http://localhost:8080 . For use on your phone put the folder on GitHub Pages. Opening `index.html` directly (file://) does not work any more because the app uses ES modules.

Always open the app from the same address: each address has its own local database.

## Structure

| File | Role |
| --- | --- |
| `database-sync.js` | Reusable module: local PouchDB, CouchDB connection, live push/pull with retry, status, conflict detection and hooks. No app-specific code. |
| `app-config.js` | This app's database names and conflict rules. |
| `trade-store.js` | This app's data access (trades, settings), one-time import of data from the previous version. |
| `pnl.js` | FIFO intraday profit/loss engine and day/week/month/year aggregation. |
| `app.js`, `index.html`, `style.css` | UI. |
| `vendor/pouchdb.min.js` | PouchDB 9.0.0 (Apache 2.0), bundled so the app works offline. |
| `sw.js`, `manifest.json`, `icon.svg` | Offline cache and installable app. |
| `COUCHDB-SETUP.md` | Database, user and CORS setup on your CouchDB. |
| `tests/` | `npm install && npm test` runs the P/L tests and the sync tests against a CouchDB-compatible test server. |

## Sync behaviour

- Every read and write uses the local database. CouchDB is never needed for normal use.
- After Connect, changes are pushed and pulled continuously. If the NAS is unreachable the app stays usable and retries by itself.
- Conflicts (same trade edited on two devices): identical edits merge automatically, anything else is shown in Settings so you can choose; nothing is overwritten silently.
- Plain `http://` is accepted only for private network addresses (`allowHttp: 'private'` in `app-config.js`); the settings screen warns when it is used.
- Username and password are kept in memory only. The server address (not the credentials) is remembered in this browser.
