// The read-only production smoke test's helpers (scripts/lib/prod-check.ts): flags, the version override header,
// matching the live build, and the request helper that refuses writes and off-limits routes. No network.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  changelogVersion,
  commitMatches,
  healthProblems,
  missingChannels,
  overrideHeader,
  parseProdArgs,
  prodBaseUrl,
  readOnlyGet,
  requestRefusal,
  versionMatches,
  workerFor,
} from "../scripts/lib/prod-check.ts";
import type { Fetcher } from "../scripts/lib/prod-check.ts";

const CONFIG = {
  origins: { production: "https://prod.example", test: "https://staging.example" },
  workers: { production: "site-prod", test: "site-test" },
};
const SHA = "72acfba46b720fb9cb380da7be23c2d40fc41294";
const ID = "318f590d-6cea-4647-94c1-8d780229923a";

test("prod check: flags parse, and bad values are refused", () => {
  assert.deepEqual(parseProdArgs([]), { expectCommit: "", expectVersion: "", noExpect: false, versionId: "" });
  assert.deepEqual(parseProdArgs(["--expect-commit", "72ACFBA", "--expect-version=0.18.14", "--version-id", ID]), {
    expectCommit: "72acfba",
    expectVersion: "0.18.14",
    noExpect: false,
    versionId: ID,
  });
  assert.equal(parseProdArgs(["--no-expect"]).noExpect, true);
  for (const bad of [
    ["--expect-commit", "72acfb"],
    ["--expect-commit", "not-a-sha"],
    ["--expect-version", "v1"],
    ["--version-id", "abc"],
    ["--no-expect", "--expect-commit", SHA],
    ["--secret"],
  ])
    assert.throws(() => parseProdArgs(bad), Error, bad.join(" "));
});

test("prod check: production by default, MINI_BASE_URL overrides; the override names the origin's Worker", () => {
  assert.equal(prodBaseUrl({}, CONFIG), "https://prod.example");
  assert.equal(prodBaseUrl({ MINI_BASE_URL: "https://staging.example/" }, CONFIG), "https://staging.example");
  assert.equal(workerFor("https://prod.example", CONFIG), "site-prod");
  assert.equal(workerFor("https://STAGING.example", CONFIG), "site-test");
  assert.equal(workerFor("http://127.0.0.1:5173", CONFIG), "");
  assert.equal(overrideHeader("site-prod", ID), `site-prod="${ID}"`);
  assert.throws(() => overrideHeader("site-prod", "nope"));
  assert.throws(() => overrideHeader('a"b', ID));
});

test("prod check: commit and version matching", () => {
  assert.equal(commitMatches(SHA, SHA), true);
  assert.equal(commitMatches(SHA, "72acfba"), true);
  assert.equal(commitMatches(SHA, "72acfbb"), false);
  assert.equal(commitMatches(SHA + "-dirty", "72acfba"), false);
  assert.equal(commitMatches("unknown", "72acfba"), false);
  assert.equal(commitMatches(undefined, "72acfba"), false);
  assert.equal(commitMatches(SHA, ""), false);
  assert.equal(versionMatches("0.18.14", "0.18.14"), true);
  assert.equal(versionMatches("0.18.13", "0.18.14"), false);
  assert.equal(versionMatches("unknown", "unknown"), false);
});

test("prod check: health problems name what differs, and an old build reads as unknown", () => {
  const want = { commit: "72acfba", version: "0.18.14" };
  assert.deepEqual(healthProblems(200, { ok: true, version: "0.18.14", commit: SHA }, want), []);
  assert.deepEqual(healthProblems(200, { ok: true }, null), []);
  assert.deepEqual(healthProblems(503, { ok: false }, null), ["status 503, ok false"]);
  const old = healthProblems(200, { ok: true }, want);
  assert.equal(old.length, 2);
  assert.match(old[0] ?? "", /commit is unknown .*expected 72acfba/);
  const wrong = healthProblems(200, { ok: true, version: "0.18.14", commit: SHA }, { ...want, commit: "deadbeef" });
  assert.deepEqual(wrong, [`commit is "${SHA}", expected deadbeef`]);
});

test("prod check: changelog version and built-in channels", () => {
  assert.equal(changelogVersion('on version <span class="num" id="current-version">0.18.14</span>.'), "0.18.14");
  assert.equal(changelogVersion("<p>no version</p>"), "");
  assert.deepEqual(missingChannels(["a", "b", "c"], ["a", "b"]), []);
  assert.deepEqual(missingChannels(["a"], ["a", "b"]), ["b"]);
  assert.deepEqual(missingChannels(null, ["a"]), ["a"]);
});

