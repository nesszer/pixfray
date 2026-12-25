#!/usr/bin/env node
// The read-only production smoke test (docs/LIVE_FIX.md "Production smoke test"): health, pages, the channel list,
// edge-cached reads, the changelog version and a static asset, with GET only through readOnlyGet. It reads no token
// or key, sends no credentials, never opens the live socket and never touches chat. Run it after each production
// deploy from the deployed commit (the defaults expect this checkout's HEAD and package.json version). Exit 0 when
// every check passes, 1 otherwise. The helpers are scripts/lib/prod-check.ts.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import siteConfig from "../site.config.js";
import {
  changelogVersion,
  healthProblems,
  missingChannels,
  overrideHeader,
  parseProdArgs,
  prodBaseUrl,
  readOnlyGet,
  workerFor,
} from "../scripts/lib/prod-check.ts";
import type { Health } from "../scripts/lib/prod-check.ts";
import {
  edgeHit,
  formatResult,
  headerProblems,
  headersFor,
  parseHeadersFile,
  summarize,
} from "../scripts/lib/staging-check.ts";
import type { CheckResult } from "../scripts/lib/staging-check.ts";

function fail(message: string): never {
  console.error("prod-check: " + message);
  process.exit(1);
}
const BASE = prodBaseUrl(process.env, siteConfig);
let flags;
try {
  flags = parseProdArgs(process.argv.slice(2));
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
const root = path.join(import.meta.dirname, "..");
// package.json is this repo's own file; only the version string is read
const pkgVersion = String(
  (JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { version?: unknown }).version,
);
function headSha(): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return fail("git rev-parse HEAD failed; pass --expect-commit <sha> or --no-expect");
  }
}
const expected = flags.noExpect
  ? null
  : { commit: flags.expectCommit || headSha(), version: flags.expectVersion || pkgVersion };
const extra: Record<string, string> = {};
if (flags.versionId) {
  const worker = workerFor(BASE, siteConfig);
  if (!worker) fail(`--version-id needs the production or test origin from site.config.js, not ${BASE}`);
  extra["Cloudflare-Workers-Version-Overrides"] = overrideHeader(worker, flags.versionId);
}
const get = readOnlyGet(BASE, extra, (url, init) => fetch(url, init));
const results: CheckResult[] = [];
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

async function check(name: string, run: () => Promise<string | void>): Promise<boolean> {
  const start = Date.now();
  let r: CheckResult;
  try {
    r = { name, outcome: "PASS", ms: 0, detail: (await run()) || "" };
  } catch (error) {
    r = { name, outcome: "FAIL", ms: 0, detail: error instanceof Error ? error.message : String(error) };
  }
  r.ms = Date.now() - start;
  results.push(r);
  console.log(formatResult(r));
  return r.outcome === "PASS";
}
function expect(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
// JSON answers are typed by the caller, which names the fields it reads
async function jsonOf<T>(r: Response): Promise<T> {
  const text = await r.text();
  try {
    return JSON.parse(text) as T; // the route's JSON answer; T names the fields read
  } catch {
    throw new Error(`${r.status} not JSON: ${text.slice(0, 120)}`);
  }
}

console.log(
  `production smoke test: ${BASE}` +
    (expected ? ` (expecting commit ${expected.commit}, version ${expected.version})` : " (--no-expect)") +
    (flags.versionId ? `, pinned to version ${flags.versionId}` : ""),
);

// ---- health: up, and the build we meant to deploy ----
await check("GET /api/health", async () => {
  const r = await get("/api/health");
  const body = await jsonOf<Health>(r);
  const problems = healthProblems(r.status, body, expected);
  const live = `live version ${String(body.version ?? "unknown")}, commit ${String(body.commit ?? "unknown")}`;
  expect(!problems.length, problems.join("; ") + ` (${live})`);
  return live + (body.commit === undefined ? " (this build predates version and commit on /api/health)" : "");
});

// ---- pages with the security headers public/_headers promises ----
const rules = parseHeadersFile(fs.readFileSync(path.join(root, "public", "_headers"), "utf8"));
const SECURITY = [
  "content-security-policy",
  "x-frame-options",
  "x-content-type-options",
  "referrer-policy",
  "strict-transport-security",
];
let changelogHtml = "";
for (const page of ["/", "/play/", "/admin/", "/changelog/"])
  await check("page " + page, async () => {
    const r = await get(page);
    expect(r.status === 200, "status " + r.status);
    expect(r.headers.get("content-type")?.includes("text/html"), "content-type " + r.headers.get("content-type"));
    const html = await r.text();
    if (page === "/changelog/") changelogHtml = html;
    const problems = headerProblems(r.headers, headersFor(rules, new URL(r.url || BASE + page).pathname), SECURITY);
    expect(!problems.length, problems.join("; "));
  });
await check("changelog #current-version", async () => {
  const shown = changelogVersion(changelogHtml);
  expect(shown, "no #current-version on /changelog/");
  if (expected) expect(shown === expected.version, `page shows ${shown}, expected ${expected.version}`);
  return shown;
});

// ---- the public channel list ----
await check("GET /api/channels", async () => {
  const r = await get("/api/channels");
  const body = await jsonOf<{ channels?: unknown }>(r);
  expect(r.status === 200 && Array.isArray(body.channels), `${r.status} ${JSON.stringify(body).slice(0, 120)}`);
  const missing = missingChannels(body.channels, siteConfig.builtinChannels);
  expect(!missing.length, "built-in channels missing: " + missing.join(", "));
  return body.channels.length + " channels";
});

// ---- edge-cached reads: no-store for browsers, a hit on a repeat read (per colo, so up to three) ----
for (const route of ["/api/picker", `/api/catalog/${siteConfig.defaultChannel}`])
  await check("edge cache " + route, async () => {
    const first = await get(route);
    await first.arrayBuffer();
    expect(first.status === 200, "status " + first.status);
    expect(first.headers.get("cache-control") === "no-store", "cache-control " + first.headers.get("cache-control"));
    for (let i = 1; i <= 3; i++) {
      const again = await get(route);
      await again.arrayBuffer();
      expect(again.status === 200, `repeat ${i}: status ${again.status}`);
      if (edgeHit(again.headers)) {
        const cc = again.headers.get("cache-control");
        expect(cc === "no-store", "cache-control on the hit " + cc);
        return `hit on repeat ${i}`;
      }
      await sleep(200);
    }
    throw new Error("no X-PixFray-Edge: hit on three repeat reads");
  });

// ---- a static asset with its _headers cache rule ----
await check("static art /assets/adventurer.png", async () => {
  const r = await get("/assets/adventurer.png");
  await r.arrayBuffer();
  expect(r.status === 200, "status " + r.status);
  const problems = headerProblems(r.headers, headersFor(rules, "/assets/adventurer.png"));
  expect(!problems.length, problems.join("; "));
});

const { line, failed } = summarize(results);
console.log(line);
process.exit(failed ? 1 : 0);
