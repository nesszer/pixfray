// The /stream-avatars-alternative/ page, checked from outside: the Worker's routes, headers, channel-domain redirect and
// sitemap, the page's HTML, copy, assets and CSS, the start page's link to it, and the wiring, docs and changelog. Reads files and calls the Worker with fakes; no browser and no build output.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import site from "../site.config.js";
import worker from "../server/worker.ts";
import { PAGE_CSP, START_CSP } from "../server/security.ts";
import { isPage } from "../server/hosts.ts";
import type { Env } from "../server/env.ts";
import { asEnv, must } from "./fakes.ts";
import { SECRETS, memoryAuth, namespace } from "./worker-fakes.ts";

const root = path.join(import.meta.dirname, "..");
const PAGE = "/stream-avatars-alternative/";
const PAGE_FILE = "stream-avatars-alternative/index.html";
const PROD = site.origins.production;
const TEST_SITE = site.origins.test;
// a channel domain for the redirect check: a reserved .test name, configured only through CHANNEL_ORIGINS
const CHANNEL_DOMAIN = "https://channel.test";

const file = (rel: string): string => path.join(root, rel);
const read = (rel: string): string => readFileSync(file(rel), "utf8");
const has = (rel: string): boolean => existsSync(file(rel));
const size = (rel: string): number => statSync(file(rel)).size;
// the visible words of a fragment of HTML, with tags, entities and spacing flattened
const plain = (html: string): string =>
  html
    .replace(/<\/?(?:a|b|code|em|i|small|span|strong|time)\b[^>]*>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#39;|&#x27;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
const first = (src: string, re: RegExp, what: string): string => {
  const m = re.exec(src);
  assert.ok(m, "missing " + what);
  return m[0];
};
type Attrs = Record<string, string>;
const attrs = (tag: string): Attrs => {
  const out: Attrs = {};
  for (const m of tag.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) out[m[1] ?? ""] = m[2] ?? "";
  return out;
};
const tags = (src: string, name: string): Attrs[] =>
  [...src.matchAll(new RegExp("<" + name + "\\b[^>]*>", "gi"))].map((m) => attrs(m[0]));

// the Worker with the bindings a page request needs; ASSETS echoes the path it was asked for
const pageEnv = (extra: object = {}): Env =>
  asEnv({
    ...SECRETS,
    PUBLIC_ORIGIN: PROD,
    ASSETS: { fetch: async (r: Request) => new Response("asset " + new URL(r.url).pathname) },
    AUTH: memoryAuth(new Map()),
    ROOMS: namespace(async () => Response.json({})),
    ...extra,
  });
const get = (url: string, env: Env = pageEnv()) => worker.fetch(new Request(url), env);

// the built-in fighter list the page's count must match
function builtInCount(): number {
  const sprites: unknown = JSON.parse(read("public/assets/characters.json"));
  assert.ok(Array.isArray(sprites), "public/assets/characters.json is a list");
  return sprites.length;
}

// every declaration block for one selector in a stylesheet, joined
function ruleBodies(css: string, selector: string): string {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const token = new RegExp("(^|[^\\w-])" + selector.replace(".", "\\.") + "(?=$|[^\\w-])");
  const out: string[] = [];
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const prelude = m[1] ?? "";
    if (prelude.split(",").some((s) => token.test(s))) out.push(m[2] ?? "");
  }
  return out.join("\n");
}

// The rows the comparison must show: [row name, PixFray, Stream Avatars]. Every fact comes from the current code and docs.
function expectedRows(n: number): string[][] {
  return [
    ["Price", "Free", "$14.99 on Steam before discounts"],
    [
      "How it runs",
      "On our servers. Paste one browser source into OBS.",
      "An app on your computer. OBS captures it, with a Spout2 (Windows) or Syphon (Mac) plugin recommended.",
    ],
    ["Platforms", "Twitch only", "Twitch, YouTube, Kick, Facebook, Trovo and others"],
    [
      "Duels",
      "!fight @viewer, then !accept. Dice rolls decide it, and live duels change both fighters' Elo.",
      "!duel with a viewer's name and a bet in loyalty points, then !accept",
    ],
    [
      "Ranking",
      "!ranks goes by duel Elo, plus a weekly crown race (resets Monday 00:00 UTC) whose winner wears a crown on stream all week.",
      "!leaderboard shows the top 10 by loyalty points",
    ],
    ["Group games", "None. Loot drops are open to all of chat.", "Boss battles, battle royale and basketball"],
    [
      "What viewers earn",
      "Upgrade points for seven stats, hats, and PixFray dollars for looks, build slots and pets (plus optional channel point rewards for style dollars).",
      "Loyalty points for avatars, colors, gear, nametags and actions",
    ],
    [
      "Custom characters",
      n +
        " built in. Viewers can turn a picture into a sprite (optional AI redraw and walk frames), and a mod approves it first.",
      "Steam Workshop packs, or your own avatars, gear, bosses and backgrounds",
    ],
    ["Scripting", "No scripting. The code is open source under the MIT license.", "Lua scripts"],
  ];
}

