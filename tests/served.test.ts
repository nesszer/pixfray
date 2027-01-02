// The served modules step (scripts/lib/served.ts, vite.config.ts): import rewriting, the one ?v= hash, and the
// .js / .ts sources in src/served/.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { injectServedVersion, linkServed, servedSources, servedVersion, stripServed } from "../scripts/lib/served.ts";
import { servedUrl, servedVersionFromMeta, servedVersionFromPage } from "../src/served-version.ts";
import { CHAT_BOTS as SERVER_CHAT_BOTS } from "../server/chat-bots.ts";
import { CHAT_BOTS as OVERLAY_CHAT_BOTS } from "../src/served/chat-bots.ts";
import { overlayVersionFromHtml, overlayVersionFromUrl } from "../src/served/text.ts";

const NAMES = ["overlay", "hats", "arena-client"];

test("served imports: ./x.ts and ./x.js of a served module point at ./x.js?v=<hash>, keeping their quotes", () => {
  const v = "0123456789";
  assert.equal(
    linkServed(`import { drawHat } from "./hats.ts";\nimport { a } from './arena-client.js';`, NAMES, v),
    `import { drawHat } from "./hats.js?v=${v}";\nimport { a } from './arena-client.js?v=${v}';`,
  );
  assert.equal(
    linkServed('<script type="module" src="./overlay.js"></script>', NAMES, v),
    `<script type="module" src="./overlay.js?v=${v}"></script>`,
  );
});

test("served imports: other paths and unknown modules stay as written", () => {
  const text = [
    'fetch("./assets/characters.json");',
    'import x from "../hats.js";',
    'import y from "./three.js";',
    'import z from "./hats.mjs";',
    "const t = `./hats.js`;",
  ].join("\n");
  assert.equal(linkServed(text, NAMES, "0123456789"), text);
});

test("served imports: the dev server links without a version", () => {
  assert.equal(linkServed('import "./hats.ts";', NAMES, ""), 'import "./hats.js";');
  assert.equal(linkServed('import "./hats.js";', NAMES, ""), 'import "./hats.js";');
});

test("served code: types stripped, comments kept", async () => {
  assert.equal(
    await stripServed("pets.ts", '// Pets.\nexport const PETS: string[] = ["cat"];\n'),
    '// Pets.\nexport const PETS = ["cat"];\n',
  );
  assert.notEqual(
    await stripServed("pets.js", '// Pets!\nexport const PETS = ["cat"];\n'),
    await stripServed("pets.js", '// Pets.\nexport const PETS = ["cat"];\n'),
    "a changed comment changes the served code, so the version too",
  );
});

test("served version: 10 lowercase hex digits the overlay's own check reads, changing only with served code", async () => {
  const js = await stripServed("hats.js", "// Hats.\nexport const HATS = [1, 2];\n");
  const ts = await stripServed("hats.ts", "// Hats.\nexport const HATS: number[] = [1, 2];\n");
  assert.equal(ts, js, "a .ts source that only adds types serves the same code");
  const v = servedVersion([
    { name: "overlay", code: "export const o = 1;\n" },
    { name: "hats", code: js },
  ]);
  assert.match(v, /^[0-9a-f]{10}$/);
  assert.equal(
    servedVersion([
      { name: "hats", code: ts },
      { name: "overlay", code: "export const o = 1;\n" },
    ]),
    v,
    "the same code in any order or source language gives the same version",
  );
  assert.notEqual(
    servedVersion([
      { name: "overlay", code: "export const o = 2;\n" },
      { name: "hats", code: js },
    ]),
    v,
  );
  assert.notEqual(servedVersion([{ name: "hats", code: js }]), v, "a module added or removed changes it");
  assert.equal(
    servedVersion([
      { name: "overlay", code: 'import { HATS } from "./hats.ts";\n' },
      { name: "hats", code: js },
    ]),
    servedVersion([
      { name: "overlay", code: 'import { HATS } from "./hats.js";\n' },
      { name: "hats", code: js },
    ]),
    "a port that switches ./hats.js to ./hats.ts keeps the version",
  );
  const html = linkServed('<script type="module" src="./overlay.js"></script>', NAMES, v);
  assert.equal(overlayVersionFromHtml(html), v);
  assert.equal(overlayVersionFromUrl(`https://pixfray.xyz/overlay.js?v=${v}`), v);
});

test("served sources: .js and .ts in name order; one name with both is refused", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "served-"));
  for (const f of ["overlay.js", "hats.ts", "notes.md", "a.d.ts.map"]) writeFileSync(path.join(dir, f), "");
  assert.deepEqual(servedSources(dir), [
    { name: "hats", file: path.join(dir, "hats.ts") },
    { name: "overlay", file: path.join(dir, "overlay.js") },
  ]);
  writeFileSync(path.join(dir, "hats.js"), "");
  assert.throws(() => servedSources(dir), /hats\.js and hats\.ts would both be served as \/hats\.js/);
});

test("served modules import only other served modules: the browser loads each as /<name>.js, so ../ paths 404", () => {
  for (const { name, file } of servedSources()) {
    const code = readFileSync(file, "utf8");
    for (const [, a, b, c] of code.matchAll(
      /^\s*(?:import|export)\b[^;]*?from\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']/gm,
    )) {
      const spec = a ?? b ?? c;
      assert.match(spec ?? "", /^\.\/[\w-]+\.(?:ts|js)$/, `${name} imports ${spec}`);
    }
  }
});

test("the overlay's chat-bot list matches the server's", () => {
  assert.deepEqual([...OVERLAY_CHAT_BOTS].sort(), [...SERVER_CHAT_BOTS].sort());
});

test("served version meta: the build adds it before </head>, once; a page without a head fails the build", () => {
  const v = "0123456789";
  const html = "<!doctype html><html><head><title>x</title></head><body></body></html>";
  const got = injectServedVersion(html, v);
  assert.equal(
    got,
    `<!doctype html><html><head><title>x</title><meta name="served-version" content="${v}"></head><body></body></html>`,
  );
  assert.equal(injectServedVersion(got, v), got, "already there stays once");
  assert.equal(injectServedVersion(html, ""), html, "the dev server writes none");
  assert.throws(() => injectServedVersion("<html><body></body></html>", v), /no <\/head>/);
});

test("runtime loaders: a page's served-version meta gives /<name>.js?v=<hash>; missing or bad meta gives the plain URL", () => {
  assert.equal(servedVersionFromMeta("0123456789"), "0123456789");
  assert.equal(servedVersionFromMeta(" 0123456789\n"), "0123456789");
  assert.equal(servedVersionFromMeta(""), "");
  assert.equal(servedVersionFromMeta(null), "");
  assert.equal(servedVersionFromMeta("abc"), "");
  assert.equal(servedVersionFromMeta("0123456789x"), "");
  assert.equal(servedVersionFromMeta("012345678Z"), "");
  assert.equal(servedUrl("hats", "0123456789"), "/hats.js?v=0123456789");
  assert.equal(servedUrl("upload", "0123456789"), "/upload.js?v=0123456789");
  assert.equal(servedUrl("hats", ""), "/hats.js");
  assert.equal(servedVersionFromPage(), "", "no DOM (node tests) means no version");
});
