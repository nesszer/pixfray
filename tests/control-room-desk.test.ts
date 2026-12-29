// The Control room on the mod page (src/admin/control-room.ts) and the save paths its controls use (src/admin/arena.ts),
// on a page of plain EventTargets with a fake server behind fetch. The real page runs in tests/ui.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { defaultConfig } from "../server/game.ts";

// Every element the page reads or writes. An element that gets an id is found by "#id" once it is added to a tree,
// as a real document would find it, so a test reads the same element the page changed.
const nodes = new Map<string, FakeElement>();

// Every address any frame is given, so a test can prove unmount takes the picture away instead of navigating it:
// the overlay page is served under default-src 'self', so a repoint (for example to about:blank) is a bug.
const srcs: string[] = [];

class FakeElement extends EventTarget {
  id = "";
  value = "";
  checked = false;
  disabled = false;
  hidden = false;
  textContent = "";
  title = "";
  tabIndex = 0;
  clientWidth = 0;
  clientHeight = 0;
  className = "";
  // the page toggles a class for a button's look; the look is not checked here
  classList = { toggle: () => false, add() {}, remove() {} };
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  attrs = new Map<string, string>();
  querySelectorAll: (selector: string) => FakeElement[] = () => [];
  get src() {
    return this.attrs.get("src") ?? "";
  }
  set src(value: string) {
    srcs.push(value);
    this.attrs.set("src", value);
  }
  querySelector(): FakeElement | null {
    return null;
  }
  setAttribute(key: string, value: string) {
    this.attrs.set(key, value);
  }
  getAttribute(key: string) {
    return this.attrs.get(key) ?? null;
  }
  focus() {}
  scrollIntoView() {}
  // h() passes text as strings: each becomes a child with only its text, as a text node would.
  append(...kids: (FakeElement | string)[]) {
    for (const kid of kids) {
      const child = typeof kid === "string" ? Object.assign(new FakeElement(), { textContent: kid }) : kid;
      child.remove();
      child.parent = this;
      this.children.push(child);
      register(child);
    }
  }
  replaceChildren(...kids: (FakeElement | string)[]) {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.append(...kids);
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
  }
}

function register(el: FakeElement) {
  const id = el.id || el.attrs.get("id");
  if (id) nodes.set("#" + id, el);
  for (const kid of el.children) register(kid);
}
function node(selector: string) {
  let found = nodes.get(selector);
  if (!found) {
    found = new FakeElement();
    nodes.set(selector, found);
  }
  return found;
}
// The text a reader would see inside an element.
const textOf = (el: FakeElement): string => el.textContent + el.children.map(textOf).join("");
function findById(root: FakeElement, id: string): FakeElement | null {
  for (const child of root.children) {
    if (child.attrs.get("id") === id) return child;
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}
// The one element in a list: the length check comes first, so the index is never out of range.
function only(list: FakeElement[]): FakeElement {
  assert.equal(list.length, 1, "exactly one element");
  return list[0] as FakeElement; // as: the assert above checks the length
}

// The browser's observers: the test fires them by hand, so each change happens at a known point.
const watchers: { target: FakeElement; notify: () => void }[] = [];
class FakeMutationObserver {
  notify: () => void;
  constructor(notify: () => void) {
    this.notify = notify;
  }
  observe(target: FakeElement) {
    watchers.push({ target, notify: this.notify });
  }
}
class FakeResizeObserver {
  observe() {}
}
function mutate(target: FakeElement) {
  for (const w of watchers) if (w.target === target) w.notify();
}

const page = Object.assign(new FakeElement(), {
  querySelector: node,
  getElementById: (id: string) => node("#" + id),
  createElement: (tag: string) => Object.assign(new FakeElement(), { tagName: tag.toUpperCase() }),
});
const win = new EventTarget();
const pageUrl = new URL("https://pixfray.test/admin/?channel=nesszerra");
const globals: Record<string, unknown> = {
  window: win,
  document: page,
  Node: FakeElement,
  HTMLElement: FakeElement,
  HTMLInputElement: FakeElement,
  MutationObserver: FakeMutationObserver,
  ResizeObserver: FakeResizeObserver,
  location: pageUrl,
  history: { replaceState() {} },
  addEventListener: (type: string, fn: EventListenerOrEventListenerObject, opts?: EventListenerOptions) =>
    win.addEventListener(type, fn, opts),
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  // the page starts timers at import; this test process must not wait on them
  setInterval: () => 0,
};
for (const [key, value] of Object.entries(globals))
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });

// The server: saves apply at once and every POST is kept for the assertions. `refuse` makes the next saves fail.
let config: Record<string, unknown> = { ...defaultConfig() },
  version = 1,
  overlays = 1,
  refuse = false;
const sent: unknown[] = [];
globalThis.fetch = async (_url, init) => {
  if (init?.method === "POST") {
    sent.push(JSON.parse(String(init.body)));
    if (refuse) return Response.json({ ok: false, error: "Try again." }, { status: 503 });
    const { payload } = JSON.parse(String(init.body));
    config = { ...config, ...payload.patch };
    version += 1;
    return Response.json({ ok: true, configVersion: version });
  }
  return Response.json({
    channel: "nesszerra",
    revision: version,
    configVersion: version,
    config,
    paused: false,
    round: 0,
    players: [],
    duels: [],
    events: [],
    history: [],
    chat: { connected: true },
    chatBot: { login: "pixfray" },
    lootOn: true,
    overlays,
  });
};
type Sent = { action: string; payload: { patch: Record<string, unknown>; baseVersion: number; note: string } };
const lastPost = () => sent.at(-1) as Sent; // as: the fake keeps only what the page POSTed, which has this shape

// Loaded by a computed path: the page modules read the browser globals above when they are imported.
type State = {
  S: { access: { owner: boolean; broadcaster: boolean } | null };
  RENDER: { all: (() => void)[] };
  load(): Promise<boolean>;
  admin(): { configVersion: number };
};
type Arena = { renderSummary(): void };
type ControlRoom = { initControlRoom(): void; renderControlRoom(): void };
type Links = (origin: string, channel: string, size: string, sourceName: string) => { preview: string };
const module = (name: string) => import("../src/admin/" + name + ".ts");
const { RENDER, load, admin, S }: State = await module("state");
const { renderSummary }: Arena = await module("arena");
const { initControlRoom, renderControlRoom }: ControlRoom = await module("control-room");
const { overlayLinks }: { overlayLinks: Links } = await import("../src/obs-link.ts");
RENDER.all = [renderSummary, renderControlRoom];
// the signed-in account is the site owner, as the summary's role line reads it
S.access = { owner: true, broadcaster: false };
// the announce radios, as the page finds them in the banner group
const banner = ["off", "top", "bottom"].map((value) =>
  Object.assign(new FakeElement(), { name: "cr-announce", value }),
);
node("#cr-announce").querySelectorAll = (selector) => banner.filter((r) => selector.includes('"' + r.name + '"'));

const app = node("#app"),
  panel = node("#panel-live"),
  slot = node("#cr-frame-slot"),
  stage = node("#cr-stage");
// a 320px stage: the picture is fitted to 640px wide, scaled to half
stage.clientWidth = 320;
stage.clientHeight = 180;
const origin = pageUrl.origin;
const expectedSrc = overlayLinks(origin, "nesszerra", "60", "PixFray overlay").preview;
// The page starts the picture once, as src/admin.ts does after the access gate.
initControlRoom();

