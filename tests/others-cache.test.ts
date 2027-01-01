// GET /api/profile/:channel/others answers repeated requests from a short per-viewer cache, so one signed-in account
// can't spend the shared Durable Object request quota by polling it.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { asEnv } from "./fakes.ts";
import { SECRETS, memoryAuth, namespace, req, signedIn } from "./worker-fakes.ts";
import type { Loose } from "./fakes.ts";
import type { Env } from "../server/env.ts";

function setup() {
  const entries = new Map<string, Loose>();
  const room: string[] = [];
  const counts = { auth: 0, room };
  const auth = memoryAuth(entries);
  // as: test stub wraps the real AuthStore stub; the loose map mirrors its RPC methods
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
                counts.auth++;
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
    ROOMS: namespace(async (channel, url) => {
      counts.room.push(channel + " " + new URL(url).pathname);
      if (new URL(url).pathname === "/profile")
        return Response.json({ avatar: "player", color: "#fff", defaultAbility: "strike", lastSeen: 5 });
      return Response.json({});
    }),
    ASSETS: { fetch: async () => Response.json([]) },
  }) as Env; // as: asEnv builds the loose Env shape the Worker takes
  return { env, entries, counts };
}

const get = (env: Env, path: string, cookie?: string) => worker.fetch(req(path, "GET", undefined, cookie), env);

test("repeated GET /api/profile/:channel/others uses the per-viewer cache instead of asking rooms again", async () => {
  const { env, entries, counts } = setup();
  const cookie = await signedIn({ env, entries });
  for (let i = 1; i <= 5; i++) entries.set("channel:c" + i, { id: "100" + i, login: "c" + i, enabledAt: 1 });
  entries.set("channel:target", { id: "200", login: "target", enabledAt: 1 });
  entries.set("fighters:2", { channels: ["c1", "c2", "c3", "c4", "c5"] });
  counts.auth = 0;
  counts.room.length = 0;
  const first = await get(env, "/api/profile/target/others", cookie);
  assert.equal(first.status, 200);
  const firstBody = await first.json<{ fighters: Loose[] }>();
  assert.equal(firstBody.fighters.length, 5);
  const firstRooms = counts.room.length;
  const firstAuth = counts.auth;
  assert.ok(firstRooms >= 1, "the first request fills the cache");
  counts.auth = 0;
  counts.room.length = 0;
  for (let i = 0; i < 20; i++) {
    const again = await get(env, "/api/profile/target/others", cookie);
    assert.equal(again.status, 200);
    assert.equal((await again.json<{ fighters: Loose[] }>()).fighters.length, 5);
  }
  assert.equal(counts.room.length, 0, "cached requests ask no room");
  assert.ok(counts.auth <= 20, "no fighters-index read; at most the session read per request");
  assert.ok(counts.auth < firstAuth * 20, "far fewer AuthStore reads than before");
  // Another channel sees the same cached looks, with that channel left out.
  entries.set("channel:c2", { id: "102", login: "c2", enabledAt: 1 });
  const other = await get(env, "/api/profile/c2/others", cookie);
  assert.equal(other.status, 200);
  const names = (await other.json<{ fighters: { channel: string }[] }>()).fighters.map((f) => f.channel);
  assert.ok(!names.includes("c2"), "the asked-about channel is left out");
  assert.equal(counts.room.length, 0, "no room fetch for another channel within the minute");
});
