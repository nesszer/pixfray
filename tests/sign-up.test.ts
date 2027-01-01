// The question between Twitch and setup (server/sign-up.ts): nothing turns on until the person confirms the channel.
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { POINTS_SCOPE, keepToken, openBroadcaster, record } from "../server/auth.ts";
import { forgetChannel } from "../server/channels.ts";
import { TERMS_VERSION } from "../server/terms.ts";
import { asEnv, must } from "./fakes.ts";
import type { Session } from "../server/auth.ts";
import { ORIGIN, SECRETS, sqliteAuth } from "./worker-fakes.ts";

const WRONG = { id: "55", login: "nightowl", displayName: "NightOwl" };
const DAY = 86400000;
function environment() {
  forgetChannel();
  const { AUTH, store } = sqliteAuth();
  const env = asEnv({ ...SECRETS, OWNER_TWITCH_ID: "1", AUTH, ASSETS: { fetch: async () => new Response("page") } });
  const written: string[] = [],
    held: unknown[] = [];
  const write = store.write.bind(store);
  store.write = (key, value, expires) => {
    if (value !== null) written.push(must(key.split(":")[0]));
    if (key.startsWith("confirm:")) held.push(value);
    return write(key, value, expires);
  };
  return { env, store, written, held };
}
type Env = ReturnType<typeof environment>["env"];
function twitch(t: TestContext) {
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    const u = String(url);
    if (u.endsWith("/oauth2/token")) return Response.json({ access_token: "secret-token", refresh_token: "r" });
    if (u.endsWith("/oauth2/validate"))
      return Response.json({ client_id: "test-app", user_id: WRONG.id, scopes: ["moderation:read"] });
    if (u.includes("login=nesszerra"))
      return Response.json({ data: [{ id: "1", login: "nesszerra", display_name: "nesszerra" }] });
    if (u.includes("/helix/videos")) return Response.json({ data: [{ id: "v1" }] });
    const created_at = "2020-01-01T00:00:00Z";
    return Response.json({ data: [{ id: WRONG.id, login: WRONG.login, display_name: WRONG.displayName, created_at }] });
  });
}
const cookiesOf = (r: Response) =>
  r.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
/** Signs in at Twitch and stops at the question; returns this browser's cookies. */
async function ask(env: Env) {
  const login = await worker.fetch(new Request(ORIGIN + "/auth/login?signup=1"), env);
  const state = must(new URL(must(login.headers.get("Location"))).searchParams.get("state"));
  const back = await worker.fetch(
    new Request(ORIGIN + "/auth/callback?code=c&state=" + state, { headers: { Cookie: "__Host-mini_oauth=" + state } }),
    env,
  );
  assert.equal(back.headers.get("Location"), "/start/?confirm=1");
  return cookiesOf(back);
}
const confirm = async (env: Env, Cookie: string, method = "GET", query = "", Origin = ORIGIN) => {
  const r = await worker.fetch(
    new Request(ORIGIN + "/auth/confirm" + query, { method, headers: { Cookie, Origin } }),
    env,
  );
  // any: each test reads the fields of its own answer
  return { status: r.status, body: await r.json<any>(), cookies: r.headers.getSetCookie() };
};

test("Twitch's answer turns nothing on: no channel, session or stored token until the yes", async (t) => {
  const { env, store, written } = environment();
  twitch(t);
  const cookie = await ask(env);
  assert.deepEqual(new Set(written), new Set(["owner", "confirm"]));
  assert.equal(cookie.includes("mini_session"), false);
  const { body } = await confirm(env, cookie);
  assert.deepEqual(body, {
    user: WRONG,
    known: false,
    waiting: false,
    termsNeeded: true,
    termsVersion: TERMS_VERSION,
    platform: "twitch",
    channel: "nightowl",
  });
  assert.equal(await record(env, "channel:nightowl"), null, "asking again changes nothing");
  assert.equal(store.sumSteps().signin, 0);

  const yes = await confirm(env, cookie, "POST", `?user=55&terms=${TERMS_VERSION}`);
  assert.equal(yes.body.to, "/admin/?channel=nightowl&signed_in=1#chat");
  assert.ok(yes.cookies.some((c) => c.startsWith("__Host-mini_session=")));
  assert.ok(await record(env, "channel:nightowl"));
  assert.ok(await record(env, "broadcaster:nightowl"));
  // the sign-up is used up
  assert.deepEqual((await confirm(env, cookie)).body, { user: null });
  assert.equal(
    (await confirm(env, cookie, "POST", `?user=55&terms=${TERMS_VERSION}`)).body.to,
    "/start/?error=expired",
  );
});

