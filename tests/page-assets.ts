// After `bun run build`, in the build output: every built page (10 pages) loads its stylesheets from /assets/build/ under
// a content hash. The shared design sheet is the first stylesheet on each page, appears once, and keeps the rules of
// public/dashboard.css in the same order. The page's font preload is the font URL the sheet uses. Each page's
// own sheets keep their rules too, and the fixed-name /dashboard.css and /dev.css stay in the build.
// Starts no server or browser. Prints one PASS line per check and exits non-zero at the first failure.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const OUT = ".cloudflare/output/v0/workers/default/assets";
const SRC = "public";
const BASE = "http://pixfray.test";
const PAGES = [
  "index.html",
  "intro/index.html",
  "start/index.html",
  "start/onboarding/index.html",
  "changelog/index.html",
  "privacy/index.html",
  "terms/index.html",
  "stream-avatars-alternative/index.html",
  "admin/index.html",
  "admin/dev/index.html",
];
const HASHED_BUILD_FILE = /^\/assets\/build\/[^/]+-[A-Za-z0-9_-]{8}\.css$/;
const STRING_PART = /("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')/;
const STRING_OR_COMMENT = /("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|\/\*[\s\S]*?\*\//g;
const URL_ARG = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]+))\s*\)/g;

interface Link {
  rel: string;
  href: string;
  as: string;
}

function pass(label: string): void {
  console.log(`PASS: ${label}`);
}

function readOut(rel: string): string {
  return fs.readFileSync(path.join(OUT, rel), "utf8");
}

