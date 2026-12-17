// bun.lock downloads every package from the public npm registry. A lockfile written behind a mirror pins that
// mirror's tarball URLs, and CI's `bun install --frozen-lockfile` then fails whenever the mirror is down.
// Run with: node --import ./tests/register.ts --test tests/lockfile.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL as NodeURL } from "node:url";

const lock = readFileSync(new NodeURL("../bun.lock", import.meta.url), "utf8");

test("bun.lock resolves packages only from registry.npmjs.org", () => {
  // A package entry is ["name@version", "<tarball url, or empty for the default registry>", ...]. Bun writes the
  // empty form itself when it resolves from registry.npmjs.org, so both forms pass.
  const urls = [...lock.matchAll(/\["[^"]+@[^"]+", "([^"]*)"/g)].map(([, url]) => url ?? "");
  assert.ok(urls.length > 0, "bun.lock lists package entries");
  const elsewhere = urls.filter((url) => url !== "" && !url.startsWith("https://registry.npmjs.org/"));
  assert.deepEqual(elsewhere, [], "rewrite these to https://registry.npmjs.org/ (same path and integrity)");
});
