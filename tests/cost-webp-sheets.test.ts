// Built sprite sheets as WebP: convertSheets (scripts/lib/webp-sheets.ts) rewrites each built /assets/<name>.png in
// place as lossless WebP with the same pixels. Each test works in its own temp folder with its own cache; no server,
// browser, port or build runs here. The header rule is read from public/_headers with the staging check's parser.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import sharp from "sharp";
import { headersFor, parseHeadersFile } from "../scripts/lib/staging-check.ts";
import { convertSheets } from "../scripts/lib/webp-sheets.ts";
import { makePng } from "./upload-helpers.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const DAY_AND_WEEK = "public, max-age=86400, stale-while-revalidate=604800";

type Pixel = (x: number, y: number) => readonly number[];
type Rgba = { data: Buffer; width: number; height: number };
type Encode = (png: Uint8Array) => Promise<Uint8Array>;

/** Changing colours, half-transparent pixels, and colour under alpha 0. */
const mixed: Pixel = (x, y) => {
  if (x % 5 === 0) return [200, 30 + y, 90, 0];
  if ((x + y) % 4 === 0) return [(x * 37) % 256, (y * 91) % 256, 17, 128];
  return [(x * 23 + y) % 256, (y * 53 + 7) % 256, (x * y) % 256, 255];
};

/** The RGBA the pixel function asks for, with the size. */
function wantFor(width: number, height: number, pixel: Pixel): Rgba {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4);
  return { data, width, height };
}

/** The RGBA bytes sharp reads from a picture, with its size. */
async function decode(bytes: Uint8Array): Promise<Rgba> {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Whether two byte arrays hold the same bytes. */
const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(a, b) === 0;

function assertSamePixels(actual: Rgba, want: Rgba, label: string): void {
  assert.equal(actual.width, want.width, `${label}: width`);
  assert.equal(actual.height, want.height, `${label}: height`);
  assert.ok(sameBytes(actual.data, want.data), `${label}: RGBA differs from the PNG`);
}

/** A fresh folder for one test, removed when the test ends. */
function tempDir(t: TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "webp-sheets-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Writes files under an out folder, making the folders they need. */
function writeFiles(out: string, files: Record<string, Uint8Array>): void {
  for (const [rel, bytes] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(out, rel)), { recursive: true });
    writeFileSync(path.join(out, rel), bytes);
  }
}

/** Every file under a folder, at any depth, as a full path. */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

/** The bytes of every file under out, keyed by its path relative to out. */
function snapshot(out: string): Map<string, Buffer> {
  return new Map(
    filesUnder(out).map((file) => [path.relative(out, file).split(path.sep).join("/"), readFileSync(file)]),
  );
}

const isWebp = (bytes: Uint8Array): boolean => Buffer.from(bytes.subarray(8, 12)).toString("latin1") === "WEBP";

/** The value under a key; a missing key fails the test. */
function must<V>(map: ReadonlyMap<string, V>, key: string): V {
  const value = map.get(key);
  if (value === undefined) throw new Error(`${key} is missing`);
  return value;
}

test("identical pixels: a converted sheet keeps width, height and RGBA, also under zero alpha", async (t) => {
  const dir = tempDir(t);
  const out = path.join(dir, "out");
  const png = makePng(40, 24, { pixel: mixed });
  writeFiles(out, { "assets/a.png": png });

  const result = await convertSheets(out, { cache: path.join(dir, "cache") });

  const bytes = readFileSync(path.join(out, "assets", "a.png"));
  assert.ok(isWebp(bytes), "bytes 8 to 12 must read WEBP");
  assertSamePixels(await decode(bytes), wantFor(40, 24, mixed), "a.png");
  assert.deepEqual(result, { sheets: 1, before: png.length, after: bytes.length });
});

test("which files are converted: only .png files directly in assets become WebP", async (t) => {
  const dir = tempDir(t);
  const out = path.join(dir, "out");
  const files: Record<string, Uint8Array> = {
    "assets/a.png": makePng(16, 12, { pixel: mixed }),
    "assets/b.png": makePng(8, 8),
    "assets/build/c.png": makePng(8, 8),
    "assets/idle/a.png": makePng(8, 8),
    "assets/thumb/a.png": makePng(8, 8),
    "og.png": makePng(8, 8),
    "apple-touch-icon.png": makePng(8, 8),
    "assets/characters.json": Buffer.from('{"characters":[]}'),
    "assets/license.txt": Buffer.from("license"),
  };
  writeFiles(out, files);
  const before = snapshot(out);

  await convertSheets(out, { cache: path.join(dir, "cache") });

  const after = snapshot(out);
  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort(), "no file is added or removed under out");
  for (const rel of Object.keys(files)) {
    if (rel === "assets/a.png" || rel === "assets/b.png") assert.ok(isWebp(must(after, rel)), `${rel} becomes WebP`);
    else assert.ok(sameBytes(must(after, rel), must(before, rel)), `${rel} keeps its bytes`);
  }
});

