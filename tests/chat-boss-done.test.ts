// Chat boss (done checks): site config, chat rules, payouts, overlay wire, shop and docs.
// Run with: node --import ./tests/register.ts --test tests/chat-boss-done.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";
import siteConfig from "../site.config.js";
import worker from "../server/worker.ts";
import { defaultConfig } from "../server/game.ts";
import { COSMETICS } from "../server/cosmetics.ts";
import { rollLoot } from "../server/loot.ts";
import { commandsToday } from "../server/dedupe.ts";
import { MAX_DOLLARS } from "../server/room-shared.ts";
import { parseAdmin, parseAdminSnapshot, parseShop } from "../src/parse.ts";
import { parseArenaSnapshot } from "../src/served/parse.ts";
import { asEnv } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import { ORIGIN, SECRETS, memoryAuth, namespace, signIn } from "./worker-fakes.ts";
import {
  DEV,
  OWNER,
  botRoom,
  fakeTwitch,
  newBotRoom,
  room,
  LOOT,
  lootOpenAt,
  type BotRoom,
  type TestRoom,
} from "./channel-room.ts";
import { shortWaits } from "./short-waits.ts";

shortWaits();

const read = (file: string) => readFileSync(new NodeURL("../" + file, import.meta.url), "utf8");
// as: site.config.js is read for the new boss entry before types/site.ts may declare it
const site = siteConfig as typeof siteConfig & {
  boss?: { production?: string[]; test?: string[] };
};
const BOSS = { BOSS_CHANNELS: '["nesszerra"]' };
const BOTH = { ...LOOT, ...BOSS };
// !: the query always returns this row
const changes = (r: TestRoom): number => Number(r.sql("SELECT total_changes() AS n")[0]!.n);
const bossOf = async (r: TestRoom): Promise<Loose> => (await r.call("/state")).body.boss;
const bossPushes = (live: Loose): Loose[] => live.sent.filter((m: Loose) => m.type === "boss");
const LCG = (seed: number) => {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
};

async function sendBot(r: BotRoom, messageId: string, userId: string, login: string, text: string, mod = false) {
  const raw = {
    messageId,
    messageType: "notification",
    bot: true,
    botId: "u9",
    timestamp: Date.now(),
    subscription: { id: "sub-bot", status: "enabled" },
    event: {
      broadcaster_user_id: "owner1",
      broadcaster_user_login: "nesszerra",
      chatter_user_id: userId,
      chatter_user_login: login,
      chatter_user_name: login,
      mod,
      message_id: "tm-" + messageId,
      message: { text },
    },
  };
  const answer = (await r.post("/eventsub?origin=" + encodeURIComponent(r.botOrigin), raw)).body;
  return { answer, raw };
}

async function adminSnapshotEnv(extra: object = {}) {
  const entries = new Map<string, Loose>(),
    expires = new Map<string, number>();
  const env = asEnv({
    ...SECRETS,
    PUBLIC_ORIGIN: ORIGIN,
    OWNER_TWITCH_ID: "445610108",
    AUTH: memoryAuth(entries, expires),
    ROOMS: namespace(async (_channel, url) =>
      new URL(url).pathname === "/admin"
        ? Response.json({ revision: 1, history: [] })
        : Response.json({ reply: "room answered" }),
    ),
    ASSETS: { fetch: async () => Response.json([]) },
    ...extra,
  });
  const cookie = await signIn(env, {
    id: "445610108",
    login: "nesszerra",
    displayName: "nesszerra",
  });
  return { env, cookie };
}

test("site config and Cloudflare bindings: boss flows as BOSS_CHANNELS in production and test only", async () => {
  assert.deepEqual(site.boss?.production, ["nesszerra"]);
  assert.deepEqual(site.boss?.test, ["*"]);
  const { default: config } = await import("../cloudflare.config.ts");
  // as: only mode is read here, as the other Cloudflare config tests do
  const env = (mode: string) => config({ mode } as Parameters<typeof config>[0]).worker.env as Loose;
  const prod = env("production"),
    testEnv = env("test"),
    local = env("development");
  assert.ok(prod.BOSS_CHANNELS, "production declares BOSS_CHANNELS");
  assert.deepEqual(JSON.parse(prod.BOSS_CHANNELS.value), ["nesszerra"]);
  assert.ok(testEnv.BOSS_CHANNELS, "test declares BOSS_CHANNELS");
  assert.deepEqual(JSON.parse(testEnv.BOSS_CHANNELS.value), ["*"]);
  assert.equal("BOSS_CHANNELS" in local, false, "a local server omits BOSS_CHANNELS");
});

