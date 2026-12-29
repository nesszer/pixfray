import site from "../site.config.js";
// Security headers: the Worker adds them to every response it returns (server/worker.ts), and public/_headers repeats
// the same policies for the files assets serve without the Worker (/overlay.html and /assets/build/*); tests/security.test.ts keeps both in step.
// No inline script runs anywhere (every page loads <script type="module" src>), so script-src is 'self' (pages add Cloudflare's analytics beacon): no hashes,
// no 'unsafe-inline', no 'wasm-unsafe-eval' on pages (three.js uses WebGL only; the tap tool's WebAssembly runs in a
// worker, which gets WORKER_CSP below). Inline JSON-LD would not be executed, so it needs nothing.
export const HSTS = "max-age=31536000; includeSubDomains";
// style-src keeps 'unsafe-inline': overlay.html has an inline <style>.
// img/media blob: and data: cover canvas textures and Vite-inlined assets; connect 'self' covers fetch and the same-origin WebSocket.
const BASE = [
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'self'",
];
// Pages (/ or /start/ with the 3D arena, / with ?channel= a fighter page, /play, /admin): no framing by other sites. The mod page's preview frames /overlay.html, which is same-origin.
// Cloudflare's edge adds its Web Analytics beacon to every page; pages allow its script and report URL, the overlay doesn't
// (OBS sources would only count as visits).
export const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self' https://static.cloudflareinsights.com",
  ...BASE,
  "connect-src 'self' https://cloudflareinsights.com",
  // No page posts a form (sign-in uses links), so a form injected into a page can't post anywhere else.
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");
// / and /start/ (same document): the page policy plus Cloudflare Turnstile (the optional bot check before sign-up, server/turnstile.ts), whose
// script and frame come from challenges.cloudflare.com. frame-src keeps 'self': tests/ui.ts hosts overlays on this page.
// The same policy whether or not Turnstile is configured, so public/_headers can repeat it. Its video plays from the media bucket.
const TURNSTILE = "https://challenges.cloudflare.com";
export const START_CSP = [
  "default-src 'self'",
  "script-src 'self' https://static.cloudflareinsights.com " + TURNSTILE,
  ...BASE.map((rule) => (rule.startsWith("media-src") ? rule + " " + site.media : rule)),
  "connect-src 'self' https://cloudflareinsights.com",
  "frame-src 'self' " + TURNSTILE,
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");
// The OBS overlay: src/served/chat.ts reads Twitch chat over IRC (wss), and the page stays frameable (the mod page's
// preview embeds it).
export const OVERLAY_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  ...BASE,
  "connect-src 'self' wss://irc-ws.chat.twitch.tv",
].join("; ");
// JSON, images and plain-text replies from /api and /auth: nothing may load or run, and nothing may frame them.
export const API_CSP = "default-src 'none'; script-src 'none'; base-uri 'none'; frame-ancestors 'none'";
// The bundles under /assets/build/ (public/_headers). A dedicated worker takes its policy from its own script's
// response, not from the page, so this is the policy of the sprite workers; on scripts, styles and images a browser
// ignores it. Tap-to-select (src/tap-worker.ts) compiles MediaPipe's WebAssembly ('wasm-unsafe-eval': compiling wasm,
// not eval of strings) and fetches its model from Google's model bucket (src/tap-files.ts MODEL_URL). The pages
// themselves do neither, so PAGE_CSP stays without both. blob: lets the runtime read the checked model bytes from a
// blob: URL the worker made itself.
export const WORKER_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "connect-src 'self' blob: https://storage.googleapis.com",
  "object-src 'none'",
  "base-uri 'self'",
].join("; ");

// A copy of the response with the headers added (Worker, Durable Object and redirect responses have immutable headers).
// csp: the policy for this response, or '' for none. WebSocket upgrades pass through untouched.
export function secure(response: Response, url: URL, csp: string = ""): Response {
  if (response.status === 101 || response.webSocket) return response;
  const out = new Response(response.body, response);
  if (url.protocol === "https:") out.headers.set("Strict-Transport-Security", HSTS);
  if (csp && !out.headers.has("Content-Security-Policy")) out.headers.set("Content-Security-Policy", csp);
  return out;
}
