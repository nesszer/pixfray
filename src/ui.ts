// Shared helpers for the pages. ?channel=<login> picks the channel, else the configured default.
import site from "../site.config.js";
import { channelParam } from "./channel-param.ts";
import { opaqueBox } from "./served/pixels.ts";
import { petSpotLayout, resolvePetSpots, type PetSpotPlacement } from "./served/pet-spots.ts";
import { api, errorText } from "./api.ts";
import { webHref } from "./safe-href.ts";
import type { Frame } from "./served/pixels.ts";
import { bodyLookKey, petLookKey } from "./look-key.ts";
// The pages' HTML names the default channel (%SITE_CHANNEL%, vite.config.ts); applyChannel swaps it for the current one.
const TEMPLATE_CHANNEL = site.defaultChannel;
const raw = new URLSearchParams(location.search).get("channel");
const asked = channelParam(raw);
export const CHANNEL_PICKED = asked !== "";
// A link that carried trailing punctuation from chat: show the clean address, so sharing or signing in keeps it.
if (CHANNEL_PICKED && raw !== asked) {
  const u = new URL(location.href);
  u.searchParams.set("channel", asked);
  history.replaceState(history.state, "", u.pathname + u.search + u.hash);
}
export const CHANNEL = CHANNEL_PICKED ? asked : site.defaultChannel;
// A same-site link that keeps the current channel. Links always name it, since the viewer page without one is the /play/ picker.
export const withChannel = (path: string) => path + (path.includes("?") ? "&" : "?") + "channel=" + CHANNEL;
// This page's address without the one-time flags sign-in adds: where signing in or out comes back to.
function here() {
  const u = new URL(location.href);
  for (const k of ["signed_in", "mods", "bot"]) u.searchParams.delete(k);
  return u.pathname + u.search + u.hash;
}
// Twitch sign-in that comes back to this page, its channel and its tab.
export const loginHref = () =>
  "/auth/login?" + new URLSearchParams({ ...(CHANNEL_PICKED ? { channel: CHANNEL } : {}), next: here() });
// Sign-in links (data-login) take the tab that is open when they're clicked, not the one open when they were drawn.
document.addEventListener(
  "click",
  (e) => {
    // the target of a click is an element; closest?. still skips anything else
    const a = (e.target as Element).closest?.<HTMLAnchorElement>("a[data-login]");
    if (a) a.href = loginHref();
  },
  true,
);
// Phones scroll the header links sideways; the current page's link starts in view.
{
  const nav = document.querySelector(".topbar nav"),
    cur = nav?.querySelector("[aria-current]");
  if (nav && cur && nav.scrollWidth > nav.clientWidth)
    nav.scrollLeft = Math.max(0, cur.getBoundingClientRect().right - nav.getBoundingClientRect().right + 28);
}
export function applyChannel() {
  for (const a of document.querySelectorAll("a[data-keep-channel]"))
    a.setAttribute("href", withChannel(a.getAttribute("href") as string)); // the page HTML gives each of these links an href
  for (const a of document.querySelectorAll("a[data-login]")) a.setAttribute("href", loginHref());
  if (CHANNEL === TEMPLATE_CHANNEL) return;
  document.title = document.title.replaceAll(TEMPLATE_CHANNEL, CHANNEL);
  for (const el of document.querySelectorAll("[data-channel]")) {
    if (el instanceof HTMLInputElement) el.value = CHANNEL;
    else if (el instanceof HTMLMetaElement) el.content = el.content.replaceAll(TEMPLATE_CHANNEL, CHANNEL);
    else el.textContent = (el.textContent as string).replaceAll(TEMPLATE_CHANNEL, CHANNEL); // an element's textContent is never null
  }
}
export const DEFAULT_COLOR = "#a78bfa";
// api() and errorText live in src/api.ts, which needs no page, so unit tests load it; the pages import them from here.
export { api, errorText };

// A link to an address the server sent. Anything that isn't a web address shows as plain text.
export const webLink = (url: unknown, label: string): HTMLElement => {
  const href = webHref(url, location.origin);
  return href ? h("a", { href, target: "_blank", rel: "noopener" }, label) : h("span", {}, label);
};

