// Channel registry, open sign-up through /start, mod access later, and turning a channel off (server/channels.ts).
// AuthStore runs for real on node:sqlite; rooms are a fake that echoes.
import test from "node:test";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import worker from "../server/worker.ts";
import { record } from "../server/auth.ts";
import { TERMS_VERSION } from "../server/terms.ts";
import {
  forgetChannel,
  isFull,
  listRecords,
  MAX_CHANNELS,
  MAX_WAITING,
  REVIEW_MS,
  setPaused,
  signUp as signUpChannel,
} from "../server/channels.ts";
import { backupTargets } from "../server/backups.ts";
import type { HelixUser } from "../server/auth.ts";
import type { ChannelRecord, HelixPage } from "../server/channels.ts";
import type { Env } from "../server/env.ts";
import { asEnv, must } from "./fakes.ts";
import {
  ORIGIN,
  OWNER,
  SECRETS,
  builtinIds,
  namespace,
  sqliteAuth,
  signIn,
  req,
  call,
  status,
  type User,
} from "./worker-fakes.ts";

function environment() {
  forgetChannel();
  const { store, ctx, AUTH } = sqliteAuth(),
    rooms: { channel: string; path: string }[] = [];
  const env = asEnv({
    ...SECRETS,
    OWNER_TWITCH_ID: "1",
    AUTH,
    ROOMS: namespace(async (channel, url) => {
      const path = new URL(url).pathname;
      rooms.push({ channel, path });
      return Response.json({ channel });
    }),
    ASSETS: { fetch: async () => new Response("page") },
  });
  return { env, store, ctx, rooms };
}
const STREAMER = { id: "55", login: "newstreamer", displayName: "NewStreamer" },
  VIEWER9 = { id: "9", login: "viewer", displayName: "viewer" },
  DAY = 86400000;
const BACK = "/admin/?channel=newstreamer&signed_in=1#chat";
// Twitch, as seen by the callback: `as` is the account that signs in, `scopes` what it granted.
type Account = User & { videos?: number | "fail"; createdAt?: string; type?: string };
function twitch(t: TestContext, as: Account, scopes: string[]) {
  return t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    const u = String(url);
    if (u.endsWith("/oauth2/token")) return Response.json({ access_token: "user-token", refresh_token: "r" });
    if (u.endsWith("/oauth2/validate")) return Response.json({ client_id: "test-app", user_id: as.id, scopes });
    if (u.includes("login=nesszerra"))
      return Response.json({ data: [{ id: "1", login: "nesszerra", display_name: "nesszerra" }] });
    // nobody here is a channel mod: the access checks in these tests turn on who owns the channel
    if (u.includes("/helix/moderation/moderators")) return Response.json({ data: [] });
    if (u.includes("/helix/videos"))
      return as.videos === "fail"
        ? new Response("", { status: 503 })
        : Response.json({ data: Array(as.videos ?? 1).fill({ id: "v1" }) });
    const identity = {
      id: as.id,
      login: as.login,
      display_name: as.displayName,
      created_at: as.createdAt ?? "2020-01-01T00:00:00Z",
      broadcaster_type: as.type ?? "",
    };
    return Response.json({ data: [identity] });
  });
}
const login = (env: Env, query: string) => worker.fetch(req("/auth/login?" + query), env);
const loginParams = async (env: Env, query: string) =>
  new URL(must((await login(env, query)).headers.get("Location"))).searchParams;
const callback = (env: Env, state: string | null, query = "code=c") =>
  worker.fetch(
    new Request(ORIGIN + "/auth/callback?" + query + "&state=" + state, {
      headers: { Cookie: "__Host-mini_oauth=" + state },
    }),
    env,
  );
const cookies = (r: Response): [string, string][] => r.headers.getSetCookie().map((c) => ["Set-Cookie", c]);
const confirmCookie = (r: Response) =>
  must(must(r.headers.getSetCookie().find((c) => c.startsWith("__Host-pixfray_confirm="))).split(";")[0]);
