// The pages' JSON fetch helper and its error text, apart from src/ui.ts so it needs no page (tests/edge-limit.test.ts).
import { edgeLimited } from "./served/parse.ts";

// JSON fetch that never throws: {ok, status, data}. Same-origin, so POSTs carry the Origin header the Worker requires.
export async function api(
  path: string,
  { method = "GET", body }: { method?: string; body?: unknown } = {},
  // data is any: the parsed JSON body, which callers that are still .js read per route (typed per route in TS20)
): Promise<{ ok: boolean; status: number; data: any }> {
  const init: RequestInit & { headers: Record<string, string> } = {
    method,
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let response;
  // reads retry twice when rate-limited, waiting as asked (at most 4 s)
  for (let attempt = 0; ; attempt++) {
    try {
      response = await fetch(path, init);
    } catch {
      return { ok: false, status: 0, data: { error: "Network error. Check your connection and try again." } };
    }
    if (response.status !== 429 || method !== "GET" || attempt === 2) break;
    const wait = Math.min(4, Number(response.headers.get("Retry-After")) || attempt + 1);
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
  const edge = edgeLimited(response.status, response.headers.get("Content-Type"), response.headers.get("Retry-After"));
  if (edge) return { ok: false, status: 429, data: edge };
  let data = null;
  try {
    data = await response.json();
  } catch {}
  return { ok: response.ok, status: response.status, data };
}
// r.data is any: api()'s parsed body, untyped until TS20
export const errorText = (r: { status: number; data: any }, fallback = "Request failed") =>
  (r.data && (r.data.error || r.data.reason)) ||
  (r.status === 429
    ? "Too many requests right now. Try again in a minute"
    : r.status >= 500
      ? "The server had a problem. Try again in a minute"
      : r.status
        ? fallback + " (HTTP " + r.status + ")"
        : fallback);
