// Which document each public address serves and with which policy, and the shared header and footer links on every
// page. Reads files and calls the Worker; no browser and no build output.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import site from "../site.config.js";
import worker from "../server/worker.ts";
import { PAGE_CSP, START_CSP } from "../server/security.ts";
import { opensStart } from "../server/setup-steps.ts";
import { asEnv } from "./fakes.ts";
import { ORIGIN, SECRETS, memoryAuth, namespace, req } from "./worker-fakes.ts";

const root = path.join(import.meta.dirname, "..");
const read = (file: string): string => readFileSync(path.join(root, file), "utf8");
// a CSP as its sorted directives, so the order of the directives does not matter
const directives = (csp: string): string[] =>
  csp
    .split(";")
    .map((d) => d.trim())
    .filter(Boolean)
    .sort();

// a fake asset binding that echoes the path it was asked for, so each test sees which document was chosen
const ECHO = { ASSETS: { fetch: async (r: Request) => new Response("asset " + new URL(r.url).pathname) } };
const pageEnv = () =>
  asEnv({ ...SECRETS, ...ECHO, AUTH: memoryAuth(new Map()), ROOMS: namespace(async () => Response.json({})) });

test("/, /?signed_in=1 and /index.html serve the home document with START_CSP", async () => {
  const env = pageEnv();
  for (const p of ["/", "/?signed_in=1", "/index.html"]) {
    const r = await worker.fetch(req(p), env);
    assert.equal(await r.text(), "asset /start/", p + " should serve start/index.html");
    assert.equal(r.headers.get("Content-Security-Policy"), START_CSP, p);
    assert.equal(r.headers.get("X-Frame-Options"), "DENY", p);
  }
});
test("/start/ redirects to / and keeps its query, and /start -> /start/", async () => {
  const env = pageEnv();
  for (const [p, status, to] of [
    ["/start", 301, "/start/"],
    ["/start/", 302, "/"],
    ["/start/?ref=discord", 302, "/?ref=discord"],
    ["/start/?invite=abc", 302, "/?invite=abc"],
    ["/start/index.html?ref=discord", 302, "/?ref=discord"],
  ] as const) {
    const r = await worker.fetch(req(p), env);
    assert.equal(r.status, status, p);
    assert.equal(r.headers.get("Location"), ORIGIN + to, p);
  }
});
test("/start/ with an onboarding query serves the separate document with START_CSP", async () => {
  const env = pageEnv();
  for (const p of ["/start/?confirm=1", "/start/?error=full", "/start/?switch=1"]) {
    const r = await worker.fetch(req(p), env);
    assert.equal(r.status, 200, p);
    assert.equal(await r.text(), "asset /start/onboarding/", p);
    assert.equal(r.headers.get("Content-Security-Policy"), START_CSP, p);
    assert.equal(r.headers.get("X-Frame-Options"), "DENY", p);
  }
});
test("the internal onboarding path redirects to / or /start/ and is never served directly", async () => {
  const env = pageEnv();
  for (const [p, status, to] of [
    ["/start/onboarding/", 302, "/"],
    ["/start/onboarding/?confirm=1", 302, "/start/?confirm=1"],
    ["/start/onboarding/?error=full", 302, "/start/?error=full"],
    ["/start/onboarding/?switch=1", 302, "/start/?switch=1"],
  ] as const) {
    const r = await worker.fetch(req(p), env);
    assert.equal(r.status, status, p);
    assert.equal(r.headers.get("Location"), ORIGIN + to, p);
  }
});
test("with ?channel= the fighter page keeps PAGE_CSP, and /play/ serves the example duel with PAGE_CSP", async () => {
  const env = pageEnv();
  const get = (p: string) => worker.fetch(req(p), env);
  const fighter = await get("/?channel=miolafff");
  assert.equal(await fighter.text(), "asset /", "/?channel= serves index.html");
  assert.equal(fighter.headers.get("Content-Security-Policy"), PAGE_CSP);
  const file = await get("/index.html?channel=miolafff");
  assert.equal(await file.text(), "asset /index.html", "/index.html?channel= serves index.html");
  assert.equal(file.headers.get("Content-Security-Policy"), PAGE_CSP);
  const duel = await get("/play/");
  assert.equal(await duel.text(), "asset /intro/", "/play/ serves intro/index.html");
  assert.equal(duel.headers.get("Content-Security-Policy"), PAGE_CSP);
});
test("/play, /play/?channel= and /intro/ redirect to their current addresses", async () => {
  const env = pageEnv();
  const moved = async (p: string, status: number, to: string) => {
    const r = await worker.fetch(req(p), env);
    assert.equal(r.status, status, p);
    assert.equal(r.headers.get("Location"), ORIGIN + to, p);
  };
  await moved("/play", 301, "/play/");
  await moved("/play/?channel=miolafff", 302, "/?channel=miolafff");
  await moved("/intro/", 301, "/");
});
test("sitemap.xml on production lists the home document once and omits /start/", async () => {
  const r = await worker.fetch(new Request(site.origins.production + "/sitemap.xml"), pageEnv());
  assert.equal(r.status, 200);
  const locs = [...(await r.text()).matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1] ?? "");
  const origin = site.origins.production;
  const expected = ["/", "/play/", "/changelog/", "/privacy/", "/terms/", "/stream-avatars-alternative/"].map(
    (p) => origin + p,
  );
  assert.deepEqual(locs, expected);
});
test("the sign-up counter counts a person opening /start/, never the home address", () => {
  const opened = (p: string) =>
    opensStart(new Request(ORIGIN + p, { headers: { "Sec-Fetch-Dest": "document" } }), new URL(ORIGIN + p));
  assert.equal(opened("/start/"), true, "/start/ counts");
  assert.equal(opened("/"), false, "/ does not count");
  assert.equal(opened("/index.html"), false, "/index.html does not count");
});

