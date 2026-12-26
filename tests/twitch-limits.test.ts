import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { access, record, seal } from "../server/auth.ts";
import type { TwitchUser } from "../server/auth.ts";
import { sendChatMessage } from "../server/eventsub.ts";
import { asEnv } from "./fakes.ts";
import { SECRETS, memoryAuth } from "./worker-fakes.ts";

// Twitch's Ratelimit-Reset is epoch seconds. The clock is fixed at NOW (in ms) so each header below gives an exact wait.
const NOW = 1800000000000;
const CHAT = "/helix/chat/messages";
const MODS = "/helix/moderation/moderators";
const BROADCASTER_ID = "9001";
const CANNOT_VERIFY = "Current moderator role cannot be verified";
const reset = (offsetSeconds: number) => String(NOW / 1000 + offsetSeconds);
const viewer = (i: number): TwitchUser => ({ id: String(100000 + i), login: "viewer" + i, displayName: "viewer" + i });

type Reply = { status: number; reset?: string | undefined; remaining?: string | undefined; mods?: string[] };

// Replies per Helix path, in order; the last one repeats. Returns the call log (token requests as "token").
function stubTwitch(t: TestContext, replies: Record<string, Reply[]>): string[] {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.host === "id.twitch.tv" && url.pathname === "/oauth2/validate") {
      calls.push("validate");
      return Response.json({
        client_id: "test-app",
        user_id: BROADCASTER_ID,
        login: "broadcaster",
        scopes: ["moderation:read"],
        expires_in: 5000,
      });
    }
    if (url.host === "id.twitch.tv") {
      calls.push("token");
      return Response.json({
        access_token: "tok-" + calls.length,
        expires_in: 5000,
        refresh_token: "br-renewed",
        scope: ["moderation:read"],
      });
    }
    calls.push(url.pathname);
    const queue = replies[url.pathname] ?? [];
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (!next) throw new Error("no reply for " + url.pathname);
    const headers = {
      ...(next.reset === undefined ? {} : { "Ratelimit-Reset": next.reset }),
      ...(next.remaining === undefined ? {} : { "Ratelimit-Remaining": next.remaining }),
    };
    const data = url.pathname === MODS ? (next.mods ?? []).map((user_id) => ({ user_id })) : [{ is_sent: true }];
    return new Response(JSON.stringify({ data }), { status: next.status, headers });
  });
  return calls;
}

// Date.now for this test only, moved by hand through the returned object.
function clock(t: TestContext, start = NOW) {
  const now = { ms: start };
  t.mock.method(Date, "now", () => now.ms);
  return now;
}

const LINE = { broadcasterId: "1", senderId: "9", message: "hello" };

// Sends one bot line while Twitch answers `replies`; counts the chat POSTs and the waits.
async function sendWith(t: TestContext, replies: Reply[]) {
  clock(t);
  const calls = stubTwitch(t, { [CHAT]: replies });
  const sleeps: number[] = [];
  const env = asEnv({ ...SECRETS, AUTH: memoryAuth() });
  const outcome = await sendChatMessage(env, {
    ...LINE,
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
  }).then(
    (sent) => ({ sent, error: null }),
    (error: unknown) => ({ sent: null, error }),
  );
  return { posts: calls.filter((c) => c === CHAT).length, sleeps, ...outcome };
}

const SPENT = { status: 429, remaining: "0" };

test("chat: with the budget spent, a reset more than 2 s away gives up after one POST with the usual 502", async (t) => {
  const r = await sendWith(t, [{ ...SPENT, reset: reset(30) }, { status: 200 }]);
  assert.equal(r.posts, 1);
  assert.deepEqual(r.sleeps, []);
  assert.ok(r.error instanceof Error && "status" in r.error);
  assert.equal(r.error.message, "Twitch send chat message failed (429)");
  assert.equal(r.error.status, 502);
});

test("chat: with the budget spent, a reset within 2 s is waited for", async (t) => {
  const r = await sendWith(t, [{ ...SPENT, reset: reset(2) }, { status: 200 }]);
  assert.equal(r.posts, 2);
  assert.deepEqual(r.sleeps, [2000]);
  assert.deepEqual(r.sent, { sent: true, reason: "" });
});

test("chat: with the budget spent, a missing, unreadable or past reset keeps the short waits", async (t) => {
  for (const value of [undefined, "soon", reset(-10)]) {
    const r = await sendWith(t, [{ ...SPENT, reset: value }, { status: 200 }]);
    assert.deepEqual([r.posts, r.sleeps], [2, [1100]]);
    t.mock.restoreAll();
  }
});

