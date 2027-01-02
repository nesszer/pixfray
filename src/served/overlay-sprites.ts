// Character sprites from the catalogs, uploaded pet images, and the frame a fighter shows.
import { walkSheetFits } from "./overlay-motion.ts";
import { opaqueBox } from "./pixels.ts";
import type { Frame } from "./pixels.ts";
import type { Head } from "./hats.ts";
import { channel } from "./overlay-stage.ts";
import type { Player } from "./overlay-stage.ts";

/** A character catalog entry (assets/characters.json, /api/catalog) as addSprite reads it. */
type CatalogItem = {
  url?: unknown;
  /** Split boss sheets: walk/attack/ko frames live here, loaded after the idle sheet arrives. */
  restUrl?: unknown;
  frames?: unknown;
  animations?: Record<string, unknown>;
  fps?: unknown;
  custom?: unknown;
  mode?: unknown;
  combatFallback?: unknown;
  /** true: only a chat boss fight shows it; no fighter wears it. */
  boss?: unknown;
  head?: Head | null;
  walk?: unknown;
};
export type Sprite = Omit<CatalogItem, "frames" | "animations" | "fps" | "walk"> & {
  frames: Frame[];
  animations: Record<string, Frame[]>;
  image: HTMLImageElement;
  loaded: boolean;
  /** The last load failed, or takes over SLOW_MS: the fighter draws as the plain fallback figure until it works. */
  failed: boolean;
  fps: number;
  fit?: number;
  walk?: { image: HTMLImageElement; frames: Frame[]; ready: boolean };
  /** The image that holds a frame: the rest sheet for a split boss's non-idle frames once it has loaded. */
  imageFor?: (frame: Frame) => HTMLImageElement;
  /** Starts loading the sheets; the draw loop calls it for whoever is on stage. Later calls do nothing. */
  load: () => void;
};
const SLOW_MS = 1000; // a sheet still on its way after this long: show the fallback figure meanwhile
const RETRY_MS = 30_000; // how long after a failed load a character on stage asks again
export const sprites = new Map<string, Sprite>();
/** The built-in characters a chatter without a saved look gets at random; the entry fills it. */
export const ids: string[] = [];
/** The built-in characters a fighter can wear: uploads and boss-only characters are left out. */
export const fighterIds = (): string[] =>
  [...sprites].filter(([, sprite]) => !sprite.custom && !sprite.boss).map(([id]) => id);
/** A chatter may wear this one: it is in the catalog and isn't boss-only. */
export const canWear = (id: string): boolean => sprites.has(id) && !sprites.get(id)?.boss;
export const missingAvatars = new Set<string>();
export let lastCatalogFetch = 0;

const validFrames = (list: unknown): Frame[] =>
  Array.isArray(list)
    ? list.filter((f) => f && [f.x, f.y, f.w, f.h].every(Number.isFinite) && f.x >= 0 && f.y >= 0 && f.w > 0 && f.h > 0)
    : [];
