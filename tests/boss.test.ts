// Chat boss pure rules (server/boss.ts): the bosses, health, damage, config checks, channels and exact chat wording.
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  BOSSES,
  BOSS_CONFIG_CHECKS,
  BOSS_DMG_MAX,
  BOSS_DMG_MIN,
  BOSS_HP_PER_HITTER,
  BOSS_DOWN_MS,
  BOSS_RAGE_SHARE,
  BOSS_ROUND_MS,
  BOSS_MAX_HITTERS,
  BOSS_MAX_PER_DAY,
  BOSS_MIN_HITTERS,
  BOSS_OPEN_REFUSALS,
  BOSS_PAID_CAP,
  BOSS_REFUSALS,
  BOSS_TITLE_ID,
  BOSS_TITLE_LABEL,
  bossChannels,
  bossEndText,
  bossMaxHp,
  bossOpenText,
  bossRuns,
  bossStrikes,
  bossTargets,
  pickBoss,
  rollBossDamage,
  utcDay,
} from "../server/boss.ts";

test("boss constants and the catalog bosses", () => {
  assert.deepEqual(
    BOSSES.map(([id, name]) => [id, name]),
    [
      ["golem", "Golem"],
      ["frost-dragon", "Frost Dragon"],
      ["ancient-treant", "Ancient Treant"],
      ["shuten-oni", "Shuten Oni"],
      ["eight-head-serpent", "Eight Head Serpent"],
      ["bronze-giant", "Bronze Giant"],
      ["lava-colossus", "Lava Colossus"],
      ["thunder-titan", "Thunder Titan"],
      ["void-devourer", "Void Devourer"],
      ["seraph", "Seraph"],
      ["skeleton-lord", "Skeleton Lord"],
      ["stone-golem", "Stone Golem"],
      ["gashadokuro", "Gashadokuro"],
      ["fallen-immortal", "Fallen Immortal"],
      ["jiaolong", "Jiaolong"],
      ["nine-tail-spirit", "Nine Tail Spirit"],
      ["jade-golem", "Jade Golem"],
      ["jade-treant", "Jade Treant"],
    ],
  );
  assert.deepEqual(
    [
      BOSS_ROUND_MS,
      BOSS_DOWN_MS,
      BOSS_RAGE_SHARE,
      BOSS_DMG_MIN,
      BOSS_DMG_MAX,
      BOSS_HP_PER_HITTER,
      BOSS_MIN_HITTERS,
      BOSS_MAX_HITTERS,
      BOSS_MAX_PER_DAY,
      BOSS_TITLE_ID,
      BOSS_TITLE_LABEL,
      BOSS_PAID_CAP,
    ],
    [4000, 7500, 0.3, 10, 30, 220, 2, 100, 5, "slayer", "Boss Slayer", 100],
  );
});

test("bossMaxHp: 220 per distinct hitter for 90 s, clamped to 2..100 hitters, scaled to the fight's length", () => {
  for (const [hitters, hp] of [
    [0, 440],
    [-4, 440],
    [1, 440],
    [2.9, 440],
    [3, 660],
    [4.9, 880],
    [100, 22_000],
    [150, 22_000],
    [Number.NaN, 440],
  ] as const)
    assert.equal(bossMaxHp(hitters), hp, "hitters " + hitters);
  assert.equal(bossMaxHp(3, 45), 330, "half the time, half the health");
  assert.equal(bossMaxHp(3, 180), 1320);
});

test("the boss strikes every 2nd round, every round under 30% health, never once beaten", () => {
  assert.deepEqual(
    [1, 2, 3, 4].map((n) => bossStrikes(n, 300, 400)),
    [false, true, false, true],
  );
  assert.equal(bossStrikes(1, 119, 400), true, "raging");
  assert.equal(bossStrikes(1, 120, 400), false, "30% is not under 30%");
  assert.equal(bossStrikes(2, 0, 400), false, "beaten");
});

