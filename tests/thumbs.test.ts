import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { builtIn, idleHash, type Catalog, type Thumbs } from "../scripts/lib/thumb-hash.ts";

// Every built-in character has its ready picture (bun run build:thumbs) and a scripts/thumbs.json entry whose hash and
// size match the current sheet, so the picker never shows a stale picture and never falls back to the 3D draw for a
// built-in unless a picture is missing on the server.
const root = path.resolve(import.meta.dirname, "..");
const publicDir = path.join(root, "public");
const pictureDir = path.join(publicDir, "assets/thumb");

test("every built-in character has a ready WebP picture whose hash matches its sheet", () => {
  // JSON.parse returns any; the build writes characters.json in the Catalog shape.
  const catalog = JSON.parse(fs.readFileSync(path.join(publicDir, "assets/characters.json"), "utf8")) as Catalog[];
  // JSON.parse returns any; scripts/thumbs.json is written by build-thumbs.ts in the Thumbs shape.
  const thumbs = JSON.parse(fs.readFileSync(path.join(root, "scripts/thumbs.json"), "utf8")) as Thumbs;
  const entries = builtIn(catalog);
  assert.ok(entries.length > 0);
  assert.deepEqual(Object.keys(thumbs).sort(), entries.map((e) => e.id).sort(), "thumbs.json lists the built-ins");
  for (const entry of entries) {
    const head = fs
      .readFileSync(path.join(pictureDir, entry.id + ".webp"))
      .subarray(0, 12)
      .toString("latin1");
    assert.equal(head.slice(0, 4), "RIFF", entry.id);
    assert.equal(head.slice(8, 12), "WEBP", entry.id);
    assert.deepEqual(
      thumbs[entry.id],
      idleHash(entry, publicDir),
      entry.id + ": sheet changed, run bun run build:thumbs",
    );
  }
});

test("public/assets/thumb holds only the built-in pictures", () => {
  // JSON.parse returns any; characters.json is the Catalog shape.
  const catalog = JSON.parse(fs.readFileSync(path.join(publicDir, "assets/characters.json"), "utf8")) as Catalog[];
  const expected = builtIn(catalog)
    .map((e) => e.id + ".webp")
    .sort();
  assert.deepEqual(fs.readdirSync(pictureDir).sort(), expected);
});