// ---- Worker: routes, headers, channel domains, sitemap

test("GET /stream-avatars-alternative (no slash) returns 301 to the slash address on the production origin", async () => {
  const r = await get(PROD + "/stream-avatars-alternative");
  assert.equal(r.status, 301);
  assert.equal(r.headers.get("Location"), PROD + PAGE);
});

test("GET /stream-avatars-alternative/ returns 200 with PAGE_CSP, no framing, HSTS and no X-Robots-Tag on production", async () => {
  const r = await get(PROD + PAGE);
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "asset " + PAGE);
  assert.equal(r.headers.get("Content-Security-Policy"), PAGE_CSP);
  assert.equal(r.headers.get("X-Frame-Options"), "DENY");
  assert.notEqual(r.headers.get("Strict-Transport-Security"), null, "HSTS");
  assert.equal(r.headers.get("X-Robots-Tag"), null, "production is indexable");
});

test("the test site serves the page with X-Robots-Tag: noindex, nofollow", async () => {
  const r = await get(TEST_SITE + PAGE);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("X-Robots-Tag"), "noindex, nofollow");
});

test("a channel domain sends the page to PUBLIC_ORIGIN with a 302", async () => {
  const channel = must(site.builtinChannels[0], "a built-in channel");
  const env = pageEnv({ CHANNEL_ORIGINS: JSON.stringify({ [channel]: CHANNEL_DOMAIN }) });
  const r = await get(CHANNEL_DOMAIN + PAGE, env);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("Location"), PROD + PAGE);
});

test("the production sitemap lists the page with the home, play, changelog, privacy and terms pages, and omits /start/ and the retired page", async () => {
  const r = await get(PROD + "/sitemap.xml");
  assert.equal(r.status, 200);
  const locs = [...(await r.text()).matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1] ?? "");
  for (const p of ["/", "/play/", "/changelog/", "/privacy/", "/terms/", PAGE])
    assert.ok(locs.includes(PROD + p), p + " is listed");
  assert.equal(locs.includes(PROD + "/start/"), false, "/start/ is not listed");
  assert.equal(locs.includes(PROD + "/twitch-chat-fighting-game/"), false, "the retired page is not listed");
});

test("the retired page does not redirect and is not a page", async () => {
  for (const p of ["/twitch-chat-fighting-game", "/twitch-chat-fighting-game/"]) {
    const r = await get(PROD + p);
    assert.notEqual(r.status, 301, p);
    assert.equal(r.headers.get("Location"), null, p);
    assert.equal(isPage(p), false, p);
  }
  assert.equal(isPage(PAGE), true, "the new page is a page");
});

test("baseline routes keep their status, redirect and CSP", async () => {
  const terms = await get(PROD + "/terms");
  assert.equal(terms.status, 301);
  assert.equal(terms.headers.get("Location"), PROD + "/terms/");
  const served: [string, string][] = [
    ["/", START_CSP],
    ["/start/?confirm=1", START_CSP],
    ["/start/?error=full", START_CSP],
    ["/start/?switch=1", START_CSP],
    ["/play/", PAGE_CSP],
    ["/terms/", PAGE_CSP],
  ];
  for (const [p, csp] of served) {
    const r = await get(PROD + p);
    assert.equal(r.status, 200, p);
    assert.equal(r.headers.get("Content-Security-Policy"), csp, p);
    if (p.startsWith("/start/")) assert.equal(r.headers.get("X-Frame-Options"), "DENY", p);
  }
  for (const [p, status, to] of [
    ["/start", 301, "/start/"],
    ["/start/", 302, "/"],
    ["/start/?ref=discord", 302, "/?ref=discord"],
    ["/start/?invite=abc", 302, "/?invite=abc"],
    ["/start/onboarding/", 302, "/"],
    ["/start/onboarding/?confirm=1", 302, "/start/?confirm=1"],
  ] as const) {
    const r = await get(PROD + p);
    assert.equal(r.status, status, p);
    assert.equal(r.headers.get("Location"), PROD + to, p);
  }
  for (const p of ["/start/?confirm=1", "/start/?error=full", "/start/?switch=1"]) {
    const r = await get(PROD + p);
    assert.equal(await r.text(), "asset /start/onboarding/", p);
  }
});