// Tiny DOM builder. Strings become text nodes, so user-supplied names are never parsed as HTML.
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, unknown> = {},
  ...children: unknown[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value as string; // callers pass the class list as a string
    else if (key === "style" && typeof value === "object")
      for (const [p, v] of Object.entries(value)) node.style.setProperty(p, v as string); // style values are strings
    else if (key.startsWith("on") && typeof value === "function")
      node.addEventListener(key.slice(2), value as EventListener); // on* attrs are event handlers
    else if (key in node && typeof value !== "string") (node as unknown as Record<string, unknown>)[key] = value; // key in node: a property this element has (own or inherited, like value or checked)
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat(Infinity))
    if (child !== null && child !== undefined && child !== false)
      node.append(child instanceof Node ? child : String(child));
  return node;
}
// The element at selector, typed as the caller's page HTML holds it (T includes null where it may be missing).
export const $ = <T extends Element | null = HTMLElement>(selector: string, root: ParentNode = document) =>
  root.querySelector(selector) as T; // as T: the caller names the element type, as above
export function setStatus(node: Element, message: string | null | undefined, kind = "") {
  node.textContent = message || "";
  node.className = "status" + (kind ? " " + kind : "");
}
// Calls fn with the element itself on each event, so handlers need no currentTarget cast.
export function on<T extends HTMLElement = HTMLButtonElement>(
  selector: string,
  fn: (el: T) => unknown,
  type = "click",
) {
  const el = $<T>(selector);
  el.addEventListener(type, () => fn(el));
}
// The tab that arrow keys, Home and End move to from tabs[i], wrapping around; undefined for any other key.
export function tabKey<T>(tabs: T[], i: number, key: string) {
  // as: any other key reads as undefined
  const next = ({ ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 } as Record<string, number>)[key];
  return next === undefined ? undefined : tabs[(next + tabs.length) % tabs.length];
}
// A form's submit handler, without the page reload.
export function onSubmit(selector: string, fn: () => unknown) {
  $<HTMLFormElement>(selector).addEventListener("submit", (e) => {
    e.preventDefault();
    fn();
  });
}
// Keeps control disabled while work runs.
export async function busy<T>(control: { disabled: boolean }, work: () => Promise<T>) {
  control.disabled = true;
  try {
    return await work();
  } finally {
    control.disabled = false;
  }
}
// A small button; onClick gets the button itself.
export function button(label: string, onClick: (b: HTMLButtonElement) => unknown, attrs: Record<string, unknown> = {}) {
  const b = h("button", { class: "btn btn-small", type: "button", ...attrs }, label);
  b.addEventListener("click", () => onClick(b));
  return b;
}
// A table row; cells at the `num` indexes hold right-aligned numbers.
export const row = (cells: unknown[], num: number[] = [], tag: "td" | "th" = "td") =>
  h(
    "tr",
    {},
    cells.map((c, i) => h(tag, num.includes(i) ? { class: "num" } : {}, c)),
  );
export const emptyRow = (cols: number, text: string) => h("tr", {}, h("td", { colspan: cols, class: "muted" }, text));
// .table-wrap > table.data; an empty heading names the actions column for screen readers only.
export const dataTable = (head: string[], rows: unknown[][], num: number[] = []) => {
  const labels = head.map((t) => t || h("span", { class: "sr-only" }, "Actions"));
  const thead = h("thead", {}, row(labels, num, "th"));
  return h(
    "div",
    { class: "table-wrap" },
    h(
      "table",
      { class: "data" },
      thead,
      h(
        "tbody",
        {},
        rows.map((r) => row(r, num)),
      ),
    ),
  );
};

export const seconds = (ms: number) => {
  const s = ms / 1000;
  return (Number.isInteger(s) ? s : s.toFixed(2).replace(/0+$/, "")) + " s";
};
export function timeAgo(ms: number | null | undefined) {
  if (!ms) return "never";
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 5) return "just now";
  if (s < 60) return s + " s ago";
  if (s < 3600) return Math.round(s / 60) + " min ago";
  if (s < 86400) return Math.round(s / 3600) + " h ago";
  return new Date(ms).toLocaleDateString();
}
export const dateTime = (ms: number | null | undefined) =>
  ms ? new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "";

// Fills the signed-in area of the top bar on both pages. onSignOutEverywhere adds a "Sign out everywhere" button.
export function renderWho(
  container: Element,
  session: { user?: { login: string; displayName?: string } | null; configured?: boolean } | null | undefined,
  onSignOut: () => void,
  onSignOutEverywhere?: () => void,
) {
  container.replaceChildren();
  if (session?.user) {
    container.append(
      h("span", {}, "Signed in as ", h("strong", {}, session.user.displayName || session.user.login)),
      h("button", { class: "btn btn-small", type: "button", onclick: onSignOut }, "Sign out"),
    );
    if (onSignOutEverywhere)
      container.append(
        h("button", { class: "btn btn-small", type: "button", onclick: onSignOutEverywhere }, "Sign out everywhere"),
      );
  } else if (session && session.configured === false) {
    container.append(h("span", {}, "Twitch sign-in isn't set up on this server yet"));
  } else {
    container.append(h("a", { class: "btn", href: loginHref(), "data-login": "" }, "Sign in with Twitch"));
  }
}
// Signing out stays on this page and channel; both are click handlers, so neither takes an argument.
export const signOut = () => leave("/auth/logout");
// Ends every session of this account on every device and browser, this one included.
export const signOutEverywhere = () => leave("/auth/logout-everywhere");
async function leave(path: string) {
  await api(path, { method: "POST" });
  const to = here();
  if (to === location.pathname + location.search + location.hash) location.reload();
  else location.replace(to);
}

