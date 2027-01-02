import test from "node:test";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import worker from "../server/worker.ts";
import { access, digest, record, seal, unseal, openState, safeNext, CONNECT_SCOPES } from "../server/auth.ts";
import { isBroadcaster } from "../server/channels.ts";
import { PAGE_CSP, START_CSP } from "../server/security.ts";
import { opensStart } from "../server/setup-steps.ts";
import { INTERNAL_HEADER, OLD_INTERNAL_HEADER } from "../server/internal-key.ts";
import { asEnv, must, type Loose } from "./fakes.ts";
import { ORIGIN, OWNER, SECRETS, memoryAuth, namespace, signIn, signedIn, req, call, status } from "./worker-fakes.ts";
import { builtinIds, sqliteAuth, twitchSignIn, type StubInit } from "./worker-fakes.ts";

// An in-memory AuthStore and rooms that echo the body they were sent; `forwarded` lists the room calls.
function environment(extra: Record<string, unknown> = {}) {
  // entries hold whatever JSON the Worker stored; tests read them by property
  const entries = new Map<string, Loose>(),
    forwarded: { channel: string; url: string; init: StubInit }[] = [];
  const env = asEnv({
    ...SECRETS,
    AUTH: memoryAuth(entries),
    ROOMS: namespace(async (channel, url, init) => {
      forwarded.push({ channel, url, init });
      if (new URL(url).pathname === "/catalog") return Response.json([]);
      return Response.json(init.body ? JSON.parse(init.body) : { channel });
    }),
    ASSETS: { fetch: async () => Response.json([{ id: "player" }]) },
    ...extra,
  });
  return { env, entries, forwarded };
}
type Fixture = ReturnType<typeof environment>;
const MIO = { id: "7", login: "miolafff", displayName: "miolafff" };
const location = (r: Response) => new URL(must(r.headers.get("Location")), ORIGIN);
// openState reads a missing state as empty; a login always sets one
const stateOf = (r: Response) => location(r).searchParams.get("state") as string;
// a fake asset binding that echoes the path it was asked for
const ECHO = { ASSETS: { fetch: async (r: Request) => new Response("asset " + new URL(r.url).pathname) } };

