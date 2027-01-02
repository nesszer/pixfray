// The built-in catalog is parsed once per ASSETS binding and kept 5 minutes; failed reads are never kept.
// Run with: node --import ./tests/register.ts --test tests/catalog-cache.test.ts
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { staticCatalog } from "../server/catalog.ts";
import { asEnv } from "./fakes.ts";

const TTL = 5 * 60_000;

/** A clock under the test's control, for the 5-minute TTL. */
function clock(t: TestContext) {
  const c = { now: 1_000_000 };
  t.mock.method(Date, "now", () => c.now);
  return c;
}

/** One ASSETS binding answering from a mutable list of characters, counting fetches. */
function assets(initial: { id: string }[] = [{ id: "player" }]) {
  type Fail = "throw" | "status" | null;
  const a: { list: { id: string }[]; fetches: number; fail: Fail } = { list: initial, fetches: 0, fail: null };
  const env = asEnv({
    ASSETS: {
      fetch: async () => {
        a.fetches++;
        if (a.fail === "throw") throw new Error("assets down");
        if (a.fail === "status") return new Response("busy", { status: 503 });
        return Response.json(a.list);
      },
    },
  });
  return { env, a };
}

const ORIGIN = "https://pixfray.example";

test("a second read within the TTL answers from the cache without fetching ASSETS", async (t) => {
  clock(t);
  const { env, a } = assets();
  const first = await staticCatalog(env, new URL(ORIGIN + "/api/catalog/x"));
  const second = await staticCatalog(env, new URL(ORIGIN + "/api/picker"));
  assert.deepEqual(first, [{ id: "player" }]);
  assert.equal(second, first, "the same parsed list is returned");
  assert.equal(a.fetches, 1);
});

test("the cache expires after 5 minutes and fetches again", async (t) => {
  const c = clock(t);
  const { env, a } = assets();
  await staticCatalog(env, new URL(ORIGIN + "/api/catalog/x"));
  c.now += TTL - 1;
  await staticCatalog(env, new URL(ORIGIN + "/api/catalog/x"));
  assert.equal(a.fetches, 1, "just under 5 minutes is still cached");
  c.now += 1;
  await staticCatalog(env, new URL(ORIGIN + "/api/catalog/x"));
  assert.equal(a.fetches, 2, "at 5 minutes it reads again");
});

test("a failed read (thrown or non-ok) is not cached", async (t) => {
  clock(t);
  const { env, a } = assets();
  a.fail = "throw";
  assert.equal(await staticCatalog(env, new URL(ORIGIN + "/api/catalog/x")), null);
  a.fail = "status";
  assert.equal(await staticCatalog(env, new URL(ORIGIN + "/api/catalog/x")), null);
  a.fail = null;
  assert.deepEqual(await staticCatalog(env, new URL(ORIGIN + "/api/catalog/x")), [{ id: "player" }]);
  assert.equal(a.fetches, 3, "each failed read was tried again, then the good read cached");
});

test("different ASSETS bindings do not share a cached catalog", async (t) => {
  clock(t);
  const one = assets([{ id: "one" }]);
  const two = assets([{ id: "two" }]);
  assert.deepEqual(await staticCatalog(one.env, new URL(ORIGIN + "/api/catalog/x")), [{ id: "one" }]);
  assert.deepEqual(await staticCatalog(two.env, new URL(ORIGIN + "/api/catalog/x")), [{ id: "two" }]);
  assert.equal(one.a.fetches, 1);
  assert.equal(two.a.fetches, 1);
});

test("characters.json changed within the TTL stays cached; after expiry it refreshes", async (t) => {
  const c = clock(t);
  const { env, a } = assets([{ id: "old" }]);
  assert.deepEqual(await staticCatalog(env, new URL(ORIGIN + "/api/catalog/x")), [{ id: "old" }]);
  a.list = [{ id: "new" }];
  assert.deepEqual(await staticCatalog(env, new URL(ORIGIN + "/api/catalog/x")), [{ id: "old" }], "still cached");
  assert.equal(a.fetches, 1);
  c.now += TTL;
  assert.deepEqual(await staticCatalog(env, new URL(ORIGIN + "/api/catalog/x")), [{ id: "new" }], "refreshed");
  assert.equal(a.fetches, 2);
});

test("a different origin is not answered from another origin's cache", async (t) => {
  clock(t);
  const { env, a } = assets();
  await staticCatalog(env, new URL("https://a.example/api/catalog/x"));
  const other = await staticCatalog(env, new URL("https://b.example/api/catalog/x"));
  assert.deepEqual(other, [{ id: "player" }]);
  assert.equal(a.fetches, 2, "the second origin fetched its own characters.json");
});
