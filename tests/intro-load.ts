// Checks the /play/ page intro as a visitor gets it. It measures what loads before the arena's first 3D frame, that the
// arena uploads the same geometry and makes the same draw calls (at a fixed random seed; it does not see where a fighter
// stands, which way it faces, colours, lights or the camera: those are uniforms) and that a missing fighter picture
// or characters.json still starts the arena. Send and the sound button are checked too. Needs no dev server: it builds
// intro/index.html into a temp folder and serves that plus public/.
// Usage: node tests/intro-load.ts                  run every check, exit 1 if one fails
//        node tests/intro-load.ts --record         print the geometry and draw call snapshots as JSON, for tests/fixtures/intro-draw.json
//        node tests/intro-load.ts --block=<regex>  block matching requests on the pages it compares (shows the comparison notices a gap)
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { Browser, CDPSession, Page } from "@playwright/test";
import { build } from "vite";
import { launchChrome } from "./chrome.ts";

const root = path.join(import.meta.dirname, "..");
const fixturePath = path.join(root, "tests/fixtures/intro-draw.json");
const args = process.argv.slice(2);
const recording = args.includes("--record");
const blockArg = args.find((a) => a.startsWith("--block="))?.slice("--block=".length);
const KB = 1024;
const SETTLE_FRAMES = 3; // whole drawn frames, not a time: without a graphics card one frame can take over a second
const WAIT_MS = 120_000;
const sizes = {
  "1440x900": { width: 1440, height: 900 },
  "390x844": { width: 390, height: 844 },
};

type Snapshot = { buffers: string[]; draws: string[] };
type Fixture = Record<string, Record<"idle" | "sent", Snapshot>>;
type NetEvent = {
  requestId: string;
  request?: { url: string };
  encodedDataLength?: number;
};

// Runs inside the page before its scripts: a fixed random seed, and a log of every buffer upload and draw call.
const SCENE = `(() => {
  const scene = { uploads: [], draws: [], frames: 0, frame: [] };
  window.__scene = scene;
  Math.random = () => 0.37;
  // A drawn frame is one animation callback that made a draw call: scene.frame holds that frame's calls, all of them.
  const nextFrame = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) =>
    nextFrame((ts) => {
      const from = scene.draws.length;
      callback(ts);
      if (scene.draws.length === from) return;
      scene.frame = scene.draws.slice(from);
      scene.frames++;
    });
  const hash = (view) => {
    let h1 = 2166136261, h2 = 5381;
    for (let i = 0; i < view.length; i++) {
      h1 = Math.imul(h1 ^ view[i], 16777619);
      h2 = (Math.imul(h2, 33) + view[i]) | 0;
    }
    return view.length + ":" + (h1 >>> 0) + ":" + (h2 >>> 0);
  };
  const gl = WebGL2RenderingContext.prototype;
  for (const name of ["bufferData", "bufferSubData"]) {
    const original = gl[name];
    gl[name] = function (...args) {
      const data = name === "bufferData" ? args[1] : args[2];
      let key = "size " + String(data);
      if (ArrayBuffer.isView(data)) key = hash(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      else if (data instanceof ArrayBuffer) key = hash(new Uint8Array(data));
      scene.uploads.push(name + " " + args[0] + " " + key);
      return original.apply(this, args);
    };
  }
  for (const name of Object.getOwnPropertyNames(gl)) {
    if (!/^draw(Arrays|Elements|RangeElements)/.test(name)) continue;
    const original = gl[name];
    gl[name] = function (...args) {
      scene.draws.push(name + "(" + args.join(",") + ")");
      return original.apply(this, args);
    };
  }
})();`;

const IS_3D = "document.getElementById('picture').classList.contains('is-3d')";

async function settle(page: Page) {
  const from = (await page.evaluate("window.__scene.frames")) as number; // as: a count set by SCENE
  await page.waitForFunction("window.__scene.frames >= " + (from + SETTLE_FRAMES), undefined, { timeout: WAIT_MS });
}
// "3x call" for each different draw call of a frame
function tally(list: string[]): string[] {
  const counts = new Map<string, number>();
  for (const item of list) counts.set(item, (counts.get(item) ?? 0) + 1);
  return [...counts].map(([item, n]) => n + "x " + item).sort();
}
const uniqSorted = (list: string[]) => [...new Set(list)].sort();

