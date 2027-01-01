// Kick OAuth 2.1 (PKCE S256) sign-in, sign-up, eligibility and platform isolation. Every Kick/Twitch call is a fake.
// Run with: node --import ./tests/register.ts --test tests/kick-auth.test.ts
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { unseal } from "../server/auth.ts";
import { forgetChannel } from "../server/channels.ts";
import { pkceChallenge } from "../server/kick-auth.ts";
import { forgetKickCaches } from "../server/kick.ts";
import { TERMS_VERSION } from "../server/terms.ts";
import { asEnv, must } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import { ORIGIN, SECRETS, call, memoryAuth, namespace, req, signIn, signedIn, status } from "./worker-fakes.ts";

const KICK = {
  ENABLED_PLATFORMS: "kick",
  KICK_CLIENT_ID: "kick-app",
  KICK_CLIENT_SECRET: "kick-secret",
  PUBLIC_ORIGIN: ORIGIN,
};
const CHANNEL = "kick:demo_ch";

function environment(extra: Record<string, unknown> = {}) {
  forgetChannel();
  forgetKickCaches();
  const entries = new Map<string, Loose>(),
    forwarded: { channel: string; url: string; init: Loose }[] = [];
  const env = asEnv({
    ...SECRETS,
    AUTH: memoryAuth(entries),
    ASSETS: { fetch: async () => new Response("page") },
    ROOMS: namespace(async (channel, url, init) => {
      forwarded.push({ channel, url, init });
      if (new URL(url).pathname === "/chat") {
        if (init.method === "POST") return Response.json({ ok: true });
        return Response.json({
          connected: false,
          source: "",
          status: "not_connected",
          subscriptionId: "",
          createdAt: 0,
          lastNotificationAt: 0,
          lastRevocationReason: "",
          checkedAt: 0,
        });
      }
      return Response.json(init.body ? JSON.parse(String(init.body)) : { channel });
    }),
    ...extra,
  });
  return { env, entries, forwarded };
}
type Fixture = ReturnType<typeof environment>;

type KickAccount = {
  userId: number;
  name: string;
  slug?: string;
  activeSubscribers?: number | null;
  channelsFail?: boolean;
  scopes?: string[];
  introspect?: () => Response | null;
  tokenFail?: boolean;
};
type Seen = { url: URL; method: string; headers: Headers; rawBody: string };

function kickApi(t: TestContext, account: KickAccount) {
  const calls: Seen[] = [];
  const scopes = account.scopes ?? ["user:read", "channel:read", "chat:write", "events:subscribe"];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input)),
      method = init.method || "GET",
      headers = new Headers(init.headers),
      rawBody = init.body === undefined ? "" : String(init.body);
    calls.push({ url, method, headers, rawBody });
    if (url.host === "id.kick.com" && url.pathname === "/oauth/token" && method === "POST") {
      const form = new URLSearchParams(rawBody);
      if (form.get("grant_type") === "client_credentials")
        return Response.json({ access_token: "app-token", expires_in: 3600, scope: "" });
      if (account.tokenFail) return new Response("", { status: 500 });
      return Response.json({
        access_token: "kick-access",
        refresh_token: "kick-refresh",
        expires_in: 3600,
        token_type: "Bearer",
        scope: scopes.join(" "),
      });
    }
    if (url.host === "id.kick.com" && url.pathname === "/oauth/token/introspect" && method === "POST") {
      const custom = account.introspect?.();
      if (custom) return custom;
      return Response.json({
        data: {
          active: true,
          client_id: "kick-app",
          token_type: "user",
          scope: scopes.join(" "),
          exp: Math.floor(Date.now() / 1000) + 3600,
        },
        message: "OK",
      });
    }
    if (url.host === "api.kick.com" && url.pathname === "/public/v1/users" && method === "GET")
      return Response.json({ data: [{ user_id: account.userId, name: account.name }] });
    if (url.host === "api.kick.com" && url.pathname === "/public/v1/channels" && method === "GET") {
      if (account.channelsFail) return new Response("", { status: 500 });
      return Response.json({
        data: [
          {
            broadcaster_user_id: account.userId,
            slug: account.slug ?? account.name.toLowerCase(),
            ...(account.activeSubscribers !== null ? { active_subscribers_count: account.activeSubscribers ?? 5 } : {}),
          },
        ],
      });
    }
    if (url.host === "api.kick.com" && url.pathname === "/public/v1/events/subscriptions") {
      if (method === "GET") return Response.json({ data: [] });
      if (method === "POST")
        return Response.json({ data: [{ name: "chat.message.sent", version: 1, subscription_id: "sub-1" }] });
      if (method === "DELETE") return new Response(null, { status: 204 });
    }
    throw new Error("unexpected fetch " + method + " " + url.href);
  });
  return calls;
}

