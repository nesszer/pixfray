// Signed-in channel requests read their records in one AuthStore call: the same answers and the same AuthStore call counts as before, on the new store and on one from before readSignedIn.
import test from "node:test";
import assert from "node:assert/strict";
import { authStub, record, sessionKey } from "../server/auth.ts";
import type { Env } from "../server/env.ts";
import { asEnv } from "./fakes.ts";
import { OWNER, SECRETS, VIEWER, call, forgetStoreCaches, namespace, signIn, sqliteAuth } from "./worker-fakes.ts";
import type { Namespace, User } from "./worker-fakes.ts";

const DAY = 86400000;
const STREAMER: User = { id: "77", login: "streamer_a", displayName: "Streamer_A" };
const OTHER: User = { id: "3", login: "other", displayName: "Other" };
const PROFILE = { avatar: "player", color: "#123456", defaultAbility: "strike" };

const ROOMS = namespace(async (_c, url) => {
  const path = new URL(url).pathname;
  return Response.json(path === "/catalog" ? [] : { ok: true, path });
});

/** The Worker's bindings for these tests with AUTH as given: no owner id, and the rooms answer the path they got. */
function envWith(AUTH: Namespace): Env {
  return asEnv({ ...SECRETS, AUTH, ROOMS, ASSETS: { fetch: async () => Response.json([{ id: "player" }]) } });
}

/** The same store as an AuthStore from before readSignedIn sees it: its stubs have no such method. */
function oldStore(AUTH: Namespace): Namespace {
  return {
    idFromName: (x: string) => x,
    get: (name: string) => Object.assign({}, AUTH.get(name), { readSignedIn: undefined }),
  };
}

/** The records the channel routes read: the owner, the streamer's channel, and a mod verdict for the viewer (id 2). */
async function seed(env: Env): Promise<void> {
  await record(env, "owner:nesszerra", { id: "1" }, Date.now() + DAY);
  await record(env, "channel:streamer_a", { id: "77", login: "streamer_a", enabledAt: 1 }, Date.now() + 365 * DAY);
  await record(env, "mod:streamer_a:2", true, Date.now() + 60000);
}

/** AuthStore reads made by one request, leaving out the keys that are not part of the signed-in read. */
function reads(calls: string[]): number {
  return calls.filter((c) => {
    const [, method, key = ""] = c.split(" ");
    return (method === "read" || method === "readSignedIn") && !/^(fighters:|broadcaster:|modsconnected:)/.test(key);
  }).length;
}

/** One request on a cold isolate: its answer and the AuthStore reads it made. */
async function measure(calls: string[], env: Env, path: string, method: string, data: unknown, cookie?: string) {
  forgetStoreCaches();
  calls.length = 0;
  const res = await call(env, path, method, data, cookie);
  return { res, reads: reads(calls) };
}

test("signed-in channel requests make the same answers with [old, new] AuthStore reads", async () => {
  const auth = sqliteAuth(),
    env = envWith(auth.AUTH),
    old = envWith(oldStore(auth.AUTH));
  await seed(env);
  const viewer = await signIn(env, VIEWER),
    broadcaster = await signIn(env, STREAMER),
    owner = await signIn(env, OWNER);
  const cases: { name: string; path: string; method?: string; data?: unknown; cookie?: string; counts: number[] }[] = [
    {
      name: "viewer POST /api/profile",
      path: "/api/profile/streamer_a",
      method: "POST",
      data: PROFILE,
      cookie: viewer,
      counts: [3, 1],
    },
    { name: "viewer GET /api/shop", path: "/api/shop/streamer_a", cookie: viewer, counts: [3, 1] },
    {
      name: "viewer GET /api/access (cached mod verdict)",
      path: "/api/access/streamer_a",
      cookie: viewer,
      counts: [4, 1],
    },
    { name: "mod GET /api/admin", path: "/api/admin/streamer_a", cookie: viewer, counts: [4, 1] },
    { name: "broadcaster GET /api/access", path: "/api/access/streamer_a", cookie: broadcaster, counts: [4, 1] },
    { name: "owner GET /api/admin", path: "/api/admin/streamer_a", cookie: owner, counts: [3, 1] },
    { name: "signed-out GET /api/access", path: "/api/access/streamer_a", counts: [1, 1] },
  ];
  for (const c of cases) {
    const o = await measure(auth.calls, old, c.path, c.method ?? "GET", c.data, c.cookie);
    const n = await measure(auth.calls, env, c.path, c.method ?? "GET", c.data, c.cookie);
    assert.equal(n.res.status, o.res.status, c.name + ": status");
    assert.deepEqual(n.res.body, o.res.body, c.name + ": body");
    assert.deepEqual([o.reads, n.reads], c.counts, c.name + ": reads [old, new]");
  }
  const access = await measure(auth.calls, env, "/api/access/streamer_a", "GET", undefined, viewer);
  assert.equal(access.res.body.canManage, true, "the cached mod verdict still answers canManage");
  // the repeat of a signed-out state read: warm once, then count only the second request
  for (const e of [old, env]) {
    forgetStoreCaches();
    await call(e, "/api/state/streamer_a");
    auth.calls.length = 0;
    await call(e, "/api/state/streamer_a");
    assert.equal(reads(auth.calls), 0, "signed-out state repeat reads nothing");
  }
});

