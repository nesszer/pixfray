// Overlay sockets are read-only. close() only asks the client to leave, so a socket that keeps sending afterwards is
// dropped by a room reset, and its network can't open sockets in this room for a while. No PixFray page sends anything
// but "ping", which the runtime answers itself, and server/worker.ts refuses sockets opened by another site's page.
import { logRoomEvent } from "./developer.ts";
import type { ChannelRoom } from "./channel.ts";

/** Messages a socket may still send after the room closed it (they can be in flight) before the room drops it. */
export const MAX_STRAYS = 20;
/** How long a network that kept sending can't open sockets in this room. Its overlays keep retrying meanwhile. */
export const STRAY_BLOCK_MS = 10 * 60_000;
/** How long a reset waits, at most, for writes that are still running (a chat command can be waiting on Twitch). */
export const RESET_WAIT_MS = 3_000;
const ANSWER_MS = 100; // time for a finished write's answer to leave the room

const resetting = new WeakSet<ChannelRoom>();
const writes = new WeakMap<ChannelRoom, Set<Promise<void>>>(); // the ones still running
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Whether the room is about to reset. It refuses new writes then, before recording them, so Twitch can redeliver. */
export const isResetting = (room: ChannelRoom): boolean => resetting.has(room);

/** Notes a request that may write (not a GET), so a reset doesn't cut it off halfway. Returns `answer`. */
export function noteWrite<T>(room: ChannelRoom, method: string, answer: Promise<T>): Promise<T> {
  if (method === "GET") return answer;
  let running = writes.get(room);
  if (!running) writes.set(room, (running = new Set()));
  const over = () => void running.delete(done);
  const done: Promise<void> = answer.then(over, over);
  running.add(done);
  return answer;
}

/** Resolves once no write is running, all are on disk and the last answers have left; waits RESET_WAIT_MS at most. */
async function writesDone(room: ChannelRoom): Promise<void> {
  await Promise.race([Promise.all(writes.get(room) ?? new Set<Promise<void>>()), wait(RESET_WAIT_MS)]);
  await Promise.race([room.ctx.storage.sync().catch(() => {}), wait(RESET_WAIT_MS)]); // unsaved writes would be lost
  await wait(ANSWER_MS);
}

export function ensureStraySchema(sql: SqlStorage): void {
  sql.exec("CREATE TABLE IF NOT EXISTS socket_blocks (network TEXT PRIMARY KEY, until INTEGER NOT NULL)");
}

/** Whether this network (an "ip:" socket tag) is refused sockets now. */
export function strayBlocked(room: ChannelRoom, network: string, now: number): boolean {
  const query = "SELECT 1 FROM socket_blocks WHERE network = ? AND until > ?";
  return room.ctx.storage.sql.exec(query, network, now).toArray().length > 0;
}

/** Any client message: the first closes the socket; a client that sends MAX_STRAYS more is cut off by a room reset. */
export async function strayMessage(room: ChannelRoom, ws: WebSocket, now: number): Promise<void> {
  if (resetting.has(room)) return;
  // the attachment, not a field: the count has to outlive the room's hibernation
  const { strays = 0, ...kept }: { strays?: number } = ws.deserializeAttachment() || {};
  if (strays < MAX_STRAYS) {
    ws.serializeAttachment({ ...kept, strays: strays + 1 });
    try {
      ws.close(1008, "Read-only socket");
    } catch {}
    return;
  }
  resetting.add(room);
  // whatever fails here, the reset has to run: until it does, the room refuses every write
  try {
    const sql = room.ctx.storage.sql;
    const network = room.ctx.getTags(ws).find((tag) => tag.startsWith("ip:"));
    sql.exec("DELETE FROM socket_blocks WHERE until <= ?", now);
    if (network)
      sql.exec("INSERT OR REPLACE INTO socket_blocks (network, until) VALUES (?, ?)", network, now + STRAY_BLOCK_MS);
    logRoomEvent(room, "warn", "room reset: a client kept sending on a closed overlay socket", {});
  } finally {
    await writesDone(room).finally(() => room.ctx.abort("a client kept sending on a closed overlay socket"));
  }
}
