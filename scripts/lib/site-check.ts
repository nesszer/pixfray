// Helpers for the production and staging site checks: checks that run side by side but print in declared order, the
// pace of the edge-counted requests, and the wait for a new build to go live. No network here and no process.exit.
import { formatResult } from "./staging-check.ts";
import type { CheckResult } from "./staging-check.ts";

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Starts each check at once and prints its line only after every check declared before it has printed. A check resolves
 * true only for PASS, and never rejects, even when run throws at once.
 */
export function orderedChecks(
  print: (line: string) => void,
  failure: (error: unknown) => string = messageOf,
  isSkip: (error: unknown) => boolean = () => false,
): {
  results: CheckResult[];
  check: (name: string, run: () => Promise<string | void>) => Promise<boolean>;
} {
  const results: CheckResult[] = [];
  let printedSoFar: Promise<void> = Promise.resolve();
  const check = (name: string, run: () => Promise<string | void>): Promise<boolean> => {
    const start = Date.now();
    let started: Promise<string | void>;
    try {
      started = Promise.resolve(run());
    } catch (error) {
      started = Promise.reject(error);
    }
    const settled: Promise<CheckResult> = started.then(
      (detail): CheckResult => ({ name, outcome: "PASS", ms: Date.now() - start, detail: detail || "" }),
      (error: unknown): CheckResult => {
        let detail: string;
        try {
          detail = failure(error);
        } catch {
          detail = "failed";
        }
        return { name, outcome: isSkip(error) ? "SKIP" : "FAIL", ms: Date.now() - start, detail };
      },
    );
    const printed = printedSoFar
      .then(() => settled)
      .then((r) => {
        results.push(r);
        print(formatResult(r));
        return r.outcome === "PASS";
      });
    printedSoFar = printed.then(
      () => undefined,
      () => undefined,
    );
    return printed;
  };
  return { results, check };
}

/** Whether a request to this path counts against the edge rate limit (docs/CONTRACTS.md section 2). Query is ignored. */
export function edgeCounted(pathname: string): boolean {
  const path = pathname.split("?", 1)[0] ?? "";
  // Under /api/eventsub only the private webhook address is left out, and no site check knows it.
  if (/^\/(?:api|auth)\//.test(path)) return !/^\/api\/eventsub\/[0-9a-f]{32}$/.test(path);
  if (path === "/" || path === "/index.html" || path === "/robots.txt" || path === "/sitemap.xml") return true;
  return /^\/(?:admin|start|play|changelog|privacy|terms|intro)/.test(path);
}

/**
 * Holds counted requests so no rolling window holds more than `limit`. The edge allows 20 per 10 s; 18 leaves room for a
 * health read by hand and uneven arrival. Uncounted paths pass at once. Counted sends queue FIFO on one promise chain.
 */
export function requestPacer({
  limit = 18,
  windowMs = 10_500,
  now = () => performance.now(),
  sleep = (ms: number): Promise<unknown> => new Promise((ok) => setTimeout(ok, ms)),
}: {
  limit?: number;
  windowMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
} = {}): (pathname: string) => Promise<void> {
  const sent: number[] = [];
  let queue: Promise<void> = Promise.resolve();
  return (pathname: string): Promise<void> => {
    if (!edgeCounted(pathname)) return Promise.resolve();
    const turn = queue.then(async () => {
      if (sent.length >= limit) {
        const oldest = sent.shift() ?? now();
        const wait = oldest + windowMs - now();
        if (wait > 0) await sleep(wait);
      }
      sent.push(now());
    });
    queue = turn;
    return turn;
  };
}

/**
 * Waits until the live build answers the expected way on 5 reads in a row. read() returns "" for a match, else the reason.
 * A throwing read is a non-match. Sleeps 1 s after a match and 2 s after a non-match, never past the deadline.
 */
export async function waitForBuild({
  read,
  seconds,
  now = () => Date.now(),
  sleep = (ms: number): Promise<unknown> => new Promise((ok) => setTimeout(ok, ms)),
}: {
  read: () => Promise<string>;
  seconds: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
}): Promise<string> {
  const start = now();
  const deadline = start + seconds * 1000;
  let matches = 0;
  let last = "";
  for (;;) {
    let reason: string;
    try {
      reason = await read();
    } catch (error) {
      reason = messageOf(error) || "read failed";
    }
    if (reason === "") {
      matches++;
      if (matches >= 5) return `live after ${Math.round((now() - start) / 1000)} s`;
    } else {
      matches = 0;
      last = reason;
    }
    const left = deadline - now();
    if (left <= 0) throw new Error(`not live after ${seconds} s: ${last || "answers still vary"}`);
    await sleep(Math.min(reason === "" ? 1000 : 2000, left));
  }
}

export { secondsFlag } from "./staging-check.ts";
