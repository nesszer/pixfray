import test from "node:test";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { BUILTIN_IDS, access, seal, unseal } from "../server/auth.ts";
import type { TwitchUser } from "../server/auth.ts";
import { asEnv, must, type Loose } from "./fakes.ts";
import { SECRETS, memoryAuth } from "./worker-fakes.ts";

const CHANNEL = "nesszerra";
const VIEWER: TwitchUser = { id: "2", login: "viewer", displayName: "Viewer" };
const MINUTE = 60000;

// A clock the test moves by hand, and a Helix stand-in that takes delayMs per answer and reports the moderators it is told.
async function fixture(
  t: TestContext,
  opts: { validatedAgoMs?: number; scopes?: string[]; expired?: boolean; refuseRenew?: boolean; ownerId?: string } = {},
) {
  let now = 1800000000000;
  t.mock.method(Date, "now", () => now);
  const entries = new Map<string, Loose>(),
    expires = new Map<string, number>();
  const env = asEnv({ ...SECRETS, AUTH: memoryAuth(entries, expires) });
  if (opts.ownerId) entries.set("owner:" + CHANNEL, { id: opts.ownerId });
  entries.set(
    "broadcaster:" + CHANNEL,
    await seal(env, {
      access_token: "a",
      refresh_token: "r",
      userId: "1",
      validatedAt: now - (opts.validatedAgoMs ?? 0),
      scopes: opts.scopes ?? ["moderation:read"],
    }),
  );
  const twitch: {
    asked: number;
    mods: string[];
    delayMs: number;
    fail: boolean;
    validate: number;
    token: number;
    expired: boolean;
    refuseRenew: boolean;
  } = {
    asked: 0,
    mods: [],
    delayMs: 0,
    fail: false,
    validate: 0,
    token: 0,
    expired: !!opts.expired,
    refuseRenew: !!opts.refuseRenew,
  };
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    const u = String(url);
    if (u === "https://id.twitch.tv/oauth2/token") {
      twitch.token++;
      if (twitch.refuseRenew) return Response.json({ message: "Invalid refresh token" }, { status: 400 });
      twitch.expired = false;
      return Response.json({ access_token: "a2", refresh_token: "r2", scope: opts.scopes ?? ["moderation:read"] });
    }
    if (u === "https://id.twitch.tv/oauth2/validate") {
      twitch.validate++;
      if (twitch.expired) return new Response("expired", { status: 401 });
      return Response.json({
        client_id: SECRETS.TWITCH_CLIENT_ID,
        user_id: "1",
        scopes: opts.scopes ?? ["moderation:read"],
      });
    }
    if (!u.includes("/helix/moderation/moderators")) throw new Error("unexpected fetch " + url);
    twitch.asked++;
    now += twitch.delayMs;
    if (twitch.fail) return new Response("busy", { status: 503 });
    if (twitch.expired) return new Response("expired", { status: 401 });
    return Response.json({ data: twitch.mods.map((user_id) => ({ user_id })) });
  });
  const check = async () => (await access(env, VIEWER, CHANNEL)).canManage;
  return { env, entries, expires, twitch, check, clock: () => now, move: (ms: number) => (now += ms) };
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

test("two checks at once share one Helix call, and nothing is saved past a minute from the question", async (t) => {
  const f = await fixture(t);
  f.twitch.mods = [VIEWER.id];
  f.twitch.delayMs = 30000;
  const asked = f.clock();
  assert.deepEqual(await Promise.all([f.check(), f.check()]), [true, true]);
  assert.equal(f.twitch.asked, 1, "concurrent checks for the same user share one lookup");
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

test("a stale token is validated beside the mod lookup and renewed once", async (t) => {
  const f = await fixture(t, { validatedAgoMs: 2 * 3600000, expired: true });
  f.twitch.mods = [VIEWER.id];
  assert.equal(await f.check(), true);
  assert.equal(f.twitch.validate, 2, "one validation, then one check with the renewed token");
  assert.equal(f.twitch.token, 1, "one renewal shared by the validation and the Helix retry");
  const stored = await unseal<{ access_token: string; refresh_token: string }>(
    f.env,
    must(f.entries.get("broadcaster:" + CHANNEL)),
  );
  assert.deepEqual([stored.access_token, stored.refresh_token], ["a2", "r2"]);
});

test("a mod whose token renewal Twitch refuses is refused as a reconnect error", async (t) => {
  const f = await fixture(t, { validatedAgoMs: 2 * 3600000, expired: true, refuseRenew: true });
  f.twitch.mods = [VIEWER.id];
  await assert.rejects(f.check(), /must reconnect Twitch/);
  const stored = await unseal<{ refresh_token: string }>(f.env, must(f.entries.get("broadcaster:" + CHANNEL)));
  assert.equal(stored.refresh_token, "r", "the old record stays");
});

test("a viewer who is not a moderator is refused, and a verdict on one channel is not used for another", async (t) => {
  const f = await fixture(t);
  assert.equal(await f.check(), false);
  assert.equal(f.entries.has(key), true, "the negative verdict is kept for a minute");
  f.twitch.mods = [VIEWER.id];
  const other = await access(f.env, VIEWER, "streamer_b");
  assert.deepEqual([other.canManage, other.reason], [false, "Broadcaster must connect moderator authorization"]);
  assert.equal(f.twitch.asked, 1, "the other channel has no broadcaster token to ask with");
});

test("owner, broadcaster and moderator roles are kept apart", async (t) => {
  const f = await fixture(t, { ownerId: "9" });
  const owner = await access(f.env, { id: "9", login: "nesszerra", displayName: "Owner" }, CHANNEL);
  assert.deepEqual(owner, { owner: true, moderator: false, canManage: true });
  const broadcaster = await access(
    f.env,
    { id: must(BUILTIN_IDS[CHANNEL]), login: CHANNEL, displayName: "Broadcaster" },
    CHANNEL,
  );
  assert.deepEqual(broadcaster, { owner: false, broadcaster: true, moderator: false, canManage: true });
  f.twitch.mods = [VIEWER.id];
  const mod = await access(f.env, VIEWER, CHANNEL);
  assert.deepEqual(mod, { owner: false, moderator: true, canManage: true, reason: "" });
  assert.equal(f.twitch.asked, 1, "the owner and broadcaster asked no Helix question");
});

test("signed-out access says to sign in and asks Twitch nothing", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await access(f.env, null, CHANNEL), {
    owner: false,
    moderator: false,
    canManage: false,
    reason: "Sign in with Twitch",
  });
  assert.deepEqual([f.twitch.asked, f.twitch.validate, f.twitch.token], [0, 0, 0]);
});
