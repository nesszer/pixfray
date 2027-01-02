// Cache rules for the art whose file names never change: the page font, the home stills and the scene pictures.
// Each gets a day and a week served stale, so each name must keep its bytes. tests/fixtures/fixed-art.json pins the
// sha256 of every file. Reads public/_headers with the staging check's parser; starts no server, browser or build.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { headersFor, parseHeadersFile } from "../scripts/lib/staging-check.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const PUBLIC = path.join(ROOT, "public");
const FIXED_FOLDERS = ["assets/fonts", "assets/home", "assets/scene"];
const DAY_AND_WEEK = "public, max-age=86400, stale-while-revalidate=604800";
const IMMUTABLE = "public, max-age=31536000, immutable";

const rules = parseHeadersFile(readFileSync(path.join(PUBLIC, "_headers"), "utf8"));
// as: the fixture is written by hand as a flat map of site path to sha256 hex, so the shape is known.
const pinned = JSON.parse(readFileSync(path.join(import.meta.dirname, "fixtures", "fixed-art.json"), "utf8")) as Record<
  string,
  string
>;

/** Every file under a folder, at any depth, as a full path. */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

/** The site path of a file under public, such as /assets/scene/island.webp. */
const sitePath = (file: string): string => "/" + path.relative(PUBLIC, file).split(path.sep).join("/");

/** Site paths of every file on disk in the three fixed-name folders. */
function fixedPaths(): string[] {
  return FIXED_FOLDERS.flatMap((folder) => filesUnder(path.join(PUBLIC, folder)).map(sitePath)).sort();
}

const sha256 = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");

/** The Cache-Control value a path gets from public/_headers, or undefined when no rule sets one. */
const cacheControl = (site: string): string | undefined => headersFor(rules, site)["cache-control"];

test("fixed-name art: every file in fonts, home and scene is cached a day, then a week stale", () => {
  const problems: string[] = [];
  for (const site of fixedPaths()) {
    const got = cacheControl(site);
    if (got !== DAY_AND_WEEK) problems.push(`${site}: Cache-Control is ${got ?? "unset"}, want ${DAY_AND_WEEK}`);
  }
  assert.deepEqual(problems, [], "public/_headers needs a rule for these folders with the day-and-week value");
});

// The values below are public/_headers at the base commit, 10efc9100b0fb22d0dba02f332a0b9031cc6da66.
const SAMPLES: [site: string, want: string | undefined][] = [
  ["/assets/build/index-4f2a9c.js", IMMUTABLE],
  ["/assets/golem.png", DAY_AND_WEEK],
  ["/assets/thumb/golem.png", DAY_AND_WEEK],
  ["/assets/idle/golem.png", DAY_AND_WEEK],
  ["/assets/characters.json", "public, max-age=300, stale-while-revalidate=86400"],
  ["/overlay.html", "public, max-age=0, must-revalidate, no-transform"],
  ["/overlay", "public, max-age=0, must-revalidate, no-transform"],
  ["/overlay.js", undefined], // the default, max-age=0; no-transform would send it uncompressed
  ["/dashboard.css", undefined],
  ["/", undefined],
];

for (const [site, want] of SAMPLES) {
  test(`cache rules at the base commit still set the same value for ${site}`, () => {
    assert.equal(cacheControl(site), want);
  });
}

test("cache rules: at most one Cache-Control rule matches a file under public", () => {
  const cacheRules = rules.filter((rule) => "cache-control" in rule.headers);
  const problems: string[] = [];
  for (const site of filesUnder(PUBLIC).map(sitePath)) {
    const matching = cacheRules.filter((rule) => headersFor([rule], site)["cache-control"] !== undefined);
    if (matching.length > 1) problems.push(`${site} matches ${matching.map((rule) => rule.pattern).join(", ")}`);
  }
  assert.deepEqual(problems, []);
});

test("cache rules: only /assets/build/ may be immutable or cached over a day", () => {
  const sites = [...filesUnder(PUBLIC).map(sitePath), ...SAMPLES.map(([site]) => site)];
  const problems: string[] = [];
  for (const site of new Set(sites)) {
    if (site.startsWith("/assets/build/")) continue;
    const value = cacheControl(site) ?? "";
    const maxAge = Number(/max-age=(\d+)/.exec(value)?.[1] ?? 0); // a missing max-age counts as 0
    if (/immutable/.test(value) || maxAge > 86400) problems.push(`${site}: Cache-Control is ${value}`);
  }
  assert.deepEqual(problems, []);
});

test("fixed-name art: each file on disk has the bytes pinned under its name", () => {
  const onDisk = fixedPaths();
  const problems: string[] = [];
  for (const site of Object.keys(pinned).filter((site) => !onDisk.includes(site)))
    problems.push(`${site} is pinned in tests/fixtures/fixed-art.json but missing from public`);
  for (const site of onDisk) {
    if (!(site in pinned)) {
      problems.push(`${site} is not pinned in tests/fixtures/fixed-art.json; add its sha256 there`);
      continue;
    }
    if (sha256(path.join(PUBLIC, site)) !== pinned[site])
      problems.push(
        `${site} changed under the same name; browsers may show the old one for up to 8 days; give it a new file name.`,
      );
  }
  assert.deepEqual(problems, []);
});
