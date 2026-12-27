// The deploy wrapper's /api/health reads (scripts/deploy.ts): one read, and the wait until a site reports a commit.
// The clock, sleep and fetch are passed in so tests run the 60 s limit without waiting.

export type HealthRead = { commit: string; date: string };

export type HealthDeps = {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
};

export const realDeps: HealthDeps = {
  fetch: (url, init) => fetch(url, init),
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** One /api/health read: its commit and the server's Date header ("" when unreadable). `headers` pins a version. */
export async function healthRead(
  origin: string,
  headers: Record<string, string> = {},
  deps: HealthDeps = realDeps,
): Promise<HealthRead> {
  try {
    const r = await deps.fetch(origin + "/api/health", { headers, signal: AbortSignal.timeout(10_000) });
    const body: unknown = await r.json();
    const commit =
      typeof body === "object" && body && "commit" in body && typeof body.commit === "string" ? body.commit : "";
    // Cloudflare always sends Date; the local clock stands in only for an answer without one.
    return { commit, date: r.headers.get("date") ?? new Date(deps.now()).toUTCString() };
  } catch {
    return { commit: "", date: "" };
  }
}

/** Reads /api/health with `headers` until it reports `commit` `streak` times in a row. Gives up after 60 s and
 *  returns the newest commit it read ("" when none was readable). */
export async function healthStreak(
  origin: string,
  commit: string,
  streak: number,
  headers: Record<string, string>,
  deps: HealthDeps = realDeps,
): Promise<{ ok: true } | { ok: false; last: string }> {
  const until = deps.now() + 60_000;
  let run = 0;
  for (;;) {
    const now = await healthRead(origin, headers, deps);
    run = now.commit === commit ? run + 1 : 0;
    if (run >= streak) return { ok: true };
    if (deps.now() > until) return { ok: false, last: now.commit };
    await deps.sleep(run ? 1000 : 3000);
  }
}

/** The soak's failure line: the version never reported its commit 3 times in a row. */
export const pinnedReadFailure = (label: string, commit: string, last: string) =>
  `${label} did not report ${commit} 3 times in a row within 60 s (last answer: ${last || "no commit"})`;