// public/_headers: a path line, then indented "Name: value" lines; comments start with #
function headerRules(): Map<string, Map<string, string>> {
  const rules = new Map<string, Map<string, string>>();
  let current = new Map<string, string>();
  for (const line of read("public/_headers").split("\n")) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      current = new Map();
      rules.set(line.trim(), current);
      continue;
    }
    const m = /^\s+([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (m) current.set(m[1] ?? "", m[2] ?? "");
  }
  return rules;
}
test("public/_headers gives / and /start/* START_CSP, and the other pages PAGE_CSP", () => {
  const rules = headerRules();
  const wanted: [string, string][] = [
    ["/", START_CSP],
    ["/start/*", START_CSP],
    ["/play/*", PAGE_CSP],
    ["/admin/*", PAGE_CSP],
    ["/changelog/*", PAGE_CSP],
    ["/privacy/*", PAGE_CSP],
    ["/terms/*", PAGE_CSP],
    ["/stream-avatars-alternative/*", PAGE_CSP],
  ];
  for (const [p, csp] of wanted) {
    const actual = rules.get(p)?.get("Content-Security-Policy");
    assert.ok(actual, p + " has no Content-Security-Policy in public/_headers");
    assert.deepEqual(directives(actual), directives(csp), p);
  }
});

// The ten pages that share the header and footer
const PAGES = [
  "start/index.html",
  "intro/index.html",
  "index.html",
  "admin/index.html",
  "admin/dev/index.html",
  "changelog/index.html",
  "privacy/index.html",
  "terms/index.html",
  "stream-avatars-alternative/index.html",
  "public/404.html",
];
type Link = { href: string; text: string; attrs: string };
function links(html: string): Link[] {
  return [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => ({
    attrs: m[1] ?? "",
    href: /\bhref="([^"]*)"/.exec(m[1] ?? "")?.[1] ?? "",
    text: (m[2] ?? "")
      .replace(/<[^>]*>/g, "")
      .replace(/\s+/g, " ")
      .trim(),
  }));
}
const topbar = (html: string): string => /<header class="topbar">([\s\S]*?)<\/header>/.exec(html)?.[1] ?? "";
const footer = (html: string): string => /<footer\b[^>]*>([\s\S]*?)<\/footer>/.exec(html)?.[1] ?? "";
const headerLinks = (html: string): Link[] => links(topbar(html));
const navHrefs = (html: string): string[] =>
  [...topbar(html).matchAll(/<nav\b[^>]*>([\s\S]*?)<\/nav>/g)].flatMap((m) => links(m[1] ?? "")).map((l) => l.href);
