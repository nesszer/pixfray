// A renewed broadcaster token is saved before Twitch is asked about it again (server/auth.ts openBroadcaster). The fake
// Twitch here hands out a new refresh token on each renewal and refuses the old one, which the shared fake never does.
// Run with: node --import ./tests/register.ts --test tests/token-renew.test.ts
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { openBroadcaster, seal, unseal } from "../server/auth.ts";
import { asEnv, must, type Loose } from "./fakes.ts";
import { SECRETS, memoryAuth } from "./worker-fakes.ts";

const SCOPES = ["moderation:read"];

async function setup() {
  const entries = new Map<string, Loose>();
  const env = asEnv({ ...SECRETS, AUTH: memoryAuth(entries) });
  const old = { access_token: "access-1", refresh_token: "refresh-1", userId: "1", validatedAt: 0, scopes: SCOPES };
  entries.set("broadcaster:somechannel", await seal(env, old));
  const stored = async () =>
    (await unseal<{ refresh_token: string }>(env, must(entries.get("broadcaster:somechannel")))).refresh_token;
  return { env, entries, stored };
}

/** The first access token has expired. `recheck`: how Twitch answers the first check of a renewed one. */
function rotatingTwitch(t: TestContext, recheck: "ok" | 503 | "drop") {
  let turn = 1;
  let trouble = recheck;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init: RequestInit = {}) => {
    if (String(url) === "https://id.twitch.tv/oauth2/token") {
      if (new URLSearchParams(String(init.body)).get("refresh_token") !== "refresh-" + turn)
        return Response.json({ message: "Invalid refresh token" }, { status: 400 });
      turn++;
      return Response.json({ access_token: "access-" + turn, refresh_token: "refresh-" + turn, scope: SCOPES });
    }
    assert.equal(String(url), "https://id.twitch.tv/oauth2/validate");
    if (turn === 1 || new Headers(init.headers).get("Authorization") !== "OAuth access-" + turn)
      return Response.json({ message: "invalid access token" }, { status: 401 });
    const now = trouble;
    trouble = "ok";
    if (now === "drop") throw new TypeError("connection lost");
    if (now === 503) return new Response("", { status: 503 });
    return Response.json({ client_id: SECRETS.TWITCH_CLIENT_ID, user_id: "1", login: "somechannel", scopes: SCOPES });
  });
}

for (const trouble of [503, "drop"] as const) {
  test("a renewed token is kept when the check after it fails: " + trouble, async (t) => {
    const { env, stored } = await setup();
    rotatingTwitch(t, trouble);
    await assert.rejects(must(await openBroadcaster(env, "somechannel")).validate());
    assert.equal(await stored(), "refresh-2");
    const next = await must(await openBroadcaster(env, "somechannel")).validate();
    assert.deepEqual(next, { scopes: SCOPES, checked: true }, "the next check works without a new sign-in");
  });
}

test("an expired token is renewed, checked and saved when Twitch answers", async (t) => {
  const { env, stored } = await setup();
  rotatingTwitch(t, "ok");
  assert.deepEqual(await must(await openBroadcaster(env, "somechannel")).validate(), { scopes: SCOPES, checked: true });
  assert.equal(await stored(), "refresh-2");
});

/** Every token request is answered by `answer`; the first access token is expired, so validation asks for a renewal. */
function refusingTwitch(t: TestContext, answer: (refresh: string) => Response | Promise<Response>) {
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init: RequestInit = {}) => {
    if (String(url) === "https://id.twitch.tv/oauth2/token")
      return answer(String(new URLSearchParams(String(init.body)).get("refresh_token")));
    assert.equal(String(url), "https://id.twitch.tv/oauth2/validate");
    return Response.json({ message: "invalid access token" }, { status: 401 });
  });
}

test("two renewals at once: the second one uses the token the first one saved", async (t) => {
  const { env, stored } = await setup();
  const a = must(await openBroadcaster(env, "somechannel"));
  const b = must(await openBroadcaster(env, "somechannel"));
  rotatingTwitch(t, "ok");
  const checks = await Promise.all([a.validate(), b.validate()]);
  assert.deepEqual(checks, [
    { scopes: SCOPES, checked: true },
    { scopes: SCOPES, checked: true },
  ]);
  assert.equal(await stored(), "refresh-2");
});