// Packs crop their frames differently: a frog or a pixel hero fills its frame, a Kenney adventurer leaves margin.
// Shrink bulky figures (sqrt of the visible width x height in the standing frame, in frame heights) so every fighter
// has about the same on-stage size. 0.78 keeps the original characters as they were.
function bulkFit(image: HTMLImageElement, frame: Frame) {
  const b = opaqueBox(image, frame);
  return b ? Math.min(1, 0.78 / (Math.sqrt((b.right - b.left + 1) * (b.bottom - b.top + 1)) / frame.h)) : 1;
}
// A walk entry (docs/CONTRACTS.md section 5): same-origin url and 4 frames; anything else is ignored.
function readWalk(raw: unknown): (Frame[] & { url: string }) | null {
  if (!raw || typeof raw !== "object") return null;
  const { url, frames } = raw as { url?: unknown; frames?: unknown };
  if (typeof url !== "string") return null;
  const parsed = new URL(url, location.href);
  if (parsed.origin !== location.origin) return null;
  const list = validFrames(frames);
  if (list.length !== 4) return null;
  return Object.assign(list, { url: parsed.href });
}
function addSprite(id: string, item: CatalogItem) {
  if (!item || typeof item.url !== "string" || sprites.has(id)) return;
  const url = new URL(item.url, location.href);
  if (url.origin !== location.origin) return;
  const { walk: rawWalk, restUrl: rawRest, ...itemRest } = item;
  const restParsed = typeof rawRest === "string" ? new URL(rawRest, location.href) : null;
  const restUrl = restParsed && restParsed.origin === location.origin ? restParsed : null;
  const animations: Record<string, Frame[]> = {};
  const restAnimations: Record<string, Frame[]> = {};
  for (const [name, list] of Object.entries(item.animations || {})) {
    const frames = validFrames(list);
    if (!frames.length) continue;
    if (restUrl && name !== "idle") restAnimations[name] = frames;
    else animations[name] = frames;
  }
  const restFrames = new Set<Frame>(Object.values(restAnimations).flat());
  const image = new Image();
  const restSheet = restUrl ? { image: new Image(), ready: false, failed: false } : null;
  const walk = readWalk(rawWalk);
  const sprite: Sprite = {
    ...itemRest,
    frames: validFrames(item.frames),
    animations,
    image,
    loaded: false,
    failed: false,
    fps: Math.max(1, Math.min(30, Number(item.fps) || 8)),
    imageFor: (frame) => (restSheet?.ready && restFrames.has(frame) ? restSheet.image : image),
    // Only characters on stage are fetched: the whole catalog is about 18 MB, on the connection the stream goes out on.
    load() {
      if (!image.src) {
        image.src = url.href;
        setTimeout(() => (sprite.failed ||= !sprite.loaded), SLOW_MS);
      }
      if (restSheet && restUrl && !restSheet.image.src && sprite.loaded) restSheet.image.src = restUrl.href;
      if (walk && sprite.walk && !sprite.walk.image.src) sprite.walk.image.src = walk.url;
    },
  };
  image.onload = () => {
    if (!sprite.frames.length && image.naturalWidth && image.naturalHeight)
      sprite.frames = [{ x: 0, y: 0, w: image.naturalWidth, h: image.naturalHeight }];
    sprite.loaded = sprite.frames.length > 0;
    sprite.failed = !sprite.loaded;
    if (sprite.loaded) {
      sprite.fit = bulkFit(image, sprite.frames[0]!); // loaded means frames is not empty
      // The rest sheet (walk/attack/ko) is fetched in the background after the idle sheet arrives, during the entrance.
      if (restSheet && restUrl && !restSheet.image.src) restSheet.image.src = restUrl.href;
    }
  };
  image.onerror = () => {
    sprite.failed = true;
    setTimeout(() => image.removeAttribute("src"), RETRY_MS); // load() may ask again
  };
  if (restSheet) {
    restSheet.image.onload = () => {
      const w = restSheet.image.naturalWidth,
        h = restSheet.image.naturalHeight;
      if (!w || !h || ![...restFrames].every((f) => f.x + f.w <= w && f.y + f.h <= h)) {
        restSheet.failed = true;
        return;
      }
      restSheet.ready = true;
      Object.assign(sprite.animations, restAnimations);
    };
    restSheet.image.onerror = () => {
      restSheet.failed = true;
      setTimeout(() => restSheet.image.removeAttribute("src"), RETRY_MS);
    };
  }
  if (walk) {
    const w = { image: new Image(), frames: walk, ready: false };
    w.image.onload = () => {
      w.ready = walkSheetFits(w.image.naturalWidth, w.image.naturalHeight, walk[0]!); // !: readWalk gave 4 frames
    };
    w.image.onerror = () => {
      setTimeout(() => w.image.removeAttribute("src"), RETRY_MS);
    };
    sprite.walk = w;
  }
  sprites.set(id, sprite);
}
// Adds every character of a catalog (an array, docs/CONTRACTS.md section 5); false when it could not be read or was empty.
export async function addCatalog(url: string) {
  try {
    const response = await fetch(url, { cache: "no-store", headers: { accept: "application/json" } });
    if (!response.ok) return false;
    const data = await response.json();
    let count = 0;
    for (const item of Array.isArray(data) ? data : [])
      if (typeof item?.id === "string") {
        addSprite(item.id.toLowerCase(), item);
        count++;
      }
    return count > 0;
  } catch {
    return false;
  }
}
// Custom characters can be uploaded while OBS is running; fetch the merged catalog again when one is missing. A refetch
// (fresh) skips the server's 10 s edge copy, which may predate the approval that made the id. True when it added entries.
export async function loadArenaCatalog(fresh = false) {
  lastCatalogFetch = Date.now();
  // on failure the bundled sprite set stays
  return addCatalog(`/api/catalog/${encodeURIComponent(channel)}${fresh ? "?fresh=1" : ""}`);
}

// Uploaded pets are PNGs served by /api/pets/<channel>/<id>; built-in pets are drawn in code (src/served/pets.ts).
const petImages = new Map<string, { image: HTMLImageElement }>();
export function petArt(id: string) {
  if (!/^p-[a-z0-9-]{1,40}$/.test(id)) return id;
  if (!petImages.has(id)) {
    const img = new Image();
    img.src = `/api/pets/${encodeURIComponent(channel)}/${id}`;
    petImages.set(id, { image: img });
  }
  return petImages.get(id);
}

// Picks the animation for the current action. Characters without drawn attack/ko frames (combatFallback "effects", or
// a single-PNG custom character) get engine-driven motion instead (drawn: false).
export function frameFor(sprite: Sprite, p: Player, now: number, moving: boolean): { frame: Frame; drawn?: boolean } {
  const a = sprite.animations || {};
  const anim = p.anim && now < p.anim.until ? p.anim : null;
  // addSprite keeps only frame lists that are not empty, and each index below stays inside its list
  const at = (list: Frame[], i: number) => list[Math.max(0, Math.min(list.length - 1, Math.floor(i)))]!;
  const pick = (list: Frame[]) => list[Math.floor(((now + p.phase) / 1000) * sprite.fps) % list.length]!;
  // "effects" characters only have an upright hurt frame for ko, so the engine still tips them over.
  if (p.koUntil > now && a.ko)
    return {
      frame: at(a.ko, ((now - (p.koStart || now)) / 1000) * sprite.fps),
      drawn: sprite.combatFallback !== "effects",
    };
  if (anim?.kind === "attack" && a.attack)
    return { frame: at(a.attack, ((now - anim.start) / (anim.until - anim.start)) * a.attack.length), drawn: true };
  if (anim?.kind === "cheer" && a.cheer) return { frame: pick(a.cheer), drawn: true };
  if (p.vy < 0 && a.jump) return { frame: a.jump[0]!, drawn: true };
  return { frame: pick((moving && a.walk) || (!moving && a.idle) || sprite.frames) };
}
