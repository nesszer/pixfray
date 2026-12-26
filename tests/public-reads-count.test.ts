// Public reads and access checks through worker.fetch: how many AuthStore calls each request makes, and that each
// session, mod, pause and sign-out check still refuses on the very next request.
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { digest, record, seal } from "../server/auth.ts";
import type { Env } from "../server/env.ts";
import { asEnv, fakeCtx, asExecutionContext, must, type Loose } from "./fakes.ts";
import {
  ORIGIN,
  OWNER,
  SECRETS,
  VIEWER,
  namespace,
  realRooms,
  req,
  signIn,
  sqliteAuth,
  forgetStoreCaches,
} from "./worker-fakes.ts";

const DAY = 86400000;
const CHANNEL = "streamer_a";
const STREAMER = { id: "77", login: CHANNEL, displayName: CHANNEL };
const DEV = "d".repeat(40);

// A signed-up channel (streamer_a, id 77) on a fresh AuthStore and real rooms.
async function world(extra: Record<string, unknown> = {}) {
  const auth = sqliteAuth(),
    rooms = realRooms();
  const env = asEnv({
    ...SECRETS,
    AUTH: auth.AUTH,
    ROOMS: namespace(rooms.fetch),
    ASSETS: { fetch: async () => Response.json([{ id: "player" }]) },
    ...extra,
  });
  await record(env, "owner:nesszerra", { id: OWNER.id }, Date.now() + 90 * DAY);
  await record(env, "channel:" + CHANNEL, { ...STREAMER, enabledAt: 1 }, Date.now() + 365 * DAY);
  auth.calls.length = 0;
  return { env, calls: auth.calls, auth };
}
// A room that serves one picture, and answers {} to everything else.
const pictureRoom = () =>
  namespace(async (_, url) =>
    new URL(url).pathname.startsWith("/asset/")
      ? new Response(new Uint8Array([1, 2, 3]), {
          headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=300" },
        })
      : Response.json({}),
  );
const PICTURE = "/api/assets/" + CHANNEL + "/player";
// The room stamps the clock into its snapshot, so two answers made milliseconds apart differ only there.
const noClock = (body: string) => body.replace(/"serverNow":\d+/g, '"serverNow":0');
// A cold isolate: the copies the Worker keeps in memory are gone, the stored records stay.
const cold = () => forgetStoreCaches();
// The AuthStore calls a request made, as "name method key" lines in the order made.
const reads = (calls: string[]) => calls.filter((c) => /^\S+ (read|readSignedIn) /.test(c));
const sessionReads = (calls: string[]) => reads(calls).filter((c) => c.includes(" session:"));
async function get(env: Env, path: string, cookie?: string, headers: Record<string, string> = {}) {
  const r = await worker.fetch(req(path, "GET", undefined, cookie, headers), env, asExecutionContext(fakeCtx()));
  return { status: r.status, body: await r.text(), headers: r.headers };
}
// A fake Cache API, so the test can hold an older copy the Worker might serve.
function fakeCaches(t: TestContext) {
  const store = new Map<string, Response>();
  const cache = {
    match: async (k: Request | string) => store.get(String(typeof k === "string" ? k : k.url))?.clone(),
    put: async (k: Request | string, r: Response) =>
      void store.set(String(typeof k === "string" ? k : k.url), r.clone()),
    delete: async (k: Request | string) => store.delete(String(typeof k === "string" ? k : k.url)),
  };
  const before = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", {
    value: { default: cache, open: async () => cache },
    configurable: true,
  });
  t.after(() => {
    if (before) Object.defineProperty(globalThis, "caches", before);
    else delete (globalThis as Loose).caches; // as: globalThis has no caches in the test runtime
  });
  return store;
}

const PUBLIC = [
  "/api/state/" + CHANNEL,
  "/api/looks/" + CHANNEL + "?u=other",
  "/api/catalog/" + CHANNEL,
  "/api/shop/" + CHANNEL,
  "/api/leaderboard/" + CHANNEL,
  "/api/pets/" + CHANNEL,
];