/** Signs in from /auth/login?<query> as `as`, granting `scopes`, and says yes to the channel question; returns the last answer, with the page it opens as Location. */
async function signUp(t: TestContext, env: Env, as: Account, scopes = ["moderation:read"], query = "signup=1") {
  const state = (await loginParams(env, query)).get("state"),
    mock = twitch(t, as, scopes);
  let r = await callback(env, state);
  if (r.headers.get("Location") === "/start/?confirm=1") {
    const headers = { Origin: ORIGIN, Cookie: confirmCookie(r) };
    const yes = await worker.fetch(
      new Request(ORIGIN + "/auth/confirm?user=" + as.id + "&terms=" + TERMS_VERSION, { method: "POST", headers }),
      env,
    );
    const { to } = await yes.json<{ to: string }>();
    r = new Response(null, { status: 303, headers: [["Location", to], ...cookies(yes)] });
  }
  mock.mock.restore();
  return r;
}
const where = async (...args: Parameters<typeof signUp>) => (await signUp(...args)).headers.get("Location");
const noSession = (r: Response) => assert.equal((r.headers.get("Set-Cookie") ?? "").includes("mini_session"), false);
const enable = (env: Env, login: string, id: string, enabledAt = 1) =>
  record(env, "channel:" + login, { id, login, enabledAt }, Date.now() + DAY);

test("AuthStore lists only the channel prefix; only channel rows may live for years", async () => {
  const { env, store } = environment();
  const list = (key: string) =>
    store.fetch(
      new Request("https://auth/list?key=" + encodeURIComponent(key), {
        headers: { "X-Mini-Internal": env.INTERNAL_SECRET },
      }),
    );
  for (const prefix of ["session:", "broadcaster:", "invite:"]) assert.equal((await list(prefix)).status, 400, prefix);
  await record(env, "channel:abc", { login: "abc" }, Date.now() + 10 * 365 * DAY);
  await record(env, "channelz", { login: "not a row" }, Date.now() + 60000);
  await assert.rejects(record(env, "session:x", {}, Date.now() + 200 * DAY));
  assert.deepEqual(await (await list("channel:")).json(), [{ key: "channel:abc", value: { login: "abc" } }]);
});

test("sign-up: any streamer signs in with moderation:read and their own channel turns on", async (t) => {
  const { env, rooms } = environment();
  assert.equal(await status(env, "/api/state/newstreamer"), 403, "not on before sign-up");
  const r = await login(env, "signup=1");
  assert.equal(r.status, 302);
  const asked = new URL(must(r.headers.get("Location"))).searchParams;
  assert.equal(asked.get("scope"), "moderation:read");
  assert.equal(asked.get("force_verify"), "true", "sign-up shows the account picker");
  const done = await signUp(t, env, STREAMER);
  assert.equal(done.status, 303);
  assert.equal(done.headers.get("Location"), BACK);
  assert.match(must(done.headers.get("Set-Cookie")), /__Host-mini_session=[a-f0-9]{64}/);
  const channel = await record(env, "channel:newstreamer");
  assert.deepEqual([channel.id, channel.login], ["55", "newstreamer"]);
  assert.ok(await record(env, "broadcaster:newstreamer"), "mods can be checked");
  assert.equal(await status(env, "/api/state/newstreamer"), 200);
  assert.equal(must(rooms.at(-1)).channel, "newstreamer");
  // signing up again keeps the first record
  assert.equal(await where(t, env, STREAMER), BACK);
  assert.equal((await record(env, "channel:newstreamer")).enabledAt, channel.enabledAt);
});

