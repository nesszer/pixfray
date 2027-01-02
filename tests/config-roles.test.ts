// A channel moderator cannot change the economy/rank/loot/price config keys (or roll back config), and the owner's
// dev settings pass the owner role through to the room.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { asEnv } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import { SECRETS, call, memoryAuth, namespace, realRooms, signIn, req } from "./worker-fakes.ts";
import { fakeCaches } from "./fake-edge-cache.ts";
import type { Env } from "../server/env.ts";

function setup() {
  const entries = new Map<string, Loose>();
  entries.set("channel:alpha", { id: "4", login: "alpha", enabledAt: 1 });
  entries.set("owner:nesszerra", { id: "1" });
  const rooms = realRooms({ AUTH_SECRET: SECRETS.AUTH_SECRET });
  const env: Env = asEnv({
    ...SECRETS,
    AUTH: memoryAuth(entries),
    ROOMS: namespace(rooms.fetch),
    ASSETS: { fetch: async () => Response.json([]) },
  });
  return { entries, rooms, env };
}

test("a mod cannot change economy, loot or price config keys, or roll back config; gameplay keys still work", async () => {
  const { entries, rooms, env } = setup();
  entries.set("mod:alpha:2", true);
  const mod = await signIn(env, { id: "2", login: "moddy", displayName: "moddy" });
  const broadcaster = await signIn(env, { id: "4", login: "alpha", displayName: "alpha" });
  const room = rooms.room("alpha");
  const config = () => room.readState("alpha").config;
  for (const patch of [
    { winDollars: 100 },
    { lossDollars: 100 },
    { lootEveryMin: 10 },
    { bossWinDollars: 500 },
    { bossLossDollars: 500 },
    { lootNothingPct: 0 },
    { petSlotPrice: 1 },
    { initialElo: 1 },
  ]) {
    const r = await call(env, "/api/admin/alpha", "POST", { action: "config", payload: { patch } }, mod);
    assert.equal(r.status, 403, JSON.stringify(patch));
    assert.equal(r.body.reason, "broadcaster_only");
  }
  assert.equal(config().winDollars, 5, "the refused patches changed nothing");
  assert.equal(config().lootEveryMin, 15);
  const gameplay = await call(
    env,
    "/api/admin/alpha",
    "POST",
    { action: "config", payload: { patch: { maxHp: 150 } } },
    mod,
  );
  assert.equal(gameplay.status, 200);
  assert.equal(config().maxHp, 150, "a mod can still change gameplay rules");
  const rollback = await call(
    env,
    "/api/admin/alpha",
    "POST",
    { action: "rollbackConfig", payload: { version: 1 } },
    mod,
  );
  assert.equal(rollback.status, 403);
  assert.equal(rollback.body.reason, "broadcaster_only");
  const allowed = await call(
    env,
    "/api/admin/alpha",
    "POST",
    { action: "config", payload: { patch: { winDollars: 100 } } },
    broadcaster,
  );
  assert.equal(allowed.status, 200);
  assert.equal(config().winDollars, 100, "the broadcaster can change economy keys");
});

test("owner dev settings forward the owner role so economy config still applies", async () => {
  const entries = new Map<string, Loose>();
  entries.set("owner:nesszerra", { id: "1" });
  const forwarded: Loose[] = [];
  const env: Env = asEnv({
    ...SECRETS,
    AUTH: memoryAuth(entries),
    ROOMS: namespace(async (_channel, _url, init) => {
      forwarded.push(JSON.parse(String(init.body || "{}")));
      return Response.json({ ok: true });
    }),
    ASSETS: { fetch: async () => Response.json([]) },
  });
  const owner = await signIn(env, { id: "1", login: "nesszerra", displayName: "nesszerra" });
  const r = await call(
    env,
    "/api/dev/settings",
    "POST",
    { action: "config", payload: { patch: { winDollars: 50 } } },
    owner,
  );
  assert.equal(r.status, 200);
  assert.equal(forwarded.at(-1)?.actorRole, "owner", "the room sees the owner role");
});

test("an owner-off channel still serves its public crown board", async (t) => {
  fakeCaches(t);
  const entries = new Map<string, Loose>();
  entries.set("channel:alpha", { id: "4", login: "alpha", enabledAt: 1, pausedAt: 1, pausedBy: "owner" });
  const env: Env = asEnv({
    ...SECRETS,
    AUTH: memoryAuth(entries),
    ROOMS: namespace(async () => Response.json({ week: 1, resetsAt: 2, champion: null, rows: [] })),
    ASSETS: { fetch: async () => Response.json([]) },
  });
  const crown = await worker.fetch(req("/api/crown/alpha"), env);
  assert.equal(crown.status, 200, "the public crown board stays open while owner-off");
  const state = await worker.fetch(req("/api/state/alpha"), env);
  assert.equal(state.status, 403);
  assert.match(await state.text(), /owner_off/);
});