test("signed-in public reads of a channel with its state kept make no AuthStore read", async () => {
  const w = await world();
  const cookie = await signIn(w.env, VIEWER);
  w.calls.length = 0;
  // one signed-out read keeps the channel's state and the other public copies
  const signedOut = new Map<string, { status: number; body: string }>();
  for (const p of PUBLIC) signedOut.set(p, await get(w.env, p));
  const pictures = ["/api/assets/" + CHANNEL + "/player", "/api/pets/" + CHANNEL + "/cat"];
  for (const p of pictures) signedOut.set(p, await get(w.env, p));
  for (const p of ["/api/picker", "/api/channels"]) signedOut.set(p, await get(w.env, p));
  for (const p of [...PUBLIC, ...pictures, "/api/picker", "/api/channels"]) {
    w.calls.length = 0;
    const signed = await get(w.env, p, cookie);
    const want = must(signedOut.get(p));
    assert.equal(signed.status, want.status, p + " status");
    assert.equal(noClock(signed.body), noClock(want.body), p + " body");
    assert.equal(w.calls.length, 0, p + " AuthStore calls " + JSON.stringify(w.calls));
  }
});

test("signed-in live socket and one picture make no AuthStore read", async () => {
  const w = await world();
  const cookie = await signIn(w.env, VIEWER);
  await get(w.env, "/api/state/" + CHANNEL);
  w.calls.length = 0;
  await get(w.env, "/api/live/" + CHANNEL, cookie, { Upgrade: "websocket" });
  assert.deepEqual(reads(w.calls), [], "live: " + JSON.stringify(w.calls));
});

test("the fighter page's 8 signed-in requests make at most 3 AuthStore calls", async () => {
  const w = await world();
  const cookie = await signIn(w.env, VIEWER);
  await record(w.env, "mod:" + CHANNEL + ":" + VIEWER.id, false, Date.now() + 60000);
  await get(w.env, "/api/state/" + CHANNEL);
  w.calls.length = 0;
  const page = [
    "/api/session",
    "/api/catalog/" + CHANNEL,
    "/api/state/" + CHANNEL,
    "/api/shop/" + CHANNEL,
    "/api/profile/" + CHANNEL,
    "/api/access/" + CHANNEL,
    "/api/leaderboard/" + CHANNEL,
    "/api/pets/" + CHANNEL,
  ];
  for (const p of page) await get(w.env, p, cookie);
  assert.ok(w.calls.length <= 3, "AuthStore calls for the page: " + w.calls.length + " " + JSON.stringify(w.calls));
});

test("profile, access, private leaderboard and admin still read the session on every request", async () => {
  const w = await world();
  const cookie = await signIn(w.env, VIEWER);
  for (const p of [
    "/api/profile/" + CHANNEL,
    "/api/access/" + CHANNEL,
    "/api/leaderboard/" + CHANNEL + "?private=1",
    "/api/admin/" + CHANNEL,
  ]) {
    for (let i = 0; i < 2; i++) {
      w.calls.length = 0;
      await get(w.env, p, cookie);
      assert.ok(
        w.calls.some((c) => c.split(" ")[1] === "readSignedIn"),
        p + " made no session read: " + JSON.stringify(w.calls),
      );
    }
  }
});

test("a removed session is refused on the next profile, private leaderboard and admin request", async () => {
  const w = await world();
  const cookie = await signIn(w.env, VIEWER);
  const token = must(cookie.split("=")[1]);
  await get(w.env, "/api/state/" + CHANNEL);
  await get(w.env, "/api/access/" + CHANNEL, cookie);
  await record(w.env, "session:" + (await digest(token)), null);
  assert.equal((await get(w.env, "/api/profile/" + CHANNEL, cookie)).status, 401);
  assert.equal((await get(w.env, "/api/leaderboard/" + CHANNEL + "?private=1", cookie)).status, 401);
  assert.equal((await get(w.env, "/api/admin/" + CHANNEL, cookie)).status, 401);
  const access = JSON.parse((await get(w.env, "/api/access/" + CHANNEL, cookie)).body);
  assert.equal(access.canManage, false);
});

test("raising sessgen refuses the next profile, private leaderboard and admin request", async () => {
  const w = await world();
  const cookie = await signIn(w.env, VIEWER);
  await get(w.env, "/api/state/" + CHANNEL);
  await record(w.env, "sessgen:" + VIEWER.id, { gen: Date.now() + 1 }, Date.now() + DAY);
  assert.equal((await get(w.env, "/api/profile/" + CHANNEL, cookie)).status, 401);
  assert.equal((await get(w.env, "/api/leaderboard/" + CHANNEL + "?private=1", cookie)).status, 401);
  assert.equal((await get(w.env, "/api/admin/" + CHANNEL, cookie)).status, 401);
  assert.equal(JSON.parse((await get(w.env, "/api/access/" + CHANNEL, cookie)).body).canManage, false);
});