const footerLinks = (html: string): Link[] => links(footer(html));
const linked = (list: Link[], text: string, href: string): boolean =>
  list.some((l) => l.text === text && l.href === href);
const repeated = (hrefs: string[]): string[] => hrefs.filter((h, i) => hrefs.indexOf(h) !== i);
const titleOf = (html: string): string | undefined => /<title>([^<]*)<\/title>/.exec(html)?.[1];
// the attribute of the first head link or meta tag holding the marker, e.g. headAttr(html, 'rel="canonical"', "href")
function headAttr(html: string, marker: string, attr: string): string | undefined {
  const tag = [...html.matchAll(/<(?:link|meta)\b[^>]*>/g)].map((m) => m[0]).find((t) => t.includes(marker));
  return tag ? new RegExp(`\\b${attr}="([^"]*)"`).exec(tag)?.[1] : undefined;
}

test("start/index.html is the home document: PixFray title, canonical and og:url at the site root", () => {
  const html = read("start/index.html");
  const title = "PixFray: Twitch chat duels on your stream";
  assert.equal(titleOf(html), title);
  assert.equal(headAttr(html, 'property="og:title"', "content"), title);
  assert.equal(headAttr(html, 'rel="canonical"', "href"), "%SITE_ORIGIN%/", "canonical is the site root");
  assert.equal(headAttr(html, 'property="og:url"', "content"), "%SITE_ORIGIN%/", "og:url is the site root");
  const watch = links(html).filter((l) => l.attrs.includes("watch-btn") && l.attrs.includes("data-pick"));
  assert.ok(
    watch.some((l) => l.href === "/play/" && l.text === "Pick your fighter"),
    "the pick button goes to /play/",
  );
});
test("the home video loads only on press, from the media storage, with a small poster of its own", () => {
  const html = read("start/index.html");
  const video = /<video\b[^>]*>.*?<\/video>/s.exec(html)?.[0] ?? "";
  assert.match(video, / preload="none"/);
  assert.match(video, / controls /);
  assert.doesNotMatch(video, /autoplay/);
  assert.ok(video.includes('src="%SITE_MEDIA%/pixfray-one-pixel-5-web.mp4"'));
  assert.ok(video.includes('data-poster="/assets/clips/one-pixel.jpg"'));
  assert.match(html, /<noscript>.*poster="\/assets\/clips\/one-pixel\.jpg".*<\/noscript>/s);
  assert.ok(statSync(path.join(root, "public/assets/clips/one-pixel.jpg")).size < 153_600);
});
test("the public pages and the README never call PixFray free", () => {
  for (const file of ["start", "intro", "stream-avatars-alternative", "terms", "privacy"].map((p) => p + "/index.html"))
    assert.doesNotMatch(read(file), /\bfree\b/i, file);
  assert.doesNotMatch(read("README.md").replace("on the free plan", ""), /\bfree\b/i, "README.md");
});
test("every page footer links this copy's source code, as AGPL section 13 asks", () => {
  for (const file of PAGES.filter((p) => p !== "public/404.html"))
    // copied as is, so it gets no site tokens
    assert.match(
      read(file),
      /<nav aria-label="More">.*<a href="%SITE_SOURCE%" rel="noopener">Source<\/a><\/nav>/,
      file,
    );
  assert.match(read("LICENSE"), /GNU AFFERO GENERAL PUBLIC LICENSE/);
});
test("intro/index.html is /play/: its own title, canonical and og:url, the duel, the channel list and who", () => {
  const html = read("intro/index.html");
  assert.equal(titleOf(html), "PixFray: pick your stream");
  assert.equal(headAttr(html, 'rel="canonical"', "href"), "%SITE_ORIGIN%/play/");
  assert.equal(headAttr(html, 'property="og:url"', "content"), "%SITE_ORIGIN%/play/");
  assert.ok(/\bid="pick"/.test(html), "the channel picker is on /play/");
  assert.ok(/\bid="who"/.test(html), "the signed-in line is on /play/");
});
test("index.html is the fighter page only: no #pick section, and its header sends 'See a duel' to /play/", () => {
  const html = read("index.html");
  assert.ok(!/\bid="pick"/.test(html), "index.html keeps its old #pick fallback");
  assert.ok(linked(headerLinks(html), "See a duel", "/play/"), "index.html header: 'See a duel' goes to /play/");
});
test("admin/index.html's header sends 'See a duel' to /play/", () => {
  assert.ok(linked(headerLinks(read("admin/index.html")), "See a duel", "/play/"));
});
test("changelog, privacy, terms, admin/dev and the 404 header have no 'See a duel' and link the two main pages", () => {
  const others = [
    "changelog/index.html",
    "privacy/index.html",
    "terms/index.html",
    "stream-avatars-alternative/index.html",
    "admin/dev/index.html",
  ];
  for (const file of [...others, "public/404.html"]) {
    const h = headerLinks(read(file));
    assert.ok(!h.some((l) => l.text === "See a duel"), file + ": 'See a duel' sits beside Pick your fighter");
    assert.ok(linked(h, "For streamers", "/start/"), file + ": header needs For streamers to /start/");
    assert.ok(linked(h, "Pick your fighter", "/play/"), file + ": header needs Pick your fighter to /play/");
  }
});
test("start and intro headers link Pick your fighter to /play/, and intro also For streamers", () => {
  assert.ok(linked(headerLinks(read("start/index.html")), "Pick your fighter", "/play/"));
  const intro = headerLinks(read("intro/index.html"));
  assert.ok(linked(intro, "Pick your fighter", "/play/"), "intro header: Pick your fighter");
  assert.ok(linked(intro, "For streamers", "/start/"), "intro header: For streamers");
});
test("the 404 page drops 'See how a duel plays out' and keeps the one gold Pick your channel button", () => {
  const html = read("public/404.html");
  assert.ok(!html.includes("See how a duel plays out"), "404 still has 'See how a duel plays out'");
  assert.ok(linked(links(html), "Pick your channel", "/play/"), "404: Pick your channel goes to /play/");
});
test("the brand goes to / on every page", () => {
  for (const file of PAGES) {
    assert.ok(linked(headerLinks(read(file)), "PixFray", "/"), file + ": the brand must go to /");
  }
});
test("no header nav on any page links the same place twice, and every 'See a duel' opens /play/", () => {
  for (const file of PAGES) {
    assert.deepEqual(repeated(navHrefs(read(file))), [], file + ": a header nav links one place twice");
    for (const l of headerLinks(read(file))) {
      if (l.text === "See a duel") assert.equal(l.href, "/play/", file + ": 'See a duel' must open /play/");
    }
  }
});
test("every page's footer links Pick your fighter, For streamers, Changelog, Privacy and Terms, once each", () => {
  const wanted: [string, string][] = [
    ["Pick your fighter", "/play/"],
    ["For streamers", "/start/"],
    ["Changelog", "/changelog/"],
    ["Privacy", "/privacy/"],
    ["Terms", "/terms/"],
  ];
  for (const file of PAGES) {
    const f = footerLinks(read(file));
    assert.deepEqual(repeated(f.map((l) => l.href)), [], file + ": the footer links one place twice");
    assert.ok(!f.some((l) => /See a duel|Pick a channel/.test(l.text)), file + ": the footer keeps an old link name");
    for (const [text, href] of wanted) {
      assert.ok(linked(f, text, href), file + ": footer needs " + text + " to " + href);
    }
  }
});
