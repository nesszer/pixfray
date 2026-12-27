// A picker answer kept in the colo may be served past its 30 s ttl for up to 120 s (EDGE_STALE.picker): the old copy goes
// out at once, one background refresh runs under waitUntil, and a failed refresh keeps the old copy without extending its life.
// Run with: node --import ./tests/register.ts --test tests/cost-picker-stale.test.ts
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { edgeCached } from "../server/edge-cache.ts";
import worker from "../server/worker.ts";
import { asEnv, asExecutionContext, must } from "./fakes.ts";
import { ORIGIN, SECRETS, namespace, req, sqliteAuth } from "./worker-fakes.ts";

const TTL = 30;
const STALE = 120;

/** caches.default kept in a Map by URL, honouring max-age on the test's clock, installed as the global for one test. */
function fakeCaches(t: TestContext) {
  const stored = new Map<string, Response>();
  const until = new Map<string, number>();
  const cache = {
    match: async (key: Request) => (Date.now() < (until.get(key.url) ?? 0) ? stored.get(key.url)?.clone() : undefined),
    put: async (key: Request, r: Response) => {
      const maxAge = Number(/max-age=(\d+)/.exec(r.headers.get("Cache-Control") ?? "")?.[1] ?? 0);
      until.set(key.url, Date.now() + maxAge * 1000);
      stored.set(key.url, r);
    },
  };
  Object.defineProperty(globalThis, "caches", { value: { default: cache }, configurable: true });
  t.after(() => Reflect.deleteProperty(globalThis, "caches"));
  return stored;
}

/** Date.now under the test's control. */
function clock(t: TestContext) {
  const c = { now: 1_000_000 };
  t.mock.method(Date, "now", () => c.now);
  return c;
}

/** A waiter that keeps every waitUntil promise so the test can wait for the background refresh. */
function waiter() {
  const pending: Promise<unknown>[] = [];
  return { pending, ctx: { waitUntil: (p: Promise<unknown>) => void pending.push(p) } };
}

const picker = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

/** A counted producer that returns the next scripted answer. */
function producer(answers: (() => Response | Promise<Response>)[] | (() => Response | Promise<Response>)) {
  const list = Array.isArray(answers) ? answers : [answers];
  const calls = { n: 0 };
  const produce = async () => {
    const i = Math.min(calls.n, list.length - 1);
    calls.n++;
    return must(list[i])();
  };
  return { produce, calls };
}

const key = (name: string) => ORIGIN + "/api/picker-" + name;

test("a copy younger than the 30 s ttl is a plain hit with no producer call", async (t) => {
  fakeCaches(t);
  const c = clock(t);
  const w = waiter();
  const p = producer(() => picker({ v: 1 }));
  await edgeCached(key("ttl"), TTL, w.ctx, p.produce, { stale: STALE });
  w.pending.length = 0; // the first read's own put
  c.now += 29_999;
  const r = await edgeCached(key("ttl"), TTL, w.ctx, p.produce, { stale: STALE });
  assert.equal(r.headers.get("X-PixFray-Edge"), "hit");
  assert.equal(p.calls.n, 1, "no refresh inside the ttl");
  assert.equal(w.pending.length, 0);
});

test("a copy older than the ttl but within the stale window is served at once, with one background refresh", async (t) => {
  fakeCaches(t);
  const c = clock(t);
  const w = waiter();
  const p = producer([() => picker({ v: 1 }), () => picker({ v: 2 })]);
  await edgeCached(key("bg"), TTL, w.ctx, p.produce, { stale: STALE });
  await Promise.all(w.pending.splice(0)); // the first read's own put
  c.now += 60_000;
  const r = await edgeCached(key("bg"), TTL, w.ctx, p.produce, { stale: STALE });
  assert.equal(r.headers.get("X-PixFray-Edge"), "hit", "the old copy goes out at once");
  assert.deepEqual(await r.json(), { v: 1 });
  assert.equal(w.pending.length, 1, "one refresh is handed to waitUntil");
  await Promise.all(w.pending);
  assert.equal(p.calls.n, 2, "the refresh ran once");
});