test("a strike takes a quarter of the fighters, at least 1, from those standing, nobody twice", () => {
  const ids = Array.from({ length: 10 }, (_, i) => "u" + i);
  for (const r of [0, 0.5, 0.999999]) {
    const hit = bossTargets(ids, 10, () => r);
    assert.equal(hit.length, 2);
    assert.equal(new Set(hit).size, 2);
  }
  assert.equal(bossTargets(ids.slice(0, 1), 8, () => 0).length, 1, "only one left standing");
  assert.equal(bossTargets(["a"], 1, () => 0).length, 1, "a lone fighter can be struck");
  assert.deepEqual(
    bossTargets([], 8, () => 0),
    [],
  );
});

// The server's rounds with these rules, as room-boss.ts postBossRound plays them: seconds to win, or null.
function playOut(fighters: number, maxHp: number, rand: () => number): number | null {
  const down = new Map<string, number>();
  const ids = Array.from({ length: fighters }, (_, i) => "f" + i);
  let hp = maxHp;
  ids.forEach(() => (hp -= rollBossDamage(rand)));
  for (let n = 1, now = BOSS_ROUND_MS; now < 90_000; n++, now += BOSS_ROUND_MS) {
    const standing = ids.filter((id) => (down.get(id) ?? 0) <= now);
    standing.forEach(() => (hp -= rollBossDamage(rand)));
    if (hp <= 0) return now / 1000;
    if (bossStrikes(n, hp, maxHp))
      for (const id of bossTargets(standing, fighters, rand)) down.set(id, now + BOSS_DOWN_MS);
  }
  return null;
}

test("balance: a crowd the size of the last one wins with time to spare, half of it usually can't", () => {
  let s = 7;
  const rand = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (const crowd of [3, 5, 10, 40]) {
    const same = Array.from({ length: 200 }, () => playOut(crowd, bossMaxHp(crowd), rand));
    const wins = same.filter((x) => x !== null);
    const mean = wins.reduce((a, x) => a + x, 0) / Math.max(1, wins.length);
    assert.ok(wins.length >= 190, `${crowd} fighters win ${wins.length} of 200`);
    assert.ok(mean >= 35 && mean <= 75, `${crowd} fighters take ${Math.round(mean)} s`);
    const half = Array.from({ length: 200 }, () => playOut(Math.floor(crowd / 2), bossMaxHp(crowd), rand));
    assert.ok(half.filter((x) => x !== null).length <= 100, `half of ${crowd} mostly lose`);
  }
  const pair = Array.from({ length: 200 }, () => playOut(2, bossMaxHp(0), rand)).filter((x) => x !== null).length;
  const solo = Array.from({ length: 200 }, () => playOut(1, bossMaxHp(0), rand)).filter((x) => x !== null).length;
  assert.ok(pair >= 120, `two win a first boss ${pair} of 200`);
  assert.ok(solo <= 20, `one alone wins ${solo} of 200`);
});

test("rollBossDamage: a whole number from 10 to 30", () => {
  assert.equal(
    rollBossDamage(() => 0),
    10,
  );
  assert.equal(
    rollBossDamage(() => 0.5),
    20,
  );
  assert.equal(
    rollBossDamage(() => 0.999999),
    30,
  );
  for (let n = 0; n < 100; n++) {
    const d = rollBossDamage(() => n / 100);
    assert.ok(Number.isInteger(d) && d >= 10 && d <= 30, "damage " + d);
  }
});

test("the catalog marks every boss but the first six as boss-only, and nothing else", () => {
  // JSON.parse returns any; build-characters.ts writes this shape.
  const catalog = JSON.parse(readFileSync(import.meta.dirname + "/../public/assets/characters.json", "utf8")) as {
    id: string;
    label: string;
    boss?: boolean;
    animations: { attack?: unknown[] };
  }[];
  assert.deepEqual(
    catalog
      .filter((c) => c.boss)
      .map((c) => c.id)
      .sort(),
    BOSSES.slice(6)
      .map(([id]) => id)
      .sort(),
  );
  for (const [id, name] of BOSSES) {
    const entry = catalog.find((c) => c.id === id);
    assert.equal(entry?.label, name, id);
    assert.ok(entry?.animations.attack?.length, id + " has attack frames: a boss without them never shows on stage");
  }
});

