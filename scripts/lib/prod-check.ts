// The pure parts of tests/prod-check.ts (the read-only production smoke test, docs/LIVE_FIX.md): the flags, which
// Worker a version override names, whether the live health matches the deployed build, and the one request helper.
// tests/prod-check.test.ts covers them. The only network call is the fetch passed to readOnlyGet.
import type { SiteConfig } from "../../types/site.ts";
import { edgeWaitMs } from "./staging-check.ts";
import { secondsFlag } from "./site-check.ts";

/**
 * Flags: --expect-commit <sha>, --expect-version <semver>, --no-expect, --version-id <uuid>, --wait [seconds] (wait for
 * the expected build first), --page-wait <seconds> (how long to wait for a new /changelog/ page).
 */
export type ProdFlags = {
  expectCommit: string;
  expectVersion: string;
  noExpect: boolean;
  versionId: string;
  wait?: number;
  pageWait?: number;
};

const SHA_PREFIX = /^[0-9a-f]{7,40}$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parseProdArgs(argv: string[]): ProdFlags {
  const flags: ProdFlags = { expectCommit: "", expectVersion: "", noExpect: false, versionId: "" };
  for (let i = 0; i < argv.length; i++) {
    const [name, inline] = (argv[i] ?? "").split("=", 2) as [string, string | undefined]; // split always has one item
    const value = () => (inline ?? argv[++i] ?? "").trim();
    if (name === "--expect-commit") flags.expectCommit = value().toLowerCase();
    else if (name === "--expect-version") flags.expectVersion = value();
    else if (name === "--no-expect") flags.noExpect = true;
    else if (name === "--version-id") flags.versionId = value().toLowerCase();
    else if (name === "--page-wait") flags.pageWait = secondsFlag("--page-wait", value(), 0, 600);
    else if (name === "--wait") {
      const next = argv[i + 1] ?? "";
      if (inline !== undefined) flags.wait = secondsFlag("--wait", inline, 1, 600);
      else if (/^\d+$/.test(next)) {
        i++;
        flags.wait = secondsFlag("--wait", next, 1, 600);
      } else flags.wait = 120;
    } else
      throw new Error(
        `unknown flag ${name} (use --expect-commit, --expect-version, --no-expect, --version-id, --page-wait, --wait)`,
      );
  }
  if (flags.expectCommit && !SHA_PREFIX.test(flags.expectCommit))
    throw new Error(`--expect-commit wants 7 to 40 hex characters, got "${flags.expectCommit}"`);
  if (flags.expectVersion && !SEMVER.test(flags.expectVersion))
    throw new Error(`--expect-version wants a version like 1.2.3, got "${flags.expectVersion}"`);
  if (flags.versionId && !UUID.test(flags.versionId))
    throw new Error(`--version-id wants a Worker version id (uuid), got "${flags.versionId}"`);
  if (flags.noExpect && (flags.expectCommit || flags.expectVersion))
    throw new Error("--no-expect skips the match; drop --expect-commit and --expect-version or --no-expect");
  if (flags.wait !== undefined && flags.noExpect) throw new Error("--wait needs an expected build; drop --no-expect");
  return flags;
}

/** The site's address without a trailing slash: MINI_BASE_URL, else the production origin in site.config.js. */
export function prodBaseUrl(env: Record<string, string | undefined>, config: Pick<SiteConfig, "origins">): string {
  return (env.MINI_BASE_URL || config.origins.production).replace(/\/+$/, "");
}

/** The Worker that serves `base` (production or test origin), or "" for any other site (local dev). */
export function workerFor(base: string, config: Pick<SiteConfig, "origins" | "workers">): string {
  const host = (u: string) => {
    try {
      return new URL(u).host.toLowerCase();
    } catch {
      return "";
    }
  };
  const at = host(base);
  if (at && at === host(config.origins.production)) return config.workers.production;
  if (at && at === host(config.origins.test)) return config.workers.test;
  return "";
}

/** The Cloudflare-Workers-Version-Overrides value that pins `worker` to one version of its current deployment. */
export function overrideHeader(worker: string, versionId: string): string {
  if (!/^[a-z0-9-]+$/.test(worker)) throw new Error("not a Worker name: " + worker);
  if (!UUID.test(versionId)) throw new Error("not a Worker version id: " + versionId);
  return `${worker}="${versionId}"`; // an RFC 8941 dictionary entry whose value is a string
}

/** Whether the live commit is the expected one: a clean 40-hex sha that starts with the expected prefix. */
export function commitMatches(live: unknown, expected: string): boolean {
  if (typeof live !== "string" || !/^[0-9a-f]{40}$/.test(live)) return false; // -dirty and unknown never match
  return SHA_PREFIX.test(expected) && live.startsWith(expected);
}