test("concurrent readers in one isolate share one refresh", async (t) => {
  fakeCaches(t);
  const c = clock(t);
  const w = waiter();
  const p = producer([() => picker({ v: 1 }), () => picker({ v: 2 })]);
  await edgeCached(key("share"), TTL, w.ctx, p.produce, { stale: STALE });
  c.now += 60_000;
  const readers = await Promise.all(
    Array.from({ length: 20 }, () => edgeCached(key("share"), TTL, w.ctx, p.produce, { stale: STALE })),
  );
  assert.ok(readers.every((r) => r.headers.get("X-PixFray-Edge") === "hit"));
  await Promise.all(w.pending);
  assert.equal(p.calls.n, 2, "20 stale readers, one refresh");
});

test("a copy older than the stale window is produced in the foreground", async (t) => {
  fakeCaches(t);
  const c = clock(t);
  const w = waiter();
  const p = producer([() => picker({ v: 1 }), () => picker({ v: 2 })]);
  await edgeCached(key("old"), TTL, w.ctx, p.produce, { stale: STALE });
  c.now += STALE * 1000;
  const r = await edgeCached(key("old"), TTL, w.ctx, p.produce, { stale: STALE });
  assert.equal(r.headers.get("X-PixFray-Edge"), null, "not answered from the copy");
  assert.deepEqual(await r.json(), { v: 2 });
});

test("a failed refresh (throw or non-200) keeps the old copy and logs once per failure", async (t) => {
  fakeCaches(t);
  const c = clock(t);
  const warned: unknown[] = [];
  t.mock.method(console, "warn", (...a: unknown[]) => void warned.push(a));
  const w = waiter();
  const p = producer([
    () => picker({ v: 1 }),
    () => Promise.reject(new Error("boom")),
    () => picker({ err: true }, 500),
  ]);
  await edgeCached(key("fail"), TTL, w.ctx, p.produce, { stale: STALE });
  c.now += 40_000;
  await edgeCached(key("fail"), TTL, w.ctx, p.produce, { stale: STALE });
  await Promise.allSettled(w.pending);
  assert.equal(warned.length, 1, "logged once for the refresh that threw");
  c.now += 1000;
  const again = await edgeCached(key("fail"), TTL, w.ctx, p.produce, { stale: STALE });
  assert.equal(again.headers.get("X-PixFray-Edge"), "hit");
  assert.deepEqual(await again.json(), { v: 1 }, "the old copy is still served");
  await Promise.allSettled(w.pending);
  assert.equal(p.calls.n, 3, "the next reader started a new refresh");
  assert.equal(warned.length, 2, "logged once more for the refresh that answered 500");
});

test("a failed refresh does not extend the copy's life past the stale window", async (t) => {
  fakeCaches(t);
  const c = clock(t);
  const w = waiter();
  const p = producer([() => picker({ v: 1 }), () => picker({ v: 2 }, 500), () => picker({ v: 3 })]);
  await edgeCached(key("life"), TTL, w.ctx, p.produce, { stale: STALE });
  c.now += 60_000;
  await edgeCached(key("life"), TTL, w.ctx, p.produce, { stale: STALE });
  await Promise.allSettled(w.pending);
  c.now += (STALE - 60 + 1) * 1000; // 121 s after the copy was read
  const r = await edgeCached(key("life"), TTL, w.ctx, p.produce, { stale: STALE });
  assert.equal(r.headers.get("X-PixFray-Edge"), null, "past the stale window: produced, not served");
  assert.deepEqual(await r.json(), { v: 3 });
});