// ---------- sprite previews ----------
// One animation loop drives every animated canvas; thumbnails are stills unless hovered, focused or selected.
// A catalog character as the API sends it (the fields drawn here).
type Entry = {
  id: string;
  url: string;
  frames?: Frame[];
  animations?: Record<string, Frame[] | undefined>;
  fps?: number;
  head?: unknown;
};
type Pet = { id?: string; tier?: unknown; url?: string };
// cosmetics.js ids.
type Looks = Partial<Record<"recolor" | "accessory" | "petColor" | "trail" | "winEffect" | "title" | "taunt", string>>;
type Sprite = {
  canvas: HTMLCanvasElement;
  entry: Entry | null | undefined;
  anim: string;
  active: () => boolean;
  hat: string;
  looks: Looks;
  drawn: string;
};
const images = new Map<string, HTMLImageElement>();
const failedPictures = new Set<string>();
const sprites = new Set<Sprite>();
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const redraws = new Map<() => void, Element>(); // stills and stages that redraw once a module or image arrives: draw -> its canvas
const redrawAll = () => {
  for (const s of sprites) s.drawn = "";
  start();
  for (const d of redraws.keys()) d();
};
// Lists rebuild their canvases on every render; old ones are dropped once the new list is in the page.
let sweep: ReturnType<typeof setTimeout> | undefined; // undefined means no sweep is pending
// Calls draw whenever a drawing module (hats, pets, cosmetics) or a watched image arrives.
export function onLooksReady(canvas: Element, draw: () => void) {
  redraws.set(draw, canvas);
  if (!sweep)
    sweep = setTimeout(() => {
      sweep = undefined;
      for (const [d, c] of redraws) if (!c.isConnected) redraws.delete(d);
    }, 1000);
}
reducedMotion.addEventListener("change", redrawAll);
function image(url: string) {
  if (!images.has(url)) {
    const img = new Image();
    img.decoding = "async";
    img.addEventListener("load", start);
    img.addEventListener("error", () => {
      failedPictures.add(url);
      start();
    });
    img.src = url;
    images.set(url, img);
  }
  return images.get(url)!; // set just above when it was missing
}
const loaded = (url: string | undefined) => {
  const img = url ? image(url) : null;
  return img?.complete && img.naturalWidth ? img : null;
};
const ready = (url: string | undefined) => {
  const img = url ? images.get(url) : undefined;
  return img?.complete && img.naturalWidth ? img : null;
};
// A built-in character's still picture (public/assets/idle/<id>.png); uploads have none, nor failed ones.
const idleUrl = (url: string | undefined) => {
  const id = /^\/assets\/([^/]+)\.png$/.exec(url || "")?.[1];
  const pic = id ? `/assets/idle/${id}.png` : undefined;
  return pic && !failedPictures.has(pic) ? pic : undefined;
};
const stillUrl = (url: string | undefined) => idleUrl(url) ?? url;
// A 2D context, cleared unless the caller paints the rest of the canvas itself; as: a 2D canvas always has one.
const paint = (canvas: HTMLCanvasElement, clear = true) => {
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  if (clear) ctx.clearRect(0, 0, canvas.width, canvas.height);
  return ctx;
};
const framesFor = (entry: Entry | null | undefined, anim: string) => {
  const a: Record<string, Frame[] | undefined> = entry?.animations || {};
  const list = a[anim] || (anim === "walk" ? undefined : a.idle) || entry?.frames;
  return Array.isArray(list) && list.length ? list : [];
};
// any: hats, pets and cosmetics load at runtime from their URLs (vite.config.ts), so no types reach here
let hats: any = null,
  pets: any = null,
  cosmetics: any = null;
// a full URL, so Vite leaves the import alone; m is any for the reason above
const served = (name: string, keep: (m: any) => void) =>
  import(/* @vite-ignore */ new URL("/" + name + ".js", location.href).href).then(
    (m) => {
      keep(m);
      redrawAll();
    },
    () => null,
  );