// ---- The page: head, header, footer, copy, clip, art, CSS

test("the document head: exact title, canonical and social tags, font preload, two stylesheets in order, no data-design", () => {
  const html = read(PAGE_FILE);
  assert.ok(html.includes("<title>A free Stream Avatars alternative for Twitch: PixFray</title>"), "title");
  const link = (rel: string) => tags(html, "link").filter((a) => a.rel === rel);
  assert.equal(link("canonical")[0]?.href, "%SITE_ORIGIN%/stream-avatars-alternative/", "canonical");
  const meta = (key: string) => tags(html, "meta").find((a) => a.property === key || a.name === key)?.content;
  assert.equal(meta("og:url"), "%SITE_ORIGIN%/stream-avatars-alternative/", "og:url");
  assert.ok(meta("og:title"), "og:title");
  assert.ok(meta("og:description"), "og:description");
  assert.equal(meta("og:image"), "%SITE_ORIGIN%/og.png", "og:image");
  assert.ok(
    link("preload").some((a) => a.href === "/assets/fonts/fraunces-latin.woff2" && a.as === "font"),
    "Fraunces preload",
  );
  assert.deepEqual(
    link("stylesheet").map((a) => a.href),
    ["/dashboard.css", "/src/alternative.css"],
    "stylesheets in order",
  );
  assert.equal(html.includes("data-design"), false, "no data-design");
});

test("the page loads no script and no canvas, so no live WebGL runs", () => {
  const html = read(PAGE_FILE);
  assert.equal(/<script[\s>]/i.test(html), false, "no <script>");
  assert.equal(/<canvas[\s>]/i.test(html), false, "no <canvas>");
});

test("the header and footer match terms/index.html, with no outdated links", () => {
  const html = read(PAGE_FILE);
  const terms = read("terms/index.html");
  const brand = (src: string) => first(src, /<a class="brand"[\s\S]*?<\/a>/, "brand link");
  const nav = (src: string) => first(src, /<nav aria-label="Pages">[\s\S]*?<\/nav>/, "header nav");
  const foot = (src: string) => first(src, /<footer class="site-foot">[\s\S]*?<\/footer>/, "footer");
  assert.equal(brand(html), brand(terms), "brand link");
  assert.equal(nav(html), nav(terms), "header nav");
  assert.equal(/<a [^>]*>\s*See a duel\s*<\/a>/.test(html), false, "no See a duel link");
  assert.equal(html.includes("Pick a channel"), false, "no Pick a channel link");
  assert.equal(
    foot(html),
    foot(terms).replace(' aria-current="page"', ""),
    "footer matches terms without aria-current",
  );
  assert.equal(foot(html).includes("aria-current"), false, "no aria-current in the footer");
});

test("the copy: about 10 minutes, the 200-channel limit, the disclosure, and no retired wording", () => {
  const html = read(PAGE_FILE);
  const text = plain(html);
  assert.ok(text.includes("about 10 minutes"), "about 10 minutes");
  assert.ok(text.includes("200 channels"), "200-channel limit");
  assert.ok(text.includes("We make PixFray"), "disclosure");
  assert.ok(text.includes("Stream Avatars"), "names the other app");
  const h1 = plain(first(html, /<h1[\s\S]*?<\/h1>/, "h1"));
  assert.ok(h1.includes("A free Stream Avatars alternative"), "headline");
  assert.equal(/under a minute/i.test(html), false, "no under a minute");
  assert.equal(html.includes("Over 190"), false, "no Over 190");
  assert.equal(html.includes("twitch-chat-fighting-game"), false, "no link to the retired page");
});

