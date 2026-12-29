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
  const stale = ["flip these on the Rules tab", "duel sounds under", "Overlay settings"];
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
  assert.doesNotMatch(
    crSrc,
    /about:blank/,
    "unmount must remove the iframe without navigating to about:blank under default-src 'self'",
  );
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

// A page small enough for the Control room module and the mod-page modules it pulls in: an element tree with real
// parent links, attributes and text, observers that only report when the test flushes them, and a src setter that
// records every address the frame is given. The real page runs in tests/ui.ts.
const DOM_STUB = `
globalThis.__srcs = [];
class El extends EventTarget {
  constructor(tag, id) {
    super();
    const self = this;
    const names = () => new Set(self.className.split(" ").filter(Boolean));
    this.tagName = String(tag || "div").toUpperCase();
    this.className = "";
    this.hidden = false;
    this.disabled = false;
    this.tabIndex = 0;
    this.title = "";
    this.value = "";
    this.clientWidth = 0;
    this.clientHeight = 0;
    this.attrs = new Map();
    this.childNodes = [];
    this.parentNode = null;
    this.style = {};
    this.dataset = {};
    this.classList = {
      add(...list) { const s = names(); for (const c of list) s.add(c); self.className = [...s].join(" "); },
      remove(...list) { const s = names(); for (const c of list) s.delete(c); self.className = [...s].join(" "); },
      toggle(c, on) { const s = names(); const want = on === undefined ? !s.has(c) : Boolean(on); if (want) s.add(c); else s.delete(c); self.className = [...s].join(" "); return want; },
      contains(c) { return names().has(c); },
    };
    if (id) this.id = id;
  }
  get id() { return this._id || ""; }
  set id(v) { this._id = String(v); }
  get src() { return this.attrs.get("src") || ""; }
  set src(v) { this.attrs.set("src", String(v)); globalThis.__srcs.push(String(v)); }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === globalThis.__doc; }
  get textContent() { return this.childNodes.map((c) => (c instanceof El ? c.textContent : String(c))).join(""); }
  set textContent(v) { this.detachAll(); this.childNodes = [String(v)]; }
  setAttribute(name, value) {
    if (name === "class") this.className = String(value);
    else if (name === "id") this.id = String(value);
    else this.attrs.set(name, String(value));
  }
  getAttribute(name) {
    if (name === "class") return this.className || null;
    if (name === "id") return this.id || null;
    const v = this.attrs.get(name);
    return v === undefined ? null : v;
  }
  hasAttribute(name) { return this.getAttribute(name) !== null; }
  removeAttribute(name) { this.attrs.delete(name); }
  descendants() { const out = []; for (const n of this.childNodes) if (n instanceof El) { out.push(n); out.push(...n.descendants()); } return out; }
  querySelector(sel) { return this.descendants().find((e) => matches(e, sel)) || null; }
  querySelectorAll(sel) { return this.descendants().filter((e) => matches(e, sel)); }
  append(...list) { for (const n of list) adopt(this, n); }
  replaceChildren(...list) { this.detachAll(); for (const n of list) adopt(this, n); }
  detachAll() { for (const n of this.childNodes) if (n instanceof El) n.parentNode = null; this.childNodes = []; }
  remove() { const p = this.parentNode; if (p) { const i = p.childNodes.indexOf(this); if (i >= 0) p.childNodes.splice(i, 1); this.parentNode = null; } }
  contains(other) { for (let n = other; n; n = n.parentNode) if (n === this) return true; return false; }
  closest() { return null; }
  focus() { globalThis.__doc.activeElement = this; }
  blur() { if (globalThis.__doc.activeElement === this) globalThis.__doc.activeElement = null; }
  scrollIntoView() {}
  getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  postMessage() {}
}
function adopt(parent, n) {
  if (n instanceof El) { n.remove(); n.parentNode = parent; }
  parent.childNodes.push(n);
}
// The selector shapes these modules use: an id, an attribute pair, a tag name. Anything else matches nothing.
function matches(el, sel) {
  if (sel.startsWith("#")) return el.id === sel.slice(1);
  const attr = /^\\[([\\w-]+)="([^"]*)"\\]$/.exec(sel);
  if (attr) return el.getAttribute(attr[1]) === attr[2];
  return /^[a-z][a-z0-9]*$/.test(sel) ? el.tagName === sel.toUpperCase() : false;
}
// The parts admin/index.html really has that these modules reach for as they load. Any other id is simply absent,
// so a lookup of a control that a redraw left out reads as missing here too.
const PAGE_IDS = new Set([
  "#app",
  "#action-status",
  "#panel-live",
  "#panel-chat",
  "#cr-stage",
  "#cr-frame-slot",
  "#cr-hidden-cover",
  "#cr-empty-note",
  "#cr-obs-status",
  "#checklist",
  "#open-control-room",
  "#connect-chat",
  "#summary-connect",
  "#disconnect-chat",
  "#fray-copy",
  "#checkin-test-toggle",
]);
class Doc extends El {
  constructor() {
    super("div");
    this.hidden = false;
    this.visibilityState = "visible";
    this.activeElement = null;
    this.body = new El("body");
    this.body.parentNode = this;
    this.childNodes.push(this.body);
  }
  createElement(tag) { return new El(tag); }
  // Unlike querySelector, a missing id is no element at all here, as in a real page.
  getElementById(id) { return El.prototype.querySelector.call(this, "#" + id); }
  // A part the real page HTML carries still needs one element here: the modules set on it as soon as they load.
  querySelector(sel) {
    const found = super.querySelector(sel);
    if (found) return found;
    if (!PAGE_IDS.has(sel)) return null;
    const made = new El("div", sel.slice(1));
    this.body.append(made);
    return made;
  }
}
const doc = (globalThis.__doc = new Doc());
const mutations = [];
const resizes = [];
globalThis.MutationObserver = class {
  constructor(cb) { this.cb = cb; }
  observe() { mutations.push(this.cb); }
  disconnect() {}
  takeRecords() { return []; }
};
globalThis.ResizeObserver = class {
  constructor(cb) { this.cb = cb; }
  observe() { resizes.push(this.cb); }
  unobserve() {}
  disconnect() {}
};
// A browser delivers these on their own time, so a hidden attribute only reaches the page when it is flushed.
const flush = () => { for (const cb of mutations.slice()) cb([]); for (const cb of resizes.slice()) cb([]); };
const win = new EventTarget();
globalThis.window = globalThis;
globalThis.self = globalThis;
globalThis.document = doc;
globalThis.addEventListener = (type, fn, opts) => win.addEventListener(type, fn, opts);
globalThis.removeEventListener = (type, fn, opts) => win.removeEventListener(type, fn, opts);
globalThis.dispatchEvent = (e) => win.dispatchEvent(e);
globalThis.location = new URL("https://pixfray.test/admin/?channel=nesszerra");
globalThis.history = { replaceState() {} };
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
// src/ui.ts sorts children with "child instanceof Node" and the pages test elements against these.
globalThis.Node = El;
globalThis.HTMLElement = El;
globalThis.HTMLInputElement = El;
globalThis.HTMLButtonElement = El;
globalThis.HTMLIFrameElement = El;
globalThis.IntersectionObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
const tabLive = new El("button", "tab-live");
tabLive.setAttribute("role", "tab");
const tabChat = new El("button", "tab-chat");
tabChat.setAttribute("role", "tab");
doc.body.append(tabLive, tabChat);
`;

