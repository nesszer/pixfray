import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

// Every built-in character has its ready picture (bun run build:thumbs) and a scripts/thumbs.json entry for it, so the
// picker never falls back to the 3D draw for a built-in unless a picture is missing on the server.
const root = path.resolve(import.meta.dirname, "..");

test("every built-in character has a ready WebP picture and a thumbs.json entry", () => {
  // JSON.parse returns any; the build writes characters.json in this shape.
  const catalog = JSON.parse(fs.readFileSync(path.join(root, "public/assets/characters.json"), "utf8")) as {
    id: string;
    url: string;
  }[];
  // JSON.parse returns any; scripts/thumbs.json is written by build-thumbs.ts in this shape.
  const thumbs = JSON.parse(fs.readFileSync(path.join(root, "scripts/thumbs.json"), "utf8")) as Record<
    string,
    { width: number; height: number }
  >;
  const builtIn = catalog.filter((entry) => entry.url === `/assets/${entry.id}.png`);
  assert.ok(builtIn.length > 0);
  for (const entry of builtIn) {
    const file = path.join(root, "public/assets/thumb", `${entry.id}.webp`);
    const head = fs.readFileSync(file).subarray(0, 12).toString("latin1");
    assert.equal(head.slice(0, 4), "RIFF", entry.id);
    assert.equal(head.slice(8, 12), "WEBP", entry.id);
    assert.ok(thumbs[entry.id], `thumbs.json has ${entry.id}`);
  }
});
