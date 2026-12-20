/* Application-specific sync configuration. The shared module (database-sync.js) never changes. */

export const dbConfig = {
  localName: 'trade-journal',   // local PouchDB (IndexedDB)
  remoteName: 'trade-journal',  // CouchDB database on the NAS: keep identical to the local name
  allowHttp: 'private',         // CouchDB on the home network may use plain http://; anything else must be https://
};

const IGNORED = new Set(['_id', '_rev', 'updatedAt']);
const sameContent = (a, b) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)].filter(k => !IGNORED.has(k)));
  for (const k of keys) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) return false;
  return true;
};

/**
 * Business rules for conflicting revisions of the same document.
 * Return a document to resolve automatically, or 'manual' to ask the user.
 *
 * - trade:*   identical content (only metadata differs) -> keep one copy.
 *             Different content -> never overwrite silently: the user decides.
 * - settings:* low-stakes preferences -> newest `updatedAt` wins.
 */
export async function resolveConflict({ id, winner, losers }) {
  const all = [winner, ...losers];
  if (all.every(d => sameContent(d, winner))) return winner;
  if (id.startsWith('settings:')) {
    return all.slice().sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0];
  }
  return 'manual';
}
