// A built-in channel belongs to one Twitch id (site.config.js builtinChannelIds). Twitch can hand a renamed account's old
// name to someone new: their sign-up must not touch the channel's stored Twitch token, which decides who its mods are.
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { access, forgetAuthCaches, keepToken, openBroadcaster } from "../server/auth.ts";
import { forgetChannel } from "../server/channels.ts";
import { TERMS_VERSION } from "../server/terms.ts";
import { asEnv, must } from "./fakes.ts";
import { ORIGIN, OWNER, SECRETS, builtinIds, sqliteAuth, twitchSignIn } from "./worker-fakes.ts";

const CHANNEL = "miolafff";
const STREAMER = { id: "7001", login: CHANNEL, displayName: "Streamer" };
const NEWCOMER = { id: "7002", login: CHANNEL, displayName: "Newcomer" };
const FRIEND = { id: "7003", login: "newcomersfriend", displayName: "Friend" };
const REAL_MOD = { id: "7004", login: "realmod", displayName: "Real mod" };
// Who each account made a moderator of its own Twitch channel.
const MODS: Record<string, string> = { [STREAMER.id]: REAL_MOD.id, [NEWCOMER.id]: FRIEND.id };

function environment(t: TestContext, id = STREAMER.id) {
  forgetChannel();
  forgetAuthCaches();
  builtinIds(t, { [CHANNEL]: id });
  const { AUTH } = sqliteAuth();
  return asEnv({ ...SECRETS, OWNER_TWITCH_ID: OWNER.id, AUTH, ASSETS: { fetch: async () => new Response("page") } });
}
type Env = ReturnType<typeof environment>;
/** Signs in at Twitch as `as`, answers yes to "Set up PixFray on <name>?" and returns the page it opens and its cookies. */
async function signUp(t: TestContext, env: Env, as: typeof STREAMER) {
  const back = await twitchSignIn(t, env, "signup=1", { as, scopes: ["moderation:read"] });
  const Cookie = back.headers
    .getSetCookie()
    .map((c) => must(c.split(";")[0]))
    .join("; ");
  const yes = new Request(ORIGIN + "/auth/confirm?user=" + as.id + "&terms=" + TERMS_VERSION, {
    method: "POST",
    headers: { Cookie, Origin: ORIGIN },
  });
  const r = await worker.fetch(yes, env);
  const { to } = await r.json<{ to: string }>();
  return { to, session: r.headers.getSetCookie().some((c) => c.startsWith("__Host-mini_session=")) };
}
/** Twitch's moderator list, answered for the channel the stored token belongs to. */
function twitchMods(t: TestContext) {
  return t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    const q = new URL(String(url)).searchParams,
      user = q.get("user_id");
    return Response.json({ data: user && MODS[q.get("broadcaster_id") ?? ""] === user ? [{ user_id: user }] : [] });
  });
}
const connected = async (env: Env) => (await openBroadcaster(env, CHANNEL))?.userId;

test("a newcomer holding a built-in channel's name can't replace its Twitch token or bring in their own mods", async (t) => {
  const env = environment(t);
  await keepToken(env, CHANNEL, { access_token: "a", refresh_token: "r" }, STREAMER.id, {
    scopes: ["moderation:read"],
  });
  const { to, session } = await signUp(t, env, NEWCOMER);
  const kept = await connected(env);
  twitchMods(t);
  const friend = (await access(env, FRIEND, CHANNEL)).canManage,
    realMod = (await access(env, REAL_MOD, CHANNEL)).canManage;
  assert.deepEqual({ kept, friend, realMod }, { kept: STREAMER.id, friend: false, realMod: true });
  assert.equal(to, "/start/?error=taken");
  assert.equal(session, false);
});

test("the built-in channel's own streamer still signs up, again and again, and their mods keep access", async (t) => {
  const env = environment(t);
  for (let i = 0; i < 2; i++) {
    const { to, session } = await signUp(t, env, STREAMER);
    assert.match(to, /^\/admin\/\?channel=miolafff&signed_in=1/);
    assert.equal(session, true);
    assert.equal(await connected(env), STREAMER.id);
  }
  twitchMods(t);
  assert.equal((await access(env, REAL_MOD, CHANNEL)).canManage, true);
  assert.equal((await access(env, FRIEND, CHANNEL)).canManage, false);
});

test("a built-in channel with no id in site.config.js has no broadcaster, so nobody can sign up as it", async (t) => {
  const env = environment(t, "");
  assert.equal((await signUp(t, env, NEWCOMER)).to, "/start/?error=taken");
  assert.equal(await connected(env), undefined);
});
