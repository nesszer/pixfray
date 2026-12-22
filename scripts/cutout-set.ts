// Builds the cutout score set in tests/fixtures/cutout/ (`node scripts/cutout-set.ts`): pictures with a known subject
// mask, for scoring subjectMask in src/autosprite.ts (scripts/sprite-score.ts). Each subject is a public-domain or
// CC0 cutout with an alpha channel from Wikimedia Commons (or the repo's own CC0 character art), composited over a
// public-domain or CC0 photo or a flat color; the truth mask is the cutout's alpha >= 128 at the final size.
// Landscapes are kept whole (truth = every pixel). The script reads each file's license from its Commons page
// (the extmetadata of the imageinfo API) and refuses anything that isn't public domain or CC0. Downloads are cached
// in .asset-src/cutout/ (git-ignored); JPEG backgrounds are turned into PNG there with macOS `sips` or ImageMagick
// `magick`, the only outside tool this needs. It rewrites manifest.json and every picture; delete the cache to
// fetch again.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import {
  alphaBounds,
  blank,
  crop,
  decodePng,
  encodePngRgb,
  resizeArea,
  resizeNearest,
  type Image,
  type Rect,
} from "./lib/png-io.ts";
import { CUTOUT_DIR, type CutoutGroup, type CutoutEntry } from "./lib/cutout-score.ts";

const ROOT = path.join(import.meta.dirname, "..");
const CACHE = path.join(ROOT, ".asset-src", "cutout");
const API = "https://commons.wikimedia.org/w/api.php";
const UA = "pixfray-cutout-set/1.0 (https://github.com/nesszer/pixfray)";
// Commons thumbnail width to download; files narrower than this come as the original.
const FETCH_WIDTH = 960;
// Long side of every picture in the set, and its short side (4:3).
const LONG = 256,
  SHORT = 192;
const FREE_LICENSE = /^(public domain|cc0|pd\b)/i;
// rimOpaque above this share means the file is a picture on an opaque box (seen: a Commons "transparent" photo)
const BOX_RIM = 0.9;

// Where a picture's subject or background comes from: a Commons file title, one of the repo's characters
// (public/assets/characters.json, its first idle frame), or a flat color.
type From = { commons: string } | { asset: string; author: string } | { flat: [number, number, number] };
type Source = {
  name: string;
  group: CutoutGroup;
  // portrait (192 x 256) or landscape (256 x 192)
  shape: "tall" | "wide";
  background: From;
  // absent for a landscape, which is kept whole
  subject?: From;
  // the share of the canvas height the subject's box fills, its center as a share of the width, and the gap under
  // it as a share of the height (0 touches the bottom edge, as a bust does)
  height?: number;
  x?: number;
  bottom?: number;
  // keep only this top share of the subject's box (a bust cut from a standing figure)
  top?: number;
  notes: string;
};

const BRICK = { commons: "File:Brick Wall Tarks.jpg" },
  YELLOW_BRICK = { commons: "File:BrickWall2026.jpg" },
  PARK = { commons: "File:AddisonParkTrunkBench.JPG" },
  KITCHEN = { commons: "File:Babcock Theatre Building, Apartment Kitchen, Billings MT, 2026.jpg" },
  BEECHES = { commons: "File:Ehrenbach, trail in beech forest, foliage.jpg" },
  SAND = { commons: "File:Beach sand 1.jpg" },
  PLASTER = { commons: "File:Burgundy rough cast finish clean seamless plaster building wall texture.jpg" },
  STREET = { commons: "File:Boundary Wall of Blackfriars on Pusey Lane.jpg" },
  DESERT = { commons: "File:California Desert off of I10.jpg" };
const navy = (n: number) => ({ commons: `File:160803-N-RY232-00${n} - Navy Working Uniform (NWU) Type III.png` });