test("a renamed Twitch name: the new holder of the login gets no say over the old channel and cannot sign up over it", async (t) => {
  const { env, ctx } = environment();
  assert.equal((await signUp(t, env, STREAMER)).status, 303);
  const newcomer = { id: "77", login: "newstreamer", displayName: "newstreamer" };
  const cookie = await signIn(env, newcomer);
  const mock = twitch(t, newcomer, []); // Helix: not a moderator of the old channel
  assert.deepEqual((await call(env, "/api/access/newstreamer", "GET", undefined, cookie)).body, {
    owner: false,
    moderator: false,
    canManage: false,
    reason: "Current Twitch moderator role required",
  });
  assert.equal(await status(env, "/api/admin/newstreamer", "POST", { action: "pauseChannel" }, cookie), 403);
  mock.mock.restore();
  assert.equal(await where(t, env, newcomer), "/start/?error=taken");
  const kept = await record(env, "channel:newstreamer");
  assert.equal(kept.id, "55", "the channel stays with the account that set it up");
  // the original account, still signed in under its id, keeps the channel
  const original = await signIn(env, STREAMER);
  assert.equal((await call(env, "/api/access/newstreamer", "GET", undefined, original)).body.broadcaster, true);
  // the cleanup alarm is set once, not pushed back by every write
  const first = ctx.storage.alarm;
  assert.ok((first as number) > Date.now()); // null fails the comparison
  await new Promise((r) => setTimeout(r, 5));
  await record(env, "session:x", { user: STREAMER }, Date.now() + 60000);
  assert.equal(ctx.storage.alarm, first);
});

test("sign-up on a bot site also asks for channel:bot and comes back with bot=allowed only when it was granted", async (t) => {
  const { env } = environment();
  env.CHAT_BOT = "1";
  env.BOT_LOGIN = "pixfray";
  assert.equal((await loginParams(env, "signup=1")).get("scope"), "moderation:read channel:bot");
  const back = await where(t, env, STREAMER, ["moderation:read", "channel:bot"]);
  assert.equal(back, "/admin/?channel=newstreamer&signed_in=1&bot=allowed#chat");
  // Twitch handed back moderation:read alone: no bot flag, the page shows the Add the PixFray bot step
  assert.equal(await where(t, env, STREAMER), BACK);
  assert.equal((await loginParams(env, "signup=1&mods=0")).get("scope"), "", "mods=0 asks for neither");
});

test("sign-up without mod access (mods=0) asks for no scope and stores no broadcaster token", async (t) => {
  const { env } = environment();
  assert.equal((await loginParams(env, "signup=1&mods=0")).get("scope"), "");
  assert.equal((await signUp(t, env, STREAMER, [], "signup=1&mods=0")).status, 303);
  assert.ok(await record(env, "channel:newstreamer"));
  assert.equal(await record(env, "broadcaster:newstreamer"), null);
});

test("a cancelled consent goes back to /start with no channel and no session", async () => {
  const { env } = environment();
  const state = (await loginParams(env, "signup=1")).get("state");
  const denied = await callback(env, state, "error=access_denied&error_description=x");
  assert.equal(denied.headers.get("Location"), "/start/?error=denied");
  noSession(denied);
  assert.equal(await record(env, "channel:newstreamer"), null);
});

test("a built-in channel signing up stays built in", async (t) => {
  const { env } = environment();
  builtinIds(t, { miolafff: "2" });
  const mio = { id: "2", login: "miolafff", displayName: "miolafff" };
  assert.equal(await where(t, env, mio), "/admin/?channel=miolafff&signed_in=1#chat");
  assert.equal(await record(env, "channel:miolafff"), null);
});

test("sign-up: a Twitch account under 30 days old or that never streamed waits, off, for the owner to approve it", async (t) => {
  const { env, store } = environment();
  const young = { ...STREAMER, createdAt: new Date(Date.now() - 5 * DAY).toISOString(), videos: 0 };
  const r = await signUp(t, env, young);
  assert.equal(r.headers.get("Location"), "/start/?error=review");
  noSession(r);
  assert.equal(await record(env, "broadcaster:newstreamer"), null, "no mod access until approved");
  const rec = await record(env, "channel:newstreamer");
  assert.deepEqual(rec.review.reasons, ["young", "never_streamed"]);
  assert.equal(rec.pausedBy, "owner");
  assert.equal(await status(env, "/api/state/newstreamer"), 403, "off while it waits");
  // signing in again still waits, even once the account would pass
  assert.equal(await where(t, env, STREAMER), "/start/?error=review");
  // the owner sees why on the owner page and turns it on, which approves it
  const owner = await signIn(env, OWNER);
  const list = (await call(env, "/api/dev/channels", "GET", undefined, owner)).body;
  assert.deepEqual(list.channels.find((c: { login: string }) => c.login === "newstreamer").review.reasons, [
    "young",
    "never_streamed",
  ]);
  assert.equal(await status(env, "/api/dev/channels", "POST", { action: "resume", login: "newstreamer" }, owner), 200);
  const approved = await record(env, "channel:newstreamer");
  assert.equal(approved.review, undefined);
  assert.equal(approved.pausedAt, undefined);
  assert.equal(await where(t, env, STREAMER), BACK);
  assert.equal(store.sumSteps().signin, 1, "four sign-ins by one new account count once");
});

