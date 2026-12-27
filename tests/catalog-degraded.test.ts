// A degraded catalog answer (room returns 503, or the static catalog can't be read) is served but not stored in caches.default.
// Run with: node --import ./tests/register.ts --test tests/catalog-degraded.test.ts
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { record } from "../server/auth.ts";
import { asEnv } from "./fakes.ts";
import { ORIGIN, SECRETS, VIEWER, call, namespace, req, signIn, sqliteAuth } from "./worker-fakes.ts";

const PATH = "/api/catalog/nesszerra";
const DAY = 86400000;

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

function environment(
  roomStatus: number,
  assets: () => Promise<Response> = async () => Response.json([{ id: "player" }]),
) {
  const { AUTH } = sqliteAuth();
  const env = asEnv({
    ...SECRETS,
    AUTH,
    ROOMS: namespace(async (_channel, url) => {
      const path = new URL(url).pathname;
      if (path === "/catalog" && roomStatus !== 200) return new Response("busy", { status: roomStatus });
      return Response.json([{ id: "a", label: "a" }]);
    }),
    ASSETS: { fetch: assets },
  });
  return { env };
}

test("control: a healthy room answer is stored", async (t) => {
  const stored = fakeCaches(t);
  const f = environment(200);
  const r = await worker.fetch(req(PATH), f.env);
  assert.equal(r.status, 200);
  assert.ok(stored.has(ORIGIN + PATH), "healthy answer stored");
});

test("a 503 from the room is served (built-in only) but not stored in the edge cache", async (t) => {
  const stored = fakeCaches(t);
  const f = environment(503);
  const r = await worker.fetch(req(PATH), f.env);
  assert.equal(r.status, 200);
  assert.deepEqual(
    (await r.json<{ id: string }[]>()).map((e) => e.id),
    ["player"],
  );
  assert.equal(stored.has(ORIGIN + PATH), false, "degraded (built-in only) answer must not be cached for 10 s");
});

test("an unreadable static catalog still answers with the room's entries, and is not stored", async (t) => {
  const stored = fakeCaches(t);
  const f = environment(200, async () => {
    throw new Error("assets down");
  });
  const r = await worker.fetch(req(PATH), f.env);
  assert.equal(r.status, 200);
  assert.deepEqual(
    (await r.json<{ id: string }[]>()).map((e) => e.id),
    ["a"],
  );
  assert.equal(stored.has(ORIGIN + PATH), false, "a static-catalog failure is degraded, not cached");
});

test("control: a healthy channel picker is stored", async (t) => {
  const stored = fakeCaches(t);
  const f = environment(200);
  const r = await worker.fetch(req("/api/picker"), f.env);
  assert.equal(r.status, 200);
  assert.ok(stored.has(ORIGIN + "/api/picker"), "healthy picker stored");
});

test("a picker answered without the built-in list is served but not stored", async (t) => {
  const stored = fakeCaches(t);
  const f = environment(200, async () => {
    throw new Error("assets down");
  });
  const r = await worker.fetch(req("/api/picker"), f.env);
  assert.equal(r.status, 200);
  assert.equal(stored.has(ORIGIN + "/api/picker"), false, "a picker without its built-in catalog must not be cached");
});

// Rooms answer by path: /leaderboard and /catalog get the given answers, anything else an empty list.
function roomsEnvironment(route: (path: string) => Response) {
  const { AUTH } = sqliteAuth();
  return asEnv({
    ...SECRETS,
    AUTH,
    ROOMS: namespace(async (_channel, url) => route(new URL(url).pathname)),
    ASSETS: { fetch: async () => Response.json([{ id: "player" }]) },
  });
}

test("a picker whose channel leaderboard answers 503 is served but not stored", async (t) => {
  const stored = fakeCaches(t);
  const env = roomsEnvironment((p) =>
    p === "/leaderboard" ? new Response("busy", { status: 503 }) : Response.json([]),
  );
  const r = await worker.fetch(req("/api/picker"), env);
  assert.equal(r.status, 200);
  assert.equal(stored.has(ORIGIN + "/api/picker"), false, "a channel that did not answer makes the picker degraded");
});

test("a picker whose channel catalog answers 503 is served but not stored", async (t) => {
  const stored = fakeCaches(t);
  const env = roomsEnvironment((p) => {
    if (p === "/leaderboard")
      return Response.json([
        { displayName: "Ann", username: "ann", elo: 1200, avatar: "uploaded-1", wins: 3, losses: 1 },
      ]);
    return p === "/catalog" ? new Response("busy", { status: 503 }) : Response.json([]);
  });
  const r = await worker.fetch(req("/api/picker"), env);
  assert.equal(r.status, 200);
  assert.ok((await r.text()).includes("uploaded-1"), "the top fighter's uploaded look is in the answer");
  assert.equal(stored.has(ORIGIN + "/api/picker"), false, "a missing uploaded-look list makes the picker degraded");
});

// A profile save checks the avatar against the built-in list, then the room's list. With the built-in list unreadable
// an avatar neither list has is a 503 (try again), not an unknown character.
async function saveAs(avatar: string, assets: () => Promise<Response>) {
  const f = environment(200, assets);
  await record(f.env, "owner:nesszerra", { id: "1" }, Date.now() + DAY);
  await record(f.env, "channel:nesszerra", { id: "1", login: "nesszerra", enabledAt: 1 }, Date.now() + DAY);
  const cookie = await signIn(f.env, VIEWER);
  return call(f.env, "/api/profile/nesszerra", "POST", { color: "#123456", defaultAbility: "strike", avatar }, cookie);
}

test("a profile save with the built-in list unreadable and an unlisted avatar answers 503", async () => {
  const r = await saveAs("nope", async () => {
    throw new Error("assets down");
  });
  assert.equal(r.status, 503);
  assert.equal(r.body.error, "Characters are unavailable right now, try again");
});

test("a profile save with the built-in list readable and an unlisted avatar still answers 400 unknown character", async () => {
  const r = await saveAs("nope", async () => Response.json([{ id: "player" }]));
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "Unknown character");
});
