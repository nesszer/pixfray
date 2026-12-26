import assert from "node:assert/strict";
import test from "node:test";
import { DUEL_END, duelLines } from "../src/intro/duel.ts";
import {
  ACCEPT_DELAY,
  PRACTICE_NAMES,
  practiceClock,
  practiceRival,
  practiceStart,
  practiceStep,
  type PracticeState,
} from "../src/dashboard/practice.ts";

const run = (events: Parameters<typeof practiceStep>[1][]) =>
  events.reduce<PracticeState>((state, event) => practiceStep(state, event), practiceStart);
const sendAt = (text: string, now: number) => ({ kind: "send" as const, text, now });

test("enter opens practice and leave closes it from any phase", () => {
  assert.deepEqual(run([{ kind: "enter" }]), { phase: "waiting" });
  assert.deepEqual(run([{ kind: "enter" }, sendAt("!fight @trainingbot", 1), { kind: "leave" }]), { phase: "idle" });
});

test("a wrong command changes nothing", () => {
  assert.deepEqual(run([{ kind: "enter" }, sendAt("!fight @rin", 1)]), { phase: "waiting" });
  assert.deepEqual(run([{ kind: "enter" }, sendAt("hello", 1)]), { phase: "waiting" });
  assert.deepEqual(run([{ kind: "enter" }, sendAt("", 1)]), { phase: "waiting" });
});

test("the command in any case with extra spaces is accepted", () => {
  const typed = "  !FIGHT    @TrainingBot ";
  assert.deepEqual(run([{ kind: "enter" }, sendAt(typed, 4)]), { phase: "accept", sentAt: 4 });
});

test("nothing happens before enter", () => {
  assert.deepEqual(run([sendAt("!fight @trainingbot", 1)]), { phase: "idle" });
});

test("the command runs accept, then the duel, then the win", () => {
  const sent = run([{ kind: "enter" }, sendAt("!fight @trainingbot", 4)]);
  assert.deepEqual(practiceStep(sent, { kind: "tick", now: 4.5 }), sent);
  const fighting = practiceStep(sent, { kind: "tick", now: 4 + ACCEPT_DELAY + 0.1 });
  assert.deepEqual(fighting, { phase: "fighting", startedAt: 4 + ACCEPT_DELAY });
  assert.deepEqual(practiceStep(fighting, { kind: "tick", now: 4 + ACCEPT_DELAY + DUEL_END - 0.1 }), fighting);
  assert.deepEqual(practiceStep(fighting, { kind: "tick", now: 4 + ACCEPT_DELAY + DUEL_END + 0.1 }), { phase: "won" });
});

test("leaving halfway and entering again starts from the command", () => {
  const halfway = run([{ kind: "enter" }, sendAt("!fight @trainingbot", 0), { kind: "tick", now: 2 }]);
  assert.equal(halfway.phase, "fighting");
  const left = practiceStep(halfway, { kind: "leave" });
  assert.deepEqual(left, { phase: "idle" });
  const again = run([{ kind: "enter" }, sendAt("!fight @trainingbot", 5), { kind: "tick", now: 5 + ACCEPT_DELAY }]);
  assert.deepEqual(again, { phase: "fighting", startedAt: 5 + ACCEPT_DELAY });
});

test("enter while practice is already open keeps the duel", () => {
  const fighting = run([{ kind: "enter" }, sendAt("!fight @trainingbot", 0), { kind: "tick", now: 1 }]);
  assert.deepEqual(practiceStep(fighting, { kind: "enter" }), fighting);
});

test("a second Send while the duel runs does nothing", () => {
  const accepting = run([{ kind: "enter" }, sendAt("!fight @trainingbot", 0)]);
  assert.deepEqual(practiceStep(accepting, sendAt("!fight @trainingbot", 0.2)), accepting);
  const fighting = practiceStep(accepting, { kind: "tick", now: ACCEPT_DELAY });
  assert.deepEqual(practiceStep(fighting, sendAt("!fight @trainingbot", 2)), fighting);
});

test("the duel can be repeated after the win", () => {
  const won = run([
    { kind: "enter" },
    sendAt("!fight @trainingbot", 0),
    { kind: "tick", now: 1 },
    { kind: "tick", now: 100 },
  ]);
  assert.equal(won.phase, "won");
  assert.deepEqual(practiceStep(won, sendAt("!fight @trainingbot", 100)), { phase: "accept", sentAt: 100 });
});

test("the duel clock runs from the start of the duel and stops at the end", () => {
  const fighting: PracticeState = { phase: "fighting", startedAt: 3 };
  assert.equal(practiceClock(practiceStart, 3), null);
  assert.equal(practiceClock({ phase: "accept", sentAt: 1 }, 2), null);
  assert.equal(practiceClock(fighting, 3), 0);
  assert.equal(practiceClock(fighting, 5), 2);
  assert.equal(practiceClock(fighting, 100), DUEL_END);
  assert.equal(practiceClock({ phase: "won" }, 100), DUEL_END);
});

test("the practice log says You for the viewer's side and the bot's name for the rival", () => {
  assert.deepEqual(
    duelLines(PRACTICE_NAMES).map((line) => line.text),
    [
      "You roll a 5",
      "You: 5. Hit. trainingbot loses 40 HP.",
      "trainingbot rolls a 3",
      "trainingbot: 3. Miss.",
      "You roll a 6",
      "You: 6. Crit. trainingbot loses 60 HP.",
      "You win. Practice moves no Elo.",
    ],
  );
});

test("when the rival hits, the line says You lose", () => {
  const rivalHits = duelLines({ kai: "you", rin: "trainingbot", winner: "x", you: "rin" });
  assert.ok(rivalHits.some((line) => line.text === "you: 5. Hit. You lose 40 HP."));
});

test("the bot's duel draws toon-robot when it is in the catalog, else the first other character", () => {
  assert.deepEqual(practiceRival([{ id: "cat" }, { id: "toon-robot" }, { id: "fox" }]), { id: "toon-robot" });
  assert.deepEqual(practiceRival([{ id: "cat" }, { id: "fox" }]), { id: "cat" });
  assert.equal(practiceRival([]), null);
});