test("admin snapshot: bossOn follows BOSS_CHANNELS", async () => {
  const f = await adminSnapshotEnv();
  const readBossOn = async () => {
    const r = await worker.fetch(
      new Request(ORIGIN + "/api/admin/nesszerra", {
        headers: { Cookie: f.cookie },
      }),
      f.env,
    );
    assert.equal(r.status, 200);
    return (await r.json<Loose>()).bossOn;
  };
  assert.equal(await readBossOn(), false, "no BOSS_CHANNELS");
  f.env.BOSS_CHANNELS = '["miolafff"]';
  assert.equal(await readBossOn(), false, "another channel runs bosses");
  f.env.BOSS_CHANNELS = '["nesszerra"]';
  assert.equal(await readBossOn(), true, "this channel runs bosses");
  f.env.BOSS_CHANNELS = '["*"]';
  assert.equal(await readBossOn(), true, "every channel runs bosses");
});

test("bosses do not run outside BOSS_CHANNELS: !boss and !hit are not commands there", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, BOSS_CHANNELS: '["miolafff"]' }, "alice");
  await r.devLive(true);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  assert.equal(await r.line("u1", "alice", "!hit"), "");
  assert.equal((await bossOf(r))?.openedAt ?? 0, 0, "no boss opened");
  assert.equal(
    (await r.admin("saveCommand", { name: "!boss", reply: "custom boss" }, OWNER)).body.ok,
    true,
    "the word is free there",
  );
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "custom boss");
  assert.equal((await r.admin("saveCommand", { name: "!hit", reply: "custom hit" }, OWNER)).body.ok, true);
  assert.equal(await r.line("u1", "alice", "!hit"), "custom hit");
});

test("non-counting !hit is plain chat: zero row writes and no command budget used", async (t) => {
  const tw = fakeTwitch(t);
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  await r.devLive(true);
  // No boss open.
  let before = changes(r),
    used = commandsToday(r.ctx.storage.sql, Date.now());
  assert.equal(await r.line("u1", "alice", "!hit"), "", "no boss: no reply");
  assert.equal(changes(r), before, "no boss: no row written");
  assert.equal(commandsToday(r.ctx.storage.sql, Date.now()), used, "no boss: no command used");
  // The chatter's minute limit is untouched: 19 commands, a non-counting !hit, then the 20th still plays.
  for (let i = 0; i < 19; i++) assert.notEqual((await r.say("u1", "alice", "!ranks")).reason, "chatter_limit");
  before = changes(r);
  assert.equal(await r.line("u1", "alice", "!hit"), "");
  assert.equal(changes(r), before, "non-counting !hit writes no row");
  assert.notEqual((await r.say("u1", "alice", "!ranks")).reason, "chatter_limit", "the 20th command still plays");
  t.mock.timers.tick(60_000);
  // Open a boss, then check the counted hits and the non-counting ones.
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  const boss = await bossOf(r);
  assert.ok(boss?.openedAt > 0, "the boss opened");
  used = commandsToday(r.ctx.storage.sql, Date.now());
  assert.equal(await r.line("u1", "alice", "!hit"), "", "a counted hit gets no reply");
  assert.ok(commandsToday(r.ctx.storage.sql, Date.now()) > used, "a counted hit uses the command budget");
  // Inside the 4 s cooldown.
  before = changes(r);
  used = commandsToday(r.ctx.storage.sql, Date.now());
  assert.equal(await r.line("u1", "alice", "!hit"), "", "inside 4 s: no reply");
  assert.equal(changes(r), before, "cooldown: no row written");
  assert.equal(commandsToday(r.ctx.storage.sql, Date.now()), used, "cooldown: no command used");
  // Four more counted hits at 4 s spacing: five in all.
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(4000);
    assert.equal(await r.line("u1", "alice", "!hit"), "");
  }
  // Past the cooldown, the sixth is still non-counting because all five are used.
  t.mock.timers.tick(4000);
  before = changes(r);
  used = commandsToday(r.ctx.storage.sql, Date.now());
  assert.equal(await r.line("u1", "alice", "!hit"), "", "5 hits used: no reply");
  assert.equal(changes(r), before, "5 hits used: no row written");
  assert.equal(commandsToday(r.ctx.storage.sql, Date.now()), used, "5 hits used: no command used");
});

test("a saved custom !boss or !hit still wins over the built-in boss commands", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  await r.devLive(true);
  r.sql("INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES ('!boss', 'my boss', 1, 'owner1')");
  r.sql("INSERT INTO bot_commands (name, reply, updated_at, updated_by) VALUES ('!hit', 'my hit', 1, 'owner1')");
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "my boss");
  assert.equal((await bossOf(r))?.openedAt ?? 0, 0, "no boss opened");
  assert.equal(await r.line("u1", "alice", "!hit"), "my hit");
});

