// ChannelRoom tests: chat boss fights (server/room-boss.ts, server/room-bot.ts, server/boss.ts).
// Run with: node --import ./tests/register.ts --test tests/channel-boss.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { shortWaits } from "./short-waits.ts";
import { MAX_DOLLARS } from "../server/room-shared.ts";
import { commandsToday } from "../server/dedupe.ts";
import { postBossClose, runBoss } from "../server/room-boss.ts";
import { DEV, OWNER, botRoom, fakeTwitch, newBotRoom, room, LOOT, type TestRoom } from "./channel-room.ts";
import type { FakeState, Loose } from "./fakes.ts";

shortWaits();

const BOSS = { BOSS_CHANNELS: '["nesszerra"]' };
const BOTH = { ...LOOT, ...BOSS };
const LCG = (seed: number) => {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
};
const bossOf = async (r: TestRoom): Promise<Loose> => (await r.call("/state")).body.boss;
const changes = (r: TestRoom): number => Number(r.sql("SELECT total_changes() AS n")[0]?.n ?? 0);
const dollars = (r: TestRoom, id: string): number =>
  Number(r.sql("SELECT dollars FROM profiles WHERE user_id = ?", id)[0]?.dollars ?? -1);
const titles = (r: TestRoom, id: string): string[] =>
  r.sql("SELECT item_id FROM owned_items WHERE user_id = ? AND kind = 'title'", id).map((x) => String(x.item_id));
const bossPushes = (live: Loose): Loose[] => live.sent.filter((m: Loose) => m.type === "boss");

test("boss: !boss opens one fight with its line; mod, offline, already-open refusals; bot off runs neither", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  const live = r.live();
  await r.devLive(false);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "A boss can't come while the stream is offline.");
  assert.equal(await r.line("u1", "alice", "!boss"), "Only the broadcaster or a mod can use !boss.");
  await r.devLive(true);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "", "the mod opens the boss");
  const boss = await bossOf(r);
  assert.ok(boss?.openedAt > 0, "the snapshot carries the boss");
  assert.equal(boss.closesAt - boss.openedAt, 90_000, "90 s default");
  assert.equal(boss.maxHp, 440, "no last fight: 2 hitters x 220");
  assert.equal(boss.hp, boss.maxHp);
  assert.equal(bossPushes(live).length, 1, "one live open push");
  assert.equal(tw.sent.length, 1, "one open line");
  assert.match(
    tw.sent[0].message,
    /^.+ is on stream\. Type !hit once and your fighter keeps attacking\. Beat it in 90 seconds, and watch out: it hits back\.$/,
  );
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "A boss is already here. Type !hit to fight it.");
  assert.equal((await bossOf(r)).openedAt, boss.openedAt, "the first fight is untouched");
  // The broadcaster can also use !boss.
  const off = await botRoom({ ...tw.env, ...BOSS }, "alice");
  await off.devLive(true);
  assert.equal((await off.admin("config", { patch: { botEnabled: false } }, OWNER)).body.ok, true);
  assert.equal(await off.line("m1", "modmia", "!boss", { mod: true }), "", "bot off: silent");
  assert.equal(await off.line("u1", "alice", "!hit"), "", "bot off: silent");
  assert.equal((await bossOf(off)).openedAt, 0, "no boss with the bot off");
});

test("boss: !boss and !drop refuse each other; an owed ending line holds the next !boss", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOTH }, "alice");
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  await r.devLive(true);
  assert.equal(await r.line("m1", "modmia", "!drop", { mod: true }), "");
  assert.equal(
    await r.line("m2", "modbo", "!boss", { mod: true }),
    "A loot drop is still going. Try !boss again once it flies away.",
  );
  assert.equal((await bossOf(r)).openedAt, 0, "no boss during a loot drop");
  t.mock.timers.tick(61_000);
  await r.alarm();
  assert.equal(await r.line("m2", "modbo", "!boss", { mod: true }), "", "a boss opens after the drop");
  const boss = await bossOf(r);
  assert.equal(
    await r.line("m1", "modmia", "!drop", { mod: true }),
    "A boss is on stream. Try !drop again once it is gone.",
  );
  // Twitch refuses the ending line: the summary stays owed and the next !boss waits.
  tw.down = true;
  t.mock.timers.tick(boss.closesAt - Date.now() + 1);
  await r.alarm();
  assert.equal((await bossOf(r)).openedAt, 0, "the fight ended");
  assert.equal(
    await r.line("m2", "modbo", "!boss", { mod: true }),
    "The last boss is still leaving. Try !boss again in a minute.",
  );
  tw.down = false;
  for (let i = 0; i < 3 && !tw.sent.some((m) => /left bored/.test(m.message)); i++) {
    t.mock.timers.tick(16_000);
    await r.alarm();
  }
  assert.ok(
    tw.sent.some((m) => /left bored/.test(m.message)),
    "the owed ending line goes out on retry",
  );
  t.mock.timers.tick(61_000);
  assert.equal(await r.line("m2", "modbo", "!boss", { mod: true }), "", "then the next boss opens");
});

