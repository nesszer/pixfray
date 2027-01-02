// ChannelRoom tests: bosses that come by themselves (server/room-boss.ts bossAutoDue, postBossAuto), run through the
// room's real alarm. Run with: node --import ./tests/register.ts --test tests/boss-auto.test.ts
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { shortWaits } from "./short-waits.ts";
import { type Extra, LOOT, OWNER, botRoom, fakeTwitch, type TestRoom } from "./channel-room.ts";
import type { Loose } from "./fakes.ts";

shortWaits();

const MIN = 60_000;
const BOSS = { BOSS_CHANNELS: '["nesszerra"]' };
const OPENED = /is on stream\. Type !hit once/;
const LOOT_LINE = /^A loot drop appeared!/;
const autoAt = (r: TestRoom) => Number(r.sql("SELECT auto_at FROM boss_fight WHERE id = 1")[0]?.auto_at);
const boss = (r: TestRoom) => r.sql("SELECT opened_at, closes_at, day_count FROM boss_fight WHERE id = 1")[0]!; // the constructor inserts the row
const open = (r: TestRoom) => Number(boss(r).closes_at) > 0;

// Runs every alarm due in the span, each at its own time.
async function run(t: TestContext, r: TestRoom, span: number): Promise<number> {
  const end = Date.now() + span;
  let wakes = 0;
  for (;;) {
    const at = r.ctx.storage.alarm;
    if (at === null || at > end) break;
    assert.ok(++wakes < 2000 && at > Date.now(), "the alarm moves forward");
    t.mock.timers.setTime(at);
    await r.alarm();
    await Promise.all(r.ctx.waited);
  }
  t.mock.timers.setTime(end);
  return wakes;
}
type Show = { viewers: number | undefined } | null;
// A live room that asks (fake) Twitch whether it's live and how many watch; `show.now` is Twitch's answer.
async function setup(t: TestContext, { env = {}, live = { viewers: 3 } }: { env?: Extra; live?: Show } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 26, 8) });
  const tw = fakeTwitch(t);
  const show = { now: live };
  const sendChat = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).includes("/helix/streams?user_login=nesszerra")) return sendChat(input, init);
    const stream = { id: "s1", type: "live", started_at: "2026-12-26T07:00:00Z", viewer_count: show.now?.viewers };
    return Response.json({ data: show.now ? [stream] : [] });
  });
  const r = await botRoom({ ...tw.env, ...BOSS, ...env }, "alice");
  await r.line("u1", "alice", "!fray"); // the room learns its bot account from a first command
  tw.sent.length = 0;
  const opens = () => tw.sent.filter((m: Loose) => OPENED.test(String(m.message))).length;
  return { r, tw, show, opens };
}
// On past the moment the boss is due.
async function toDue(t: TestContext, r: TestRoom) {
  const at = autoAt(r);
  await run(t, r, at - Date.now() + 1000);
  return at;
}

test("a boss comes by itself once with 3 people watching, then waits a whole new interval", async (t) => {
  const { r, opens } = await setup(t);
  const wait = autoAt(r) - Date.now();
  assert.ok(wait >= 45 * MIN - 1000 && wait <= 60 * MIN, "first wait " + wait);
  const due = await toDue(t, r);
  assert.equal(opens(), 1, "one open line");
  assert.ok(open(r));
  assert.equal(boss(r).day_count, 1, "it counts toward the day's 5");
  assert.ok(Number(boss(r).opened_at) >= due);
  assert.ok(autoAt(r) - Date.now() >= 44 * MIN, "the next one is an interval away");
  await run(t, r, 3 * MIN);
  assert.equal(open(r), false, "it leaves on time");
  assert.equal(opens(), 1);
});

test("with 2 watching the boss holds off, then comes within 5 minutes of a 3rd; an unknown count doesn't hold it", async (t) => {
  const { r, show, opens } = await setup(t, { live: { viewers: 2 } });
  await toDue(t, r);
  await run(t, r, 20 * MIN);
  assert.equal(opens(), 0, "2 people are too few");
  show.now = { viewers: 3 };
  await run(t, r, 5 * MIN);
  assert.equal(opens(), 1);
  show.now = { viewers: undefined };
  await run(t, r, 2 * MIN);
  await toDue(t, r);
  assert.equal(opens(), 2);
});

