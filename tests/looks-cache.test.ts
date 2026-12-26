// The Worker's edge copy of /api/looks/<channel>?u=...: kept 2 s per channel and login list, never for the owner.
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import type { Env } from "../server/env.ts";
import { looksLogins } from "../server/room-shared.ts";
import { asEnv, type Loose } from "./fakes.ts";
import { ORIGIN, SECRETS, memoryAuth, namespace, signedIn, req } from "./worker-fakes.ts";

const HIT = "X-PixFray-Edge";

// Its own copy of tests/worker.test.ts's fakeCaches: an in-memory caches.default.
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

function setup() {
  const entries = new Map<string, Loose>(),
    // the empty list is typed here, as the entries the room fake pushes
    room = { asked: [] as { channel: string; search: string }[], down: false }; // the cast is safe: an empty array
  const env = asEnv({
    ...SECRETS,
    AUTH: memoryAuth(entries),
    ROOMS: namespace(async (channel, url) => {
      const u = new URL(url);
      if (u.pathname !== "/looks") return Response.json({ path: u.pathname });
      room.asked.push({ channel, search: u.search });
      if (room.down) return Response.json({ error: "busy" }, { status: 503 });
      return Response.json({ asked: u.search });
    }),
    ASSETS: { fetch: async () => Response.json([{ id: "player" }]) },
  });
  return { env, entries, room };
}

const get = (env: Env, path: string, cookie?: string) => worker.fetch(req(path, "GET", undefined, cookie), env);

test("a looks list is stored per login list, normalised as the room reads it", async (t) => {
  const stored = fakeCaches(t),
    f = setup();
  const first = await get(f.env, "/api/looks/nesszerra?u=Alice,bob");
  assert.equal(first.status, 200);
  const firstBody = await first.json<Loose>();
  const again = await get(f.env, "/api/looks/nesszerra?u=@alice,BOB,alice");
  assert.equal(again.headers.get(HIT), "hit");
  assert.deepEqual(await again.json<Loose>(), firstBody);
  assert.deepEqual(
    f.room.asked.map((x) => x.search),
    ["?u=alice%2Cbob"],
    "the room is asked once",
  );
  assert.equal(
    stored.get(ORIGIN + "/api/looks/nesszerra?u=alice%2Cbob")?.headers.get("Cache-Control"),
    "public, max-age=2",
  );
});

test("different login lists are different keys and answers", async (t) => {
  fakeCaches(t);
  const f = setup();
  const one = await (await get(f.env, "/api/looks/nesszerra?u=alice")).json<Loose>();
  const two = await (await get(f.env, "/api/looks/nesszerra?u=alice,bob")).json<Loose>();
  assert.deepEqual([one.asked, two.asked], ["?u=alice", "?u=alice%2Cbob"]);
  assert.equal(f.room.asked.length, 2);
});

test("the same list on two channels is two keys", async (t) => {
  const stored = fakeCaches(t),
    f = setup();
  await get(f.env, "/api/looks/miolafff?u=alice,bob");
  await get(f.env, "/api/looks/nesszerra?u=alice,bob");
  assert.equal(f.room.asked.length, 2, "each channel's room is asked");
  assert.ok(stored.has(ORIGIN + "/api/looks/miolafff?u=alice%2Cbob"));
  assert.ok(stored.has(ORIGIN + "/api/looks/nesszerra?u=alice%2Cbob"));
});

test("logins past the 600-character cut are neither in the key nor sent to the room", async (t) => {
  const stored = fakeCaches(t),
    f = setup();
  const far = "  ,".repeat(200) + "bob";
  const r = await get(f.env, "/api/looks/nesszerra?u=" + encodeURIComponent(far));
  assert.equal(r.status, 200);
  assert.ok(stored.has(ORIGIN + "/api/looks/nesszerra?u="), "the key is the empty list");
  assert.ok(
    f.room.asked.every((x) => !x.search.includes("bob")),
    "bob is not sent",
  );
  assert.ok([...stored.keys()].every((k) => !k.includes("bob")));
});

test("the owner's answer on a channel that is on is the public one, so it is stored", async (t) => {
  const stored = fakeCaches(t),
    f = setup();
  const cookie = await signedIn(f, true);
  assert.equal((await get(f.env, "/api/looks/nesszerra?u=alice", cookie)).status, 200);
  assert.ok(stored.has(ORIGIN + "/api/looks/nesszerra?u=alice"));
});

test("a room error is passed on and not stored", async (t) => {
  const stored = fakeCaches(t),
    f = setup();
  f.room.down = true;
  assert.equal((await get(f.env, "/api/looks/nesszerra?u=alice")).status, 503);
  assert.equal(stored.size, 0, "errors are never stored");
});

test("a signed-out request to a paused channel gets 403, even with a copy in the cache", async (t) => {
  const stored = fakeCaches(t),
    f = setup();
  f.entries.set("channel:streamer_a", { id: "77", login: "streamer_a", enabledAt: 1, pausedAt: 1, pausedBy: "owner" });
  stored.set(ORIGIN + "/api/looks/streamer_a?u=alice", Response.json({ asked: "stale" }));
  assert.equal((await get(f.env, "/api/looks/streamer_a?u=alice")).status, 403);
});

test("looksLogins keeps 20 valid logins, drops bad ones and is stable when run again", () => {
  const many = Array.from({ length: 25 }, (_, i) => "user" + i);
  assert.equal(looksLogins(many.join(",")).length, 20);
  assert.deepEqual(looksLogins("alice,bad name,bob"), ["alice", "bob"]);
  const once = looksLogins("@Alice, bob ,alice,bad name");
  assert.deepEqual(once, ["alice", "bob"]);
  assert.deepEqual(looksLogins(once.join(",")), once);
});
