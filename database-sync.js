/**
 * database-sync.js — reusable offline-first sync module (PouchDB <-> CouchDB).
 *
 * Copy this file unchanged into any project. It knows nothing about the app:
 * database names, conflict rules and UI live in the application.
 *
 *   import { DatabaseSync, SyncState } from './database-sync.js';
 *   const sync = new DatabaseSync({ localName: 'my-app', remoteName: 'my-app', resolveConflict });
 *   await sync.init();                       // opens the local PouchDB (works offline)
 *   sync.local.put({...});                   // ALL app reads/writes go to the local database
 *   sync.onStatus(s => render(s));           // offline | connecting | syncing | synced | error
 *   await sync.connect({ url, username, password });   // live push/pull with automatic retry
 *   await sync.disconnect();                 // stops sync and forgets the credentials
 *
 * Requires the PouchDB browser build (global `PouchDB`) or pass `PouchDB` in the options.
 * Credentials are only ever held in memory; nothing is written to storage.
 */

export const SyncState = Object.freeze({
  OFFLINE: 'offline',
  CONNECTING: 'connecting',
  SYNCING: 'syncing',
  SYNCED: 'synced',
  ERROR: 'error',
});

export class DatabaseSyncError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.name = 'DatabaseSyncError';
    this.code = code; // config | auth | notfound | unreachable | server | conflict | local | unknown
    this.cause = cause;
  }
}

