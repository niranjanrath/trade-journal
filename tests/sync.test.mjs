import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, SyncState, normalizeError } from '../database-sync.js';
import { resolveConflict } from '../app-config.js';

const require = createRequire(import.meta.url);
const PouchDB = require('pouchdb');
const express = require('express');
PouchDB.plugin(require('pouchdb-adapter-memory'));
const ServerDB = PouchDB.defaults({ adapter: 'memory' });

const PORT = 5999, BASE = `http://127.0.0.1:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tj-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, label, ms = 15000) {
  const t0 = Date.now();
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout: ' + label); await sleep(50); }
}
let server;
async function startServer() {
  const app = express();
  app.use('/', require('express-pouchdb')(ServerDB, { mode: 'minimumForPouchDB', logPath: path.join(tmp, 'log.txt'), configPath: path.join(tmp, 'config.json') }));
  await new Promise(r => { server = app.listen(PORT, r); });
}
async function stopServer() { server.closeAllConnections(); await new Promise(r => server.close(r)); }
const mk = (name, extra = {}) => new DatabaseSync({ PouchDB, localName: path.join(tmp, name), remoteName: 'trade-journal', resolveConflict, retry: { min: 100, max: 300 }, ...extra });
const creds = { url: BASE, username: 'tester', password: 'secret' };

test.before(async () => {
  await startServer();
  await new ServerDB('trade-journal').info();     // create the remote database (admin task in real life)
  const res = await fetch(BASE + '/trade-journal'); assert.equal(res.status, 200);
});

test('1. works without any connection; data persists across reload (re-open)', async () => {
  const a = mk('offline');
  await a.init();
  assert.equal(a.getStatus().state, SyncState.OFFLINE);
  await a.local.put({ _id: 'trade:1', type: 'trade', symbol: 'ASML', qty: 3 });
  await a.close();
  const again = mk('offline');
  await again.init();
  assert.equal((await again.local.get('trade:1')).symbol, 'ASML');
  await again.close();
});

test('2. URL rules: https required (localhost excepted), no credentials in URL, db name appended', async () => {
  const a = mk('urls'); await a.init();
  await assert.rejects(a.connect({ url: 'http://nas.local:5984', username: 'u', password: 'p' }), /https/);
  await assert.rejects(a.connect({ url: 'https://u:p@nas.example.com', username: 'u', password: 'p' }), /credentials/);
  await assert.rejects(a.connect({ url: 'https://nas.example.com', username: '', password: '' }), /username and password/);
  const lan = mk('lan', { allowHttp: 'private' });
  for (const ok of ['http://192.168.1.20:5984', 'http://10.0.0.5:5984', 'http://172.20.1.1:5984', 'http://nas:5984', 'http://nas.local:5984', 'http://100.101.2.3:5984'])
    assert.equal(lan._buildRemoteUrl(ok), ok + '/trade-journal', ok);
  for (const bad of ['http://example.com:5984', 'http://8.8.8.8:5984', 'http://172.32.0.1:5984', 'http://nas.example.com'])
    assert.throws(() => lan._buildRemoteUrl(bad), /Plain http/, bad);
  assert.throws(() => a._buildRemoteUrl('http://192.168.1.20:5984'), /https/); // default stays strict
  assert.equal(a._buildRemoteUrl('https://nas.example.com:6984/'), 'https://nas.example.com:6984/trade-journal');
  assert.equal(a._buildRemoteUrl('https://nas.example.com:6984/trade-journal'), 'https://nas.example.com:6984/trade-journal');
  assert.equal(a.getStatus().connected, false);
  await a.close();
});

test('3. offline data syncs when connected; changes from another device sync back', async () => {
  const a = mk('devA'), b = mk('devB');
  await a.init(); await b.init();
  await a.local.put({ _id: 'trade:t1', type: 'trade', symbol: 'ASML', qty: 3, price: 1200, fee: 1 }); // created offline
  await a.connect(creds);
  await waitFor(() => a.getStatus().state === SyncState.SYNCED, 'A synced');
  assert.ok(a.getStatus().lastSync instanceof Date);
  await b.connect(creds);
  await waitFor(async () => b.local.get('trade:t1').then(() => true, () => false), 'B pulled t1');
  const d = await b.local.get('trade:t1');
  await b.local.put({ ...d, qty: 4 });                                            // change on device B
  await waitFor(async () => (await a.local.get('trade:t1')).qty === 4, 'A received B change');
  await a.disconnect(); await b.disconnect();
  assert.equal(a.getStatus().state, SyncState.OFFLINE);
  assert.equal(a._creds, null);                                                  // credentials forgotten
  await a.local.put({ _id: 'trade:offline2', type: 'trade' });                   // still works after disconnect
  await a.close(); await b.close();
});

test('4. concurrent edits: conflict detected, never overwritten silently, manual resolution, identical edits auto-resolve', async () => {
  const a = mk('cA'), b = mk('cB');
  await a.init(); await b.init();
  await a.local.put({ _id: 'trade:c1', type: 'trade', symbol: 'SHEL', qty: 10, price: 30, fee: 1 });
  await a.local.put({ _id: 'trade:same', type: 'trade', symbol: 'ABN', qty: 1, price: 5, fee: 1 });
  await a.local.put({ _id: 'settings:app', type: 'settings', currency: '€', updatedAt: '2026-01-01' });
  await a.connect(creds); await waitFor(() => a.getStatus().state === SyncState.SYNCED, 'A synced');
  await b.connect(creds); await waitFor(async () => b.local.get('settings:app').then(() => true, () => false), 'B pulled');
  await waitFor(async () => b.local.get('trade:same').then(() => true, () => false), 'B pulled same');
  await a.disconnect(); await b.disconnect();
  // both devices edit while offline
  for (const [dev, qty, cur, upd] of [[a, 11, '$', '2026-02-01'], [b, 12, '£', '2026-03-01']]) {
    const c1 = await dev.local.get('trade:c1'); await dev.local.put({ ...c1, qty });
    const s = await dev.local.get('settings:app'); await dev.local.put({ ...s, currency: cur, updatedAt: upd });
    const same = await dev.local.get('trade:same'); await dev.local.put({ ...same, qty: 2 });
  }
  const seen = [];
  a.onConflicts(list => seen.push(list.length));
  await a.connect(creds); await waitFor(() => a.getStatus().state === SyncState.SYNCED, 'A synced 2');
  await b.connect(creds); await waitFor(() => b.getStatus().state === SyncState.SYNCED, 'B synced 2');
  await waitFor(async () => { await a.scanConflicts(); return a.conflicts.size === 1; }, 'A sees exactly one manual conflict');
  const c = [...a.conflicts.values()][0];
  assert.equal(c.id, 'trade:c1');
  assert.deepEqual([c.winner.qty, ...c.losers.map(l => l.qty)].sort(), [11, 12]);  // both versions preserved
  await waitFor(async () => { const s = await a.local.get('settings:app', { conflicts: true }); const t = await a.local.get('trade:same', { conflicts: true }); return !s._conflicts && !t._conflicts; }, 'business rules resolved settings + identical trade');
  assert.ok(a.autoResolved + b.autoResolved >= 2, 'resolved by business rules on at least one device');
  assert.equal((await a.local.get('settings:app')).currency, '£');                  // newest updatedAt wins
  assert.equal((await a.local.get('trade:same')).qty, 2);
  const keep = [c.winner, ...c.losers].find(v => v.qty === 11);
  await a.resolve('trade:c1', keep);
  assert.equal(a.conflicts.size, 0);
  await waitFor(async () => (await b.local.get('trade:c1', { conflicts: true }))._conflicts === undefined && (await b.local.get('trade:c1')).qty === 11, 'B converges on resolution');
  await a.close(); await b.close();
});

test('5. keeps working when CouchDB is unavailable; resumes automatically when it returns', async () => {
  const a = mk('down'); await a.init();
  await a.connect(creds); await waitFor(() => a.getStatus().state === SyncState.SYNCED, 'synced');
  await stopServer();
  await a.local.put({ _id: 'trade:while-down', type: 'trade', symbol: 'X' });       // local write must not need the server
  await waitFor(() => a.getStatus().state === SyncState.OFFLINE, 'offline status');
  await startServer();
  await waitFor(async () => { try { await new ServerDB('trade-journal').get('trade:while-down'); return true; } catch { return false; } }, 'pushed after restart', 20000);
  await waitFor(() => a.getStatus().state === SyncState.SYNCED, 'synced again', 20000);
  await a.close();
});

test('6. connecting while the server is down does not fail: stays offline and retries', async () => {
  await stopServer();
  const a = mk('late'); await a.init();
  await a.local.put({ _id: 'trade:late1', type: 'trade' });
  await a.connect(creds);                                                            // must not throw
  await waitFor(() => a.getStatus().state === SyncState.OFFLINE, 'offline while down');
  await startServer();
  await waitFor(() => a.getStatus().state === SyncState.SYNCED, 'synced after server returns', 20000);
  await a.close();
});

test('7. error classification is consistent', () => {
  assert.equal(normalizeError({ status: 401 }).code, 'auth');
  assert.equal(normalizeError({ status: 403 }).code, 'auth');
  assert.equal(normalizeError({ status: 404 }).code, 'notfound');
  assert.equal(normalizeError({ message: 'Failed to fetch' }).code, 'unreachable');
  assert.equal(normalizeError({ status: 500, message: 'boom' }).code, 'server');
});

test('8. credentials are never persisted by the module; module has no app-specific code', () => {
  const src = fs.readFileSync(new URL('../database-sync.js', import.meta.url), 'utf8');
  assert.ok(!/localStorage|sessionStorage|document\.cookie|indexedDB\./.test(src), 'no storage APIs in the sync module');
  assert.ok(!/trade|ASML|symbol/i.test(src.replace(/trade-journal/g, '').replace(/trade:/g, '')) , 'no business terms');
});

test('9. two apps can reuse the module with separate database configurations', async () => {
  await new ServerDB('other-app').info();
  const x = new DatabaseSync({ PouchDB, localName: path.join(tmp, 'appX'), remoteName: 'trade-journal' });
  const y = new DatabaseSync({ PouchDB, localName: path.join(tmp, 'appY'), remoteName: 'other-app' });
  await x.init(); await y.init();
  await x.local.put({ _id: 'only-in-x' });
  await x.connect(creds); await y.connect(creds);
  await waitFor(() => x.getStatus().state === SyncState.SYNCED && y.getStatus().state === SyncState.SYNCED, 'both synced');
  await assert.rejects(y.local.get('only-in-x'));
  await x.close(); await y.close();
});

test.after(async () => { try { await stopServer(); } catch {} fs.rmSync(tmp, { recursive: true, force: true }); setTimeout(() => process.exit(0), 200); });