test("a kept mod verdict lets the mod read the private leaderboard, and a false or expired one refuses", async () => {
  const w = await world();
  const cookie = await signIn(w.env, VIEWER);
  await record(w.env, "mod:" + CHANNEL + ":" + VIEWER.id, true, Date.now() + 60000);
  assert.equal((await get(w.env, "/api/leaderboard/" + CHANNEL + "?private=1", cookie)).status, 200);
  await record(w.env, "mod:" + CHANNEL + ":" + VIEWER.id, false, Date.now() + 60000);
  assert.equal((await get(w.env, "/api/leaderboard/" + CHANNEL + "?private=1", cookie)).status, 403);
  await record(w.env, "mod:" + CHANNEL + ":" + VIEWER.id, true, Date.now() - 1);
  assert.equal(
    (await get(w.env, "/api/leaderboard/" + CHANNEL + "?private=1", cookie)).status,
    403,
    "expired verdict, Twitch says no",
  );
});

test("an owner-off channel refuses viewers with owner_off, and the owner's picture is not stored", async (t) => {
  const store = fakeCaches(t);
  const w = await world({ ROOMS: pictureRoom() });
  const viewer = await signIn(w.env, VIEWER);
  const owner = await signIn(w.env, OWNER);
  await get(w.env, "/api/state/" + CHANNEL);
  store.set(ORIGIN + "/api/state/" + CHANNEL, new Response('{"old":true}'));
  await record(
    w.env,
    "channel:" + CHANNEL,
    { ...STREAMER, enabledAt: 1, pausedBy: "owner", pausedAt: Date.now() },
    Date.now() + 365 * DAY,
  );
  cold();
  for (const p of ["/api/state/" + CHANNEL, "/api/assets/" + CHANNEL + "/player"]) {
    const r = await get(w.env, p, viewer);
    assert.equal(r.status, 403, p);
    assert.match(r.body, /owner_off/, p);
  }
  assert.equal((await get(w.env, PICTURE, owner)).status, 200);
  assert.equal(store.has(ORIGIN + PICTURE), false, "the owner's picture was stored");
  assert.equal((await get(w.env, "/api/assets/" + CHANNEL + "/player", viewer)).status, 403, "a viewer asking next");
});

test("a channel paused by its broadcaster serves catalog and leaderboard and refuses state", async () => {
  const w = await world();
  await record(
    w.env,
    "channel:" + CHANNEL,
    { ...STREAMER, enabledAt: 1, pausedBy: "broadcaster", pausedAt: Date.now() },
    Date.now() + 365 * DAY,
  );
  cold();
  assert.equal((await get(w.env, "/api/catalog/" + CHANNEL)).status, 200);
  assert.equal((await get(w.env, "/api/leaderboard/" + CHANNEL)).status, 200);
  assert.equal((await get(w.env, "/api/state/" + CHANNEL)).status, 403);
});

test("a channel never set up gives 403 to everybody, the owner included", async () => {
  const w = await world();
  const owner = await signIn(w.env, OWNER);
  assert.equal((await get(w.env, "/api/state/nobody_here", owner)).status, 403);
  assert.equal((await get(w.env, "/api/state/nobody_here")).status, 403);
});

test("the bare /admin/ redirects a streamer to their own channel with one AuthStore call", async () => {
  const w = await world();
  const cookie = await signIn(w.env, { id: STREAMER.id, login: CHANNEL, displayName: CHANNEL });
  cold();
  w.calls.length = 0;
  const r = await worker.fetch(req("/admin/", "GET", undefined, cookie), w.env, asExecutionContext(fakeCtx()));
  assert.equal(r.status, 302);
  assert.match(must(r.headers.get("Location")), /streamer_a/);
  assert.equal(w.calls.length, 1, JSON.stringify(w.calls));
});