served("hats", (m) => (hats = m));
served("pets", (m) => (pets = m));
served("cosmetics", (m) => (cosmetics = m));
const tint = (id: string | undefined) => cosmetics?.recolorFilter(id) || "none";
function drawPet(ctx: CanvasRenderingContext2D, pet: Pet, color: string | undefined, at: number[], opts: object) {
  const arg = pet.url ? { image: image(pet.url) } : pet.id || "";
  pets.drawPet(ctx, arg, ...at, { tier: pet.tier, ...opts, tint: tint(color) });
}
const room = (hat: string, looks: Looks) => ((hat && hats) || (looks.accessory && cosmetics) ? 0.8 : 1);
// A pet pack: the pets a fighter brings, in slot order, lead first (at most 3 of them, on their chosen spots).
type Pack = (Pet | null | undefined)[];
const PET_CANVAS = { w: 160, h: 128, baseY: 126, frameH: 64 };
// The pets a look brings, in slot order: the pack when one is given, else the single lead.
const petPack = (pets: Pack | null | undefined, pet: Pet | null | undefined): Pet[] =>
  (pets ?? [pet]).filter((p): p is Pet => Boolean(p?.id)).slice(0, 3);
// src/served/pets.ts lifts a legendary the same way; the built-in flyers are legendary, so the tier is enough here.
const petHovers = (pet: Pet) => String(pet.tier) === "legendary";
export function addPet(canvas: HTMLCanvasElement, pet: Pet | null | undefined, { color }: { color: string }) {
  const draw = () => {
    const ctx = paint(canvas);
    if (pets && pet?.id)
      drawPet(ctx, pet, color, [canvas.width / 2, canvas.height - 2, canvas.height * 0.62], { still: true });
  };
  onLooksReady(canvas, draw);
  if (pet?.url) image(pet.url).addEventListener("load", draw, { once: true });
  draw();
}
const SAMPLE_PHASE: Record<string, number> = {
  fireworks: 0.42,
  banner: 0.5,
  balloons: 0.3,
  lightning: 0.1,
  coinshower: 0.32,
  chest: 0.32,
};
export function addCosmeticSample(canvas: HTMLCanvasElement, kind: string, id: string) {
  const draw = () => {
    const ctx = paint(canvas);
    const { width: w, height: hgt } = canvas;
    const phase = SAMPLE_PHASE[id] ?? 0.12;
    if (!cosmetics || !id) return;
    if (kind === "trail") cosmetics.drawTrailSample(ctx, id, w * 0.78, hgt * 0.78, hgt * 0.9);
    else if (kind === "effect") cosmetics.drawWinEffect(ctx, id, w / 2, hgt * 1.25, hgt * 0.42, phase, 7);
  };
  onLooksReady(canvas, draw);
  draw();
}
function drawFrame(
  canvas: HTMLCanvasElement,
  entry: Entry | null | undefined,
  wanted: Frame | undefined,
  hat: string,
  looks: Looks,
  at?: { height: number; cx: number; baseY: number },
  clear = true,
) {
  const ctx = paint(canvas, clear),
    url = entry?.url,
    // A built-in character draws its idle picture until the sheet is loaded; only a moving sprite requests the sheet (tick).
    sheet = idleUrl(url) ? ready(url) : loaded(url),
    still = sheet ? null : loaded(idleUrl(url)),
    img = sheet || still,
    // The idle picture is exactly the idle still, so it is drawn whole.
    frame = still ? { x: 0, y: 0, w: still.naturalWidth, h: still.naturalHeight } : wanted;
  if (!entry || !frame || !img) return false;
  const scale = at ? at.height / frame.h : Math.min(canvas.width / frame.w, canvas.height / frame.h);
  const w = Math.round(frame.w * scale),
    h2 = Math.round(frame.h * scale);
  ctx.imageSmoothingEnabled = false;
  const dw = Math.round(w * room(hat, looks)),
    dh = Math.round(h2 * room(hat, looks)),
    dx = at ? Math.round(at.cx - dw / 2) : Math.round((canvas.width - dw) / 2),
    dy = at ? Math.round(at.baseY - dh) : canvas.height - dh;
  drawFighter(ctx, entry, img, frame, [dx, dy, dw, dh], hat, looks, 0, false);
  return true;
}
// The fighter in box [x, y, w, h]: accessory back layer, the recolored body, the hat, then the accessory's front.
function drawFighter(
  ctx: CanvasRenderingContext2D,
  entry: Entry,
  img: HTMLImageElement,
  frame: Frame,
  box: readonly [number, number, number, number],
  hat: string,
  looks: Looks,
  t: number,
  moving: boolean,
) {
  const head = hats?.steadyHead?.(entry, img, frame) ?? entry.head;
  const look = { headHint: head, t, moving };
  if (looks.accessory && cosmetics)
    cosmetics.drawAccessory(ctx, looks.accessory, img, frame, ...box, { ...look, layer: "back" });
  ctx.save();
  ctx.filter = tint(looks.recolor); // the recolor tints the body only
  ctx.drawImage(img, frame.x, frame.y, frame.w, frame.h, ...box);
  ctx.restore();
  if (hat && hats) hats.drawHat(ctx, hat, img, frame, ...box, head);
  if (looks.accessory && cosmetics) cosmetics.drawAccessory(ctx, looks.accessory, img, frame, ...box, look);
}
// A still idle fighter; `at` places it by height, centre x and feet y on a shared canvas (the pet-spot chooser).
export function drawMiniFighter(
  canvas: HTMLCanvasElement,
  entry: Entry | null | undefined,
  hat = "",
  lk: Looks = {},
  at?: { height: number; cx: number; baseY: number },
  clear = true,
) {
  return drawFrame(canvas, entry, framesFor(entry, "idle")[0], hat, lk, at, clear);
}
// Lazy sprites wait until their canvas is within 200px of the screen; only then are they loaded.
let near: IntersectionObserver | null = null;
const waiting = new WeakMap<Element, () => void>(); // weak, so a tile dropped unseen can be freed
function whenNear(canvas: HTMLCanvasElement, wake: () => void) {
  near ??= new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        const go = waiting.get(en.target);
        near?.unobserve(en.target);
        waiting.delete(en.target);
        go?.();
      }
    },
    { rootMargin: "200px" },
  );
  waiting.set(canvas, wake);
  near.observe(canvas);
}
// The returned handle changes the character; with lazy, the sprite waits until its canvas nears the screen.
export function addSprite(
  canvas: HTMLCanvasElement,
  entry: Entry | null | undefined,
  {
    anim = "walk",
    active = () => true,
    hat = "",
    looks = {},
    lazy = false,
  }: { anim?: string; active?: () => boolean; hat?: string; looks?: Looks; lazy?: boolean } = {},
) {
  const s: Sprite = { canvas, entry, anim, active, hat, looks, drawn: "" };
  let admitted = false;
  // redraws now, and again once the picture at url has loaded
  const redraw = (url?: string) => {
    s.drawn = "";
    if (!admitted) return;
    if (url) image(url).addEventListener("load", () => redraw(), { once: true });
    start();
  };
  const admit = () => {
    admitted = true;
    sprites.add(s);
    redraw(stillUrl(s.entry?.url));
  };
  if (lazy) whenNear(canvas, admit);
  else admit();
  return {
    set(next: Entry | null | undefined) {
      s.entry = next;
      redraw(stillUrl(next?.url));
    },
  };
}
let running = false;
function start() {
  if (!running) {
    running = true;
    requestAnimationFrame(tick);
  }
}
// Walking sprites and the on-stream stage come to rest REST_MS after the last input, and stop drawing; any input wakes them.
const REST_MS = 10000,
  stages = new Set<() => void>();