const SOURCES: Source[] = [
  // head and shoulders, cut off by the bottom edge
  {
    name: "bust-einstein-brick",
    group: "bust",
    shape: "tall",
    subject: { commons: "File:Albert Einstein BnW.png" },
    background: BRICK,
    height: 0.8,
    bottom: 0,
    notes: "grey photo over a red brick wall",
  },
  {
    name: "bust-judge-kitchen",
    group: "bust",
    shape: "wide",
    subject: { commons: "File:Lewis M. Blanton, U.S. Magistrate Judge (transparent background).png" },
    background: KITCHEN,
    height: 0.85,
    bottom: 0,
    notes: "dark robe over a bright kitchen",
  },
  {
    name: "bust-uniform-street",
    group: "bust",
    shape: "tall",
    subject: { commons: "File:Bupati Banyuwangi Ipuk Fiestiandani 2025.png" },
    background: STREET,
    height: 0.75,
    bottom: 0,
    top: 0.75,
    notes: "white uniform over a street with a wall and sky",
  },
  {
    name: "bust-sailor-beeches",
    group: "bust",
    shape: "tall",
    subject: navy(1),
    background: BEECHES,
    height: 0.9,
    bottom: 0,
    top: 0.3,
    notes: "top 30 % of the standing sailor in full-sailor-park (head and chest), camouflage over autumn beeches",
  },
  // whole standing figure with a margin under the feet
  {
    name: "full-sailor-park",
    group: "full-body",
    shape: "tall",
    subject: navy(1),
    background: PARK,
    height: 0.8,
    bottom: 0.06,
    notes: "camouflage uniform over a park lawn",
  },
  {
    name: "full-sailor-sand",
    group: "full-body",
    shape: "tall",
    subject: navy(2),
    background: SAND,
    height: 0.8,
    x: 0.4,
    bottom: 0.05,
    notes: "off-center, over a beach with sky",
  },
  {
    name: "full-sailor-back-beeches",
    group: "full-body",
    shape: "tall",
    subject: navy(3),
    background: BEECHES,
    height: 0.75,
    x: 0.6,
    bottom: 0.08,
    notes: "seen from the back, camouflage over a forest",
  },
  {
    name: "full-sailor-side-yellow-brick",
    group: "full-body",
    shape: "tall",
    subject: navy(5),
    background: YELLOW_BRICK,
    height: 0.85,
    bottom: 0.05,
    notes: "side view, camouflage over a pale brick wall",
  },
  // animals
  {
    name: "pet-terrier-kitchen",
    group: "pet",
    shape: "wide",
    subject: { commons: "File:Transparent-jack-russell-puppy-dog.png" },
    background: KITCHEN,
    height: 0.9,
    bottom: 0,
    notes: "white dog sitting, cut off by the bottom edge, over a bright kitchen",
  },
  {
    name: "pet-cat-plaster",
    group: "pet",
    shape: "tall",
    subject: { commons: "File:Cat Stretch.png" },
    background: PLASTER,
    height: 0.8,
    bottom: 0.1,
    notes: "stretching cat over a red plaster wall",
  },
  {
    name: "pet-chameleon-beeches",
    group: "pet",
    shape: "wide",
    subject: { commons: "File:ChameleonCutOut.png" },
    background: BEECHES,
    height: 0.85,
    bottom: 0.07,
    notes: "blue-green chameleon over autumn leaves",
  },
  {
    name: "pet-vulture-desert",
    group: "pet",
    shape: "wide",
    subject: { commons: "File:Turkey Vulture transparent.png" },
    background: DESERT,
    height: 0.4,
    bottom: 0.45,
    notes: "dark bird in the sky over a desert",
  },
  // drawings, cartoons and pixel art over photos
  {
    name: "drawing-anime-brick",
    group: "drawing",
    shape: "tall",
    subject: { commons: "File:Anime girl publicdomainq.png" },
    background: BRICK,
    height: 0.85,
    bottom: 0,
    notes: "cartoon bust over a red brick wall",
  },
  {
    name: "drawing-singer-park",
    group: "drawing",
    shape: "tall",
    subject: { commons: "File:Virtual singer.png" },
    background: PARK,
    height: 0.85,
    bottom: 0.05,
    notes: "cartoon figure with yellow hair over a park lawn",
  },
  {
    name: "drawing-collie-street",
    group: "drawing",
    shape: "wide",
    subject: { commons: "File:Cartoon Border Collie.png" },
    background: STREET,
    height: 0.85,
    bottom: 0.05,
    notes: "cartoon dog over a street",
  },
  {
    name: "drawing-pixel-ogre-sand",
    group: "drawing",
    shape: "wide",
    subject: { asset: "ogre", author: "willyee (itch.io), CC0, AI-generated" },
    background: SAND,
    height: 0.8,
    bottom: 0.05,
    notes: "pixel-art character (repo art, idle frame, nearest-neighbour upscale) over a beach",
  },
  {
    name: "drawing-toon-kitchen",
    group: "drawing",
    shape: "tall",
    subject: { asset: "toon-citizen", author: "Kenney (kenney.nl), CC0" },
    background: KITCHEN,
    height: 0.8,
    bottom: 0.05,
    notes: "smooth cartoon character (repo art, idle frame) over a kitchen",
  },
  // scenes with no single subject: the whole picture is the answer
  {
    name: "scene-wilderness",
    group: "landscape",
    shape: "wide",
    background: { commons: "File:Alone in the unspoilt wilderness (Unsplash).jpg" },
    notes: "misty hills and rocks",
  },
  {
    name: "scene-waterfall",
    group: "landscape",
    shape: "wide",
    background: { commons: "File:Birkhott Waterfall, Muggleswick.jpg" },
    notes: "small waterfall in woods",
  },
  {
    name: "scene-forest-trail",
    group: "landscape",
    shape: "wide",
    background: { commons: "File:Forest trail, Oberlibbach.jpg" },
    notes: "trail through a sunny forest",
  },
  { name: "scene-desert", group: "landscape", shape: "wide", background: DESERT, notes: "desert, hills and sky" },
  // subjects on white or one flat color
  {
    name: "flat-sailor-white",
    group: "flat",
    shape: "tall",
    subject: navy(4),
    background: { flat: [255, 255, 255] },
    height: 0.85,
    bottom: 0.05,
    notes: "standing sailor on white",
  },
  {
    name: "flat-collie-white",
    group: "flat",
    shape: "tall",
    subject: { commons: "File:Running cartoon Border Collie.png" },
    background: { flat: [255, 255, 255] },
    height: 0.85,
    bottom: 0.07,
    notes: "white cartoon dog on white",
  },
  {
    name: "flat-books-grey",
    group: "flat",
    shape: "tall",
    subject: { commons: "File:Girl-160172 1280.png" },
    background: { flat: [232, 232, 232] },
    height: 0.85,
    bottom: 0.07,
    notes: "cartoon girl on a book pile, light grey",
  },
  {
    name: "flat-schoolgirl-blue",
    group: "flat",
    shape: "tall",
    subject: { commons: "File:Moe anime girl in sailor fuku.png" },
    background: { flat: [190, 215, 240] },
    height: 0.85,
    bottom: 0.07,
    notes: "cartoon figure on pale blue",
  },
  {
    name: "flat-pixel-archer-teal",
    group: "flat",
    shape: "wide",
    subject: { asset: "forest-archer", author: "willyee (itch.io), CC0, AI-generated" },
    background: { flat: [40, 140, 130] },
    height: 0.75,
    bottom: 0.1,
    notes: "pixel-art character (repo art, idle frame, nearest-neighbour upscale) on teal, emote style",
  },
];