test("the comparison table: nine rows that match the current code and docs", () => {
  const html = read(PAGE_FILE);
  const table = first(html, /<table[^>]*class="[^"]*\bversus\b[^"]*"[\s\S]*?<\/table>/, "table.versus");
  const body = first(table, /<tbody[\s\S]*?<\/tbody>/, "table body");
  const rows = [...body.matchAll(/<tr[\s\S]*?<\/tr>/g)].map((row) =>
    [...(row[0] ?? "").matchAll(/<(?:th|td)[^>]*>([\s\S]*?)<\/(?:th|td)>/g)].map((c) => plain(c[1] ?? "")),
  );
  const n = builtInCount();
  assert.equal(n, 194, "the built-in fighter count in characters.json");
  assert.deepEqual(rows, expectedRows(n));
});

test("the caveat dates the sources: docs on December 26, 2026, the list price on December 29, 2026; every outside link has rel noopener", () => {
  const html = read(PAGE_FILE);
  const caveat = plain(first(html, /<p class="caveat">[\s\S]*?<\/p>/, "caveat"));
  assert.ok(caveat.includes("Stream Avatars docs checked December 26, 2026"), "docs date");
  assert.ok(
    caveat.includes("List price ($14.99 before discounts) checked December 29, 2026 via SteamSpy"),
    "price date",
  );
  const external = tags(html, "a").filter((a) => (a.href ?? "").startsWith("https://"));
  assert.ok(external.length > 0, "source links exist");
  for (const a of external) assert.ok((a.rel ?? "").split(" ").includes("noopener"), a.href);
});

test("the clip loads only on press: preload none, the poster, the mp4, and both files on disk with a small poster", () => {
  const html = read(PAGE_FILE);
  const video = attrs(first(html, /<video\b[^>]*>/, "video"));
  assert.equal(video.preload, "none");
  assert.equal(video.poster, "/assets/clips/duel.jpg");
  assert.equal("autoplay" in video, false, "no autoplay");
  assert.ok(
    tags(html, "source").some((a) => a.src === "/assets/clips/duel.mp4"),
    "source is duel.mp4",
  );
  assert.ok(has("public/assets/clips/duel.mp4"), "public/assets/clips/duel.mp4 exists");
  assert.ok(size("public/assets/clips/duel.mp4") > 0, "duel.mp4 is not empty");
  assert.ok(has("public/assets/clips/duel.jpg"), "public/assets/clips/duel.jpg exists");
  assert.ok(size("public/assets/clips/duel.jpg") < 153600, "duel.jpg is under 150 KB");
});

test("the arena scenes and the two built-in sprites exist under public/ and the page uses them", () => {
  const html = read(PAGE_FILE);
  const css = read("src/alternative.css");
  for (const s of ["start-wide-0", "start-tall-0", "start-wide-4", "start-tall-4"]) {
    assert.ok(has("public/assets/scene/" + s + ".webp"), s + " exists");
    assert.ok((html + css).includes("/assets/scene/" + s + ".webp"), s + " is used");
  }
  for (const s of ["gilded-knight", "red-samurai"]) {
    assert.ok(has("public/assets/idle/" + s + ".png"), s + " exists");
    const img = tags(html, "img").find((a) => a.src === "/assets/idle/" + s + ".png");
    assert.ok(img, s + " is shown");
    assert.equal(img["aria-hidden"], "true", s + " is decorative");
  }
  assert.match(css, /image-rendering:\s*pixelated/, "sprites and gradients render pixelated");
});