let lastInput = performance.now();
const awake = () => performance.now() - lastInput < REST_MS;
const INPUTS = [
  "pointermove",
  "pointerover",
  "pointerdown",
  "keydown",
  "focusin",
  "change",
  "scroll",
  "visibilitychange",
];
const wake = () => {
  lastInput = performance.now();
  if (sprites.size) start();
  stages.forEach((kick) => kick());
};
for (const ev of INPUTS) addEventListener(ev, wake, { passive: true, capture: true });
function tick(now: number) {
  let busy = false;
  for (const s of sprites) {
    if (!s.canvas.isConnected) {
      sprites.delete(s);
      continue;
    }
    const moving = !reducedMotion.matches && s.active() && awake();
    // Only a moving sprite requests its sheet; a still one draws its idle picture (drawFrame).
    if (moving && s.entry) image(s.entry.url);
    const frames = framesFor(s.entry, moving ? s.anim : "idle");
    const index = moving && frames.length ? Math.floor(now / (1000 / (s.entry?.fps || 8))) % frames.length : 0;
    // The key notes when the sheet arrives, so a sprite that drew its idle picture redraws once it can animate.
    const key = [s.entry?.id, moving ? s.anim : "idle", index, !!ready(s.entry?.url)].join(":");
    if (key !== s.drawn && drawFrame(s.canvas, s.entry, frames[index], s.hat, s.looks)) s.drawn = key;
    if (moving || key !== s.drawn) busy = true;
  }
  // With reduced motion every sprite is a still frame, so the loop sleeps until something needs redrawing.
  if (busy && !reducedMotion.matches && !document.hidden) requestAnimationFrame(tick);
  else running = false;
}

