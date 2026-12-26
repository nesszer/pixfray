// The practice duel on the fighter page: a pure state machine driven by times the page passes in (seconds).
// Pure: the page draws the log, the stage and the form; nothing here touches the DOM, the network or Twitch.
import { DUEL_END, type DuelNames } from "../intro/duel.ts";

export const PRACTICE_COMMAND = "!fight @trainingbot";
// The duel's names on the fighter page: the viewer is kai ("You"), the bot is rin.
export const PRACTICE_NAMES: DuelNames = {
  kai: "you",
  rin: "trainingbot",
  winner: "You win. Practice moves no Elo.",
  you: "kai",
};
// The fighter the bot's duel draws beside the viewer: toon-robot when it is in the catalog, else the first other character.
export const practiceRival = <T extends { id: string }>(others: T[]): T | null =>
  others.find((entry) => entry.id === "toon-robot") ?? others[0] ?? null;
export const ACCEPT_DELAY = 0.7; // seconds between the sent command and trainingbot's !accept

export type PracticeState =
  | { phase: "idle" } // practice is not open
  | { phase: "waiting" } // practice is open, the command is not sent yet
  | { phase: "accept"; sentAt: number } // command sent, !accept is due
  | { phase: "fighting"; startedAt: number } // the duel timeline runs from startedAt
  | { phase: "won" }; // the duel timeline has ended

export type PracticeEvent =
  | { kind: "enter" }
  | { kind: "leave" }
  | { kind: "send"; text: string; now: number }
  | { kind: "tick"; now: number };

export const practiceStart: PracticeState = { phase: "idle" };

// Any case and extra spaces count; anything else is not the command.
export const isPracticeCommand = (text: string): boolean =>
  text.replace(/\s+/g, " ").trim().toLowerCase() === PRACTICE_COMMAND;

export function practiceStep(state: PracticeState, event: PracticeEvent): PracticeState {
  if (event.kind === "leave") return practiceStart;
  if (event.kind === "enter") return state.phase === "idle" ? { phase: "waiting" } : state;
  if (event.kind === "send") {
    // A second Send while the duel is running changes nothing; a Send after the win starts another duel.
    const open = state.phase === "waiting" || state.phase === "won";
    return open && isPracticeCommand(event.text) ? { phase: "accept", sentAt: event.now } : state;
  }
  if (state.phase === "accept" && event.now - state.sentAt >= ACCEPT_DELAY) {
    return { phase: "fighting", startedAt: state.sentAt + ACCEPT_DELAY };
  }
  if (state.phase === "fighting" && event.now - state.startedAt >= DUEL_END) return { phase: "won" };
  return state;
}

// Seconds into the duel timeline (src/intro/duel.ts), or null before the duel starts.
export function practiceClock(state: PracticeState, now: number): number | null {
  if (state.phase === "fighting") return Math.min(DUEL_END, now - state.startedAt);
  if (state.phase === "won") return DUEL_END;
  return null;
}