test("a sign-up whose channel can't be saved isn't counted; the retry that saves it is", async (t) => {
  const { env, store } = environment();
  const write = store.write.bind(store);
  const broken = t.mock.method(store, "write", (key: string, value: unknown, expires: number) => {
    if (key.startsWith("channel:")) throw new Error("storage down");
    return write(key, value, expires);
  });
  await signUp(t, env, STREAMER).catch(() => null); // the answer isn't what this test is about
  assert.ok(
    broken.mock.calls.some((c) => c.arguments[0] === "channel:newstreamer"),
    "the save was tried",
  );
  assert.equal(store.sumSteps().signin, 0);
  broken.mock.restore();
  assert.equal(await where(t, env, STREAMER), BACK);
  assert.equal(store.sumSteps().signin, 1);
});

test("the streamer check: Affiliates and Partners skip the past-broadcast lookup; a failed lookup goes to review", async () => {
  // the identities below hold only the fields reviewReasons reads (id, created_at, broadcaster_type)
  const { reviewReasons } = (await import("../server/channels.ts")) as {
    reviewReasons: (
      identity: Partial<HelixUser>,
      helix: (path: string) => Promise<HelixPage | null | undefined>,
      now?: number,
    ) => Promise<string[]>;
  };
  const now = Date.parse("2026-10-07T00:00:00Z"),
    old = "2025-01-01T00:00:00Z";
  const never = () => {
    throw new Error("not asked");
  };
  const down = async () => {
    throw new Error("503");
  };
  const cases: [identity: Partial<HelixUser>, helix: () => Promise<HelixPage>, reasons: string[], why: string][] = [
    [{ created_at: old, broadcaster_type: "affiliate" }, never, [], "affiliate"],
    [{ created_at: old, broadcaster_type: "partner" }, never, [], "partner"],
    [{ created_at: old, broadcaster_type: "" }, async () => ({ data: [{}] }), [], "streamed before"],
    [{ created_at: old, broadcaster_type: "" }, async () => ({ data: [] }), ["never_streamed"], "never streamed"],
    [{ created_at: old, broadcaster_type: "" }, down, ["unchecked"], "lookup failed"],
    [{ created_at: "2026-09-20T00:00:00Z", broadcaster_type: "affiliate" }, never, ["young"], "young"],
    [{ broadcaster_type: "partner" }, never, ["young"], "no creation date counts as young"],
  ];
  for (const [identity, helix, reasons, why] of cases)
    assert.deepEqual(await reviewReasons({ id: "5", ...identity }, helix, now), reasons, why);
});

test(`the registry is capped at ${MAX_CHANNELS} channels that are on`, async (t) => {
  const { env } = environment();
  for (let i = 0; i < MAX_CHANNELS; i++) await enable(env, "filler" + i, String(1000 + i));
  const full = await signUp(t, env, STREAMER);
  assert.equal(full.headers.get("Location"), "/start/?error=full");
  noSession(full);
  assert.equal(await record(env, "channel:newstreamer"), null);
  assert.equal(await isFull(env), true, "the /play/ search stops inviting (picker full)");
});