test("hits: 10 to 30 damage, and hats, pets and stats do not change it", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice", "bob");
  const live = r.live();
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  let randomSource = LCG(55);
  t.mock.method(Math, "random", () => randomSource());
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  await r.devLive(true);
  r.sql(
    "UPDATE profiles SET power = 40, guard = 40, luck = 40, crit = 40, dodge = 40, counter = 40, vitality = 40, hat = 'crown', pet = 'dragon' WHERE user_id = 'u1'",
  );
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  randomSource = () => 0.5;
  assert.equal(await r.line("u1", "alice", "!hit"), "");
  assert.equal(await r.line("u2", "bob", "!hit"), "");
  const hits = bossPushes(live)
    .filter((m) => m.hit)
    .map((m) => m.hit);
  assert.equal(hits.length, 2);
  for (const h of hits) assert.ok(Number.isInteger(h.damage) && h.damage >= 10 && h.damage <= 30, "damage " + h.damage);
  assert.equal(hits[0].damage, hits[1].damage, "hats, pets and levels do not change damage");
});

test("full win: HP scaling, hits, atomic payout, Boss Slayer, <7d and invite, next boss", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice", "bob", "dan");
  const live = r.live();
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  let randomSource = LCG(12345);
  t.mock.method(Math, "random", () => randomSource());
  r.lookupAccount = async (id) => (id === "u4" ? Date.now() - 86_400_000 : Date.now() - 400 * 86_400_000);
  // Refusals: offline, then non-mod.
  await r.devLive(false);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "A boss can't come while the stream is offline.");
  assert.equal(await r.line("u1", "alice", "!boss"), "Only the broadcaster or a mod can use !boss.");
  await r.devLive(true);
  // Twitch refuses the open line: nothing opens.
  tw.down = true;
  assert.equal(
    await r.line("m1", "modmia", "!boss", { mod: true }),
    "The boss didn't come: its line wasn't sent. Try !boss again.",
  );
  assert.equal((await bossOf(r))?.openedAt ?? 0, 0, "no boss without its line");
  tw.down = false;
  // Open: 3 x 70 HP, 90 s, a catalog boss, no hits in the snapshot.
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "", "the mod opens the boss");
  const opened = await bossOf(r);
  assert.ok(opened, "the snapshot carries the boss");
  assert.equal(opened.openedAt, start, "opened now");
  assert.equal(opened.closesAt, start + 90_000, "a 90 s window");
  assert.equal(opened.maxHp, 210, "no last fight: 3 hitters x 70");
  assert.equal(opened.hp, 210);
  const labels: Record<string, string> = {
    golem: "Golem",
    "frost-dragon": "Frost Dragon",
    "ancient-treant": "Ancient Treant",
    "shuten-oni": "Shuten Oni",
    "eight-head-serpent": "Eight Head Serpent",
    "bronze-giant": "Bronze Giant",
  };
  assert.ok(opened.bossId in labels, "a catalog boss: " + opened.bossId);
  assert.equal(opened.name, labels[opened.bossId]);
  assert.equal("hit" in opened, false, "the snapshot has no hit");
  assert.equal("result" in opened, false, "the snapshot has no result");
  assert.equal(tw.sent.length, 1, "one open line");
  assert.equal(
    tw.sent[0].message,
    `${opened.name} is on stream. Everyone type !hit to beat it in 90 seconds. You get 5 hits each, 4 seconds apart.`,
  );
  // Set wallet starting points: bob is near the cap, dan has some dollars to check no pay.
  r.sql("UPDATE profiles SET dollars = ? WHERE user_id = 'u2'", MAX_DOLLARS - 2);
  r.sql("UPDATE profiles SET dollars = 5 WHERE user_id = 'u4'");
  const doHit = async (id: string, userId: string, login: string, value: number) => {
    randomSource = () => value;
    const { answer, raw } = await sendBot(r, id, userId, login, "!hit");
    assert.equal(answer.reply, "", "!hit is never answered in chat");
    return raw;
  };
  // dan (4 x 30 = 120), cara (10), alice (4 x 10 = 40, earlier), bob (4 x 10 = 40, last hit kills).
  await doHit("h1", "u4", "dan", 0.999999);
  await doHit("h2", "u3", "cara", 0);
  t.mock.timers.tick(4000);
  await doHit("h3", "u4", "dan", 0.999999);
  await doHit("h4", "u1", "alice", 0);
  await doHit("h5", "u2", "bob", 0);
  t.mock.timers.tick(4000);
  await doHit("h6", "u4", "dan", 0.999999);
  await doHit("h7", "u1", "alice", 0);
  await doHit("h8", "u2", "bob", 0);
  t.mock.timers.tick(4000);
  await doHit("h9", "u4", "dan", 0.999999);
  await doHit("h10", "u1", "alice", 0);
  await doHit("h11", "u2", "bob", 0);
  t.mock.timers.tick(4000);
  await doHit("h12", "u1", "alice", 0);
  const mid = await bossOf(r);
  assert.equal(mid.hp, 10, "health tracks damage");
  assert.equal("hit" in mid, false, "the snapshot still has no hit");
  assert.equal("result" in mid, false, "the snapshot still has no result");
  const killRaw = await doHit("h13", "u2", "bob", 0);
  // Closed at once; snapshot has no fight.
  const closed = await bossOf(r);
  assert.equal(closed.openedAt, 0, "closed on the killing blow");
  assert.equal(closed.closesAt, 0);
  // Pushes carry every hit and the result.
  const pushes = bossPushes(live);
  const hitPushes = pushes.filter((m) => m.hit);
  assert.equal(hitPushes.length, 13, "each counted hit is pushed");
  const damageBy: Record<string, number> = {};
  for (const m of hitPushes) damageBy[m.hit.userId] = (damageBy[m.hit.userId] || 0) + m.hit.damage;
  assert.deepEqual(damageBy, { u4: 120, u3: 10, u1: 40, u2: 40 });
  const last = pushes.at(-1);
  assert.ok(last.result, "the killing push carries the result");
  assert.equal(last.result.won, true);
  assert.equal(last.result.hitters, 4);
  assert.deepEqual(last.result.top, { userId: "u4", name: "dan", damage: 120 });
  assert.equal(last.result.pay, 10);
  assert.deepEqual([...last.result.paid].sort(), ["u1", "u2"]);
  // Ending line: exact facts, title, invite link last, under 500 chars.
  assert.equal(tw.sent.length, 2, "the open line and the ending line only");
  const endLine = tw.sent[1].message;
  const link = r.botOrigin + "/?channel=nesszerra";
  assert.equal(
    endLine,
    `${opened.name} is down. 4 viewers fought it. Top hitter: @dan with 120 damage. Saved fighters got 10 PixFray dollars each. @alice takes the "Boss Slayer" title. No fighter yet? Make one: ${link}`,
  );
  assert.ok(endLine.length <= 500, "fits Twitch's 500 characters: " + endLine.length);
  // Payouts: saved eligible winners paid, cap holds, <7d and unsaved get nothing.
  const dollars = (id: string) => Number(r.sql("SELECT dollars FROM profiles WHERE user_id = ?", id)[0]!.dollars);
  assert.equal(dollars("u1"), 10, "saved winner paid bossWinDollars");
  assert.equal(dollars("u2"), MAX_DOLLARS, "payout capped at MAX_DOLLARS");
  assert.equal(dollars("u4"), 5, "under 7 days old paid nothing");
  assert.equal(r.sql("SELECT 1 FROM profiles WHERE user_id = 'u3'").length, 0, "unsaved hitter has no profile");
  assert.ok(
    // !: the query always returns this row
    Number(r.sql("SELECT account_created_at FROM profiles WHERE user_id = 'u4'")[0]!.account_created_at) > 0,
    "the account age was looked up",
  );
  const titles = (id: string) =>
    r.sql("SELECT item_id FROM owned_items WHERE user_id = ? AND kind = 'title'", id).map((x) => x.item_id);
  assert.deepEqual(titles("u1"), ["slayer"], "earliest eligible top saved hitter gets Boss Slayer");
  assert.equal(titles("u2").includes("slayer"), false, "the tied later hitter does not");
  assert.equal(titles("u4").includes("slayer"), false, "a <7d account cannot take the title");
  assert.equal((await r.save("u1", "alice", { title: "slayer" })).body.profile.title, "slayer");
  // Redelivering the killing EventSub message pays nothing again.
  const redelivered = (await r.post("/eventsub?origin=" + encodeURIComponent(r.botOrigin), killRaw)).body;
  assert.equal(redelivered.duplicate, true);
  assert.equal(dollarsIn(r, "u1"), 10, "no double pay to alice");
  assert.equal(dollars("u2"), MAX_DOLLARS, "no double pay to bob");
  assert.deepEqual(titles("u1"), ["slayer"], "no second title row");
  assert.equal(tw.sent.length, 2, "no second ending line");
  // Next boss: different boss id, HP scales from the last fight's 4 distinct hitters.
  t.mock.timers.tick(61_000);
  randomSource = LCG(999);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "", "the next boss opens");
  const next = await bossOf(r);
  assert.ok(next.openedAt > 0);
  assert.notEqual(next.bossId, opened.bossId, "never the same boss twice in a row");
  assert.equal(next.maxHp, 280, "4 distinct hitters last fight -> 4 x 70");
});

