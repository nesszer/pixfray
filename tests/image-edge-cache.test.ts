// Public picture bytes (/api/assets/<channel>/<id>) can be kept at the edge for a short time: a second view makes no
// room request, a stored copy lives at most 60 seconds, and an owner's off still refuses the picture.
// Run with: node --import ./tests/register.ts --test tests/image-edge-cache.test.ts
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { record } from "../server/auth.ts";
import { forgetChannel } from "../server/channels.ts";
import { asEnv } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import { makePng } from "./upload-helpers.ts";
import { ORIGIN, OWNER, SECRETS, VIEWER, namespace, req, signIn, sqliteAuth } from "./worker-fakes.ts";

const DAY = 86400000;
const PNG = new Uint8Array(makePng(4, 4));
const PICTURE = "/api/assets/nesszerra/c-1";

/** A caches.default kept in a Map by URL, installed as the global for one test. */
function fakeCaches(t: TestContext) {
  const stored = new Map<string, Response>();
  const cache = {
    match: async (key: Request) => stored.get(key.url)?.clone(),
    put: async (key: Request, r: Response) => {
      stored.set(key.url, r);
    },
  };
  Object.defineProperty(globalThis, "caches", { value: { default: cache }, configurable: true });
  t.after(() => Reflect.deleteProperty(globalThis, "caches"));
  return stored;
}

/** The worker with a room that serves one picture and records each room request. */
function environment() {
  const { AUTH } = sqliteAuth();
  const forwarded: Loose[] = [];
  const env = asEnv({
    ...SECRETS,
    AUTH,
    ROOMS: namespace(async (channel, url, init) => {
      const path = new URL(url).pathname;
      forwarded.push({ channel, path, method: init.method ?? "GET" });
      if (path.startsWith("/asset/"))
        return new Response(PNG, { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=300" } });
      return Response.json({ channel, path });
    }),
    ASSETS: { fetch: async () => new Response("page") },
  });
  return { env, forwarded };
}
const roomHits = (f: ReturnType<typeof environment>, path: string) => f.forwarded.filter((x) => x.path === path).length;

test("a public picture's second view comes from the edge: no room request, same bytes and type", async (t) => {
  fakeCaches(t);
  const f = environment();
  const first = await worker.fetch(req(PICTURE), f.env);
  assert.equal(first.status, 200);
  const firstBytes = new Uint8Array(await first.arrayBuffer());
  assert.equal(roomHits(f, "/asset/c-1"), 1);
  const again = await worker.fetch(req(PICTURE), f.env);
  assert.equal(again.status, 200);
  assert.equal(roomHits(f, "/asset/c-1"), 1, "the second view made no room request");
  assert.equal(again.headers.get("X-PixFray-Edge"), "hit");
  assert.equal(again.headers.get("Content-Type"), "image/png");
  assert.deepEqual(new Uint8Array(await again.arrayBuffer()), firstBytes);
  assert.equal(again.headers.get("Cache-Control"), first.headers.get("Cache-Control"));
});

test("the stored picture lives at most 60 seconds at the edge", async (t) => {
  const stored = fakeCaches(t);
  const f = environment();
  await worker.fetch(req(PICTURE), f.env);
  const copy = stored.get(ORIGIN + PICTURE);
  assert.ok(copy, "the picture is stored in caches.default");
  const maxAge = Number(/max-age=(\d+)/.exec(copy.headers.get("Cache-Control") ?? "")?.[1] ?? Infinity);
  assert.ok(maxAge <= 60, "max-age " + maxAge);
});

test("listings, HEAD requests and the owner's view of a picture on a channel they turned off are not stored at the edge", async (t) => {
  const stored = fakeCaches(t);
  const f = environment();
  await worker.fetch(req("/api/assets/nesszerra"), f.env);
  assert.equal(stored.has(ORIGIN + "/api/assets/nesszerra"), false, "the listing with no id");
  await worker.fetch(req("/api/assets/nesszerra/c-2", "HEAD"), f.env);
  assert.equal(stored.has(ORIGIN + "/api/assets/nesszerra/c-2"), false, "a HEAD request");
  f.env.OWNER_TWITCH_ID = OWNER.id; // makes this account the site owner; without it the view is a plain viewer's
  const owner = await signIn(f.env, OWNER);
  forgetChannel();
  t.after(() => forgetChannel());
  const off = { id: "77", login: "somestreamer", enabledAt: 1, pausedAt: Date.now(), pausedBy: "owner" };
  await record(f.env, "channel:somestreamer", off, Date.now() + DAY);
  const r = await worker.fetch(req("/api/assets/somestreamer/c-3", "GET", undefined, owner), f.env);
  assert.equal(r.status, 200, "the owner passes their own switch");
  assert.equal(stored.has(ORIGIN + "/api/assets/somestreamer/c-3"), false, "the owner's view");
});

test("an owner's off refuses the picture with 403 even when a copy was cached", async (t) => {
  const stored = fakeCaches(t);
  const f = environment();
  // not a built-in channel: those are always on (channelState answers "builtin" without reading the record)
  const picture = "/api/assets/somestreamer/c-1";
  const on = { id: "77", login: "somestreamer", enabledAt: 1 };
  forgetChannel();
  t.after(() => forgetChannel());
  await record(f.env, "channel:somestreamer", on, Date.now() + DAY);
  assert.equal((await worker.fetch(req(picture), f.env)).status, 200);
  assert.ok(stored.has(ORIGIN + picture), "a copy is cached before the channel is turned off");
  await record(f.env, "channel:somestreamer", { ...on, pausedAt: Date.now(), pausedBy: "owner" }, Date.now() + DAY);
  forgetChannel("somestreamer"); // as the owner's switch does in this isolate
  const viewer = await signIn(f.env, VIEWER);
  const r = await worker.fetch(req(picture, "GET", undefined, viewer), f.env);
  assert.equal(r.status, 403, "the owner's off status");
  assert.equal((await r.json<Loose>()).reason, "owner_off");
});