const location = (r: Response) => new URL(must(r.headers.get("Location")), ORIGIN);
const stateOf = (r: Response) => must(location(r).searchParams.get("state"));
const namedCookie = (r: Response | Headers, name: string) => {
  const list = r instanceof Headers ? r.getSetCookie() : r.headers.getSetCookie();
  return must(list.find((c) => c.startsWith(name + "="))).split(";")[0] ?? "";
};
const kickCallback = (env: Fixture["env"], state: string, query = "code=c") =>
  worker.fetch(
    new Request(ORIGIN + "/auth/kick/callback?" + query + "&state=" + state, {
      headers: { Cookie: "__Host-mini_oauth=" + state },
    }),
    env,
  );
const confirm = async (env: Fixture["env"], Cookie: string, method = "GET", query = "") => {
  const r = await worker.fetch(
    new Request(ORIGIN + "/auth/confirm" + query, { method, headers: { Cookie, Origin: ORIGIN } }),
    env,
  );
  return { status: r.status, body: await r.json<Loose>(), headers: r.headers };
};

async function kickViewer(env: Fixture["env"], query = "channel=kick:demo_ch&next=/") {
  const login = await worker.fetch(req("/auth/kick/login?" + query), env);
  assert.equal(login.status, 302);
  const back = await kickCallback(env, stateOf(login));
  assert.equal(back.status, 303);
  return namedCookie(back, "__Host-mini_session");
}

async function kickSignUpStart(env: Fixture["env"], userId: number) {
  const login = await worker.fetch(req("/auth/kick/login?signup=1"), env);
  assert.equal(login.status, 302);
  const back = await kickCallback(env, stateOf(login));
  assert.equal(back.status, 303);
  assert.equal(back.headers.get("Location"), "/start/?confirm=1");
  const cookie = namedCookie(back, "__Host-pixfray_confirm");
  const shown = await confirm(env, cookie);
  assert.equal(shown.status, 200);
  const yes = await confirm(env, cookie, "POST", "?user=kick:" + userId + "&terms=" + TERMS_VERSION);
  return { back, cookie, shown, yes };
}

test("Kick disabled answers 404 on its auth routes and /api/session says kickEnabled false", async () => {
  const f = environment({ KICK_CLIENT_ID: "kick-app", KICK_CLIENT_SECRET: "kick-secret" });
  assert.equal(await status(f.env, "/auth/kick/login?channel=" + CHANNEL), 404);
  assert.equal(await status(f.env, "/auth/kick/callback?state=x"), 404);
  const session = await call(f.env, "/api/session");
  assert.equal(session.status, 200);
  assert.equal(session.body.kickEnabled, false);
});

test("Kick enabled without client secrets answers 503 and leaves Twitch sign-in working", async () => {
  const f = environment({ ENABLED_PLATFORMS: "kick" });
  const login = await call(f.env, "/auth/kick/login?channel=" + CHANNEL);
  assert.equal(login.status, 503);
  assert.match(login.body.error, /not set up yet/);
  const session = await call(f.env, "/api/session");
  assert.equal(session.body.kickEnabled, true);
  assert.equal(session.body.kickConfigured, false);
  const twitch = await worker.fetch(req("/auth/login?channel=nesszerra"), f.env);
  assert.equal(twitch.status, 302);
  assert.equal(location(twitch).hostname, "id.twitch.tv");
});