test("chat: the one-line-a-second 429 is still retried twice, whatever the reset says", async (t) => {
  for (const remaining of [undefined, "799"]) {
    const r = await sendWith(t, [
      { status: 429, remaining, reset: reset(60) },
      { status: 429, remaining, reset: reset(60) },
      { status: 200 },
    ]);
    assert.deepEqual([r.posts, r.sleeps], [3, [1100, 2200]]);
    assert.deepEqual(r.sent, { sent: true, reason: "" });
    t.mock.restoreAll();
  }
});

test("chat: three 429s make 3 POSTs, then fail with 502", async (t) => {
  const r = await sendWith(t, [{ status: 429 }]);
  assert.deepEqual([r.posts, r.sleeps], [3, [1100, 2200]]);
  assert.ok(r.error instanceof Error && "status" in r.error);
  assert.equal(r.error.message, "Twitch send chat message failed (429)");
  assert.equal(r.error.status, 502);
});

test("chat: a normal send makes one POST and no wait", async (t) => {
  const r = await sendWith(t, [{ status: 200 }]);
  assert.equal(r.posts, 1);
  assert.deepEqual(r.sleeps, []);
  assert.deepEqual(r.sent, { sent: true, reason: "" });
});

test("chat: a 401 renews the app token and retries once, as today", async (t) => {
  const r = await sendWith(t, [{ status: 401 }, { status: 200 }]);
  assert.equal(r.posts, 2);
  assert.deepEqual(r.sleeps, []);
  assert.deepEqual(r.sent, { sent: true, reason: "" });
});

// A broadcaster with a fresh token (validate() makes no call), recorded for each channel.
async function modEnv(channels: string[], extra: { OWNER_TWITCH_ID?: string } = {}) {
  const env = asEnv({ ...SECRETS, ...extra, AUTH: memoryAuth() });
  for (const channel of channels) {
    const sealed = await seal(env, {
      userId: BROADCASTER_ID,
      access_token: "bt-made-up",
      refresh_token: "br-made-up",
      scope: ["moderation:read"],
      validatedAt: Date.now(),
    });
    await record(env, "broadcaster:" + channel, sealed, Date.now() + 86400000);
    await record(
      env,
      "channel:" + channel,
      { id: BROADCASTER_ID, login: channel, enabledAt: 0 },
      Date.now() + 86400000,
    );
  }
  return env;
}

test("mod check: after a 429, later lookups on that channel throw without a Twitch call until the reset", async (t) => {
  clock(t);
  const calls = stubTwitch(t, { [MODS]: [{ status: 429, reset: reset(30) }] });
  const env = await modEnv(["block-until-reset"]);
  for (let i = 1; i <= 5; i++)
    await assert.rejects(access(env, viewer(i), "block-until-reset"), { message: CANNOT_VERIFY });
  assert.equal(calls.filter((c) => c === MODS).length, 1);
});

test("mod check: lookups run again once the reset time has passed", async (t) => {
  const now = clock(t);
  const calls = stubTwitch(t, { [MODS]: [{ status: 429, reset: reset(30) }, { status: 200 }] });
  const env = await modEnv(["block-reset-passed"]);
  await assert.rejects(access(env, viewer(1), "block-reset-passed"), { message: CANNOT_VERIFY });
  now.ms = NOW + 31000;
  assert.equal((await access(env, viewer(2), "block-reset-passed")).moderator, false);
  assert.equal(calls.filter((c) => c === MODS).length, 2);
});

test("mod check: a reset more than 60 s ahead blocks for 60 s only", async (t) => {
  const now = clock(t);
  const calls = stubTwitch(t, { [MODS]: [{ status: 429, reset: reset(600) }, { status: 200 }] });
  const env = await modEnv(["block-capped"]);
  await assert.rejects(access(env, viewer(1), "block-capped"), { message: CANNOT_VERIFY });
  now.ms = NOW + 59000;
  await assert.rejects(access(env, viewer(2), "block-capped"), { message: CANNOT_VERIFY });
  assert.equal(calls.filter((c) => c === MODS).length, 1);
  now.ms = NOW + 61000;
  assert.equal((await access(env, viewer(3), "block-capped")).moderator, false);
  assert.equal(calls.filter((c) => c === MODS).length, 2);
});

test("mod check: a 429 with no Ratelimit-Reset blocks for 5 s", async (t) => {
  const now = clock(t);
  const calls = stubTwitch(t, { [MODS]: [{ status: 429 }, { status: 200 }] });
  const env = await modEnv(["block-no-header"]);
  await assert.rejects(access(env, viewer(1), "block-no-header"), { message: CANNOT_VERIFY });
  now.ms = NOW + 4000;
  await assert.rejects(access(env, viewer(2), "block-no-header"), { message: CANNOT_VERIFY });
  assert.equal(calls.filter((c) => c === MODS).length, 1);
  now.ms = NOW + 6000;
  assert.equal((await access(env, viewer(3), "block-no-header")).moderator, false);
});