test("Use another account forgets the sign-up: the channel can't be turned on with it any more", async (t) => {
  const { env } = environment();
  twitch(t);
  const cookie = await ask(env);
  const gone = await confirm(env, cookie, "POST", "?cancel=1");
  assert.deepEqual(gone.body, { forgotten: true });
  const late = await confirm(env, cookie, "POST", `?user=55&terms=${TERMS_VERSION}`);
  assert.equal(late.body.to, "/start/?error=expired");
  assert.equal(await record(env, "channel:nightowl"), null);
});

test("an answered sign-up leaves the browser's cookie alone: it may hold a newer sign-up from another tab", async (t) => {
  const { env } = environment();
  twitch(t);
  const touched = (cookies: string[]) => cookies.some((c) => c.startsWith("__Host-pixfray_confirm="));
  for (const query of ["?cancel=1", `?user=55&terms=${TERMS_VERSION}`]) {
    const older = await ask(env),
      newer = await ask(env);
    assert.equal(touched((await confirm(env, older, "POST", query)).cookies), false, query);
    assert.equal((await confirm(env, newer)).body.user.id, "55", "the newer question is still open");
  }
});

test("a yes keeps a Channel Points connection made while the question waited, and replaces an older one", async (t) => {
  const { env } = environment();
  await record(env, "channel:nightowl", { id: "55", login: "nightowl", enabledAt: 1 }, Date.now() + DAY);
  twitch(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const points = () =>
    keepToken(env, "nightowl", { access_token: "points", refresh_token: "p" }, "55", {
      scopes: ["moderation:read", POINTS_SCOPE],
    });
  const hasPoints = async () =>
    must(await openBroadcaster(env, "nightowl"))
      .scopes()
      .includes(POINTS_SCOPE);
  const cookie = await ask(env);
  t.mock.timers.tick(60000);
  await points();
  assert.equal(
    (await confirm(env, cookie, "POST", `?user=55&terms=${TERMS_VERSION}`)).body.to,
    "/admin/?channel=nightowl&signed_in=1#chat",
  );
  assert.equal(await hasPoints(), true);
  t.mock.timers.tick(60000);
  await confirm(env, await ask(env), "POST", `?user=55&terms=${TERMS_VERSION}`);
  assert.equal(await hasPoints(), false, "a sign-in newer than the points one is stored, as before");
});

test("a yes counts only from our own page, with this browser's cookie, for the account it named", async (t) => {
  const { env } = environment();
  twitch(t);
  const cookie = await ask(env);
  assert.equal(
    (await confirm(env, cookie, "POST", `?user=55&terms=${TERMS_VERSION}`, "https://evil.example")).status,
    403,
  );
  assert.equal((await confirm(env, cookie, "POST", `?user=56&terms=${TERMS_VERSION}`)).status, 409);
  assert.equal((await confirm(env, cookie, "POST")).status, 409);
  assert.equal((await confirm(env, "", "POST", `?user=55&terms=${TERMS_VERSION}`)).body.to, "/start/?error=expired");
  assert.equal(await record(env, "channel:nightowl"), null);
  assert.equal((await confirm(env, cookie)).body.user.id, "55", "a refused yes leaves the question open");
});

test("the waiting sign-up is sealed, and a channel already on PixFray is named as known", async (t) => {
  const { env, held } = environment();
  await record(env, "channel:nightowl", { id: "55", login: "nightowl", enabledAt: 1 }, Date.now() + DAY);
  twitch(t);
  const cookie = await ask(env);
  assert.equal(held.length, 1);
  assert.equal(JSON.stringify(held).includes("secret-token"), false);
  assert.equal((await confirm(env, cookie)).body.known, true);
});

test("a yes that hits a storage failure can be pressed again", async (t) => {
  const { env, store } = environment();
  twitch(t);
  const cookie = await ask(env);
  const write = store.write.bind(store);
  store.write = (key, value, expires) => {
    if (key.startsWith("channel:")) throw new Error("storage down");
    return write(key, value, expires);
  };
  assert.ok((await confirm(env, cookie, "POST", `?user=55&terms=${TERMS_VERSION}`)).status >= 500);
  store.write = write;
  assert.equal(
    (await confirm(env, cookie, "POST", `?user=55&terms=${TERMS_VERSION}`)).body.to,
    "/admin/?channel=nightowl&signed_in=1#chat",
  );
});

/** Holds the past-broadcast lookup open, so a yes stops in the middle until release(). */
function holdVideos(t: TestContext) {
  const answer = globalThis.fetch,
    gate = Promise.withResolvers<void>(),
    reached = Promise.withResolvers<void>();
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).includes("/helix/videos")) {
      reached.resolve();
      await gate.promise;
    }
    return answer(url, init);
  });
  return { reached: reached.promise, release: gate.resolve };
}

