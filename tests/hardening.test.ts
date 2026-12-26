// Free-plan hardening: owner access survives record expiry, and a lapsed
// moderator token is reported as modsLapsed. In-memory AuthStore that also keeps each entry's expiry.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { seal, unseal, isOwner, access } from "../server/auth.ts";
import { forgetChannel } from "../server/channels.ts";
import { asEnv, must, type Loose } from "./fakes.ts";
import { INTERNAL, ORIGIN, SECRETS, builtinIds, memoryAuth, namespace, signIn, sqliteAuth } from "./worker-fakes.ts";
import { twitchSignIn } from "./worker-fakes.ts";
import type { StubInit } from "./worker-fakes.ts";

const DAY = 86400000;
const ME = { id: "445610108", login: "nesszerra", displayName: "nesszerra" },
  MOD = { id: "2", login: "viewer", displayName: "V" };

type RoomFetch = (channel: string, url: string, init: StubInit) => Promise<Response>;
const answered: RoomFetch = async (_, url) =>
  new URL(url).pathname === "/admin"
    ? Response.json({ revision: 1, history: [] })
    : Response.json({ reply: "room answered" });
// The Worker over an in-memory AuthStore; `room` answers the room calls, which `fetched` lists with their bodies.
function environment(room = answered) {
  // entries hold whatever JSON the Worker stored; tests read them by property
  const entries = new Map<string, Loose>(),
    expires = new Map<string, number>(),
    // Loose: the parsed request body, read by field
    fetched: { channel: string; path: string; body?: Loose }[] = [];
  const env = asEnv({
    ...SECRETS,
    PUBLIC_ORIGIN: ORIGIN,
    AUTH: memoryAuth(entries, expires),
    ROOMS: namespace(async (channel, url, init) => {
      fetched.push({ channel, path: new URL(url).pathname, body: init.body ? JSON.parse(init.body) : undefined });
      return room(channel, url, init);
    }),
    ASSETS: { fetch: async () => Response.json([]) },
  });
  return { env, entries, expires, fetched };
}
type Fixture = ReturnType<typeof environment>;
/** Asserts that `key` expires about `days` days after `before`. */
function expiresIn(f: Fixture, key: string, before: number, days = 90) {
  const left = must(f.expires.get(key)) - before;
  assert.ok(left > (days - 1) * DAY && left <= days * DAY + 5000, key + " expires in " + left);
}
test.beforeEach(() => {
  forgetChannel();
});

// ---------- owner access ----------
test("OWNER_TWITCH_ID decides ownership with or without the owner record", async () => {
  const f = environment(),
    other = { id: "9", login: "viewer", displayName: "viewer" };
  f.env.OWNER_TWITCH_ID = ME.id;
  assert.equal(f.entries.has("owner:nesszerra"), false);
  assert.equal(await isOwner(f.env, ME), true, "no record needed");
  assert.equal(await isOwner(f.env, other), false);
  assert.equal(await isOwner(f.env, null), false);
  f.entries.set("owner:nesszerra", { id: ME.id });
  assert.equal(await isOwner(f.env, ME), true, "record and env agree");
  f.entries.set("owner:nesszerra", { id: "9" });
  const stale = await isOwner(f.env, other);
  assert.equal(stale, false, "a stale or wrong record cannot grant ownership while the env is set");
  assert.deepEqual(await access(f.env, ME, "nesszerra"), { owner: true, moderator: false, canManage: true });
  // without the env the record decides (local test server)
  delete f.env.OWNER_TWITCH_ID;
  assert.equal(await isOwner(f.env, other), true);
  f.entries.delete("owner:nesszerra");
  assert.equal(await isOwner(f.env, ME), false, "the lapse this env value prevents");
});