type Cycle = { gone: boolean; back: boolean; srcs: number };
type Cover = { cover: boolean; note: boolean };
type Caption = { text: string; kids: number; link: boolean; linkHref: string };
type FrameReport = {
  mount: {
    count: number;
    id: string;
    tabIndex: number;
    tabindex: string | null;
    title: string;
    src: string;
    inSlot: boolean;
    width: string;
    height: string;
    transform: string;
  };
  steps: { panelLive: Cycle; app: Cycle; docHidden: Cycle; pagehide: Cycle };
  covers: { hidden: Cover; empty: Cover; player: Cover; duel: Cover };
  obs: { zero: Caption; one: Caption; two: Caption };
  focus: { heldBefore: boolean; afterId: string; staleNode: boolean; inStatus: boolean; isNewLink: boolean };
  srcs: string[];
};

const PREVIEW_TAIL = "/overlay.html?channel=nesszerra&arena=1&preview=1";

// The Control room's own frame lifecycle, run against the stub page in a child process: the module holds its frame in
// file state and src/admin/stream.ts starts an interval, so each run needs a page of its own.
test("the live picture mounts while shown, drops while hidden and never navigates", async () => {
  const r = await runChild<FrameReport>(
    [
      DOM_STUB,
      "const { S } = await import(" + JSON.stringify(fileUrl("src/admin/state.ts")) + ");",
      "const cr = await import(" + JSON.stringify(fileUrl("src/admin/control-room.ts")) + ");",
      "S.admin = { revision: 1, configVersion: 1, overlays: 0, players: [], duels: [], events: [], config: { overlayShown: true, overlaySize: 60 } };",
      "const app = doc.querySelector('#app');",
      "const panelLive = doc.querySelector('#panel-live');",
      "const slot = doc.querySelector('#cr-frame-slot');",
      "const stage = doc.querySelector('#cr-stage');",
      "stage.clientWidth = 800;",
      "stage.clientHeight = 450;",
      "const cover = doc.querySelector('#cr-hidden-cover');",
      "const emptyNote = doc.querySelector('#cr-empty-note');",
      "const obsStatus = doc.querySelector('#cr-obs-status');",
      "const iframes = () => slot.childNodes.filter((n) => n instanceof El && n.tagName === 'IFRAME');",
      "const out = { mount: {}, steps: {}, covers: {}, obs: {}, focus: {}, srcs: [] };",
      "cr.initControlRoom();",
      "cr.renderControlRoom();",
      "const first = iframes()[0];",
      "out.mount = { count: iframes().length, id: first.id, tabIndex: first.tabIndex, tabindex: first.getAttribute('tabindex'), title: first.title, src: first.src, inSlot: slot.childNodes.indexOf(first) >= 0, width: first.style.width, height: first.style.height, transform: first.style.transform };",
      // One path in at a time, then back out: each must drop the frame and put a fresh one back. A hidden attribute
      // reaches the page only when its observer reports, while a dispatched event runs its listener at once.
      "const cycle = (name, hide, show, viaObserver) => { hide(); if (viaObserver) flush(); const gone = iframes().length === 0; show(); flush(); out.steps[name] = { gone, back: iframes().length === 1, srcs: globalThis.__srcs.length }; };",
      "cycle('panelLive', () => { panelLive.hidden = true; }, () => { panelLive.hidden = false; }, true);",
      "cycle('app', () => { app.hidden = true; }, () => { app.hidden = false; }, true);",
      "cycle('docHidden', () => { doc.hidden = true; doc.dispatchEvent(new Event('visibilitychange')); }, () => { doc.hidden = false; doc.dispatchEvent(new Event('visibilitychange')); }, true);",
      "cycle('pagehide', () => { win.dispatchEvent(new Event('pagehide')); }, () => { doc.dispatchEvent(new Event('visibilitychange')); }, false);",
      "S.admin.config.overlayShown = false;",
      "cr.renderControlRoom();",
      "out.covers.hidden = { cover: cover.hidden, note: emptyNote.hidden };",
      "S.admin.config.overlayShown = true;",
      "cr.renderControlRoom();",
      "out.covers.empty = { cover: cover.hidden, note: emptyNote.hidden };",
      "S.admin.players = [{ userId: '445610108' }];",
      "cr.renderControlRoom();",
      "out.covers.player = { cover: cover.hidden, note: emptyNote.hidden };",
      "S.admin.players = [];",
      "S.admin.duels = [{ status: 'pending' }];",
      "cr.renderControlRoom();",
      "out.covers.duel = { cover: cover.hidden, note: emptyNote.hidden };",
      "S.admin.duels = [];",
      "const caption = () => { const link = doc.querySelector('#cr-obs-setup-link'); return { text: obsStatus.textContent, kids: obsStatus.childNodes.length, link: !!link, linkHref: link ? link.getAttribute('href') : '' }; };",
      "S.admin.overlays = 0;",
      "cr.renderControlRoom();",
      "out.obs.zero = caption();",
      "S.admin.overlays = 1;",
      "cr.renderControlRoom();",
      "out.obs.one = caption();",
      "S.admin.overlays = 2;",
      "cr.renderControlRoom();",
      "out.obs.two = caption();",
      // A snapshot redraws the caption: keyboard focus has to land on the link that redraw put there.
      "S.admin.overlays = 0;",
      "cr.renderControlRoom();",
      "const link1 = doc.querySelector('#cr-obs-setup-link');",
      "link1.focus();",
      "const heldBefore = doc.activeElement === link1;",
      "cr.renderControlRoom();",
      "const after = doc.activeElement;",
      "out.focus = { heldBefore, afterId: after ? after.id : '', staleNode: after === link1, inStatus: obsStatus.contains(after), isNewLink: after === doc.querySelector('#cr-obs-setup-link') };",
      "out.srcs = globalThis.__srcs.slice();",
      "console.log(JSON.stringify(out));",
      "process.exit(0);",
    ].join("\n"),
  );

  assert.equal(r.mount.count, 1, "one picture mounts, not a second copy beside it");
  assert.equal(r.mount.inSlot, true, "the picture belongs in #cr-frame-slot");
  assert.equal(r.mount.id, "cr-frame");
  assert.equal(r.mount.tabIndex, -1, "the picture must not take keyboard focus from the mod page");
  assert.equal(r.mount.tabindex, "-1");
  assert.equal(r.mount.title, "Live stream overlay for nesszerra");
  assert.ok(r.mount.src.endsWith(PREVIEW_TAIL), "the picture is the viewer preview link: " + r.mount.src);
  assert.equal(r.mount.width, "1920px", "the frame is laid out at the OBS width, then scaled to its stage");
  assert.equal(r.mount.height, "1080px");
  assert.equal(r.mount.transform, `scale(${800 / 1920})`);

  for (const [name, step] of Object.entries(r.steps)) {
    assert.equal(step.gone, true, "hiding the " + name + " must take the picture away");
    assert.equal(step.back, true, "the picture must come back when " + name + " shows again");
  }
  assert.ok(r.srcs.length > 0, "the picture was never given an address");
  assert.equal(r.srcs.includes("about:blank"), false, "unmount must remove the frame, not navigate it");
  for (const src of r.srcs) assert.ok(src.endsWith(PREVIEW_TAIL), "only the preview address is ever set: " + src);

  assert.deepEqual(
    r.covers.hidden,
    { cover: false, note: true },
    "an overlay that is off shows the Hidden on stream cover",
  );
  assert.deepEqual(r.covers.empty, { cover: true, note: false }, "an empty arena says fighters come from chat");
  assert.equal(r.covers.player.note, true, "a fighter on stage is not an empty arena");
  assert.equal(r.covers.duel.note, true, "an open duel is not an empty arena");

  assert.match(r.obs.zero.text, /Not open in OBS/);
  assert.equal(r.obs.zero.kids, 2, "the way to the OBS step sits beside the notice");
  assert.equal(r.obs.zero.linkHref, "#chat");
  assert.match(r.obs.one.text, /OBS connected/);
  assert.equal(r.obs.one.kids, 1, "a connected overlay needs no link away");
  assert.equal(r.obs.one.link, false);
  assert.match(r.obs.two.text, /2 overlays in OBS/);
  assert.equal(r.obs.two.kids, 2);

  assert.equal(r.focus.heldBefore, true, "the stub page can hold focus on the link");
  assert.equal(r.focus.staleNode, false, "a redraw must not leave focus on the link it replaced");
  assert.equal(r.focus.afterId, "cr-obs-setup-link");
  assert.equal(r.focus.inStatus, true, "focus stays on the link the redraw put in #cr-obs-status");
  assert.equal(r.focus.isNewLink, true);
});