test("boss: bossSec, bossWinDollars and bossLossDollars change the fight and its pay", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  let randomSource = LCG(9);
  t.mock.method(Math, "random", () => randomSource());
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  await r.devLive(true);
  assert.equal(
    (await r.admin("config", { patch: { bossSec: 30, bossWinDollars: 0, bossLossDollars: 1 } }, OWNER)).body.ok,
    true,
  );
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  const first = await bossOf(r);
  assert.equal(first.closesAt - first.openedAt, 30_000, "bossSec 30");
  randomSource = () => 0; // 10 damage
  assert.equal(await r.line("u1", "alice", "!hit"), "");
  r.sql("UPDATE boss_fight SET hp = 10 WHERE id = 1");
  t.mock.timers.tick(4000);
  await r.alarm(); // the round that kills
  assert.equal((await bossOf(r)).openedAt, 0, "closed on the killing blow");
  const winLine = tw.sent.at(-1)?.message ?? "";
  assert.equal(
    winLine,
    `${first.name} is down. 1 viewer fought it. Top hitter: @alice with 20 damage. @alice takes the "Boss Slayer" title.`,
    "no pay sentence when bossWinDollars is 0",
  );
  assert.equal(dollars(r, "u1"), 0, "bossWinDollars 0 pays nothing");
  // A timeout with bossLossDollars 1: singular dollar.
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  const second = await bossOf(r);
  t.mock.timers.tick(4000);
  assert.equal(await r.line("u1", "alice", "!hit"), "");
  t.mock.timers.tick(second.closesAt - Date.now() + 1);
  await r.alarm();
  const lossLine = tw.sent.at(-1)?.message ?? "";
  assert.match(
    lossLine,
    /^.+ got away with \d+% health left\. 1 viewer fought it\. Top hitter: @alice with 10 damage\. Saved fighters got 1 PixFray dollar each\.$/,
  );
  assert.equal(dollars(r, "u1"), 1, "bossLossDollars 1 paid once");
});

test("boss: one !hit joins, then the fighter attacks every 4 s; the boss knocks fighters out for a round", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice", "bob");
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  t.mock.method(Math, "random", () => 0.5); // 20 damage
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  await r.devLive(true);
  // No boss open: !hit is plain chat (zero writes, no budget).
  let before = changes(r),
    used = commandsToday(r.ctx.storage.sql, Date.now());
  assert.equal(await r.line("u1", "alice", "!hit"), "");
  assert.equal(changes(r), before, "no boss: no row written");
  assert.equal(commandsToday(r.ctx.storage.sql, Date.now()), used, "no boss: no command used");
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  const boss = await bossOf(r);
  used = commandsToday(r.ctx.storage.sql, Date.now());
  assert.equal(await r.line("u1", "alice", "!hit"), "", "counted hit: no reply");
  assert.ok(commandsToday(r.ctx.storage.sql, Date.now()) > used, "counted hit uses the command budget");
  // In already: another !hit is plain chat.
  before = changes(r);
  used = commandsToday(r.ctx.storage.sql, Date.now());
  assert.equal(await r.line("u1", "alice", "!hit"), "");
  assert.equal(changes(r), before, "in already: no row written");
  assert.equal(commandsToday(r.ctx.storage.sql, Date.now()), used, "in already: no command used");
  assert.equal(await r.line("u2", "bob", "!hit"), "");
  const live = r.live();
  await r.alarm();
  assert.equal(bossPushes(live).length, 0, "no round before its time");
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(4000);
    await r.alarm();
  }
  const rounds = bossPushes(live).map((m) => m.round);
  // Rounds 2 and 4 strike one of the two; whoever is down misses round 3 and is back for round 4.
  assert.deepEqual(
    rounds.map((x) => [x.n, x.hits.map((h: Loose) => h.userId), x.struck]),
    [
      [1, ["u1", "u2"], []],
      [2, ["u1", "u2"], ["u2"]],
      [3, ["u1"], []],
      [4, ["u1", "u2"], ["u2"]],
    ],
  );
  assert.equal((await bossOf(r)).hp, boss.maxHp - 2 * 20 - 7 * 20, "two joins and seven attacks of 20");
  t.mock.timers.tick(boss.closesAt - Date.now() + 1);
  await r.alarm();
  assert.deepEqual(
    r.sql("SELECT user_id, hits, damage FROM boss_hit ORDER BY user_id").map((x) => [x.user_id, x.hits, x.damage]),
    [
      ["u1", 5, 100],
      ["u2", 4, 80],
    ],
    "the rounds' totals reach the payout table",
  );
});