test("pickBoss: uniform over the bosses, never the same twice in a row", () => {
  for (const [last] of BOSSES) {
    for (let n = 0; n < 60; n++) {
      const picked = pickBoss(() => (n + 0.5) / 60, last);
      assert.notEqual(picked.id, last, "never repeats " + last);
      assert.ok(
        BOSSES.some(([id, name]) => id === picked.id && name === picked.name),
        "a catalog boss",
      );
    }
  }
  assert.equal(pickBoss(() => 0, "golem").id, "frost-dragon", "first of the remaining pool");
  assert.equal(pickBoss(() => 0.999999, "golem").id, "jade-treant", "last of the remaining pool");
  assert.equal(pickBoss(() => 0, "unknown").id, "golem", "unknown last id: all are open");
  assert.equal(pickBoss(() => 0.999999, "unknown").id, "jade-treant");
});

test("bossChannels and bossRuns: a JSON list of logins or *, lowercased; anything else runs none", () => {
  assert.deepEqual(bossChannels({ BOSS_CHANNELS: '["NessZerra","miolafff"]' }), ["nesszerra", "miolafff"]);
  assert.deepEqual(bossChannels({ BOSS_CHANNELS: '["*"]' }), ["*"]);
  assert.deepEqual(bossChannels({ BOSS_CHANNELS: "not json" }), []);
  assert.deepEqual(bossChannels({ BOSS_CHANNELS: '{"a":1}' }), []);
  assert.deepEqual(bossChannels({ BOSS_CHANNELS: '["bad name!", 3, "ok_1"]' }), ["ok_1"]);
  assert.deepEqual(bossChannels({}), []);
  assert.deepEqual(bossChannels(undefined), []);
  assert.equal(bossRuns({ BOSS_CHANNELS: '["*"]' }, "nesszerra"), true);
  assert.equal(bossRuns({ BOSS_CHANNELS: '["*"]' }, "miolafff"), true);
  assert.equal(bossRuns({ BOSS_CHANNELS: '["nesszerra"]' }, "nesszerra"), true);
  assert.equal(bossRuns({ BOSS_CHANNELS: '["nesszerra"]' }, "miolafff"), false);
  assert.equal(bossRuns({ BOSS_CHANNELS: "not json" }, "nesszerra"), false);
  assert.equal(bossRuns({}, "nesszerra"), false);
  assert.equal(bossRuns(undefined, "nesszerra"), false);
});

test("BOSS_CONFIG_CHECKS: bossSec 30..300, bossWinDollars and bossLossDollars 0..500, integers only", () => {
  for (const v of [30, 31, 90, 300]) assert.equal(BOSS_CONFIG_CHECKS.bossSec(v), true, "bossSec " + v);
  for (const v of [29, 301, 30.5, -1, "30", null, Number.NaN, Number.POSITIVE_INFINITY])
    assert.equal(BOSS_CONFIG_CHECKS.bossSec(v), false, "bossSec " + String(v));
  for (const key of ["bossWinDollars", "bossLossDollars"] as const) {
    for (const v of [0, 1, 10, 500]) assert.equal(BOSS_CONFIG_CHECKS[key](v), true, key + " " + v);
    for (const v of [-1, 501, 2.5, "10", null, Number.NaN])
      assert.equal(BOSS_CONFIG_CHECKS[key](v), false, key + " " + String(v));
  }
});

test("utcDay: UTC midnight starts a new day", () => {
  const start = Date.UTC(2026, 11, 26, 12);
  assert.equal(utcDay(start), utcDay(start + 11 * 3_600_000));
  assert.equal(utcDay(start) + 1, utcDay(start + 12 * 3_600_000));
  assert.equal(utcDay(0), 0);
  assert.equal(utcDay(86_399_999), 0);
  assert.equal(utcDay(86_400_000), 1);
});

