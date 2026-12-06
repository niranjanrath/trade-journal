/* Thin promise wrapper around IndexedDB (no dependencies). */
const DB = (() => {
  let db;

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('trade-journal', 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        const trades = d.createObjectStore('trades', { keyPath: 'id', autoIncrement: true });
        trades.createIndex('date', 'date');
        trades.createIndex('symbol', 'symbol');
        d.createObjectStore('settings', { keyPath: 'key' });
      };
      req.onsuccess = () => { db = req.result; resolve(); };
      req.onerror = () => reject(req.error);
    });
  }

  function run(store, mode, fn) {
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      const rq = fn(t.objectStore(store));
      t.oncomplete = () => resolve(rq ? rq.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  return {
    open,
    allTrades: () => run('trades', 'readonly', s => s.getAll()),
    addTrade: t => run('trades', 'readwrite', s => s.add(t)),
    putTrade: t => run('trades', 'readwrite', s => s.put(t)),
    deleteTrade: id => run('trades', 'readwrite', s => s.delete(id)),
    clearTrades: () => run('trades', 'readwrite', s => s.clear()),
    getSetting: async (key, fallback) => {
      const r = await run('settings', 'readonly', s => s.get(key));
      return r ? r.value : fallback;
    },
    setSetting: (key, value) => run('settings', 'readwrite', s => s.put({ key, value })),
  };
})();
