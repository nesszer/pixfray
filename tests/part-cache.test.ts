// The retired-part cache (src/part-cache.ts): keeps at most four parts, brings back recent ones, disposes the rest.
import test from "node:test";
import assert from "node:assert/strict";
import { PartCache } from "../src/part-cache.ts";

const part = (name: string, disposed: string[]) => ({
  name,
  dispose: () => disposed.push(name),
});

test("keeps at most four retired parts and disposes the oldest", () => {
  const disposed: string[] = [],
    cache = new PartCache<ReturnType<typeof part>>(4);
  for (const name of ["a", "b", "c", "d", "e", "f"]) cache.put(name, part(name, disposed));
  assert.deepEqual(disposed, ["a", "b"]);
  assert.deepEqual(
    ["c", "d", "e", "f"].map((key) => cache.get(key)?.name),
    ["c", "d", "e", "f"],
  );
});

test("taking a part brings it back and frees its slot", () => {
  const disposed: string[] = [],
    cache = new PartCache<ReturnType<typeof part>>(4);
  for (const name of ["a", "b", "c", "d"]) cache.put(name, part(name, disposed));
  assert.equal(cache.get("a")?.name, "a");
  assert.equal(cache.get("a"), undefined, "a taken part is no longer retired");
  cache.put("e", part("e", disposed));
  cache.put("f", part("f", disposed));
  assert.deepEqual(disposed, ["b"], "the next oldest goes, not the one just taken");
  assert.deepEqual(
    ["c", "d", "e", "f"].map((key) => cache.get(key)?.name),
    ["c", "d", "e", "f"],
  );
});

test("putting a part whose key is already retired disposes the duplicate", () => {
  const disposed: string[] = [],
    cache = new PartCache<ReturnType<typeof part>>(4);
  cache.put("a", part("a1", disposed));
  cache.put("a", part("a2", disposed));
  assert.deepEqual(disposed, ["a2"]);
  assert.equal(cache.get("a")?.name, "a1");
});
