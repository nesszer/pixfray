import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// The Control room: the first mod-page tab (tab-live, panel-live, now labelled "Control room") shows the live
// overlay picture, an Overlay box with the overlay switches and sizes, and the moderation buttons. These tests
// describe the finished behavior. They fail until the feature lands.

const ROOT = path.join(import.meta.dirname, "..");
const read = (rel: string) => readFile(path.join(ROOT, rel), "utf8");
const fileUrl = (rel: string) => pathToFileURL(path.join(ROOT, rel)).href;

// Runs a snippet in a child process and returns the JSON it prints on its last line.
function runChild<T>(code: string): Promise<T> {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ["--import", fileUrl("tests/register.ts"), "--input-type=module", "-e", code],
      { cwd: ROOT, timeout: 20000 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(String(stderr || err.message)));
        const line = stdout.trim().split("\n").pop() ?? "";
        resolve(JSON.parse(line) as T); // as: JSON payload printed by the test child process
      },
    );
  });
}

// The HTML of the element with this id, up to its matching closing tag.
function blockOf(html: string, id: string): string {
  const open = new RegExp('<([a-zA-Z][\\w-]*)[^>]*\\bid="' + id + '"[^>]*>').exec(html);
  if (!open) return "";
  const tagRe = new RegExp("<(/?)" + (open[1] ?? "") + "\\b[^>]*>", "g");
  tagRe.lastIndex = open.index;
  let depth = 0;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html))) {
    if (m[1]) depth -= 1;
    else depth += 1;
    if (depth === 0) return html.slice(open.index, m.index + m[0].length);
  }
  return "";
}

// Stubs for the browser globals the served overlay modules touch when imported.
const AUDIO_STUB = `
globalThis.__audioContexts = 0;
const chain = () => new Proxy(function () {}, {
  get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : chain()),
  set: () => true,
  apply: () => chain(),
  construct: () => chain(),
});
globalThis.AudioContext = class { constructor() { globalThis.__audioContexts += 1; return chain(); } };
globalThis.webkitAudioContext = globalThis.AudioContext;
globalThis.window = globalThis;
globalThis.self = globalThis;
globalThis.addEventListener = () => {};
globalThis.document = {
  hidden: false,
  visibilityState: "visible",
  addEventListener() {},
  removeEventListener() {},
  querySelector: () => null,
  getElementById: () => null,
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, addEventListener() {} }),
};
`;

// Mod-page section checks: the Control room markup and the removals from the old Live tab.
const indexHtml = await read("admin/index.html");
const picksSrc = await read("src/admin/picks.ts");
const rulesSrc = await read("src/admin/rules.ts");
const panelLive = blockOf(indexHtml, "panel-live");

test("the first tab is the Control room", () => {
  assert.match(indexHtml, /id="tab-live"[^>]*>\s*Control room\s*</);
});

test("panel-live holds the stage, the Overlay box and the moderation box", () => {
  assert.ok(panelLive.length > 0, "admin/index.html has no #panel-live block");
  assert.match(panelLive, /class="[^"]*control-desk/);
  assert.match(panelLive, /id="cr-stage"/);
  assert.match(panelLive, /id="cr-frame-slot"/);
  assert.match(panelLive, /class="[^"]*cr-overlay[^"]*card/);
  assert.match(panelLive, /id="cr-size-picks"/);
  assert.match(panelLive, /id="cr-announce"/);
  assert.match(panelLive, /id="cr-obs-url"/);
  assert.match(panelLive, /id="cr-copy-link"/);
  assert.match(panelLive, /id="overlay-more"/);
  const slot = blockOf(panelLive, "cr-frame-slot");
  assert.doesNotMatch(slot, /<iframe/, "the iframe must be made by JavaScript, not written in the HTML");
});

test("the picture, the Overlay box and the moderation box come in that order", () => {
  const at = [/class="[^"]*\bcr-stagebox\b/, /class="[^"]*\bcr-overlay\b/, /class="[^"]*\bmoderation\b/].map((re) =>
    panelLive.search(re),
  );
  assert.ok(
    at.every((i) => i >= 0),
    "a box is missing: " + at.join(", "),
  );
  assert.deepEqual(
    at,
    at.toSorted((a, b) => a - b),
  );
});

test("the size radios, announce choices and the more-settings details are set up", () => {
  for (const v of ["48", "60", "96"]) assert.match(panelLive, new RegExp('value="' + v + '"'));
  for (const v of ["off", "top", "bottom"]) assert.match(panelLive, new RegExp('value="' + v + '"'));
  const more = /<details[^>]*id="overlay-more"[^>]*>/.exec(panelLive)?.[0] ?? "";
  assert.ok(more, "details#overlay-more is missing");
  assert.doesNotMatch(more, /\sopen\b/, "the more-settings details must start closed");
  const moreBlock = blockOf(panelLive, "overlay-more");
  for (const id of ["size", "cap", "preview-link", "demo"]) assert.match(moreBlock, new RegExp('id="' + id + '"'));
});