/** Whether the live version is the expected one. */
export const versionMatches = (live: unknown, expected: string): boolean =>
  typeof live === "string" && SEMVER.test(live) && live === expected;

/** What /api/health answered, as far as this check reads it. */
export type Health = { ok?: unknown; version?: unknown; commit?: unknown };

/** What is wrong with a health answer against the expected build: one line each, empty when it matches. */
export function healthProblems(
  status: number,
  body: Health,
  expected: { commit: string; version: string } | null,
): string[] {
  const problems: string[] = [];
  if (status !== 200 || body.ok !== true) problems.push(`status ${status}, ok ${JSON.stringify(body.ok)}`);
  if (!expected) return problems;
  const shown = (v: unknown) => (v === undefined ? "unknown (no field: this build predates it)" : JSON.stringify(v));
  if (!commitMatches(body.commit, expected.commit))
    problems.push(`commit is ${shown(body.commit)}, expected ${expected.commit}`);
  if (!versionMatches(body.version, expected.version))
    problems.push(`version is ${shown(body.version)}, expected ${expected.version}`);
  return problems;
}

/** The version shown in /changelog/ (#current-version), or "" when the page has none. */
export function changelogVersion(html: string): string {
  return /<span[^>]*id="current-version"[^>]*>([^<]*)<\/span>/.exec(html)?.[1]?.trim() ?? "";
}

/** The built-in channels missing from an /api/channels list. */
export const missingChannels = (listed: unknown, builtin: readonly string[]): string[] =>
  builtin.filter((c) => !(Array.isArray(listed) && listed.includes(c)));

/** Routes this check must never touch: they write, need a sign-in or token, or open a live socket. */
export const FORBIDDEN_PREFIXES = ["/api/devtools", "/api/admin", "/api/dev", "/api/state", "/api/live", "/auth/"];
const READ_METHODS = ["GET", "HEAD"];

/** Why this request must not be sent, or "" when it may: read methods only, on the site's own public routes. */
export function requestRefusal(method: string, url: string, base: string): string {
  if (!READ_METHODS.includes(method.toUpperCase())) return `refusing ${method}: this check only reads (GET, HEAD)`;
  let target: URL;
  try {
    target = new URL(url, base);
  } catch {
    return "not a URL: " + url;
  }
  if (target.origin !== new URL(base).origin) return `refusing ${target.origin}: not the site under check`;
  const path = target.pathname.toLowerCase();
  const hit = FORBIDDEN_PREFIXES.find((p) => path === p || path.startsWith(p.endsWith("/") ? p : p + "/"));
  return hit ? `refusing ${target.pathname}: ${hit} is off limits to the smoke test` : "";
}

/** A fetch as this check calls it: no body, no cookie, no credentials header, redirects handled by readOnlyGet. */
export type Fetcher = (
  url: string,
  init: { method: string; headers: Record<string, string>; redirect: "manual"; signal: AbortSignal },
) => Promise<Response>;

/**
 * The only way the smoke test reaches the network. It sends GET or HEAD with the version override (if any) and nothing
 * else, and follows up to 5 redirects itself so a redirect can't lead it off the site or into a refused route. When the
 * edge rate limit answers (HTML 403 or 429, docs/CONTRACTS.md §2) it waits as told and asks again, at most twice.
 */
export function readOnlyGet(
  base: string,
  extraHeaders: Record<string, string>,
  fetcher: Fetcher,
  timeoutMs = 10_000,
  sleep = (ms: number): Promise<unknown> => new Promise((ok) => setTimeout(ok, ms)),
  pace: (pathname: string) => Promise<void> = () => Promise.resolve(),
) {
  const headers = { ...extraHeaders };
  for (const name of Object.keys(headers))
    if (!/^cloudflare-workers-version-overrides$/i.test(name)) throw new Error("header not allowed: " + name);
  return async (pathname: string, method: "GET" | "HEAD" = "GET"): Promise<Response> => {
    let url = new URL(pathname, base).href;
    for (let hop = 0; hop <= 5; hop++) {
      const refusal = requestRefusal(method, url, base);
      if (refusal) throw new Error(refusal);
      const ask = async () => {
        await pace(new URL(url).pathname);
        return fetcher(url, { method, headers, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
      };
      let r = await ask();
      for (let tries = 0; tries < 2; tries++) {
        const wait = edgeWaitMs(r.status, r.headers.get("content-type"), r.headers.get("retry-after"));
        if (!wait) break;
        await r.body?.cancel().catch(() => undefined);
        await sleep(wait);
        r = await ask();
      }
      const location = r.headers.get("location");
      if (r.status < 300 || r.status > 399 || !location) return r;
      await r.arrayBuffer().catch(() => undefined);
      url = new URL(location, url).href;
    }
    throw new Error("more than 5 redirects from " + pathname);
  };
}
