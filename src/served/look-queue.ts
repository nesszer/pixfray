// Saved looks for chatters the arena doesn't list yet, misses included: a look is cached 5 min and "no saved fighter"
// 1 min, since viewers often save mid-stream. Batches of 20 logins every 2 s keep a few OBS sources on one connection
// under the edge rate limit (20 requests per 10 s per IP). The overlay passes in its clock, timer, request and
// player updates, so the queue runs the same under a fake clock in tests and the measurement scripts.
import { LOOK_STRINGS, isObject, parseLook, warnOnce } from "./parse.ts";
import type { ArenaProfile, LooksMessage } from "./parse.ts";

export const loginOf = (v: unknown) =>
  String(v || "")
    .toLowerCase()
    .slice(0, 64);
const LOOK_FIELDS = [...LOOK_STRINGS, "displayName", "elo"];
export function lookOf(profile: ArenaProfile, username: string) {
  const look: ArenaProfile = { username, registered: true };
  for (const field of LOOK_FIELDS) if (profile[field] !== undefined) look[field] = profile[field];
  return look;
}

export type LookQueueDeps = {
  now: () => number;
  later: (run: () => void, ms: number) => unknown;
  /** False while the arena is off or the demo runs: nothing is asked. */
  canAsk: () => boolean;
  /** One request for up to 20 logins; resolves to the parsed JSON body, rejects on a failed request. */
  fetchLooks: (logins: string[]) => Promise<unknown>;
  /** Called after a batch lands, with the logins it answered, so the overlay can dress their fighters. */
  onLook: (logins: string[]) => void;
};

export function createLookQueue(deps: LookQueueDeps) {
  const { now, later, canAsk, fetchLooks, onLook } = deps;
  const savedLooks = new Map<string, { at: number; look: ArenaProfile | null }>(),
    lookQueue = new Set<string>();
  let lookTimer: unknown = 0;

  function queue(login: string) {
    const hit = savedLooks.get(login);
    if (!canAsk() || (hit && now() - hit.at < (hit.look ? 300_000 : 60_000))) return;
    lookQueue.add(login);
    if (!lookTimer) lookTimer = later(fetchBatch, 2000);
  }
  async function fetchBatch() {
    const batch = [...lookQueue].slice(0, 20);
    for (const login of batch) {
      lookQueue.delete(login);
      savedLooks.set(login, { at: now(), look: savedLooks.get(login)?.look || null });
    }
    let retryMs = 2000;
    try {
      const data = await fetchLooks(batch);
      for (const login of batch) {
        const entry = isObject(data) ? data[login] : null;
        const parsed = entry == null ? null : parseLook(entry);
        if (parsed && !parsed.ok) warnOnce("a saved look", parsed.error);
        const look = parsed?.value;
        savedLooks.set(login, { at: now(), look: look ? { ...look, username: login, registered: true } : null });
      }
      onLook(batch);
    } catch {
      // A failed lookup (a 429 blocks for 10 s) says nothing about the viewer: keep their look and ask again.
      for (const login of batch) {
        savedLooks.get(login)!.at = 0; // every login in the batch was set above
        lookQueue.add(login);
      }
      retryMs = 10_000;
    }
    lookTimer = lookQueue.size ? later(fetchBatch, retryMs) : 0;
  }
  /** {type:"looks"}: saved fighters changed for viewers the server doesn't list (null means deleted; reset: all stale). */
  function accept(message: LooksMessage, listed: Set<string>) {
    const at = now();
    if (message.reset) for (const hit of savedLooks.values()) hit.at = 0;
    const changed: string[] = [];
    for (const [raw, look] of Object.entries(message.looks)) {
      const login = loginOf(raw);
      if (!login || listed.has(login)) continue;
      savedLooks.set(login, {
        at,
        look: look && typeof look === "object" ? { ...look, username: login, registered: true } : null,
      });
      changed.push(login);
    }
    if (changed.length) onLook(changed);
  }
  /** Once a minute, in case a push was missed: ask again for the given logins (on stage, not listed). */
  function refresh(logins: string[]) {
    for (const login of logins) {
      const hit = savedLooks.get(login);
      if (hit) hit.at = 0;
      queue(login);
    }
  }
  /** A snapshot lists this login's profile: its look is the newest saved look. */
  function record(login: string, at: number, look: ArenaProfile | null) {
    savedLooks.set(login, { at, look });
  }
  function lookOfLogin(login: string) {
    return savedLooks.get(login)?.look;
  }
  return { queue, accept, refresh, record, look: lookOfLogin };
}
