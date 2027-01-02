import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { decodeCrop, decodePng, type Rect } from "./png-io.ts";

// The sheet data build-thumbs.ts and tests/thumbs.test.ts both read: which characters have a ready picture, and the
// hash of the frame each picture shows.
export type Frame = Rect;
export type Catalog = { id: string; url: string; frames: Frame[]; animations: { idle?: Frame[] } };
export type Thumbs = Record<string, { sha256: string; width: number; height: number }>;

// The built-in characters: their url is /assets/<id>.png or the split boss idle sheet /assets/<id>-idle.png.
export function builtIn(catalog: Catalog[]): Catalog[] {
  return catalog.filter((e) => e.url === "/assets/" + e.id + ".png" || e.url === "/assets/" + e.id + "-idle.png");
}

// The idle frame: animations.idle[0], else the first frame (the same frame composeLook draws).
function idleFrame(entry: Catalog): Frame {
  const frame = entry.animations.idle?.[0] ?? entry.frames[0];
  if (!frame) throw new Error(entry.id + ": no frame");
  return frame;
}

// The idle frame's decoded pixels, hashed. publicDir is the folder the sheet's url is served from.
export function idleHash(entry: Catalog, publicDir: string): Thumbs[string] {
  const frame = decodeCrop(fs.readFileSync(path.join(publicDir, entry.url)), idleFrame(entry));
  return {
    sha256: crypto.createHash("sha256").update(frame.data).digest("hex"),
    width: frame.width,
    height: frame.height,
  };
}

// Whether the stored idle picture (scripts/build-idle.ts), which a tile picture is drawn from, is the sheet's idle frame.
export function idleIsCurrent(entry: Catalog, publicDir: string): boolean {
  const idle = decodePng(fs.readFileSync(path.join(publicDir, "assets/idle", entry.id + ".png")));
  const now = idleHash(entry, publicDir);
  return (
    idle.width === now.width &&
    idle.height === now.height &&
    crypto.createHash("sha256").update(idle.data).digest("hex") === now.sha256
  );
}

// One line per character, so a changed sheet shows as one changed line in review.
export function formatThumbs(thumbs: Thumbs): string {
  const lines = Object.entries(thumbs).map(([id, t]) => `  ${JSON.stringify(id)}: ${JSON.stringify(t)}`);
  return lines.length ? `{\n${lines.join(",\n")}\n}\n` : "{}\n";
}