test("one press acts: a second yes and a cancel during a yes do nothing and say so", async (t) => {
  const { env, store } = environment();
  twitch(t);
  const cookie = await ask(env),
    videos = holdVideos(t),
    first = confirm(env, cookie, "POST", `?user=55&terms=${TERMS_VERSION}`);
  await videos.reached;
  assert.deepEqual((await confirm(env, cookie, "POST", "?cancel=1")).body, { forgotten: false });
  assert.equal(
    (await confirm(env, cookie, "POST", `?user=55&terms=${TERMS_VERSION}`)).body.to,
    "/start/?error=expired",
  );
  videos.release();
  assert.equal((await first).body.to, "/admin/?channel=nightowl&signed_in=1#chat");
  assert.equal(store.sumSteps().signin, 1);
});

test("the session is as old as the Twitch sign-in, and a retry never extends the 10 minutes", async (t) => {
  const { env, store } = environment();
  twitch(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const asked = Date.now(),
    cookie = await ask(env),
    write = store.write.bind(store),
    kept: number[] = [],
    sessions: unknown[] = [];
  store.write = (key, value, expires) => {
    if (key.startsWith("channel:")) throw new Error("storage down");
    if (key.startsWith("confirm:")) kept.push(expires);
    return write(key, value, expires);
  };
  t.mock.timers.tick(5 * 60000);
  assert.ok((await confirm(env, cookie, "POST", `?user=55&terms=${TERMS_VERSION}`)).status >= 500);
  assert.deepEqual(kept, [asked + 600000]);
  store.write = (key, value, expires) => {
    if (key.startsWith("session:")) sessions.push(value);
    return write(key, value, expires);
  };
  t.mock.timers.tick(4 * 60000);
  await confirm(env, cookie, "POST", `?user=55&terms=${TERMS_VERSION}`);
  // as: startSession writes a Session
  assert.equal((sessions[0] as Session).signedInAt, asked);
  // the sign-up asked Twitch to verify, so its session is verified at the same moment
  assert.equal((sessions[0] as Session).verifiedAt, asked);
});

// A channel the owner has not approved yet: held, with the reason it was held.
const heldForReview = {
  id: "55",
  login: "nightowl",
  enabledAt: 1,
  pausedAt: 1,
  pausedBy: "owner",
  review: { reasons: ["new"], at: 1 },
};

test("a channel held for approval is named as waiting", async (t) => {
  const { env } = environment();
  const held = heldForReview;
  await record(env, "channel:nightowl", held, Date.now() + DAY);
  twitch(t);
  const cookie = await ask(env);
  assert.deepEqual((await confirm(env, cookie)).body, {
    user: WRONG,
    known: true,
    waiting: true,
    termsNeeded: true,
    termsVersion: TERMS_VERSION,
    platform: "twitch",
    channel: "nightowl",
  });
  assert.equal((await confirm(env, cookie, "POST", `?user=55&terms=${TERMS_VERSION}`)).body.to, "/start/?error=review");
});

/** The sign-up lines printed from now on, without their `log` field. */
function signUpLines(t: TestContext) {
  const printed: string[] = [];
  t.mock.method(console, "log", (line: unknown) => void printed.push(String(line)));
  return () =>
    printed
      .splice(0)
      .filter((line) => line.startsWith('{"log":"signup"'))
      .map((line) => {
        assert.doesNotMatch(line, /secret-token|"55"/, "never a token or an account id");
        const { log: _log, ...rest } = JSON.parse(line);
        return rest;
      });
}

test("each step of a sign-up prints one line, with the channel once Twitch has named it", async (t) => {
  const { env } = environment();
  twitch(t);
  const lines = signUpLines(t),
    channel = "nightowl";
  const cookie = await ask(env);
  assert.deepEqual(lines(), [{ message: "sent_to_twitch" }, { message: "asked", channel }]);
  await confirm(env, cookie);
  assert.deepEqual(lines(), [{ message: "shown", channel, known: false, waiting: false }]);
  await confirm(env, cookie, "POST", `?user=56&terms=${TERMS_VERSION}`);
  assert.deepEqual(lines(), [{ message: "other_account", channel }]);
  await confirm(env, cookie, "POST", `?user=55&terms=${TERMS_VERSION}`);
  assert.deepEqual(lines(), [{ message: "done", channel, new: true, bot: "not_asked" }]);
  await confirm(env, cookie, "POST", `?user=55&terms=${TERMS_VERSION}`);
  await confirm(env, "");
  await confirm(env, cookie, "POST", "?cancel=1");
  assert.deepEqual(lines(), [
    { message: "not_waiting", on: "yes", cookie: true },
    { message: "not_waiting", on: "page", cookie: false },
    { message: "not_waiting", on: "cancel", cookie: true },
  ]);
  const again = await ask(env);
  lines();
  await confirm(env, again, "POST", "?cancel=1");
  assert.deepEqual(lines(), [{ message: "cancelled" }]);
  await confirm(env, await ask(env), "POST", `?user=55&terms=${TERMS_VERSION}`);
  assert.deepEqual(lines().at(-1), { message: "done", channel, new: false, bot: "not_asked" });
});

test("a sign-up that stops prints why: at Twitch, on the way back, held for approval, or our own error", async (t) => {
  const { env, store } = environment();
  twitch(t);
  const lines = signUpLines(t);
  const back = async (query: string, login = "?signup=1", withCookie = true) => {
    const to = must((await worker.fetch(new Request(ORIGIN + "/auth/login" + login), env)).headers.get("Location"));
    const state = must(new URL(to).searchParams.get("state"));
    lines();
    const headers = { Cookie: withCookie ? "__Host-mini_oauth=" + state : "" };
    await worker.fetch(new Request(ORIGIN + "/auth/callback?state=" + state + query, { headers }), env);
    return lines();
  };
  const refused = (reason: string) => [{ message: "refused", reason }];
  assert.deepEqual(await back("&error=access_denied"), refused("denied"));
  assert.deepEqual(await back("&error=server_error"), refused("failed"));
  assert.deepEqual(await back("&code=c", "?signup=1", false), refused("state_mismatch"));
  assert.deepEqual(await back("&code=c", "?channel=nesszerra", false), [], "another sign-in isn't a sign-up");
  const answer = globalThis.fetch;
  for (const [path, reason] of [
    ["/oauth2/token", "token_exchange"],
    ["/oauth2/validate", "identity_check"],
  ] as const) {
    const broken = t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) =>
      String(url).endsWith(path) ? new Response("no", { status: 500 }) : answer(url, init),
    );
    assert.deepEqual(await back("&code=c"), refused(reason));
    assert.deepEqual(await back("&code=c", "?channel=nesszerra"), [], "another sign-in isn't a sign-up");
    broken.mock.restore();
  }

  const cookie = await ask(env),
    write = store.write.bind(store);
  store.write = (key, value, expires) => {
    if (key.startsWith("channel:")) throw new Error("storage down");
    return write(key, value, expires);
  };
  lines();
  await confirm(env, cookie, "POST", `?user=55&terms=${TERMS_VERSION}`);
  assert.deepEqual(lines(), [{ message: "yes_failed", channel: "nightowl" }]);
  store.write = write;
  await record(env, "channel:nightowl", heldForReview, Date.now() + DAY);
  await confirm(env, cookie, "POST", `?user=55&terms=${TERMS_VERSION}`);
  assert.deepEqual(lines(), [{ message: "refused", channel: "nightowl", reason: "review" }]);
});