// ---------- the 3D preview's source pictures ----------
function petPicture(pet: Pet, color: string | undefined) {
  const c = document.createElement("canvas");
  c.width = PET_CANVAS.w;
  c.height = PET_CANVAS.h;
  drawPet(paint(c), pet, color, [PET_CANVAS.w / 2, PET_CANVAS.baseY, PET_CANVAS.frameH], { still: true });
  return { canvas: c, frameH: PET_CANVAS.frameH, hover: petHovers(pet) };
}
// The look as flat pictures for src/fighter3d.ts: the idle frame with hat, recolor and accessory, one canvas per pet.
export function composeLook(
  entry: Entry | null | undefined,
  {
    hat = "",
    pet = null,
    pets: pack = null,
    looks = {},
  }: { hat?: string; pet?: Pet | null; pets?: Pack | null; looks?: Looks } = {},
) {
  const frame = framesFor(entry, "idle")[0];
  if (!entry || !frame) return null;
  const bring = petPack(pack, pet);
  const body = document.createElement("canvas");
  body.width = frame.w;
  body.height = frame.h;
  if (!drawFrame(body, entry, frame, hat, looks)) return null;
  const drawn = pets ? bring.map((p) => petPicture(p, looks.petColor)) : []; // no pets.js, no pet pictures
  const bodyKey = bodyLookKey({
    id: entry.id,
    url: entry.url,
    hat,
    recolor: looks.recolor,
    accessory: looks.accessory,
    hats: Boolean(hats),
    cosmetics: Boolean(cosmetics),
  });
  const petKeys = bring.map((p) =>
    petLookKey(p, {
      petColor: looks.petColor,
      pets: Boolean(pets),
      // an uploaded pet with no picture yet draws nothing: readiness lets the stage rebuild once it arrives
      ready: p.url ? ready(p.url) !== null : true,
    }),
  );
  return {
    body,
    frameH: frame.h * room(hat, looks),
    pet: drawn[0]?.canvas ?? null, // the lead, for the callers that draw one pet (src/voxthumb.ts)
    petH: PET_CANVAS.frameH,
    pets: drawn,
    bodyKey,
    petKeys,
    key: [bodyKey, ...petKeys].join("|"),
  };
}
export function whenImage(url: string, fn: () => void) {
  const pic = idleUrl(url);
  if (!pic) {
    if (!loaded(url)) image(url).addEventListener("load", fn, { once: true });
    return;
  }
  if (loaded(pic)) return;
  image(pic).addEventListener("load", fn, { once: true });
  // A failed picture drops to the sheet on the next call.
  image(pic).addEventListener("error", () => whenImage(url, fn), { once: true });
}