test("Kick viewer sign-in verifies PKCE, exchanges the exact redirect_uri, signs in and signs out", async (t) => {
  const f = environment(KICK);
  f.entries.set("channel:" + CHANNEL, { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1 });
  const calls = kickApi(t, { userId: 101, name: "Viewer" });
  const login = await worker.fetch(req("/auth/kick/login?channel=kick:demo_ch&next=/"), f.env);
  assert.equal(login.status, 302);
  assert.equal(calls.length, 0, "starting sign-in calls no upstream");
  const target = location(login),
    params = target.searchParams,
    state = must(params.get("state")),
    challenge = must(params.get("code_challenge"));
  assert.equal(target.origin + target.pathname, "https://id.kick.com/oauth/authorize");
  assert.equal(params.get("client_id"), "kick-app");
  assert.equal(params.get("response_type"), "code");
  assert.equal(params.get("redirect_uri"), ORIGIN + "/auth/kick/callback");
  assert.equal(params.get("scope"), "user:read");
  assert.equal(params.get("code_challenge_method"), "S256");
  const setCookie = must(login.headers.get("Set-Cookie"));
  assert.ok(setCookie.startsWith("__Host-mini_oauth=" + state));
  assert.match(setCookie, /Max-Age=600/);
  const back = await kickCallback(f.env, state, "code=code-1");
  assert.equal(back.status, 303);
  assert.equal(back.headers.get("Location"), "/?channel=kick%3Ademo_ch&signed_in=1");
  const tokenCall = must(
    calls.find(
      (c) =>
        c.url.pathname === "/oauth/token" &&
        c.method === "POST" &&
        new URLSearchParams(c.rawBody).get("grant_type") === "authorization_code",
    ),
  );
  const form = new URLSearchParams(tokenCall.rawBody),
    verifier = must(form.get("code_verifier"));
  assert.equal(form.get("code"), "code-1");
  assert.equal(form.get("client_id"), "kick-app");
  assert.equal(form.get("client_secret"), "kick-secret");
  assert.equal(form.get("redirect_uri"), ORIGIN + "/auth/kick/callback");
  assert.equal(verifier.length, 43);
  assert.equal(await pkceChallenge(verifier), challenge);
  const introspect = must(calls.find((c) => c.url.pathname === "/oauth/token/introspect"));
  assert.equal(introspect.method, "POST");
  assert.equal(introspect.headers.get("Authorization"), "Bearer kick-access");
  const users = must(calls.find((c) => c.url.pathname === "/public/v1/users"));
  assert.equal(users.headers.get("Authorization"), "Bearer kick-access");
  assert.equal(
    calls.some((c) => c.url.pathname === "/public/v1/channels"),
    false,
    "viewer sign-in does not need channels",
  );
  const session = namedCookie(back, "__Host-mini_session");
  assert.ok(session.startsWith("__Host-mini_session="));
  assert.ok(back.headers.getSetCookie().some((c) => c.startsWith("__Host-mini_oauth=;") && /Max-Age=0/.test(c)));
  const me = await call(f.env, "/api/session", "GET", undefined, session);
  assert.equal(me.body.user.id, "kick:101");
  assert.equal(me.body.user.platform, "kick");
  assert.equal(me.body.user.login, "viewer");
  assert.equal(me.body.kickEnabled, true);
  assert.equal(me.body.kickConfigured, true);
  assert.equal((await call(f.env, "/auth/logout", "POST", undefined, session)).status, 200);
  assert.equal((await call(f.env, "/api/session", "GET", undefined, session)).body.user, null);
  const again = await kickViewer(f.env);
  assert.equal((await call(f.env, "/auth/logout-everywhere", "POST", undefined, again)).status, 200);
  assert.equal((await call(f.env, "/api/session", "GET", undefined, again)).body.user, null);
});