function readFixture(): Fixture {
  try {
    // as: written by --record in this shape
    return JSON.parse(fs.readFileSync(fixturePath, "utf8")) as Fixture;
  } catch (error) {
    throw new Error(
      "tests/fixtures/intro-draw.json cannot be read: " + (error instanceof Error ? error.message : error),
    );
  }
}

// One line on what differs between two sorted lists; empty when they match.
function differs(label: string, expected: string[], actual: string[]): string {
  const missing = expected.filter((x) => !actual.includes(x)).length;
  const extra = actual.filter((x) => !expected.includes(x)).length;
  if (!missing && !extra) return "";
  return (
    label +
    ": " +
    missing +
    " expected entries missing, " +
    extra +
    " unexpected (" +
    actual.length +
    " found, " +
    expected.length +
    " expected)"
  );
}

async function grab(page: Page): Promise<Snapshot> {
  const raw = (await page.evaluate(
    "({ buffers: window.__scene.uploads.slice(), draws: window.__scene.frame.slice() })",
    // as: the object literal in the string above
  )) as Snapshot;
  return { buffers: uniqSorted(raw.buffers), draws: tally(raw.draws) };
}

// Opens the /play/ page at a size, waits for the first 3D frame, then takes a snapshot 3 drawn frames later and another after Send.
async function capture(browser: Browser, origin: string, size: { width: number; height: number }, block?: RegExp) {
  const context = await browser.newContext({ viewport: size, reducedMotion: "reduce" });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    if (block) await page.route(block, (route) => route.abort());
    await page.addInitScript(SCENE);
    await page.goto(origin + "/play/");
    await page.waitForFunction(IS_3D, undefined, { timeout: WAIT_MS });
    await settle(page);
    const idle = await grab(page);
    await page.click("#send");
    await settle(page);
    const sent = await grab(page);
    return { idle, sent, errors };
  } finally {
    await context.close();
  }
}

async function loadCheck(browser: Browser, origin: string): Promise<string> {
  const context = await browser.newContext({ viewport: sizes["1440x900"] });
  try {
    const page = await context.newPage();
    const cdp: CDPSession = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    const asked = new Map<string, { path: string; bytes: number }>();
    cdp.on("Network.requestWillBeSent", (e: NetEvent) => {
      const url = e.request?.url ?? "";
      if (url.startsWith(origin)) asked.set(e.requestId, { path: new URL(url).pathname, bytes: 0 });
    });
    cdp.on("Network.loadingFinished", (e: NetEvent) => {
      const r = asked.get(e.requestId);
      if (r) r.bytes = e.encodedDataLength ?? 0;
    });
    await page.goto(origin + "/play/");
    await page.waitForFunction(IS_3D, undefined, { timeout: WAIT_MS });
    const before = [...asked.values()];
    const paths = before.map((r) => r.path);
    // fighter pictures only: the page's own still and background pictures are not part of this limit
    const pictures = before.filter((r) => /^\/assets\/(idle\/)?[^/]+\.png$/.test(r.path));
    const pictureBytes = pictures.reduce((sum, r) => sum + r.bytes, 0);
    assert.ok(!paths.includes("/assets/characters.json"), "characters.json was requested before the first 3D frame");
    const sheets = paths.filter((p) => /^\/assets\/[^/]+\.png$/.test(p));
    assert.deepEqual(sheets, [], "full sprite sheets requested before the first 3D frame: " + sheets.join(" "));
    assert.ok(
      pictureBytes < 60 * KB,
      "fighter pictures before the first 3D frame: " + Math.round(pictureBytes / KB) + " KB (limit 60 KB)",
    );
    return paths.length + " requests, " + pictures.length + " pictures, " + Math.round(pictureBytes / KB) + " KB";
  } finally {
    await context.close();
  }
}