const dollarsIn = (r: TestRoom, id: string): number =>
  // !: the query always returns this row
  Number(r.sql("SELECT dollars FROM profiles WHERE user_id = ?", id)[0]!.dollars);

test("timeout pays bossLossDollars with rounded-up health and invite; nobody hitting leaves it bored", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  const live = r.live();
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  let randomSource = LCG(7);
  t.mock.method(Math, "random", () => randomSource());
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  await r.devLive(true);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  const boss = await bossOf(r);
  randomSource = () => 0;
  assert.equal(await r.line("u1", "alice", "!hit"), "");
  assert.equal(await r.line("u3", "cara", "!hit"), "");
  const before = dollarsIn(r, "u1");
  t.mock.timers.tick(boss.closesAt - Date.now() + 1);
  await r.alarm();
  const left = Math.ceil(((boss.maxHp - 20) / boss.maxHp) * 100);
  const link = r.botOrigin + "/?channel=nesszerra";
  // !: a line was just sent, or this test should fail
  const line = tw.sent.at(-1)!.message;
  assert.equal(
    line,
    `${boss.name} got away with ${left}% health left. 2 viewers fought it. Top hitter: @alice with 10 damage. Saved fighters got 3 PixFray dollars each. No fighter yet? Make one: ${link}`,
  );
  assert.ok(left >= 1 && left < 100, "rounded up health left: " + left);
  assert.ok(line.length <= 500, "fits Twitch's 500 characters");
  assert.equal(dollarsIn(r, "u1") - before, 3, "timeout pays bossLossDollars");
  assert.equal(r.sql("SELECT 1 FROM profiles WHERE user_id = 'u3'").length, 0, "unsaved hitter not paid");
  assert.equal((await bossOf(r)).openedAt, 0, "closed");
  const result = bossPushes(live)
    .filter((m) => m.result)
    .at(-1).result;
  assert.equal(result.won, false);
  assert.equal(result.pay, 3);
  assert.deepEqual([...result.paid], ["u1"]);
  // Next boss: nobody hits -> it leaves bored and pays nobody.
  t.mock.timers.tick(61_000);
  randomSource = LCG(77);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  const second = await bossOf(r);
  const saved = dollarsIn(r, "u1");
  t.mock.timers.tick(second.closesAt - Date.now() + 1);
  await r.alarm();
  // !: a line was just sent, or this test should fail
  assert.equal(tw.sent.at(-1)!.message, `Nobody hit ${second.name} and it left bored.`);
  assert.equal(dollarsIn(r, "u1"), saved, "bored pays nobody");
});