test("cross-origin writes and unsigned profile writes are rejected", async () => {
  const f = environment(),
    body = { avatar: "player" };
  assert.equal(
    await status(f.env, "/api/profile/nesszerra", "POST", body, undefined, { Origin: "https://evil.example" }),
    403,
  );
  assert.equal(await status(f.env, "/api/profile/nesszerra", "POST", body), 401);
  assert.equal(f.forwarded.length, 0);
});
test("profile identity is derived from session, ignoring forged user IDs", async () => {
  const f = environment(),
    cookie = await signedIn(f);
  const forged = { userId: "1", username: "nesszerra", avatar: "player", color: "#ffffff", defaultAbility: "heal" };
  const r = await call(f.env, "/api/profile/nesszerra", "POST", forged, cookie);
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.userId, r.body.username], ["2", "viewer"]);
  const sent = new Headers(must(f.forwarded.at(-1)).init.headers);
  assert.equal(sent.get(INTERNAL_HEADER), f.env.INTERNAL_SECRET);
  assert.equal(sent.get(OLD_INTERNAL_HEADER), null, "logs would show the secret under the old name");
});
test("channels that are not enabled stay inaccessible", async () => {
  const f = environment(),
    cookie = await signedIn(f, true);
  assert.equal(await status(f.env, "/api/state/somechannel", "GET", undefined, cookie), 403);
  assert.equal(f.forwarded.length, 0);
  assert.equal(await status(f.env, "/auth/login?channel=somechannel"), 403);
});
test("miolafff: the broadcaster manages their own channel, with no Twitch chat connection", async (t) => {
  const f = environment();
  builtinIds(t, { miolafff: MIO.id });
  f.entries.set("owner:nesszerra", { id: "1" });
  const s = await signIn(f.env, MIO),
    admin = (channel: string, action: string, cookie = s) =>
      call(f.env, "/api/admin/" + channel, "POST", { action }, cookie);
  assert.deepEqual((await call(f.env, "/api/access/miolafff", "GET", undefined, s)).body, {
    owner: false,
    broadcaster: true,
    moderator: false,
    canManage: true,
  });
  assert.equal(await status(f.env, "/api/state/miolafff"), 200);
  assert.equal((await admin("miolafff", "resetAllRanks")).status, 200);
  assert.deepEqual(
    (await admin("miolafff", "restoreRank")).body,
    { error: "Only the site owner can restore a rank", reason: "owner_only" },
    "the broadcaster can't set ranks by hand",
  );
  assert.equal((await admin("miolafff", "connectChat")).status, 400, "no EventSub for other channels");
  // miolafff's account has no say over nesszerra, and a viewer has none over miolafff
  assert.equal((await admin("nesszerra", "resetAllRanks")).status, 403);
  assert.equal((await admin("miolafff", "resetAllRanks", await signedIn(f))).status, 403);
  // sign-in comes back to the channel's page; broadcaster chat authorization stays nesszerra-only
  const login = await worker.fetch(req("/auth/login?channel=miolafff&next=/admin/"), f.env);
  assert.equal(login.status, 302);
  assert.deepEqual(await openState(f.env, stateOf(login)), { channel: "miolafff", connect: false, next: "/admin/" });
  const padded = await worker.fetch(req("/auth/login?channel=%20miolafff&next=/admin/"), f.env);
  assert.equal(padded.status, 302);
  assert.deepEqual(
    await openState(f.env, stateOf(padded)),
    { channel: "miolafff", connect: false, next: "/admin/" },
    "a padded channel is stored in the pending sign-in under its canonical key",
  );
  assert.equal(await status(f.env, "/auth/login?channel=../etc"), 403, "an invalid channel is still refused");
  const wrote = [...f.entries.keys()].some((k) => k.startsWith("oauth:"));
  assert.equal(wrote, false, "sign-in start writes nothing to AuthStore");
  assert.equal(await status(f.env, "/auth/login?channel=miolafff&connect=1"), 403);
  // the bare /admin/ page signs in without naming a channel, so the page can send a streamer to their own
  const bare = await worker.fetch(req("/auth/login?next=%2Fadmin%2F"), f.env);
  assert.deepEqual(await openState(f.env, stateOf(bare)), { connect: false, next: "/admin/" });
});
test("a moderator cannot reset every rank or take chat over from another site", async () => {
  const f = environment(),
    cookie = await signedIn(f);
  f.entries.set("mod:nesszerra:2", true);
  assert.equal((await call(f.env, "/api/access/nesszerra", "GET", undefined, cookie)).body.moderator, true);
  for (const body of [{ action: "resetAllRanks" }, { action: "connectChat", takeover: true }]) {
    const r = await call(f.env, "/api/admin/nesszerra", "POST", body, cookie);
    assert.deepEqual([r.status, r.body.reason], [403, "broadcaster_only"], body.action);
  }
  const cleared = await status(f.env, "/api/admin/nesszerra", "POST", { action: "resetAll" }, cookie);
  assert.equal(cleared, 200, "clearing the arena stays with mods");
});
test("only the broadcaster or the owner removes a fighter's profile; gifts reach the room with the sender's real role", async (t) => {
  const f = environment();
  builtinIds(t, { miolafff: MIO.id });
  const mod = await signedIn(f);
  f.entries.set("mod:miolafff:2", true);
  const post = (body: object, cookie: string) => call(f.env, "/api/admin/miolafff", "POST", body, cookie);
  const remove = { action: "removePlayer", userId: "9" };
  const refused = await post(remove, mod);
  assert.deepEqual(refused.body, {
    error: "Only miolafff can remove a fighter's saved profile",
    reason: "broadcaster_only",
  });
  assert.equal(refused.status, 403);
  assert.equal(f.forwarded.length, 0, "a mod's removal never reaches the room");
  const broadcaster = await signIn(f.env, MIO);
  assert.equal((await post(remove, broadcaster)).status, 200);
  assert.equal(new URL(must(f.forwarded.at(-1)).url).pathname, "/admin");
  // The role comes from access(), after the body's fields, so a mod can't claim another.
  const gift = { action: "giftDollars", payload: { username: "alice", amount: 5 }, actorRole: "owner" };
  const roles = [];
  for (const cookie of [mod, broadcaster, await signedIn(f, true)]) {
    assert.equal((await post(gift, cookie)).status, 200);
    roles.push(JSON.parse(must(f.forwarded.at(-1)?.init.body)).actorRole);
  }
  assert.deepEqual(roles, ["mod", "broadcaster", "owner"]);
});
test("the leaderboard with dollars (?private=1) is for mods and the owner; the public one never asks for them", async () => {
  const f = environment(),
    path = "/api/leaderboard/nesszerra?private=",
    search = () => new URL(must(f.forwarded.at(-1)).url).search;
  assert.equal(await status(f.env, path + "1"), 401);
  assert.equal(await status(f.env, path + "1", "GET", undefined, await signedIn(f)), 403);
  assert.equal(f.forwarded.length, 0);
  assert.equal(await status(f.env, path + "1", "GET", undefined, await signedIn(f, true)), 200);
  assert.equal(search(), "?private=1");
  assert.equal(await status(f.env, path + "0"), 200);
  assert.equal(search(), "");
});
test("/api/picker lists every channel with its top three ranked fighters in one request", async () => {
  const boards: Record<string, object[]> = {
    nesszerra: [1, 2, 3, 4].map((n) => ({
      userId: String(n),
      username: "u" + n,
      displayName: "U" + n,
      elo: 1100 - n,
      wins: 1,
      losses: 0,
      avatar: n === 1 ? "up-1" : "player",
      dollars: 50,
    })),
    miolafff: [{ userId: "9", username: "idle", displayName: "Idle", elo: 1000, wins: 0, losses: 0, avatar: "player" }],
  };
  const f = environment({
    AUTH: namespace(async () => Response.json([])),
    ROOMS: namespace(async (channel, url) => {
      const path = new URL(url).pathname;
      if (path === "/leaderboard") return Response.json(boards[channel] || []);
      if (path === "/catalog")
        return Response.json([{ id: "up-1", url: "/api/assets/" + channel + "/up-1" }, { id: "up-2" }]);
      return Response.json({});
    }),
  });
  const { status: code, body: data } = await call(f.env, "/api/picker");
  assert.equal(code, 200);
  assert.deepEqual(data.catalog, [{ id: "player" }], "built-in catalog once");
  const [ness, mio] = ["nesszerra", "miolafff"].map((c) => data.channels.find((x: { login: string }) => x.login === c));
  const top = ness.top.map((p: { username: string }) => p.username);
  assert.deepEqual(top, ["u1", "u2", "u3"]);
  assert.deepEqual(Object.keys(ness.top[0]).sort(), ["avatar", "displayName", "elo", "username"], "no dollars or ids");
  assert.deepEqual(
    ness.catalog,
    [{ id: "up-1", url: "/api/assets/nesszerra/up-1" }],
    "only the uploads its top fighters wear",
  );
  assert.deepEqual(mio.top, [], "unranked fighters are left out");
  assert.equal("catalog" in mio, false);
  assert.equal(data.full, false, "room for more channels");
});
test("/api/picker sends built-in characters slim while a channel's uploaded catalog stays whole", async () => {
  const f = environment({
    AUTH: namespace(async () => Response.json([])),
    ASSETS: {
      fetch: async () =>
        Response.json([{ id: "player", url: "/assets/player.png", frames: [{ x: 0, y: 0, w: 1, h: 1 }] }]),
    },
    ROOMS: namespace(async (channel, url) => {
      const path = new URL(url).pathname;
      if (path === "/leaderboard")
        return Response.json([{ displayName: "Ann", username: "ann", elo: 1100, avatar: "up-1", wins: 1, losses: 0 }]);
      if (path === "/catalog")
        return Response.json([{ id: "up-1", url: "/api/assets/" + channel + "/up-1", frames: [{ x: 0, y: 0 }] }]);
      return Response.json({});
    }),
  });
  const { status: code, body: data } = await call(f.env, "/api/picker");
  assert.equal(code, 200);
  assert.deepEqual(
    data.catalog,
    [{ id: "player", url: "/assets/player.png" }],
    "built-ins lose frames and other fields",
  );
  const ness = data.channels.find((x: { login: string }) => x.login === "nesszerra");
  assert.deepEqual(
    ness.catalog,
    [{ id: "up-1", url: "/api/assets/nesszerra/up-1", frames: [{ x: 0, y: 0 }] }],
    "a channel's uploaded looks stay whole",
  );
});
test("/api/picker asks each room for three fighters and keeps three even if the room sends more", async (t: TestContext) => {
  const asked: string[] = [];
  const board = Array.from({ length: 100 }, (_, i) => ({
    userId: String(i + 1),
    username: "u" + (i + 1),
    displayName: "U" + (i + 1),
    elo: 2000 - i,
    wins: 1,
    losses: 0,
    avatar: "player",
  }));
  const f = environment({
    AUTH: namespace(async () => Response.json([])),
    ROOMS: namespace(async (_channel, url) => {
      const { pathname, search } = new URL(url);
      if (pathname === "/leaderboard") asked.push(search);
      if (pathname === "/leaderboard") return Response.json(board);
      if (pathname === "/catalog") return Response.json([]);
      return Response.json({});
    }),
  });
  // The picker caches for 60 s per isolate; move the clock past it so this test sees its own rooms.
  const realNow = Date.now();
  t.mock.method(Date, "now", () => realNow + 120000);
  const { status: code, body: data } = await call(f.env, "/api/picker");
  assert.equal(code, 200);
  assert.ok(asked.length > 0);
  assert.ok(
    asked.every((s) => s === "?top=3"),
    "rooms are asked for three rows: " + asked.join(" "),
  );
  const ness = data.channels.find((x: { login: string }) => x.login === "nesszerra");
  assert.deepEqual(
    ness.top.map((p: { username: string }) => p.username),
    ["u1", "u2", "u3"],
  );
});
test("a viewer cannot grant themselves mod or developer permissions", async () => {
  const f = environment(),
    cookie = await signedIn(f);
  const forged = { actorId: "1", owner: true, action: "resetAllRanks" };
  assert.equal(await status(f.env, "/api/admin/nesszerra", "POST", forged, cookie), 403);
  assert.equal(await status(f.env, "/api/dev/save", "POST", { owner: true }, cookie), 403);
});
test("connect=1 asks for the chat scopes the EventSub webhook needs", async () => {
  const f = environment(),
    login = async (query: string) => location(await worker.fetch(req("/auth/login" + query), f.env)).searchParams;
  const r = await worker.fetch(req("/auth/login?connect=1"), f.env);
  assert.equal(r.status, 302);
  assert.deepEqual(must(location(r).searchParams.get("scope")).split(" "), CONNECT_SCOPES);
  assert.deepEqual(CONNECT_SCOPES, ["moderation:read", "user:read:chat", "user:bot", "channel:bot"]);
  assert.equal((await login("")).get("scope"), "", "plain sign-in asks for nothing");
  assert.equal((await login("?connect=1")).has("force_verify"), false, "only sign-up shows the account picker");
  assert.equal(
    (await login("?fresh=1&next=%2Fadmin%2Fdev%2F")).get("force_verify"),
    "true",
    "fresh=1 asks Twitch again",
  );
});
test("a built-in channel's broadcaster is the account with its Twitch id, not any account holding the login", async (t) => {
  const f = environment();
  builtinIds(t, { miolafff: MIO.id });
  const renamed = { ...MIO, id: "8" };
  assert.equal(await isBroadcaster(f.env, MIO, "miolafff"), true);
  assert.equal(await isBroadcaster(f.env, renamed, "miolafff"), false, "same login, another account");
  assert.deepEqual(await access(f.env, renamed, "miolafff"), {
    owner: false,
    moderator: false,
    canManage: false,
    reason: "Broadcaster must connect moderator authorization",
  });
  builtinIds(t, { miolafff: "" });
  assert.equal(await isBroadcaster(f.env, MIO, "miolafff"), false, "a built-in with no id has no broadcaster");
  // A signed-up channel record always carries the id; one without it (or no record) grants nothing.
  const dan = { id: "40", login: "dan", displayName: "dan" };
  assert.equal(await isBroadcaster(f.env, dan, "dan"), false, "no record");
  f.entries.set("channel:dan", { login: "dan", enabledAt: 1 });
  assert.equal(await isBroadcaster(f.env, dan, "dan"), false, "a record with no id");
  f.entries.set("channel:dan", { id: "40", login: "dan", enabledAt: 1 });
  assert.equal(await isBroadcaster(f.env, dan, "dan"), true);
});
test("a connect=1 callback without every chat scope is refused with a restart hint", async (t) => {
  const f = environment();
  const r = await twitchSignIn(t, f.env, "connect=1", { as: OWNER, scopes: ["moderation:read", "user:read:chat"] });
  assert.equal(r.status, 403);
  const { error } = await r.json<{ error: string }>();
  assert.match(error, /user:bot, channel:bot\. Restart at \/auth\/login\?connect=1/);
  assert.equal(f.entries.has("broadcaster:nesszerra"), false);
});
test("OAuth state mismatch is rejected without a token exchange", async () => {
  assert.equal(await status(environment().env, "/auth/callback?state=wrong&code=forged"), 400);
});
test("stored Twitch tokens are authenticated ciphertext", async () => {
  const f = environment(),
    secret = { access_token: "private-value", refresh_token: "refresh-value" };
  const encrypted = await seal(f.env, secret);
  assert.equal(JSON.stringify(encrypted).includes("private-value"), false);
  assert.deepEqual(await unseal(f.env, encrypted), secret);
  const corrupted = { ...encrypted, data: encrypted.data.slice(0, 8) + "AAAA" + encrypted.data.slice(12) };
  await assert.rejects(unseal(f.env, corrupted));
});
test("a moderator check is cached for a minute, so repeat page loads do not call Twitch again", async (t) => {
  const f = environment(),
    cookie = await signedIn(f);
  f.entries.set(
    "broadcaster:nesszerra",
    await seal(f.env, { access_token: "a", refresh_token: "r", userId: "1", validatedAt: Date.now() }),
  );
  let helix = 0;
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    if (!String(url).includes("/helix/moderation/moderators")) throw new Error("unexpected fetch " + url);
    helix++;
    return Response.json({ data: [{ user_id: "2" }] });
  });
  for (let i = 0; i < 3; i++)
    assert.equal((await call(f.env, "/api/access/nesszerra", "GET", undefined, cookie)).body.canManage, true);
  assert.equal(helix, 1);
  assert.equal(f.entries.get("mod:nesszerra:2"), true);
});
test("viewers can still sign in when Twitch fails to look up the channel owner", async (t) => {
  const r = await twitchSignIn(t, environment().env, "", { owner: new Response("busy", { status: 503 }) });
  assert.equal(r.status, 303);
  const cookie = must(r.headers.get("Set-Cookie"));
  assert.match(cookie, /__Host-mini_session=[a-f0-9]{64};[^,]*Max-Age=2592000/, "sign-in lasts 30 days");
});