async function sceneCheck(browser: Browser, origin: string, fixture: Fixture, block?: RegExp): Promise<string> {
  const problems: string[] = [];
  for (const [label, size] of Object.entries(sizes)) {
    const got = await capture(browser, origin, size, block);
    if (got.errors.length) problems.push(label + " page errors: " + got.errors.join("; "));
    const want = fixture[label];
    if (!want) throw new Error("the fixture has no " + label + " entry");
    for (const step of ["idle", "sent"] as const) {
      for (const kind of ["buffers", "draws"] as const) {
        const line = differs(label + " " + step + " " + kind, want[step][kind], got[step][kind]);
        if (line) problems.push(line);
      }
    }
  }
  if (problems.length) throw new Error(problems.join(" | "));
  return "1440x900 and 390x844 match the fixture (idle and after Send)";
}

// A 1440x900 page with reduced motion, its page errors collected, and the requests matching `block` aborted.
async function openAt1440(browser: Browser, block?: RegExp) {
  const context = await browser.newContext({ viewport: sizes["1440x900"], reducedMotion: "reduce" });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  if (block) await page.route(block, (route) => route.abort());
  return { context, page, errors };
}

async function knightCheck(browser: Browser, origin: string, fixture: Fixture): Promise<string> {
  const { context, page, errors } = await openAt1440(browser, /\/assets\/(idle\/)?knight\.png/);
  try {
    await page.addInitScript(SCENE);
    await page.goto(origin + "/play/");
    await page.waitForFunction(IS_3D, undefined, { timeout: WAIT_MS });
    await settle(page);
    const got = await grab(page);
    // one colour upload per fighter, 12 bytes a cube: the five others, then the knight
    const colours = (bytes: number[]) =>
      // readFixture() throws unless the fixture has a 1440x900 entry, so the ! here is safe
      fixture["1440x900"]!.idle.buffers.filter((x) => bytes.some((n) => x.startsWith("bufferData 34962 " + n + ":")));
    const others = colours([38184, 29040, 6144, 7608, 8784]);
    const knight = colours([73032]);
    assert.equal(others.length, 5, "the fixture has one colour upload for each of the other five fighters");
    assert.equal(knight.length, 1, "the fixture has one colour upload for the knight");
    const seen = got.buffers.filter((x) => others.includes(x));
    const line = differs("the other five fighters with the knight picture blocked", others, seen);
    assert.equal(line, "", line);
    // knight[0] exists: the length check above fails first when it does not
    assert.ok(!got.buffers.includes(knight[0]!), "the knight was drawn although its picture was blocked");
    assert.deepEqual(errors, [], "page errors");
    return "the other five fighters uploaded with the knight picture blocked, no page error";
  } finally {
    await context.close();
  }
}

async function catalogCheck(browser: Browser, origin: string, fixture: Fixture): Promise<string> {
  const { context, page, errors } = await openAt1440(browser, /\/assets\/characters\.json/);
  try {
    await page.addInitScript(SCENE);
    await page.goto(origin + "/play/");
    await page.waitForFunction(IS_3D, undefined, { timeout: WAIT_MS });
    await settle(page);
    const got = await grab(page);
    // the fixture has both sizes
    const line = differs("uploads with characters.json blocked", fixture["1440x900"]!.idle.buffers, got.buffers);
    assert.equal(line, "", line);
    assert.deepEqual(errors, [], "page errors");
    return "all six fighters uploaded with characters.json blocked";
  } finally {
    await context.close();
  }
}

async function controlsCheck(browser: Browser, origin: string): Promise<string> {
  const { context, page, errors } = await openAt1440(browser);
  try {
    await page.goto(origin + "/play/");
    await page.waitForFunction("document.getElementById('loader').classList.contains('is-done')", undefined, {
      timeout: WAIT_MS,
    });
    await page.click("#send");
    await page.waitForFunction(
      "(document.getElementById('roll').textContent || '').trim().toLowerCase().startsWith('kai wins')",
      undefined,
      { timeout: WAIT_MS },
    );
    const roll = (await page.textContent("#roll")) ?? "";
    await page.click("#sound");
    await page.waitForFunction("document.getElementById('sound').getAttribute('aria-pressed') === 'true'", undefined, {
      timeout: 10_000,
    });
    assert.deepEqual(errors, [], "page errors");
    return 'roll says "' + roll.trim() + '", sound button on, no page error';
  } finally {
    await context.close();
  }
}