test("boss: under 30% health it strikes every round; nobody in the fight means no rounds", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 26, 12) });
  t.mock.method(Math, "random", () => 0); // 10 damage
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  await r.devLive(true);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  const live = r.live();
  t.mock.timers.tick(8000);
  await r.alarm();
  assert.equal(bossPushes(live).length, 0, "no round before anyone joined");
  for (const [id, login] of [
    ["u1", "alice"],
    ["u2", "bob"],
    ["u3", "cara"],
  ] as const)
    assert.equal(await r.line(id, login, "!hit"), "");
  r.sql("UPDATE boss_fight SET hp = 110 WHERE id = 1");
  const before = changes(r);
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(4000);
    await r.alarm();
  }
  const rounds = bossPushes(live).flatMap((m) => (m.round ? [m.round] : []));
  assert.deepEqual(
    rounds.map((x) => x.struck),
    [["u1"], ["u2"]],
    "rounds 1 and 2 both strike, and never someone already down",
  );
  assert.ok(changes(r) - before <= 12, "a round stays cheap: " + (changes(r) - before) + " row writes for two");
});

test("boss: going offline or turning PixFray off mid-fight ends the rounds with no pay, title or line", async (t) => {
  for (const off of ["stream", "pixfray"]) {
    const tw = fakeTwitch(t);
    const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
    t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 26, 12) });
    r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
    await r.devLive(true);
    assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
    assert.equal(await r.line("u1", "alice", "!hit"), "");
    r.sql("UPDATE boss_fight SET hp = 10 WHERE id = 1"); // the next round would win
    const wallet = () => r.sql("SELECT dollars FROM profiles WHERE user_id = 'u1'")[0]?.dollars;
    const before = wallet(),
      lines = tw.sent.length;
    if (off === "stream") await r.devLive(false);
    else assert.equal((await r.admin("config", { patch: { enabled: false } }, OWNER)).body.ok, true);
    t.mock.timers.tick(4000);
    await r.alarm();
    assert.equal((await bossOf(r)).openedAt, 0, off + ": the fight closed");
    assert.equal(wallet(), before, off + ": nobody paid");
    assert.equal(tw.sent.length, lines, off + ": no line");
    assert.equal(r.sql("SELECT 1 FROM owned_items WHERE item_id = 'slayer'").length, 0, off + ": no title");
    t.mock.timers.reset();
  }
});

test("boss: someone who hit before the rounds shipped can join them, keeping that damage", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 26, 12) });
  t.mock.method(Math, "random", () => 0.5); // 20 damage
  await r.devLive(true);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  r.sql("INSERT INTO boss_hit (user_id, login, display_name, hits, damage) VALUES ('u1', 'alice', 'alice', 1, 25)");
  assert.equal(await r.line("u1", "alice", "!hit"), "");
  const fighters = JSON.parse(String(r.sql("SELECT fighters FROM boss_fight")[0]?.fighters));
  assert.deepEqual([fighters.u1.hits, fighters.u1.damage], [2, 45]);
});

test("boss: health scales from the last fight's distinct hitters, clamped 2..100; never the same boss twice", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice", "bob");
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  t.mock.method(Math, "random", () => 0.5); // 20 damage
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  await r.devLive(true);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  const first = await bossOf(r);
  assert.equal(first.maxHp, 440, "no last fight: 2 hitters");
  // Four distinct hitters (two without saved fighters).
  for (const [id, login] of [
    ["u1", "alice"],
    ["u2", "bob"],
    ["u3", "cara"],
    ["u4", "dan"],
  ] as const)
    assert.equal(await r.line(id, login, "!hit"), "");
  r.sql("UPDATE boss_fight SET hp = 10 WHERE id = 1");
  t.mock.timers.tick(4000);
  await r.alarm(); // the round that kills
  assert.equal((await bossOf(r)).openedAt, 0, "closed");
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  const second = await bossOf(r);
  assert.notEqual(second.bossId, first.bossId, "never the same boss twice in a row");
  assert.equal(second.maxHp, 880, "4 distinct hitters last fight");
  // Clamp to 100 hitters (20000 HP).
  t.mock.timers.tick(second.closesAt - Date.now() + 1);
  await r.alarm();
  r.sql("UPDATE boss_fight SET last_hitters = 150 WHERE id = 1");
  t.mock.timers.tick(61_000);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  assert.equal((await bossOf(r)).maxHp, 22_000, "clamped at 100 hitters");
});