test("Kick admin sign-in with next=/admin/?channel=... looks up the channel and admits only the broadcaster", async (t) => {
  const f = environment(KICK);
  const adminChannel = "kick:foo-bar";
  f.entries.set("channel:" + adminChannel, { id: "kick:99", login: "foo-bar", platform: "kick", enabledAt: 1 });
  const account: KickAccount = { userId: 99, name: "foo_bar", slug: "foo-bar" };
  const calls = kickApi(t, account);
  const next = encodeURIComponent("/admin/?channel=" + adminChannel);
  const login = await worker.fetch(req("/auth/kick/login?next=" + next), f.env);
  assert.equal(login.status, 302);
  assert.equal(location(login).searchParams.get("scope"), "user:read channel:read");
  const back = await kickCallback(f.env, stateOf(login));
  assert.equal(back.status, 303);
  assert.equal(back.headers.get("Location"), "/admin/?channel=kick%3Afoo-bar&signed_in=1");
  assert.ok(
    calls.some((c) => c.url.pathname === "/public/v1/channels"),
    "admin sign-in looks up channels",
  );
  const session = namedCookie(back, "__Host-mini_session");
  const view = await call(f.env, "/api/admin/" + adminChannel, "GET", undefined, session);
  assert.equal(view.status, 200, JSON.stringify(view.body));
  account.userId = 101;
  account.name = "other_user";
  account.slug = "other-user";
  const otherLogin = await worker.fetch(req("/auth/kick/login?next=" + next), f.env);
  assert.equal(otherLogin.status, 302);
  const otherBack = await kickCallback(f.env, stateOf(otherLogin));
  assert.equal(otherBack.status, 303);
  const otherSession = namedCookie(otherBack, "__Host-mini_session");
  assert.equal((await call(f.env, "/api/admin/" + adminChannel, "GET", undefined, otherSession)).status, 403);
});

test("Kick viewer sign-in on 127.0.0.1 puts the sacrificial redirect before redirect_uri", async (t) => {
  const f = environment({ ...KICK, PUBLIC_ORIGIN: "http://127.0.0.1:8787" });
  f.entries.set("channel:" + CHANNEL, { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1 });
  const calls = kickApi(t, { userId: 101, name: "Viewer" });
  const login = await worker.fetch(req("/auth/kick/login?channel=kick:demo_ch"), f.env);
  assert.equal(login.status, 302);
  const href = must(login.headers.get("Location"));
  assert.ok(href.indexOf("redirect=127.0.0.1") >= 0);
  assert.ok(href.indexOf("redirect=127.0.0.1") < href.indexOf("redirect_uri="));
  const target = new URL(href);
  assert.equal(target.searchParams.get("redirect_uri"), "http://127.0.0.1:8787/auth/kick/callback");
  const back = await kickCallback(f.env, stateOf(login));
  assert.equal(back.status, 303);
  const tokenCall = must(
    calls.find(
      (c) =>
        c.url.pathname === "/oauth/token" && new URLSearchParams(c.rawBody).get("grant_type") === "authorization_code",
    ),
  );
  assert.equal(new URLSearchParams(tokenCall.rawBody).get("redirect_uri"), "http://127.0.0.1:8787/auth/kick/callback");
});

test("Kick and Twitch callback states cannot be replayed on the other callback", async (t) => {
  const f = environment(KICK);
  f.entries.set("channel:" + CHANNEL, { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1 });
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("no upstream call expected");
  });
  const kickLogin = await worker.fetch(req("/auth/kick/login?channel=" + CHANNEL), f.env);
  const kickState = stateOf(kickLogin);
  const onTwitch = await worker.fetch(
    new Request(ORIGIN + "/auth/callback?code=c&state=" + kickState, {
      headers: { Cookie: "__Host-mini_oauth=" + kickState },
    }),
    f.env,
  );
  assert.equal(onTwitch.status, 400);
  assert.equal((await onTwitch.json<Loose>()).error, "OAuth state mismatch. Restart sign-in.");
  const twitchLogin = await worker.fetch(req("/auth/login?channel=nesszerra"), f.env);
  const twitchState = stateOf(twitchLogin);
  const onKick = await kickCallback(f.env, twitchState);
  assert.equal(onKick.status, 400);
});

