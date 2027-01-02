// Idle tick fast path: skip the transaction and state clone when a plain tick has nothing due.
import { duelInactivityMs } from "./model.ts";
import type { Duel, GameEvent, GameState, ReduceOutput } from "./model.ts";
import { queueDead } from "./fight-queue.ts";
import { ACTIVE_TTL_MS, MAX_DUEL_HISTORY } from "./game.ts";

/** True when a plain tick at `now` would change nothing in state or pay/crown anything (no clone or full scan). */
export function tickSettlesNothing(state: GameState, now: number): boolean {
  let terminal = 0;
  const open = new Set<string>();
  for (const duel of state.duels) {
    if (duel.status === "pending" && now >= duel.expiresAt) return false;
    // an active duel has lastActionAt (beginDuel sets it)
    if (duel.status === "active" && now - duel.lastActionAt! >= duelInactivityMs(state.config, duel)) return false;
    // paid is the room's own mark, kept on the duel but not part of the game's Duel type
    if (duel.payout && !(duel as Duel & { paid?: boolean }).paid) return false;
    if (duel.status === "completed" && duel.endedAt === now && duel.winnerId && !duel.unrated && !duel.crown)
      return false;
    if (duel.status === "pending" || duel.status === "active") {
      open.add(duel.a);
      open.add(duel.b);
    } else terminal++;
  }
  if (terminal > MAX_DUEL_HISTORY) return false;
  for (const p of state.players) {
    if (p.respawnAt && now >= p.respawnAt) return false;
    if (!open.has(p.userId) && p.respawnAt <= now && now - p.lastSeen > ACTIVE_TTL_MS) return false;
  }
  for (const lock of state.rematchLocks) if (lock.until <= now) return false;
  for (const entry of state.queue) if (queueDead(state, entry, now)) return false;
  return true;
}

/** Result for an idle plain tick on the cached state, or undefined when the normal path must run. */
export function idleTickOutput(
  event: GameEvent,
  cached: { channel: string; value: GameState } | undefined,
  channel: string,
  now: number,
): ReduceOutput | undefined {
  if (event.type !== "tick" || event.openQueue) return undefined;
  // Idle ticks read the cached state only; the fast path never mutates it (callers only read out.state).
  if (!cached || cached.channel !== channel || !tickSettlesNothing(cached.value, now)) return undefined;
  return {
    state: cached.value,
    result: { ok: true, reason: "no_change" },
    changed: false,
    visible: false,
    dirtyProfileIds: [],
    deletedProfileIds: [],
    rankResetIds: [],
    resetAllRanks: false,
  };
}
