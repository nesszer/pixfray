import { json } from "./http.ts";
import type { Env } from "./env.ts";
import type { JsonObject } from "./parse.ts";

type Internal = (request: Request, env: Env, channel: string, path: string) => Promise<Response>;

// The admin view forwards to the room; ?history=1 is the on-demand History read that returns only config blobs.
export async function adminForward(
  request: Request,
  env: Env,
  channel: string,
  url: URL,
  internal: Internal,
): Promise<Response | JsonObject> {
  const wantsHistory = url.searchParams.get("history") === "1";
  const r = await internal(request, env, channel, wantsHistory ? "/admin?history=1" : "/admin");
  if (!r.ok) return r;
  const data = await r.json<JsonObject>();
  return wantsHistory ? json({ history: Array.isArray(data.history) ? data.history : [] }) : data;
}
