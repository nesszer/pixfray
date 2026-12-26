// Rows a room read, kept until a write changes its database. SQLite's total_changes() counts every row this
// connection has written, so the count seen at the last read means nothing was written since. The store hangs off
// the room's DurableObjectState (one per instance), so rooms never share rows.
type Kept = { tag: string; changes: number; rows: readonly object[] };
const stores = new WeakMap<DurableObjectState, Map<string, Kept>>();
// Storage transactions open right now, per room. A rollback does not lower total_changes(), so rows read inside a
// transaction that then fails would look current: they are never kept. Every storage transaction goes through
// ChannelRoom.transaction (channel.ts) or writeTransaction below.
const writing = new WeakMap<DurableObjectState, number>();

/** Runs `run` (a storage transaction) with kept rows off inside it: reads there are neither kept nor served. */
export function duringWrite<T>(ctx: DurableObjectState, run: () => T): T {
  const depth = writing.get(ctx) ?? 0;
  writing.set(ctx, depth + 1);
  try {
    return run();
  } finally {
    writing.set(ctx, depth);
  }
}

/** A storage transaction with kept rows off inside it (for room code outside ChannelRoom). */
export function writeTransaction<T>(ctx: DurableObjectState, run: () => T): T {
  return duringWrite(ctx, () => ctx.storage.transactionSync(run));
}

function totalChanges(sql: SqlStorage): number {
  const [row] = sql.exec<{ n: number }>("SELECT total_changes() AS n").toArray() as [{ n: number }]; // always one row
  return row.n;
}

/**
 * Runs a write to a table no kept read uses (the daily counters), so it doesn't make current rows look old. Rows that
 * were already out of date stay so, and inside a transaction nothing is carried over.
 */
export function besideKept(ctx: DurableObjectState, write: () => void): void {
  const store = stores.get(ctx);
  if (!store || writing.get(ctx)) return write();
  const before = totalChanges(ctx.storage.sql);
  write();
  const after = totalChanges(ctx.storage.sql);
  for (const kept of store.values()) if (kept.changes === before) kept.changes = after;
}

/**
 * The rows `read` returns, reused under `key` while no write has happened since they were read. `tag` holds the
 * query's arguments; a different tag reads again. The rows are frozen: callers build new objects from them.
 */
export function keptRows<T extends object>(
  ctx: DurableObjectState,
  key: string,
  tag: string,
  read: () => T[],
): readonly T[] {
  if (writing.get(ctx)) return Object.freeze(read().map((row) => Object.freeze(row)));
  const changes = totalChanges(ctx.storage.sql);
  const store = stores.get(ctx) ?? new Map<string, Kept>();
  stores.set(ctx, store);
  const hit = store.get(key);
  if (hit && hit.tag === tag && hit.changes === changes) return hit.rows as readonly T[]; // stored by this key's read
  const rows = Object.freeze(read().map((row) => Object.freeze(row)));
  store.set(key, { tag, changes, rows });
  return rows;
}
