// The chat boss never pays once the channel is off, and a failed live lookup never costs anyone their pay.
// Run with: node --import ./tests/register.ts --test tests/boss-offline.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { shortWaits } from "./short-waits.ts";
import { OWNER, botRoom, fakeTwitch, newBotRoom, type TestRoom } from "./channel-room.ts";
import type { Loose } from "./fakes.ts";

shortWaits();

const BOSS = { BOSS_CHANNELS: '["nesszerra"]' };
const dollars = (r: TestRoom, id: string): number =>
  Number(r.sql("SELECT dollars FROM profiles WHERE user_id = ?", id)[0]?.dollars ?? -1);
const bossOf = async (r: TestRoom): Promise<Loose> => (await r.call("/state")).body.boss;

for (const off of ["offline", "PixFray off"] as const) {
  test(`boss: ${off} mid-fight, a joining !hit closes the fight unpaid`, async (t) => {
    const tw = fakeTwitch(t);
    const r = await botRoom({ ...tw.env, ...BOSS }, "alice");
    t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 26, 12) });
    t.mock.method(Math, "random", () => 0);
    r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
    await r.devLive(true);
    assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
    r.sql("UPDATE boss_fight SET hp = 1 WHERE id = 1");
    if (off === "offline") await r.devLive(false);
    else assert.equal((await r.admin("config", { patch: { enabled: false } }, OWNER)).body.ok, true);
    const linesBefore = tw.sent.length;
    assert.equal(await r.line("u1", "alice", "!hit"), "");
    const paid = dollars(r, "u1");
    const linesAfter = tw.sent.length;
    assert.equal(paid, 0, `${off}: a fight closed while off must pay nothing, paid ${paid}`);
    assert.equal(linesAfter, linesBefore, `${off}: must close silently, sent ${linesAfter - linesBefore} line(s)`);
    assert.equal((await bossOf(r)).openedAt, 0, `${off}: boss must be closed`);
  });
}

test("boss: a failed Twitch live lookup at the time-out still pays", async (t) => {
  const tw = fakeTwitch(t);
  const sendChat = globalThis.fetch;
  let streamsDown = false;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/helix/streams?user_login=nesszerra")) {
      if (streamsDown) return new Response("bad gateway", { status: 503 });
      return Response.json({
        data: [{ id: "s1", type: "live", started_at: "2026-12-26T11:00:00Z", viewer_count: 3 }],
      });
    }
    return sendChat(input, init);
  });
  const start = Date.UTC(2026, 11, 26, 12);
  t.mock.timers.enable({ apis: ["Date"], now: start });
  t.mock.method(Math, "random", () => 0.5);
  // No DEV_TOOLS_TOKEN: currentStream asks (fake) Twitch.
  const r = newBotRoom({ ...tw.env, ...BOSS });
  await r.save("u1", "alice");
  await r.connectChat("sub-bot");
  r.lookupAccount = async () => Date.now() - 400 * 86_400_000;
  assert.equal(await r.line("m1", "modmia", "!boss", { mod: true }), "");
  const boss = await bossOf(r);
  assert.ok(boss.openedAt > 0, "boss opened while Twitch said live");
  assert.equal(await r.line("u1", "alice", "!hit"), "");
  // Past the 60 s live cache, at the fight's timeout, Twitch fails its live lookup.
  t.mock.timers.tick(boss.closesAt - Date.now() + 1);
  streamsDown = true;
  await r.alarm();
  assert.equal((await bossOf(r)).openedAt, 0, "the fight closed");
  assert.equal(dollars(r, "u1"), 3, "the time-out pay");
});
