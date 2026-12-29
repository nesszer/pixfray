// Saved looks for chatters the arena doesn't list. With the arena socket down, a look is kept 5 min and "no saved fighter"
// 1 min. With it up, a look is kept until it is marked stale (socket open, reset, failed request); chat asks only for
// missing or stale looks, and every 15 min all on-stage unlisted viewers are asked again together. Requests carry 20 logins at a time, every 2 s,
// to stay under the edge rate limit (docs/CONTRACTS.md, Edge rate limit).
import { LOOK_LISTS, LOOK_STRINGS, isObject, isStringList, parseLook, warnOnce } from "./parse.ts";
import type { ArenaProfile, LooksMessage } from "./parse.ts";

export const loginOf = (v: unknown) =>
  String(v || "")
    .toLowerCase()
    .slice(0, 64);
const LOOK_FIELDS = [...LOOK_STRINGS, "displayName", "elo"];
export function lookOf(profile: ArenaProfile, username = profile.username ?? "") {
  const look: ArenaProfile = { username, registered: true };
  for (const field of LOOK_FIELDS) if (profile[field] !== undefined) look[field] = profile[field];
  // Copied, so a later snapshot never shares the array; a look from before the extra slots gets empty lists.
  for (const field of LOOK_LISTS) look[field] = isStringList(profile[field]) ? [...profile[field]] : [];
  return look;
}

/** What an arena status (arena-client.ts) says about the socket itself. "degraded" (chat not connected) and "offline" (a
 * failed /api/state read) also arrive while it is open, so only a new or retried connection counts as closed. */
export function socketChange(event: { state: string; transport?: string }): "open" | "closed" | null {
  if (event.state === "connected" && event.transport === "websocket") return "open";
  return event.state === "connecting" || event.state === "reconnecting" ? "closed" : null;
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
  type Entry = { at: number; look: ArenaProfile | null; ver: number };
  // at = STALE asks again at once; ver counts writes, so an answer never overwrites a newer push or snapshot.
  const STALE = -Infinity;
  const savedLooks = new Map<string, Entry>(),
    lookQueue = new Set<string>(),
    inFlight = new Set<string>();
  let lookTimer: unknown = 0;
  let writes = 0;
  let epoch = 0; // bumps on a reset or socket open: answers that cross it stay stale
  let socketUp = false;
  let lastFull = 0; // when the last full refresh ran (socket up): every 15 min after it, all on-stage logins are asked

  function write(login: string, look: ArenaProfile | null, at: number) {
    savedLooks.set(login, { at, look, ver: ++writes });
  }
  const verOf = (login: string) => savedLooks.get(login)?.ver ?? 0;
  // With the socket up a saved look is trusted until it is marked stale; with it down, the old 5 min (found) and 1 min (missing).
  function fresh(hit: Entry | undefined) {
    if (!hit) return false;
    if (socketUp) return hit.at !== STALE;
    return now() - hit.at < (hit.look ? 300_000 : 60_000);
  }

  function queue(login: string) {
    if (!canAsk() || inFlight.has(login) || fresh(savedLooks.get(login))) return;
    lookQueue.add(login);
    if (!lookTimer) lookTimer = later(fetchBatch, 2000);
  }
  async function fetchBatch() {
    const batch = [...lookQueue].slice(0, 20);
    const sent = new Map<string, number>();
    const sentEpoch = epoch;
    for (const login of batch) {
      lookQueue.delete(login);
      inFlight.add(login);
      sent.set(login, verOf(login));
    }
    let retryMs = 2000;
    try {
      const data = await fetchLooks(batch);
      const applied: string[] = [];
      for (const login of batch) {
        inFlight.delete(login);
        if (verOf(login) !== sent.get(login)) continue; // a push or snapshot landed during the request: keep it
        const entry = isObject(data) ? data[login] : null;
        const parsed = entry == null ? null : parseLook(entry);
        if (parsed && !parsed.ok) warnOnce("a saved look", parsed.error);
        const look = parsed?.value;
        write(login, look ? { ...look, username: login, registered: true } : null, sentEpoch === epoch ? now() : STALE);
        if (sentEpoch !== epoch) lookQueue.add(login);
        applied.push(login);
      }
      if (applied.length) onLook(applied);
    } catch {
      // A failed lookup (a 429 blocks for 10 s) says nothing about the viewer: keep their look and ask again.
      for (const login of batch) {
        inFlight.delete(login);
        if (verOf(login) !== sent.get(login)) continue;
        const hit = savedLooks.get(login);
        if (hit) hit.at = STALE;
        lookQueue.add(login);
      }
      retryMs = 10_000;
    }
    lookTimer = lookQueue.size ? later(fetchBatch, retryMs) : 0;
  }
  /** {type:"looks"}: saved fighters changed for viewers the server doesn't list (null means deleted; reset: all stale). */
  function accept(message: LooksMessage, listed: Set<string>) {
    if (message.reset) {
      epoch++;
      for (const hit of savedLooks.values()) hit.at = STALE;
    }
    const at = now();
    const changed: string[] = [];
    for (const [raw, look] of Object.entries(message.looks)) {
      const login = loginOf(raw);
      if (!login || listed.has(login)) continue;
      write(login, look && typeof look === "object" ? { ...look, username: login, registered: true } : null, at);
      changed.push(login);
    }
    if (changed.length) onLook(changed);
  }
  /** Marks each login stale and queues it, so it is asked for now. */
  function askAll(logins: string[]) {
    for (const login of logins) {
      const hit = savedLooks.get(login);
      if (hit) hit.at = STALE;
      queue(login);
    }
  }
  /** Once a minute (logins: the on-stage unlisted viewers; full: a reset). Socket down: ask again for all of them. Socket up: a full refresh when full or 15 min have passed since the last one, else only the missing or stale ones. */
  function refresh(logins: string[], full = false) {
    if (!socketUp) return askAll(logins);
    if (full || now() - lastFull >= 900_000) return fullRefresh(logins);
    for (const login of logins) queue(login);
  }
  function fullRefresh(logins: string[]) {
    lastFull = now();
    askAll(logins);
  }
  /** The socket opened (stage: on-stage logins the server doesn't list; a full refresh) or closed. Every saved look goes stale on open. */
  function socket(state: "open" | "closed", stage: string[] = []) {
    socketUp = state === "open";
    if (!socketUp) return;
    epoch++;
    for (const hit of savedLooks.values()) hit.at = STALE;
    fullRefresh(stage);
  }
  /** A snapshot lists this login's profile: its look is the newest saved look. */
  function record(login: string, at: number, look: ArenaProfile | null) {
    write(login, look, at);
  }
  function lookOfLogin(login: string) {
    return savedLooks.get(login)?.look;
  }
  return { queue, accept, refresh, record, socket, look: lookOfLogin };
}
