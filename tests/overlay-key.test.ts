// Overlay keys: only role=overlay sockets carrying the channel's overlaykey record take one of the 8 protected slots;
// untrusted role=overlay sockets (strangers, old links, forged keys) connect as ordinary sockets.
import test from "node:test";
import assert from "node:assert/strict";
import { asEnv, must } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import { SECRETS, memoryAuth, namespace, signedIn, signIn, req, call, status } from "./worker-fakes.ts";
import { room, upgradeAt, withFakePair } from "./channel-room.ts";
import type { FakeSocket } from "./channel-room.ts";

type RoomFetch = (channel: string, url: string, init: { method?: string; body?: string }) => Promise<Response>;

function environment() {
  const entries = new Map<string, Loose>(),
    forwarded: { channel: string; path: string; search: string }[] = [];
  const room: RoomFetch = async (channel, url, options) => {
    const { pathname: path, search } = new URL(url);
    forwarded.push({ channel, path, search });
    if (path === "/admin" && (options.method || "GET") === "GET") return Response.json({ revision: 3, history: [] });
    return Response.json({ path });
  };
  const env = asEnv({
    ...SECRETS,
    AUTH: memoryAuth(entries),
    ROOMS: namespace(room),
    ASSETS: { fetch: async () => Response.json([{ id: "player" }]) },
  });
  const st = (...args: Parameters<typeof req>) => status(env, ...args);
  const json = async (...args: Parameters<typeof req>) => (await call(env, ...args)).body;
  return { env, entries, forwarded, st, json };
}

test("overlay key: the admin view creates and returns the channel's overlay key, never publicly", async () => {
  const f = environment();
  const cookie = await signedIn(f, true);
  const first = await f.json("/api/admin/nesszerra", "GET", undefined, cookie);
  assert.match(first.overlayKey, /^[0-9a-f]{64}$/, "a 32-byte hex key");
  assert.equal(f.entries.get("overlaykey:nesszerra"), first.overlayKey, "stored under the canonical channel key");
  const second = await f.json("/api/admin/nesszerra", "GET", undefined, cookie);
  assert.equal(second.overlayKey, first.overlayKey, "the same key on the next view");
  const state = await f.json("/api/state/nesszerra");
  assert.equal(JSON.stringify(state).includes(first.overlayKey), false, "the key is not on a public endpoint");
});

test("overlay key: live role=overlay sockets are trusted only with the channel's overlay key", async () => {
  const f = environment();
  const key = "a".repeat(64);
  f.entries.set("overlaykey:nesszerra", key);
  const live = (query: string) =>
    call(f.env, "/api/live/nesszerra" + query, "GET", undefined, undefined, { Upgrade: "websocket" });
  const last = () => must(f.forwarded.at(-1));
  await live("?role=overlay&key=" + key);
  assert.deepEqual([last().path, last().search], ["/live", "?role=overlay&trusted=1"], "the valid key is trusted");
  await live("?role=overlay&loot=delta&key=" + key);
  assert.equal(
    last().search,
    "?role=overlay&loot=delta&trusted=1",
    "the room hears that this overlay takes loot deltas",
  );
  await live("?loot=delta");
  assert.deepEqual([last().path, last().search], ["/live", "?loot=delta"], "so does an ordinary socket");
  await live("?role=overlay&key=" + "b".repeat(64));
  assert.deepEqual([last().path, last().search], ["/live", "?role=overlay"], "a forged key is untrusted");
  await live("?role=overlay");
  assert.deepEqual([last().path, last().search], ["/live", "?role=overlay"], "no key is untrusted (old links)");
  await live("?key=" + key);
  assert.deepEqual(
    [last().path, last().search],
    ["/live", ""],
    "a key without role=overlay is ignored and not forwarded",
  );
  const fresh = environment();
  await call(fresh.env, "/api/live/nesszerra?role=overlay&key=" + key, "GET", undefined, undefined, {
    Upgrade: "websocket",
  });
  const freshLast = must(fresh.forwarded.at(-1));
  assert.deepEqual([freshLast.path, freshLast.search], ["/live", "?role=overlay"], "no stored key trusts nobody");
});

test("overlay key: untrusted role=overlay sockets take no protected slot; a trusted one does", async () => {
  const r = room();
  for (let i = 0; i < 8; i++) await withFakePair(() => upgradeAt(r, "198.51.100." + (i + 1), true));
  // as: every socket this room accepted is a fakeSocket, which records how it was closed
  const sockets = r.ctx.sockets as FakeSocket[];
  assert.equal(
    sockets.filter((ws) => ws.tags.includes("overlay")).length,
    0,
    "untrusted role=overlay sockets connect as ordinary sockets",
  );
  await withFakePair(() => upgradeAt(r, "192.0.2.50", true, true));
  const streamer = must(sockets.at(-1));
  assert.ok(streamer.tags.includes("overlay"), "a trusted role=overlay socket takes a protected slot");
  assert.equal(streamer.closed, null);
});