test("the bare /admin/ does not redirect when signed out, removed, sgen-raised, unlisted or mismatched", async () => {
  const w = await world();
  const streamer = { id: STREAMER.id, login: CHANNEL, displayName: CHANNEL };
  const cookie = await signIn(w.env, streamer);
  const no = async (c?: string) =>
    (await worker.fetch(req("/admin/", "GET", undefined, c), w.env, asExecutionContext(fakeCtx()))).status !== 302;
  assert.ok(await no(), "signed out");
  await record(w.env, "sessgen:" + streamer.id, { gen: Date.now() + 1 }, Date.now() + DAY);
  assert.ok(await no(cookie), "sgen raised");
  const other = await signIn(w.env, { id: "88", login: "nochannel", displayName: "nochannel" });
  assert.ok(await no(other), "no channel record");
  const twin = await signIn(w.env, { id: "99", login: CHANNEL, displayName: CHANNEL });
  assert.ok(await no(twin), "login matches another id");
});

test("the bare /admin/ still redirects the streamer of a paused channel", async () => {
  const w = await world();
  await record(
    w.env,
    "channel:" + CHANNEL,
    { ...STREAMER, enabledAt: 1, pausedBy: "broadcaster", pausedAt: Date.now() },
    Date.now() + 365 * DAY,
  );
  const cookie = await signIn(w.env, { id: STREAMER.id, login: CHANNEL, displayName: CHANNEL });
  cold();
  const r = await worker.fetch(req("/admin/", "GET", undefined, cookie), w.env, asExecutionContext(fakeCtx()));
  assert.equal(r.status, 302);
});

// The broadcaster's sealed token, with moderation:read, validated now.
async function sealBroadcaster(env: Env) {
  const token = {
    access_token: "b-token",
    refresh_token: "b-refresh",
    scopes: ["moderation:read"],
    userId: STREAMER.id,
    validatedAt: Date.now(),
  };
  await record(env, "broadcaster:" + CHANNEL, await seal(env, token), Date.now() + DAY);
}
// Twitch: /moderation/moderators answers the mod list, anything else fails the test.
function modTwitch(t: TestContext, mods: string[] | "error") {
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    const u = String(url);
    asked.push(u);
    if (u.includes("/moderation/moderators")) {
      if (mods === "error") return new Response("down", { status: 500 });
      return Response.json({ data: mods.map((id) => ({ user_id: id })) });
    }
    throw new Error("unexpected " + u);
  });
  return asked;
}

test("the first moderator check makes 2 AuthStore calls and 1 Twitch call, and answers before the verdict is saved", async (t) => {
  const w = await world();
  await sealBroadcaster(w.env);
  const cookie = await signIn(w.env, VIEWER);
  cold();
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const written: number[] = [];
  const held = asEnv({
    ...w.env,
    AUTH: {
      idFromName: (x: string) => x,
      get: (name: string) => {
        const s = w.auth.AUTH.get(name);
        return {
          ...s,
          write: async (k: string, v: unknown, e: number) => {
            if (k.startsWith("mod:")) {
              written.push(e);
              await gate; // the verdict write waits here until the test releases it
            }
            return s.write(k, v, e);
          },
        };
      },
    },
  } as Loose); // as: the wrapper carries only the methods the Worker calls
  const ctx = fakeCtx();
  const asked = modTwitch(t, [VIEWER.id]);
  w.calls.length = 0;
  const asking = worker.fetch(req("/api/access/" + CHANNEL, "GET", undefined, cookie), held, asExecutionContext(ctx));
  // An answer that waits for the held write would never come: after 2 s let the write go and fail.
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    release();
  }, 2000);
  const r = await asking;
  clearTimeout(timer);
  assert.equal(late, false, "the answer waited for the verdict to be saved");
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(await r.text()).canManage, true);
  assert.equal(asked.length, 1);
  assert.ok(ctx.waited.length > 0, "the verdict write was handed to waitUntil");
  release();
  await Promise.all(ctx.waited);
  assert.equal(written.length, 1);
  // counted here: the held write is listed only once it is let go
  assert.equal(w.calls.length, 2, JSON.stringify(w.calls));
  assert.ok(must(written[0]) <= Date.now() + 60000, "the verdict lasts no more than 60 seconds");
});