test("offline: no boss, and the parked room wakes only for its hourly check", async (t) => {
  const { r, show, opens } = await setup(t, { live: null });
  await toDue(t, r);
  assert.equal(opens(), 0);
  const wakes = await run(t, r, 12 * 60 * MIN);
  assert.ok(wakes <= 14, "wakes in 12 quiet hours: " + wakes);
  show.now = { viewers: 40 };
  await run(t, r, 2 * MIN);
  await r.line("u1", "alice", "!fray");
  await Promise.all(r.ctx.waited);
  assert.ok(autoAt(r) - Date.now() >= 45 * MIN - 1000, "going live starts a fresh wait, not a boss at once");
  await toDue(t, r);
  assert.equal(opens(), 1);
});

test("the switch, the bot being off and a channel without bosses each stop it; turning it on starts a fresh wait", async (t) => {
  const { r, opens } = await setup(t);
  const set = async (patch: Loose) => assert.equal((await r.admin("config", { patch }, OWNER)).body.ok, true);
  for (const [off, on] of [
    [{ bossAuto: false }, { bossAuto: true }],
    [{ botEnabled: false }, { botEnabled: true }],
    [{ enabled: false }, { enabled: true }],
  ] as const) {
    await set(off);
    assert.equal(autoAt(r), 0, JSON.stringify(off));
    await run(t, r, 90 * MIN);
    assert.equal(opens(), 0, JSON.stringify(off));
    await set(on);
    assert.ok(autoAt(r) - Date.now() >= 45 * MIN - 1000, JSON.stringify(on));
  }
  assert.equal((await r.admin("config", { patch: { bossAuto: "yes" } }, OWNER)).body.reason, "invalid_config_bossAuto");
});

test("!boss says duels are paused instead of opening a fight nobody can join", async (t) => {
  const { r, opens } = await setup(t);
  await r.admin("config", { patch: { enabled: false } }, OWNER);
  await r.line("m1", "modmia", "!boss", { mod: true });
  assert.equal(open(r), false);
  assert.equal(opens(), 0);
  await r.admin("config", { patch: { enabled: true } }, OWNER);
  await r.line("m1", "modmia", "!boss", { mod: true });
  assert.equal(opens(), 1);
});

test("a channel that doesn't run bosses never sets the timer", async (t) => {
  const { r, opens } = await setup(t, { env: { BOSS_CHANNELS: '["someoneelse"]' } });
  await run(t, r, 2 * 60 * MIN);
  assert.equal(autoAt(r), 0);
  assert.equal(opens(), 0);
});

test("!boss still works with the switch off, and with it on a !boss restarts the automatic wait", async (t) => {
  const { r, opens } = await setup(t);
  await run(t, r, 40 * MIN);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  assert.equal(opens(), 1);
  assert.ok(autoAt(r) - Date.now() >= 45 * MIN - 1000, "no second boss right after");
  await run(t, r, 5 * MIN);
  await r.admin("config", { patch: { bossAuto: false } }, OWNER);
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  assert.equal(opens(), 2);
});

test("a boss due during a loot drop comes shortly after the drop, never with it", async (t) => {
  const { r, tw, opens } = await setup(t, { env: LOOT });
  await r.admin("config", { patch: { lootEveryMin: 0 } }, OWNER);
  const at = autoAt(r);
  await run(t, r, at - Date.now() - 30_000);
  assert.equal(await r.line("m1", "modmia", "!drop", { mod: true }), "");
  await run(t, r, 35_000);
  assert.equal(opens(), 0, "the drop is still open");
  await run(t, r, 2 * MIN);
  assert.equal(opens(), 1, "then the boss");
  assert.equal(tw.sent.filter((m: Loose) => LOOT_LINE.test(String(m.message))).length, 1);
});

test("automatic bosses stop at 5 a day and start again the next day", async (t) => {
  const { r, opens } = await setup(t);
  await run(t, r, Date.UTC(2026, 11, 26, 23, 50) - Date.now());
  assert.equal(opens(), 5);
  await run(t, r, Date.UTC(2026, 11, 27, 2) - Date.now());
  assert.ok(opens() > 5, "a new UTC day");
});
