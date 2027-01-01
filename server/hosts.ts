import { parseChannelOrigins } from "./parse.ts";
import type { Env } from "./env.ts";
import site from "../site.config.js";

/** The bindings these helpers read. */
type HostEnv = Pick<Env, "CHANNEL_ORIGINS" | "PUBLIC_ORIGIN">;

// Channel domains serve only the channel configured for each domain.
// CHANNEL_ORIGINS is JSON {channel: origin}. On such a domain the viewer and mod pages open that channel, and pages
// for any other channel move to PUBLIC_ORIGIN (the main site). The API, the overlay and the assets answer on every
// domain, so older OBS links keep working.
// Anything but a JSON object of URLs is no channel domains.
export function channelOrigins(env: Pick<Env, "CHANNEL_ORIGINS">): Record<string, string> {
  const origins = parseChannelOrigins(env.CHANNEL_ORIGINS || "{}");
  return origins.ok ? origins.value : {};
}
// The channel whose own domain this request came in on, or ''.
export function hostChannel(env: HostEnv, url: URL): string {
  return Object.entries(channelOrigins(env)).find(([, origin]) => origin === url.origin)?.[0] || "";
}
// Where links for a channel point: its own domain if it has one, else the main site.
export function siteOrigin(env: HostEnv, url: URL, channel: string): string {
  const origins = channelOrigins(env);
  return (Object.hasOwn(origins, channel) ? origins[channel] : "") || env.PUBLIC_ORIGIN || url.origin;
}
// Sign-in returns to the domain it started on (cookies are per domain), when that domain is one of ours.
export function authOrigin(env: HostEnv, url: URL): string {
  return hostChannel(env, url) ? url.origin : env.PUBLIC_ORIGIN || url.origin;
}
// The reading pages, served with and without a trailing slash; both need one canonical address (server/worker.ts).
const READING_PAGE = /^\/(changelog|privacy|terms|stream-avatars-alternative)(\/|$)/;
// A reading page requested without its trailing slash: "/terms" but not "/terms/index.html".
export const needsSlash = (path: string): boolean => READING_PAGE.test(path) && path.indexOf("/", 1) < 0;
// The home, picker, mod, signup and changelog pages (the paths cloudflare.config.ts sends through the Worker; /intro/ only redirects).
export const isPage = (path: string): boolean =>
  /^\/(index\.html)?$|^\/(admin|start|play)(\/|$)/.test(path) || READING_PAGE.test(path);
// Site-wide pages: they never take a ?channel=, so on a channel domain they always move to the main site.
const isSitePage = (path: string): boolean => /^\/(start|play|admin\/dev)(\/|$)/.test(path) || READING_PAGE.test(path);
// Page requests on a channel domain: other channels and the site-wide pages (/start, /play, /changelog, /privacy, /terms, /admin/dev) move to the main
// site; a page without ?channel= gets the domain's channel. 302, so a later change is not stuck in browser caches.
export function channelPageRedirect(env: HostEnv, url: URL): Response | null {
  const channel = hostChannel(env, url),
    path = url.pathname;
  if (!channel || !isPage(path)) return null;
  const asked = (url.searchParams.get("channel") || "").toLowerCase();
  if (env.PUBLIC_ORIGIN && (isSitePage(path) || (asked && asked !== channel)))
    return Response.redirect(env.PUBLIC_ORIGIN + path + url.search + url.hash, 302);
  if (!asked && !isSitePage(path)) {
    const to = new URL(url);
    to.searchParams.set("channel", channel);
    return Response.redirect(to.href, 302);
  }
  return null;
}

// The onboarding document: /start/ with ?confirm=, ?error= or ?switch= is a separate page (start/onboarding/index.html)
// so the home page never flashes behind it. Bare /start/ and /start/index.html redirect to / (counting the open first).
const ONBOARDING_QUERY = ["confirm", "error", "switch"];
export const isStartPage = (path: string): boolean => /^\/start\/(index\.html)?$/.test(path);
export const hasOnboardingQuery = (url: URL): boolean => ONBOARDING_QUERY.some((k) => url.searchParams.has(k));
export function startRedirect(url: URL): string | null {
  if (isStartPage(url.pathname) && !hasOnboardingQuery(url)) return url.origin + "/" + url.search;
  if (/^\/start\/onboarding(\/|$)/.test(url.pathname))
    return url.origin + (hasOnboardingQuery(url) ? "/start/" : "/") + url.search;
  return null;
}
export function pageDocument(path: string, channel: string | null): string {
  if (/^\/(index\.html)?$/.test(path) && !channel) return "/start/";
  if (isStartPage(path)) return "/start/onboarding/";
  return path === "/play/" ? "/intro/" : "";
}

// Where sign-in returns: a page on this site (the one the sign-in started on, with its ?channel= and #tab), never
// another site, /auth/ or /api/.
export function safeNext(v: unknown): string {
  if (typeof v !== "string" || v.length > 500 || !/^\/(?![/\\])/.test(v) || /[\u0000-\u001f\\]/.test(v)) return "/";
  const u = new URL(v, "https://next.invalid");
  // "/x/..//evil.example" normalises to "//evil.example", which a browser reads as another site.
  if (/^\/[/\\]/.test(u.pathname)) return "/";
  return u.origin === "https://next.invalid" && !/^\/(auth|api)(\/|$)/.test(u.pathname)
    ? u.pathname + u.search + u.hash
    : "/";
}

// robots.txt and sitemap.xml follow the host: the production site lists its public pages, and the test site stays out of search.
const PUBLIC_PAGES = ["/", "/play/", "/changelog/", "/privacy/", "/terms/", "/stream-avatars-alternative/"];
export function seoFile(url: URL, path: string): Response {
  const text = (body: string, type: string) =>
    new Response(body, {
      headers: { "Content-Type": type + "; charset=utf-8", "Cache-Control": "public, max-age=3600" },
    });
  const main = url.origin === site.origins.production;
  if (path === "/sitemap.xml") {
    if (!main) return new Response("Not found", { status: 404 });
    const urls = PUBLIC_PAGES.map((p) => `  <url><loc>${url.origin}${p}</loc></url>\n`).join("");
    const xmlns = "http://www.sitemaps.org/schemas/sitemap/0.9";
    return text(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="${xmlns}">\n${urls}</urlset>\n`,
      "application/xml",
    );
  }
  if (url.origin === site.origins.test || /^(staging|test)\./.test(url.hostname))
    return text("User-agent: *\nDisallow: /\n", "text/plain");
  const sitemap = main ? `\nSitemap: ${url.origin}/sitemap.xml\n` : "";
  return text(`User-agent: *\nDisallow: /api/\nDisallow: /auth/\n${sitemap}`, "text/plain");
}
