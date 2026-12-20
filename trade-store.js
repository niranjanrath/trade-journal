/* Application data layer. All reads and writes go to the LOCAL PouchDB; sync happens in the background. */
import { DatabaseSync } from './database-sync.js';
import { dbConfig, resolveConflict } from './app-config.js';

export const sync = new DatabaseSync({ ...dbConfig, resolveConflict });

const TRADE_PREFIX = 'trade:';
const SETTINGS_ID = 'settings:app';
const uid = () => (globalThis.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 10));
const now = () => new Date().toISOString();

const toTrade = d => ({ id: d._id, rev: d._rev, side: d.side, symbol: d.symbol, qty: d.qty, price: d.price, fee: d.fee, date: d.date, time: d.time, created: d.created || 0, updatedAt: d.updatedAt || '' });
const toDoc = t => ({ type: 'trade', side: t.side, symbol: t.symbol, qty: t.qty, price: t.price, fee: t.fee, date: t.date, time: t.time });

export const store = {
  async init() {
    await sync.init();
    await migrateLegacy();
  },

  async allTrades() {
    const res = await sync.local.allDocs({ include_docs: true, startkey: TRADE_PREFIX, endkey: TRADE_PREFIX + '\ufff0' });
    return res.rows.filter(r => r.doc && !r.doc._deleted).map(r => toTrade(r.doc));
  },

  addTrade(t) {
    return sync.local.put({ _id: TRADE_PREFIX + uid(), ...toDoc(t), created: Date.now(), updatedAt: now() });
  },

  /** t.rev must be the revision that was loaded; a stale revision fails with 409 (never overwrites silently). */
  putTrade(t) {
    return sync.local.put({ _id: t.id, _rev: t.rev, ...toDoc(t), created: t.created, updatedAt: now() });
  },

  async deleteTrade(id) {
    const doc = await sync.local.get(id);
    return sync.local.remove(doc);
  },

  async clearTrades() {
    const res = await sync.local.allDocs({ startkey: TRADE_PREFIX, endkey: TRADE_PREFIX + '\ufff0' });
    if (res.rows.length) await sync.local.bulkDocs(res.rows.map(r => ({ _id: r.id, _rev: r.value.rev, _deleted: true })));
  },

  async getSetting(key, fallback) {
    try { const d = await sync.local.get(SETTINGS_ID); return d[key] !== undefined ? d[key] : fallback; }
    catch (e) { if (e.status === 404) return fallback; throw e; }
  },

  async setSetting(key, value) {
    let doc;
    try { doc = await sync.local.get(SETTINGS_ID); } catch (e) { if (e.status !== 404) throw e; doc = { _id: SETTINGS_ID, type: 'settings' }; }
    return sync.local.put({ ...doc, [key]: value, updatedAt: now() });
  },
};

/**
 * One-time import of trades saved by the previous version (plain IndexedDB database "trade-journal").
 * Tracked with a _local document, which is never replicated, so every device imports its own old data once.
 */
async function migrateLegacy() {
  if (typeof indexedDB === 'undefined' || !indexedDB.databases) return;
  try {
    await sync.local.get('_local/legacy-migrated');
    return;
  } catch (e) { if (e.status !== 404) return; }
  const dbs = await indexedDB.databases();
  if (!dbs.some(d => d.name === 'trade-journal')) { await sync.local.put({ _id: '_local/legacy-migrated', skipped: true }); return; }

  const legacy = await new Promise((resolve, reject) => {
    const req = indexedDB.open('trade-journal');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  let trades = [], currency;
  try {
    if (legacy.objectStoreNames.contains('trades')) trades = await idbAll(legacy, 'trades');
    if (legacy.objectStoreNames.contains('settings')) {
      const s = (await idbAll(legacy, 'settings')).find(x => x.key === 'currency');
      currency = s && s.value;
    }
  } finally { legacy.close(); }

  if (trades.length) {
    await sync.local.bulkDocs(trades.map(t => ({ _id: TRADE_PREFIX + uid(), ...toDoc(t), created: t.id || 0, updatedAt: now() })));
  }
  if (currency) await store.setSetting('currency', currency);
  await sync.local.put({ _id: '_local/legacy-migrated', count: trades.length });
}

const idbAll = (db, name) => new Promise((resolve, reject) => {
  const r = db.transaction(name, 'readonly').objectStore(name).getAll();
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