test("boss: tiebreak to the earliest, young and unsaved hitters skipped for pay and title, cap holds", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice", "bob", "dan");
  const live = r.live();
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  let randomSource = LCG(21);
  t.mock.method(Math, "random", () => randomSource());
  r.lookupAccount = async (id) => (id === "u4" ? Date.now() - 86_400_000 : Date.now() - 400 * 86_400_000);
  await r.devLive(true);
  r.sql("UPDATE profiles SET dollars = ? WHERE user_id = 'u2'", MAX_DOLLARS - 2);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  const boss = await bossOf(r);
  r.sql("UPDATE boss_fight SET hp = 80 WHERE id = 1");
  randomSource = () => 0; // 10 damage each
  // dan, alice, bob and cara (unsaved) join; the round 4 s later has all four attack again and kills (20 each, dan first).
  for (const [id, login] of [
    ["u4", "dan"],
    ["u1", "alice"],
    ["u2", "bob"],
    ["u3", "cara"],
  ] as const)
    assert.equal(await r.line(id, login, "!hit"), "");
  t.mock.timers.tick(4000);
  await r.alarm();
  const last = bossPushes(live).at(-1);
  assert.ok(last?.result, "the killing push carries the result");
  assert.equal(last.result.won, true);
  assert.equal(last.result.hitters, 4);
  assert.deepEqual(last.result.top, { userId: "u4", name: "dan", damage: 20 }, "most damage, even though young");
  assert.equal(last.result.pay, 10);
  assert.deepEqual([...last.result.paid].sort(), ["u1", "u2"], "alice and bob paid; dan young, cara unsaved");
  assert.equal(dollars(r, "u1"), 10);
  assert.equal(dollars(r, "u2"), MAX_DOLLARS, "capped at MAX_DOLLARS");
  assert.equal(dollars(r, "u4"), 0, "under 7 days old paid nothing");
  assert.deepEqual(titles(r, "u1"), ["slayer"], "earliest eligible top hitter gets the title");
  assert.equal(titles(r, "u2").length, 0, "the later tied hitter does not");
  assert.equal(titles(r, "u4").length, 0, "a young account cannot take the title");
  const endLine = tw.sent.at(-1)?.message ?? "";
  const link = r.botOrigin + "/?channel=nesszerra";
  assert.equal(
    endLine,
    `${boss.name} is down. 4 viewers fought it. Top hitter: @dan with 20 damage. Saved fighters got 10 PixFray dollars each. @alice takes the "Boss Slayer" title. No fighter yet? Make one: ${link}`,
  );
  assert.ok(endLine.length <= 500, "fits Twitch's 500 characters");
  // A second win where alice already owns the title: no "takes the title" sentence, one row stays.
  t.mock.timers.tick(4000);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  r.sql("UPDATE boss_fight SET hp = 10 WHERE id = 1");
  assert.equal(await r.line("u1", "alice", "!hit"), "");
  const secondLine = tw.sent.at(-1)?.message ?? "";
  assert.equal(secondLine.includes("Boss Slayer"), false, "already-owned title is not announced again");
  assert.deepEqual(titles(r, "u1"), ["slayer"], "no second title row");
});

test("boss: more than 100 hitters all get paid; only the overlay list stops at 100", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  const live = r.live();
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  t.mock.method(Math, "random", () => 0.5); // 20 damage
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  await r.devLive(true);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  for (let i = 0; i < 150; i++) {
    const id = `big${i}`;
    r.sql(
      "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses, last_seen, dollars) VALUES (?, ?, ?, '', '#ffffff', 'strike', 1000, 0, 0, 0, 0)",
      id,
      id,
      id,
    );
    r.sql(
      "INSERT INTO boss_hit (user_id, login, display_name, hits, damage, last_hit_at, reached_at, reached_seq) VALUES (?, ?, ?, 1, 15, ?, ?, ?)",
      id,
      id,
      id,
      start,
      start,
      i + 1,
    );
  }
  r.sql("UPDATE boss_fight SET hp = 1 WHERE id = 1");
  assert.equal(await r.line("u1", "alice", "!hit"), "");
  const last = bossPushes(live).at(-1);
  assert.ok(last?.result, "the killing push carries the result");
  assert.equal(last.result.won, true);
  assert.equal(last.result.hitters, 151);
  assert.equal(last.result.pay, 10);
  assert.equal(last.result.paid.length, 100, "overlay list capped at 100");
  for (let i = 0; i < 150; i++) assert.equal(dollars(r, `big${i}`), 10, `big${i} paid`);
  assert.equal(dollars(r, "u1"), 10, "alice paid");
  const endLine = tw.sent.at(-1)?.message ?? "";
  assert.match(endLine, /151 viewers fought it/, "the chat line counts every hitter");
  assert.ok(endLine.length <= 500, "fits Twitch's 500 characters");
});

