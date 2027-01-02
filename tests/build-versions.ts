// After `cf build`: the served modules (src/served/, vite.config.ts served-modules) are at the output root under their
// URL names and load each other, and overlay.html loads the overlay, with ?v=<one 10-hex hash>, so OBS's browser never
// keeps an old overlay module after a deploy. The overlay reloads itself when that hash changes (src/served/overlay-sync.ts).
import "./page-assets.ts"; // the other check of the same build output: the pages' styles, font and pictures
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { servedSources } from "../scripts/lib/served.ts";
const out = ".cloudflare/output/v0/workers/default/assets";
const names = servedSources().map((m) => m.name);
for (const name of ["overlay", "chat", "arena-client", "parse", "hats", "pets", "cosmetics", "atlas", "upload"])
  assert.ok(names.includes(name), `src/served/ holds ${name}`);
const files = [...names.map((name) => name + ".js"), ...fs.readdirSync("public").filter((f) => f.endsWith(".html"))];
const refs: { f: string; name: string; v: string | undefined }[] = [];
for (const f of files) {
  assert.ok(fs.existsSync(path.join(out, f)), `${f} is in the build output`);
  const text = fs.readFileSync(path.join(out, f), "utf8");
  assert.doesNotMatch(text, /["']\.\/[\w-]+\.ts["']/, `${f} names no .ts module`);
  for (const [, name, v] of text.matchAll(/["']\.\/([\w-]+)\.js(?:\?v=([^"']*))?["']/g))
    // !: group 1 is not optional, so every match has it
    if (names.includes(name!)) refs.push({ f, name: name!, v });
}
assert.ok(
  refs.some((r) => r.f === "overlay.html" && r.name === "overlay"),
  "overlay.html loads overlay.js",
);
const redirectsPath = path.join(out, "_redirects");
assert.ok(fs.existsSync(redirectsPath), "_redirects is in the build output");
const redirects = fs.readFileSync(redirectsPath, "utf8").split(/\r?\n/);
for (const line of [
  "/o/:channel/:key /overlay?channel=:channel&arena=1&key=:key 302",
  "/o/:channel /overlay?channel=:channel&arena=1 302",
  "/o/:channel/ /overlay?channel=:channel&arena=1 302",
])
  assert.ok(redirects.includes(line), `_redirects has ${line}`);
assert.ok(
  refs.some((r) => r.f === "overlay-draw.js" && r.name === "cosmetics"),
  "overlay-draw.js imports cosmetics.js",
);
assert.ok(
  refs.some((r) => r.f === "upload.js" && r.name === "atlas"),
  "upload.js imports atlas.js",
);
assert.deepEqual(
  refs.filter((r) => !/^[0-9a-f]{10}$/.test(r.v ?? "")),
  [],
  "every served module reference carries ?v=<10 lowercase hex>",
);
assert.equal(new Set(refs.map((r) => r.v)).size, 1, "one version for all modules, so each loads once");
// Every built page carries the version meta the runtime loaders (src/ui.ts, src/admin/characters.ts) read.
const htmlFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? htmlFiles(full) : e.isFile() && e.name.endsWith(".html") ? [full] : [];
  });
const pages = htmlFiles(out);
assert.ok(pages.length >= 11, `build output has the pages (${pages.length})`);
for (const file of pages) {
  const text = fs.readFileSync(file, "utf8");
  const meta = /<meta name="served-version" content="([0-9a-f]{10})">/.exec(text)?.[1];
  // !: the overlay.html assert above passed, so refs has an entry
  assert.equal(meta, refs[0]!.v, `${path.relative(out, file)} carries the served version meta`);
}
// !: the overlay.html assert above passed, so refs has an entry
console.log(`PASS: ${refs.length} served module references carry ${refs[0]!.v}.`);
