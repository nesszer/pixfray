// Overlay keys: only role=overlay sockets carrying the channel's overlaykey record take one of the 8 protected slots;
// untrusted role=overlay sockets (strangers, old links, forged keys) connect as ordinary sockets.
import test from "node:test";
import assert from "node:assert/strict";
import { asEnv, must } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import { SECRETS, memoryAuth, namespace, signedIn, req, call, status } from "./worker-fakes.ts";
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
  f.entries.delete("overlaykey:nesszerra");
  await live("?role=overlay&key=" + key);
  assert.deepEqual([last().path, last().search], ["/live", "?role=overlay"], "no stored key trusts nobody");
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