test("boss: a timeout pays once even when the close runs again or a late !hit arrives", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  let randomSource = LCG(33);
  t.mock.method(Math, "random", () => randomSource());
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  await r.devLive(true);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  const boss = await bossOf(r);
  randomSource = () => 0;
  assert.equal(await r.line("u1", "alice", "!hit"), "");
  assert.equal(dollars(r, "u1"), 0);
  t.mock.timers.tick(boss.closesAt - Date.now() + 1);
  await r.alarm();
  assert.equal(dollars(r, "u1"), 3, "timeout paid once");
  const sent = tw.sent.length;
  await postBossClose(r, "nesszerra", Date.now() + 1000, r.botOrigin);
  await r.alarm();
  assert.equal(dollars(r, "u1"), 3, "no double pay on a second close or alarm");
  assert.equal(tw.sent.length, sent, "no second ending line");
  assert.equal(await r.line("u1", "alice", "!hit"), "", "a late !hit is plain chat");
  assert.equal(dollars(r, "u1"), 3, "no pay after the fight");
});

test("boss: going offline cancels silently with no pay; PixFray off closes and pays at most once", async (t) => {
  const tw = fakeTwitch(t);
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const randomSource = LCG(31);
  t.mock.method(Math, "random", () => randomSource());
  // Offline at timeout: silent cancel, zero pay, zeros push with no result.
  const offline = await botRoom({ ...tw.env, ...BOSS }, "alice");
  const live = offline.live();
  await offline.devLive(true);
  assert.equal(await offline.line("m1", "modmia", "!boss", { mod: true }), "");
  const b1 = await bossOf(offline);
  assert.equal(await offline.line("u1", "alice", "!hit"), "");
  const sentBefore = tw.sent.length;
  await offline.devLive(false);
  t.mock.timers.tick(b1.closesAt - Date.now() + 1);
  await offline.alarm();
  assert.equal((await bossOf(offline)).openedAt, 0, "not stuck open");
  assert.equal(dollars(offline, "u1"), 0, "offline pays nothing");
  assert.equal(tw.sent.length, sentBefore, "no ending line offline");
  const push = bossPushes(live).at(-1);
  assert.deepEqual([push?.openedAt, push?.closesAt], [0, 0], "zeros push");
  assert.equal("result" in (push ?? {}), false, "no result on silent cancel");
  await offline.alarm();
  assert.equal(dollars(offline, "u1"), 0, "still nothing");
  // PixFray off: closes cleanly, pays nothing or one timeout pay, never twice.
  const off = await botRoom({ ...tw.env, ...BOSS }, "alice");
  await off.devLive(true);
  assert.equal(await off.line("m1", "modmia", "!boss", { mod: true }), "");
  const b2 = await bossOf(off);
  assert.equal(await off.line("u1", "alice", "!hit"), "");
  assert.equal((await off.admin("config", { patch: { enabled: false } }, OWNER)).body.ok, true);
  t.mock.timers.tick(b2.closesAt - Date.now() + 1);
  await off.alarm();
  assert.equal((await bossOf(off)).openedAt, 0, "closed");
  const paid = dollars(off, "u1");
  assert.ok(paid === 0 || paid === 3, "paid nothing or one timeout pay, got " + paid);
  await off.alarm();
  assert.equal(dollars(off, "u1"), paid, "no double pay");
});

test("boss: fake chat opens, hits and times out; its summary is logged, never posted to Twitch", async (t) => {
  const tw = fakeTwitch(t);
  const r = newBotRoom({ ...DEV, ...tw.env, ...BOSS });
  await r.saveAll("alice");
  await r.devLive(true, "s1");
  const opened = (await r.devChat("m1", "modmia", "!boss", { mod: true })).body;
  assert.match(opened.reply, /is on stream\. Type !hit once/);
  const boss = await bossOf(r);
  assert.ok(boss.openedAt > 0, "the boss opened from fake chat");
  t.mock.method(Math, "random", () => 0.5);
  const hit = (await r.devChat("u1", "alice", "!hit")).body;
  assert.equal(hit.reply, "", "no reply to !hit in fake chat");
  assert.equal((await bossOf(r)).hp, boss.hp - 20, "the hit counted");
  r.sql("UPDATE boss_fight SET closes_at = ? WHERE id = 1", Date.now() - 1);
  await r.alarm();
  assert.equal((await bossOf(r)).openedAt, 0, "closed");
  assert.equal(dollars(r, "u1"), 3, "timeout paid the saved hitter");
  assert.equal(r.sql("SELECT summary FROM boss_fight WHERE id = 1")[0]?.summary ?? null, null, "no summary owed");
  const logged = (await r.logs("command")).some((l) => /^fake chat boss summary \(not posted\): ./.test(l.message));
  assert.ok(logged, "the ending line went to the room log");
  assert.deepEqual(tw.sent, [], "nothing posted to Twitch");
});