test("overlay key: a full room of untrusted role=overlay sockets cannot churn out the streamer's trusted overlay", async () => {
  const r = room();
  for (let i = 0; i < 8; i++) await withFakePair(() => upgradeAt(r, "198.51.100." + (i + 1), true));
  const nets = Array.from({ length: 48 }, (_, i) => "203.0.113." + (i + 1));
  for (let k = 0; k < 4; k++) for (const net of nets) await withFakePair(() => upgradeAt(r, net, true));
  // as: every socket this room accepted is a fakeSocket, which records how it was closed
  const sockets = r.ctx.sockets as FakeSocket[];
  assert.equal(sockets.length, 200, "room full of untrusted role=overlay sockets");
  await withFakePair(() => upgradeAt(r, "192.0.2.50", true, true));
  const streamer = must(sockets.at(-1));
  assert.ok(streamer.tags.includes("overlay"), "the streamer's trusted overlay gets a protected slot");
  const firstEvicted = sockets.find((ws) => ws.closed !== null);
  assert.ok(firstEvicted, "the streamer's join evicted one ordinary socket");
  const firstTag = firstEvicted.tags.find((t) => t.startsWith("ip:"));
  assert.ok(firstTag, "the evicted socket is tagged with its network");
  let evictedNetwork = firstTag.slice(3);
  for (let i = 1; i <= 200; i++) {
    const before = sockets.filter((ws) => ws.closed === null && ws.readyState === 1);
    await withFakePair(() => upgradeAt(r, evictedNetwork, true));
    const after = sockets.filter((ws) => ws.closed === null && ws.readyState === 1);
    const gone = before.find((ws) => !after.includes(ws));
    assert.ok(gone, "a join replaces one ordinary socket");
    assert.deepEqual(gone.closed, [1013, "room full"]);
    gone.finishClose();
    const tag = gone.tags.find((t) => t.startsWith("ip:"));
    assert.ok(tag, "the evicted socket is tagged with its network");
    evictedNetwork = tag.slice(3);
    assert.equal(streamer.closed, null, "the streamer's overlay is never dropped");
  }
  assert.equal(sockets.filter((ws) => ws.tags.includes("overlay")).length, 1);
});

test("overlay key: only the broadcaster or owner gets the key; a mod does not", async () => {
  const f = environment();
  f.entries.set("channel:alpha", { id: "4", login: "alpha", enabledAt: 1 });
  const owner = await signedIn(f, true);
  assert.match((await f.json("/api/admin/alpha", "GET", undefined, owner)).overlayKey, /^[0-9a-f]{64}$/);
  const broadcaster = await signIn(f.env, { id: "4", login: "alpha", displayName: "alpha" });
  assert.match((await f.json("/api/admin/alpha", "GET", undefined, broadcaster)).overlayKey, /^[0-9a-f]{64}$/);
  f.entries.set("mod:alpha:2", true);
  const mod = await signIn(f.env, { id: "2", login: "moddy", displayName: "moddy" });
  const modView = await f.json("/api/admin/alpha", "GET", undefined, mod);
  assert.equal(Object.hasOwn(modView, "overlayKey"), false, "a moderator does not receive the overlay key");
  assert.equal((await f.json("/api/admin/alpha", "GET", undefined, mod)).overlayKey, undefined);
});

test("overlay key: rotateOverlayKey is broadcaster/owner only and invalidates the old key", async () => {
  const f = environment();
  f.entries.set("channel:alpha", { id: "4", login: "alpha", enabledAt: 1 });
  const broadcaster = await signIn(f.env, { id: "4", login: "alpha", displayName: "alpha" });
  const old: string = (await f.json("/api/admin/alpha", "GET", undefined, broadcaster)).overlayKey;
  const rotated = await f.json("/api/admin/alpha", "POST", { action: "rotateOverlayKey" }, broadcaster);
  assert.equal(rotated.ok, true);
  assert.match(rotated.overlayKey, /^[0-9a-f]{64}$/);
  assert.notEqual(rotated.overlayKey, old, "a fresh key");
  const live = async (key: string) => {
    await call(f.env, "/api/live/alpha?role=overlay&key=" + key, "GET", undefined, undefined, {
      Upgrade: "websocket",
    });
    return must(f.forwarded.at(-1));
  };
  assert.equal((await live(old)).search, "?role=overlay", "the old copied link is no longer trusted");
  assert.equal((await live(rotated.overlayKey)).search, "?role=overlay&trusted=1", "the new key is trusted");
  f.entries.set("mod:alpha:2", true);
  const mod = await signIn(f.env, { id: "2", login: "moddy", displayName: "moddy" });
  const refused = await call(f.env, "/api/admin/alpha", "POST", { action: "rotateOverlayKey" }, mod);
  assert.equal(refused.status, 403);
  assert.equal(refused.body.reason, "broadcaster_only");
  const viewer = await signIn(f.env, { id: "3", login: "viewer", displayName: "viewer" });
  assert.equal((await call(f.env, "/api/admin/alpha", "POST", { action: "rotateOverlayKey" }, viewer)).status, 403);
});

