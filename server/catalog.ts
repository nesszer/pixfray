// The built-in characters and the channel picker (/api/picker). Kept out of worker.ts, which is at its line budget.
import { isFull, publicChannels } from "./channels.ts";
import type { Env } from "./env.ts";

export type CatalogEntry = { id: string; owner?: string; [field: string]: unknown };
type BoardRow = { displayName: string; username: string; elo: number; avatar: string; wins: number; losses: number };
type PickerData = {
  channels: {
    login: string;
    top: Pick<BoardRow, "displayName" | "username" | "elo" | "avatar">[];
    catalog?: CatalogEntry[];
  }[];
  catalog: CatalogEntry[];
  full: boolean;
};

// The parsed built-in catalog kept per ASSETS binding (one isolate, one deploy's asset set), so a cache miss on
// /api/catalog or /api/picker doesn't fetch and parse the 780 KB characters.json again. A failed read is not kept.
const parsedCatalog = new WeakMap<object, { at: number; origin: string; list: CatalogEntry[] }>();
const PARSED_TTL_MS = 5 * 60_000;

// null when the built-in characters can't be read (logged): callers say so instead of serving a short list as complete
export async function staticCatalog(env: Env, url: URL): Promise<CatalogEntry[] | null> {
  const hit = parsedCatalog.get(env.ASSETS);
  if (hit && hit.origin === url.origin && Date.now() - hit.at < PARSED_TTL_MS) return hit.list;
  try {
    const r = await env.ASSETS.fetch(new Request(url.origin + "/assets/characters.json"));
    if (r.ok) {
      const list = await r.json<CatalogEntry[]>();
      parsedCatalog.set(env.ASSETS, { at: Date.now(), origin: url.origin, list });
      return list;
    }
    console.warn("built-in characters not read, status", r.status);
  } catch (e) {
    console.warn("built-in characters not read", e instanceof Error ? e.message : e);
  }
  return null;
}
// The /play/ channel picker in one request: each listed channel with its top three ranked fighters (and the uploaded
// looks they wear, which only that channel's catalog has), plus the built-in catalog once, and whether this site is full
// (the search then can't invite a streamer here). Only the colo keeps the answer: a second copy in the isolate would be
// stored there again as newly read.
export async function picker(
  env: Env,
  url: URL,
  room: (channel: string, path: string) => Promise<Response>,
): Promise<{ data: PickerData; degraded: boolean }> {
  const [logins, builtinRead, full] = await Promise.all([publicChannels(env), staticCatalog(env, url), isFull(env)]),
    // the picker's built-in tiles only need id and url; their frames are large and never read on /play/
    catalog = (builtinRead ?? []).map(({ id, url: u }) => ({ id, url: u })),
    builtin = new Set(catalog.map((e) => e.id));
  // no built-in list (logged) or a channel whose room didn't answer: that answer is not kept at the edge
  let degraded = builtinRead === null;
  const channels = await Promise.all(
    logins.map(async (login) => {
      try {
        const r = await room(login, "/leaderboard?top=3");
        if (!r.ok) degraded = true;
        const board = r.ok ? await r.json<BoardRow[]>() : [];
        const top = board
          .filter((p) => p.wins + p.losses > 0)
          .slice(0, 3)
          .map(({ displayName, username, elo, avatar }) => ({ displayName, username, elo, avatar }));
        const own = top.filter((p) => !builtin.has(p.avatar)).map((p) => p.avatar);
        const c = own.length ? await room(login, "/catalog") : null,
          looks = c?.ok ? (await c.json<CatalogEntry[]>()).filter((e) => own.includes(e.id)) : [];
        if (c && !c.ok) degraded = true; // a channel whose uploaded looks didn't answer
        return { login, top, ...(looks.length ? { catalog: looks } : {}) };
      } catch {
        degraded = true;
        return { login, top: [] };
      }
    }),
  );
  return { data: { channels, catalog, full }, degraded };
}
