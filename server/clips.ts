// Video clips under /assets/clips/. The assets layer ignores Range, and iPhone Safari plays a video only from a server
// that answers byte ranges, so the Worker cuts the range itself. A clip is a few MB at most, so it fits in memory.
import type { Env } from "./env.ts";

// public/_headers doesn't reach what a Worker returns
const HEADERS = {
  "Accept-Ranges": "bytes",
  "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
};

export async function clip(request: Request, env: Env): Promise<Response> {
  const whole = new Request(request);
  whole.headers.delete("Range");
  whole.headers.delete("If-Range");
  const file = await env.ASSETS.fetch(whole);
  if (file.status !== 200 && file.status !== 304) return file;
  const headers = new Headers(file.headers);
  for (const [name, value] of Object.entries(HEADERS)) headers.set(name, value);
  const [, from = "", to = ""] = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("Range") ?? "") ?? [];
  const sameFile = [null, file.headers.get("ETag")].includes(request.headers.get("If-Range"));
  const backwards = from !== "" && to !== "" && Number(from) > Number(to);
  if (file.status === 304 || request.method !== "GET" || !(from || to) || backwards || !sameFile)
    return new Response(file.body, { status: file.status, headers });
  const bytes = await file.arrayBuffer(),
    size = bytes.byteLength;
  const start = from ? Number(from) : Math.max(0, size - Number(to));
  const end = from && to ? Math.min(Number(to), size - 1) : size - 1;
  if (start > end) {
    headers.delete("Content-Length");
    headers.set("Content-Range", "bytes */" + size);
    return new Response(null, { status: 416, headers });
  }
  headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  headers.set("Content-Length", String(end - start + 1));
  return new Response(bytes.slice(start, end + 1), { status: 206, headers });
}