// Signs in through /auth/login?<query> as a viewer and returns where the callback sends the browser.
async function signInFrom(t: TestContext, f: Fixture, query: string | URLSearchParams) {
  const r = await twitchSignIn(t, f.env, String(query));
  assert.equal(r.status, 303);
  return r.headers.get("Location");
}
test("sign-in comes back to the page, channel and tab it started on, never to another site", async (t) => {
  const f = environment(),
    from = (next: string, channel?: string) =>
      signInFrom(t, f, new URLSearchParams({ ...(channel ? { channel } : {}), next }));
  const cases: [next: string, channel: string | undefined, back: string, why?: string][] = [
    ["/?channel=miolafff#looks", "miolafff", "/?channel=miolafff&signed_in=1#looks"],
    ["/admin/?channel=miolafff#settings", "miolafff", "/admin/?channel=miolafff&signed_in=1#settings"],
    ["/play/", undefined, "/play/?signed_in=1", "the picker stays the picker"],
    ["/start/", undefined, "/start/?signed_in=1"],
    ["/admin/", undefined, "/admin/?signed_in=1", "the bare mod page: the Worker picks the channel next"],
    [
      "/admin/?channel=miolafff&mods=connected&signed_in=1",
      "miolafff",
      "/admin/?channel=miolafff&signed_in=1",
      "old one-time flags are dropped",
    ],
    ["//evil.example/x", undefined, "/?channel=nesszerra&signed_in=1"],
  ];
  for (const [next, channel, back, why] of cases) assert.equal(await from(next, channel), back, why ?? next);
  const older = await signInFrom(t, f, "channel=miolafff&next=/");
  assert.equal(older, "/?channel=miolafff&signed_in=1", "older links that name the channel still land on it");
  for (const bad of [
    "//evil.example",
    "/\\evil.example",
    "/.//evil.example",
    "/..//evil.example",
    "/x/..//evil.example",
    "/%2e%2e//evil.example",
    "https://evil.example/",
    "/auth/logout",
    "/api/session",
    "/x\n",
    "x",
    "",
    null,
  ])
    assert.equal(safeNext(bad), "/", String(bad));
  assert.equal(safeNext("/start/?a=1#b"), "/start/?a=1#b");
  for (const same of ["/admin/", "/?channel=x#rules", "/%2f%2fevil.example"]) assert.equal(safeNext(same), same, same);
  assert.equal(new URL(safeNext("/%2f%2fevil.example"), ORIGIN).origin, ORIGIN);
});
// Sign-out clears the session cookie under both names (the old mini_session is read until 2027-01-07).
function clearsBoth(r: Response) {
  const set = r.headers.getSetCookie();
  for (const name of ["__Host-mini_session=", "mini_session="])
    assert.match(must(set.find((c) => c.startsWith(name))), /^[^=]+=;.*Max-Age=0/, name);
}
const sessionKey = async (cookie: string) =>
  "session:" + (await digest(cookie.replace(/^(__Host-)?mini_session=/, "")));