type Meta = { url: string; source_url: string; author: string; license: string; fetched: string };
type Credit = { source_url: string; author: string; license: string; fetched: string };
const today = () => new Date().toISOString().slice(0, 10);
const safe = (title: string) => title.replace(/[^\w.-]+/g, "_");

// Plain text of a Commons extmetadata HTML value.
const plain = (html: string) =>
  html
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

async function commonsMeta(title: string): Promise<Meta> {
  const file = path.join(CACHE, safe(title) + ".json");
  if (existsSync(file)) {
    // our own cache file, written below
    return JSON.parse(readFileSync(file, "utf8")) as Meta;
  }
  const q = new URLSearchParams({
    action: "query",
    titles: title,
    prop: "imageinfo",
    iiprop: "url|extmetadata",
    iiurlwidth: String(FETCH_WIDTH),
    format: "json",
    formatversion: "2",
  });
  const res = await fetch(`${API}?${q}`, { headers: { "user-agent": UA } });
  if (!res.ok) throw new Error(`${title}: Commons API ${res.status}`);
  // the imageinfo API's documented shape, of which this reads only these fields
  const body = (await res.json()) as {
    query?: {
      pages?: {
        imageinfo?: {
          url: string;
          thumburl?: string;
          descriptionurl: string;
          extmetadata?: Record<string, { value: string } | undefined>;
        }[];
      }[];
    };
  };
  const info = body.query?.pages?.[0]?.imageinfo?.[0];
  if (!info) throw new Error(`${title}: not on Commons`);
  const license = plain(info.extmetadata?.LicenseShortName?.value ?? "");
  if (!FREE_LICENSE.test(license)) throw new Error(`${title}: license "${license}" is not public domain or CC0`);
  const meta: Meta = {
    url: info.thumburl ?? info.url,
    source_url: info.descriptionurl,
    author: plain(info.extmetadata?.Artist?.value ?? "unknown") || "unknown",
    license,
    fetched: today(),
  };
  writeFileSync(file, JSON.stringify(meta, null, 2));
  return meta;
}

