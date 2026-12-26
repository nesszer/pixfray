// The fight line's limits and which waiting fights are over (docs/CONTRACTS.md §6). server/game.ts opens and queues them.
import type { GameState, QueuedFight } from "./model.ts";
import { duelDayFull } from "./duel-day.ts";

export const QUEUE_TTL_MS = 120_000;
export const QUEUE_PER_FIGHTER = 2;
export const QUEUE_MAX = 10;
/** Refusals that put a quick challenge in line. */
export const QUEUEABLE = new Set(["player_busy", "result_hidden", "respawning", "channel_full"]);

// The channel, the bot, chat or either fighter can't take a fight, so the entry goes without a word.
function queueOff(state: GameState, entry: QueuedFight): boolean {
  const registered = (id: string) => state.players.find((p) => p.userId === id)?.registered;
  return (
    !state.config.enabled ||
    state.config.botEnabled === false ||
    !state.chat.connected ||
    !registered(entry.a) ||
    !registered(entry.b)
  );
}

/** A queue entry is dead when it expires, can't take a fight, or the day's duel limit is reached. */
export const queueDead = (state: GameState, entry: QueuedFight, now: number): boolean =>
  now >= entry.expiresAt || queueOff(state, entry) || duelDayFull(state.duelDay, now);

/** Drops the dead entries and returns the ones that only ran out of time (not the day-limit ones: those end quietly). */
export function dropDead(state: GameState, now: number): QueuedFight[] {
  const dead = state.queue.filter((entry) => queueDead(state, entry, now));
  if (dead.length) state.queue = state.queue.filter((entry) => !dead.includes(entry));
  return dead.filter((entry) => !queueOff(state, entry) && !duelDayFull(state.duelDay, now));
}