test("boss and loot drops exclude each other; !drop during a boss is refused", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOTH }, "alice");
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  await r.devLive(true);
  assert.equal(await r.line("m1", "modmia", "!drop", { mod: true }), "");
  assert.ok(lootOpenAt(r) > Date.now(), "the loot drop opened");
  assert.equal(
    await r.line("m2", "modbo", "!boss", { mod: true }),
    "A loot drop is still going. Try !boss again once it flies away.",
  );
  assert.equal((await bossOf(r))?.openedAt ?? 0, 0, "no boss during a loot drop");
  t.mock.timers.tick(61_000);
  await r.alarm();
  assert.equal(lootOpenAt(r), 0, "the loot drop closed");
  assert.equal(await r.line("m2", "modbo", "!boss", { mod: true }), "", "a boss can open after the drop");
  const boss = await bossOf(r);
  assert.ok(boss.openedAt > 0);
  assert.equal(
    await r.line("m1", "modmia", "!drop", { mod: true }),
    "A boss is on stream. Try !drop again once it is gone.",
  );
  assert.equal(lootOpenAt(r), 0, "no loot drop during a boss");
});

test("an automatic loot drop due during a boss waits and opens after it", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOTH }, "alice");
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  await r.say("u1", "alice", "!ranks");
  await r.devLive(true);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  const boss = await bossOf(r);
  r.sql("UPDATE loot_drop SET next_at = ? WHERE id = 1", start + 30_000);
  t.mock.timers.tick(30_000);
  await r.alarm();
  assert.equal(lootOpenAt(r), 0, "no loot drop opens during the boss");
  assert.equal(
    tw.sent.filter((m) => m.message.startsWith("A loot drop appeared!")).length,
    0,
    "no automatic open line during the boss",
  );
  t.mock.timers.tick(boss.closesAt - Date.now() + 1);
  await r.alarm();
  assert.equal((await bossOf(r)).openedAt, 0, "the boss ended");
  t.mock.timers.tick(30_000);
  await r.alarm();
  assert.ok(lootOpenAt(r) > Date.now(), "the automatic drop opens after the boss");
  assert.equal(
    tw.sent.filter((m) => m.message.startsWith("A loot drop appeared!")).length,
    1,
    "one automatic drop line",
  );
});

