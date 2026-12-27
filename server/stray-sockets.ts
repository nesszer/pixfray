// Clients that keep sending on an overlay socket the room already closed. Closing a socket only sends a close frame: a
// client that ignores it keeps its connection, and every further message still runs the room and counts toward the
// account's daily Durable Object requests, past every per-request limit. Only a room reset drops such a connection, so
// the room resets itself and refuses that network's sockets for an hour. No PixFray page sends anything but "ping", which
// the runtime answers itself.
import { logRoomEvent } from "./developer.ts";
import type { ChannelRoom } from "./channel.ts";

/** Messages a socket may still send after the room closed it (they can be in flight) before the room drops it. */
export const MAX_STRAYS = 20;
/** How long a network that kept sending can't open sockets in this room. Its overlays keep retrying meanwhile. */
export const STRAY_BLOCK_MS = 60 * 60_000;

const resetting = new WeakSet<ChannelRoom>();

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
  const sql = room.ctx.storage.sql;
  const network = room.ctx.getTags(ws).find((tag) => tag.startsWith("ip:"));
  sql.exec("DELETE FROM socket_blocks WHERE until <= ?", now);
  if (network)
    sql.exec("INSERT OR REPLACE INTO socket_blocks (network, until) VALUES (?, ?)", network, now + STRAY_BLOCK_MS);
  logRoomEvent(room, "warn", "room reset: a client kept sending on a closed overlay socket", {});
  await room.ctx.storage.sync(); // a reset drops writes that aren't on disk yet
  room.ctx.abort("a client kept sending on a closed overlay socket");
}