test("a disconnect during a renewal writes nothing back", async (t) => {
  const { env, entries } = await setup();
  const handle = must(await openBroadcaster(env, "somechannel"));
  refusingTwitch(t, () => {
    entries.delete("broadcaster:somechannel");
    return Response.json({ message: "Invalid refresh token" }, { status: 400 });
  });
  await assert.rejects(handle.validate(), /must reconnect Twitch/);
  assert.equal(entries.has("broadcaster:somechannel"), false, "nothing is saved for a channel that disconnected");
});

test("a 5xx on the renewal says Twitch is unavailable and keeps the stored token", async (t) => {
  const { env, stored } = await setup();
  refusingTwitch(t, () => new Response("", { status: 503 }));
  await assert.rejects(must(await openBroadcaster(env, "somechannel")).validate(), {
    message: "Twitch authorization unavailable",
  });
  assert.equal(await stored(), "refresh-1");
});

test("a definite refusal asks the broadcaster to reconnect and keeps the stored token", async (t) => {
  const { env, stored } = await setup();
  refusingTwitch(t, () => Response.json({ message: "Invalid refresh token" }, { status: 400 }));
  await assert.rejects(must(await openBroadcaster(env, "somechannel")).validate(), {
    message: "Broadcaster must reconnect Twitch",
  });
  assert.equal(await stored(), "refresh-1");
});

test("a 200 with an unreadable body keeps the reconnect error", async (t) => {
  const { env, stored } = await setup();
  refusingTwitch(t, () => new Response("not json", { status: 200 }));
  await assert.rejects(must(await openBroadcaster(env, "somechannel")).validate(), {
    message: "Broadcaster must reconnect Twitch",
  });
  assert.equal(await stored(), "refresh-1");
});

test("concurrent validations share one renewal and one validation check", async (t) => {
  const { env, stored } = await setup();
  const a = must(await openBroadcaster(env, "somechannel"));
  const b = must(await openBroadcaster(env, "somechannel"));
  let tokens = 0,
    validates = 0;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init: RequestInit = {}) => {
    if (String(url) === "https://id.twitch.tv/oauth2/token") {
      tokens++;
      return Response.json({ access_token: "access-2", refresh_token: "refresh-2", scope: SCOPES });
    }
    validates++;
    if (new Headers(init.headers).get("Authorization") !== "OAuth access-2")
      return Response.json({ message: "invalid access token" }, { status: 401 });
    return Response.json({ client_id: SECRETS.TWITCH_CLIENT_ID, user_id: "1", login: "somechannel", scopes: SCOPES });
  });
  const checks = await Promise.all([a.validate(), b.validate(), a.validate()]);
  assert.deepEqual(checks, [
    { scopes: SCOPES, checked: true },
    { scopes: SCOPES, checked: true },
    { scopes: SCOPES, checked: true },
  ]);
  assert.equal(tokens, 1, "one renewal for all concurrent checks");
  assert.equal(validates, 2, "one initial check and one after the renewal");
  assert.equal(await stored(), "refresh-2");
});

test("concurrent Helix 401s share one renewal", async (t) => {
  const { env, stored } = await setup();
  const a = must(await openBroadcaster(env, "somechannel"));
  const b = must(await openBroadcaster(env, "somechannel"));
  let tokens = 0;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init: RequestInit = {}) => {
    if (String(url) === "https://id.twitch.tv/oauth2/token") {
      tokens++;
      return Response.json({ access_token: "access-2", refresh_token: "refresh-2", scope: SCOPES });
    }
    return new Headers(init.headers).get("Authorization") === "Bearer access-2"
      ? Response.json({ data: [] })
      : new Response("expired", { status: 401 });
  });
  const rs = await Promise.all([a.helix("/moderation/moderators"), b.helix("/moderation/moderators")]);
  assert.deepEqual(
    rs.map((r) => r.status),
    [200, 200],
  );
  assert.equal(tokens, 1, "one renewal shared by both Helix calls");
  assert.equal(await stored(), "refresh-2");
});
