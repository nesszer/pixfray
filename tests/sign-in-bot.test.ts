// The PixFray bot's chat join at sign-in (server/auth.ts handleAuth): when joinChat is asked, and what the callback says back.
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { CHANNELS, handleAuth, record } from "../server/auth.ts";
import { forgetChannel } from "../server/channels.ts";
import { TERMS_VERSION } from "../server/terms.ts";
import { asEnv, must } from "./fakes.ts";
import { ORIGIN, SECRETS, sqliteAuth } from "./worker-fakes.ts";

const DAY = 86400000;
const STREAMER = { id: "55", login: "newstreamer", displayName: "NewStreamer" };
const BOT_SCOPES = ["moderation:read", "channel:bot"];

function environment() {
  forgetChannel();
  const { AUTH } = sqliteAuth();
  return asEnv({
    ...SECRETS,
    OWNER_TWITCH_ID: "1",
    CHAT_BOT: "1",
    BOT_LOGIN: "pixfray",
    AUTH,
    ASSETS: { fetch: async () => new Response("page") },
  });
}
function twitch(t: TestContext, scopes: string[], as = STREAMER) {
  return t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    const u = String(url);
    if (u.endsWith("/oauth2/token")) return Response.json({ access_token: "user-token", refresh_token: "r" });
    if (u.endsWith("/oauth2/validate")) return Response.json({ client_id: "test-app", user_id: as.id, scopes });
    if (u.includes("login=nesszerra"))
      return Response.json({ data: [{ id: "1", login: "nesszerra", display_name: "nesszerra" }] });
    if (u.includes("/helix/moderation/moderators")) return Response.json({ data: [] });
    if (u.includes("/helix/videos")) return Response.json({ data: [{ id: "v1" }] });
    return Response.json({
      data: [
        {
          id: as.id,
          login: as.login,
          display_name: as.displayName,
          created_at: "2020-01-01T00:00:00Z",
          broadcaster_type: "",
        },
      ],
    });
  });
}
const cookiesOf = (r: Response) =>
  r.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
type Joins = { channel: string; asked: boolean }[];
/** Runs /auth/login then the Twitch callback; `same` sends the click's Sec-Fetch-Site header. */
async function signIn(
  env: ReturnType<typeof environment>,
  query: string,
  scopes: string[],
  joined: boolean,
  same = true,
  as = STREAMER,
) {
  const joins: Joins = [];
  const joinChat = async (channel: string, asked: boolean) => {
    joins.push({ channel, asked });
    return joined;
  };
  const login = await handleAuth(
    new Request(ORIGIN + "/auth/login?" + query, { headers: same ? { "Sec-Fetch-Site": "same-origin" } : {} }),
    env,
  );
  const state = must(new URL(must(login.headers.get("Location"))).searchParams.get("state"));
  const callback = await handleAuth(
    new Request(ORIGIN + "/auth/callback?code=c&state=" + state, { headers: { Cookie: "__Host-mini_oauth=" + state } }),
    env,
    undefined,
    joinChat,
  );
  let to = must(callback.headers.get("Location"));
  if (to === "/start/?confirm=1") {
    assert.deepEqual(joins, [], "nothing joins before the person confirms the channel");
    const yes = await handleAuth(
      new Request(ORIGIN + "/auth/confirm?user=" + as.id + "&terms=" + TERMS_VERSION, {
        method: "POST",
        headers: { Cookie: cookiesOf(callback) },
      }),
      env,
      undefined,
      joinChat,
    );
    ({ to } = await yes.json<{ to: string }>());
  }
  return { joins, location: new URL(to, ORIGIN) };
}
const enable = (env: ReturnType<typeof environment>, login = STREAMER.login) =>
  record(env, "channel:" + login, { id: STREAMER.id, login, enabledAt: 1 }, Date.now() + DAY);

test("sign-up with channel:bot asks chat to join and reports bot=joined", async (t) => {
  const env = environment();
  twitch(t, BOT_SCOPES);
  const { joins, location } = await signIn(env, "signup=1", BOT_SCOPES, true);
  assert.deepEqual(joins, [{ channel: STREAMER.login, asked: false }]);
  assert.equal(location.searchParams.get("bot"), "joined");
});

test("sign-up when chat refuses the join reports bot=allowed and still signs in", async (t) => {
  const env = environment();
  twitch(t, BOT_SCOPES);
  const { joins, location } = await signIn(env, "signup=1", BOT_SCOPES, false);
  assert.equal(joins.length, 1);
  assert.equal(location.searchParams.get("bot"), "allowed");
  assert.equal(location.searchParams.get("signed_in"), "1");
});

test("sign-up without channel:bot never asks chat to join", async (t) => {
  const env = environment();
  twitch(t, ["moderation:read"]);
  const { joins, location } = await signIn(env, "signup=1", ["moderation:read"], true);
  assert.deepEqual(joins, []);
  assert.equal(location.searchParams.has("bot"), false);
});

test("a clicked Add the PixFray bot asks chat to join as asked", async (t) => {
  const env = environment();
  await enable(env);
  twitch(t, BOT_SCOPES);
  const { joins, location } = await signIn(env, "channel=newstreamer&connect=bot", BOT_SCOPES, true);
  assert.deepEqual(joins, [{ channel: STREAMER.login, asked: true }]);
  assert.equal(location.searchParams.get("bot"), "joined");
});

test("connect=bot without a same-origin click asks nothing and reports bot=allowed", async (t) => {
  const env = environment();
  await enable(env);
  twitch(t, BOT_SCOPES);
  const { joins, location } = await signIn(env, "channel=newstreamer&connect=bot", BOT_SCOPES, true, false);
  assert.deepEqual(joins, []);
  assert.equal(location.searchParams.get("bot"), "allowed");
});

test("a sign-in on a bot site where the bot is not wanted never sends a join", async (t) => {
  const env = environment();
  env.CHAT_BOT = "0";
  twitch(t, BOT_SCOPES);
  const { joins } = await signIn(env, "signup=1", BOT_SCOPES, true);
  assert.deepEqual(joins, []);
});

test("a sign-up link opened from another site joins chat only through the yes on our own page", async (t) => {
  const env = environment();
  twitch(t, BOT_SCOPES);
  const { joins, location } = await signIn(env, "signup=1", BOT_SCOPES, true, false);
  assert.deepEqual(joins, [{ channel: STREAMER.login, asked: false }]);
  assert.equal(location.searchParams.get("bot"), "joined");
  assert.equal(location.searchParams.get("signed_in"), "1");
});

test("another account holding a built-in channel's login never joins that channel's chat", async (t) => {
  const env = environment();
  const login = must(CHANNELS.find((c) => c !== "nesszerra"));
  const other = { id: "999", login, displayName: login };
  twitch(t, BOT_SCOPES, other);
  const { joins } = await signIn(env, "signup=1", BOT_SCOPES, true, true, other);
  assert.deepEqual(joins, []);
});
