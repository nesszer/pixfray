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
  return { env, stored };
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