test("alternative.css defines the three pixel gradients as pixelated inline SVG", () => {
  const css = read("src/alternative.css");
  // true when a rule body paints an inline SVG, directly or through a custom property it reads
  const usesInlineSvg = (body: string): boolean => {
    if (body.includes("data:image/svg+xml")) return true;
    for (const m of body.matchAll(/var\((--[\w-]+)\)/g)) {
      const name = m[1] ?? "";
      const decl = new RegExp(name.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&") + "\\s*:([^;]+)").exec(css)?.[1] ?? "";
      if (decl.includes("data:image/svg+xml")) return true;
    }
    return false;
  };
  for (const sel of [".px-dissolve", ".px-bar", ".px-horizon"]) {
    const body = ruleBodies(css, sel);
    assert.ok(body.length > 0, sel + " is defined");
    assert.match(body, /image-rendering:\s*pixelated/, sel + " is pixelated");
    assert.ok(usesInlineSvg(body), sel + " is an inline SVG");
  }
  const html = read(PAGE_FILE);
  for (const cls of ["px-dissolve", "px-bar", "px-horizon"]) {
    const div = tags(html, "div").find((a) => (a.class ?? "").split(" ").includes(cls));
    assert.ok(div, "a div with class " + cls);
    assert.equal(div["aria-hidden"], "true", cls + " is decorative");
  }
});

test("alternative.css uses no hex colour outside the tokens in dashboard.css", () => {
  const css = read("src/alternative.css").replace(/%23/gi, "#");
  const tokens = new Set(
    (read("public/dashboard.css").match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).map((h) => h.toLowerCase()),
  );
  const stray = (css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).map((h) => h.toLowerCase()).filter((h) => !tokens.has(h));
  assert.deepEqual(stray, [], "hex colours that are not dashboard.css tokens");
});

// ---- Wiring, the start-page link, docs and the changelog fragment

test("the start page links to the comparison once, inside #setup after the steps, and keeps its setup copy", () => {
  const html = read("start/index.html");
  const setup = first(html, /<section[^>]*id="setup"[\s\S]*?<\/section>/, "section #setup");
  const at = setup.indexOf('href="/stream-avatars-alternative/"');
  assert.ok(at >= 0, "a link to the page inside #setup");
  assert.ok(at > setup.indexOf("</ol>"), "the link comes after the steps");
  assert.equal(html.split('href="/stream-avatars-alternative/"').length - 1, 1, "one link");
  assert.ok(html.includes("On your stream in about 10 minutes"), "setup copy is unchanged");
});

test("vite, Cloudflare routes and public/_headers wire the page, with the same headers as /terms/", () => {
  assert.ok(read("vite.config.ts").includes("stream-avatars-alternative/index.html"), "vite input");
  const cf = read("cloudflare.config.ts");
  assert.ok(cf.includes('"/stream-avatars-alternative"'), "cloudflare route");
  assert.ok(cf.includes('"/stream-avatars-alternative/*"'), "cloudflare wildcard route");
  const lines = read("public/_headers").split("\n");
  const block = (rule: string): string[] => {
    const i = lines.indexOf(rule);
    assert.ok(i >= 0, rule + " has a headers block");
    const out: string[] = [];
    for (let j = i + 1; j < lines.length && /^\s/.test(lines[j] ?? ""); j++) out.push(lines[j] ?? "");
    return out;
  };
  assert.deepEqual(block(PAGE + "*"), block("/terms/*"), "same headers as /terms/");
  assert.ok(
    block(PAGE + "*").some((l) => l.includes("X-Frame-Options: DENY")),
    "no framing",
  );
});

test("no wiring, doc or page file mentions the retired page or the retired wording", () => {
  const files = [
    "vite.config.ts",
    "cloudflare.config.ts",
    "public/_headers",
    "server/hosts.ts",
    "server/worker.ts",
    "docs/PAGES.md",
    "docs/CONTRACTS.md",
    "DESIGN.md",
    "start/index.html",
    PAGE_FILE,
    "src/alternative.css",
  ];
  for (const f of files) {
    const text = read(f);
    assert.equal(text.includes("twitch-chat-fighting-game"), false, f + " links the retired page");
    assert.equal(/under a minute/i.test(text), false, f + " says under a minute");
    assert.equal(text.includes("Over 190"), false, f + " says Over 190");
  }
});

test("DESIGN.md section 4 defines the pixel gradient rule", () => {
  const design = read("DESIGN.md");
  const start = design.indexOf("## 4. Visual rules");
  const end = design.indexOf("## 5. Motion");
  assert.ok(start >= 0 && end > start, "section 4 exists");
  const section = design.slice(start, end);
  assert.ok(section.includes("**Pixel gradient:**"), "the pixel gradient bullet");
});

test("docs/PAGES.md and docs/CONTRACTS.md document the page", () => {
  for (const doc of ["docs/PAGES.md", "docs/CONTRACTS.md"]) assert.ok(read(doc).includes(PAGE), doc + " names " + PAGE);
});

test("the changelog page names the page (its fragment is gone after the 0.40.0 cut)", () => {
  assert.ok(read("changelog/index.html").includes(PAGE), "names the page");
});
