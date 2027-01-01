// The Show overlay switch and the /o/<channel> short address, checked from outside: the shipped files, the server's
// config check, the snapshot parser and the overlay's switch state.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { OVERLAY_CSP } from "../server/security.ts";
import { createInitialState, reduceGame, defaultConfig } from "../server/game.ts";
import { DEFAULT_CONFIG } from "../server/model.ts";
import { OVERLAY_SWITCHES, type OverlaySwitch } from "../src/served/switches.ts";
import { parseArenaSnapshot } from "../src/served/parse.ts";
import { headersFor, parseHeadersFile } from "../scripts/lib/staging-check.ts";

const root = path.join(import.meta.dirname, "..") + "/";
const read = (rel: string): Promise<string> => readFile(root + rel, "utf8");
// The one switch the feature adds; looked up by key so a reorder does not break the check.
const switches: readonly OverlaySwitch[] = OVERLAY_SWITCHES;
const shownSwitch = () => switches.find((s) => s.key === "overlayShown");
const record = (v: unknown): Record<string, unknown> =>
  // as: any object can be read as a record of unknown values
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};

// Group 1: the short address and its headers.
test("/o/<channel> redirects to the overlay page with the arena on", async () => {
  const redirects = await read("public/_redirects").catch(() => "");
  assert.ok(redirects !== "", "public/_redirects is missing: the /o/:channel redirect has not been added");
  const lines = redirects.split("\n").map((l) => l.trim());
  const rule = lines.find((l) => l.startsWith("/o/:channel "));
  assert.ok(rule, "public/_redirects has no /o/:channel rule");
  assert.match(
    rule,
    /\/overlay\?channel=:channel&arena=1\s+302$/,
    "the /o/:channel rule must target /overlay?channel=:channel&arena=1 with 302",
  );
  assert.doesNotMatch(rule, /overlay\.html/, "the short address must not point at /overlay.html");
  const keyed = lines.find((l) => l.startsWith("/o/:channel/:key "));
  assert.ok(keyed, "public/_redirects has no /o/:channel/:key rule");
  assert.match(
    keyed,
    /\/overlay\?channel=:channel&arena=1&key=:key\s+302$/,
    "the /o/:channel/:key rule must carry the key to the overlay with 302",
  );
});

test("the short address is served by the Worker-first list only through static assets", async () => {
  const config = await read("cloudflare.config.ts");
  assert.doesNotMatch(config, /"\/o"|"\/o\/\*"/, "cloudflare.config.ts runWorkerFirst must not list /o");
});

test("/o/<channel> gets the overlay headers: noindex, nofollow", () => {
  const rules = parseHeadersFile(readHeadersSync());
  const headers = headersFor(rules, "/o/nesszerra");
  assert.match(
    headers["x-robots-tag"] ?? "",
    /noindex/,
    "public/_headers needs an /o/* rule with X-Robots-Tag noindex, nofollow",
  );
  assert.match(
    headers["x-robots-tag"] ?? "",
    /nofollow/,
    "public/_headers needs an /o/* rule with X-Robots-Tag noindex, nofollow",
  );
});

function readHeadersSync() {
  return readFileSync(root + "public/_headers", "utf8");
}

test("/overlay and /overlay.html keep the overlay CSP and no frame options", () => {
  const rules = parseHeadersFile(readHeadersSync());
  for (const path of ["/overlay", "/overlay.html"]) {
    const headers = headersFor(rules, path);
    assert.equal(headers["content-security-policy"], OVERLAY_CSP, path + " must keep OVERLAY_CSP");
    assert.equal(headers["x-frame-options"], undefined, path + " must not send X-Frame-Options");
    assert.match(headers["x-robots-tag"] ?? "", /noindex/, path + " must keep X-Robots-Tag noindex");
    assert.match(headers["cache-control"] ?? "", /max-age=0/, path + " must keep its cache-control");
  }
});

// Group 2: the switch, the defaults, the server check and the snapshot parser.
test("OVERLAY_SWITCHES has overlayShown with param show, force 0, on by default", () => {
  const s = shownSwitch();
  assert.ok(s, "src/served/switches.ts has no overlayShown entry: the Show overlay switch is missing");
  assert.equal(s.param, "show");
  assert.equal(s.force, "0");
  assert.equal(s.defaultOn, true);
  assert.equal(s.label, "Show overlay");
  assert.equal(s.note, "overlay");
});

