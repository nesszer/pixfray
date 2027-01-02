// /play/ loads the channel picker before the 3D duel bundle and look modules, so a slow connection can pick a
// stream first. These read the wiring; tests/intro-load.ts checks the page in a browser.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
// The source of one top-level function, from its declaration to the next line starting with a non-indented `}`.
function body(source: string, name: string): string {
  const at = source.search(new RegExp(`(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\b`));
  assert.notEqual(at, -1, `missing function ${name}`);
  const end = source.indexOf("\n}", at);
  assert.notEqual(end, -1, `unterminated function ${name}`);
  return source.slice(at, end + 2);
}

test("intro/index.html preloads the font low and does not load the 3D bundle statically", () => {
  const html = read("intro/index.html");
  const preload = /<link[^>]*rel="preload"[^>]*>/.exec(html)?.[0] ?? "";
  assert.ok(preload.includes("/assets/fonts/fraunces-latin.woff2"), "font preload present");
  assert.ok(/\bfetchpriority="low"/.test(preload), "font preload is low priority");
  assert.equal(/<script[^>]*src="\/src\/intro\/main\.ts"/.test(html), false, "main.ts is not a static script tag");
  assert.ok(/<script[^>]*src="\/src\/intro\/pick\.ts"/.test(html), "pick.ts loads the picker");
});

test("pick.ts loads main.ts in finally after pickChannel settles or a short timeout, even when the picker hangs or fails", () => {
  const source = read("src/intro/pick.ts");
  assert.match(source, /Promise\.race\(\[/, "pickChannel is raced against a timeout");
  const wait = /const PICKER_WAIT_MS = (\d+);/.exec(source);
  assert.ok(wait, "timeout constant present");
  const ms = Number(wait[1]);
  assert.ok(ms > 0 && ms <= 2000, "timeout is short (" + ms + " ms)");
  assert.match(source, /setTimeout\(resolve, PICKER_WAIT_MS\)/, "timeout resolves the race");
  assert.match(source, /clearTimeout\(timer\)/, "timer is cleared when the picker settles first");
  assert.match(source, /pickChannel\(\)\.catch\(/, "picker rejection is caught so 3D still starts");
  assert.match(source, /try\s*\{[\s\S]*Promise\.race\([\s\S]*\}\s*finally\s*\{[\s\S]*import\("\.\/main\.ts"\)/);
  assert.match(source, /import\("\.\/main\.ts"\)[^\n]*\.catch\(/);
});

test("thumb.ts loads voxthumb only from vox(), not when the picker module loads", () => {
  const source = read("src/dashboard/thumb.ts");
  const load = body(source, "loadVoxThumb");
  assert.match(load, /import\("\.\.\/voxthumb\.ts"\)/, "loadVoxThumb imports voxthumb");
  const vox = body(source, "vox");
  assert.match(vox, /loadVoxThumb\(\)/, "vox starts the voxthumb load");
  // no other dynamic import of voxthumb outside loadVoxThumb
  const imports = [...source.matchAll(/import\("\.\.\/voxthumb\.ts"\)/g)];
  assert.equal(imports.length, 1, "one voxthumb import, inside loadVoxThumb");
  assert.ok(
    source.indexOf('import("../voxthumb.ts")') > source.indexOf("function loadVoxThumb"),
    "import is inside loadVoxThumb",
  );
});

test("ui.ts loads hats, pets and cosmetics from loadLooks(), called by sprite, pet and look entry points", () => {
  const source = read("src/ui.ts");
  const load = body(source, "loadLooks");
  for (const name of ["hats", "pets", "cosmetics"]) assert.match(load, new RegExp(`served\\("${name}"`), name);
  // no served() calls at module top level: every call is inside loadLooks
  const servedCalls = [...source.matchAll(/\bserved\("(?:hats|pets|cosmetics)"/g)];
  assert.equal(servedCalls.length, 3, "exactly one served call per module");
  for (const fn of ["addSprite", "addPet", "composeLook", "addStage"]) {
    assert.match(body(source, fn), /loadLooks\(\)/, fn + " calls loadLooks()");
  }
});
