// A fresh catalog read (?fresh=1) is answered from the colo's copy when that copy was read less than 1 second ago, so
// repeated fresh reads make one room request. Older copies and plain reads keep the normal rules.
// Run with: node --import ./tests/register.ts --test tests/edge-fresh.test.ts
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { record } from "../server/auth.ts";
import { asEnv } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import { ORIGIN, SECRETS, namespace, req, sqliteAuth } from "./worker-fakes.ts";

const PATH = "/api/catalog/nesszerra";
const FRESH = PATH + "?fresh=1";

/** A caches.default kept in a Map by URL, installed as the global for one test. */
function fakeCaches(t: TestContext, { broken = false } = {}) {
  const stored = new Map<string, Response>();
  const cache = {
    match: async (key: Request) => (broken ? Promise.reject(new Error("cache down")) : stored.get(key.url)?.clone()),
    put: async (key: Request, r: Response) => {
      if (broken) throw new Error("cache down");
      stored.set(key.url, r);
    },
  };
  Object.defineProperty(globalThis, "caches", { value: { default: cache }, configurable: true });
  t.after(() => Reflect.deleteProperty(globalThis, "caches"));
  return stored;
}

/** The worker with a room whose sprite list the test changes; every room request is recorded. */
function environment(sprites: string[]) {
  const { AUTH } = sqliteAuth();
  const forwarded: Loose[] = [];
  const env = asEnv({
    ...SECRETS,
    AUTH,
    ROOMS: namespace(async (channel, url, init) => {
      const path = new URL(url).pathname;
      forwarded.push({ channel, path, method: init.method ?? "GET" });
      return Response.json(sprites.map((id) => ({ id, label: id })));
    }),
    ASSETS: { fetch: async () => Response.json([{ id: "player" }]) },
  });
  return { env, forwarded };
}

const roomHits = (f: ReturnType<typeof environment>, path: string, channel = "nesszerra") =>
  f.forwarded.filter((x) => x.path === "/catalog" && x.channel === channel).length;
// res.json() is untyped; the test reads only the id of each row, so the cast says the rows are loose objects.
const ids = async (res: Response) => ((await res.json()) as Loose[]).map((e) => e.id);

/** Date.now under the test's control: the stored copy's read time and the fresh window are measured on it. */
function clock(t: TestContext) {
  const c = { now: 1_000_000 };
  t.mock.method(Date, "now", () => c.now);
  return c;
}

test("50 fresh reads one after another within a second make one room request", async (t) => {
  fakeCaches(t);
  clock(t);
  const f = environment(["a"]);
  const replies: Response[] = [];
  for (let i = 0; i < 50; i++) replies.push(await worker.fetch(req(FRESH), f.env));
  assert.ok(replies.every((r) => r.status === 200));
  assert.equal(roomHits(f, "/catalog"), 1, "one room request for the burst");
  for (const r of replies) assert.deepEqual(await ids(r), ["player", "a"]);
});

test("a fresh read 1 s or more after the copy was read asks the room again", async (t) => {
  fakeCaches(t);
  const c = clock(t);
  const f = environment(["a"]);
  await worker.fetch(req(FRESH), f.env);
  assert.equal(roomHits(f, "/catalog"), 1);
  c.now += 999;
  const within = await worker.fetch(req(FRESH), f.env);
  assert.equal(within.headers.get("X-PixFray-Edge"), "hit", "999 ms old: answered from the copy");
  assert.equal(roomHits(f, "/catalog"), 1);
  c.now += 1;
  const later = await worker.fetch(req(FRESH), f.env);
  assert.equal(later.headers.get("X-PixFray-Edge"), null, "1000 ms old: produced");
  assert.equal(roomHits(f, "/catalog"), 2);
});

test("a plain read keeps the copy for its 10 s", async (t) => {
  const stored = fakeCaches(t);
  const c = clock(t);
  const f = environment(["a"]);
  await worker.fetch(req(PATH), f.env);
  assert.equal(stored.get(ORIGIN + PATH)?.headers.get("Cache-Control"), "public, max-age=10");
  c.now += 5000;
  const again = await worker.fetch(req(PATH), f.env);
  assert.equal(again.headers.get("X-PixFray-Edge"), "hit");
  assert.equal(roomHits(f, "/catalog"), 1, "5 s later: no room request");
});

test("a fresh read after a sprite was approved shows it when the copy was read more than 1 s earlier", async (t) => {
  fakeCaches(t);
  const c = clock(t);
  const sprites = ["a"];
  const f = environment(sprites);
  assert.deepEqual(await ids(await worker.fetch(req(PATH), f.env)), ["player", "a"]);
  c.now += 1500;
  sprites.push("b"); // approved after the copy was read
  c.now += 100;
  assert.deepEqual(await ids(await worker.fetch(req(FRESH), f.env)), ["player", "a", "b"]);
});

test("the copy's read time is stored but never sent out", async (t) => {
  const stored = fakeCaches(t);
  const c = clock(t);
  const f = environment(["a"]);
  await worker.fetch(req(FRESH), f.env);
  assert.ok(stored.get(ORIGIN + PATH)?.headers.has("X-PixFray-Started"), "the copy carries its read time");
  c.now += 500;
  const fresh = await worker.fetch(req(FRESH), f.env);
  const plain = await worker.fetch(req(PATH), f.env);
  for (const r of [fresh, plain]) {
    assert.equal(r.headers.get("X-PixFray-Edge"), "hit");
    assert.deepEqual(
      [...r.headers.keys()].filter((k) => k.includes("started")),
      [],
      "no read-time header in the answer",
    );
  }
});

test("a cache error still answers from the room", async (t) => {
  fakeCaches(t, { broken: true });
  const f = environment(["a"]);
  const fresh = await worker.fetch(req(FRESH), f.env);
  assert.equal(fresh.status, 200);
  assert.deepEqual(await ids(fresh), ["player", "a"]);
  const plain = await worker.fetch(req(PATH), f.env);
  assert.equal(plain.status, 200);
  assert.deepEqual(await ids(plain), ["player", "a"]);
});

test("a fresh copy of one channel is not answered to another channel", async (t) => {
  fakeCaches(t);
  const f = environment(["a"]);
  // not a built-in channel: it is on only with a channel record (as in image-edge-cache.test.ts)
  await record(f.env, "channel:somestreamer", { id: "77", login: "somestreamer", enabledAt: 1 }, Date.now() + 86400000);
  await worker.fetch(req(FRESH), f.env);
  const other = await worker.fetch(req("/api/catalog/somestreamer?fresh=1"), f.env);
  assert.equal(other.status, 200);
  assert.equal(roomHits(f, "/catalog", "somestreamer"), 1, "the other channel asked its own room");
  assert.equal(roomHits(f, "/catalog", "nesszerra"), 1);
});
