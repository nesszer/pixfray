// Measures the /play/ page intro the way a visitor gets it, over the built site (.cloudflare/output/v0/workers/default/assets).
// Each case runs Chrome with a CPU throttle and, for "slow 4G", a network throttle (1600 kbps down, 150 ms). Per run it
// prints one line: time to the first 3D frame (#picture gets is-3d), the picture step (loader 50% to 90%), the longest
// freeze and the total blocking time (longtask entries, 50 ms each counted past 50 ms), the JS ms and draw calls per
// frame over an idle window, the KB loaded before the first 3D frame (all, and PNG pictures), and page errors. A median
// line per case follows. Draw calls are counted but not drawn unless --draws is given, because a box has no graphics card.
// It needs a build first (bun run build). It runs on a box:
//   box run "bun install --frozen-lockfile && bun run build && node tests/intro-bench.ts"
// Usage: node tests/intro-bench.ts [--runs N] [--draws]   (3 runs per case by default)
// Exit 1 when a run never reaches the first 3D frame or has a page error.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import type { Browser } from "@playwright/test";
import { launchChrome } from "./chrome.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const assets = path.join(root, ".cloudflare", "output", "v0", "workers", "default", "assets");
const IDLE_MS = 2500; // the window that measures JS and draw calls per frame once the arena is up
const FIRST_FRAME_WAIT_MS = 120_000;
const LONGTASK_MS = 50; // a longtask blocks for its length past this
const BLOCKED = /\/assets\/(idle\/)?knight\.png|\/assets\/characters\.json/; // the knight-blocked case

function argValue(name: string): string | undefined {
  const at = process.argv.indexOf("--" + name);
  return at < 0 ? undefined : process.argv[at + 1];
}
const runs = Number(argValue("runs") ?? 3);
if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs takes a whole number of 1 or more");
const drawReal = process.argv.includes("--draws");

type Case = {
  name: string;
  cpu: number; // CPU slowdown factor
  slow: boolean; // slow 4G network
  viewport: { width: number; height: number };
  dpr: number;
  blocked: boolean; // the knight picture and characters.json fail to load
};
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const CASES: Case[] = [
  { name: "fast-cpu1", cpu: 1, slow: false, viewport: DESKTOP, dpr: 1, blocked: false },
  { name: "fast-cpu6", cpu: 6, slow: false, viewport: DESKTOP, dpr: 1, blocked: false },
  { name: "slow4g-cpu1", cpu: 1, slow: true, viewport: DESKTOP, dpr: 1, blocked: false },
  { name: "slow4g-cpu6-phone", cpu: 6, slow: true, viewport: PHONE, dpr: 2, blocked: false },
  { name: "slow4g-cpu1-blocked", cpu: 1, slow: true, viewport: DESKTOP, dpr: 1, blocked: true },
];

// Static server over the built site. "/play/" is intro/index.html. Text files go out as brotli.
const TYPES = new Map<string, string>([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".webp", "image/webp"],
  [".woff2", "font/woff2"],
  [".ico", "image/x-icon"],
]);
const BROTLI = new Set([".html", ".js", ".css", ".json", ".svg"]);
const cache = new Map<string, Buffer>();
function serve(req: http.IncomingMessage, res: http.ServerResponse) {
  let rel = new URL(req.url ?? "/", "http://bench").pathname;
  if (rel === "/play/") rel = "/intro/index.html";
  if (rel.endsWith("/")) rel += "index.html";
  const file = path.join(assets, rel);
  if (!file.startsWith(assets + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.statusCode = 404;
    res.end();
    return;
  }
  const ext = path.extname(file);
  let body = cache.get(file);
  if (!body) {
    body = fs.readFileSync(file);
    if (BROTLI.has(ext)) body = zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } });
    cache.set(file, body);
  }
  res.setHeader("content-type", TYPES.get(ext) ?? "application/octet-stream");
  if (BROTLI.has(ext)) res.setHeader("content-encoding", "br");
  res.setHeader("cache-control", "max-age=600");
  res.end(body);
}

