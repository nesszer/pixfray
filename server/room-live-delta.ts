// Live snapshot frames: sockets that asked for ?delta=1 get only changed players, removed ids and new events; older
// sockets keep receiving full snapshots exactly as before.
import type { Snapshot } from "./model.ts";

/** The room fields the delta baseline keeps between flushes. */
export type LiveDeltaRoom = {
  liveSent: string | undefined;
  livePlayerJson: Map<string, string> | undefined;
  liveEventId: string | null | undefined;
};

/** A live socket that opted into delta frames (?delta=1); sockets without it keep receiving full snapshots. */
export function isDeltaSocket(ws: WebSocket): boolean {
  try {
    // as: upgrade() serialized this attachment; older sockets have no delta field
    return (ws.deserializeAttachment() as { delta?: boolean } | null)?.delta === true;
  } catch {
    return false;
  }
}

/** The first delta socket starts the shared baseline at its full first frame, so the next flush only sends changes. */
export function startLiveBase(room: LiveDeltaRoom, first: Snapshot, delta: boolean): void {
  if (!delta) return;
  room.livePlayerJson = new Map(first.players.map((p) => [String(p.userId), JSON.stringify(p)]));
  room.liveEventId = first.events.length ? String(first.events[first.events.length - 1]?.id ?? "") : null;
}

/** Sends the waiting snapshot now, unless it is the same as the last one sent (serverNow aside). */
export function flushLiveFrame(
  room: LiveDeltaRoom,
  snapshot: Snapshot & { build: string },
  sockets: WebSocket[],
  sendText: (text: string, sockets: WebSocket[]) => void,
): void {
  const { serverNow, ...rest } = snapshot,
    deltaSockets = sockets.filter(isDeltaSocket),
    legacySockets = sockets.filter((ws) => !isDeltaSocket(ws));
  if (!deltaSockets.length) {
    const same = JSON.stringify(rest);
    if (same === room.liveSent) return;
    room.liveSent = same;
    // serverNow goes last, so the text without it is the comparison key and the whole frame costs one stringify
    sendText(same.slice(0, -1) + ',"serverNow":' + serverNow + "}", legacySockets);
    return;
  }
  const { players = [], events = [], ...top } = rest,
    entries = players.map((p) => [String(p.userId), JSON.stringify(p)] as const),
    playerJson = new Map(entries),
    old = room.livePlayerJson,
    changed = players.filter((p) => old?.get(String(p.userId)) !== playerJson.get(String(p.userId))),
    removed = [...(old?.keys() ?? [])].filter((id) => !playerJson.has(id)),
    lastId = events.length ? String(events[events.length - 1]?.id ?? "") : "",
    key = JSON.stringify(top) + "|" + entries.map(([id, json]) => id + "=" + json).join("|") + "|" + lastId;
  if (key === room.liveSent) return;
  room.liveSent = key;
  let newEvents = events;
  if (old && room.liveEventId !== null && room.liveEventId !== undefined) {
    const at = events.findIndex((event) => String(event.id) === room.liveEventId);
    newEvents = at >= 0 ? events.slice(at + 1) : events;
  }
  room.livePlayerJson = playerJson;
  room.liveEventId = lastId || null;
  // No baseline: the room woke from hibernation with its sockets still open, and can't say who left. All get a full frame.
  const full = old ? legacySockets : sockets;
  if (full.length) sendText(JSON.stringify(rest).slice(0, -1) + ',"serverNow":' + serverNow + "}", full);
  if (!old) return;
  sendText(
    JSON.stringify({ ...top, players: changed, removed, events: newEvents, delta: true, serverNow }),
    deltaSockets,
  );
}