test("a refresh that sets a cookie is not stored", async (t) => {
  const stored = fakeCaches(t);
  const c = clock(t);
  const w = waiter();
  const p = producer([() => picker({ v: 1 }), () => picker({ v: 2 }, 200, { "Set-Cookie": "s=1" })]);
  await edgeCached(key("cookie"), TTL, w.ctx, p.produce, { stale: STALE });
  c.now += 60_000;
  await edgeCached(key("cookie"), TTL, w.ctx, p.produce, { stale: STALE });
  await Promise.allSettled(w.pending);
  assert.equal(p.calls.n, 2, "the refresh ran");
  const copy = stored.get(key("cookie"));
  assert.equal(copy?.headers.get("X-PixFray-Started"), String(1_000_000), "its read time is unchanged");
  assert.deepEqual(await copy?.json(), { v: 1 }, "the stored copy is still the first answer");
});

test("the stored read time is taken before produce() starts, not after it", async (t) => {
  const stored = fakeCaches(t);
  const c = clock(t);
  const w = waiter();
  const p = producer(async () => {
    c.now += 5000; // the room takes 5 s
    return picker({ v: 1 });
  });
  await edgeCached(key("started"), TTL, w.ctx, p.produce, { stale: STALE });
  await Promise.all(w.pending);
  assert.equal(stored.get(key("started"))?.headers.get("X-PixFray-Started"), String(1_000_000));
  c.now = 1_060_000;
  await edgeCached(key("started"), TTL, w.ctx, p.produce, { stale: STALE });
  await Promise.all(w.pending);
  assert.equal(p.calls.n, 2, "the background refresh ran");
  assert.equal(stored.get(key("started"))?.headers.get("X-PixFray-Started"), String(1_060_000));
});

test("a refresh that never settles stops blocking after 30 s", { timeout: 5000 }, async (t) => {
  fakeCaches(t);
  const c = clock(t);
  const w = waiter();
  const first = picker({ v: 1 });
  const p = producer([() => first, () => new Promise<Response>(() => {}), () => picker({ v: 3 })]);
  await edgeCached(key("hang"), TTL, w.ctx, p.produce, { stale: STALE });
  c.now += 60_000;
  await edgeCached(key("hang"), TTL, w.ctx, p.produce, { stale: STALE });
  c.now += 29_000;
  await edgeCached(key("hang"), TTL, w.ctx, p.produce, { stale: STALE });
  assert.equal(p.calls.n, 2, "29 s on: still one refresh");
  c.now += 2000;
  const r = await edgeCached(key("hang"), TTL, w.ctx, p.produce, { stale: STALE });
  assert.equal(r.headers.get("X-PixFray-Edge"), "hit", "91 s old: still answered from the copy");
  await w.pending.at(-1);
  assert.equal(p.calls.n, 3, "a new refresh was started beside the stuck one");
});

test("a hit goes out no-store with the edge header and no internal headers", async (t) => {
  fakeCaches(t);
  const c = clock(t);
  const w = waiter();
  const p = producer(() => picker({ v: 1 }));
  await edgeCached(key("headers"), TTL, w.ctx, p.produce, { stale: STALE });
  c.now += 60_000;
  const r = await edgeCached(key("headers"), TTL, w.ctx, p.produce, { stale: STALE });
  assert.equal(r.headers.get("Cache-Control"), "no-store");
  assert.equal(r.headers.get("X-PixFray-Edge"), "hit");
  assert.equal(r.headers.get("X-PixFray-Started"), null);
  assert.equal(r.headers.get("X-PixFray-Cache-Control"), null);
});

test("a copy is served up to, not including, 120 s after its read began", async (t) => {
  fakeCaches(t);
  const c = clock(t);
  const w = waiter();
  const p = producer([() => picker({ v: 1 }), () => picker({ v: 2 }, 500)]);
  t.mock.method(console, "warn", () => {});
  await edgeCached(key("edge"), TTL, w.ctx, p.produce, { stale: STALE });
  for (const age of [30_000, 119_999]) {
    c.now = 1_000_000 + age;
    const r = await edgeCached(key("edge"), TTL, w.ctx, p.produce, { stale: STALE });
    assert.equal(r.headers.get("X-PixFray-Edge"), "hit", age + " ms");
    await Promise.all(w.pending);
  }
  assert.equal(p.calls.n, 3, "each of the two reads started a refresh");
});

