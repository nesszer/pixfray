// The duels a room starts per UTC day. The count lives on the game state (GameState.duelDay), so it survives a restart.
import type { Duel, GameState } from "./model.ts";

export const DUELS_PER_DAY = 500;

type DuelDay = NonNullable<GameState["duelDay"]>;

export const isOpen = (duel: Duel): boolean => duel.status === "pending" || duel.status === "active";
export const openDuels = (state: GameState): Duel[] => state.duels.filter(isOpen);
export const setDuel = (duel: Duel, fields: Partial<Duel>): void => void Object.assign(duel, fields);
export const duelHasUser = (duel: Duel, userId: string): boolean => duel.a === userId || duel.b === userId;
export function hasOpenDuel(state: GameState, userId: string): boolean {
  return openDuels(state).some((duel) => duelHasUser(duel, userId));
}
export const pairKey = (a: string, b: string): string => [a, b].sort().join(":");

export const utcDay = (now: number): number => Math.floor(now / 86_400_000);

export function duelsToday(duelDay: DuelDay | undefined, now: number): number {
  return duelDay?.day === utcDay(now) ? duelDay.n : 0;
}

export const duelDayFull = (duelDay: DuelDay | undefined, now: number): boolean =>
  duelsToday(duelDay, now) >= DUELS_PER_DAY;

// Called when a duel starts (server/game.ts beginDuel): today's count goes up by one.
export function countDuel(state: GameState, now: number): void {
  state.duelDay = { day: utcDay(now), n: duelsToday(state.duelDay, now) + 1 };
}

// Old stored states have no count; a damaged one is dropped so the day starts at 0.
export function normalizeDuelDay(state: GameState): void {
  const value: unknown = state.duelDay;
  const day: unknown = value && typeof value === "object" ? Reflect.get(value, "day") : undefined;
  const n: unknown = value && typeof value === "object" ? Reflect.get(value, "n") : undefined;
  if (typeof day === "number" && Number.isInteger(day) && typeof n === "number" && Number.isInteger(n) && n >= 0) {
    state.duelDay = { day, n };
  } else {
    delete state.duelDay;
  }
}