// The file as an RGBA image, downloaded once; a JPEG is turned into PNG with sips or magick.
async function commonsImage(title: string): Promise<{ img: Image; credit: Credit }> {
  const meta = await commonsMeta(title);
  const raw = path.join(CACHE, safe(title)),
    png = raw + ".png";
  if (!existsSync(png)) {
    const res = await fetch(meta.url, { headers: { "user-agent": UA } });
    if (!res.ok) throw new Error(`${title}: download ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.subarray(1, 4).toString("latin1") === "PNG") writeFileSync(png, bytes);
    else {
      writeFileSync(raw, bytes);
      if (process.platform === "darwin") execFileSync("sips", ["-s", "format", "png", raw, "--out", png]);
      else execFileSync("magick", [raw, "PNG24:" + png]);
    }
  }
  const { url: _url, ...credit } = meta;
  return { img: decodePng(readFileSync(png)), credit };
}

type Character = {
  id: string;
  url: string;
  source: string;
  license: string;
  frames: Rect[];
  animations?: { idle?: Rect[] };
};

// A repo character's first idle frame, trimmed to its pixels.
function assetImage(id: string, author: string): { img: Image; credit: Credit; pixel: boolean } {
  // our own build output (scripts/build-characters.ts), of which this reads these fields
  const list = JSON.parse(readFileSync(path.join(ROOT, "public/assets/characters.json"), "utf8")) as Character[];
  const ch = list.find((c) => c.id === id);
  const frame = ch?.animations?.idle?.[0] ?? ch?.frames[0];
  if (!ch || !frame) throw new Error(`no character ${id}`);
  const atlas = decodePng(readFileSync(path.join(ROOT, "public", ch.url)));
  const cell = crop(atlas, frame),
    box = alphaBounds(cell);
  if (!box) throw new Error(`${id}: empty frame`);
  return {
    img: crop(cell, box),
    credit: {
      source_url: `public/assets/${path.basename(ch.url)} (${ch.source})`,
      author,
      license: ch.license,
      fetched: today(),
    },
    pixel: /willyee|pixel/i.test(ch.source),
  };
}

// The share of the pixels on the rim of box that are opaque (alpha >= 128). A real cutout touches its box in a few
// places (a bust along its bottom); a picture on an opaque rectangle fills the whole rim.
function rimOpaque(img: Image, box: Rect): number {
  let on = 0,
    all = 0;
  const at = (x: number, y: number) => {
    all++;
    if ((img.data[(y * img.width + x) * 4 + 3] ?? 0) >= 128) on++;
  };
  for (let x = box.x; x < box.x + box.w; x++) {
    at(x, box.y);
    at(x, box.y + box.h - 1);
  }
  for (let y = box.y; y < box.y + box.h; y++) {
    at(box.x, y);
    at(box.x + box.w - 1, y);
  }
  return on / all;
}

// The middle of img cut to the w:h shape and resized to w x h.
function cover(img: Image, w: number, h: number): Image {
  const k = Math.min(img.width / w, img.height / h),
    cw = Math.round(w * k),
    ch = Math.round(h * k);
  return resizeArea(
    crop(img, { x: Math.floor((img.width - cw) / 2), y: Math.floor((img.height - ch) / 2), w: cw, h: ch }),
    w,
    h,
  );
}

function flat(w: number, h: number, rgb: [number, number, number]): Image {
  const out = blank(w, h);
  for (let p = 0; p < w * h; p++) out.data.set([...rgb, 255], p * 4);
  return out;
}

// Draws fg over bg at (dx, dy) with its alpha, clipped, and returns the truth mask (alpha >= 128).
function composite(bg: Image, fg: Image, dx: number, dy: number): Image {
  const mask = flat(bg.width, bg.height, [0, 0, 0]);
  for (let y = 0; y < fg.height; y++)
    for (let x = 0; x < fg.width; x++) {
      const X = dx + x,
        Y = dy + y;
      if (X < 0 || Y < 0 || X >= bg.width || Y >= bg.height) continue;
      const s = (y * fg.width + x) * 4,
        o = (Y * bg.width + X) * 4,
        a = (fg.data[s + 3] ?? 0) / 255;
      for (let k = 0; k < 3; k++)
        bg.data[o + k] = Math.round((fg.data[s + k] ?? 0) * a + (bg.data[o + k] ?? 0) * (1 - a));
      if (a >= 128 / 255) mask.data.fill(255, o, o + 3);
    }
  return mask;
}

async function from(f: From, w: number, h: number): Promise<{ img: Image; credit: Credit | null }> {
  if ("flat" in f) return { img: flat(w, h, f.flat), credit: null };
  if ("asset" in f) return assetImage(f.asset, f.author);
  return commonsImage(f.commons);
}

async function build(src: Source): Promise<CutoutEntry> {
  const [w, h] = src.shape === "tall" ? [SHORT, LONG] : [LONG, SHORT];
  const back = await from(src.background, w, h);
  const bg = "flat" in src.background ? back.img : cover(back.img, w, h);
  let mask = flat(w, h, [255, 255, 255]);
  let subject: { credit: Credit | null } | null = null;
  if (src.subject) {
    const got = await from(src.subject, w, h);
    subject = got;
    let fg = got.img;
    const box = alphaBounds(fg);
    if (!box) throw new Error(`${src.name}: empty cutout`);
    if (rimOpaque(fg, box) > BOX_RIM) throw new Error(`${src.name}: the "cutout" is an opaque box, not a cutout`);
    fg = crop(fg, { ...box, h: Math.round(box.h * (src.top ?? 1)) });
    const target = (src.height ?? 0.8) * h;
    let k = Math.min(target / fg.height, (0.95 * w) / fg.width);
    if ("asset" in src.subject && "pixel" in got && got.pixel) {
      // pixel art grows by a whole number with no blur, as a viewer's own pixel-art upload would look
      const n = Math.max(1, Math.floor(k));
      fg = resizeNearest(fg, n);
      k = 1;
    }
    if (k !== 1) fg = resizeArea(fg, Math.max(1, Math.round(fg.width * k)), Math.max(1, Math.round(fg.height * k)));
    const dx = Math.round((src.x ?? 0.5) * w - fg.width / 2),
      dy = Math.round(h * (1 - (src.bottom ?? 0)) - fg.height);
    mask = composite(bg, fg, dx, dy);
  }
  writeFileSync(path.join(CUTOUT_DIR, src.name + ".png"), encodePngRgb(bg));
  writeFileSync(path.join(CUTOUT_DIR, src.name + ".mask.png"), encodePngRgb(mask));
  const main = subject?.credit ?? back.credit;
  if (!main) throw new Error(`${src.name}: no credited source`);
  const bgCredit = subject ? back.credit : null;
  return {
    name: src.name,
    group: src.group,
    expected_whole: !src.subject,
    mask_method: src.subject ? "alpha" : "whole",
    ...main,
    background: bgCredit ?? ("flat" in src.background ? { flat: src.background.flat } : null),
    notes: src.notes,
  };
}

mkdirSync(CACHE, { recursive: true });
mkdirSync(CUTOUT_DIR, { recursive: true });
for (const f of readdirSync(CUTOUT_DIR)) if (f.endsWith(".png")) rmSync(path.join(CUTOUT_DIR, f));
const entries: CutoutEntry[] = [];
for (const src of SOURCES) {
  entries.push(await build(src));
  console.log("built", src.name);
}
// Flat colors on one line, as bun fmt (bun run format:check) writes them.
const manifest = JSON.stringify(entries, null, 2).replace(/\[\s+(\d+),\s+(\d+),\s+(\d+)\s+\]/g, "[$1, $2, $3]");
writeFileSync(path.join(CUTOUT_DIR, "manifest.json"), manifest + "\n");
console.log(`${entries.length} pictures in ${path.relative(ROOT, CUTOUT_DIR)}`);