// ---------- the on-stream preview ----------
// The viewer page's stage: the fighter as the overlay draws it, with pets, trail, hat and nameplate.
const fits = new Map<string, number>();
// The overlay's bulkFit: big, square sprites are drawn a little smaller.
function fitOf(entry: Entry, img: HTMLImageElement, frame: Frame) {
  if (fits.has(entry.id)) return fits.get(entry.id)!; // has() just found it
  const b = opaqueBox(img, frame);
  const fit = b ? Math.min(1, 0.78 / (Math.sqrt((b.right - b.left + 1) * (b.bottom - b.top + 1)) / frame.h)) : 1;
  fits.set(entry.id, fit);
  return fit;
}
type Stage = {
  entry: Entry | null;
  hat: string;
  pet: Pet | null;
  pets: Pack | null; // the pack in slot order; null falls back to the single pet
  petSpots: string[]; // the spot each pet in the pack stands on, in pack order
  color: string;
  name: string;
  elo: number | null;
  looks: Looks;
  win: { start: number; seed: number } | null;
};
// set() changes what the stage shows; play() plays the win effect and taunt once.
export function addStage(canvas: HTMLCanvasElement) {
  const st: Stage = {
    entry: null,
    hat: "",
    pet: null,
    pets: null,
    petSpots: [],
    color: DEFAULT_COLOR,
    name: "you",
    elo: null,
    looks: {},
    win: null,
  };
  let trail: any = null, // a cosmetics.js trail; that module loads at runtime, untyped
    trailId = "",
    raf = 0,
    shown = true;
  const kick = () => {
    if (!raf && shown) raf = requestAnimationFrame(loop);
  };
  // off screen or hidden by the layout (phones), the stage stops drawing until it shows again
  new IntersectionObserver(([en]) => {
    shown = en!.isIntersecting; // an observer callback always gets at least one entry
    kick();
  }).observe(canvas);
  stages.add(kick);
  function loop(now: number) {
    raf = 0;
    if (!canvas.isConnected || document.hidden) return;
    draw(now);
    const playing = st.win && now - st.win.start < 4500;
    if ((!reducedMotion.matches && awake()) || playing) kick();
  }
  function draw(now: number) {
    const dpr = Math.min(2, devicePixelRatio || 1),
      cw = canvas.clientWidth,
      ch = canvas.clientHeight;
    if (!cw || !ch) return;
    if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
      canvas.width = Math.round(cw * dpr);
      canvas.height = Math.round(ch * dpr);
    }
    const W = canvas.width,
      H = canvas.height,
      ctx = canvas.getContext("2d") as CanvasRenderingContext2D; // a canvas only drawn in 2D always has one
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const still = reducedMotion.matches || !awake(),
      k = Math.max(H / 170, 0.8 * dpr),
      s = 60 * k,
      ground = Math.round(H - 46 * k),
      bring = petPack(st.pets, st.pet),
      spots = bring.length ? resolvePetSpots(bring.length, st.petSpots) : [],
      // a far-trailing pet needs room on the left, so the fighter steps right; a front pet balances it a little
      x = Math.round(W * (spots.includes("far") ? (spots.includes("front") ? 0.52 : 0.56) : 0.5)),
      win = st.win && now - st.win.start < 4500 ? st.win : null,
      effectOn = win && now - win.start < (cosmetics?.WIN_EFFECT_MS || 3000);
    const moving = !still && !effectOn,
      L = st.looks;
    const entry = st.entry,
      img = loaded(entry?.url),
      frames = framesFor(entry, moving ? "walk" : effectOn ? "cheer" : "idle"),
      first = frames[0],
      frame = still ? first : frames[Math.floor(now / (1000 / (entry?.fps || 8))) % frames.length];
    // Where the pack stands on its chosen spots, with the head (and hat on it) setting head, above and shoulder.
    const layoutFor = (size: number) => {
      const dh = entry && img && first ? size * fitOf(entry, img, first) : size,
        src = frame || first,
        dw = src ? (dh * src.w) / src.h : size,
        dx = x - dw / 2,
        dy = ground - dh;
      let head: { cx: number; w: number; neckY: number } | undefined, topClearY: number | undefined;
      if (entry && img && frame && hats?.headFor) {
        const hf = hats.steadyHead ? hats.steadyHead(entry, img, frame) : hats.headFor(img, frame, entry.head),
          hw = (hf.right - hf.left) * dw;
        head = {
          cx: dx + ((hf.left + hf.right) / 2) * dw,
          w: hw,
          neckY: Math.min(dy + dh * 0.72, dy + hf.top * dh + hw * 0.95),
        };
        topClearY = hats.hatTopY ? hats.hatTopY(st.hat, hf, dx, dy, dw, dh) : dy + hf.top * dh;
      }
      const place = { x, y: ground, direction: 1, size, width: W, spots: st.petSpots, head, topClearY };
      return { lay: bring.length ? petSpotLayout(bring.length, place) : null, box: [dx, dy, dw, dh] as const };
    };
    let effS = s,
      made = layoutFor(effS);
    const topPet = made.lay?.highestPetTopY;
    if (topPet !== null && topPet !== undefined && topPet < 4 * k && ground - topPet > 0) {
      effS = Math.max(1, effS * ((ground - 4 * k) / (ground - topPet)));
      made = layoutFor(effS);
    }
    const drawPlaced = (p: PetSpotPlacement) => {
      const pet = bring[p.slot],
        o = {
          facing: 1,
          t: still ? 0 : now + p.clock,
          moving: p.moving && moving,
          still,
          spot: p.spot,
          fighterSize: effS,
        };
      if (pet) drawPet(ctx, pet, L.petColor, [p.x, p.baseY, p.height], o);
    };
    // The floor, with marks that slide back while the fighter walks in place.
    ctx.fillStyle = "rgba(201,164,92,.35)";
    ctx.fillRect(0, ground + Math.round(2 * k), W, Math.max(1, Math.round(k)));
    const gap = 46 * k,
      slide = moving ? ((now / 1000) * effS * 1.4) % gap : 0;
    for (let mx = -slide; mx < W; mx += gap)
      ctx.fillRect(Math.round(mx), ground + Math.round(5 * k), Math.round(10 * k), Math.max(1, Math.round(k)));
    ctx.imageSmoothingEnabled = false;
    // Trail particles drift backwards, as if left behind on the walk; a still page shows a sample instead.
    if (trailId !== (L.trail || "")) {
      trailId = L.trail || "";
      trail?.clear();
    }
    if (cosmetics && trailId) {
      trail ||= cosmetics.createTrail(160);
      if (moving) trail.spawn("me", trailId, x, ground, effS, 1, now, -effS * 1.4);
      trail.draw(ctx, now);
      if (still) cosmetics.drawTrailSample(ctx, trailId, x - effS * 0.35, ground - effS * 0.05, effS);
    }
    // Back-layer pets (far, behind) stand behind the fighter; front-layer pets are drawn after it below.
    if (pets && made.lay) for (const p of made.lay.back) drawPlaced(p);
    if (entry && img && first && frame) drawFighter(ctx, entry, img, frame, made.box, st.hat, L, now, moving);
    if (pets && made.lay) for (const p of made.lay.front) drawPlaced(p);
    // The win effect, shrunk if the stage is too short for it; a still page shows one frame of it.
    if (effectOn && L.winEffect && cosmetics) {
      const size = Math.min(s, (ground - 4 * k) / 2.85),
        phase = still ? 0.45 : (now - win.start) / cosmetics.WIN_EFFECT_MS;
      cosmetics.drawWinEffect(ctx, L.winEffect, x, ground, size, phase, win.seed);
    }
    // Nameplate and title, as on stream.
    ctx.textAlign = "center";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(0,0,0,.85)";
    ctx.font = "bold " + Math.round(20 * k) + "px system-ui, sans-serif";
    ctx.lineWidth = 4 * k;
    const label = st.name + (Number.isFinite(st.elo) ? " · " + st.elo : ""),
      lw = ctx.measureText(label).width;
    const fit = W - 8 * k,
      half = Math.min(lw, fit) / 2,
      lx = Math.max(half + 4 * k, Math.min(W - half - 4 * k, x)); // long names squeeze to fit the stage
    ctx.fillStyle = st.color;
    ctx.strokeText(label, lx, ground + 23 * k, fit);
    ctx.fillText(label, lx, ground + 23 * k, fit);
    const title = cosmetics?.TITLES[L.title as string]; // as: an unset title reads TITLES[undefined], which is no title
    if (title) {
      ctx.font = "bold " + Math.round(14 * k) + "px system-ui, sans-serif";
      ctx.lineWidth = 3 * k;
      ctx.fillStyle = "#fde68a";
      ctx.strokeText(title, lx, ground + 39 * k);
      ctx.fillText(title, lx, ground + 39 * k);
    }
    const taunt = win && cosmetics?.TAUNTS[L.taunt as string]; // as: an unset taunt reads TAUNTS[undefined], no taunt
    if (taunt) {
      ctx.font = "bold " + Math.round(14 * k) + "px system-ui, sans-serif";
      const bw = Math.min(W, ctx.measureText(taunt).width + 16 * k),
        top = Math.max(4 * k, ground - s - 33 * k - (made.lay?.overheadLift || 0)),
        bx = Math.max(bw / 2, Math.min(W - bw / 2, x));
      ctx.fillStyle = "rgba(18,18,26,.88)";
      ctx.fillRect(bx - bw / 2, top, bw, 25 * k);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(taunt, bx, top + 18 * k, Math.max(1, bw - 8 * k));
    }
  }
  onLooksReady(canvas, kick);
  new ResizeObserver(kick).observe(canvas);
  kick();
  return {
    set(next: Partial<Stage>) {
      Object.assign(st, next);
      // a caller that names the lead but no pack replaces the whole pack: the stage never keeps a pet from the last look
      if (next.pet !== undefined && next.pets === undefined) st.pets = null;
      if (next.petSpots === undefined && (next.pets !== undefined || next.pet)) st.petSpots = [];
      if (next.entry) image(next.entry.url).addEventListener("load", kick, { once: true });
      for (const pet of petPack(next.pets, next.pet))
        if (pet.url) image(pet.url).addEventListener("load", kick, { once: true });
      kick();
    },
    // false when there is neither a win effect nor a taunt
    play() {
      if (!st.looks.winEffect && !st.looks.taunt) return false;
      st.win = { start: performance.now(), seed: Math.floor(Math.random() * 996) + 1 };
      kick();
      setTimeout(kick, 4600); // a still page clears the win frame afterwards
      return true;
    },
  };
}