test("sign-out clears the session and leaves the page where it is (the page reloads itself)", async () => {
  const f = environment(),
    cookie = await signedIn(f);
  const r = await worker.fetch(req("/auth/logout", "POST", {}, cookie), f.env);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  clearsBoth(r);
  assert.equal(f.entries.has(await sessionKey(cookie)), false);
});
test("sign-out reads only the cookie named __Host-mini_session, not one that ends in it", async () => {
  const f = environment(),
    cookie = await signedIn(f),
    other = await signIn(f.env, { id: "9", login: "other", displayName: "Other" });
  assert.equal(await status(f.env, "/auth/logout", "POST", {}, "x" + other + "; " + cookie), 200);
  assert.equal(f.entries.has(await sessionKey(cookie)), false, "the real session is gone");
  assert.equal(f.entries.has(await sessionKey(other)), true, "the look-alike cookie's session stays");
});
test("a session record from before sign-out generations and sign-in times still signs in", async () => {
  const f = environment({ AUTH: sqliteAuth().AUTH }),
    cookie = "__Host-mini_session=" + "e".repeat(64);
  await record(f.env, await sessionKey(cookie), { user: MIO, createdAt: Date.now() - 86400000 }, Date.now() + 60000);
  assert.equal((await call(f.env, "/api/session", "GET", undefined, cookie)).body.user.id, MIO.id);
});
test("sign out everywhere ends every session of the account, older records included, and later sign-ins work", async (t) => {
  const store = sqliteAuth(),
    f = environment({ AUTH: store.AUTH });
  const here = await signIn(f.env, MIO),
    there = "__Host-mini_session=" + "a".repeat(64),
    old = "__Host-mini_session=" + "b".repeat(64),
    someoneElse = await signIn(f.env, { id: "9", login: "other", displayName: "Other" });
  await record(f.env, await sessionKey(there), { user: MIO, createdAt: 1, signedInAt: 1, gen: 0 }, Date.now() + 60000);
  await record(f.env, await sessionKey(old), { user: MIO, createdAt: 1 }, Date.now() + 60000);
  const who = async (cookie: string) => (await call(f.env, "/api/session", "GET", undefined, cookie)).body.user?.id;
  assert.deepEqual([await who(here), await who(there), await who(old)], [MIO.id, MIO.id, MIO.id]);
  assert.equal(
    await status(f.env, "/auth/logout-everywhere", "POST", {}, there, { Origin: "https://evil.example" }),
    403,
  );
  assert.equal(await status(f.env, "/auth/logout-everywhere", "POST", {}), 401, "signed out: nothing to end");
  assert.equal(await status(f.env, "/auth/logout-everywhere", "GET", undefined, there), 405);
  const r = await worker.fetch(req("/auth/logout-everywhere", "POST", {}, there), f.env);
  assert.equal(r.status, 200);
  clearsBoth(r);
  assert.deepEqual([await who(here), await who(there), await who(old)], [undefined, undefined, undefined]);
  assert.equal(await who(someoneElse), "9", "another account stays signed in");
  // A new sign-in records the current generation, so it stays signed in.
  const fresh = await twitchSignIn(t, f.env, "next=/", { as: MIO });
  const key = must(fresh.headers.getSetCookie().find((c) => c.startsWith("__Host-mini_session=")));
  assert.equal(await who(key.split(";")[0] as string), MIO.id);
});
test("sign-in sets the __Host- session cookie: Secure, Path=/, no Domain", async (t) => {
  const r = await twitchSignIn(t, environment().env, "next=/");
  const set = must(r.headers.getSetCookie().find((c) => c.startsWith("__Host-mini_session=")));
  assert.match(set, /^__Host-mini_session=[a-f0-9]{64}; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=2592000$/);
  assert.doesNotMatch(set, /Domain=/i);
  assert.equal(r.headers.getSetCookie().filter((c) => c.startsWith("mini_session=")).length, 0);
});
// The sign-in state /auth/login hands out, for callbacks the test sends by hand.
async function loginState(env: Fixture["env"]): Promise<string> {
  const r = await worker.fetch(new Request(ORIGIN + "/auth/login?next=/"), env);
  return must(new URL(must(r.headers.get("Location"))).searchParams.get("state"));
}
// Sends a callback with this Cookie header. Twitch's token call is mocked to fail, so a callback that passes the
// state check answers 502 and one that doesn't answers 400; `calls` counts the Twitch calls it made.
async function callbackWithCookie(t: TestContext, env: Fixture["env"], state: string, cookie: string) {
  const twitch = t.mock.method(globalThis, "fetch", async () => new Response("refused", { status: 500 }));
  const r = await worker.fetch(
    new Request(ORIGIN + "/auth/callback?code=c&state=" + state, { headers: { Cookie: cookie } }),
    env,
  );
  const calls = twitch.mock.callCount();
  twitch.mock.restore();
  return { r, calls };
}
test("a planted old-name cookie can't finish a sign-in", async (t) => {
  const f = environment(),
    state = await loginState(f.env);
  const { r, calls } = await callbackWithCookie(t, f.env, state, "mini_oauth=" + state);
  assert.equal(r.status, 400);
  assert.equal(calls, 0, "refused before any Twitch call");
});
test("with both cookie names present, only __Host-mini_oauth counts", async (t) => {
  const f = environment(),
    state = await loginState(f.env),
    other = "b".repeat(64);
  const newWrong = await callbackWithCookie(t, f.env, state, "mini_oauth=" + state + "; __Host-mini_oauth=" + other);
  assert.deepEqual([newWrong.r.status, newWrong.calls], [400, 0], "the old name's value is ignored");
  const oldWrong = await callbackWithCookie(t, f.env, state, "__Host-mini_oauth=" + state + "; mini_oauth=" + other);
  assert.deepEqual([oldWrong.r.status, oldWrong.calls], [502, 1], "the new name's value passes the state check");
});
test("the sign-in cookie is __Host-mini_oauth on the way out and cleared on the way back", async (t) => {
  const f = environment(),
    login = await worker.fetch(new Request(ORIGIN + "/auth/login?next=/"), f.env);
  const set = must(login.headers.getSetCookie().find((c) => c.startsWith("__Host-mini_oauth=")));
  assert.match(set, /^__Host-mini_oauth=[A-Za-z0-9_-]+; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=600$/);
  assert.equal(login.headers.getSetCookie().filter((c) => c.startsWith("mini_oauth=")).length, 0);
  const r = await twitchSignIn(t, f.env, "next=/");
  assert.ok(r.headers.getSetCookie().includes("__Host-mini_oauth=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0"));
});
test("a session under the old mini_session name stays signed in and moves to __Host-mini_session", async () => {
  const f = environment(),
    value = "d".repeat(64),
    createdAt = Date.now() - 10 * 86400000;
  await record(
    f.env,
    "session:" + (await digest(value)),
    { user: MIO, createdAt, signedInAt: createdAt, gen: 0 },
    createdAt + 2592000000,
  );
  // API answers still sign the old cookie in, without paying for a cookie move.
  const api = await worker.fetch(req("/api/session", "GET", undefined, "mini_session=" + value), f.env);
  assert.equal(((await api.json()) as Loose).user.id, MIO.id);
  assert.deepEqual(api.headers.getSetCookie(), [], "API answers do not migrate the old cookie");
  // A page answer moves it to the __Host name.
  const r = await worker.fetch(req("/", "GET", undefined, "mini_session=" + value), f.env);
  const set = r.headers.getSetCookie(),
    moved = must(set.find((c) => c.startsWith("__Host-mini_session=")));
  assert.equal(moved.split(";")[0], "__Host-mini_session=" + value, "same value, so the same AuthStore record");
  assert.match(moved, /HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=\d+$/);
  const age = Number(/Max-Age=(\d+)/.exec(moved)?.[1]);
  assert.ok(Math.abs(age - 20 * 86400) < 5, "the session's remaining 20 days, not a fresh 30: " + age);
  assert.match(must(set.find((c) => c.startsWith("mini_session="))), /^mini_session=;.*Max-Age=0/);
  // The browser now sends only the new name: signed in, and nothing more to set.
  const next = await worker.fetch(req("/api/session", "GET", undefined, moved.split(";")[0]), f.env);
  assert.equal(((await next.json()) as Loose).user.id, MIO.id);
  assert.deepEqual(next.headers.getSetCookie(), []);
});
test("an old-name cookie with no live session, or next to the new one, sets no cookie", async () => {
  const f = environment(),
    cookie = await signedIn(f),
    gone = "mini_session=" + "f".repeat(64);
  const r = await worker.fetch(req("/api/session", "GET", undefined, gone), f.env);
  assert.equal(((await r.json()) as Loose).user, null);
  assert.deepEqual(r.headers.getSetCookie(), []);
  const both = await worker.fetch(req("/api/session", "GET", undefined, cookie + "; " + gone), f.env);
  assert.equal(((await both.json()) as Loose).user.id, "2", "the __Host- cookie wins");
  assert.deepEqual(both.headers.getSetCookie(), []);
});
test("sign-out under the old name ends that session and clears both names, without moving it", async () => {
  const f = environment(),
    value = "9".repeat(64),
    now = Date.now();
  await record(
    f.env,
    "session:" + (await digest(value)),
    { user: MIO, createdAt: now, signedInAt: now, gen: 0 },
    now + 60000,
  );
  const r = await worker.fetch(req("/auth/logout", "POST", {}, "mini_session=" + value), f.env);
  assert.equal(r.status, 200);
  clearsBoth(r);
  assert.equal(r.headers.getSetCookie().length, 2, "no __Host- cookie carrying the ended session");
  assert.equal(f.entries.has("session:" + (await digest(value))), false);
});
test("a room or auth route whose binding throws gets the Worker's error answer, not a rejected fetch", async () => {
  const down = namespace(async () => {
    throw new Error("binding down");
  });
  const rooms = environment({ ROOMS: down }),
    auth = environment();
  const cookie = await signedIn(auth);
  auth.env.AUTH = down;
  for (const r of [
    await call(rooms.env, "/api/shop/nesszerra"),
    await call(auth.env, "/auth/logout", "POST", {}, cookie),
  ])
    assert.deepEqual(r, { status: 503, body: { error: "Service unavailable; check owner diagnostics" } });
});
test("pages: / serves the arena, /start/ redirects to it, /?channel= the fighter page, /play/ the example duel", async () => {
  const f = environment(ECHO);
  const get = (path: string, headers?: Record<string, string>) =>
    worker.fetch(req(path, "GET", undefined, undefined, headers), f.env);
  const moved = async (path: string, status: number) => {
    const r = await get(path);
    assert.equal(r.status, status, path);
    return r.headers.get("Location");
  };
  for (const path of ["/", "/?signed_in=1", "/index.html"]) {
    const r = await get(path);
    assert.equal(await r.text(), "asset /start/", path);
    assert.equal(r.headers.get("Content-Security-Policy"), START_CSP, path);
    assert.equal(r.headers.get("X-Frame-Options"), "DENY", path);
  }
  assert.equal(await moved("/start", 301), ORIGIN + "/start/");
  assert.equal(await moved("/start/", 302), ORIGIN + "/");
  assert.equal(await moved("/start/?ref=discord", 302), ORIGIN + "/?ref=discord");
  assert.equal(await moved("/start/?invite=abc", 302), ORIGIN + "/?invite=abc");
  assert.equal(await moved("/start/onboarding/", 302), ORIGIN + "/");
  assert.equal(await moved("/start/onboarding/?confirm=1", 302), ORIGIN + "/start/?confirm=1");
  for (const path of ["/start/?confirm=1", "/start/?error=full", "/start/?switch=1"]) {
    const r = await get(path);
    assert.equal(r.status, 200, path);
    assert.equal(await r.text(), "asset /start/onboarding/", path);
    assert.equal(r.headers.get("Content-Security-Policy"), START_CSP, path);
    assert.equal(r.headers.get("X-Frame-Options"), "DENY", path);
  }
  for (const [path, asset] of [
    ["/?channel=miolafff", "asset /"],
    ["/index.html?channel=miolafff", "asset /index.html"],
  ] as const) {
    const r = await get(path);
    assert.equal(await r.text(), asset, path);
    assert.equal(r.headers.get("Content-Security-Policy"), PAGE_CSP, path);
  }
  const play = await get("/play/");
  assert.equal(await play.text(), "asset /intro/");
  assert.equal(play.headers.get("Content-Security-Policy"), PAGE_CSP);
  assert.equal(await moved("/play", 301), ORIGIN + "/play/");
  assert.equal(await moved("/changelog", 301), ORIGIN + "/changelog/");
  assert.equal(await moved("/privacy", 301), ORIGIN + "/privacy/");
  assert.equal(await moved("/terms", 301), ORIGIN + "/terms/");
  assert.equal(await moved("/stream-avatars-alternative", 301), ORIGIN + "/stream-avatars-alternative/");
  assert.equal(await moved("/play/?channel=miolafff", 302), ORIGIN + "/?channel=miolafff");
  for (const old of ["/intro", "/intro/", "/intro/index.html"]) assert.equal(await moved(old, 301), ORIGIN + "/");
  assert.equal(await moved("/intro/?ref=x", 301), ORIGIN + "/?ref=x");
  const doc = { "Sec-Fetch-Dest": "document" };
  const open = (path: string) => opensStart(req(path, "GET", undefined, undefined, doc), new URL(ORIGIN + path));
  assert.equal(open("/start/"), true, "only /start/ opens count as sign-up page opens");
  for (const path of ["/", "/index.html"]) assert.equal(open(path), false, path);
});
test("a streamer opening the bare mod page goes straight to their own channel; others get the page", async () => {
  const f = environment(ECHO),
    owner = await signedIn(f, true);
  const r = await worker.fetch(req("/admin/?signed_in=1", "GET", undefined, owner), f.env);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("Location"), ORIGIN + "/admin/?signed_in=1&channel=nesszerra");
  assert.equal(await status(f.env, "/admin/?channel=miolafff", "GET", undefined, owner), 200, "a named channel stays");
  const viewer = environment(ECHO),
    page = async (cookie?: string) => (await worker.fetch(req("/admin/", "GET", undefined, cookie), viewer.env)).text();
  assert.equal(await page(await signedIn(viewer)), "asset /admin/", "no channel of their own: the page explains");
  assert.equal(await page(), "asset /admin/", "signed out: the page offers sign-in");
});

test("a moderator's padded action names are refused before any rank or reset reaches a room", async () => {
  const f = environment(),
    cookie = await signedIn(f);
  f.entries.set("mod:nesszerra:2", true);
  const before = f.forwarded.length;
  for (const body of [
    { action: "resetAllRanks " },
    { action: " resetAllRanks" },
    { action: "restoreRank ", payload: { userId: "2", elo: 10000, wins: 1000000, losses: 0 } },
  ]) {
    const r = await call(f.env, "/api/admin/nesszerra", "POST", body, cookie);
    assert.equal(r.status, 400, JSON.stringify(body.action));
  }
  assert.equal(f.forwarded.length, before, "no room call for a padded action");
});
