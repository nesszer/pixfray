// Parked timers: while Twitch says a channel is offline and no OBS overlay is open, its reminder, automatic boss and automatic loot
// drop are not scheduled, so they don't wake the room (loot_drop.parked = 1; 0 is live or unknown). Twitch sends us no
// going-live signal, so a parked room asks again at the hourly chat check, a chat command, an overlay or /dev-live. The
// timers only run while the bot reads chat, so a parked room always has that hourly check (channel.ts chatCheckDue).
import { logRoomError } from "./developer.ts";
import { currentStream } from "./room-economy.ts";
import { randomHex } from "./room-shared.ts";
import type { ChannelRoom } from "./channel.ts";

const nextAt = (room: ChannelRoom, table: "bot_reminder" | "loot_drop"): number =>
  room.ctx.storage.sql.exec<{ next_at: number }>(`SELECT next_at FROM ${table} WHERE id = 1`).toArray()[0]?.next_at ??
  0;
export const timersParked = (room: ChannelRoom): boolean =>
  room.ctx.storage.sql.exec("SELECT 1 FROM loot_drop WHERE id = 1 AND parked = 1").toArray().length > 0;
/** When the next reminder or automatic drop is due; 0 when none is set or the timers are parked. */
export const nextReminderAt = (room: ChannelRoom): number => (timersParked(room) ? 0 : nextAt(room, "bot_reminder"));
export const nextDropAt = (room: ChannelRoom): number => (timersParked(room) ? 0 : nextAt(room, "loot_drop"));

// Starts the timers again. A time that passed while parked moves on by whole intervals, so nothing posts at this moment.
function unpark(room: ChannelRoom, channel: string, now: number): void {
  const sql = room.ctx.storage.sql;
  const { reminderMin, lootEveryMin } = room.readState(channel).config;
  sql.exec("UPDATE loot_drop SET parked = 0 WHERE id = 1");
  sql.exec("UPDATE boss_fight SET auto_at = 0 WHERE id = 1 AND auto_at <= ? AND auto_at > 0", now); // a fresh wait
  for (const [table, minutes] of [
    ["bot_reminder", reminderMin],
    ["loot_drop", lootEveryMin],
  ] as const) {
    const step = (Number(minutes) || 0) * 60_000,
      next = nextAt(room, table);
    if (step > 0 && next > 0 && next <= now)
      sql.exec(`UPDATE ${table} SET next_at = ? WHERE id = 1`, next + (Math.floor((now - next) / step) + 1) * step);
  }
}

// Whether Twitch says the channel is offline; a failed lookup is unknown, which counts as live.
async function saysOffline(room: ChannelRoom, channel: string, now: number): Promise<boolean> {
  try {
    return (await currentStream(room, channel, now)) === null;
  } catch {
    return false;
  }
}

/** Asks Twitch for a parked room and starts its timers unless the channel is still offline. Never throws. */
export async function unparkIfLive(room: ChannelRoom, channel: string, now: number, path: string): Promise<void> {
  try {
    if (!timersParked(room) || (await saysOffline(room, channel, now))) return;
    if (!timersParked(room)) return; // another wake came first
    unpark(room, channel, now);
    if (path !== "alarm:unpark") await room.scheduleAlarm(room.readState(channel)); // the alarm sets the next one itself
  } catch (error) {
    logRoomError(room, error, { path, method: "WAKE" });
  }
}

/** Test site only: the pretend live state currentStream reads (true, false, or anything else to ask Twitch again). */
export function setDevLive(room: ChannelRoom, live: unknown, streamId: string, now: number) {
  const sql = room.ctx.storage.sql;
  if (typeof live !== "boolean") sql.exec("DELETE FROM dev_live");
  else
    sql.exec(
      "INSERT OR REPLACE INTO dev_live (id, stream_id, started_at) VALUES (1, ?, ?)",
      live ? "dev-" + (/^[a-z0-9_-]{1,36}$/i.test(streamId) ? streamId : randomHex().slice(0, 12)) : "",
      now,
    );
  const row = sql.exec<{ stream_id: string }>("SELECT stream_id FROM dev_live WHERE id = 1").toArray()[0];
  return { live: row ? Boolean(row.stream_id) : null, streamId: row?.stream_id || "" };
}

/** An overlay connected: the timers run as they do with any open overlay, live or not. Never throws. */
export async function unparkForOverlay(room: ChannelRoom, channel: string, now: number): Promise<void> {
  try {
    if (!timersParked(room)) return;
    unpark(room, channel, now);
    await room.scheduleAlarm(room.readState(channel));
  } catch (error) {
    logRoomError(room, error, { path: "wake:overlay", method: "WAKE" });
  }
}

/** After an alarm that ran a reminder or drop: parks the timers when the channel is offline and no overlay is open. */
export async function parkIfOffline(room: ChannelRoom, channel: string, reasons: string[], now: number): Promise<void> {
  if (!reasons.some((why) => why === "reminder" || why === "loot" || why === "boss_auto")) return;
  try {
    if (timersParked(room) || !(await saysOffline(room, channel, now))) return;
    // counted after the wait: an overlay may have connected meanwhile
    if (room.ctx.getWebSockets("overlay").length === 0)
      room.ctx.storage.sql.exec("UPDATE loot_drop SET parked = 1 WHERE id = 1");
  } catch (error) {
    logRoomError(room, error, { path: "alarm:park", method: "ALARM" });
  }
}