test("boss: editBotCommands reserves !boss and !hit where bosses run, still edits saved rows, free elsewhere", async () => {
  const r = room({ ...BOSS });
  assert.equal((await r.admin("saveCommand", { name: "!boss", reply: "x" }, OWNER)).body.error, "command_name_taken");
  assert.equal((await r.admin("saveCommand", { name: "!hit", reply: "x" }, OWNER)).body.error, "command_name_taken");
  r.sql("INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES ('!boss', 'old', 1, 'owner1')");
  const edited = await r.admin("saveCommand", { name: "!boss", reply: "edited", oldName: "!boss" }, OWNER);
  assert.equal(edited.body.ok, true, "an already-saved !boss stays editable");
  const free = room();
  assert.equal((await free.admin("saveCommand", { name: "!boss", reply: "mine" }, OWNER)).body.ok, true);
  assert.equal((await free.admin("saveCommand", { name: "!hit", reply: "mine" }, OWNER)).body.ok, true);
});

test("boss: a saved custom !boss wins, and a saved custom !hit keeps a boss from opening", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  await r.devLive(true);
  r.sql("INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES ('!hit', 'my hit', 1, 'owner1')");
  assert.equal(await r.line("u1", "alice", "!hit"), "my hit");
  assert.equal(
    await r.line("m1", "modmia", "!boss", { mod: true }),
    "The boss didn't come: its line wasn't sent. Try !boss again.",
    "no boss can open when !hit is a custom command",
  );
  assert.equal((await bossOf(r)).openedAt, 0, "no boss opened");
  r.sql("DELETE FROM bot_commands WHERE name = '!hit'");
  r.sql("INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES ('!boss', 'my boss', 1, 'owner1')");
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "my boss");
  assert.equal((await bossOf(r)).openedAt, 0, "the custom !boss opened nothing");
});

test("boss: config defaults and invalid_config_* rejections", async () => {
  const r = room({ ...BOSS });
  await r.saveAll("alice");
  const defaults = r.state().config;
  assert.deepEqual([defaults.bossSec, defaults.bossWinDollars, defaults.bossLossDollars], [90, 10, 3]);
  const cfg = (patch: Record<string, unknown>) => r.admin("config", { patch }, OWNER);
  for (const v of [30, 300]) assert.equal((await cfg({ bossSec: v })).body.ok, true, "bossSec " + v);
  for (const v of [29, 301, 90.5, "90"])
    assert.equal((await cfg({ bossSec: v })).body.reason, "invalid_config_bossSec", "bossSec " + String(v));
  for (const key of ["bossWinDollars", "bossLossDollars"]) {
    for (const v of [0, 500]) assert.equal((await cfg({ [key]: v })).body.ok, true, key + " " + v);
    for (const v of [-1, 501, 1.5, "3"])
      assert.equal((await cfg({ [key]: v })).body.reason, "invalid_config_" + key, key + " " + String(v));
  }
});

// Every SQL statement run during `run`, in order.
const sqlStatements = async (r: { ctx: FakeState }, run: () => Promise<unknown>): Promise<string[]> => {
  const statements: string[] = [];
  const sql = r.ctx.storage.sql;
  const exec = sql.exec.bind(sql);
  const wrapped = (...args: [string, ...unknown[]]) => {
    statements.push(args[0]);
    // The spread forwards the original arguments; the cast restores the overloaded signature the fake binds.
    return exec(...(args as Parameters<typeof exec>));
  };
  // wrapped forwards every call to exec, so it has the same overloaded signature.
  sql.exec = wrapped as typeof sql.exec;
  try {
    await run();
  } finally {
    sql.exec = exec;
  }
  return statements;
};

// Bound-parameter counts of each statement run during `run`, paired with its SQL.
const sqlParams = async (
  r: { ctx: FakeState },
  run: () => Promise<unknown>,
): Promise<{ sql: string; params: number }[]> => {
  const calls: { sql: string; params: number }[] = [];
  const sql = r.ctx.storage.sql;
  const exec = sql.exec.bind(sql);
  const wrapped = (...args: [string, ...unknown[]]) => {
    calls.push({ sql: args[0], params: args.length - 1 });
    // The spread forwards the original arguments; the cast restores the overloaded signature the fake binds.
    return exec(...(args as Parameters<typeof exec>));
  };
  // wrapped forwards every call to exec, so it has the same overloaded signature.
  sql.exec = wrapped as typeof sql.exec;
  try {
    await run();
  } finally {
    sql.exec = exec;
  }
  return calls;
};