test("a channel opens at most 5 bosses per UTC day; the 6th is refused", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const randomSource = LCG(4242);
  t.mock.method(Math, "random", () => randomSource());
  await r.devLive(true);
  for (let i = 1; i <= 5; i++) {
    assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "", `boss ${i} opens`);
    const boss = await bossOf(r);
    assert.ok(boss.openedAt > 0, `boss ${i} is open`);
    t.mock.timers.tick(boss.closesAt - Date.now() + 1);
    await r.alarm();
    assert.equal((await bossOf(r)).openedAt, 0, `boss ${i} ended`);
    t.mock.timers.tick(61_000);
  }
  assert.equal(
    await r.line("m1", "modmia", "!boss", { mod: true }),
    "That was the 5th boss today. The next one can come after 00:00 UTC.",
  );
  assert.equal((await bossOf(r)).openedAt, 0, "no 6th boss");
});

test("boss config: defaults, valid patches and range rejections", async () => {
  const r = room({ ...BOSS });
  await r.saveAll("alice");
  const defaults = r.state().config;
  assert.equal(defaults.bossSec, 90);
  assert.equal(defaults.bossWinDollars, 10);
  assert.equal(defaults.bossLossDollars, 3);
  const cfg = (patch: Record<string, unknown>) => r.admin("config", { patch }, OWNER);
  for (const v of [30, 300]) assert.equal((await cfg({ bossSec: v })).body.ok, true, "bossSec " + v);
  for (const v of [29, 301])
    assert.equal((await cfg({ bossSec: v })).body.reason, "invalid_config_bossSec", "bossSec " + v);
  for (const key of ["bossWinDollars", "bossLossDollars"]) {
    for (const v of [0, 500]) assert.equal((await cfg({ [key]: v })).body.ok, true, key + " " + v);
    for (const v of [-1, 501])
      assert.equal((await cfg({ [key]: v })).body.reason, "invalid_config_" + key, key + " " + v);
  }
});

test("silent cancels: bot off, rank reset and chat disconnect close the boss with $0 and no result", async (t) => {
  const tw = fakeTwitch(t);
  const triggers: [string, (r: BotRoom) => Promise<unknown>][] = [
    ["botEnabled=false", (r) => r.admin("config", { patch: { botEnabled: false } }, OWNER)],
    ["!fray off", (r) => r.line("m1", "modmia", "!fray off", { mod: true })],
    ["resetAllRanks", (r) => r.admin("resetAllRanks")],
    ["chat_disconnected", (r) => r.disconnect()],
  ];
  for (const [name, trigger] of triggers) {
    tw.sent.length = 0;
    const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
    const live = r.live();
    await r.devLive(true);
    assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "", name + ": opens");
    const boss = await bossOf(r);
    assert.ok(boss?.openedAt > 0, name + ": open");
    assert.equal(await r.line("u1", "alice", "!hit"), "", name + ": hit counted");
    const before = dollarsIn(r, "u1");
    const sentBefore = tw.sent.length;
    await trigger(r);
    const closed = await bossOf(r);
    assert.ok(closed, name + ": state has boss");
    assert.equal(closed.openedAt, 0, name + ": closed");
    assert.equal(closed.closesAt, 0, name + ": closed");
    const push = bossPushes(live).at(-1);
    assert.ok(push, name + ": a closed push");
    assert.equal(push.openedAt, 0, name + ": closed push openedAt");
    assert.equal(push.closesAt, 0, name + ": closed push closesAt");
    assert.equal("result" in push, false, name + ": no result");
    assert.equal("hit" in push, false, name + ": no hit on close");
    assert.equal(dollarsIn(r, "u1"), before, name + ": $0 pay");
    assert.equal(tw.sent.length, sentBefore, name + ": silent, no ending line");
  }
  // With the bot off neither command runs.
  const off = await botRoom({ ...tw.env, ...BOSS }, "alice");
  await off.devLive(true);
  assert.equal((await off.admin("config", { patch: { botEnabled: false } }, OWNER)).body.ok, true);
  assert.equal(await off.line("m1", "modmia", "!boss", { mod: true }), "");
  assert.equal((await bossOf(off))?.openedAt ?? 0, 0, "no boss with the bot off");
  assert.equal(await off.line("u1", "alice", "!hit"), "");
});