function linksOf(html: string): Link[] {
  const tags = html.match(/<link\b[^>]*>/g) ?? [];
  return tags.map((tag) => {
    const attr = (name: string): string => new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`).exec(tag)?.[1] ?? "";
    return { rel: attr("rel"), href: attr("href"), as: attr("as") };
  });
}

function sheetsOf(links: Link[]): Link[] {
  return links.filter((l) => l.rel.split(/\s+/).includes("stylesheet"));
}

function fontPreloadsOf(links: Link[]): Link[] {
  return links.filter((l) => l.rel.split(/\s+/).includes("preload") && l.as === "font");
}

function urlsOf(css: string): string[] {
  return [...css.matchAll(URL_ARG)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
}

function filesUnder(dir: string): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? filesUnder(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

// The design sheet is the one linked sheet whose text has the --trim: token.
function designSheetOf(page: string): string {
  const sheets = sheetsOf(linksOf(readOut(page)));
  const design = sheets.filter((l) => readOut(l.href).includes("--trim:"));
  assert.equal(design.length, 1, `${page} links exactly one design sheet (one with --trim:), found ${design.length}`);
  return design[0]?.href ?? "";
}

// Same rules, same text: comments and spare spaces go.
function normalise(css: string): string {
  const bare = css.replace(STRING_OR_COMMENT, (m: string, str?: string) => str ?? "");
  return bare
    .split(STRING_PART)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/\s+/g, " ").replace(/\s*([{};])\s*/g, "$1")))
    .join("")
    .replace(/;\}/g, "}")
    .trim();
}

// Every page: the stylesheets are /assets/build/ files with a content hash, and they and the font preload exist.
assert.ok(fs.existsSync(OUT), `${OUT} is missing: run bun run build first`);
for (const page of PAGES) {
  const links = linksOf(readOut(page));
  const sheets = sheetsOf(links);
  const fonts = fontPreloadsOf(links);
  assert.ok(sheets.length > 0, `${page} links at least one stylesheet`);
  assert.equal(fonts.length, 1, `${page} preloads exactly one font`);
  for (const l of sheets)
    assert.match(l.href, HASHED_BUILD_FILE, `${page} links ${l.href}, not a /assets/build/ file with a content hash`);
  for (const l of [...sheets, ...fonts]) {
    assert.ok(fs.existsSync(path.join(OUT, l.href)), `${page} links ${l.href}, which is not in the build`);
  }
}
pass("10 pages load their stylesheets from /assets/build/ under a content hash; the font preload exists");

// Order: the design sheet is the first stylesheet, once. The home page has its own sheet after it.
for (const page of PAGES) {
  const sheets = sheetsOf(linksOf(readOut(page)));
  const design = designSheetOf(page);
  assert.equal(sheets[0]?.href, design, `${page}: the design sheet is the first stylesheet`);
  if (page === "intro/index.html") {
    const own = sheets[1];
    assert.ok(
      own !== undefined && !readOut(own.href).includes("--trim:"),
      `${page} has its own sheet after the design sheet`,
    );
  }
}
pass("the design sheet is the first and only design sheet on every page; intro has its own sheet after it");

// Font: the preload is the woff2 URL inside the design sheet's @font-face.
const designHref = designSheetOf("index.html");
const designText = readOut(designHref);
const fontFaces = designText.match(/@font-face\s*\{[^}]*\}/g) ?? [];
const fontUrls = fontFaces.flatMap(urlsOf).filter((u) => u.endsWith(".woff2"));
assert.equal(fontUrls.length, 1, "the design sheet's @font-face names exactly one woff2 file");
const fontAbs = new URL(fontUrls[0] ?? "", new URL(designHref, BASE)).href;
for (const page of PAGES) {
  const preload = fontPreloadsOf(linksOf(readOut(page)))[0];
  assert.equal(
    new URL(preload?.href ?? "", BASE).href,
    fontAbs,
    `${page} preloads the same font URL the design sheet uses`,
  );
}
pass("the preloaded font URL is the design sheet's @font-face URL on every page");

// Pictures: every url() in a built sheet resolves to a build file, never to a /public/ path.
const builtSheets = filesUnder(path.join(OUT, "assets/build")).filter((f) => f.endsWith(".css"));
assert.ok(builtSheets.length > 0, "the build has stylesheets");
for (const file of builtSheets) {
  const sheetHref = "/" + path.relative(OUT, file).split(path.sep).join("/");
  for (const raw of urlsOf(fs.readFileSync(file, "utf8"))) {
    if (raw.startsWith("data:")) continue;
    const target = new URL(raw, new URL(sheetHref, BASE)).pathname;
    assert.ok(!target.startsWith("/public/"), `${sheetHref} url ${raw} points into /public/`);
    assert.ok(fs.existsSync(path.join(OUT, target)), `${sheetHref} url ${raw} is not in the build`);
  }
}
pass("every url() in the built sheets resolves to a file in the build");

// Same rules: the built design sheet and public/dashboard.css normalise to the same text.
const sourceCss = fs.readFileSync(path.join(SRC, "dashboard.css"), "utf8");
assert.equal(
  normalise(readOut(designHref)),
  normalise(sourceCss),
  "the built design sheet has the same rules in the same order as public/dashboard.css",
);
pass("the built design sheet has the same rules, in the same order, as public/dashboard.css");

// Each page's own sheets, after the design sheet, keep the rules of their sources in the same order.
const OWN: Record<string, string[]> = {
  "index.html": ["src/dashboard/fighter.css", "src/dashboard/practice.css"],
  "intro/index.html": ["src/intro/intro.css"],
  "start/index.html": ["src/start.css"],
  "start/onboarding/index.html": ["src/start-onboarding.css", "src/start-pact.css"],
  "stream-avatars-alternative/index.html": ["src/alternative.css"],
  "admin/index.html": ["src/admin/setup.css", "src/admin/control-room.css", "src/admin/sections.css"],
  "admin/dev/index.html": ["public/dev.css"],
};
for (const page of PAGES) {
  const built = sheetsOf(linksOf(readOut(page))).slice(1);
  const source = (OWN[page] ?? []).map((file) => normalise(fs.readFileSync(file, "utf8")));
  assert.equal(
    built.map((l) => normalise(readOut(l.href))).join(""),
    source.join(""),
    `${page}: its own sheets have the same rules in the same order as ${OWN[page]?.join(", ") ?? "none"}`,
  );
}
pass("each page's own sheets have the same rules, in the same order, as their sources");

// Size: the built design sheet is under 75 percent of public/dashboard.css.
const builtSize = fs.statSync(path.join(OUT, designHref)).size;
const sourceSize = fs.statSync(path.join(SRC, "dashboard.css")).size;
assert.ok(builtSize < sourceSize * 0.75, `built design sheet is ${builtSize} bytes, not under 75% of ${sourceSize}`);
pass(`built design sheet is ${builtSize} bytes, under 75% of the ${sourceSize}-byte source`);

// Old names: the fixed-name sheets are still in the build, byte-equal to public/.
for (const name of ["dashboard.css", "dev.css"])
  assert.equal(
    readOut(name),
    fs.readFileSync(path.join(SRC, name), "utf8"),
    `${name} is in the build, byte-equal to public/`,
  );
pass("the fixed-name sheets are still in the build, unchanged");

// The not-found page still finds its styles and font in the build.
const notFound = linksOf(fs.readFileSync(path.join(OUT, "404.html"), "utf8"));
const notFoundFiles = [...sheetsOf(notFound), ...fontPreloadsOf(notFound)];
assert.ok(sheetsOf(notFound).length > 0, "404.html links a stylesheet");
for (const l of notFoundFiles)
  assert.ok(fs.existsSync(path.join(OUT, l.href)), `404.html links ${l.href}, which is not in the build`);
pass("404.html's stylesheet and font links resolve to files in the build");
