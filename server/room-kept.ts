// Rows a room read, kept while the data they come from is unchanged. SQLite's total_changes() counts every row this
// connection has written, so a count equal to the one seen at the last read means nothing was written since. The store
// hangs off the room's DurableObjectState (one per room instance), so rooms never share rows.
//
// Four answers (board, sprites, custom, crown) are also saved in the kept_rows table, so a room that wakes up (its memory is
// gone) can answer without reading the source tables again. Triggers delete a saved row in the same transaction as a
// write to its source table (the crown's are in crown.ts, createCrownKept). A saved key is written at most once per SAVE_GAP_MS while the room is awake.
// Saving is best effort: a failed save or read answers from the query.
type Kept = { tag: string; changes: number; rows: readonly object[] };
const stores = new WeakMap<DurableObjectState, Map<string, Kept>>();
// When each saved key was last written by this room instance. A fresh wake has none, so its first save is at once.
const lastSaved = new WeakMap<DurableObjectState, Map<string, number>>();
// Storage transactions open right now, per room. A rollback does not lower total_changes(), so rows read inside a
// transaction that then fails would look current: they are never kept. Every storage transaction goes through
// ChannelRoom.transaction (channel.ts) or writeTransaction below.
const writing = new WeakMap<DurableObjectState, number>();

/** Saved rows whose JSON is longer than this are not saved: a very large answer is read from its tables again. */
const MAX_SAVED_CHARS = 500_000;
/** A saved key is written at most this often while the room is awake. A save skipped this way leaves no row behind. */
const SAVE_GAP_MS = 60_000;

const CLEAR_BOARD = "DELETE FROM kept_rows WHERE key = 'board'";
const CLEAR_SPRITES = "DELETE FROM kept_rows WHERE key = 'sprites'";
const CLEAR_CUSTOM = "DELETE FROM kept_rows WHERE key = 'custom'";

// Each write to a table a saved row is read from clears that row. The board rows also read custom_pets and
// owned_items (the pet columns of PROFILE_COLUMNS).
const CLEARING_TRIGGERS: ReadonlyArray<readonly [name: string, when: string, clear: string]> = [
  ["kept_profiles_insert", "AFTER INSERT ON profiles", CLEAR_BOARD],
  ["kept_profiles_update", "AFTER UPDATE ON profiles", CLEAR_BOARD],
  ["kept_profiles_delete", "AFTER DELETE ON profiles", CLEAR_BOARD],
  ["kept_custom_pets_insert", "AFTER INSERT ON custom_pets", CLEAR_BOARD],
  ["kept_custom_pets_update", "AFTER UPDATE ON custom_pets", CLEAR_BOARD],
  ["kept_custom_pets_delete", "AFTER DELETE ON custom_pets", CLEAR_BOARD],
  ["kept_owned_items_insert", "AFTER INSERT ON owned_items", CLEAR_BOARD],
  ["kept_owned_items_update", "AFTER UPDATE ON owned_items", CLEAR_BOARD],
  ["kept_owned_items_delete", "AFTER DELETE ON owned_items", CLEAR_BOARD],
  ["kept_viewer_sprites_insert", "AFTER INSERT ON viewer_sprites", CLEAR_SPRITES],
  ["kept_viewer_sprites_delete", "AFTER DELETE ON viewer_sprites", CLEAR_SPRITES],
  [
    "kept_viewer_sprites_update",
    "AFTER UPDATE OF id, user_id, display_name, label, width, height, walk_ok, status, reviewed_at ON viewer_sprites",
    CLEAR_SPRITES,
  ],
  ["kept_custom_characters_insert", "AFTER INSERT ON custom_characters", CLEAR_CUSTOM],
  ["kept_custom_characters_delete", "AFTER DELETE ON custom_characters", CLEAR_CUSTOM],
  ["kept_custom_characters_update", "AFTER UPDATE OF id, meta, created_at ON custom_characters", CLEAR_CUSTOM],
];

/** Creates the saved-rows table and its clearing triggers. Run after the source tables exist. */
export function ensureKeptSchema(sql: SqlStorage): void {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS kept_rows (key TEXT PRIMARY KEY, tag TEXT NOT NULL, rows TEXT NOT NULL) WITHOUT ROWID",
  );
  for (const [name, when, clear] of CLEARING_TRIGGERS) {
    sql.exec(`CREATE TRIGGER IF NOT EXISTS ${name} ${when} BEGIN ${clear}; END`);
  }
}

/** A restored room drops the saved answers and overlay looks it cached before the restore. */
export function forgetAfterRestore(room: {
  ctx: DurableObjectState;
  looksReset: boolean;
  flushLooksSoon(): void;
}): void {
  room.ctx.storage.sql.exec("DELETE FROM kept_rows"); // the table is never backed up, so its rows predate the restore
  room.looksReset = true;
  room.flushLooksSoon(); // overlays drop the saved looks they cached and fetch them again
}