// A hanging /api/picker must not block the 3D duel: main.ts starts after the picker timeout, and the picker rows
// and search appear when the held request later answers.
async function hangingPickerCheck(browser: Browser, origin: string): Promise<string> {
  const context = await browser.newContext({ viewport: sizes["1440x900"], reducedMotion: "reduce" });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/picker", async (route) => {
    await held;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        channels: [
          { login: "alpha", top: [] },
          { login: "beta", top: [] },
        ],
        catalog: [],
      }),
    });
  });
  try {
    await page.goto(origin + "/play/");
    // the timeout starts main.ts even though the picker request never answered
    await page.waitForFunction(IS_3D, undefined, { timeout: 15_000 });
    const before = await page.locator("#channel-list li[data-login]").count();
    assert.equal(before, 0, "picker rows wait for the held request");
    release();
    await page.waitForFunction("document.querySelectorAll('#channel-list li[data-login]').length === 2", undefined, {
      timeout: 10_000,
    });
    await page.fill("#channel-q", "alp");
    const shown = await page.locator("#channel-list li[data-login]:not([hidden])").count();
    assert.equal(shown, 1, "search filters the late picker rows");
    assert.deepEqual(errors, [], "page errors");
    return "3D started with a hanging picker, then rows and search worked";
  } finally {
    release();
    await context.close();
  }
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pixfray-intro-load-"));
  let server: http.Server | undefined;
  let browser: Browser | undefined;
  try {
    await build({
      root,
      configFile: false,
      logLevel: "error",
      publicDir: false,
      build: { outDir: tmp, emptyOutDir: true, rollupOptions: { input: path.join(root, "intro/index.html") } },
    });
    const dirs = [tmp, path.join(root, "public")];
    server = http.createServer((req, res) => {
      const pathname = decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
      const rel = pathname === "/play/" ? "/intro/index.html" : pathname;
      for (const dir of dirs) {
        const file = path.join(dir, rel);
        if (!file.startsWith(dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) continue;
        res.writeHead(200, { "content-type": contentType(file), "cache-control": "no-store" });
        res.end(fs.readFileSync(file));
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    // set just above
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
    // a TCP server's address is an object
    const origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    browser = await launchChrome();

    if (recording) {
      const out: Record<string, { idle: Snapshot; sent: Snapshot }> = {};
      for (const [label, size] of Object.entries(sizes)) {
        const got = await capture(browser, origin, size);
        out[label] = { idle: got.idle, sent: got.sent };
      }
      console.log(JSON.stringify(out, null, 1));
      return;
    }

    const block = blockArg ? new RegExp(blockArg) : undefined;
    const b = browser;
    const checks: [string, () => Promise<string>][] = [
      ["load before the first 3D frame", () => loadCheck(b, origin)],
      ["same geometry and draw calls at 1440x900 and 390x844", () => sceneCheck(b, origin, readFixture(), block)],
      ["knight picture blocked", () => knightCheck(b, origin, readFixture())],
      ["characters.json blocked, six fighters", () => catalogCheck(b, origin, readFixture())],
      ["controls: Send, sound button", () => controlsCheck(b, origin)],
      ["hanging picker still starts 3D", () => hangingPickerCheck(b, origin)],
    ];
    let failed = 0;
    for (const [name, run] of checks) {
      try {
        console.log("PASS " + name + ": " + (await run()));
      } catch (error) {
        failed++;
        console.log("FAIL " + name + ": " + (error instanceof Error ? error.message : String(error)));
      }
    }
    if (failed) process.exitCode = 1;
  } finally {
    await browser?.close();
    server?.close();
    server?.closeAllConnections();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function contentType(file: string): string {
  const types: Record<string, string> = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".png": "image/png",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
    ".ico": "image/x-icon",
  };
  return types[path.extname(file)] ?? "application/octet-stream";
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