test("Kick login refuses a Twitch channel and a Kick channel that is not enabled", async () => {
  const f = environment(KICK);
  const twitch = await call(f.env, "/auth/kick/login?channel=nesszerra");
  assert.equal(twitch.status, 400);
  assert.equal(twitch.body.error, "Use Twitch sign-in for Twitch channels");
  const disabled = await call(f.env, "/auth/kick/login?channel=kick:not_enabled");
  assert.equal(disabled.status, 403);
  const botTwitch = await call(f.env, "/auth/kick/login?connect=bot&channel=nesszerra");
  assert.equal(botTwitch.status, 400);
  const botDisabled = await call(f.env, "/auth/kick/login?connect=bot&channel=kick:not_enabled");
  assert.equal(botDisabled.status, 403);
});

test("Kick streamer sign-up confirms the channel, pact and terms, then subscribes chat and signs in", async (t) => {
  const f = environment(KICK);
  const calls = kickApi(t, { userId: 99, name: "Demo_Ch", slug: "demo_ch", activeSubscribers: 3 });
  const login = await worker.fetch(req("/auth/kick/login?signup=1"), f.env);
  assert.equal(login.status, 302);
  const params = location(login).searchParams;
  assert.equal(params.get("scope"), "user:read channel:read chat:write events:subscribe");
  assert.equal(params.get("code_challenge_method"), "S256");
  const back = await kickCallback(f.env, stateOf(login));
  assert.equal(back.status, 303);
  assert.equal(back.headers.get("Location"), "/start/?confirm=1");
  const cookie = namedCookie(back, "__Host-pixfray_confirm");
  assert.ok(cookie.startsWith("__Host-pixfray_confirm="));
  assert.equal(
    back.headers.getSetCookie().some((c) => c.startsWith("__Host-mini_session=")),
    false,
    "no session before the yes",
  );
  assert.equal(f.entries.has("channel:" + CHANNEL), false);
  const shown = await confirm(f.env, cookie);
  assert.deepEqual(shown.body, {
    user: { id: "kick:99", login: "demo_ch", displayName: "Demo_Ch" },
    known: false,
    waiting: false,
    termsNeeded: true,
    termsVersion: TERMS_VERSION,
    platform: "kick",
    channel: CHANNEL,
  });
  const missing = await confirm(f.env, cookie, "POST", "?user=kick:99");
  assert.equal(missing.status, 400);
  assert.equal(missing.body.reason, "terms_required");
  const yes = await confirm(f.env, cookie, "POST", "?user=kick:99&terms=" + TERMS_VERSION);
  assert.equal(yes.status, 200);
  assert.equal(yes.body.to, "/admin/?channel=kick%3Ademo_ch&signed_in=1&bot=joined#chat");
  const channel = must(f.entries.get("channel:" + CHANNEL));
  assert.equal(channel.id, "kick:99");
  assert.equal(channel.login, "demo_ch");
  assert.equal(channel.platform, "kick");
  assert.equal(channel.pausedAt, undefined);
  const terms = must(f.entries.get("terms:kick:99"));
  assert.equal(terms.version, TERMS_VERSION);
  assert.equal(terms.where, "signup");
  const sealed = must(f.entries.get("broadcaster:" + CHANNEL));
  const token = await unseal<Loose>(f.env, sealed);
  assert.equal(token.access_token, "kick-access");
  assert.equal(token.userId, "kick:99");
  assert.equal(token.nativeId, "99");
  assert.equal(token.slug, "demo_ch");
  const subscribe = must(
    calls.find((c) => c.url.pathname === "/public/v1/events/subscriptions" && c.method === "POST"),
  );
  assert.equal(subscribe.headers.get("Authorization"), "Bearer kick-access");
  const posted = JSON.parse(subscribe.rawBody);
  assert.deepEqual(posted.events, [{ name: "chat.message.sent", version: 1 }]);
  assert.equal(posted.method, "webhook");
  const session = namedCookie(yes.headers, "__Host-mini_session");
  const me = await call(f.env, "/api/session", "GET", undefined, session);
  assert.equal(me.body.user.id, "kick:99");
  assert.equal(me.body.user.platform, "kick");
});