test("going offline or turning PixFray off during a boss closes it cleanly and pays at most once", async (t) => {
  const tw = fakeTwitch(t);
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const randomSource = LCG(31);
  t.mock.method(Math, "random", () => randomSource());
  const cases: [string, (r: BotRoom) => Promise<unknown>][] = [
    ["offline", (r) => r.devLive(false)],
    ["PixFray off", (r) => r.admin("config", { patch: { enabled: false } }, OWNER)],
  ];
  for (const [name, turnOff] of cases) {
    const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
    await r.devLive(true);
    assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "", name + ": opens");
    const boss = await bossOf(r);
    assert.ok(boss.openedAt > 0, name + ": open");
    assert.equal(await r.line("u1", "alice", "!hit"), "");
    const before = dollarsIn(r, "u1");
    await turnOff(r);
    t.mock.timers.tick(boss.closesAt - Date.now() + 1);
    await r.alarm();
    const closed = await bossOf(r);
    assert.equal(closed.openedAt, 0, name + ": not stuck open");
    const paid = dollarsIn(r, "u1") - before;
    assert.ok(paid === 0 || paid === 3, name + ": paid nothing or one timeout pay, got " + paid);
    await r.alarm();
    assert.equal(dollarsIn(r, "u1") - before, paid, name + ": no double pay");
  }
});

test("a boss whose ending line Twitch refused holds the next !boss until the line goes out", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  await r.devLive(true);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  const boss = await bossOf(r);
  tw.down = true;
  t.mock.timers.tick(boss.closesAt - Date.now() + 1);
  await r.alarm();
  assert.equal((await bossOf(r)).openedAt, 0, "the fight ended");
  assert.equal(
    await r.line("m1", "modmia", "!boss", { mod: true }),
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
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "", "then the next boss can open");
});

test("botCompact: short open and timeout lines", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice", "bob");
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  let randomSource = LCG(11);
  t.mock.method(Math, "random", () => randomSource());
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  await r.devLive(true);
  assert.equal((await r.admin("config", { patch: { botCompact: true } }, OWNER)).body.ok, true);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  const boss = await bossOf(r);
  // !: a line was just sent, or this test should fail
  assert.equal(tw.sent.at(-1)!.message, `${boss.name} is here. Type !hit (90 s)`);
  randomSource = () => 0;
  assert.equal(await r.line("u1", "alice", "!hit"), "");
  assert.equal(await r.line("u2", "bob", "!hit"), "");
  t.mock.timers.tick(boss.closesAt - Date.now() + 1);
  await r.alarm();
  // !: a line was just sent, or this test should fail
  assert.equal(tw.sent.at(-1)!.message, `${boss.name} got away. 2 fought, top @alice (10). 3 PixFray dollars each.`);
});

test("fake chat: a mod's !boss opens and !hit counts, like the bot path", async (t) => {
  const tw = fakeTwitch(t);
  const r = newBotRoom({ ...DEV, ...tw.env, ...BOSS });
  await r.saveAll("alice");
  await r.devLive(true, "s1");
  const opened = (await r.devChat("m1", "modmia", "!boss", { mod: true })).body;
  assert.match(opened.reply, /is on stream\. Everyone type !hit/);
  const boss = await bossOf(r);
  assert.ok(boss.openedAt > 0, "the boss opened from fake chat");
  const hit = (await r.devChat("u1", "alice", "!hit")).body;
  assert.equal(hit.reply, "", "no reply to !hit in fake chat");
  assert.ok((await bossOf(r)).hp < boss.hp, "the hit counted");
});

test("cosmetics and shop: Boss Slayer is a boss-only title, never sold or rolled by loot", async (t) => {
  const slayer = COSMETICS.title.find((x) => x.id === "slayer");
  assert.ok(slayer, "Boss Slayer is in COSMETICS.title");
  assert.equal(slayer.label, "Boss Slayer");
  assert.equal(slayer.boss, true);
  assert.match(read("src/served/cosmetics.ts"), /\bslayer:\s*"Boss Slayer"/);
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
  const shop = (await r.call("/shop")).body;
  const item = shop.items.title.find((x: Loose) => x.id === "slayer");
  assert.ok(item, "the shop lists Boss Slayer");
  assert.equal(item.label, "Boss Slayer");
  assert.equal(item.price, null);
  assert.equal(item.boss, true);
  await r.admin("giftDollars", { username: "alice", amount: 500 });
  const refused = await r.shop("u1", "title", "slayer");
  assert.deepEqual([refused.status, refused.body.error], [400, "boss_only"]);
  const prices = {
    lootOwnedCommon: 25,
    lootOwnedRare: 50,
    recolorPrice: 20,
    petColorPrice: 20,
    accessoryPrice: 25,
    trailPrice: 40,
    effectPrice: 50,
    tauntPrice: 10,
    titlePrice: 15,
  };
  const owned: Record<string, string[]> = {};
  for (const [kind, items] of Object.entries(COSMETICS))
    owned[kind] = items.filter((x) => x.id !== "slayer").map((x) => x.id);
  for (let n = 0; n < 10000; n++) {
    const value = (n + 0.5) / 10000;
    const rolled = rollLoot(() => value, owned, prices);
    if (rolled.outcome === "cosmetic")
      assert.equal(rolled.kind === "title" && rolled.id === "slayer", false, "slayer rolled at " + n);
  }
});