// The owner's admin snapshot, signed in with OWNER_TWITCH_ID set and no owner record.
async function snapshotter(f: Fixture) {
  f.env.OWNER_TWITCH_ID = ME.id;
  const cookie = await signIn(f.env, ME);
  return async () => {
    const r = await worker.fetch(new Request(ORIGIN + "/api/admin/nesszerra", { headers: { Cookie: cookie } }), f.env);
    assert.equal(r.status, 200);
    return r.json<Loose>(); // Loose: the admin snapshot, read by field
  };
}

test("an owner session keeps working after the owner record has expired", async () => {
  const f = environment(),
    snapshot = await snapshotter(f);
  assert.equal(f.entries.has("owner:nesszerra"), false);
  assert.equal((await snapshot()).access.owner, true);
});

test("sign-in refreshes the owner record for 90 days when it agrees with OWNER_TWITCH_ID, and leaves it alone on a mismatch", async (t) => {
  const f = environment(),
    viewer = { id: "9", login: "viewer", displayName: "viewer" };
  f.env.OWNER_TWITCH_ID = ME.id;
  const before = Date.now();
  assert.equal((await twitchSignIn(t, f.env, "channel=nesszerra", { as: viewer, owner: ME })).status, 303);
  assert.deepEqual(f.entries.get("owner:nesszerra"), { id: ME.id });
  expiresIn(f, "owner:nesszerra", before);
  // Twitch reports a different owner id than the configured one: the record is not written, a viewer still signs in,
  // and connect is refused
  f.entries.delete("owner:nesszerra");
  const wrong = { ...ME, id: "777" };
  assert.equal((await twitchSignIn(t, f.env, "channel=nesszerra", { as: viewer, owner: wrong })).status, 303);
  assert.equal(f.entries.has("owner:nesszerra"), false);
  const connect = await twitchSignIn(t, f.env, "channel=nesszerra&connect=1", { as: viewer, owner: wrong });
  assert.equal(connect.status, 403);
  assert.equal((await connect.json<{ error: string }>()).error, "Owner configuration mismatch");
});

// ---------- moderator token ----------
const broadcasterToken = (f: Fixture, extra: object = {}) =>
  seal(f.env, { access_token: "a1", refresh_token: "r1", userId: ME.id, validatedAt: Date.now(), ...extra });

test("connecting mod access writes the non-expiring modsconnected marker next to the 90-day token", async (t) => {
  const f = environment(),
    mio = { id: "123", login: "miolafff", displayName: "miolafff" };
  builtinIds(t, { miolafff: mio.id });
  const before = Date.now();
  const r = await twitchSignIn(t, f.env, "channel=miolafff&connect=mods", {
    as: mio,
    scopes: ["moderation:read"],
    owner: ME,
  });
  assert.equal(r.status, 303);
  assert.match(must(r.headers.get("Location")), /mods=connected/);
  expiresIn(f, "broadcaster:miolafff", before);
  assert.ok(f.entries.get("broadcaster:miolafff").touched >= before, "touched sits beside the sealed fields");
  assert.ok(f.entries.get("modsconnected:miolafff").at >= before);
  assert.ok(must(f.expires.get("modsconnected:miolafff")) - before > 19 * 365 * DAY, "about 20 years");
});

test("the AuthStore accepts ~20-year expiry for modsconnected markers but caps other keys at 100 days", async () => {
  const { store } = sqliteAuth();
  const put = (key: string, days: number) =>
    store
      .fetch(
        new Request("https://auth/entry?key=" + key, {
          method: "POST",
          headers: { "X-Mini-Internal": INTERNAL, "Content-Type": "application/json" },
          body: JSON.stringify({ value: { at: 1 }, expires: Date.now() + days * DAY }),
        }),
      )
      .then((r) => r.status);
  const cases: [key: string, days: number, status: number][] = [
    ["modsconnected:miolafff", 20 * 365, 200],
    ["channel:miolafff", 20 * 365, 200],
    ["broadcaster:miolafff", 90, 200],
    ["broadcaster:miolafff", 120, 400],
    ["session:x", 20 * 365, 400],
  ];
  for (const [key, days, status] of cases) assert.equal(await put(key, days), status, key + " " + days);
});