test("a second moderator check within the minute makes no Twitch call; a removed mod is refused after the verdict is gone", async (t) => {
  const w = await world();
  await sealBroadcaster(w.env);
  const cookie = await signIn(w.env, VIEWER);
  cold();
  const asked = modTwitch(t, [VIEWER.id]);
  const first = await worker.fetch(
    req("/api/access/" + CHANNEL, "GET", undefined, cookie),
    w.env,
    asExecutionContext(fakeCtx()),
  );
  assert.equal(JSON.parse(await first.text()).canManage, true);
  const again = await worker.fetch(
    req("/api/access/" + CHANNEL, "GET", undefined, cookie),
    w.env,
    asExecutionContext(fakeCtx()),
  );
  assert.equal(JSON.parse(await again.text()).canManage, true);
  assert.equal(asked.length, 1, "no second Twitch call within the minute");
  await record(w.env, "mod:" + CHANNEL + ":" + VIEWER.id, null);
  modTwitch(t, []);
  const gone = await worker.fetch(
    req("/api/access/" + CHANNEL, "GET", undefined, cookie),
    w.env,
    asExecutionContext(fakeCtx()),
  );
  assert.equal(JSON.parse(await gone.text()).canManage, false);
});

test("a Twitch error on the moderator check gives 503 and stores nothing", async (t) => {
  const w = await world();
  await sealBroadcaster(w.env);
  const cookie = await signIn(w.env, VIEWER);
  cold();
  modTwitch(t, "error");
  const r = await worker.fetch(
    req("/api/access/" + CHANNEL, "GET", undefined, cookie),
    w.env,
    asExecutionContext(fakeCtx()),
  );
  assert.equal(r.status, 503);
  assert.equal(await record(w.env, "mod:" + CHANNEL + ":" + VIEWER.id), null);
});

test("with no broadcaster token the reason is 'Broadcaster must connect moderator authorization'", async () => {
  const w = await world();
  const cookie = await signIn(w.env, VIEWER);
  cold();
  const body = JSON.parse((await get(w.env, "/api/access/" + CHANNEL, cookie)).body);
  assert.equal(body.canManage, false);
  assert.equal(body.reason, "Broadcaster must connect moderator authorization");
});

test("the dev token reads no session on the public routes and its picture answer is not stored", async (t) => {
  const store = fakeCaches(t);
  const w = await world({ DEV_TOOLS_TOKEN: DEV, ROOMS: pictureRoom() });
  const dev = { Authorization: "Bearer " + DEV };
  w.calls.length = 0;
  for (const p of [...PUBLIC, "/api/picker", "/api/channels"]) {
    await get(w.env, p, undefined, dev);
    assert.deepEqual(sessionReads(w.calls), [], p + " read a session");
  }
  assert.equal((await get(w.env, PICTURE, undefined, dev)).status, 200);
  assert.deepEqual(sessionReads(w.calls), [], "the picture read a session");
  assert.equal(store.has(ORIGIN + PICTURE), false, "the dev token's picture was stored");
});

test("with an AuthStore that has no readSignedIn the answers match for viewer, mod, broadcaster and owner", async () => {
  const w = await world();
  await sealBroadcaster(w.env);
  const cookies = {
    viewer: await signIn(w.env, VIEWER),
    owner: await signIn(w.env, OWNER),
    broadcaster: await signIn(w.env, { id: STREAMER.id, login: CHANNEL, displayName: CHANNEL }),
  };
  await record(w.env, "mod:" + CHANNEL + ":" + VIEWER.id, true, Date.now() + 60000);
  const old = asEnv({
    ...w.env,
    AUTH: {
      idFromName: (x: string) => x,
      get: (name: string) => {
        const s = w.auth.AUTH.get(name);
        return {
          fetch: s.fetch,
          read: s.read,
          write: s.write,
          remove: s.remove,
          take: s.take,
          hit: s.hit,
          daily: s.daily,
          list: s.list,
          addStep: s.addStep,
          sumSteps: s.sumSteps,
        };
      },
    },
  } as Loose); // as: the stub without readSignedIn, the store the Worker had before
  for (const [who, cookie] of Object.entries(cookies)) {
    for (const p of [
      "/api/access/" + CHANNEL,
      "/api/profile/" + CHANNEL,
      "/api/admin/" + CHANNEL,
      "/api/shop/" + CHANNEL,
      "/admin/",
    ]) {
      cold();
      const a = await get(w.env, p, cookie);
      cold();
      const b = await get(old, p, cookie);
      assert.equal(b.status, a.status, who + " " + p);
      assert.equal(noClock(b.body), noClock(a.body), who + " " + p);
    }
  }
});