test("the old Overlay settings box and its pick-size and pick-sound rows are gone", () => {
  assert.doesNotMatch(indexHtml, /id="overlay-settings"/);
  assert.doesNotMatch(indexHtml, /Overlay settings/);
  assert.doesNotMatch(picksSrc, /pick-sound/);
  assert.doesNotMatch(blockOf(indexHtml, "picks"), /pick-size|pick-sound/);
  assert.doesNotMatch(rulesSrc, /title: "Overlay"/);
});

test("stale wording from the old tab is gone from the page and the docs", async () => {
  const stale = ["flip these on the Rules tab", "duel sounds under"];
  for (const s of stale) assert.doesNotMatch(indexHtml, new RegExp(s));
  for (const doc of ["docs/STREAMER_SETUP.md", "docs/PAGES.md", "docs/CONTRACTS.md"]) {
    const text = await read(doc);
    for (const s of stale) assert.doesNotMatch(text, new RegExp(s), doc);
  }
});

// Overlay preview sound: muted inside the mod page's own preview frame, live on the stream.
function soundProbe(query: string, inFrame: boolean): string {
  return [
    AUDIO_STUB,
    "globalThis.top = " + (inFrame ? "{}" : "globalThis") + ";",
    "globalThis.location = new URL(" + JSON.stringify("https://example.test/overlay.html" + query) + ");",
    "const stage = await import(" + JSON.stringify(fileUrl("src/served/overlay-stage.ts")) + ");",
    "await import(" + JSON.stringify(fileUrl("src/served/overlay-sync.ts")) + ");",
    "const fx = await import(" + JSON.stringify(fileUrl("src/served/overlay-fx.ts")) + ");",
    "stage.setArenaSettled(true);",
    "stage.switches.overlayShown = true;",
    "stage.switches.overlaySound = true;",
    "const muted = stage.mutedPreview;",
    "fx.playSound('hit');",
    "console.log(JSON.stringify({ muted, contexts: globalThis.__audioContexts }));",
  ].join("\n");
}

test("the preview frame inside the mod page plays no sound", async () => {
  const r = await runChild<{ muted: boolean; contexts: number }>(soundProbe("?preview=1", true));
  assert.equal(r.muted, true);
  assert.equal(r.contexts, 0);
});

test("a muted overlay URL plays no sound", async () => {
  const r = await runChild<{ muted: boolean; contexts: number }>(soundProbe("?mute=1", false));
  assert.equal(r.contexts, 0);
});

test("the OBS overlay at top level plays sound", async () => {
  const r = await runChild<{ muted: boolean; contexts: number }>(soundProbe("?channel=nesszerra", false));
  assert.equal(r.muted, false);
  assert.equal(r.contexts, 1);
});

// Admin wiring: the Control room module exists and the admin page calls it on each snapshot.
test("the Control room module is wired into the mod page", async () => {
  const cr = path.join(ROOT, "src", "admin", "control-room.ts");
  assert.ok(existsSync(cr), "src/admin/control-room.ts is missing");
  const crSrc = await readFile(cr, "utf8");
  assert.match(crSrc, /from "\.\/state\.ts"/);
  assert.match(crSrc, /overlayShown/);
  assert.match(crSrc, /overlaySize/);
  assert.match(crSrc, /cr-frame-slot/);
  assert.match(crSrc, /overlayLinks/);
  assert.match(crSrc, /\.preview\b/);
  assert.match(crSrc, /tabIndex\s*=\s*-1/);
  assert.match(crSrc, /fitStage/);
  assert.match(crSrc, /about:blank/);
  assert.match(crSrc, /visibilitychange/);
  assert.match(crSrc, /pagehide/);
  assert.match(crSrc, /MutationObserver/);
  const stateSrc = await read("src/admin/state.ts");
  assert.match(stateSrc, /renderAll|RENDER/);
  const adminSrc = await read("src/admin.ts");
  assert.match(adminSrc, /initControlRoom/);
  assert.match(adminSrc, /renderControlRoom/);
});

test("the Control room saves go through the config action with a base version", async () => {
  const arenaSrc = await read("src/admin/arena.ts");
  assert.match(arenaSrc, /action:\s*"config"/);
  assert.match(arenaSrc, /baseVersion/);
  assert.match(arenaSrc, /OVERLAY_SWITCHES/);
  assert.match(arenaSrc, /cr-announce/);
  const picksNow = await read("src/admin/picks.ts");
  assert.match(picksNow, /action:\s*"config"/);
  assert.match(picksNow, /cr-size-picks/);
  assert.match(picksNow, /cr-size-status/);
});