test("turning a channel off keeps its admin page; overlay feed and viewer page say it is off", async () => {
  const { env } = environment();
  await enable(env, "newstreamer", "55");
  const streamer = await signIn(env, STREAMER),
    viewer = await signIn(env, VIEWER9),
    action = (cookie: string, name: string, channel = "newstreamer") =>
      call(env, "/api/admin/" + channel, "POST", { action: name }, cookie);
  assert.equal((await action(viewer, "pauseChannel")).status, 403);
  assert.deepEqual((await action(streamer, "pauseChannel")).body, { ok: true, channelState: "paused" });
  assert.ok((await record(env, "channel:newstreamer")).pausedAt > 0);
  assert.deepEqual(await call(env, "/api/state/newstreamer"), {
    status: 403,
    body: { error: "PixFray is off on this channel right now", off: "paused" },
  });
  assert.equal(await status(env, "/api/looks/newstreamer?u=a"), 403);
  // a broadcaster's off still serves the public image bytes and takes the admin writes the streamer needs
  assert.equal((await call(env, "/api/assets/newstreamer/c-1")).status, 200, "the image stays readable");
  assert.equal((await action(streamer, "setConfig")).status, 200, "the admin page still saves while it is off");
  const cases: [method: string, path: string, data: object | undefined, code: number, why: string][] = [
    ["GET", "leaderboard", undefined, 200, "the leaderboard stays readable"],
    ["GET", "shop", undefined, 200, "the shop list stays readable"],
    ["POST", "shop", { kind: "pet", id: "fox" }, 403, "buying is closed"],
    ["POST", "profile", { avatar: "player" }, 403, "saving is closed"],
  ];
  for (const [method, path, data, code, why] of cases)
    assert.equal(await status(env, `/api/${path}/newstreamer`, method, data, viewer), code, why);
  const fighter = await status(env, "/api/profile/newstreamer", "GET", undefined, viewer);
  assert.notEqual(fighter, 403, "the saved fighter stays readable");
  const admin = await call(env, "/api/admin/newstreamer", "GET", undefined, streamer);
  assert.deepEqual([admin.status, admin.body.channelState], [200, "paused"]);
  // the broadcaster can still sign in to turn it back on
  assert.equal((await login(env, "channel=newstreamer&next=/admin/")).status, 302);
  await action(streamer, "resumeChannel");
  assert.equal(await status(env, "/api/state/newstreamer"), 200);
  // built-ins are always on; channels never set up stay closed
  assert.equal((await action(await signIn(env, OWNER), "pauseChannel", "miolafff")).status, 400);
  assert.deepEqual((await call(env, "/api/state/nobodyhere")).body, {
    error: "PixFray is not enabled for this channel",
    off: "not_enabled",
  });
});

test("owner Channels box: list, turn a channel off and on; the owner's off sticks", async () => {
  const { env } = environment();
  await enable(env, "live1", "5", 2);
  const owner = await signIn(env, OWNER),
    streamer = await signIn(env, { id: "5", login: "live1", displayName: "live1" });
  const post = async (data: object) => (await call(env, "/api/dev/channels", "POST", data, owner)).body;
  const list = (await call(env, "/api/dev/channels", "GET", undefined, owner)).body;
  assert.deepEqual(list.channels, [
    { key: "live1", login: "live1", enabledAt: 2, pausedAt: 0, pausedBy: "", terms: null },
  ]);
  assert.equal("invites" in list, false);
  const off = await post({ action: "pause", login: "live1" });
  assert.deepEqual([off.channels[0].pausedAt > 0, off.channels[0].pausedBy], [true, "owner"]);
  assert.equal(await status(env, "/api/state/live1"), 403);
  // the streamer can't undo the owner's off
  const refused = await call(env, "/api/admin/live1", "POST", { action: "resumeChannel" }, streamer);
  assert.equal(refused.status, 403);
  assert.match(refused.body.error, /site owner turned PixFray off/);
  assert.equal(refused.body.reason, "owner_off");
  assert.equal((await post({ action: "resume", login: "live1" })).channels[0].pausedAt, 0);
  assert.equal(await status(env, "/api/state/live1"), 200);
  assert.equal((await post({ action: "invite", login: "someone" })).reason, "unknown_action");
  assert.equal(await status(env, "/api/invite/" + "f".repeat(32)), 404, "the invite lookup is gone");
});