test("mod check: a Ratelimit-Reset that is not a number blocks for 5 s", async (t) => {
  const now = clock(t);
  const calls = stubTwitch(t, { [MODS]: [{ status: 429, reset: "soon" }, { status: 200 }] });
  const env = await modEnv(["block-garbage"]);
  await assert.rejects(access(env, viewer(1), "block-garbage"), { message: CANNOT_VERIFY });
  now.ms = NOW + 4000;
  await assert.rejects(access(env, viewer(2), "block-garbage"), { message: CANNOT_VERIFY });
  assert.equal(calls.filter((c) => c === MODS).length, 1);
  now.ms = NOW + 6000;
  assert.equal((await access(env, viewer(3), "block-garbage")).moderator, false);
});

test("mod check: a Ratelimit-Reset already in the past does not block", async (t) => {
  clock(t);
  const calls = stubTwitch(t, { [MODS]: [{ status: 429, reset: reset(-5) }, { status: 200 }] });
  const env = await modEnv(["block-past"]);
  await assert.rejects(access(env, viewer(1), "block-past"), { message: CANNOT_VERIFY });
  assert.equal((await access(env, viewer(2), "block-past")).moderator, false);
  assert.equal(calls.filter((c) => c === MODS).length, 2);
});

test("mod check: a block on one channel leaves other channels alone", async (t) => {
  clock(t);
  const calls = stubTwitch(t, { [MODS]: [{ status: 429, reset: reset(30) }, { status: 200 }] });
  const env = await modEnv(["block-a", "block-b"]);
  await assert.rejects(access(env, viewer(1), "block-a"), { message: CANNOT_VERIFY });
  await assert.rejects(access(env, viewer(2), "block-a"), { message: CANNOT_VERIFY });
  assert.equal((await access(env, viewer(3), "block-b")).moderator, false);
  assert.equal(calls.filter((c) => c === MODS).length, 2);
});

test("mod check: a 401 does not start a block, so the next lookup asks Twitch", async (t) => {
  clock(t);
  const calls = stubTwitch(t, { [MODS]: [{ status: 401 }, { status: 200 }] });
  const env = await modEnv(["block-401"]);
  assert.equal((await access(env, viewer(1), "block-401")).moderator, false);
  assert.equal((await access(env, viewer(2), "block-401")).moderator, false);
  assert.equal(calls.filter((c) => c === MODS).length, 3);
});

test("mod check: a cached moderator answer is still used during a block", async (t) => {
  clock(t);
  const calls = stubTwitch(t, { [MODS]: [{ status: 429, reset: reset(30) }] });
  const env = await modEnv(["block-cached"]);
  await record(env, "mod:block-cached:" + viewer(5).id, true, NOW + 60000);
  await assert.rejects(access(env, viewer(1), "block-cached"), { message: CANNOT_VERIFY });
  assert.equal((await access(env, viewer(5), "block-cached")).moderator, true);
  assert.equal(calls.filter((c) => c === MODS).length, 1);
});

test("mod check: the owner and the broadcaster need no lookup during a block", async (t) => {
  clock(t);
  const calls = stubTwitch(t, { [MODS]: [{ status: 429, reset: reset(30) }] });
  const env = await modEnv(["block-owner"], { OWNER_TWITCH_ID: "777" });
  await assert.rejects(access(env, viewer(1), "block-owner"), { message: CANNOT_VERIFY });
  const owner = await access(env, { id: "777", login: "owner", displayName: "owner" }, "block-owner");
  assert.equal(owner.canManage, true);
  const broadcaster = await access(
    env,
    { id: BROADCASTER_ID, login: "block-owner", displayName: "block-owner" },
    "block-owner",
  );
  assert.equal(broadcaster.canManage, true);
  assert.equal(calls.filter((c) => c === MODS).length, 1);
});

test("mod check: normal lookups make the same calls as today", async (t) => {
  clock(t);
  const calls = stubTwitch(t, { [MODS]: [{ status: 200, mods: [viewer(2).id] }] });
  const env = await modEnv(["normal-lookups"]);
  for (let i = 0; i < 5; i++) assert.equal((await access(env, viewer(1), "normal-lookups")).moderator, false);
  assert.equal((await access(env, viewer(2), "normal-lookups")).moderator, true);
  assert.equal((await access(env, viewer(3), "normal-lookups")).moderator, false);
  assert.equal(calls.filter((c) => c === MODS).length, 3);
});