// Runs inside the page before its scripts. SKIP_DRAWS is set in front of it. It counts draw calls and rAF callbacks,
// keeps the longtasks and the loader's percent times, and stamps the first 3D frame.
const INSTRUMENT = `
const S = { marks: {}, longtasks: [], draws: 0, rafCount: 0, rafMs: 0 };
window.__bench = S;
performance.setResourceTimingBufferSize(1000);
const proto = WebGL2RenderingContext.prototype;
for (const key of Object.getOwnPropertyNames(proto)) {
  const desc = Object.getOwnPropertyDescriptor(proto, key);
  if (key === "constructor" || !desc || typeof desc.value !== "function") continue;
  const original = desc.value;
  const isDraw = /^draw(Arrays|Elements|RangeElements)/.test(key);
  Object.defineProperty(proto, key, {
    ...desc,
    value: function (...args) {
      if (isDraw) {
        S.draws++;
        if (SKIP_DRAWS) return undefined;
      }
      return original.apply(this, args);
    },
  });
}
const textSetter = Object.getOwnPropertyDescriptor(Node.prototype, "textContent");
Object.defineProperty(Node.prototype, "textContent", {
  ...textSetter,
  set(value) {
    if (this.id === "loader-pct" && S.marks[String(value)] === undefined) S.marks[String(value)] = performance.now();
    textSetter.set.call(this, value);
  },
});
new MutationObserver(() => {
  const picture = document.getElementById("picture");
  if (picture && picture.classList.contains("is-3d") && S.marks.is3d === undefined) S.marks.is3d = performance.now();
}).observe(document, { subtree: true, attributes: true, attributeFilter: ["class"] });
new PerformanceObserver((list) => {
  for (const e of list.getEntries()) S.longtasks.push([e.startTime, e.duration]);
}).observe({ type: "longtask", buffered: true });
const nativeRaf = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (callback) =>
  nativeRaf((time) => {
    const t0 = performance.now();
    try {
      callback(time);
    } finally {
      S.rafMs += performance.now() - t0;
      S.rafCount++;
    }
  });
`;

const REACHED = "Boolean(window.__bench && window.__bench.marks.is3d !== undefined)";
const READ = `({
  marks: window.__bench.marks,
  longtasks: window.__bench.longtasks,
  resources: performance.getEntriesByType("resource").map((e) => ({ name: e.name, end: e.responseEnd, bytes: e.transferSize })),
})`;
const IDLE = `new Promise((done) => {
  const S = window.__bench;
  const at = { frames: S.rafCount, ms: S.rafMs, draws: S.draws };
  setTimeout(() => done({ frames: S.rafCount - at.frames, jsMs: S.rafMs - at.ms, draws: S.draws - at.draws }), ${IDLE_MS});
})`;

type Snapshot = {
  marks: Record<string, number>;
  longtasks: [number, number][];
  resources: { name: string; end: number; bytes: number }[];
};
type Idle = { frames: number; jsMs: number; draws: number };
type Result = {
  case: string;
  run: number;
  reached: boolean;
  first3d: number;
  picture: number;
  longest: number;
  tbt: number;
  idleJs: number;
  idleDraws: number;
  totalKb: number;
  pictureKb: number;
  errors: string[];
};