test("DEFAULT_CONFIG and defaultConfig() turn overlayShown on", () => {
  assert.equal(record(DEFAULT_CONFIG).overlayShown, true, "server/model.ts DEFAULT_CONFIG needs overlayShown: true");
  assert.equal(record(defaultConfig()).overlayShown, true, "defaultConfig() needs overlayShown: true");
});

test("the server accepts a boolean overlayShown patch and rejects a non-boolean one", () => {
  const state = createInitialState("nesszerra");
  const now = 1_000_000;
  const patch = (value: unknown): unknown => {
    const event = { type: "admin", actorId: "mod", action: "config", payload: { patch: { overlayShown: value } } };
    // as: the bad values below are ones the event type does not allow
    return reduceGame(state, event as unknown as Parameters<typeof reduceGame>[1], now);
  };
  const off = JSON.stringify(patch(false));
  assert.doesNotMatch(off, /invalid_config_overlayShown/, "overlayShown: false must be accepted");
  assert.match(off, /"overlayShown":false/, "overlayShown: false must be stored in the config");
  for (const bad of ["no", 0]) {
    assert.match(
      JSON.stringify(patch(bad)),
      /invalid_config_overlayShown/,
      "overlayShown " + JSON.stringify(bad) + " must be rejected",
    );
  }
});

test("the snapshot parser accepts overlayShown as boolean or absent and rejects other values", () => {
  const base = { revision: 5, serverNow: 1, paused: false, build: "x" };
  for (const value of [false, true, undefined]) {
    const parsed = parseArenaSnapshot({ ...base, config: { maxHp: 100, overlayShown: value } });
    assert.equal(parsed.ok, true, "overlayShown " + String(value) + " must parse");
  }
  const bad = parseArenaSnapshot({ ...base, config: { maxHp: 100, overlayShown: "no" } });
  assert.equal(bad.ok, false, "a non-boolean overlayShown must fail the config check");
});

// Group 3: the overlay runtime. Browser modules load through computed imports, so the DOM stubs go first.
test("the overlay runtime treats overlayShown false as hidden", async () => {
  const name = (m: string) => import("../src/served/" + m + ".ts");
  // as: test stubs for browser globals read when overlay modules load in Node.
  const g = globalThis as Record<string, unknown>;
  g.location ??= { search: "?arena=1" };
  g.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
  g.document ??= { querySelector: () => null, createElement: () => ({ getContext: () => null }) };
  g.window ??= g;
  const sync = await name("overlay-sync");
  const stage = await name("overlay-stage");
  const config = { maxHp: 100, overlayShown: false, overlaySound: true };
  sync.acceptArenaSnapshot({ revision: 1, config, players: [], duels: [], events: [] }, { revision: 1 });
  assert.equal(stage.switches.overlayShown, false, "the overlayShown switch must be read from the snapshot config");
});

// Group 4: the mod page, the rules, the docs and the overlay link.
test("the mod page has the hidden note and its show button", async () => {
  const html = await read("admin/index.html");
  const note = html.indexOf('id="overlay-hidden-note"');
  assert.ok(note >= 0, "admin/index.html has no #overlay-hidden-note: the mod page notice is missing");
  assert.ok(html.includes('id="show-overlay-now"'), "admin/index.html has no #show-overlay-now button");
  assert.ok(html.includes('id="show-overlay-status"'), "admin/index.html has no #show-overlay-status");
  const paused = html.indexOf('id="paused-note"');
  const tabs = html.indexOf('class="tabs"');
  assert.ok(
    paused >= 0 && note > paused && note < tabs,
    "#overlay-hidden-note must sit after #paused-note and before .tabs",
  );
});

test("the dashboard css shows the hidden note only when it is not hidden", async () => {
  const css = await read("public/dashboard.css");
  assert.match(
    css,
    /#overlay-hidden-note:not\(\[hidden\]\)/,
    "public/dashboard.css needs #overlay-hidden-note:not([hidden])",
  );
});

test("the docs describe the short address, show=0 and the setting", async () => {
  for (const doc of ["docs/PAGES.md", "docs/CONTRACTS.md"]) {
    const body = await read(doc);
    assert.ok(body.includes("/o/"), doc + " must describe the /o/<channel> short address");
    assert.ok(body.includes("show=0"), doc + " must describe show=0");
  }
  const setupDoc = await read("docs/STREAMER_SETUP.md");
  assert.ok(setupDoc.includes("Show overlay"), "docs/STREAMER_SETUP.md must describe the Show overlay switch");
  assert.ok((await read("docs/CONTRACTS.md")).includes("overlayShown"), "docs/CONTRACTS.md must name overlayShown");
});