test("prod check: requests are GET or HEAD on the site's public routes only", () => {
  const base = "https://prod.example";
  for (const ok of [
    "/",
    "/api/health",
    "/api/picker",
    "/api/catalog/alice",
    "/assets/a.png",
    "/admin/",
    "/api/channels",
  ])
    assert.equal(requestRefusal("GET", ok, base), "", ok);
  assert.equal(requestRefusal("HEAD", "/", base), "");
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
    assert.match(requestRefusal(method, "/api/health", base), /only reads/);
  for (const path of [
    "/api/devtools/alice/chat",
    "/api/admin/alice",
    "/api/dev/diagnostics",
    "/api/state/alice",
    "/api/live/alice",
    "/auth/login",
    "/API/Admin/alice",
  ])
    assert.match(requestRefusal("GET", path, base), /off limits/, path);
  assert.match(requestRefusal("GET", "https://elsewhere.example/", base), /not the site/);
});

test("prod check: readOnlyGet sends only the override header and refuses before any request", async () => {
  const seen: { url: string; method: string; headers: Record<string, string> }[] = [];
  const answers: Record<string, Response> = {
    "https://prod.example/go": new Response(null, { status: 302, headers: { location: "/auth/login" } }),
    "https://prod.example/away": new Response(null, { status: 301, headers: { location: "https://evil.example/" } }),
    "https://prod.example/hop": new Response(null, { status: 302, headers: { location: "/api/health" } }),
  };
  const fetcher: Fetcher = async (url, init) => {
    seen.push({ url, method: init.method, headers: init.headers });
    assert.equal(init.redirect, "manual");
    return answers[url] ?? new Response("{}", { status: 200 });
  };
  const header = { "Cloudflare-Workers-Version-Overrides": overrideHeader("site-prod", ID) };
  const get = readOnlyGet("https://prod.example", header, fetcher);
  assert.equal((await get("/hop")).status, 200);
  assert.deepEqual(
    seen.map((s) => s.url),
    ["https://prod.example/hop", "https://prod.example/api/health"],
  );
  assert.deepEqual(seen[0]?.headers, header);
  seen.length = 0;
  await assert.rejects(get("/api/admin/alice"), /off limits/);
  // @ts-expect-error a write method is not even in the type; at run time it is refused too
  await assert.rejects(get("/api/health", "POST"), /only reads/);
  assert.equal(seen.length, 0, "refused requests never reach fetch");
  await assert.rejects(get("/go"), /\/auth\/login: \/auth\/ is off limits/);
  await assert.rejects(get("/away"), /not the site/);
  assert.throws(() => readOnlyGet("https://prod.example", { authorization: "x" }, fetcher), /not allowed/);
  assert.throws(() => readOnlyGet("https://prod.example", { cookie: "x" }, fetcher), /not allowed/);
});

test("prod check: readOnlyGet waits out the edge rate limit twice, and passes on any other refusal", async () => {
  const limited = () =>
    new Response("<!doctype html>", { status: 429, headers: { "content-type": "text/html", "retry-after": "10" } });
  const run = async (answers: Response[]) => {
    const waits: number[] = [];
    let asked = 0;
    const fetcher: Fetcher = async () => answers[asked++] ?? limited();
    const get = readOnlyGet("https://prod.example", {}, fetcher, 10_000, async (ms) => waits.push(ms));
    return { status: (await get("/api/health")).status, asked, waits: waits.length, shortest: Math.min(...waits) };
  };
  const once = await run([limited(), new Response("{}")]);
  assert.deepEqual([once.status, once.asked, once.waits], [200, 2, 1]);
  assert.ok(once.shortest >= 10_000, "waits at least Retry-After");
  const always = await run([]);
  assert.deepEqual([always.status, always.asked, always.waits], [429, 3, 2]);
  const own = await run([Response.json({ error: "Too many requests" }, { status: 429 })]);
  assert.deepEqual(
    [own.status, own.asked, own.waits],
    [429, 1, 0],
    "the Worker's own 429 is JSON and is a real answer",
  );
  const down = await run([new Response("<!doctype html>", { status: 503, headers: { "content-type": "text/html" } })]);
  assert.deepEqual([down.status, down.asked, down.waits], [503, 1, 0]);
});

// A cheap guard on top of readOnlyGet: the script and its helpers never mention a token, a key file, a credentials
// header or a write method. A new need for one of these belongs in tests/staging-check.ts, not here.
test("prod check: the script source names no token, key file, credentials header or write method", () => {
  for (const file of ["tests/prod-check.ts", "scripts/lib/prod-check.ts"]) {
    const source = fs.readFileSync(path.join(import.meta.dirname, "..", file), "utf8");
    for (const word of ["DEV_TOOLS_TOKEN", "secrets", "Authorization", "POST", "WebSocket", "/api/devtools/"])
      assert.ok(!source.includes(word), `${file} mentions ${word}`);
  }
});