test("bossOpenText: full and compact lines, no exclamation marks", () => {
  assert.equal(
    bossOpenText("Frost Dragon", 90),
    "Frost Dragon is on stream. Type !hit once and your fighter keeps attacking. Beat it in 90 seconds, and watch out: it hits back.",
  );
  assert.equal(
    bossOpenText("Golem", 45),
    "Golem is on stream. Type !hit once and your fighter keeps attacking. Beat it in 45 seconds, and watch out: it hits back.",
  );
  assert.equal(bossOpenText("Golem", 90, true), "Golem is here. Type !hit once to fight (90 s)");
  assert.equal(bossOpenText("Golem", 30, true), "Golem is here. Type !hit once to fight (30 s)");
  for (const line of [bossOpenText("Golem", 90), bossOpenText("Golem", 90, true)])
    assert.equal(line.replaceAll("!hit", "").includes("!"), false, "no exclamation mark");
});

test("bossEndText win: full, singular, pay, title, invite last, compact", () => {
  const base = {
    name: "Frost Dragon",
    won: true,
    hitters: 14,
    top: { login: "sunny", damage: 96 },
    pay: 10,
    paidCount: 14,
    hp: 0,
    maxHp: 560,
    titleLogin: "sunny",
    invite: true,
    origin: "https://pixfray.xyz",
    channel: "nesszerra",
  };
  assert.equal(
    bossEndText(base),
    'Frost Dragon is down. 14 viewers fought it. Top hitter: @sunny with 96 damage. Saved fighters got 10 PixFray dollars each. @sunny takes the "Boss Slayer" title. No fighter yet? Make one: https://pixfray.xyz/?channel=nesszerra',
  );
  assert.equal(
    bossEndText({ ...base, hitters: 1, paidCount: 1, pay: 1, titleLogin: "", invite: false }),
    "Frost Dragon is down. 1 viewer fought it. Top hitter: @sunny with 96 damage. Saved fighters got 1 PixFray dollar each.",
  );
  assert.equal(
    bossEndText({ ...base, pay: 0, paidCount: 0, titleLogin: "", invite: false }),
    "Frost Dragon is down. 14 viewers fought it. Top hitter: @sunny with 96 damage.",
    "pay sentence left out when pay is 0",
  );
  assert.equal(
    bossEndText({ ...base, pay: 10, paidCount: 0, titleLogin: "", invite: false }),
    "Frost Dragon is down. 14 viewers fought it. Top hitter: @sunny with 96 damage.",
    "pay sentence left out when nobody was paid",
  );
  assert.equal(
    bossEndText({ ...base, compact: true, titleLogin: "" }),
    "Frost Dragon is down. 14 fought, top @sunny (96). 10 PixFray dollars each. No fighter yet? Make one: https://pixfray.xyz/?channel=nesszerra",
  );
  assert.equal(
    bossEndText({ ...base, compact: true, titleLogin: "", pay: 1, paidCount: 1, invite: false }),
    "Frost Dragon is down. 14 fought, top @sunny (96). 1 PixFray dollar each.",
  );
  assert.equal(
    bossEndText({ ...base, compact: true, titleLogin: "", invite: false }),
    "Frost Dragon is down. 14 fought, top @sunny (96). 10 PixFray dollars each.",
  );
});

test("bossEndText timeout: rounded-up health (never 0%), pay, no title, compact", () => {
  const base = {
    name: "Golem",
    won: false,
    hitters: 2,
    top: { login: "alice", damage: 10 },
    pay: 3,
    paidCount: 1,
    hp: 190,
    maxHp: 210,
    invite: true,
    origin: "https://pixfray.xyz",
    channel: "nesszerra",
  };
  assert.equal(
    bossEndText(base),
    "Golem got away with 91% health left. 2 viewers fought it. Top hitter: @alice with 10 damage. Saved fighters got 3 PixFray dollars each. No fighter yet? Make one: https://pixfray.xyz/?channel=nesszerra",
  );
  assert.equal(
    bossEndText({ ...base, hitters: 1, hp: 1, maxHp: 210, pay: 1, paidCount: 1, invite: false }),
    "Golem got away with 1% health left. 1 viewer fought it. Top hitter: @alice with 10 damage. Saved fighters got 1 PixFray dollar each.",
    "1 health rounds up to 1%, never 0%",
  );
  assert.equal(
    bossEndText({ ...base, compact: true }),
    "Golem got away. 2 fought, top @alice (10). 3 PixFray dollars each. No fighter yet? Make one: https://pixfray.xyz/?channel=nesszerra",
  );
  assert.equal(
    bossEndText({ ...base, compact: true, invite: false }),
    "Golem got away. 2 fought, top @alice (10). 3 PixFray dollars each.",
  );
});