async function runOnce(browser: Browser, origin: string, c: Case, run: number): Promise<Result> {
  const context = await browser.newContext({
    viewport: c.viewport,
    deviceScaleFactor: c.dpr,
    reducedMotion: "no-preference",
  });
  const errors: string[] = [];
  const empty: Result = {
    case: c.name,
    run,
    reached: false,
    first3d: NaN,
    picture: NaN,
    longest: NaN,
    tbt: NaN,
    idleJs: NaN,
    idleDraws: NaN,
    totalKb: NaN,
    pictureKb: NaN,
    errors,
  };
  try {
    await context.addInitScript({ content: "const SKIP_DRAWS = " + String(!drawReal) + ";\n" + INSTRUMENT });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(error.message));
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    if (c.slow)
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 150,
        downloadThroughput: (1600 * 1000) / 8,
        uploadThroughput: (1600 * 1000) / 16,
      });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: c.cpu });
    if (c.blocked) await page.route(BLOCKED, (route) => route.abort());
    await page.goto(origin + "/play/", { waitUntil: "commit" });
    const reached = await page.waitForFunction(REACHED, undefined, { timeout: FIRST_FRAME_WAIT_MS, polling: 100 }).then(
      () => true,
      () => false,
    );
    if (!reached) return empty;
    const idle = await page.evaluate<Idle>(IDLE);
    const snap = await page.evaluate<Snapshot>(READ);
    const first = snap.marks.is3d ?? NaN;
    const longtasks = snap.longtasks.map(([, duration]) => duration);
    const before = snap.resources.filter((r) => r.end <= first);
    const pictures = before.filter((r) => new URL(r.name).pathname.endsWith(".png"));
    const sumBytes = (list: { bytes: number }[]) => list.reduce((a, r) => a + r.bytes, 0);
    return {
      case: c.name,
      run,
      reached: true,
      first3d: first,
      picture: (snap.marks["90%"] ?? NaN) - (snap.marks["50%"] ?? NaN),
      longest: Math.max(0, ...longtasks),
      tbt: longtasks.reduce((a, d) => a + Math.max(0, d - LONGTASK_MS), 0),
      idleJs: idle.frames ? idle.jsMs / idle.frames : NaN,
      idleDraws: idle.frames ? idle.draws / idle.frames : NaN,
      totalKb: sumBytes(before) / 1024,
      pictureKb: sumBytes(pictures) / 1024,
      errors,
    };
  } finally {
    await context.close();
  }
}

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[sorted.length >> 1] ?? NaN;
}
const f0 = (n: number) => (Number.isFinite(n) ? n.toFixed(0) : "none");
const f2 = (n: number) => (Number.isFinite(n) ? n.toFixed(2) : "none");

function line(r: Result): string {
  if (!r.reached) return `case=${r.case} run=${r.run} NO FIRST 3D FRAME errors=${r.errors.length}`;
  return [
    `case=${r.case}`,
    `run=${r.run}`,
    `first3d_ms=${f0(r.first3d)}`,
    `picture_ms=${f0(r.picture)}`,
    `longest_ms=${f0(r.longest)}`,
    `tbt_ms=${f0(r.tbt)}`,
    `idle_js_ms_per_frame=${f2(r.idleJs)}`,
    `idle_draws_per_frame=${f2(r.idleDraws)}`,
    `total_kb=${f0(r.totalKb)}`,
    `picture_kb=${f0(r.pictureKb)}`,
    `errors=${r.errors.length}`,
  ].join(" ");
}

const server = http.createServer(serve);
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const address = server.address();
if (!address || typeof address === "string") throw new Error("the static server has no port");
const origin = `http://127.0.0.1:${address.port}`;

const browser = await launchChrome();
const results: Result[] = [];
let failed = false;
try {
  console.log(
    `intro bench: ${runs} run(s) per case, ${drawReal ? "drawing for real" : "draw calls counted, not drawn"}, 1 build of ${path.relative(root, assets)}`,
  );
  for (const c of CASES) {
    for (let run = 1; run <= runs; run++) {
      const r = await runOnce(browser, origin, c, run);
      results.push(r);
      console.log(line(r));
      if (!r.reached || r.errors.length > 0) failed = true;
    }
  }
  console.log(
    "medians per case (first3d, picture step, longest freeze, blocking, total KB, picture KB, idle JS ms/frame, idle draws/frame):",
  );
  for (const c of CASES) {
    const rows = results.filter((r) => r.case === c.name && r.reached);
    if (rows.length === 0) continue;
    const med = (pick: (r: Result) => number) => median(rows.map(pick));
    console.log(
      [
        `case=${c.name}`,
        `first3d_ms=${f0(med((r) => r.first3d))}`,
        `picture_ms=${f0(med((r) => r.picture))}`,
        `longest_ms=${f0(med((r) => r.longest))}`,
        `tbt_ms=${f0(med((r) => r.tbt))}`,
        `total_kb=${f0(med((r) => r.totalKb))}`,
        `picture_kb=${f0(med((r) => r.pictureKb))}`,
        `idle_js_ms_per_frame=${f2(med((r) => r.idleJs))}`,
        `idle_draws_per_frame=${f2(med((r) => r.idleDraws))}`,
      ].join(" "),
    );
  }
} finally {
  await browser.close();
  server.close();
}
process.exitCode = failed ? 1 : 0;