test("parsers accept the boss shop item, bossOn and the boss snapshot state", () => {
  const config = defaultConfig();
  const boss = {
    openedAt: 1000,
    closesAt: 91_000,
    bossId: "golem",
    name: "Golem",
    hp: 210,
    maxHp: 210,
  };
  const shop = parseShop({
    pets: [],
    items: {
      title: [{ id: "slayer", label: "Boss Slayer", price: null, boss: true }],
    },
  });
  assert.equal(shop.ok, true, "parseShop accepts a boss item");
  assert.match(JSON.stringify(shop.value), /"boss":true/);
  assert.equal(
    parseShop({
      pets: [],
      items: {
        title: [{ id: "slayer", label: "Boss Slayer", price: null, boss: "yes" }],
      },
    }).ok,
    false,
    "parseShop rejects a non-boolean boss flag",
  );
  const admin = parseAdmin({
    revision: 1,
    configVersion: 1,
    config,
    players: [],
    duels: [],
    bossOn: true,
  });
  assert.equal(admin.ok, true, "parseAdmin accepts bossOn");
  assert.match(JSON.stringify(admin.value), /"bossOn":true/);
  assert.equal(
    parseAdmin({
      revision: 1,
      configVersion: 1,
      config,
      players: [],
      duels: [],
      bossOn: "yes",
    }).ok,
    false,
    "parseAdmin rejects a non-boolean bossOn flag",
  );
  const adminSnap = parseAdminSnapshot({
    type: "snapshot",
    revision: 1,
    configVersion: 1,
    config,
    players: [],
    duels: [],
    bossOn: true,
    boss,
  });
  assert.equal(adminSnap.ok, true, "the admin snapshot accepts bossOn and boss");
  assert.match(JSON.stringify(adminSnap.value), /"bossOn":true/);
  assert.match(JSON.stringify(adminSnap.value), /"bossId":"golem"/);
  const snap = parseArenaSnapshot({
    revision: 1,
    paused: false,
    chat: { connected: true },
    config: { maxHp: 100 },
    players: [],
    duels: [],
    events: [],
    boss,
  });
  assert.equal(snap.ok, true, "the overlay snapshot accepts boss state");
  assert.match(JSON.stringify(snap.value), /"bossId":"golem"/);
});

test("mod page and shop UI wire the Chat boss group and Boss Slayer tags", () => {
  const rules = read("src/admin/rules.ts");
  for (const text of [
    "Chat boss",
    "bossSec",
    "Boss fight lasts",
    "bossWinDollars",
    "Each hitter gets when chat wins",
    "bossLossDollars",
    "Each hitter gets when it gets away",
    "a.bossOn",
  ])
    assert.ok(rules.includes(text), "src/admin/rules.ts: " + text);
  const state = read("src/dashboard/state.ts");
  assert.match(state, /boss_only:\s*"only the top hitter on a beaten boss gets that one\."/);
  const shop = read("src/dashboard/shop.ts");
  assert.ok(shop.includes("Won from a boss"), "shop tile tag");
});

test("docs, DESIGN.md section 6 and the changes fragment cover the chat boss", () => {
  const fragment = read("changes/chat-boss.md");
  const front = /^---\n([\s\S]*?)\n---/.exec(fragment)?.[1] ?? "";
  assert.match(front, /^bump: minor$/m);
  assert.match(front, /^page: Chat boss$/m);
  assert.ok(fragment.replace(/^---\n[\s\S]*?\n---\n/, "").trim().length > 0, "the fragment has a body");
  const design = read("DESIGN.md");
  const section = design.slice(design.indexOf("## 6. Overlay"), design.indexOf("## 7."));
  assert.match(section, /chat boss/i);
  assert.match(section, /!hit/);
  const duels = read("docs/DUELS.md");
  assert.match(duels, /!boss/);
  assert.match(duels, /!hit/);
  assert.match(duels, /Boss Slayer/);
  const contracts = read("docs/CONTRACTS.md");
  assert.match(contracts, /BOSS_CHANNELS/);
  assert.match(contracts, /!hit/);
  const setup = read("docs/STREAMER_SETUP.md");
  assert.match(setup, /!boss|chat boss/i);
  const pages = read("docs/PAGES.md");
  assert.match(pages, /boss=1/);
  const devtools = read("docs/DEVTOOLS.md");
  assert.match(devtools, /!hit/);
  const readme = read("README.md");
  assert.match(readme, /!boss/);
  assert.match(readme, /!hit/);
});