test("overlay key: a broadcaster's admin view in another isolate returns the rotated key, not its cached old one", async () => {
  const entries = new Map<string, Loose>();
  entries.set("channel:alpha", { id: "4", login: "alpha", enabledAt: 1 });
  const make = () =>
    asEnv({
      ...SECRETS,
      AUTH: memoryAuth(entries),
      ROOMS: namespace(async () => Response.json({ path: "/live" })),
      ASSETS: { fetch: async () => Response.json([]) },
    });
  const a = make(),
    b = make();
  const cookie = await signIn(a, { id: "4", login: "alpha", displayName: "alpha" });
  // Both isolates cache the first key (each env has its own AuthStore stub object).
  const first = (await call(a, "/api/admin/alpha", "GET", undefined, cookie)).body.overlayKey;
  assert.equal((await call(b, "/api/admin/alpha", "GET", undefined, cookie)).body.overlayKey, first);
  const rotated = (await call(a, "/api/admin/alpha", "POST", { action: "rotateOverlayKey" }, cookie)).body.overlayKey;
  assert.notEqual(rotated, first);
  assert.equal(
    (await call(b, "/api/admin/alpha", "GET", undefined, cookie)).body.overlayKey,
    rotated,
    "another isolate's admin view reads the stored key directly",
  );
});

test("overlay key: live attempts use the per-isolate cache instead of reading AuthStore every time", async () => {
  const entries = new Map<string, Loose>();
  const counts = { reads: 0 };
  const auth = memoryAuth(entries);
  // as: test stub wraps the real AuthStore stub to count its read RPCs
  const authCounted = {
    idFromName: auth.idFromName,
    get: (name: string) => {
      // as: the test stub is a loose proxy over the AuthStore stub's methods
      const stub = auth.get(name) as unknown as Record<string, unknown>;
      const wrapped: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(stub)) {
        wrapped[k] =
          typeof v === "function"
            ? (...args: Loose[]) => {
                if (k === "read") counts.reads++;
                // as: each method read above is a function; loose args/return for the test proxy
                return (v as (...a: Loose[]) => Loose).apply(stub, args);
              }
            : v;
      }
      // as: the proxy stands in for the AuthStore RPC stub in tests
      return wrapped as Loose;
    },
  };
  const env = asEnv({
    ...SECRETS,
    AUTH: authCounted,
    ROOMS: namespace(async () => Response.json({ path: "/live" })),
    ASSETS: { fetch: async () => Response.json([]) },
  });
  const key = "a".repeat(64);
  entries.set("overlaykey:nesszerra", key);
  const live = (query: string) =>
    call(env, "/api/live/nesszerra" + query, "GET", undefined, undefined, { Upgrade: "websocket" });
  counts.reads = 0;
  await live("?role=overlay&key=" + key);
  assert.equal(counts.reads, 1, "the first live attempt reads the key once");
  for (let i = 0; i < 20; i++) await live("?role=overlay&key=" + key);
  for (let i = 0; i < 20; i++) await live("?role=overlay&key=" + "b".repeat(64));
  for (let i = 0; i < 20; i++) await live("?role=overlay&key=not-a-key");
  assert.equal(counts.reads, 1, "repeats, forged keys and junk keys read AuthStore no more");
  // A channel with no key yet caches the absence briefly, so anonymous attempts don't read it every time either.
  counts.reads = 0;
  await live("?role=overlay&key=" + key); // cached present for this channel; use another channel below
  entries.set("channel:beta", { id: "5", login: "beta", enabledAt: 1 });
  const beta = (query: string) =>
    call(env, "/api/live/beta" + query, "GET", undefined, undefined, { Upgrade: "websocket" });
  await beta("?role=overlay&key=" + key);
  counts.reads = 0;
  await beta("?role=overlay&key=" + key);
  await beta("?role=overlay&key=" + key);
  assert.equal(counts.reads, 0, "an absent key is cached after the first read");
});