/** Turn any PouchDB / network error into one consistent DatabaseSyncError. */
export function normalizeError(err) {
  if (err instanceof DatabaseSyncError) return err;
  const status = err && err.status;
  const msg = (err && (err.reason || err.message)) || String(err);
  if (status === 401 || status === 403) return new DatabaseSyncError('auth', 'Wrong username or password, or this user has no access to the database.', err);
  if (status === 404) return new DatabaseSyncError('notfound', 'The database does not exist on the server (check the server URL and database name).', err);
  if (status >= 500 && !/fetch|network/i.test(msg)) return new DatabaseSyncError('server', `The server reported an error (${status}).`, err);
  if (!status || status === 0 || /failed to fetch|network|ECONN|ENOTFOUND|ETIMEDOUT|timeout/i.test(msg)) {
    return new DatabaseSyncError('unreachable', 'Cannot reach the server. It may be offline, or CORS is not configured for this app\'s address.', err);
  }
  return new DatabaseSyncError('unknown', msg, err);
}

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/** True for hosts that are only reachable on a home/office network (LAN, .local names, plain names like "nas", Tailscale). */
export function isPrivateHost(h) {
  if (LOCAL_HOSTS.includes(h)) return true;
  if (!h.includes('.') && !h.includes(':')) return true; // plain hostname such as "nas"
  if (/\.(local|lan|home\.arpa|internal)$/.test(h)) return true;
  const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const a = +m[1], b = +m[2];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  return /^\[(fd|fc|fe80)/i.test(h);
}

export class DatabaseSync {
  /**
   * @param {object}   options
   * @param {string}   options.localName            local PouchDB name
   * @param {string}   [options.remoteName]         remote database name (default: same as local)
   * @param {object}   [options.localOptions]       extra PouchDB options for the local database
   * @param {function} [options.resolveConflict]    async ({id, winner, losers}) => doc | 'manual' | null
   * @param {object}   [options.retry]              {min, max} back-off in ms
   * @param {string}   [options.allowHttp='localhost']  where plain http:// is accepted: 'localhost' | 'private' (home/office network addresses) | 'any'. https:// is always accepted.
   * @param {function} [options.PouchDB]            PouchDB constructor (defaults to globalThis.PouchDB)
   */
  constructor(options = {}) {
    const { PouchDB = globalThis.PouchDB, localName, remoteName, localOptions = {}, resolveConflict = null, retry = {}, allowHttp = 'localhost' } = options;
    if (!PouchDB) throw new DatabaseSyncError('config', 'PouchDB is not loaded.');
    if (!localName) throw new DatabaseSyncError('config', 'localName is required.');
    this.PouchDB = PouchDB;
    this.localName = localName;
    this.remoteName = remoteName || localName;
    this.localOptions = localOptions;
    this.resolveConflict = resolveConflict;
    this.retryOptions = { min: retry.min || 1000, max: retry.max || 30000 };
    this.allowHttp = allowHttp;

    this.local = null;
    this.conflicts = new Map(); // id -> {id, winner, losers[]}  (need manual resolution)
    this.autoResolved = 0;

    this._creds = null;        // {url, username, password} — memory only
    this._remote = null;
    this._sync = null;
    this._changes = null;
    this._scanning = null;
    this._listeners = { status: new Set(), conflicts: new Set(), change: new Set(), error: new Set() };
    this._status = { state: SyncState.OFFLINE, message: 'Offline – working locally.', lastSync: null, connected: false, error: null };

    this._onOnline = () => { if (this._creds && !this._sync) this.retry().catch(() => {}); else if (this._creds) this._setStatus(SyncState.CONNECTING, 'Back online – reconnecting…'); };
    this._onOffline = () => { if (this._creds) this._setStatus(SyncState.OFFLINE, 'No internet – working locally. Sync resumes automatically.'); };
  }

  /* ---------------- lifecycle ---------------- */

  /** Open the local database. Never touches the network. */
  async init() {
    try {
      this.local = new this.PouchDB(this.localName, this.localOptions);
      await this.local.info();
    } catch (e) {
      throw new DatabaseSyncError('local', 'Could not open the local database: ' + ((e && e.message) || e), e);
    }
    this._changes = this.local.changes({ since: 'now', live: true })
      .on('change', ch => this._emit('change', ch))
      .on('error', e => this._report(e));
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this._onOnline);
      window.addEventListener('offline', this._onOffline);
    }
    await this.scanConflicts();
    return this.local;
  }

  async close() {
    await this.disconnect();
    if (this._changes) this._changes.cancel();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this._onOnline);
      window.removeEventListener('offline', this._onOffline);
    }
    if (this.local) await this.local.close();
  }

  /* ---------------- status & events ---------------- */

  getStatus() { return { ...this._status, conflicts: this.conflicts.size, autoResolved: this.autoResolved }; }

  /** Subscribe to status changes. Called immediately with the current status. Returns an unsubscribe function. */
  onStatus(cb) { return this._subscribe('status', cb, this.getStatus()); }
  /** Called with an array of conflicts that need manual resolution (empty array when none). */
  onConflicts(cb) { return this._subscribe('conflicts', cb, [...this.conflicts.values()]); }
  /** Called for every change in the local database (own writes and replicated ones). */
  onChange(cb) { return this._subscribe('change', cb); }
  /** Called with a DatabaseSyncError for every reported problem. */
  onError(cb) { return this._subscribe('error', cb); }

  _subscribe(type, cb, initial) {
    this._listeners[type].add(cb);
    if (initial !== undefined) { try { cb(initial); } catch (e) { console.error(e); } }
    return () => this._listeners[type].delete(cb);
  }
  _emit(type, payload) {
    this._listeners[type].forEach(cb => { try { cb(payload); } catch (e) { console.error(e); } });
  }
  _setStatus(state, message, extra = {}) {
    this._status = { ...this._status, state, message, connected: !!this._creds, insecure: !!(this._creds && this._insecure), ...extra };
    this._emit('status', this.getStatus());
  }
  _report(err) {
    const e = normalizeError(err);
    this._emit('error', e);
    return e;
  }

  /* ---------------- connection ---------------- */

  _buildRemoteUrl(input) {
    let u;
    try { u = new URL(String(input || '').trim()); }
    catch { throw new DatabaseSyncError('config', 'Enter a valid server URL, for example https://nas.example.com:6984'); }
    if (u.protocol !== 'https:') {
      const allowed = u.protocol === 'http:' && (this.allowHttp === 'any'
        || (this.allowHttp === 'private' && isPrivateHost(u.hostname))
        || LOCAL_HOSTS.includes(u.hostname));
      if (!allowed) {
        throw new DatabaseSyncError('config', this.allowHttp === 'private'
          ? 'Plain http:// is only allowed for addresses on your own network (for example 192.168.x.x or nas.local). Use https:// for anything else.'
          : 'Use an https:// address. Plain http:// is only allowed for localhost.');
      }
      // Browsers block http requests from an https page (mixed content), except to localhost.
      if (typeof location !== 'undefined' && location.protocol === 'https:' && !LOCAL_HOSTS.includes(u.hostname)) {
        throw new DatabaseSyncError('config', 'This page is opened over https, so the browser blocks an http:// CouchDB. Open the app over http on your own network, or give CouchDB an https address.');
      }
    }
    if (u.username || u.password) throw new DatabaseSyncError('config', 'Do not put credentials in the URL. Use the username and password fields.');
    u.search = ''; u.hash = '';
    let path = u.pathname.replace(/\/+$/, '');
    if (!path.endsWith('/' + this.remoteName)) path += '/' + this.remoteName;
    u.pathname = path;
    return u.toString();
  }

  /** Connect and start live, bidirectional replication with automatic retry. */
  async connect({ url, username, password } = {}) {
    if (!this.local) throw new DatabaseSyncError('local', 'Call init() first.');
    const target = this._buildRemoteUrl(url);
    if (!username || !password) throw new DatabaseSyncError('auth', 'Enter both username and password.');
    await this.disconnect();
    this._creds = { url: target, username, password };
    this._insecure = target.startsWith('http:');
    this._setStatus(SyncState.CONNECTING, 'Connecting to CouchDB…', { error: null });
    await this._start(true);
  }

  async _start(throwOnFatal) {
    const { url, username, password } = this._creds;
    const remote = new this.PouchDB(url, { skip_setup: true, auth: { username, password } });
    this._remote = remote;
    try {
      await remote.info(); // verifies server reachable, credentials and database
    } catch (err) {
      const e = normalizeError(err);
      if (e.code !== 'unreachable') { this._fatal(e); if (throwOnFatal) throw e; return; }
      // Server not reachable right now: keep working locally and let PouchDB retry.
      this._emit('error', e);
    }
    if (!this._creds) return; // disconnected meanwhile
    const backOff = delay => Math.min(Math.max(delay * 2, this.retryOptions.min), this.retryOptions.max);
    const s = this.local.sync(remote, { live: true, retry: true, back_off_function: backOff });
    this._sync = s;
    // PouchDB reports an unreachable server on the pull/push replications ('requestError' / 'paused' with an
    // error), not on the combined sync object, so each direction is tracked separately.
    const track = { pull: { paused: false, err: null }, push: { paused: false, err: null } };
    const refresh = () => {
      if (this._sync !== s) return;
      if (track.pull.err || track.push.err) {
        if (this._status.state !== SyncState.OFFLINE || navigator.onLine !== false) {
          this._setStatus(SyncState.OFFLINE, 'Server unreachable – working locally. Retrying automatically…');
        }
      } else if (track.pull.paused && track.push.paused && this._status.state !== SyncState.SYNCED) {
        this._setStatus(SyncState.SYNCED, 'All changes synchronised.', { lastSync: new Date(), error: null });
        this.scanConflicts().catch(e => this._report(e));
      } else if (track.pull.paused && track.push.paused) {
        this._status.lastSync = new Date();
      }
    };
    for (const dir of ['pull', 'push']) {
      const r = s[dir];
      if (!r) continue;
      r.on('requestError', err => { track[dir].err = err; track[dir].paused = true; refresh(); })
        .on('active', () => { track[dir].err = null; track[dir].paused = false; this._setStatus(SyncState.SYNCING, 'Synchronising…'); })
        .on('paused', err => { track[dir].err = err || null; track[dir].paused = true; refresh(); });
    }
    s.on('change', info => {
      this._setStatus(SyncState.SYNCING, 'Synchronising…');
      if (info.direction === 'pull' && info.change && info.change.docs) this._checkConflicts(info.change.docs.map(d => d._id));
    })
      .on('denied', err => this._report(err))
      .on('error', err => { const e = normalizeError(err); this._fatal(e); });
    if (typeof navigator !== 'undefined' && navigator.onLine === false) this._setStatus(SyncState.OFFLINE, 'No internet – working locally. Sync resumes automatically.');
  }

  _fatal(e) {
    this._emit('error', e);
    if (this._sync) { this._sync.cancel(); this._sync = null; }
    if (e.code === 'auth' || e.code === 'config') this._creds = null; // do not keep rejected credentials
    this._setStatus(SyncState.ERROR, e.message, { error: e, connected: !!this._creds });
  }

  /** Manual retry / "sync now": restarts replication using the in-memory credentials. */
  async retry() {
    if (!this._creds) throw new DatabaseSyncError('config', 'Not connected. Connect first.');
    if (this._sync) { this._sync.cancel(); this._sync = null; }
    this._setStatus(SyncState.CONNECTING, 'Connecting to CouchDB…', { error: null });
    await this._start(true);
  }

  /** Stop syncing and forget the credentials. Local data stays untouched. */
  async disconnect() {
    if (this._sync) { this._sync.cancel(); this._sync = null; }
    const remote = this._remote;
    this._remote = null;
    this._creds = null;
    if (remote && remote.close) { try { await remote.close(); } catch { /* ignore */ } }
    this._setStatus(SyncState.OFFLINE, 'Offline – working locally.', { connected: false, error: null });
  }

  /* ---------------- conflicts ---------------- */

  async scanConflicts() {
    if (this._scanning) return this._scanning;
    this._scanning = (async () => {
      const res = await this.local.allDocs({ include_docs: true, conflicts: true });
      const ids = res.rows.filter(r => r.doc && r.doc._conflicts && r.doc._conflicts.length).map(r => r.id);
      for (const id of [...this.conflicts.keys()]) if (!ids.includes(id)) this.conflicts.delete(id);
      for (const id of ids) await this._handleConflict(id);
      this._emit('conflicts', [...this.conflicts.values()]);
      this._setStatus(this._status.state, this._status.message);
    })().finally(() => { this._scanning = null; });
    return this._scanning;
  }

  async _checkConflicts(ids) {
    for (const id of ids) {
      let doc = null;
      try { doc = await this.local.get(id, { conflicts: true }); } catch { continue; }
      if (doc._conflicts && doc._conflicts.length) await this._handleConflict(id);
    }
    this._emit('conflicts', [...this.conflicts.values()]);
    this._setStatus(this._status.state, this._status.message);
  }

  async _handleConflict(id) {
    try {
      const winner = await this.local.get(id, { conflicts: true });
      if (!winner._conflicts || !winner._conflicts.length) { this.conflicts.delete(id); return; }
      const losers = await Promise.all(winner._conflicts.map(rev => this.local.get(id, { rev })));
      let resolution = null;
      if (this.resolveConflict) {
        try { resolution = await this.resolveConflict({ id, winner: stripMeta(winner), losers: losers.map(stripMeta) }); }
        catch (e) { this._report(e); }
      }
      if (resolution && resolution !== 'manual' && typeof resolution === 'object') {
        await this._apply(id, winner, losers, resolution);
        this.conflicts.delete(id);
        this.autoResolved++;
      } else {
        this.conflicts.set(id, { id, winner: stripMeta(winner, true), losers: losers.map(l => stripMeta(l, true)) });
      }
    } catch (e) {
      this._report(new DatabaseSyncError('conflict', 'Could not process a sync conflict: ' + ((e && e.message) || e), e));
    }
  }

  async _apply(id, winner, losers, doc) {
    const clean = stripMeta(doc);
    const docs = [{ ...clean, _id: id, _rev: winner._rev }, ...losers.map(l => ({ _id: id, _rev: l._rev, _deleted: true }))];
    const results = await this.local.bulkDocs(docs);
    const bad = results.find(r => r.error);
    if (bad) throw new DatabaseSyncError('conflict', 'Could not store the resolved version: ' + (bad.reason || bad.message || bad.name), bad);
  }

  /**
   * Manually resolve a conflict: `chosen` is the full document content to keep
   * (usually one of conflict.winner / conflict.losers, or a merged object).
   */
  async resolve(id, chosen) {
    const winner = await this.local.get(id, { conflicts: true });
    const losers = await Promise.all((winner._conflicts || []).map(rev => this.local.get(id, { rev })));
    await this._apply(id, winner, losers, chosen);
    this.conflicts.delete(id);
    this._emit('conflicts', [...this.conflicts.values()]);
    this._setStatus(this._status.state, this._status.message);
  }
}

/** Remove PouchDB bookkeeping fields. With keepRev the revision is kept so the UI can show it. */
function stripMeta(doc, keepRev = false) {
  const out = { ...doc };
  delete out._conflicts; delete out._deleted_conflicts; delete out._revisions; delete out._revs_info;
  if (!keepRev) delete out._rev;
  return out;
}