test("a successful moderator check pushes the token expiry out 90 days", async (t) => {
  const f = environment();
  f.entries.set("broadcaster:nesszerra", await broadcasterToken(f, { validatedAt: Date.now() - 2 * 3600000 }));
  f.expires.set("broadcaster:nesszerra", Date.now() + 3 * DAY); // nearly lapsed
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    const u = String(url);
    if (u.includes("/oauth2/validate"))
      return Response.json({ client_id: "test-app", user_id: ME.id, scopes: ["moderation:read"] });
    if (u.includes("/helix/moderation/moderators")) return Response.json({ data: [{ user_id: "2" }] });
    throw new Error("unexpected fetch " + u);
  });
  const before = Date.now();
  assert.equal((await access(f.env, MOD, "nesszerra")).moderator, true);
  expiresIn(f, "broadcaster:nesszerra", before);
  assert.ok(f.entries.get("broadcaster:nesszerra").touched >= before);
});

test("an expired Twitch access token is renewed with the stored refresh token, and the new token is stored for 90 days", async (t) => {
  const f = environment(),
    calls: string[] = [];
  f.entries.set("broadcaster:nesszerra", await broadcasterToken(f));
  t.mock.method(
    globalThis,
    "fetch",
    async (url: RequestInfo | URL, init: { headers?: Record<string, string>; body?: string } = {}) => {
      const u = String(url),
        auth = init.headers?.Authorization;
      calls.push(must(u.split("?")[0]).replace("https://", "") + " " + (auth || ""));
      if (u.endsWith("/oauth2/token")) {
        assert.equal(new URLSearchParams(init.body).get("refresh_token"), "r1");
        return Response.json({ access_token: "a2", refresh_token: "r2" });
      }
      if (u.includes("/oauth2/validate"))
        return Response.json({ client_id: "test-app", user_id: ME.id, scopes: ["moderation:read"] });
      if (u.includes("/helix/moderation/moderators"))
        return auth === "Bearer a1"
          ? new Response("expired", { status: 401 })
          : Response.json({ data: [{ user_id: "2" }] });
      throw new Error("unexpected fetch " + u);
    },
  );
  const before = Date.now();
  assert.equal((await access(f.env, MOD, "nesszerra")).moderator, true);
  assert.ok(calls.includes("id.twitch.tv/oauth2/token "), "refresh token used");
  const stored = await unseal<{ access_token: string; refresh_token: string; userId: string }>(
    f.env,
    f.entries.get("broadcaster:nesszerra"),
  );
  assert.deepEqual([stored.access_token, stored.refresh_token, stored.userId], ["a2", "r2", ME.id]);
  expiresIn(f, "broadcaster:nesszerra", before);
});

test("a refresh that Twitch refuses surfaces as a reconnect error and keeps the old record", async (t) => {
  const f = environment();
  f.entries.set("broadcaster:nesszerra", await broadcasterToken(f, { validatedAt: 0 }));
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) =>
    String(url).includes("/oauth2/validate")
      ? new Response("no", { status: 401 })
      : new Response("no", { status: 400 }),
  );
  await assert.rejects(access(f.env, MOD, "nesszerra"), /reconnect Twitch/);
  assert.ok(f.entries.has("broadcaster:nesszerra"));
});

// ---------- modsLapsed in the admin snapshot ----------
test("admin snapshot: modsLapsed is true only when mod access was connected and the token is gone", async () => {
  const f = environment(),
    snapshot = await snapshotter(f),
    mods = async () => {
      const s = await snapshot();
      return [s.modsReady, s.modsLapsed];
    };
  assert.deepEqual(await mods(), [false, false], "never connected");
  f.entries.set("modsconnected:nesszerra", { at: 1 });
  assert.deepEqual(await mods(), [false, true], "connected once, token expired");
  f.entries.set("broadcaster:nesszerra", await broadcasterToken(f));
  assert.deepEqual(await mods(), [true, false], "token present");
  f.entries.delete("broadcaster:nesszerra");
  assert.deepEqual(await mods(), [false, true], "and lapsed again once it expires");
});

