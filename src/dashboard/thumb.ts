// The small character pictures on the fighter page's tiles and the /play/ channel list.
import { h, addSprite, composeLook, onLooksReady } from "../ui.ts";
import type { Look } from "../fighter3d.ts";
import type { voxThumb as voxThumbFn } from "../voxthumb.ts";

/** A catalog character (ui.ts's sprite entry) plus the words and owner the picker shows. */
export type CatalogEntry = NonNullable<Parameters<typeof addSprite>[1]> & {
  label?: string;
  custom?: boolean;
  /** Only a chat boss fight shows it; the picker leaves it out. */
  boss?: boolean;
  owner?: string;
};
type SpriteOpts = NonNullable<Parameters<typeof addSprite>[2]>;

// Uploaded characters' tiles get voxel thumbnails (src/voxthumb.ts); until it loads, or without WebGL, they show flat
// sprites. Built-in characters use ready pictures instead, see thumb().
const voxJobs = new Map<HTMLCanvasElement, () => Look | null>();
let voxThumb: typeof voxThumbFn | null = null;
export function vox(canvas: HTMLCanvasElement, make: () => Look | null) {
  if (voxJobs.size > 400) for (const c of voxJobs.keys()) if (!c.isConnected) voxJobs.delete(c);
  voxJobs.set(canvas, make);
  voxThumb?.(canvas, make);
}
const redraw = () => voxJobs.forEach((make, c) => c.isConnected && voxThumb?.(c, make));
// a hat, pet or accessory drawing module arriving changes how the tiles' looks draw
const preview = document.querySelector<HTMLCanvasElement>("#preview3d"); // the fighter page; /play/ has none
if (preview) onLooksReady(preview, redraw);
if (!navigator.connection?.saveData) {
  import("../voxthumb.ts")
    .then((m) => {
      voxThumb = m.voxThumb;
      redraw();
    })
    .catch(() => {});
}
export const voxCanvas = () => h("canvas", { class: "vox", width: 128, height: 128, "aria-hidden": "true" });
// Ready-picture tiles wait until they are actually near the screen (native loading=lazy fetches ~1,250px ahead on fast
// connections, which loaded half of the 322-character grid at once on Show all).
let thumbNear: IntersectionObserver | null = null;
const waitingThumb = new WeakMap<HTMLImageElement, () => void>();
function whenThumbNear(img: HTMLImageElement, wake: () => void) {
  if (typeof IntersectionObserver === "undefined") {
    wake();
    return;
  }
  thumbNear ??= new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        // the observer only watches imgs we registered, so target is an HTMLImageElement
        const go = waitingThumb.get(en.target as HTMLImageElement);
        thumbNear?.unobserve(en.target);
        // same registered img, safe to narrow for the WeakMap key
        waitingThumb.delete(en.target as HTMLImageElement);
        go?.();
      }
    },
    { rootMargin: "100px 0px" },
  );
  waitingThumb.set(img, wake);
  thumbNear.observe(img);
}
// The vox canvas and the flat sprite canvas for a live picture.
function liveCanvases(entry: CatalogEntry | null, size: number, opts: SpriteOpts, open: string): HTMLCanvasElement[] {
  const canvas = h("canvas", { class: "sprite" + open, width: size, height: size, "aria-hidden": "true" }),
    v = voxCanvas();
  if (entry) {
    addSprite(canvas, entry, { lazy: true, ...opts });
    vox(v, () => composeLook(entry));
  }
  return [v, canvas];
}
// /api/picker lists built-in characters as id and url only; the live draw needs their frames, so a tile whose ready
// picture failed reads the whole list, once per page.
let whole: Promise<CatalogEntry[]> | null = null;
async function withFrames(entry: CatalogEntry) {
  if (entry.frames || entry.animations) return entry;
  whole ??= fetch("/assets/characters.json")
    .then((r) => (r.ok ? r.json() : []))
    .catch(() => []);
  return (await whole).find((e) => e.id === entry.id) ?? entry;
}
// A character's picture: its voxels over the flat sprite, loaded near the screen unless opts say lazy: false.
// `open` marks the open spot on the picker. If a ready picture fails to load, the live canvases take its place.
// Built-in characters (url /assets/<id>.png) have a ready picture, scripts/build-thumbs.ts writes it to
// /assets/thumb/<id>.webp, so a tile loads one image and draws nothing. Owner and uploaded characters keep the live draw.
export function thumb(entry: CatalogEntry | null, size: number, opts: SpriteOpts = { active: () => false }, open = "") {
  if (entry && entry.url === `/assets/${entry.id}.png`) {
    const img = h("img", {
      class: "vox",
      width: 128,
      height: 128,
      alt: "",
      "aria-hidden": "true",
      loading: opts.lazy === false ? "eager" : "lazy",
      decoding: "async",
    });
    const span = h("span", { class: "thumb has-vox" + open }, img);
    img.addEventListener(
      "error",
      async () => {
        const full = await withFrames(entry);
        span.classList.remove("has-vox");
        span.replaceChildren(...liveCanvases(full, size, opts, open));
      },
      { once: true },
    );
    const src = `/assets/thumb/${entry.id}.webp`;
    if (opts.lazy === false) img.src = src;
    else whenThumbNear(img, () => (img.src = src));
    return span;
  }
  return h("span", { class: "thumb" + open }, ...liveCanvases(entry, size, opts, open));
}