test("boss: repeat !hit is plain chat and does one membership check per line", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 26, 12) });
  await r.devLive(true);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  assert.equal(await r.line("u1", "alice", "!hit"), "");
  const before = changes(r);
  const lines = 10;
  const statements = await sqlStatements(r, async () => {
    for (let i = 0; i < lines; i++) assert.equal(await r.line("u1", "alice", "!hit"), "", "repeat !hit: no reply");
  });
  assert.equal(changes(r), before, "repeat !hit writes no rows");
  assert.ok(statements.length <= lines * 4, `repeat !hit: ${statements.length} statements for ${lines} lines`);
  assert.equal(
    statements.some((q) => /SELECT fighters FROM boss_fight/.test(q)),
    false,
    "no whole-map read",
  );
});

test("boss: a custom !hit is still a bot command after non-commands skip their second match", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  await r.devLive(true);
  r.sql("INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES ('!hit', 'my hit', 1, 'owner1')");
  assert.equal(await r.line("u1", "alice", "hello"), "", "plain chat is not a command");
  assert.equal(await r.line("u1", "alice", "!hit"), "my hit");
});

test("boss: raid joins use json_set per fighter and schedule the round once", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  const live = r.live();
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  t.mock.method(Math, "random", () => 0.5);
  await r.devLive(true);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  r.sql("UPDATE boss_fight SET hp = 100000, max_hp = 100000 WHERE id = 1");
  const lines = 25;
  const statements = await sqlStatements(r, async () => {
    for (let i = 0; i < lines; i++) {
      const id = `raid-${i}`; // hyphen and colon ids exercise the quoted JSON path
      assert.equal(await r.line(id, `raid${i}`, "!hit"), "");
    }
  });
  assert.ok(statements.length <= lines * 22, `raid joins: ${statements.length} statements for ${lines} joins`);
  const fight = r.sql("SELECT fighters, round_at, hit_seq FROM boss_fight WHERE id = 1")[0] ?? {};
  const fighters = JSON.parse(String(fight.fighters));
  assert.equal(Object.keys(fighters).length, lines);
  for (let i = 0; i < lines; i++) assert.equal(fighters[`raid-${i}`]?.hits, 1);
  assert.equal(fight.hit_seq, lines);
  assert.equal(fight.round_at, start + 4000, "only the first join set the round");
  assert.equal(r.sql("SELECT COUNT(*) AS n FROM boss_hit")[0]?.n, lines);
  assert.equal(bossPushes(live).filter((m) => m.hit).length, lines);
});

test("boss: settling many hitters batches saves and payouts, keeping damage order, cap and filters", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  const live = r.live();
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  t.mock.method(Math, "random", () => 0.5);
  await r.devLive(true);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  const n = 30;
  const fighters: Record<
    string,
    { name: string; hits: number; damage: number; at: number; seq: number; down: number }
  > = {};
  const order: { id: string; damage: number }[] = [];
  // zzz has no saved profile and goes first in the round, so the round's extra damage never touches the ranked rows.
  fighters.zzz = { name: "zzz", hits: 1, damage: 5000, at: start, seq: 0, down: 0 };
  for (let i = 0; i < n; i++) {
    const id = `h${String(i).padStart(2, "0")}`;
    const damage = 1000 - (((i * 7) % n) + 1) * 10;
    fighters[id] = { name: id, hits: 1, damage, at: start + i, seq: i + 1, down: 0 };
    order.push({ id, damage });
    r.sql(
      "INSERT INTO boss_hit (user_id, login, display_name, hits, damage, last_hit_at, reached_at, reached_seq) VALUES (?, ?, ?, 0, 0, 0, 0, 0)",
      id,
      id,
      id,
    );
  }
  const young = "h05",
    unsaved = "h07",
    capped = "h03",
    nearCap = "h04";
  for (const { id } of order) {
    if (id === unsaved) continue;
    const created = id === young ? start - 86_400_000 : start - 400 * 86_400_000;
    const wallet = id === capped ? MAX_DOLLARS : id === nearCap ? MAX_DOLLARS - 5 : 0;
    r.sql(
      "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses, last_seen, dollars, account_created_at) VALUES (?, ?, ?, '', '#ffffff', 'strike', 1000, 0, 0, 0, ?, ?)",
      id,
      id,
      id,
      wallet,
      created,
    );
  }
  r.sql(
    "UPDATE boss_fight SET hp = 1, round_at = ?, round_n = 1, hit_seq = ?, fighters = ? WHERE id = 1",
    start - 1,
    n,
    JSON.stringify(fighters),
  );
  const expected = order
    .filter(({ id }) => id !== young && id !== unsaved && id !== capped)
    .sort((a, b) => b.damage - a.damage)
    .map(({ id }) => id);
  const statements = await sqlStatements(r, () => runBoss(r, "nesszerra", start, "test"));
  assert.ok(statements.length <= 50, `settle: ${statements.length} statements for ${n} hitters`);
  assert.equal(
    statements.some((q) => q.startsWith("UPDATE boss_hit SET hits = ?")),
    false,
    "no per-fighter save UPDATE",
  );
  const last = bossPushes(live).at(-1);
  assert.ok(last?.result, "the killing push carries the result");
  assert.deepEqual(last.result.paid, expected, "paid keeps damage order and skips young, unsaved and capped");
  assert.equal(dollars(r, capped), MAX_DOLLARS, "capped account unchanged");
  assert.equal(dollars(r, nearCap), MAX_DOLLARS, "near-cap account capped at MAX_DOLLARS");
  assert.equal(dollars(r, young), 0, "young account unpaid");
  assert.equal(dollars(r, expected[0] ?? ""), 10, "top eligible hitter paid");
  const saved = r.sql("SELECT hits, damage FROM boss_hit WHERE user_id = 'h00'")[0] ?? {};
  assert.equal(Number(saved.hits), 1, "saveFighters copied hits from the fighters map");
  assert.equal(Number(saved.damage), order[0]?.damage, "saveFighters copied damage from the fighters map");
});