// Loads a snapshot in which the given settings hold, as if a mod had just saved them.
async function serve(change: Record<string, unknown>) {
  config = { ...config, ...change };
  version += 1;
  assert.equal(await load(), true, "the snapshot loaded");
}
// Waits for a save to finish writing its status line.
async function settled(status: FakeElement) {
  for (let i = 0; i < 200 && status.textContent === "Saving…"; i++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.notEqual(status.textContent, "Saving…", "the save finished");
}
// A save answers with the new version and the page reloads it, so the next save must name that one.
async function refreshed(at: number) {
  for (let i = 0; i < 200 && admin().configVersion !== at; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(admin().configVersion, at, "the page takes the version the save returned");
}
const flip = (input: FakeElement) => input.dispatchEvent(new Event("change"));

test("the picture mounts while the Control room is open and the window shows, with the viewer's preview address", () => {
  const frame = only(slot.children);
  assert.equal(frame.src, expectedSrc);
  assert.equal(frame.tabIndex, -1, "the picture never takes keyboard focus");
  assert.equal(frame.getAttribute("tabindex"), "-1");
  assert.equal(frame.title, "Live stream overlay for nesszerra");
  assert.deepEqual(
    [frame.style.width, frame.style.height, frame.style.transform],
    ["1920px", "1080px", `scale(${320 / 1920})`],
    "fitted to the stage",
  );
});

test("the picture leaves with its tab and comes back when the tab is shown again", () => {
  const first = only(slot.children);
  const given = srcs.length;
  panel.hidden = true;
  mutate(panel);
  const removed = slot.children.length;
  const leftWith = srcs.length;
  panel.hidden = false;
  mutate(panel);
  const again = only(slot.children);
  assert.equal(removed, 0, "removed when the tab closes");
  assert.equal(first.parent, null, "the frame is detached, so its preview connection goes with it");
  assert.equal(leftWith, given, "leaving navigates nothing: the picture is taken away, not repointed");
  assert.notEqual(again, first, "a new frame");
  assert.equal(again.src, expectedSrc);
});

test("the picture leaves while the window is hidden and comes back when it shows again", () => {
  const first = only(slot.children);
  const given = srcs.length;
  page.hidden = true;
  page.dispatchEvent(new Event("visibilitychange"));
  const removed = slot.children.length;
  const leftWith = srcs.length;
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  assert.equal(removed, 0, "removed while hidden");
  assert.equal(first.parent, null, "the frame is detached while the window is hidden");
  assert.equal(leftWith, given, "leaving navigates nothing");
  assert.equal(only(slot.children).src, expectedSrc);
});

test("closing the window removes the picture, and a gated app holds none", () => {
  const shown = only(slot.children);
  win.dispatchEvent(new Event("pagehide"));
  assert.equal(slot.children.length, 0, "removed on pagehide");
  assert.equal(shown.parent, null);
  app.hidden = true;
  mutate(app);
  assert.equal(slot.children.length, 0, "no picture while the app is gated");
  app.hidden = false;
  mutate(app);
  assert.equal(only(slot.children).src, expectedSrc, "back once the app is open");
  assert.ok(srcs.length > 0, "the picture was given an address");
  for (const src of srcs)
    assert.ok(
      src.includes("/overlay.html?") && src.includes("preview=1"),
      "only the viewer preview address is ever set: " + src,
    );
  assert.equal(
    srcs.includes("about:blank"),
    false,
    "unmount must remove the frame, not navigate it: the overlay page is served under default-src 'self'",
  );
});

test("a fighter size another mod saves repoints the picture without mounting a second frame", async () => {
  const shown = only(slot.children);
  await serve({ overlaySize: 72 });
  assert.equal(only(slot.children), shown, "the same picture is repointed, not rebuilt");
  assert.equal(shown.src, overlayLinks(origin, "nesszerra", "72", "PixFray overlay").preview);
});

test("a hidden overlay says so over the picture, and the empty-arena line shows only while it is on", async () => {
  await serve({ overlayShown: false });
  assert.equal(node("#cr-hidden-cover").hidden, false, "Hidden on stream shows");
  assert.equal(node("#cr-empty-note").hidden, true, "no empty line while hidden");
  await serve({ overlayShown: true });
  assert.equal(node("#cr-hidden-cover").hidden, true);
  assert.equal(node("#cr-empty-note").hidden, false, "the arena is empty, so the line shows");
});

test("the OBS line names how many overlays are open, and links to the setup step only when it is needed", async () => {
  overlays = 0;
  assert.equal(await load(), true);
  let status = node("#cr-obs-status");
  assert.match(textOf(status), /Not open in OBS/);
  assert.match(textOf(status), /Open OBS setup/);
  assert.ok(findById(status, "cr-obs-setup-link"), "the link to set OBS up");

  overlays = 1;
  assert.equal(await load(), true);
  status = node("#cr-obs-status");
  assert.match(textOf(status), /OBS connected/);
  assert.equal(findById(status, "cr-obs-setup-link"), null, "no link when OBS is connected");

  overlays = 2;
  assert.equal(await load(), true);
  status = node("#cr-obs-status");
  assert.match(textOf(status), /2 overlays in OBS/);
  assert.match(textOf(status), /Check OBS setup/);
});

test("the Overlay box switches save at once with the base version, and say so", async () => {
  await serve({ overlayShown: true, overlaySound: false });
  const before = admin().configVersion;
  const shown = node("#switch-overlayShown");
  shown.checked = false;
  flip(shown);
  await settled(node("#switch-overlayShown-status"));
  assert.deepEqual(lastPost().payload.patch, { overlayShown: false });
  assert.equal(lastPost().action, "config");
  assert.equal(lastPost().payload.baseVersion, before);
  assert.match(node("#switch-overlayShown-status").textContent, /off\. Open overlays change within seconds/);

  const sound = node("#switch-overlaySound");
  await refreshed(before + 1);
  sound.checked = true;
  flip(sound);
  await settled(node("#switch-overlaySound-status"));
  assert.deepEqual(lastPost().payload.patch, { overlaySound: true });
  assert.equal(lastPost().payload.baseVersion, before + 1, "the second save names the version the reload brought");
  assert.match(node("#switch-overlaySound-status").textContent, /on\. Open overlays change within seconds/);
});

test("a switch the server refuses goes back to the saved setting", async () => {
  await serve({ overlaySound: false });
  const sound = node("#switch-overlaySound");
  refuse = true;
  sound.checked = true;
  flip(sound);
  await settled(node("#switch-overlaySound-status"));
  refuse = false;
  assert.match(node("#switch-overlaySound-status").textContent, /^Couldn't save: /);
  assert.equal(sound.checked, false, "back on the saved setting");
});

test("the Banner, the fighter size and the character limit save from the Control room", async () => {
  await serve({ announce: "off", overlaySize: 60, maxOnStream: 50 });
  const base = admin().configVersion;
  const group = node("#cr-announce");
  const top = banner[1] as FakeElement; // as: the list above has a top radio at index 1
  top.checked = true;
  const change = new Event("change");
  Object.defineProperty(change, "target", { value: top });
  group.dispatchEvent(change);
  await settled(node("#announce-status"));
  assert.deepEqual(lastPost().payload.patch, { announce: "top" });
  assert.equal(lastPost().action, "config");
  assert.equal(lastPost().payload.baseVersion, base);
  assert.match(node("#announce-status").textContent, /Overlays show announcements within seconds/);

  const size = node("#size");
  await refreshed(base + 1);
  size.value = "48";
  flip(size);
  await settled(node("#size-status"));
  assert.deepEqual(lastPost().payload.patch, { overlaySize: 48 });
  assert.equal(lastPost().payload.baseVersion, base + 1, "the slider sends the version the page holds");
  assert.match(node("#size-status").textContent, /Overlays resize to 48px within seconds/);

  const cap = node("#cap");
  await refreshed(base + 2);
  cap.value = "30";
  flip(cap);
  await settled(node("#cap-status"));
  assert.deepEqual(lastPost().payload.patch, { maxOnStream: 30 });
  assert.equal(lastPost().payload.baseVersion, base + 2);
  assert.match(node("#cap-status").textContent, /up to 30 characters within seconds/);
});

test("a change another mod saves shows up in the Control room controls", async () => {
  await serve({ overlayShown: true, announce: "off", maxOnStream: 50, overlaySize: 60, overlaySound: false });
  await serve({ overlayShown: false, announce: "bottom", maxOnStream: 40, overlaySize: 72, overlaySound: true });
  assert.equal(node("#switch-overlayShown").checked, false, "Show overlay on stream follows");
  assert.equal(node("#switch-overlaySound").checked, true, "Duel sounds follows");
  assert.equal(node("#cap").value, "40", "the character limit follows");
  assert.equal(node("#size").value, "72", "the size slider follows");
  assert.equal(node("#cr-hidden-cover").hidden, false, "the picture says hidden");
  assert.equal((banner[2] as FakeElement).checked, true, "the Banner radio follows"); // as: index 2 is the bottom radio
});
