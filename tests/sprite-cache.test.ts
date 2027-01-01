// A removed viewer sprite must stop showing promptly: its public picture is cached 60 s in the browser and at the
// edge, never a day (`immutable`), so a mod's removal is not stuck on overlays and in viewers' browsers for 24 h.
// Run with: node --import ./tests/register.ts --test tests/sprite-cache.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { record } from "../server/auth.ts";
import { forgetChannel } from "../server/channels.ts";
import { asEnv } from "./fakes.ts";
import { makePng } from "./upload-helpers.ts";
import { fakeCaches } from "./fake-edge-cache.ts";
import { ORIGIN, SECRETS, OWNER, sqliteAuth, realRooms, signIn, req, namespace } from "./worker-fakes.ts";

const DAY = 86400000;
const STREAMER = { id: "77", login: "streamer_a", displayName: "Streamer_A" };
const VIEWER = { id: "2", login: "viewer", displayName: "Viewer" };
const MOD = { id: "55", login: "moddy", displayName: "Moddy" };

test("a removed viewer sprite is not kept for a day in browsers or at the edge", async (t) => {
  const stored = fakeCaches(t);
  forgetChannel();
  const auth = sqliteAuth();
  const real = realRooms({ AUTH: auth.AUTH, OWNER_TWITCH_ID: OWNER.id });
  const env = asEnv({
    ...SECRETS,
    PUBLIC_ORIGIN: ORIGIN,
    OWNER_TWITCH_ID: OWNER.id,
    AUTH: auth.AUTH,
    ROOMS: namespace(real.fetch),
    ASSETS: { fetch: async () => Response.json([]) },
  });
  await record(env, "owner:nesszerra", { id: OWNER.id }, Date.now() + DAY);
  await record(
    env,
    "channel:streamer_a",
    { id: STREAMER.id, login: STREAMER.login, enabledAt: 1 },
    Date.now() + 365 * DAY,
  );
  await record(env, "mod:streamer_a:" + MOD.id, true, Date.now() + 60000);
  const viewer = await signIn(env, VIEWER);
  const mod = await signIn(env, MOD);

  // viewer submits a 32x32 sprite with a walk sheet
  const png = Buffer.from(makePng(32, 32)).toString("base64");
  const walk = Buffer.from(makePng(384, 32)).toString("base64");
  const post = await worker.fetch(
    req("/api/sprite/streamer_a", "POST", { label: "swap", image: png, walk }, viewer),
    env,
  );
  assert.equal(post.status, 201, "sprite accepted: " + JSON.stringify(await post.clone().json()));
  const { pending } = await post.json<{ pending: { id: string } }>();
  const id = pending.id;

  // a mod approves it (the mod page opens the picture first, then POSTs approve)
  const open = await worker.fetch(req("/api/sprites/streamer_a/" + id, "GET", undefined, mod), env);
  assert.equal(open.status, 200);
  const approve = await worker.fetch(
    req("/api/sprites/streamer_a/" + id, "POST", { action: "approve", walk: true }, mod),
    env,
  );
  assert.equal(approve.status, 200, "approved: " + JSON.stringify(await approve.clone().json()));

  // the public picture and walk are fetched once and kept in the colo cache
  const first = await worker.fetch(new Request(ORIGIN + "/api/assets/streamer_a/" + id), env);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("Cache-Control"), "public, max-age=60", "the browser keeps a live sprite 60 s");
  const firstWalk = await worker.fetch(new Request(ORIGIN + "/api/assets/streamer_a/" + id + "_walk"), env);
  assert.equal(firstWalk.status, 200);
  assert.equal(firstWalk.headers.get("Cache-Control"), "public, max-age=60", "a walk sheet is kept 60 s too");
  for (const path of ["/api/assets/streamer_a/" + id, "/api/assets/streamer_a/" + id + "_walk"]) {
    const copy = stored.get(ORIGIN + path);
    assert.ok(copy, path + " is stored in caches.default");
    const maxAge = Number(/max-age=(\d+)/.exec(copy.headers.get("Cache-Control") ?? "")?.[1] ?? Infinity);
    assert.ok(maxAge <= 60, path + " edge copy lives " + maxAge + " s");
  }

  // the mod removes it; an edge hit (at most 60 s old) must still carry the short Cache-Control, not a day
  const remove = await worker.fetch(req("/api/sprites/streamer_a/" + id, "POST", { action: "remove" }, mod), env);
  assert.equal(remove.status, 200, "removed: " + JSON.stringify(await remove.clone().json()));
  const again = await worker.fetch(new Request(ORIGIN + "/api/assets/streamer_a/" + id), env);
  assert.equal(again.status, 200, "the edge copy may still answer within its 60 s");
  assert.equal(again.headers.get("X-PixFray-Edge"), "hit");
  assert.equal(again.headers.get("Cache-Control"), "public, max-age=60");
  assert.doesNotMatch(again.headers.get("Cache-Control") ?? "", /immutable/);
});
