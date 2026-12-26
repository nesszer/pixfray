import test from "node:test";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { access, seal } from "../server/auth.ts";
import type { TwitchUser } from "../server/auth.ts";
import { asEnv, type Loose } from "./fakes.ts";
import { SECRETS, memoryAuth } from "./worker-fakes.ts";

const CHANNEL = "nesszerra";
const VIEWER: TwitchUser = { id: "2", login: "viewer", displayName: "Viewer" };
const MINUTE = 60000;

// A clock the test moves by hand, and a Helix stand-in that takes delayMs per answer and reports the moderators it is told.
async function fixture(t: TestContext) {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const entries = new Map<string, Loose>(),
    expires = new Map<string, number>();
  const env = asEnv({ ...SECRETS, AUTH: memoryAuth(entries, expires) });
  entries.set(
    "broadcaster:" + CHANNEL,
    await seal(env, { access_token: "a", refresh_token: "r", userId: "1", validatedAt: now }),
  );
  const twitch: { asked: number; mods: string[]; delayMs: number; fail: boolean } = {
    asked: 0,
    mods: [],
    delayMs: 0,
    fail: false,
  };
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    if (!String(url).includes("/helix/moderation/moderators")) throw new Error("unexpected fetch " + url);
    twitch.asked++;
    now += twitch.delayMs;
    if (twitch.fail) return new Response("busy", { status: 503 });
    return Response.json({ data: twitch.mods.map((user_id) => ({ user_id })) });
  });
  const check = async () => (await access(env, VIEWER, CHANNEL)).canManage;
  return { entries, expires, twitch, check, clock: () => now, move: (ms: number) => (now += ms) };
}
const key = "mod:" + CHANNEL + ":" + VIEWER.id;

test("a slow Twitch answer is kept only until a minute after the question", async (t) => {
  const f = await fixture(t);
  f.twitch.mods = [VIEWER.id];
  f.twitch.delayMs = 30000;
  const asked = f.clock();
  assert.equal(await f.check(), true);
  assert.equal(f.entries.get(key), true);
  assert.equal(f.expires.get(key), asked + MINUTE, "the minute starts when Twitch was asked");
  f.twitch.delayMs = 0;
  f.move(MINUTE - 1 - 30000);
  assert.equal(await f.check(), true);
  assert.equal(f.twitch.asked, 1, "still inside the minute: no second Twitch call");
  f.move(1);
  assert.equal(await f.check(), true);
  assert.equal(f.twitch.asked, 2, "the minute is over: Twitch is asked again");
});

test("an answer slower than a minute is used for that one request and not kept", async (t) => {
  const f = await fixture(t);
  f.twitch.mods = [VIEWER.id];
  f.twitch.delayMs = MINUTE + 1000;
  assert.equal(await f.check(), true, "the answer is still used");
  assert.equal(f.entries.has(key), false, "nothing is saved");
  f.twitch.delayMs = 0;
  assert.equal(await f.check(), true);
  assert.equal(f.twitch.asked, 2, "the next request asks Twitch again");
});

test("a fast Twitch answer is kept for the same minute, with one Twitch call for repeat loads", async (t) => {
  const f = await fixture(t);
  f.twitch.mods = [VIEWER.id];
  const asked = f.clock();
  for (let i = 0; i < 3; i++) assert.equal(await f.check(), true);
  assert.equal(f.twitch.asked, 1);
  assert.equal(f.expires.get(key), asked + MINUTE);
});

test("two checks at once each get their answer, and nothing is saved past a minute from the question", async (t) => {
  const f = await fixture(t);
  f.twitch.mods = [VIEWER.id];
  f.twitch.delayMs = 30000;
  const asked = f.clock();
  assert.deepEqual(await Promise.all([f.check(), f.check()]), [true, true]);
  assert.equal(f.twitch.asked, 2);
  assert.ok(
    (f.expires.get(key) ?? Infinity) <= asked + 30000 + MINUTE,
    "no expiry later than a minute after the answer",
  );
});

test("a moderator demoted during a slow check is refused once the minute from the question is over", async (t) => {
  const f = await fixture(t);
  f.twitch.mods = [VIEWER.id];
  f.twitch.delayMs = 30000;
  assert.equal(await f.check(), true);
  f.twitch.mods = [];
  f.twitch.delayMs = 0;
  f.move(15000);
  assert.equal(await f.check(), true, "the cached answer lasts until the minute from the question");
  f.move(15000);
  assert.equal(await f.check(), false, "after the minute the demotion is seen");
});

test("a Twitch failure still refuses the check and saves nothing", async (t) => {
  const f = await fixture(t);
  f.twitch.fail = true;
  await assert.rejects(f.check(), /Current moderator role cannot be verified/);
  assert.equal(f.entries.has(key), false);
});