test("real sheets: knight and adventurer decode to their PNG's pixels and get smaller", async (t) => {
  const dir = tempDir(t);
  const out = path.join(dir, "out");
  const publicAssets = path.join(ROOT, "public", "assets");
  const names = ["knight.png", "adventurer.png"];
  const originals = new Map(names.map((name) => [name, readFileSync(path.join(publicAssets, name))]));
  const expected = new Map<string, Rgba>();
  for (const name of names) expected.set(name, await decode(must(originals, name)));
  mkdirSync(path.join(out, "assets"), { recursive: true });
  for (const name of names) copyFileSync(path.join(publicAssets, name), path.join(out, "assets", name));

  const result = await convertSheets(out, { cache: path.join(dir, "cache") });

  assert.equal(result.sheets, 2);
  for (const name of names) {
    const bytes = readFileSync(path.join(out, "assets", name));
    assert.ok(isWebp(bytes), `${name} becomes WebP`);
    assertSamePixels(await decode(bytes), must(expected, name), name);
    assert.ok(bytes.length < must(originals, name).length, `${name} is smaller than its PNG`);
  }
  for (const name of names)
    assert.ok(
      sameBytes(readFileSync(path.join(publicAssets, name)), must(originals, name)),
      `public/assets/${name} changed`,
    );
});

test("cache: a repeated convert reuses its entry, and a damaged entry never reaches the output", async (t) => {
  const dir = tempDir(t);
  const out = path.join(dir, "out");
  const cache = path.join(dir, "cache");
  const assetFile = path.join(out, "assets", "a.png");
  const png = makePng(40, 24, { pixel: mixed });
  const want = wantFor(40, 24, mixed);
  const putPng = (): void => writeFiles(out, { "assets/a.png": png });
  const throwing: Encode = async () => {
    throw new Error("the encoder must not run");
  };
  const otherPicture = await sharp(makePng(40, 24, { pixel: (x, y) => [(y * 9) % 256, x, 200, 255] }))
    .webp({ lossless: true, exact: true })
    .toBuffer();

  putPng();
  await convertSheets(out, { cache });
  const webp = readFileSync(assetFile);
  assert.ok(filesUnder(cache).length > 0, "the first convert writes a cache entry");

  putPng();
  await convertSheets(out, { cache, encode: throwing });
  assert.ok(sameBytes(readFileSync(assetFile), webp), "a cached entry gives the same output bytes");

  const damage: [kind: string, damaged: (bytes: Buffer) => Uint8Array][] = [
    ["cut to half", (bytes) => bytes.subarray(0, Math.floor(bytes.length / 2))],
    ["filled with random bytes", (bytes) => randomBytes(bytes.length)],
    ["emptied", () => new Uint8Array(0)],
    ["swapped for another picture", () => otherPicture],
  ];
  for (const [kind, damaged] of damage) {
    putPng();
    for (const file of filesUnder(cache)) writeFileSync(file, damaged(readFileSync(file)));
    await convertSheets(out, { cache });
    assertSamePixels(await decode(readFileSync(assetFile)), want, `a.png after a ${kind} cache entry`);

    putPng();
    await convertSheets(out, { cache, encode: throwing });
  }
});

