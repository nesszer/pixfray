// The try-out fight on /start: what counts as a channel name, and that every example duel ends and stays in the game's ranges.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ATTACKS, planDuel, typedChannel } from "../src/start-duel.ts";

test("ATTACKS: each duelist's attack picture sits where the character list has it", () => {
  const list: { id: string; animations: { attack: object[] } }[] = JSON.parse(
    readFileSync(import.meta.dirname + "/../public/assets/characters.json", "utf8"),
  );
  for (const [id, { cell }] of Object.entries(ATTACKS)) {
    const frame = list.find((c) => c.id === id)?.animations.attack[1];
    assert.partialDeepStrictEqual(frame, cell, id);
  }
});

test("typedChannel reads a name, an @name or a twitch.tv link, and nothing else", () => {
  for (const [raw, name] of [
    ["nightowl", "nightowl"],
    ["  @NightOwl ", "NightOwl"],
    ["twitch.tv/night_owl", "night_owl"],
    ["https://www.twitch.tv/nightowl/videos?filter=all", "nightowl"],
    ["https://m.twitch.tv/nightowl#about", "nightowl"],
    ["night owl", "night"],
    ["<b>owl</b>", "bowl"],
    ["", ""],
    ["https://twitch.tv/", ""],
    ["x".repeat(80), "x".repeat(25)],
  ] as const)
    assert.equal(typedChannel(raw), name, JSON.stringify(raw));
});

test("planDuel: sides take turns, blows stay in the game's ranges and the last one ends it", () => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const openers = new Set<number>(),
    winners = new Set<number>();
  for (let n = 0; n < 2000; n++) {
    const blows = planDuel(random),
      hp = [100, 100];
    let missed = false;
    blows.forEach((blow, i) => {
      if (i) assert.notEqual(blow.by, blows[i - 1]?.by, "sides take turns");
      if (blow.damage === 0) assert.ok(!missed && !blow.crit, "no two misses in a row, and a miss is no crit");
      else if (blow.crit) assert.ok(blow.damage >= 40 && blow.damage <= 60, "crit " + blow.damage);
      else assert.ok(blow.damage >= 27 && blow.damage <= 41, "hit " + blow.damage);
      missed = blow.damage === 0;
      const foe = 1 - blow.by;
      hp[foe] = Math.max(0, (hp[foe] ?? 0) - blow.damage);
      assert.equal(blow.left, hp[foe]);
      assert.equal(blow.left === 0, i === blows.length - 1, "only the last blow ends the duel");
    });
    assert.ok(blows.length <= 14, blows.length + " blows");
    openers.add(blows[0]?.by ?? -1);
    winners.add(blows.at(-1)?.by ?? -1);
  }
  assert.deepEqual([...openers].sort(), [0, 1]);
  assert.deepEqual([...winners].sort(), [0, 1]);
});