test("a channel held for review or turned off by the owner refuses admin writes, uploads and image bytes", async (t) => {
  const { env } = environment();
  // held for review: the account is under 30 days old and has never streamed
  const young = { ...STREAMER, createdAt: new Date(Date.now() - 5 * DAY).toISOString(), videos: 0 };
  assert.equal(await where(t, env, young), "/start/?error=review");
  // turned off by the owner after it was on
  const owner = await signIn(env, OWNER);
  await enable(env, "live1", "5", 2);
  assert.equal(await status(env, "/api/dev/channels", "POST", { action: "pause", login: "live1" }, owner), 200);
  const streamer = await signIn(env, young),
    live1 = await signIn(env, { id: "5", login: "live1", displayName: "live1" });
  const writes = (channel: string, cookie: string) => [
    call(env, `/api/admin/${channel}`, "POST", { action: "resumeChannel" }, cookie),
    call(env, `/api/admin/${channel}`, "POST", { action: "setConfig" }, cookie),
    call(env, `/api/assets/${channel}`, "POST", {}, cookie),
    call(env, `/api/assets/${channel}/c-1`, "DELETE", undefined, cookie),
    call(env, `/api/pets/${channel}`, "POST", {}, cookie),
    call(env, `/api/pets/${channel}/p-1`, "DELETE", undefined, cookie),
    call(env, `/api/sprites/${channel}/v-1`, "POST", { action: "approve" }, cookie),
  ];
  const held: [string, string][] = [
    ["newstreamer", streamer],
    ["live1", live1],
  ];
  for (const [channel, cookie] of held) {
    (await Promise.all(writes(channel, cookie))).forEach((r, i) =>
      assert.deepEqual([r.status, r.body.reason], [403, "owner_off"], `${channel} write ${i}`),
    );
  }
  // public image bytes are closed too (the public lists stay readable)
  for (const path of [
    "/api/assets/newstreamer/c-1",
    "/api/pets/newstreamer/p-1",
    "/api/assets/live1/c-1",
    "/api/pets/live1/p-1",
    "/api/sprites/live1/v-1",
  ])
    assert.equal((await call(env, path)).status, 403, path);
  const admin = await call(env, "/api/admin/newstreamer", "GET", undefined, streamer);
  assert.deepEqual([admin.status, admin.body.channelState], [200, "paused"]);
  assert.equal((await call(env, "/api/leaderboard/live1")).status, 200);
  // the owner's switches (the admin toggle and the Channels box) still turn it back on; the state opens again
  assert.equal((await call(env, "/api/admin/newstreamer", "POST", { action: "resumeChannel" }, owner)).status, 200);
  assert.equal(await status(env, "/api/dev/channels", "POST", { action: "resume", login: "live1" }, owner), 200);
  assert.equal(await status(env, "/api/state/live1"), 200);
});

test("connect=mods: only the broadcaster can store the mod-list permission later", async (t) => {
  const { env } = environment(),
    query = "channel=newstreamer&connect=mods";
  await enable(env, "newstreamer", "55");
  assert.equal((await loginParams(env, query)).get("scope"), "moderation:read");
  const wrong = await where(t, env, VIEWER9, ["moderation:read"], query);
  assert.equal(wrong, "/admin/?channel=newstreamer&mods=wrong_account#chat");
  assert.equal(await record(env, "broadcaster:newstreamer"), null);
  const connected = await where(t, env, STREAMER, ["moderation:read"], query);
  assert.equal(connected, "/admin/?channel=newstreamer&signed_in=1&mods=connected#chat");
  assert.ok(await record(env, "broadcaster:newstreamer"));
});

