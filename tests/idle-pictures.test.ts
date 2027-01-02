import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as png from "../scripts/lib/png-io.ts";
import { type CatalogEntry, idleFrameRect } from "../scripts/build-idle.ts";

const assets = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public", "assets");
const catalog: CatalogEntry[] = JSON.parse(fs.readFileSync(path.join(assets, "characters.json"), "utf8"));
const builtIn = catalog.filter(
  (entry) => entry.url === `/assets/${entry.id}.png` || entry.url === `/assets/${entry.id}-idle.png`,
);

test("each idle picture is the idle still's pixels from its sheet", () => {
  assert.equal(builtIn.length, catalog.length);
  for (const entry of builtIn) {
    const sheet = png.decodePng(fs.readFileSync(path.join(assets, entry.url.slice("/assets/".length))));
    const still = png.crop(sheet, idleFrameRect(entry));
    const idle = png.decodePng(fs.readFileSync(path.join(assets, "idle", `${entry.id}.png`)));
    assert.equal(idle.width, still.width, entry.id);
    assert.equal(idle.height, still.height, entry.id);
    assert.ok(Buffer.compare(idle.data, still.data) === 0, `${entry.id} pixels differ`);
  }
});
