# Trade Journal

Plain HTML, CSS and JavaScript with IndexedDB. No build step, no dependencies.

## Run

- Quick: open `index.html` in a browser.
- Better (installable, works offline): serve the folder, e.g. `python3 -m http.server 8080` and open http://localhost:8080, or host it on GitHub Pages.

IndexedDB data belongs to one address. If you open the app from `file://` once and `http://localhost:8080` another time, you will see two separate journals. Pick one place and stay there.

## Files

- `pnl.js` FIFO profit/loss engine and day, week, month, year aggregation
- `db.js` IndexedDB wrapper (stores: `trades`, `settings`)
- `app.js` UI: trades, calendar, reports with charts, settings
- `sw.js`, `manifest.json`, `icon.svg` offline and install support