test("Turnstile: with both keys sign-up needs a token siteverify accepts; with either missing there is no check", async (t) => {
  const { env } = environment();
  const verify: URLSearchParams[] = [];
  let success = false;
  const mock = t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init: RequestInit = {}) => {
    assert.equal(String(url), "https://challenges.cloudflare.com/turnstile/v0/siteverify");
    // verifyTurnstile posts a URLSearchParams form
    verify.push(new URLSearchParams(init.body as URLSearchParams));
    return Response.json({ success });
  });
  const signup = (query: string) =>
    worker.fetch(req("/auth/login?signup=1" + query, "GET", undefined, "", { "CF-Connecting-IP": "203.0.113.7" }), env);
  const to = async (query: string) => must((await signup(query)).headers.get("Location"));

  env.TURNSTILE_SITE_KEY = "site-key";
  assert.match(await to(""), /^https:\/\/id\.twitch\.tv\//, "no secret: no check");
  env.TURNSTILE_SECRET = "test-only-turnstile-secret";
  delete env.TURNSTILE_SITE_KEY;
  assert.match(await to(""), /^https:\/\/id\.twitch\.tv\//, "no site key: no check");
  assert.equal(mock.mock.callCount(), 0);

  env.TURNSTILE_SITE_KEY = "site-key";
  const refused = await signup("&turnstile=bad-token");
  assert.equal(refused.status, 303);
  assert.equal(refused.headers.get("Location"), "/start/?error=turnstile_failed");
  assert.deepEqual(Object.fromEntries(must(verify[0])), {
    secret: "test-only-turnstile-secret",
    response: "bad-token",
    remoteip: "203.0.113.7",
  });
  assert.equal(await to(""), "/start/?error=turnstile_failed", "no token: refused without asking Cloudflare");
  assert.equal(verify.length, 1);
  success = true;
  assert.match(await to("&turnstile=good-token"), /^https:\/\/id\.twitch\.tv\//);
  assert.equal(verify[1]?.get("response"), "good-token");
});

// Sign-up cap tests: AuthStore returns every live channel row, and about MAX_WAITING failing sign-ups wait for review.
const NEWCOMER = { id: "909090", login: "newcomer_user", displayName: "newcomer_user" },
  LATER = { id: "919191", login: "later_user", displayName: "later_user" };
const PASSES = async (): Promise<string[]> => [],
  FAILS = async (): Promise<string[]> => ["young"];
const pausedRow = (login: string, id: string): ChannelRecord => ({
  id,
  login,
  enabledAt: 1,
  pausedAt: 1,
  pausedBy: "owner",
});
const waitingRow = (login: string, id: string, at = Date.now()): ChannelRecord => ({
  ...pausedRow(login, id),
  review: { reasons: ["young"], at },
});

test("AuthStore hands over every live channel row, even past 500 rows sorted before it", async () => {
  const { env } = environment();
  for (let i = 0; i < 501; i++)
    await record(env, "channel:aaa" + i, pausedRow("aaa" + i, String(2000 + i)), Date.now() + DAY);
  await enable(env, "zreal", "777");
  const rows = await listRecords(env, "channel:");
  assert.equal(rows.length, 502);
  assert.equal(rows.find((r) => r.value.id === "777")?.value.login, "zreal", "found by Twitch id, as findChannel does");
  assert.ok(
    (await backupTargets(env)).some(([login, state]) => login === "zreal" && state === "on"),
    "backups list it",
  );
});

test("a registry with 200 channels on refuses sign-up, even when 320 paused rows sort before them", async () => {
  const { env } = environment();
  for (let i = 0; i < 320; i++)
    await record(env, "channel:aaa" + i, pausedRow("aaa" + i, String(2000 + i)), Date.now() + DAY);
  for (let i = 0; i < MAX_CHANNELS; i++) await enable(env, "zzz" + i, String(3000 + i));
  await assert.rejects(signUpChannel(env, NEWCOMER, PASSES), {
    status: 403,
    reason: "full",
    message: "PixFray is full right now",
  });
  await assert.rejects(signUpChannel(env, NEWCOMER, FAILS), { reason: "full" });
  assert.equal(await record(env, "channel:newcomer_user"), null, "nothing saved");
});

test("with MAX_WAITING waiting, a failing new account is refused and saves nothing; an approval frees one place", async () => {
  const { env } = environment();
  for (let i = 0; i < MAX_WAITING; i++)
    await record(env, "channel:wt" + i, waitingRow("wt" + i, String(4000 + i)), Date.now() + DAY);
  await assert.rejects(signUpChannel(env, NEWCOMER, FAILS), {
    status: 403,
    reason: "full",
    message: "PixFray is full right now",
  });
  assert.equal(await record(env, "channel:newcomer_user"), null, "nothing saved");
  assert.equal(await signUpChannel(env, LATER, PASSES), "later_user", "a passing sign-up is unaffected");
  await assert.rejects(signUpChannel(env, { id: "4000", login: "wt0", displayName: "wt0" }, FAILS), {
    reason: "review",
  });
  await setPaused(env, "wt0", false);
  await assert.rejects(signUpChannel(env, NEWCOMER, FAILS), { reason: "review" }, "one place is free again");
  assert.deepEqual((await record<ChannelRecord | null>(env, "channel:newcomer_user"))?.review?.reasons, ["young"]);
});

test("failing sign-ups that finish together can pass MAX_WAITING by at most their own number, and the next is refused", async () => {
  const { env } = environment();
  for (let i = 0; i < MAX_WAITING - 1; i++)
    await record(env, "channel:wt" + i, waitingRow("wt" + i, String(4000 + i)), Date.now() + DAY);
  const together = Array.from({ length: 6 }, (_, i) => ({
    id: String(7000 + i),
    login: "same" + i,
    displayName: "same" + i,
  }));
  const answers = await Promise.allSettled(together.map((user) => signUpChannel(env, user, FAILS)));
  assert.ok(answers.every((a) => a.status === "rejected"));
  const waiting = (await listRecords(env, "channel:")).filter((r) => r.value.review).length;
  assert.ok(waiting >= MAX_WAITING && waiting <= MAX_WAITING - 1 + together.length, "waiting: " + waiting);
  await assert.rejects(signUpChannel(env, NEWCOMER, FAILS), { reason: "full" });
  assert.equal(await record(env, "channel:newcomer_user"), null, "nothing saved");
});

test("below both limits, a failing sign-up waits for review and a passing one signs up", async () => {
  const { env } = environment();
  for (let i = 0; i < 3; i++)
    await record(env, "channel:wt" + i, waitingRow("wt" + i, String(4000 + i)), Date.now() + DAY);
  await assert.rejects(signUpChannel(env, NEWCOMER, FAILS), {
    reason: "review",
    message: "This channel is waiting for the site owner to approve it",
  });
  assert.deepEqual((await record<ChannelRecord | null>(env, "channel:newcomer_user"))?.review?.reasons, ["young"]);
  assert.equal(await signUpChannel(env, LATER, PASSES), "later_user");
});

test("a sign-up the owner never approved is dropped after REVIEW_MS; an approved one stays", async (t) => {
  const { env } = environment();
  await assert.rejects(signUpChannel(env, NEWCOMER, FAILS), { reason: "review" });
  await assert.rejects(signUpChannel(env, LATER, FAILS), { reason: "review" });
  await setPaused(env, "newcomer_user", true); // the owner's off on a waiting one doesn't keep it longer
  await setPaused(env, "later_user", false);
  const later = Date.now() + REVIEW_MS + 1000;
  t.mock.method(Date, "now", () => later);
  forgetChannel();
  assert.deepEqual(
    (await listRecords(env, "channel:")).map((r) => r.value.login),
    ["later_user"],
  );
  assert.equal(await signUpChannel(env, NEWCOMER, PASSES), "newcomer_user", "its streamer can sign up again");
});

test("waiting rows older than REVIEW_MS, saved before they expired by themselves, take no place", async () => {
  const { env } = environment();
  for (let i = 0; i < MAX_WAITING; i++)
    await record(env, "channel:wt" + i, waitingRow("wt" + i, String(4000 + i), 1), Date.now() + DAY);
  await assert.rejects(signUpChannel(env, NEWCOMER, FAILS), { reason: "review" });
});
