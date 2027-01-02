// Schema version fast path for ChannelRoom's constructor: a room whose schema_version is current skips the full DDL
// while still running the runtime side effects the schema block used to do on every wake.
import { pruneRankLog } from "./ranklog.ts";
import { rollUnrolledLegendaryPets } from "./pets.ts";
import { syncPetBoosts } from "./room-economy.ts";
import type { ChannelRoom } from "./channel.ts";

/** Bump whenever the schema or any ensure*Schema call in ChannelRoom's constructor changes, so rooms run the DDL once more. */
export const SCHEMA_VERSION = 1;

/** True when the room's schema is current; runs rank_log pruning and unrolled legendary pet rolls on the fast path. */
export function schemaIsCurrent(room: ChannelRoom): boolean {
  const sql = room.ctx.storage.sql;
  let version: number | undefined;
  try {
    version = sql.exec<{ v: number }>("SELECT v FROM schema_version WHERE id = 1").toArray()[0]?.v;
  } catch {
    return false; // no schema_version table yet: a room from before the fast path
  }
  if (version !== SCHEMA_VERSION) return false;
  room.seenMessages = new Map();
  pruneRankLog(sql, Date.now());
  applyRolledPets(room, rollUnrolledLegendaryPets(sql));
  return true;
}

/** Records that the full schema block completed, so later wakes take the fast path. */
export function writeSchemaVersion(sql: SqlStorage): void {
  sql.exec("CREATE TABLE IF NOT EXISTS schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), v INTEGER NOT NULL)");
  sql.exec("INSERT OR REPLACE INTO schema_version (id, v) VALUES (1, ?)", SCHEMA_VERSION);
}

/** Legendary pets just rolled: fighters on stage take their rolled boost. */
export function applyRolledPets(room: ChannelRoom, rolled: string[]): void {
  if (!rolled.length) return;
  const stored = room.readStoredState();
  if (typeof stored?.channel !== "string") return;
  const state = room.readState(stored.channel);
  if (syncPetBoosts(room, state, rolled)) {
    state.revision += 1;
    room.writeState(state);
  }
}