test("failing encode: an encode error or a wrong result fails the build, names the file, and caches nothing", async (t) => {
  const dir = tempDir(t);
  const out = path.join(dir, "out");
  const cache = path.join(dir, "cache");
  const png = makePng(16, 12, { pixel: mixed });
  const want = wantFor(16, 12, mixed);
  writeFiles(out, { "assets/bad.png": png });
  const badFile = path.join(out, "assets", "bad.png");
  const toWebp = (picture: Uint8Array): Promise<Buffer> =>
    sharp(picture).webp({ lossless: true, exact: true }).toBuffer();
  const onePixelOff = makePng(16, 12, { pixel: (x, y) => (x === 3 && y === 4 ? [0, 0, 0, 255] : mixed(x, y)) });
  const alphaZeroOff = makePng(16, 12, { pixel: (x, y) => (x === 0 && y === 0 ? [1, 30, 90, 0] : mixed(x, y)) });

  await assert.rejects(
    convertSheets(out, {
      cache,
      encode: async () => {
        throw new Error("boom");
      },
    }),
    (err: Error) => err.message.includes("bad.png") && err.message.includes("boom"),
  );
  assert.ok(sameBytes(readFileSync(badFile), png), "bad.png keeps its PNG bytes");

  const wrong: [kind: string, encode: Encode][] = [
    ["a lossless WebP with one pixel changed", async () => toWebp(onePixelOff)],
    ["a WebP with only a colour under alpha 0 changed", async () => toWebp(alphaZeroOff)],
    ["the PNG itself", async (picture) => picture],
    ["a WebP of another size", async () => toWebp(makePng(8, 8))],
  ];
  for (const [kind, encode] of wrong) {
    // A normal convert below caches the right sheet; clear the cache so this encode really runs.
    rmSync(cache, { recursive: true, force: true });
    mkdirSync(cache, { recursive: true });
    await assert.rejects(convertSheets(out, { cache, encode }), (err: Error) => err.message.includes("bad.png"), kind);
    assert.ok(sameBytes(readFileSync(badFile), png), `bad.png keeps its PNG bytes after ${kind}`);

    await convertSheets(out, { cache });
    assertSamePixels(await decode(readFileSync(badFile)), want, `bad.png after ${kind}`);
    writeFiles(out, { "assets/bad.png": png });
  }
});

test("broken or missing sheets: a cut-off PNG names its file, and a folder with no PNG fails", async (t) => {
  const dir = tempDir(t);
  const cache = path.join(dir, "cache");
  const cut = makePng(16, 12, { pixel: mixed });
  const cutOut = path.join(dir, "cut");
  writeFiles(cutOut, { "assets/cut.png": cut.subarray(0, Math.floor(cut.length / 2)) });
  await assert.rejects(convertSheets(cutOut, { cache }), (err: Error) => err.message.includes("cut.png"));

  const emptyOut = path.join(dir, "empty");
  writeFiles(emptyOut, { "assets/characters.json": Buffer.from("{}"), "assets/build/x.png": makePng(8, 8) });
  await assert.rejects(convertSheets(emptyOut, { cache }));
});

test("header rule: /assets/<name>.png is served as image/webp with the same Cache-Control", () => {
  const rules = parseHeadersFile(readFileSync(path.join(ROOT, "public", "_headers"), "utf8"));
  const knight = headersFor(rules, "/assets/knight.png");
  assert.equal(knight["content-type"], "image/webp");
  assert.equal(knight["cache-control"], DAY_AND_WEEK);
  for (const site of [
    "/assets/idle/knight.png",
    "/assets/thumb/knight.webp",
    "/assets/characters.json",
    "/assets/build/x.png",
    "/og.png",
  ])
    assert.equal(headersFor(rules, site)["content-type"], undefined, `${site} gets no content-type from _headers`);
});

test("wired into the build: the plugin converts the client output only and prints its totals", async (t) => {
  const { default: config } = await import("../vite.config.ts");
  const { plugins = [] } = config({ command: "build", mode: "production" });
  const step = plugins.flat().find((p) => p && "name" in p && p.name === "webp-sheets");
  assert.ok(step && "closeBundle" in step && typeof step.closeBundle === "function", "the plugin is in the list");
  assert.equal(step.apply, "build", "the dev server keeps the PNGs");
  const { closeBundle } = step;
  const out = tempDir(t);
  const file = path.join(out, "assets", "a.png");
  const png = makePng(16, 12, { pixel: mixed });
  writeFiles(out, { "assets/a.png": png });
  const log = t.mock.method(console, "log", () => {});
  const build = async (name: string): Promise<void> => {
    await Reflect.apply(closeBundle, { environment: { name, config: { build: { outDir: out } } } }, []);
  };

  await build("pixfray");
  assert.ok(sameBytes(readFileSync(file), png), "the Worker's build converts nothing");
  await build("client");
  const webp = readFileSync(file);
  assert.ok(isWebp(webp), "the client build's sheet becomes WebP");
  const printed = log.mock.calls.map((call) => call.arguments.join(" "));
  assert.deepEqual(printed, [`webp-sheets: 1 sheets, ${png.length} -> ${webp.length} bytes`]);
});
