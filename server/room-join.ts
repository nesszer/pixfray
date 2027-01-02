// The snapshot a new live socket gets at once. After a deploy or a network drop every overlay and page rejoins within
// moments and gets the same state, so the room ticks and serializes once per LIVE_FLUSH_MS, not once per socket.
import { LIVE_FLUSH_MS } from "./channel.ts";
import type { ChannelRoom } from "./channel.ts";
import { welcomeFirstOverlay } from "./setup-steps.ts";

export function sendJoinSnapshot(
  room: ChannelRoom,
  channel: string,
  server: WebSocket,
  trustedOverlay: boolean,
  now: number,
): void {
  const held = room.joinCache;
  let state, text, at, changed;
  // A state write replaces the state object. Loot, boss and crown changes don't: sendLive and broadcast clear the cache.
  if (held && held.state === room.stateCache?.state?.value && now - held.at < LIVE_FLUSH_MS) {
    ({ state, text, at } = held);
    changed = false;
  } else {
    ({ state, changed } = room.advance(channel, { type: "tick" }, now));
    const { serverNow: _now, ...rest } = room.publicState(state);
    text = JSON.stringify(rest).slice(0, -1);
    at = now;
  }
  server.send(text + ',"serverNow":' + now + "}");
  if (trustedOverlay) welcomeFirstOverlay(room, server, state);
  // A snapshot still waiting would be older than the one this socket just got: the others get this one instead.
  if (changed || room.liveState) room.broadcast(state);
  const current = room.stateCache?.state?.value;
  if (current) room.joinCache = { state: current, at, text }; // after broadcast, which clears it
}