test("bossEndText: nobody hit leaves it bored, no pay and no invite", () => {
  assert.equal(
    bossEndText({
      name: "Shuten Oni",
      won: false,
      hitters: 0,
      top: null,
      pay: 3,
      paidCount: 0,
      hp: 210,
      maxHp: 210,
      invite: true,
      origin: "https://pixfray.xyz",
      channel: "nesszerra",
    }),
    "Nobody hit Shuten Oni and it left bored.",
  );
});

test("bossEndText: always fits 480 characters, keeping the invite last", () => {
  const origin = "https://" + "a".repeat(200) + ".example";
  const line = bossEndText({
    name: "Eight Head Serpent",
    won: true,
    hitters: 100,
    top: { login: "a".repeat(25), damage: 99999 },
    pay: 500,
    paidCount: 100,
    hp: 0,
    maxHp: 7000,
    titleLogin: "b".repeat(25),
    invite: true,
    origin,
    channel: "c".repeat(25),
  });
  const link = " No fighter yet? Make one: " + origin + "/?channel=" + "c".repeat(25);
  assert.ok(line.length <= 480, "fits: " + line.length);
  assert.ok(line.endsWith(link), "invite last with nothing after the link");
  const noInvite = bossEndText({
    name: "Eight Head Serpent",
    won: false,
    hitters: 100,
    top: { login: "a".repeat(25), damage: 99999 },
    pay: 500,
    paidCount: 100,
    hp: 6999,
    maxHp: 7000,
    invite: false,
  });
  assert.ok(noInvite.length <= 480);
  for (const text of [line, noInvite])
    assert.equal(text.replaceAll("!hit", "").includes("!"), false, "no exclamation mark");
});

test("BOSS_REFUSALS and BOSS_OPEN_REFUSALS: exact one-line refusals", () => {
  assert.equal(BOSS_REFUSALS.modOnly, "Only the broadcaster or a mod can use !boss.");
  assert.equal(BOSS_REFUSALS.offline, "A boss can't come while the stream is offline.");
  assert.equal(BOSS_REFUSALS.alreadyOpen, "A boss is already here. Type !hit to fight it.");
  assert.equal(BOSS_REFUSALS.lootOpen, "A loot drop is still going. Try !boss again once it flies away.");
  assert.equal(BOSS_REFUSALS.leaving, "The last boss is still leaving. Try !boss again in a minute.");
  assert.equal(BOSS_REFUSALS.dailyCap, "That was the 5th boss today. The next one can come after 00:00 UTC.");
  assert.equal(BOSS_REFUSALS.notSent, "The boss didn't come: its line wasn't sent. Try !boss again.");
  assert.equal(BOSS_REFUSALS.dropDuringBoss, "A boss is on stream. Try !drop again once it is gone.");
  assert.equal(BOSS_OPEN_REFUSALS.offline, BOSS_REFUSALS.offline);
  assert.equal(BOSS_OPEN_REFUSALS.already_open, BOSS_REFUSALS.alreadyOpen);
  assert.equal(BOSS_OPEN_REFUSALS.loot_open, BOSS_REFUSALS.lootOpen);
  assert.equal(BOSS_OPEN_REFUSALS.leaving, BOSS_REFUSALS.leaving);
  assert.equal(BOSS_OPEN_REFUSALS.daily_cap, BOSS_REFUSALS.dailyCap);
  for (const line of [...Object.values(BOSS_REFUSALS), ...Object.values(BOSS_OPEN_REFUSALS)])
    assert.equal(line.replaceAll("!boss", "").replaceAll("!hit", "").replaceAll("!drop", "").includes("!"), false);
});
