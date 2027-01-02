// Writes public/assets/idle/<id>.png for each built-in character: the one frame the idle animation starts on (the first
// "idle" frame, else the first frame, as framesFor(entry, "idle")[0] in src/ui.ts), cropped losslessly from the sheet.
// A tile that does not move draws this picture, so it never downloads the whole sheet.
//
//   node scripts/build-idle.ts      rewrite every idle picture from public/assets/<id>.png and characters.json
//
// build-characters.ts calls idlePicture for the characters it builds, so new ones get one too.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as png from "./lib/png-io.ts";

export type CatalogEntry = {
  id: string;
  url: string;
  frames: png.Rect[];
  animations?: Record<string, png.Rect[]>;
};

// The rect of the picture a still tile shows: animations.idle[0], else frames[0].
export function idleFrameRect(entry: CatalogEntry): png.Rect {
  const rect = entry.animations?.idle?.[0] ?? entry.frames[0];
  if (!rect) throw new Error(`${entry.id} has no frames`);
  return rect;
}

// The idle picture (PNG bytes) for a built sheet's PNG bytes.
export function idlePicture(sheet: Buffer, entry: CatalogEntry): Buffer {
  return png.encodePng(png.decodeCrop(sheet, idleFrameRect(entry)));
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const outDir = path.join(root, "public", "assets");
  const idleDir = path.join(outDir, "idle");
  const catalog: CatalogEntry[] = JSON.parse(fs.readFileSync(path.join(outDir, "characters.json"), "utf8"));
  fs.mkdirSync(idleDir, { recursive: true });
  const builtIn = (entry: CatalogEntry) =>
    entry.url === `/assets/${entry.id}.png` || entry.url === `/assets/${entry.id}-idle.png`;
  for (const entry of catalog) {
    if (!builtIn(entry)) continue;
    const sheet = fs.readFileSync(path.join(outDir, entry.url.slice("/assets/".length)));
    fs.writeFileSync(path.join(idleDir, `${entry.id}.png`), idlePicture(sheet, entry));
  }
  console.log(`wrote ${catalog.filter(builtIn).length} idle pictures to ${idleDir}`);
}
