// The owner's login can end up on another Twitch account. With OWNER_TWITCH_ID set, that account must not write the owner
// record or gain owner power, and ordinary sign-ins must keep working.
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { forgetAuthCaches, isOwner, record } from "../server/auth.ts";
import { TERMS_VERSION } from "../server/terms.ts";
import { forgetChannel } from "../server/channels.ts";
import { asEnv, must } from "./fakes.ts";
import { ORIGIN, OWNER, SECRETS, VIEWER, sqliteAuth, twitchSignIn, type User } from "./worker-fakes.ts";

const DAY = 86400000;
const OWNER_KEY = "owner:" + OWNER.login;
// Holds the owner's old login now: Twitch answers the login lookup with this id.
const STRANGER: User = { id: "999", login: OWNER.login, displayName: "Stranger" };
// The real owner after a rename: the configured id, a new login.
const REAL_OWNER: User = { id: OWNER.id, login: "ownernew", displayName: "Owner" };
const MOD: User = { id: "11", login: "modfriend", displayName: "Mod friend" };
const STREAMER: User = { id: "8001", login: "newstreamer", displayName: "Streamer", createdAt: "2020-01-01T00:00:00Z" };

function environment(ownerTwitchId?: string) {
  forgetChannel();
  forgetAuthCaches();
  const { AUTH } = sqliteAuth();
  const env = { ...SECRETS, AUTH, ASSETS: { fetch: async () => new Response("page") } };
  return asEnv(ownerTwitchId === undefined ? env : { ...env, OWNER_TWITCH_ID: ownerTwitchId });
}
type Env = ReturnType<typeof environment>;

/**
 * Signs a new streamer up through Twitch and the confirm step, as built-in-sign-up.test.ts does. twitchSignIn restores
 * its fetch mock once the callback answers, so the confirm step's streamer check (past broadcasts, account age) is mocked
 * here: a 2020 account with one past broadcast passes.
 */
async function signUp(t: TestContext, env: Env, as: User, owner: User) {
  const back = await twitchSignIn(t, env, "signup=1", { as, scopes: ["moderation:read"], owner });
  const Cookie = back.headers
    .getSetCookie()
    .map((c) => must(c.split(";")[0]))
    .join("; ");
  const helix = t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) =>
    String(url).includes("/helix/videos")
      ? Response.json({ data: [{ id: "v1" }] })
      : Response.json({
          data: [{ id: as.id, login: as.login, display_name: as.displayName, created_at: as.createdAt }],
        }),
  );
  const yes = new Request(ORIGIN + "/auth/confirm?user=" + as.id + "&terms=" + TERMS_VERSION, {
    method: "POST",
    headers: { Cookie, Origin: ORIGIN },
  });
  const r = await worker.fetch(yes, env);
  helix.mock.restore();
  const { to } = await r.json<{ to: string }>();
  return { to, session: r.headers.getSetCookie().some((c) => c.startsWith("__Host-mini_session=")) };
}

test("with the owner login held by another id, a viewer, a mod and a new streamer still sign in", async (t) => {
  const env = environment(OWNER.id);
  assert.equal((await twitchSignIn(t, env, "", { as: VIEWER, owner: STRANGER })).status, 303, "viewer");
  const mod = await twitchSignIn(t, env, "", { as: MOD, scopes: ["moderation:read"], owner: STRANGER });
  assert.equal(mod.status, 303, "mod");
  const streamer = await signUp(t, env, STREAMER, STRANGER);
  assert.match(streamer.to, /^\/admin\/\?channel=newstreamer&signed_in=1/);
  assert.equal(streamer.session, true);
});

test("a stranger holding the owner's old login signs in as a plain viewer and leaves the owner record alone", async (t) => {
  const env = environment(OWNER.id);
  await record(env, OWNER_KEY, { id: OWNER.id }, Date.now() + 90 * DAY);
  assert.equal((await twitchSignIn(t, env, "", { as: STRANGER, owner: STRANGER })).status, 303);
  assert.equal(await isOwner(env, STRANGER), false);
  assert.deepEqual(await record(env, OWNER_KEY), { id: OWNER.id });
});

test("the real owner, with a new login and the configured id, still signs in as owner", async (t) => {
  const env = environment(OWNER.id);
  assert.equal((await twitchSignIn(t, env, "", { as: REAL_OWNER, owner: REAL_OWNER })).status, 303);
  assert.equal(await isOwner(env, REAL_OWNER), true);
  assert.deepEqual(await record(env, OWNER_KEY), { id: OWNER.id });
});

test("without OWNER_TWITCH_ID, the owner record is written from the Twitch lookup as before", async (t) => {
  const env = environment();
  assert.equal((await twitchSignIn(t, env, "", { as: VIEWER, owner: OWNER })).status, 303);
  assert.deepEqual(await record(env, OWNER_KEY), { id: OWNER.id });
});