test("Kick sign-up with no active subscribers waits for owner review without a session or token", async (t) => {
  const f = environment(KICK);
  const calls = kickApi(t, { userId: 99, name: "Demo_Ch", slug: "demo_ch", activeSubscribers: 0 });
  const { yes } = await kickSignUpStart(f.env, 99);
  assert.equal(yes.status, 200);
  assert.equal(yes.body.to, "/start/?error=review&platform=kick");
  assert.equal(
    yes.headers.getSetCookie().some((c) => c.startsWith("__Host-mini_session=")),
    false,
  );
  const channel = must(f.entries.get("channel:" + CHANNEL));
  assert.equal(channel.pausedBy, "owner");
  assert.deepEqual(channel.review.reasons, ["kick_no_subscribers"]);
  assert.equal(f.entries.has("broadcaster:" + CHANNEL), false);
  assert.equal(
    calls.some((c) => c.url.pathname === "/public/v1/events/subscriptions" && c.method === "POST"),
    false,
  );
});

test("Kick sign-up with a failed channel lookup is refused as failed and holds nothing", async (t) => {
  const f = environment(KICK);
  const logged: string[] = [];
  t.mock.method(console, "log", (line: unknown) => void logged.push(String(line)));
  kickApi(t, { userId: 98, name: "Other_Ch", slug: "other_ch", channelsFail: true });
  const login = await worker.fetch(req("/auth/kick/login?signup=1"), f.env);
  assert.equal(login.status, 302);
  const back = await kickCallback(f.env, stateOf(login));
  assert.equal(back.status, 303);
  assert.equal(back.headers.get("Location"), "/start/?error=failed&platform=kick");
  assert.equal(
    back.headers.getSetCookie().some((c) => c.startsWith("__Host-pixfray_confirm=")),
    false,
    "no confirm cookie",
  );
  assert.equal(
    [...f.entries.keys()].some((k) => k.startsWith("confirm:") || k.startsWith("channel:")),
    false,
    "nothing held or turned on",
  );
  assert.ok(
    logged.some((line) => {
      const o: Loose = JSON.parse(line);
      return o.log === "signup" && o.message === "refused" && o.reason === "failed";
    }),
    "logs refused failed",
  );
});

test("Kick sign-up with an empty channel slug is refused as failed and holds nothing", async (t) => {
  const f = environment(KICK);
  const logged: string[] = [];
  t.mock.method(console, "log", (line: unknown) => void logged.push(String(line)));
  kickApi(t, { userId: 98, name: "Other_Ch", slug: "", activeSubscribers: 3 });
  const login = await worker.fetch(req("/auth/kick/login?signup=1"), f.env);
  assert.equal(login.status, 302);
  const back = await kickCallback(f.env, stateOf(login));
  assert.equal(back.status, 303);
  assert.equal(back.headers.get("Location"), "/start/?error=failed&platform=kick");
  assert.equal(
    back.headers.getSetCookie().some((c) => c.startsWith("__Host-pixfray_confirm=")),
    false,
  );
  assert.equal(
    [...f.entries.keys()].some((k) => k.startsWith("confirm:") || k.startsWith("channel:")),
    false,
  );
  assert.ok(
    logged.some((line) => {
      const o: Loose = JSON.parse(line);
      return o.log === "signup" && o.message === "refused" && o.reason === "failed";
    }),
  );
});