test("admin snapshot: lootOn is true only in the channels that run loot drops", async () => {
  const f = environment(),
    snapshot = await snapshotter(f);
  assert.equal((await snapshot()).lootOn, false, "no loot channels set");
  f.env.LOOT_CHANNELS = '["miolafff"]';
  assert.equal((await snapshot()).lootOn, false, "another channel runs them");
  f.env.LOOT_CHANNELS = '["nesszerra"]';
  assert.equal((await snapshot()).lootOn, true, "this channel runs them");
  f.env.LOOT_CHANNELS = '["*"]';
  assert.equal((await snapshot()).lootOn, true, "every channel runs them");
});

test("admin snapshot: pointsReady is true only when the stored token has channel:manage:redemptions", async () => {
  const f = environment(),
    snapshot = await snapshotter(f);
  const s = await snapshot();
  assert.deepEqual([s.pointsReady, s.pointsLogin], [false, "/auth/login?channel=nesszerra&connect=points"], "no token");
  const scopes = ["moderation:read", "channel:bot"];
  f.entries.set("broadcaster:nesszerra", await broadcasterToken(f, { scopes }));
  assert.equal((await snapshot()).pointsReady, false, "mod access only");
  f.entries.set(
    "broadcaster:nesszerra",
    await broadcasterToken(f, { scopes: [...scopes, "channel:manage:redemptions"] }),
  );
  assert.equal((await snapshot()).pointsReady, true, "after the points sign-in");
});

test("admin snapshot: a token seen without a marker gets one, and viewing keeps a stale token alive", async () => {
  const f = environment(),
    snapshot = await snapshotter(f);
  f.entries.set("broadcaster:nesszerra", await broadcasterToken(f)); // connected before markers existed: no `touched`
  assert.equal(f.entries.has("modsconnected:nesszerra"), false);
  const before = Date.now();
  const s = await snapshot();
  assert.deepEqual([s.modsReady, s.modsLapsed], [true, false]);
  assert.ok(f.entries.get("modsconnected:nesszerra").at >= before);
  assert.ok(f.entries.get("broadcaster:nesszerra").touched >= before);
  expiresIn(f, "broadcaster:nesszerra", before);
  // a second view within a week writes nothing more
  const stamp = f.entries.get("broadcaster:nesszerra").touched,
    writes = f.expires.get("broadcaster:nesszerra");
  await new Promise((r) => setTimeout(r, 5));
  await snapshot();
  assert.equal(f.entries.get("broadcaster:nesszerra").touched, stamp);
  assert.equal(f.expires.get("broadcaster:nesszerra"), writes);
  // and the token can still be opened after the extra field was added
  const opened = await unseal<{ access_token: string }>(f.env, f.entries.get("broadcaster:nesszerra"));
  assert.equal(opened.access_token, "a1");
});

test("robots.txt and sitemap.xml follow the host: production lists its pages, the test site stays out of search", async () => {
  const site = (await import("../site.config.js")).default,
    { env } = environment();
  const get = async (origin: string, path: string) => {
    const r = await worker.fetch(new Request(origin + path), env);
    return { status: r.status, body: await r.text() };
  };
  const robots = await get(site.origins.production, "/robots.txt");
  assert.match(robots.body, /Disallow: \/api\//);
  assert.match(robots.body, new RegExp("Sitemap: " + site.origins.production + "/sitemap.xml"));
  const map = await get(site.origins.production, "/sitemap.xml");
  for (const p of ["/", "/play/", "/start/", "/changelog/", "/privacy/", "/terms/"])
    assert.match(map.body, new RegExp("<loc>" + site.origins.production + p + "</loc>"));
  assert.equal((await get(site.origins.test, "/robots.txt")).body, "User-agent: *\nDisallow: /\n");
  assert.equal((await get(site.origins.test, "/sitemap.xml")).status, 404);
});