/** The tag of a saved row: its SQL text and bindings, so only the same query reuses it. */
export function queryTag(query: string, bindings: readonly unknown[] = []): string {
  return JSON.stringify([query, bindings]);
}

/** Runs `run` with kept rows off inside it: reads there are neither kept nor served. */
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

function storeFor(ctx: DurableObjectState): Map<string, Kept> {
  const store = stores.get(ctx) ?? new Map<string, Kept>();
  stores.set(ctx, store);
  return store;
}

/** Only null, text and finite numbers survive the JSON round trip unchanged; anything else is not saved. */
function savable(rows: readonly object[]): boolean {
  return rows.every((row) =>
    Object.values(row).every(
      (value) => value === null || typeof value === "string" || (typeof value === "number" && Number.isFinite(value)),
    ),
  );
}

function freezeRows<T extends object>(rows: T[]): readonly T[] {
  return Object.freeze(rows.map((row) => Object.freeze(row)));
}

/** The saved rows for `key`, if they came from this `tag` and parse. A bad or unreadable saved row reads as missing. */
function savedRows<T extends object>(sql: SqlStorage, key: string, tag: string): T[] | undefined {
  let row: { tag: string; rows: string } | undefined;
  try {
    [row] = sql.exec<{ tag: string; rows: string }>("SELECT tag, rows FROM kept_rows WHERE key = ?", key).toArray();
  } catch {
    return undefined; // the read answers from the query instead
  }
  if (!row || row.tag !== tag) return undefined;
  try {
    const rows: unknown = JSON.parse(row.rows);
    return Array.isArray(rows) ? rows : undefined;
  } catch {
    return undefined;
  }
}

/** Saves `rows` under `key` (or removes an old saved row when they can't be saved), at most once per SAVE_GAP_MS. */
function saveRows(ctx: DurableObjectState, key: string, tag: string, rows: readonly object[], now: number): void {
  const saves = lastSaved.get(ctx) ?? new Map<string, number>();
  lastSaved.set(ctx, saves);
  const last = saves.get(key);
  if (last !== undefined && now - last < SAVE_GAP_MS) return; // skipped: the trigger already cleared any old row
  const json = savable(rows) ? JSON.stringify(rows) : undefined;
  try {
    besideKept(ctx, () => {
      if (json !== undefined && json.length <= MAX_SAVED_CHARS) {
        ctx.storage.sql.exec("INSERT OR REPLACE INTO kept_rows (key, tag, rows) VALUES (?, ?, ?)", key, tag, json);
      } else {
        ctx.storage.sql.exec("DELETE FROM kept_rows WHERE key = ?", key);
      }
    });
    saves.set(key, now);
  } catch {
    // A failed write (the daily write limit, say) leaves the answer to the query the caller already ran.
  }
}

/**
 * The rows kept under `key` if they are current: in memory with no write since they were read, or (when `saved`)
 * saved with this `tag`. Reads nothing from the source tables.
 */
export function currentRows<T extends object>(
  ctx: DurableObjectState,
  key: string,
  tag: string,
  { saved = true }: { saved?: boolean } = {},
): readonly T[] | undefined {
  if (writing.get(ctx)) return undefined;
  const sql = ctx.storage.sql;
  const hit = stores.get(ctx)?.get(key);
  if (hit && hit.tag === tag && hit.changes === totalChanges(sql)) {
    return hit.rows as readonly T[]; // the store only holds rows this key's read made, so their objects are T
  }
  const fromDisk = saved ? savedRows<T>(sql, key, tag) : undefined;
  if (!fromDisk) return undefined;
  const rows = freezeRows(fromDisk);
  storeFor(ctx).set(key, { tag, changes: totalChanges(sql), rows });
  return rows;
}

/**
 * The rows `read` returns, reused under `key` while no write has happened since they were read. `tag` holds the
 * query's arguments (see queryTag); a different tag reads again. The rows are frozen: callers build new objects from them.
 * `saved: false` keeps them in memory only, for answers not worth a saved row. `now` is the caller's clock, used for the save gap.
 */
export function keptRows<T extends object>(
  ctx: DurableObjectState,
  key: string,
  tag: string,
  read: () => T[],
  { saved = true, now }: { saved?: boolean; now: number },
): readonly T[] {
  if (writing.get(ctx)) return freezeRows(read());
  const current = currentRows<T>(ctx, key, tag, { saved });
  if (current) return current;
  const rows = freezeRows(read());
  if (saved) saveRows(ctx, key, tag, rows, now);
  storeFor(ctx).set(key, { tag, changes: totalChanges(ctx.storage.sql), rows });
  return rows;
}