test("boss: settling 150 eligible hitters pays all once under Durable Objects' 100-parameter limit", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  const live = r.live();
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  t.mock.method(Math, "random", () => 0.5);
  await r.devLive(true);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  const n = 150;
  const fighters: Record<
    string,
    { name: string; hits: number; damage: number; at: number; seq: number; down: number }
  > = {};
  const order: { id: string; damage: number }[] = [];
  for (let i = 0; i < n; i++) {
    const id = `h${String(i).padStart(3, "0")}`;
    const damage = 5000 - (((i * 17) % n) + 1) * 10;
    fighters[id] = { name: id, hits: 1, damage, at: start + i, seq: i + 1, down: 0 };
    order.push({ id, damage });
    r.sql(
      "INSERT INTO boss_hit (user_id, login, display_name, hits, damage, last_hit_at, reached_at, reached_seq) VALUES (?, ?, ?, 0, 0, 0, 0, 0)",
      id,
      id,
      id,
    );
    r.sql(
      "INSERT INTO profiles (user_id, username, display_name, avatar, color, default_ability, elo, wins, losses, last_seen, dollars, account_created_at) VALUES (?, ?, ?, '', '#ffffff', 'strike', 1000, 0, 0, 0, 0, ?)",
      id,
      id,
      id,
      start - 400 * 86_400_000,
    );
  }
  const capped = "h042";
  r.sql("UPDATE profiles SET dollars = ? WHERE user_id = ?", MAX_DOLLARS, capped);
  r.sql(
    "UPDATE boss_fight SET hp = 1, round_at = ?, round_n = 1, hit_seq = ?, fighters = ? WHERE id = 1",
    start - 1,
    n,
    JSON.stringify(fighters),
  );
  const expected = order
    .filter(({ id }) => id !== capped)
    .sort((a, b) => b.damage - a.damage)
    .map(({ id }) => id);
  const calls = await sqlParams(r, () => runBoss(r, "nesszerra", start, "test"));
  const maxParams = Math.max(...calls.map((c) => c.params));
  assert.ok(maxParams <= 100, `settle bound ${maxParams} parameters in one query; Cloudflare allows 100`);
  const payout = calls.find((c) => /UPDATE profiles SET dollars/.test(c.sql));
  assert.ok(payout, "settle runs the batch payout");
  assert.ok(payout.params <= 100, `payout bound ${payout.params} parameters`);
  const last = bossPushes(live).at(-1);
  assert.ok(last?.result, "the killing push carries the result");
  assert.deepEqual(last.result.paid, expected.slice(0, 100), "result.paid keeps damage order, capped at 100");
  assert.equal(last.result.paid.length, 100);
  const paidRows = r.sql("SELECT user_id FROM profiles WHERE dollars = 10");
  assert.equal(paidRows.length, n - 1, "all 149 eligible hitters paid");
  for (const { id } of order) {
    if (id === capped) continue;
    assert.equal(dollars(r, id), 10, `${id} paid exactly once`);
  }
  assert.equal(dollars(r, capped), MAX_DOLLARS, "capped account unchanged");
});