test("sign-out and sign-out everywhere take effect on the very next request", async () => {
  const auth = sqliteAuth(),
    env = envWith(auth.AUTH);
  await seed(env);
  const cookie = await signIn(env, VIEWER),
    profile = () => call(env, "/api/profile/streamer_a", "GET", undefined, cookie);
  assert.equal((await profile()).status, 200);
  await authStub(env).remove(
    (await sessionKey(new Request("https://chat.miolaf.xyz", { headers: { Cookie: cookie } }))) ?? "",
  );
  assert.equal((await profile()).status, 401, "a removed session is refused at once");
  await signIn(env, VIEWER);
  assert.equal((await profile()).status, 200);
  await record(env, "sessgen:2", { gen: Date.now() + 1000 }, Date.now() + DAY);
  assert.equal((await profile()).status, 401, "a newer sign-out generation is refused at once");
});

test("a pause by the owner is read on the next request, and lifting it to the broadcaster is too", async () => {
  const auth = sqliteAuth(),
    env = envWith(auth.AUTH);
  await seed(env);
  const cookie = await signIn(env, VIEWER),
    post = () => call(env, "/api/profile/streamer_a", "POST", PROFILE, cookie);
  await record(
    env,
    "channel:streamer_a",
    { id: "77", login: "streamer_a", enabledAt: 1, pausedAt: Date.now(), pausedBy: "owner" },
    Date.now() + 365 * DAY,
  );
  const paused = await post();
  assert.equal(paused.status, 403);
  assert.equal(paused.body.reason, "owner_off");
  await record(
    env,
    "channel:streamer_a",
    { id: "77", login: "streamer_a", enabledAt: 1, pausedAt: Date.now(), pausedBy: "broadcaster" },
    Date.now() + 365 * DAY,
  );
  assert.notEqual((await post()).body.reason, "owner_off", "the next answer has no owner_off");
});

test("a mod verdict whose expiry has passed is not used", async () => {
  const auth = sqliteAuth(),
    env = envWith(auth.AUTH);
  await seed(env);
  const cookie = await signIn(env, VIEWER),
    access = () => call(env, "/api/access/streamer_a", "GET", undefined, cookie);
  assert.equal((await access()).body.canManage, true, "control: the live verdict");
  await record(env, "mod:streamer_a:2", true, Date.now() - 1000);
  const r = await access();
  assert.equal(r.body.canManage, false);
  assert.equal(r.body.reason, "Broadcaster must connect moderator authorization");
});

test("concurrent requests from a mod and another viewer keep their own answers", async () => {
  const auth = sqliteAuth(),
    env = envWith(auth.AUTH);
  await seed(env);
  const modCookie = await signIn(env, VIEWER),
    otherCookie = await signIn(env, OTHER);
  const access = (cookie: string) => call(env, "/api/access/streamer_a", "GET", undefined, cookie);
  const answers = await Promise.all([
    ...Array.from({ length: 10 }, () => access(modCookie)),
    ...Array.from({ length: 10 }, () => access(otherCookie)),
  ]);
  answers.slice(0, 10).forEach((r) => assert.equal(r.body.canManage, true, "the mod"));
  answers.slice(10).forEach((r) => assert.equal(r.body.canManage, false, "the other viewer"));
});

test("an AuthStore that is down answers a signed-in request with 503, as before", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "error", () => {});
  const good = sqliteAuth(),
    goodEnv = envWith(good.AUTH);
  await seed(goodEnv);
  const cookie = await signIn(goodEnv, VIEWER);
  const down = async (): Promise<never> => {
    throw new Error("AuthStore is down");
  };
  const AUTH: Namespace = {
    idFromName: (x: string) => x,
    get: () => ({
      fetch: down,
      read: down,
      readSignedIn: down,
      write: down,
      remove: down,
      take: down,
      hit: down,
      daily: down,
      list: down,
      addStep: down,
      sumSteps: down,
    }),
  };
  const r = await call(envWith(AUTH), "/api/shop/streamer_a", "GET", undefined, cookie);
  assert.equal(r.status, 503);
  assert.equal(r.body.error, "Service unavailable; check owner diagnostics");
});

test("readSignedIn takes a session key only", () => {
  const auth = sqliteAuth();
  assert.throws(() => auth.store.readSignedIn("owner:nesszerra", "streamer_a"), /Invalid key/);
});