test("a copy with a missing, unreadable, future or 120 s old read time is not served when there is a ctx", async (t) => {
  fakeCaches(t);
  clock(t);
  const w = waiter();
  for (const started of [null, "", "soon", "1000001", "880000"]) {
    const p = producer(() => picker({ v: 2 }));
    const headers: Record<string, string> = { "Cache-Control": "public, max-age=120" };
    if (started !== null) headers["X-PixFray-Started"] = started;
    await caches.default.put(new Request(key("bad")), picker({ v: 1 }, 200, headers));
    const r = await edgeCached(key("bad"), TTL, w.ctx, p.produce, { stale: STALE });
    assert.equal(r.headers.get("X-PixFray-Edge"), null, "read time " + started);
    assert.equal(p.calls.n, 1, "read time " + started);
  }
});

test("without waitUntil the copy keeps the 30 s ttl; without caches every read is produced", async (t) => {
  const p = producer(() => picker({ v: 1 }));
  for (let i = 0; i < 2; i++) await edgeCached(key("plain"), TTL, waiter().ctx, p.produce, { stale: STALE });
  assert.equal(p.calls.n, 2, "no caches: both reads produced");
  const stored = fakeCaches(t);
  const c = clock(t);
  await edgeCached(key("plain"), TTL, undefined, p.produce, { stale: STALE });
  assert.equal(stored.get(key("plain"))?.headers.get("Cache-Control"), "public, max-age=30");
  c.now += 30_000;
  const r = await edgeCached(key("plain"), TTL, undefined, p.produce, { stale: STALE });
  assert.equal(r.headers.get("X-PixFray-Edge"), null);
  assert.equal(p.calls.n, 4);
});

test("only /api/picker has the stale window, and its refresh asks the rooms again", async (t) => {
  const stored = fakeCaches(t);
  const c = clock(t);
  const w = waiter();
  const ctx = asExecutionContext({ ...w.ctx, passThroughOnException() {}, props: {} });
  let elo = 1000;
  const env = asEnv({
    ...SECRETS,
    AUTH: sqliteAuth().AUTH,
    ROOMS: namespace(async (_channel, url) =>
      new URL(url).pathname === "/leaderboard"
        ? Response.json([{ displayName: "A", username: "a", elo, avatar: "player", wins: 1, losses: 0 }])
        : Response.json([]),
    ),
    ASSETS: { fetch: async () => Response.json([{ id: "player" }]) },
  });
  const read = async (path: string) => {
    const r = await worker.fetch(req(path), env, ctx);
    await Promise.all(w.pending.splice(0));
    return r;
  };
  const top = async (r: Response) => {
    const { channels } = await r.json<{ channels: { top: { elo: number }[] }[] }>();
    return channels[0]?.top[0]?.elo;
  };
  const maxAge = (path: string) => stored.get(ORIGIN + path)?.headers.get("Cache-Control");

  assert.equal(await top(await read("/api/picker")), 1000);
  assert.equal(maxAge("/api/picker"), "public, max-age=120");
  elo = 1100;
  c.now += 31_000;
  const old = await read("/api/picker");
  assert.equal(old.headers.get("X-PixFray-Edge"), "hit");
  assert.equal(await top(old), 1000, "the old copy goes out");
  assert.equal(await top(await read("/api/picker")), 1100, "the refresh stored the new rank");

  await read("/api/catalog/nesszerra");
  await read("/api/state/nesszerra");
  assert.equal(maxAge("/api/catalog/nesszerra"), "public, max-age=10");
  assert.equal(maxAge("/api/state/nesszerra"), "public, max-age=2");
});