test("Kick sign-up without active_subscribers_count is held as kick_unchecked and finishes after owner approval", async (t) => {
  const f = environment(KICK);
  const calls = kickApi(t, { userId: 98, name: "Other_Ch", slug: "other_ch", activeSubscribers: null });
  const first = await kickSignUpStart(f.env, 98);
  assert.equal(first.yes.body.to, "/start/?error=review&platform=kick");
  const channelKey = "kick:other_ch";
  let channel = must(f.entries.get("channel:" + channelKey));
  assert.equal(channel.pausedBy, "owner");
  assert.deepEqual(channel.review.reasons, ["kick_unchecked"]);
  assert.equal(f.entries.has("broadcaster:" + channelKey), false);
  assert.equal(
    first.yes.headers.getSetCookie().some((c) => c.startsWith("__Host-mini_session=")),
    false,
  );
  const owner = await signedIn(f, true);
  const resumed = await call(f.env, "/api/dev/channels", "POST", { action: "resume", login: channelKey }, owner);
  assert.equal(resumed.status, 200);
  channel = must(f.entries.get("channel:" + channelKey));
  assert.equal(channel.pausedAt, undefined);
  assert.equal(channel.review, undefined);
  const again = await kickSignUpStart(f.env, 98);
  assert.equal(again.yes.status, 200);
  assert.equal(again.yes.body.to, "/admin/?channel=kick%3Aother_ch&signed_in=1&bot=joined#chat");
  const session = namedCookie(again.yes.headers, "__Host-mini_session");
  const me = await call(f.env, "/api/session", "GET", undefined, session);
  assert.equal(me.body.user.id, "kick:98");
  assert.equal(me.body.user.platform, "kick");
  assert.ok(
    calls.some((c) => c.url.pathname === "/public/v1/events/subscriptions" && c.method === "POST"),
    "chat subscribed after approval",
  );
});

test("Kick and Twitch sessions cannot save profiles or manage the other platform's channels", async (t) => {
  const f = environment(KICK);
  f.entries.set("channel:" + CHANNEL, { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1 });
  kickApi(t, { userId: 101, name: "Viewer" });
  const kickSession = await kickViewer(f.env);
  const twitchSession = await signIn(f.env, { id: "2", login: "viewer", displayName: "Viewer" });
  const look = { avatar: "player", color: "#ffffff", defaultAbility: "strike" };
  const kickOnTwitchProfile = await call(f.env, "/api/profile/nesszerra", "POST", look, kickSession);
  assert.equal(kickOnTwitchProfile.status, 403);
  const kickOnTwitchAdmin = await call(f.env, "/api/admin/nesszerra", "POST", { action: "pauseChannel" }, kickSession);
  assert.equal(kickOnTwitchAdmin.status, 403);
  const twitchOnKickProfile = await call(f.env, "/api/profile/" + CHANNEL, "POST", look, twitchSession);
  assert.equal(twitchOnKickProfile.status, 403);
  const twitchOnKickAdmin = await call(
    f.env,
    "/api/admin/" + CHANNEL,
    "POST",
    { action: "pauseChannel" },
    twitchSession,
  );
  assert.equal(twitchOnKickAdmin.status, 403);
  assert.equal(f.forwarded.length, 0);
  assert.equal(must(f.entries.get("channel:" + CHANNEL)).pausedAt, undefined);
});

test("diagnostics reports Kick enabled and configured after deployedVersion", async (t) => {
  const f = environment(KICK);
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("offline");
  });
  const owner = await signedIn(f, true);
  const r = await call(f.env, "/api/dev/diagnostics", "GET", undefined, owner);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body.worker).slice(0, 3), ["version", "twitchConfigured", "productionEnabled"]);
  assert.equal(r.body.worker.kickEnabled, true);
  assert.equal(r.body.worker.kickConfigured, true);
  assert.ok(Object.keys(r.body.worker).indexOf("kickEnabled") > Object.keys(r.body.worker).indexOf("deployedVersion"));
});
