// Plays one 3D scene in two browsers and compares them: every graphics call, how frame callbacks are grouped, and the
// pictures drawn. Names the first difference. Needs no dev server.
// Runs on a cloud box, where Blood Browser is (bun run test:all:box); elsewhere it says so and stops.
import fs from "node:fs";
import path from "node:path";
import { build } from "vite";
import type { Match } from "./browser-match-page.ts";
import { makePng } from "./upload-helpers.ts";

declare const window: { match: Match };
const root = path.join(import.meta.dirname, "..");
// set in the two runs this file starts of itself, one per browser: where to write what that browser drew
const side = process.env.MATCH_SIDE;
if (!side && process.env.TEST_BROWSER !== "blood") {
  console.log("skipped: only a box run with Blood Browser has both browsers");
  process.exit(0);
}
const SIZE = 400;
// How far apart two pictures may be, per colour channel out of 255: smoothing of edges differs a little per renderer.
const MEAN = 1,
  FAR = 24,
  FAR_SHARE = 0.005;

if (side) {
  const { launchChrome } = await import("./chrome.ts");
  const built = await build({
    root,
    configFile: false,
    logLevel: "error",
    build: {
      write: false,
      minify: false,
      lib: { entry: root + "/tests/browser-match-page.ts", formats: ["iife"], name: "browserMatchPage" },
    },
  });
  const code = [built].flat().flatMap((x) => ("output" in x ? x.output : []))[0];
  if (code?.type !== "chunk") throw new Error("vite built no script");
  const browser = await launchChrome();
  const page = await (await browser.newContext({ viewport: { width: 800, height: 600 } })).newPage();
  const broken: string[] = [];
  page.on("pageerror", (e) => broken.push(e.message));
  await page.addScriptTag({ content: code.code });
  if (!(await page.evaluate(() => "match" in window))) throw new Error("the page script stopped: " + broken.join("; "));
  const start = Date.now();
  const scene = await page.evaluate(() => window.match.scene());
  const ms = Date.now() - start;
  const split = await page.evaluate(() => window.match.together());
  fs.writeFileSync(side, JSON.stringify({ ...scene, split, broken, ms }));
  await browser.close();
  process.exit(0);
}

type Result = Awaited<ReturnType<Match["scene"]>> & { split: number; broken: string[]; ms: number };
const { spawn } = await import("node:child_process");
fs.mkdirSync(root + "/screenshots", { recursive: true });
const run = async (browser: string): Promise<Result> => {
  const out = root + "/screenshots/match-" + browser + ".json";
  fs.rmSync(out, { force: true });
  const child = spawn(process.execPath, [import.meta.filename], {
    env: { ...process.env, TEST_BROWSER: browser, MATCH_SIDE: out, BROWSER_TURN: "held" },
    stdio: "inherit",
    timeout: 180_000,
  });
  const ended = await new Promise<number | string | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) => resolve(code ?? signal));
  });
  if (!fs.existsSync(out)) throw new Error(browser + " gave no result (exit " + ended + ")");
  // as: written by this file's own run above
  return JSON.parse(fs.readFileSync(out, "utf8")) as Result;
};
// both at once, in this process's turn: neither needs the other's result
const { takeTurn } = await import("./chrome.ts");
const leaveTurn = await takeTurn();
const [A, B] = await Promise.all([run("chromium"), run("blood")]);
await leaveTurn();
let bad = 0;
const say = (ok: boolean, what: string) => {
  if (!ok) bad++;
  console.log((ok ? "ok    " : "FAIL  ") + what);
};
for (const [name, r] of [
  ["chromium", A],
  ["blood", B],
] as const) {
  say(!r.broken.length, name + ": no page errors " + r.broken.join("; "));
  say(r.split === 0, name + ": callbacks of one frame run together (" + r.split + " of 40 frames split)");
  say(
    r.frames.flat().length > 1000,
    name + ": the scene drew, " + r.frames.flat().length + " graphics calls in " + r.ms + " ms",
  );
}
let first = "";
A.frames.some((calls, i) => {
  const other = B.frames[i] ?? [];
  const at = Array.from({ length: Math.max(calls.length, other.length) }).findIndex((_, k) => calls[k] !== other[k]);
  if (at >= 0) first = "frame " + i + ", call " + at + ": chromium " + calls[at] + " | blood " + other[at];
  return at >= 0;
});
say(!first, "the same graphics calls in every frame " + first);
const pixels = (p: string) => Buffer.from(p, "base64");
A.pictures.forEach((p, n) => {
  const x = pixels(p),
    y = pixels(B.pictures[n] ?? "");
  let sum = 0,
    far = 0;
  for (let i = 0; i < x.length; i++) {
    // !: i < x.length
    const d = Math.abs(x[i]! - (y[i] ?? 999));
    sum += d;
    if (d > FAR) far++;
  }
  const mean = sum / x.length,
    share = far / x.length;
  for (const [name, buf] of [
    ["chromium", x],
    ["blood", y],
  ] as const)
    fs.writeFileSync(
      root + "/screenshots/match-" + n + "-" + name + ".png",
      makePng(SIZE, SIZE, { pixel: (c, r) => [0, 1, 2].map((k) => buf[(r * SIZE + c) * 3 + k] ?? 0).concat(255) }),
    );
  const colours = new Set(x.toString("latin1").match(/[^]{3}/g)).size;
  say(
    mean <= MEAN && share <= FAR_SHARE && colours > 20,
    "picture " +
      n +
      ": mean difference " +
      mean.toFixed(3) +
      ", far off " +
      (share * 100).toFixed(3) +
      "%, " +
      colours +
      " colours",
  );
});
console.log(bad ? "browser match: " + bad + " differ" : "browser match: ok");
process.exit(bad ? 1 : 0);
