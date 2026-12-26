import assert from "node:assert/strict";
import test from "node:test";
import { DUEL_END, START_HP, SWINGS, duelAt, duelLines, readCommand, type Swing } from "../src/intro/duel.ts";

const [first, second, third] = SWINGS as [Swing, Swing, Swing]; // the example duel is three swings

test("the duel's blows sit inside the damage ranges in docs/DUELS.md", () => {
  for (const s of SWINGS) {
    if (s.damage === 0) continue;
    const [lo, hi] = s.crit ? [40, 60] : [27, 41];
    assert.ok(s.damage >= lo && s.damage <= hi, `${s.damage} outside ${lo} to ${hi}`);
  }
});

test("the timeline keeps the order spin, lands, blow, and ends after the last blow", () => {
  for (const s of SWINGS) assert.ok(s.spin < s.lands && s.lands < s.blow);
  assert.ok(first.blow < second.spin && second.blow < third.spin);
  assert.ok(DUEL_END > third.blow);
});

test("before the duel both fighters are at full HP with no hit showing", () => {
  const f = duelAt(0);
  assert.deepEqual([f.hpKai, f.hpRin, f.hit, f.done], [START_HP, START_HP, null, false]);
});

test("HP drops only at the blow, and the hit number shows for a short while", () => {
  const before = duelAt(first.blow - 0.01);
  assert.equal(before.hpRin, START_HP);
  const at = duelAt(first.blow);
  assert.equal(at.hpRin, START_HP - 40);
  assert.deepEqual(at.hit, { text: "-40", crit: false, defender: "rin" });
  assert.equal(duelAt(first.blow + 0.7).hit, null);
});

test("a miss changes no HP", () => {
  const f = duelAt(second.blow + 0.1);
  assert.equal(f.hpKai, START_HP);
  assert.equal(f.hit, null);
  assert.equal(f.roll, "rin: 3. Miss.");
});

test("the duel ends with one winner and rin at zero HP", () => {
  const end = duelAt(DUEL_END);
  assert.equal(end.done, true);
  assert.equal(end.hpRin, 0);
  assert.equal(end.hpKai, START_HP);
  assert.equal(end.roll, "kai wins. Elo 1000 to 1015, +$5");
  assert.equal(duelAt(DUEL_END - 0.01).done, false);
});

test("the roll plate reads each roll and blow in order", () => {
  assert.equal(duelAt(0.5).roll, "Rolling");
  assert.equal(duelAt(first.lands).roll, "kai rolls a 5");
  assert.equal(duelAt(first.blow).roll, "kai: 5. Hit. rin loses 40 HP.");
  assert.equal(duelAt(third.blow).roll, "kai: 6. Crit. rin loses 60 HP.");
});

test("readCommand takes !fight @rin in any case and ignores the ends", () => {
  assert.equal(readCommand("  !Fight @rin "), "fight");
  assert.equal(readCommand("!fight @RIN"), "fight");
  assert.equal(readCommand("   "), "empty");
  assert.equal(readCommand("hello"), "other");
  assert.equal(readCommand("!fight @kai"), "other");
  assert.equal(readCommand("!fight"), "other");
});

test("the home page's roll and blow lines keep their exact wording", () => {
  assert.deepEqual(
    duelLines().map((line) => [line.at, line.text]),
    [
      [1.9, "kai rolls a 5"],
      [2.4, "kai: 5. Hit. rin loses 40 HP."],
      [3.8, "rin rolls a 3"],
      [4.1, "rin: 3. Miss."],
      [5.5, "kai rolls a 6"],
      [6, "kai: 6. Crit. rin loses 60 HP."],
      [DUEL_END, "kai wins. Elo 1000 to 1015, +$5"],
    ],
  );
});
