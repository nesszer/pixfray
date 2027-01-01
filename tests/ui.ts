// Lane B UI test: viewer dashboard ("/") and mod controls ("/admin/") at 1280px and 390px.
// Signed-out runs against the real local server (`bunx cf dev` / vite); signed-in states stub /api/* with page.route.
// Usage: MINI_BASE_URL=http://127.0.0.1:5193 node tests/ui.ts
import { launchLight } from "./light-chrome.ts";
import type { Browser, BrowserContext, Locator, Page, Route } from "@playwright/test";
import assert from "node:assert/strict";
import { enforceCsp } from "./csp-helper.ts";
import { b64, makePng } from "./upload-helpers.ts";
import type { Loose } from "./fakes.ts";
import { MODEL_URL } from "../src/tap-files.ts";
import { POSE_MODEL_URL } from "../src/pose-files.ts";
import { ACCEPT_MS, DUEL_TIMEOUT_MS } from "../src/admin/chat-lines.ts";
import { TERMS_VERSION } from "../server/terms-version.ts";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { FAST, JOBS_PER_BOX, REPORT, missedLines, picks, readSelection, timeLine } from "../scripts/lib/ui-box.ts";
const base = process.env.MINI_BASE_URL || "http://127.0.0.1:5173";
const shots = fileURLToPath(new URL("../screenshots", import.meta.url));
fs.mkdirSync(shots, { recursive: true });
// The tests this run picks: by source line (arguments), by shard (UI_SHARD=i/n), or all of them. A bad
// selection ends the run here, before Chrome starts or takes the browser turn.
const selection = (() => {
  try {
    return readSelection(process.argv.slice(2), process.env, fs.readFileSync(fileURLToPath(import.meta.url), "utf8"));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(2);
  }
})();
// A cloud box has no GPU and draws WebGL on the CPU: one frame can take 2 s there (measured).
const softGpu = process.platform === "linux";
// A box has no mouse, so its Chrome must be told to report one, as on a desktop.
const BOX_FLAGS = [
  "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
];
// One Chrome per test that can run at once where the CPU does the drawing: tabs of one Chrome share its graphics process,
// so a page beside another 3D tab waits its turn for every question it asks (1.5 s became 10 to 20 s, measured on the box).
const jobs = Math.max(1, Number(process.env.UI_JOBS) || JOBS_PER_BOX);
const browsers = await Promise.all(
  Array.from({ length: softGpu ? jobs : 1 }, () => launchLight(softGpu ? BOX_FLAGS : [])),
);
const idle = [...browsers];
const errors: string[] = [];
// The init script's WebSocket stub keeps each socket the page opens on window.__sockets (not in lib.dom). onmessage is
// the handler the page assigns, so a test can hand one socket a frame the way the server would.
type StubWindow = { __sockets: { url: string; onmessage?: (e: { data: string }) => void }[] };
type Size = { name: string; width: number; height: number };
const sizes: [Size, Size] = [
  { name: "1280", width: 1280, height: 900 },
  { name: "390", width: 390, height: 844 },
];
const now = Date.now();
const json = (route: Route, data: unknown, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
const user = { id: "1001", login: "viewer_one", displayName: "Viewer_One" };
const mod = { id: "2002", login: "mod_two", displayName: "Mod_Two" };
const config = {
  enabled: true,
  maxHp: 100,
  maxDuels: 5,
  challengeTimeoutMs: 60000,
  inactivityMs: 45000,
  respawnMs: 3000,
  rematchDelayMs: 30000,
  streamDelayMs: 6000,
  sharedCooldownMs: 1000,
  initialElo: 1000,
  eloK: 24,
  pairRankedPerStream: 0,
  checkinPoints: 1,
  streakBonus: true,
  maxStatLevel: 16,
  winDollars: 5,
  lossDollars: 3,
  giveEnabled: true,
  giveMinDuels: 5,
  reminderMin: 0,
  botEnabled: true,
  lootEveryMin: 30,
  lootWindowSec: 60,
  lootStreamerLuck: 100,
  lootOwnedCommon: 25,
  lootOwnedRare: 50,
  lootOverlay: true,
  overlayShown: true,
  overlayBubbles: true,
  overlayFx: true,
  overlaySound: false,
  overlaySize: 60,
  botCompact: false,
  petPriceCommon: 30,
  petPriceUncommon: 75,
  petPriceRare: 180,
  petPriceEpic: 420,
  petPriceLegendary: 900,
  hatPricePerWin: 10,
  recolorPrice: 60,
  petColorPrice: 40,
  accessoryPrice: 80,
  trailPrice: 120,
  effectPrice: 150,
  tauntPrice: 25,
  titlePrice: 50,
  buildSlotPrice: 200,
  buildSlotPriceMore: 400,
  petSlotPrice: 100,
  petSlotPriceMore: 250,
  abilities: {
    strike: { damage: 20, cooldownMs: 2000 },
    heavy: { damage: 35, cooldownMs: 5000 },
    heal: { amount: 15, cooldownMs: 12000 },
  },
};
// A leaderboard row: [userId, login, display name, character, color, ability, elo, wins, losses].
type Row = [string, string, string, string, string, string, number, number, number];
const fighter = ([userId, username, displayName, avatar, color, defaultAbility, elo, wins, losses]: Row) => ({
  userId,
  username,
  displayName,
  avatar,
  color,
  defaultAbility,
  elo,
  wins,
  losses,
});
const board = [
  fighter(["3003", "top_dog", "top_dog", "soldier", "#34d399", "heavy", 1048, 4, 1]),
  fighter(["1001", "viewer_one", "Viewer_One", "zombie", "#f472b6", "heal", 1012, 2, 1]),
  fighter(["4004", "newbie", "newbie", "female", "#60a5fa", "strike", 976, 0, 2]),
];
// A look with every cosmetic slot empty.
const noItems = Object.fromEntries(
  ["hat", "pet", "recolor", "petColor", "accessory", "trail", "winEffect", "taunt", "title"].map((k) => [k, ""]),
);
// A 48x64 sprite: one solid block of this color on a transparent sheet.
const spritePng = (rgba: number[]) =>
  makePng(48, 64, { pixel: (x, y) => (x > 8 && x < 40 && y > 4 ? rgba : [0, 0, 0, 0]) });
// Tap-to-select in the sprite maker (src/sprite-maker.ts, src/tap-worker.ts). Before the first tap no file of the tap
// tool loads. "works": the model (from the score script's local cache when it has one, else Google's bucket) cuts
// out the tapped ball, a second tap replaces the first, and clearing the tap brings back the automatic cutout; the
// page's long tasks during the taps are logged and capped. "fails": the model download fails, and the page says so
// and keeps the automatic cutout.
const TAP_FILES = /mediapipe|tasks-vision|tap-worker|pose-worker|pose_landmarker|\.wasm|\.tflite/;
const MODEL_CACHE = fileURLToPath(new URL("../.asset-src/mediapipe/magic_touch.tflite", import.meta.url));
const LONG_TASK_MAX = 200;
async function tapToSelect(page: Page, seen: string[], mode: "works" | "fails") {
  assert.deepEqual(
    seen.filter((u) => TAP_FILES.test(u)),
    [],
    "no tap tool file loads before the first tap",
  );
  await visibleIs(page, "#sprite-pick", true, "the tap picture shows once a picture is loaded");
  await hidden(page, "#sprite-untap");
  let modelMode: "works" | "fails" | "hang" = mode,
    modelHits = 0,
    releaseModel = () => {},
    hangStarted = () => {};
  const modelGate = new Promise<void>((r) => {
    releaseModel = r;
  });
  await page.context().route(MODEL_URL, async (r) => {
    modelHits++;
    if (modelMode === "fails") return r.fulfill({ status: 503, body: "" });
    if (modelMode === "hang") {
      hangStarted();
      await new Promise<void>(() => {});
      return;
    }
    if (modelMode === "works") await modelGate;
    return fs.existsSync(MODEL_CACHE)
      ? r.fulfill({
          status: 200,
          contentType: "application/octet-stream",
          headers: { "access-control-allow-origin": "*" },
          body: fs.readFileSync(MODEL_CACHE),
        })
      : r.continue();
  });
  // a big blue ball on the left and a small red one on the right
  const W = 320,
    H = 160,
    balls = makePng(W, H, {
      pixel: (x, y) =>
        (x - 100) ** 2 + (y - 80) ** 2 < 55 ** 2
          ? [40, 60, 220, 255]
          : (x - 250) ** 2 + (y - 80) ** 2 < 35 ** 2
            ? [220, 30, 30, 255]
            : [250, 250, 248, 255],
    });
  await page.locator("#sprite-file").setInputFiles({ name: "two_balls.png", mimeType: "image/png", buffer: balls });
  await page.waitForSelector("#sprite-send:enabled");
  // the sprite preview's pixels, and how many of them are red and blue
  const sprite = () =>
    page.locator("#sprite-canvas").evaluate((c: HTMLCanvasElement) => {
      const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data; // a 2d canvas, so the context exists
      let red = 0,
        blue = 0;
      for (let i = 0; i < d.length; i += 4)
        if (d[i + 3]) {
          if (d[i]! > d[i + 2]! + 60) red++; // in range: i + 2 is inside the pixel
          if (d[i + 2]! > d[i]! + 60) blue++; // in range: as above
        }
      return { red, blue, key: Array.from(d).join(",") };
    });
  const auto = await sprite();
  assert.ok(auto.red + auto.blue > 500, "the automatic cutout shows a sprite");
  const at = async (fx: number, fy: number) => {
    const b = await box(page, "#sprite-source");
    await page.locator("#sprite-source").click({ position: { x: b.width * fx, y: b.height * fy } });
  };
  if (mode === "fails") {
    await page.locator("#sprite-tap").click(); // the keyboard path: the middle of the picture
    await waitText(page, "#sprite-status", /^The tap tool could not load\. Your picture uses the automatic cutout\./);
    await page.waitForSelector("#sprite-send:enabled");
    assert.equal((await sprite()).key, auto.key, "the sprite is the automatic cutout again");
    await hidden(page, "#sprite-untap");
    assert.ok(
      seen.some((u) => u.endsWith(".wasm") || u.includes("tap-worker")),
      "the tap loaded the tool",
    );
    // a hanging load gives up after 30 s with the same message and fallback
    modelMode = "hang";
    const hung = new Promise<void>((r) => {
      hangStarted = r;
    });
    await page.clock.install();
    await page.locator("#sprite-tap").click();
    await waitText(page, "#sprite-status", /^Loading the tap tool/);
    await hung;
    // tapping again while it hangs doesn't start the 30 s over
    await page.clock.fastForward(20000);
    await page.locator("#sprite-tap").click();
    await waitText(page, "#sprite-status", /^Loading the tap tool/);
    await page.clock.fastForward(10000);
    await page.clock.resume();
    await waitText(page, "#sprite-status", /^The tap tool could not load\. Your picture uses the automatic cutout\./, {
      timeout: 5000, // well under the 20 s a restarted wait would still have left
    });
    await page.waitForSelector("#sprite-send:enabled");
    assert.equal((await sprite()).key, auto.key, "the sprite is the automatic cutout again");
    await hidden(page, "#sprite-untap");
    assert.ok(modelHits >= 2, "the timed-out tap requested the model");
    return;
  }
  await page.evaluate(() => {
    // the page's own list of long tasks, read back below
    const w = window as unknown as { longTasks: number[] };
    w.longTasks = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.longTasks.push(Math.round(e.duration));
    }).observe({ type: "longtask" });
  });
  // as: the observer above put longTasks on window
  const longTasks = () => page.evaluate(() => (window as unknown as { longTasks: number[] }).longTasks.splice(0));
  const tapped = async (fx: number, fy: number) => {
    const t0 = Date.now();
    await at(fx, fy);
    await page.waitForSelector("#sprite-send:disabled", { timeout: 5000 }).catch(() => {});
    await waitText(page, "#sprite-status", /^Cut out what you tapped/, { timeout: 60000 });
    await page.waitForSelector("#sprite-send:enabled");
    return Date.now() - t0;
  };
  const firstMs = await (async () => {
      const t0 = Date.now();
      await at(250 / W, 80 / H); // starts the first load, held at the model download
      await at(250 / W, 80 / H); // a second tap while the first load is still running
      releaseModel();
      await page.waitForSelector("#sprite-send:disabled", { timeout: 5000 }).catch(() => {});
      await waitText(page, "#sprite-status", /^Cut out what you tapped/, { timeout: 60000 });
      await page.waitForSelector("#sprite-send:enabled");
      return Date.now() - t0;
    })(),
    first = await sprite(),
    firstLong = await longTasks();
  assert.equal(modelHits, 1, "taps during the first load share one model download");
  assert.ok(
    first.red > 200 && first.blue === 0,
    `the tap on the red ball cuts out the red ball: ${JSON.stringify({ red: first.red, blue: first.blue })}`,
  );
  assert.notEqual(first.key, auto.key, "the sprite changed");
  assert.ok(
    seen.some((u) => u.endsWith(".wasm")),
    "the first tap loaded the wasm runtime",
  );
  await visibleIs(page, "#sprite-untap", true);
  const secondMs = await tapped(100 / W, 80 / H),
    second = await sprite(),
    secondLong = await longTasks();
  assert.ok(second.blue > 200 && second.red === 0, "a second tap, on the blue ball, replaces the first");
  console.log(
    `tap-to-select: first tap ${firstMs} ms, second ${secondMs} ms; long tasks ${JSON.stringify(firstLong)} / ${JSON.stringify(secondLong)}`,
  );
  for (const ms of [...firstLong, ...secondLong])
    assert.ok(ms <= LONG_TASK_MAX, `a ${ms} ms long task on the page during a tap`);
  await page.locator("#sprite-untap").click();
  await page.waitForSelector("#sprite-send:enabled");
  await hidden(page, "#sprite-untap");
  assert.equal((await sprite()).key, auto.key, "clearing the tap brings back the automatic cutout");
}

// Fake tap/pose workers for the Add a walk UI checks: the tap worker marks the whole picture as subject, and the pose
// worker answers with the front figure's joints in picture pixels after `delay` ms. Real model downloads are not needed.
const FAKE_TAP_JS = `
self.onmessage = ({ data }) => {
  const { id, img } = data;
  const prob = new Float32Array(img.width * img.height).fill(1);
  self.postMessage({ id, prob, delegate: "CPU", loadMs: 0, segmentMs: 0 }, [prob.buffer]);
};
`;
const FAILING_TAP_JS = (delay: number) => `
self.onmessage = () => { setTimeout(() => { throw new Error("tap failed"); }, ${delay}); };
`;
const FAKE_POSE_JS = (delay: number) => `
const JOINT = { nose: 0, lSh: 11, rSh: 12, lEl: 13, rEl: 14, lWr: 15, rWr: 16, lHip: 23, rHip: 24, lKn: 25, rKn: 26, lAn: 27, rAn: 28 };
const FRONT = { nose: [14, 4], lSh: [10, 8], rSh: [18, 8], lEl: [7, 15], rEl: [21, 15], lWr: [5, 22], rWr: [23, 22], lHip: [12, 23], rHip: [16, 23], lKn: [12, 31], rKn: [16, 31], lAn: [12, 39], rAn: [16, 39] };
self.onmessage = ({ data }) => {
  const { id, img } = data;
  const pose = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }));
  for (const [k, p] of Object.entries(FRONT)) pose[JOINT[k]] = { x: p[0] * img.width / 28, y: p[1] * img.height / 42, z: 0, visibility: 1 };
  setTimeout(() => self.postMessage({ id, poses: [pose], delegate: "CPU", loadMs: 0, poseMs: 0 }), ${delay});
};
`;
const fakeTapWorker = (page: Page, failAfter?: number) =>
  page.route(/tap-worker/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "text/javascript",
      body: failAfter === undefined ? FAKE_TAP_JS : FAILING_TAP_JS(failAfter),
    }),
  );
const fakePoseWorker = (page: Page, delay = 0) =>
  page.route(/pose-worker/, (r) =>
    r.fulfill({ status: 200, contentType: "text/javascript", body: FAKE_POSE_JS(delay) }),
  );
// A tap worker that answers only after the returned release() is called, so a test can hold a tap open.
const holdTapWorker = async (page: Page) => {
  let releaseTap = () => {};
  const tapGate = new Promise<void>((r) => {
    releaseTap = r;
  });
  await page.route(/tap-worker/, async (r) => {
    await tapGate;
    return r.fulfill({ status: 200, contentType: "text/javascript", body: FAKE_TAP_JS });
  });
  return releaseTap;
};
// The 28 x 42 front figure from tests/rig.test.ts as a real PNG for the walk UI checks.
function figurePng() {
  const W = 28,
    H = 42,
    px: number[][] = Array.from({ length: W * H }, () => [0, 0, 0, 0]);
  const set = (x: number, y: number, c: number[]) => {
    if (x >= 0 && y >= 0 && x < W && y < H) px[y * W + x] = c;
  };
  const rect = (x0: number, y0: number, x1: number, y1: number, c: number[]) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) set(x, y, c);
  };
  const line = (x0: number, y0: number, x1: number, y1: number, c: number[], thick = 1) => {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let i = 0; i <= steps; i++) {
      const x = Math.round(x0 + ((x1 - x0) * i) / steps),
        y = Math.round(y0 + ((y1 - y0) * i) / steps);
      for (let dy = 0; dy < thick; dy++) for (let dx = 0; dx < thick; dx++) set(x + dx, y + dy, c);
    }
  };
  const skin = [220, 170, 120, 255],
    blue = [60, 90, 200, 255],
    green = [40, 170, 90, 255],
    red = [200, 50, 50, 255];
  rect(12, 2, 16, 6, skin);
  rect(11, 7, 17, 22, blue);
  line(10, 8, 7, 15, green, 2);
  line(7, 15, 5, 22, green, 2);
  line(18, 8, 21, 15, green, 2);
  line(21, 15, 23, 22, green, 2);
  line(12, 23, 12, 31, red, 2);
  line(12, 31, 12, 39, red, 2);
  line(16, 23, 16, 31, red, 2);
  line(16, 31, 16, 39, red, 2);
  return makePng(W, H, { pixel: (x, y) => px[y * W + x] ?? [0, 0, 0, 0] });
}
async function stubSpriteMaker(page: Page, redraw?: () => unknown, sendDelay = 0) {
  const sent: Loose[] = [];
  await stubViewer(page, myFighter({ bonus: 0, checkins: 0, streak: 0, dollars: 0 }), board);
  if (redraw) await page.route("**/api/sprite/nesszerra/redraw", (r) => json(r, redraw()));
  await page.route("**/api/sprite/nesszerra", async (r) => {
    if (r.request().method() === "POST") {
      const body = r.request().postDataJSON();
      sent.push(body);
      if (sendDelay) await new Promise((resolve) => setTimeout(resolve, sendDelay));
      return json(
        r,
        {
          ok: true,
          pending: {
            id: "v-test-cccccc",
            label: body.label,
            status: "pending",
            createdAt: now,
            hasWalk: Boolean(body.walk),
          },
        },
        201,
      );
    }
    return json(r, {
      live: null,
      pending: null,
      rejected: null,
      submitsLeft: 6,
      aiLeft: redraw ? 3 : 0,
      ai: { available: Boolean(redraw), left: redraw ? 3 : 0 },
      limits: { maxSide: 128, maxLabel: 24 },
    });
  });
  return sent;
}
async function loadFigure(page: Page) {
  await page.locator("#sprite-file").setInputFiles({ name: "figure.png", mimeType: "image/png", buffer: figurePng() });
  await page.waitForSelector("#sprite-send:enabled");
}

async function noOverflow(page: Page, label: string) {
  const { sw, cw, wide } = await page.evaluate(() => ({
    sw: document.documentElement.scrollWidth,
    cw: document.documentElement.clientWidth,
    wide: [...document.querySelectorAll("body *")]
      .filter(
        (e) =>
          e.getBoundingClientRect().right > document.documentElement.clientWidth + 1 &&
          // every element under body has a parent
          !e.parentElement!.closest(".table-wrap"),
      )
      .slice(0, 5)
      .map(
        (e) =>
          e.tagName.toLowerCase() +
          (e.id ? "#" + e.id : "") +
          (e.className ? "." + String(e.className).replace(/ /g, ".") : ""),
      ),
  }));
  assert.ok(sw <= cw + 1, label + ": horizontal overflow " + sw + " > " + cw + " from " + wide.join(", "));
}
async function newPage(browser: Browser, viewport: { width: number; height: number }, line: number) {
  const context = await browser.newContext({ viewport });
  await enforceCsp(context);
  await context.addInitScript(() => {
    // no real live socket in stubbed runs
    // __sockets is the stub's own list (StubWindow); the class stands in for WebSocket with url, send and close only
    (window as unknown as StubWindow).__sockets = [];
    window.WebSocket = class {
      declare url: string;
      constructor(u: string) {
        this.url = u;
        (window as unknown as StubWindow).__sockets.push(this); // StubWindow: as above
      }
      send() {}
      close() {}
    } as unknown as typeof WebSocket; // as above: a stub, not a full WebSocket
  });
  const page = await context.newPage();
  const from = ` [test at line ${line}: bun run test:ui:box ${line}]`;
  page.on("pageerror", (e) => errors.push(e.message + from));
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text() + from);
  });
  return { context, page };
}
// Each test below opens its own context, and none shares state with another (signed-out pages only read the server,
// the rest stub /api), so up to UI_JOBS tests (default 4) run side by side. withPage only notes a test; allPages() runs
// the picked ones, slowest first, so no slow test starts late. The first failure stops the run.
type Test = {
  line: number; // of its withPage call
  seconds: number;
  size: { width: number; height: number };
  fn: (page: Page, context: BrowserContext) => Promise<void>;
};
// Every withPage call in call order, and the indexes of the tests that ran to their end.
const tests: Test[] = [];
const ran: number[] = [];
let failure: { error: unknown } | null = null;
type TestSize = Test["size"] & { seconds?: number };
// Marks a test that takes 6 s or more on a cloud box in Blood Browser, with its seconds: they share the tests out over the
// boxes evenly. bun run test:ui:box says when a number no longer fits.
// /start: its arena turns itself into pictures on a machine too slow for it, as a box without a GPU is. Even frame times
// keep it live, and so does a graphics card's name in place of the software drawer's.
const steadyFrames = async (page: Page) => {
  await drawnBy(page, "Test Graphics Card");
  await page.addInitScript(() => {
    const next = requestAnimationFrame.bind(window);
    let time = 0;
    window.requestAnimationFrame = (draw) => next(() => draw((time += 20)));
  });
};
/** From the next page load on, WebGL says this is what draws. The last call wins. */
const drawnBy = (page: Page, card: string) =>
  page.addInitScript((card) => {
    const real = WebGL2RenderingContext.prototype.getParameter;
    WebGL2RenderingContext.prototype.getParameter = function (name) {
      return name === 0x9246 ? card : real.call(this, name); // UNMASKED_RENDERER_WEBGL
    };
  }, card);
const sceneIs = (page: Page, state: "live" | "still") =>
  page.waitForSelector(`html[data-scene="${state}"]`, { timeout: 30_000 });
const scrollToScene = (page: Page, scene: number) =>
  page.evaluate((scene) => {
    const ring = document.querySelector<HTMLElement>("#ring"),
      stage = document.querySelector<HTMLElement>("#ring-stage");
    const top = ring && stage ? ring.offsetTop + ((ring.offsetHeight - stage.offsetHeight) * scene) / 4 : 0;
    scrollTo({ top, behavior: "instant" });
  }, scene);
const slow = (seconds: number, size: TestSize): TestSize => ({ ...size, seconds });
async function withPage({ seconds = FAST, ...size }: TestSize, fn: Test["fn"]) {
  // the caller's line: line 1 of the stack is the message, line 2 withPage, line 3 the caller
  const line = Number(/ui\.ts:(\d+):\d+/.exec(new Error().stack?.split("\n")[2] ?? "")?.[1]);
  assert.ok(Number.isInteger(line), "withPage could not read its caller's line");
  tests.push({ line, seconds, size, fn });
}
async function runTest(index: number, { line, seconds, size, fn }: Test) {
  const started = Date.now();
  const browser = idle.pop() ?? browsers[0]!; // launched above: at least one
  try {
    const { context, page } = await newPage(browser, size, line);
    try {
      await fn(page, context);
    } finally {
      await context.close();
      if (softGpu) idle.push(browser);
    }
    ran.push(index);
    if (selection.kind !== "all") console.log(timeLine(line, (Date.now() - started) / 1000, seconds));
  } catch (error) {
    if (failure) return;
    failure = { error };
    console.error(`Rerun only this test: bun run test:ui:box ${line}`);
    console.error(`  on this machine, with a dev server running: node tests/ui.ts ${line}`);
  }
}
async function allPages() {
  const running = new Set<Promise<void>>();
  for (const index of picks(selection, tests)) {
    while (running.size >= jobs && !failure) await Promise.race(running);
    if (failure) break;
    const test: Promise<void> = runTest(index, tests[index]!).finally(() => running.delete(test)); // !: picks gives indexes of tests
    running.add(test);
  }
  while (running.size && !failure) await Promise.race(running);
  if (failure) throw failure.error;
}
type Where = Page | Locator;
async function text(w: Where, sel: string) {
  const t = await w.locator(sel).textContent();
  assert.ok(t !== null, sel + " is on the page");
  return t;
}
// A page answers a click or a load a moment later, so a check that fails is read again for up to 5 s before it counts.
const SETTLE_MS = 5000;
async function settles(check: () => Promise<void>) {
  const end = Date.now() + SETTLE_MS;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (!(error instanceof assert.AssertionError) || Date.now() >= end) throw error;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}
// Scrolling a phone page shrinks or grows its stuck preview a frame later, which moves what is under the mouse between
// press and release, so the click is lost. This one scrolls first and clicks once the element has held still.
async function clickSteady(page: Page, sel: string) {
  await page.locator(sel).scrollIntoViewIfNeeded();
  await page.locator(sel).evaluate(async (el) => {
    const spot = () => [scrollY, el.getBoundingClientRect().top, document.documentElement.className].join();
    for (let last = "", still = 0; still < 10;) {
      const at = spot();
      still = at === last ? still + 1 : 0;
      last = at;
      await new Promise(requestAnimationFrame);
    }
  });
  await page.locator(sel).click();
}
async function hidden(w: Where, sel: string, message?: string) {
  await settles(async () => assert.equal(await w.locator(sel).isHidden(), true, message ?? sel + " hidden"));
}
// One check on w.locator(sel) each; leaving out the message keeps assert's own. Node 26 throws
// ERR_INVALID_ARG_TYPE on an explicit undefined message, so `m(msg)` passes it only when set.
const m = (msg?: string): [] | [string] => (msg === undefined ? [] : [msg]);
const textIs = async (w: Where, sel: string, want: string, msg?: string) =>
  settles(async () => assert.equal(await text(w, sel), want, ...m(msg)));
const textHas = async (w: Where, sel: string, re: RegExp, msg?: string) =>
  settles(async () => assert.match(await text(w, sel), re, ...m(msg)));
// The message always names the selector and both counts, since a custom message hides assert's own.
const countIs = async (w: Where, sel: string, n: number, msg?: string) =>
  settles(async () => {
    const got = await w.locator(sel).count();
    assert.equal(got, n, `${msg ?? sel}: counted ${got}, expected ${n}`);
  });
const visibleIs = async (w: Where, sel: string, want: boolean, msg?: string) =>
  settles(async () => assert.equal(await w.locator(sel).isVisible(), want, ...m(msg)));
const disabledIs = async (w: Where, sel: string, want: boolean, msg?: string) =>
  settles(async () => assert.equal(await w.locator(sel).isDisabled(), want, ...m(msg)));
const checkedIs = async (w: Where, sel: string, want: boolean, msg?: string) =>
  settles(async () => assert.equal(await w.locator(sel).isChecked(), want, ...m(msg)));
const valueIs = async (w: Where, sel: string, want: string, msg?: string) =>
  settles(async () => assert.equal(await w.locator(sel).inputValue(), want, ...m(msg)));
const hrefs = (w: Where, sel: string) => w.locator(sel).evaluateAll((a) => a.map((x) => x.getAttribute("href")));
// The element's parent (its .table-wrap) shows it whole, with no sideways scroll.
const fitsWrap = (w: Where, sel: string) =>
  w
    .locator(sel)
    .locator("xpath=..")
    .evaluate((n) => n.scrollWidth <= n.clientWidth + 1);
const attrIs = async (w: Where, sel: string, name: string, want: string | null, msg?: string) =>
  settles(async () => assert.equal(await w.locator(sel).getAttribute(name), want, ...m(msg)));
const attrHas = async (w: Where, sel: string, name: string, re: RegExp, msg?: string) =>
  settles(async () => assert.match((await w.locator(sel).getAttribute(name)) ?? "", re, ...m(msg)));
const valueHas = async (w: Where, sel: string, re: RegExp, msg?: string) =>
  settles(async () => assert.match(await w.locator(sel).inputValue(), re, ...m(msg)));
const buttonOff = async (page: Page, name: string, msg?: string) =>
  settles(async () => assert.equal(await page.getByRole("button", { name }).isDisabled(), true, ...m(msg)));
// Waits until the element's text matches; the pattern travels as source and flags.
const waitText = (page: Page, sel: string, re: RegExp, options?: { timeout: number }) =>
  page.waitForFunction(
    ([s, source, flags]) => new RegExp(source, flags).test(document.querySelector(s)?.textContent ?? ""),
    [sel, re.source, re.flags] as const,
    options,
  );
// Opens a path on the site and waits for the element that shows the page is ready.
async function visit(page: Page, path: string, ready: string) {
  await page.goto(base + path);
  await page.waitForSelector(ready);
}
// The mod page shows one section per tab (src/admin/sections.ts): this opens the section a control sits in. The click
// fails loudly when the switcher has no such item, which is what a section hidden for this channel looks like.
const openSection = (page: Page, tab: string, section: string) =>
  page.click(`#panel-${tab} [data-section-link="${section}"]`);
// the section a mod page tab shows right now: exactly one, named by its switcher link
const openPane = (page: Page, tab: string) =>
  page.locator(`#panel-${tab} .sec-pane:not([hidden])`).getAttribute("data-section");
// what a section's switcher link marks in words ("" while it shows nothing)
const sectionBadge = (page: Page, tab: string, section: string) =>
  page
    .locator(`#panel-${tab} [data-section-link="${section}"] .sec-badge`)
    .evaluate((n: HTMLElement) => (n.hidden ? "" : (n.textContent ?? "").trim()));
// the words a hidden badge holds (so a test knows an empty mark is hidden, not missing)
const badgeWords = (page: Page, tab: string, section: string) =>
  page.locator(`#panel-${tab} [data-section-link="${section}"] .sec-badge`).textContent();
// where the page sits and where a tab's switcher sits: the check that moving between sections moves neither
const switcherAt = (page: Page, tab: string) =>
  page.evaluate((sel: string) => {
    const nav = document.querySelector(sel);
    return {
      y: window.scrollY,
      top: nav?.getBoundingClientRect().top ?? -1,
      left: nav?.getBoundingClientRect().left ?? -1,
    };
  }, `#panel-${tab} .sec-nav`);
// a field's value whether its section is open or closed (a hidden field takes no fill, click or keystroke)
const heldValue = (page: Page, sel: string) => page.locator(sel).evaluate((n: HTMLInputElement) => n.value);
// types the way a real keystroke does, for a field inside a closed section
const typeInto = (page: Page, sel: string, value: string) =>
  page.locator(sel).evaluate((n: HTMLInputElement, v: string) => {
    n.value = v;
    n.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
// Clicks every section of an open tab in turn: one pane shows, its link is the current one, the address follows it,
// and neither the page nor the switcher moves.
async function walkSections(page: Page, tab: string, keys: string[]) {
  for (const key of keys) {
    const link = `#panel-${tab} [data-section-link="${key}"]`;
    const before = await switcherAt(page, tab);
    await page.click(link);
    await settles(async () => {
      assert.equal(await openPane(page, tab), key, `${tab}: ${key} is the open section`);
      assert.equal(
        await page.locator(`#panel-${tab} .sec-pane:not([hidden])`).count(),
        1,
        `${tab}/${key}: exactly one section shows`,
      );
      assert.equal(
        await page.locator(`#panel-${tab} .sec-link[aria-current]`).count(),
        1,
        `${tab}/${key}: exactly one switcher link is current`,
      );
      assert.equal(
        await page.locator(link).getAttribute("aria-current"),
        "true",
        `${tab}/${key}: its own link is current`,
      );
      assert.equal(new URL(page.url()).hash, `#${tab}/${key}`, `${tab}/${key}: the address keeps the section`);
      assert.deepEqual(await switcherAt(page, tab), before, `${tab}/${key}: neither the page nor the switcher moved`);
    });
  }
}
async function box(page: Page, sel: string) {
  const b = await page.locator(sel).boundingBox();
  assert.ok(b, sel + " has a box");
  return b;
}
// No sideways overflow, then a screenshot: the full page, the viewport (false) or one element (a selector).
async function shot(page: Page, name: string, of: boolean | string = true) {
  await noOverflow(page, name);
  const path = shots + "/" + name + ".png";
  await (typeof of === "string" ? page.locator(of).screenshot({ path }) : page.screenshot({ path, fullPage: of }));
}
const owner = { id: "9009", login: "nesszerra", displayName: "nesszerra" },
  newstreamer = { id: "5505", login: "newstreamer", displayName: "NewStreamer" };
const viewerAccess = { owner: false, moderator: false, canManage: false },
  ownerAccess = { owner: true, moderator: false, canManage: true },
  modAccess = { owner: false, moderator: true, canManage: true },
  broadcasterAccess = { owner: false, broadcaster: true, moderator: false, canManage: true };
const disconnected = { connected: false, status: "disconnected", subscriptionId: "", createdAt: 0 };
// A working chat connection as the snapshot's chatStatus reports it.
const chatOn = (fields: object) => ({
  connected: true,
  status: "enabled",
  subscriptionId: "sub-bot",
  createdAt: now - 86400000,
  lastNotificationAt: now - 120000,
  lastRevocationReason: "",
  checkedAt: 0,
  ...fields,
});
// A site whose chat runs through the PixFray bot, with an overlay open and mod access connected.
const botSite = {
  overlays: 1,
  modsReady: true,
  chatBot: { login: "pixfray", debug: false },
  botCommands: { commands: [], counters: [], max: 50 },
  botStatus: null,
};
// One reward and two redemptions, so the channel point rewards section has a place in the switcher (src/admin/channel.ts).
const pointsPanel = {
  rewards: [
    { rewardId: "rw1", title: "PixFray $100", cost: 500, dollars: 100, status: "enabled", createdAt: now - 3600000 },
  ],
  redemptions: [
    { id: "rd1", at: now - 120000, rewardId: "rw1", user: "bob", outcome: "refunded", dollars: 0, marked: 401 },
  ],
  limits: { titleMax: 45, costMax: 1000000, dollarsMax: 10000, maxRewards: 5 },
};
// The bot's status as server/channel.ts botStatus() answers it: every field present, zero or empty when unused.
const botStatusOf = (fields: object) => ({
  heardAt: 0,
  heard: "",
  sentAt: 0,
  sent: 0,
  failedAt: 0,
  failed: 0,
  failedReason: "",
  failedText: "",
  heldAt: 0,
  heldReason: "",
  recent: 0,
  cap: 18,
  ...fields,
});
// who may be a function, for a session that changes during the test
const stubSession = (page: Page, who: object | null | (() => object | null), isOwner = false) =>
  page.route("**/api/session", (r) =>
    json(r, {
      user: typeof who === "function" ? who() : who,
      owner: isOwner,
      configured: true,
      channels: ["nesszerra"],
      productionEnabled: false,
    }),
  );
// viewer_one's saved fighter as /api/profile answers it
const myFighter = (fields: object) => ({
  ...board[1],
  hp: 100,
  registered: true,
  respawnAt: 0,
  lastSeen: now,
  ...fields,
});
// The crown race (GET /api/crown/:channel): Pixel won last week; this week Knight leads with 21 points.
const crownBoard = {
  champion: { userId: "u-pixel", username: "pixel", displayName: "Pixel", points: 31, wins: 10, losses: 1 },
  rows: [
    { userId: "u-knight", username: "knight", displayName: "Knight", points: 21, wins: 7, losses: 0 },
    { userId: "u-pixel", username: "pixel", displayName: "Pixel", points: 16, wins: 5, losses: 1 },
  ],
};
// A signed-in viewer on nesszerra: the profile answer (or handler), and the leaderboard when one is given.
async function stubViewer(page: Page, profile: object | null | ((r: Route) => unknown), lb?: unknown[]) {
  await stubSession(page, user);
  await page.route("**/api/access/nesszerra", (r) => json(r, viewerAccess));
  if (lb) await page.route("**/api/leaderboard/nesszerra*", (r) => json(r, lb));
  await page.route("**/api/crown/nesszerra*", (r) => json(r, crownBoard));
  await page.route("**/api/profile/nesszerra", (r) => (typeof profile === "function" ? profile(r) : json(r, profile)));
}
type AdminStub = {
  channel?: string;
  who?: object;
  isOwner?: boolean;
  access?: object;
  lb?: unknown[];
  snapshot?: () => Loose; // Loose: snapshot fields, spread over the defaults
  post?: (body: Loose, r: Route) => unknown; // Loose: a POST body, read by field
};
// A signed-in mod page: session, access, leaderboard, no custom characters, and /api/admin answering GET with a
// snapshot (chat follows its chatStatus) and POST with the handler's answer, or ok. Returns the POST bodies.
async function stubAdmin(page: Page, o: AdminStub = {}) {
  const ch = o.channel ?? "nesszerra",
    access = o.access ?? modAccess,
    posts: Loose[] = []; // Loose: the POST bodies, read by field in the tests
  await stubSession(page, o.who ?? mod, o.isOwner);
  await page.route("**/api/access/" + ch, (r) => json(r, access));
  await page.route("**/api/leaderboard/" + ch + "*", (r) => json(r, o.lb ?? []));
  await page.route("**/api/crown/" + ch + "*", (r) => json(r, crownBoard));
  await page.route("**/api/assets/" + ch, (r) =>
    json(r, {
      items: [],
      usage: { count: 0, limit: 8, bytes: 0 },
      limits: { maxFrames: 24, frameSize: 128, maxAtlasBytes: 1572864, maxCharacters: 8 },
    }),
  );
  await page.route("**/api/admin/" + ch, (r) => {
    if (r.request().method() === "POST") {
      const body = r.request().postDataJSON();
      posts.push(body);
      return o.post?.(body, r) ?? json(r, { ok: true });
    }
    const snap = {
      type: "snapshot",
      channel: ch,
      revision: 1,
      paused: false,
      config,
      configVersion: 1,
      round: 1,
      players: [],
      duels: [],
      events: [],
      chatStatus: disconnected,
      history: [{ version: 1, config, actorId: "system", at: now - 86400000, note: "" }],
      customUsage: { count: 0, limit: 8, bytes: 0 },
      access,
      ...o.snapshot?.(),
    };
    const c = snap.chatStatus;
    return json(r, {
      ...snap,
      chat: { connected: c.connected, lastSeen: c.lastNotificationAt ?? 0, status: c.status },
    });
  });
  return posts;
}
const pactUser = { id: "55", login: "nightowl", displayName: "NightOwl" };
type PactStub = {
  known?: boolean;
  waiting?: boolean;
  termsNeeded?: boolean;
  user?: typeof pactUser;
  post?: (query: string, r: Route) => unknown;
};
// A /auth/confirm stub for the /start pact: GET names the waiting account and whether the terms are needed, POST records
// each query and answers with the given handler or a full-site redirect.
async function stubPact(page: Page, o: PactStub = {}) {
  const posts: string[] = [];
  await page.route("**/auth/confirm*", (r) => {
    if (r.request().method() === "GET")
      return json(r, {
        user: o.user ?? pactUser,
        known: o.known ?? false,
        waiting: o.waiting ?? false,
        termsNeeded: o.termsNeeded ?? true,
        termsVersion: TERMS_VERSION,
      });
    const query = new URL(r.request().url()).search;
    posts.push(query);
    return o.post ? o.post(query, r) : json(r, { to: "/start/?error=full" });
  });
  return posts;
}
const pactTorches = (page: Page) =>
  page.locator(".pact-torch").evaluateAll((all) => all.map((t) => t.getAttribute("data-lit")));
async function pactToSeal(page: Page) {
  for (const label of ["Got it", "Sounds good", "Deal"]) {
    await page.click("#pact-next");
    await textIs(page, "#pact-next", label);
  }
  await page.click("#pact-next");
  await page.waitForSelector("#pact-seal");
}
try {
  // 1. Signed out, real server (no Twitch credentials locally).
  for (const s of sizes)
    await withPage(slow(7, s), async (page) => {
      await page.goto(base + "/?channel=nesszerra");
      await page.waitForSelector("#characters input[name=character]");
      const count = await page.locator("#characters input[name=character]").count();
      assert.ok(count >= 5, "expected at least 5 characters, got " + count);
      await hidden(page, "#save");
      await page.waitForFunction(() => !document.querySelector("#leaderboard tbody")!.textContent.includes("Loading")); // the page has this element
      await page.waitForFunction(() => {
        const c = document.querySelector<HTMLCanvasElement>("#preview")!; // the page has this canvas
        const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data; // a 2d canvas, so the context exists
        for (let i = 3; i < d.length; i += 4) if (d[i]) return true;
        return false;
      });
      // Loose: the session body, read by field below
      const session = await page.evaluate(() => fetch("/api/session").then((r) => r.json<Loose>()));
      if (session.configured === false) await textHas(page, "#signin-note", /isn't set up/);
      else await visibleIs(page, "#save-signin", true);
      await page.locator("#char-soldier").check({ force: true });
      await textHas(page, "#preview-caption", /Soldier/);
      // Character search and type filters.
      await page.fill("#char-search", "pumpk");
      await countIs(page, "#characters .char-option:visible", 1, "search finds the pumpkin");
      await page.fill("#char-search", "");
      await page.locator("#char-groups [data-group=robots]").click();
      const robots = await page
        .locator("#characters .char-option:visible label > span:not(.thumb):not(.tag)")
        .allTextContents();
      assert.ok(
        robots.length >= 3 && robots.some((t) => /robot/i.test(t)) && !robots.some((t) => /zombie/i.test(t)),
        "Robots & aliens filter: " + robots.join(", "),
      );
      await hidden(page, "#more-chars", "no Show all while filtered");
      await page.locator("#char-groups [data-group=all]").click();
      // Tabs: the rules link opens Rules; the hash picks the tab on load.
      await hidden(page, "#panel-shop");
      await page.waitForSelector("#showcase.has-3d"); // the 3D view moves the link down when it arrives
      await clickSteady(page, '.fight-how a[href="#duels"]');
      await attrIs(page, "#tab-rules", "aria-selected", "true");
      await visibleIs(page, "#duels", true);
      assert.equal(new URL(page.url()).hash, "#duels");
      await clickSteady(page, "#tab-shop");
      await visibleIs(page, "#panel-shop", true);
      await hidden(page, "#panel-ranks");
      await page.keyboard.press("ArrowRight");
      await attrIs(page, "#tab-pets", "aria-selected", "true", "arrow keys move between tabs");
      assert.equal(new URL(page.url()).hash, "#pets");
      // Shop tiles and try-on while signed out: the preview wears it; buying needs a sign-in.
      await clickSteady(page, "#tab-shop");
      await clickSteady(page, '.jump a[href="#shop-trail"]');
      await page.waitForSelector("#trail-flames", { state: "attached" });
      await page.locator("label[for=trail-flames]").click();
      await textHas(page, "#status-trail", /Trying on Flames in the preview\. Sign in to buy it\./);
      await disabledIs(page, "#play-win", true, "no win effect or taunt yet");
      await page.locator('.jump a[href="#win-effects"]').click();
      await page.locator("label[for=effect-confetti]").click();
      await disabledIs(page, "#play-win", false);
      await attrHas(page, "#preview", "aria-label", /Flames trail/);
      await page.locator("#tab-fighter").click();
      await shot(page, "viewer-signed-out-real-" + s.name);
      await page.goto(base + "/admin/");
      await page.waitForFunction(() => !document.querySelector("#gate-text")!.textContent.includes("Checking")); // the page has this element
      await hidden(page, "#app");
      await textHas(page, "#gate-text", /Sign in|isn't set up/);
      await shot(page, "admin-signed-out-real-" + s.name);
      await page.goto(base + "/admin/?channel=miolafff"); // signed out, the h1 still names the link's channel
      await page.waitForFunction(() => !document.querySelector("#gate-text")!.textContent.includes("Checking")); // as above
      await textHas(page, "#setup-title", /for miolafff$/);
    });

  // 1a. /changelog/ reads at both widths; the release index sits beside the notes on wide screens only.
  for (const s of sizes)
    await withPage(s, async (page) => {
      await page.goto(base + "/changelog/");
      await visibleIs(page, ".changelog .page-index", s.width > 900, "index only beside the notes");
      await shot(page, "changelog-" + s.name);
    });

  // 1b. /play/ asks which stream the viewer watches, so nobody saves a fighter on the wrong channel.
  for (const s of sizes)
    await withPage(s, async (page, context) => {
      await visit(page, "/play/", "#channel-list a");
      await attrIs(
        page,
        '.topbar nav a[aria-current="page"]',
        "href",
        "/play/",
        "the picker is the current page, not a channel",
      );
      const links = await hrefs(page, "#channel-list a");
      assert.deepEqual(links.slice(0, 2), ["/?channel=nesszerra", "/?channel=miolafff"], "built-in channels first");
      await countIs(page, "#fighter", 0, "no fighter form on /play/");
      await countIs(page, "#save-signin", 0);
      await shot(page, "viewer-picker-" + s.name);
      // the search only finds channels with PixFray on; any other name gets this site's /start/ link to send its streamer
      await page.fill("#channel-q", "some_streamer");
      await countIs(page, "#channel-list li:visible", 0, "rows filter as you type");
      const host = new URL(base).host;
      assert.ok(
        (await text(page, "#channel-status")).startsWith(
          `some_streamer isn't on ${host} yet. Send them this link to set it up: ${host}/start`,
        ),
      );
      await attrIs(page, "#channel-status a", "href", "/start/");
      await countIs(page, 'a[href*="some_streamer"]', 0, "no link to a channel without PixFray");
      await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
      await page.click('#channel-status button:has-text("Copy invite link")');
      await waitText(page, "#channel-status button", /^Copied$/);
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), base + "/start/");
      await page.fill("#channel-q", "some streamer!");
      await page.fill("#channel-q", "some_streamer");
      await shot(page, "viewer-picker-search-" + s.name);
      await page.fill("#channel-q", "https://www.twitch.tv/miolafff");
      await countIs(page, "#channel-list li:visible", 1, "a pasted Twitch link finds the channel");
      await page.fill("#channel-q", "");
      assert.ok((await page.locator("#channel-list li:visible").count()) >= 2);
      await page.locator("#channel-list a", { hasText: "miolafff" }).click();
      await page.waitForSelector("#characters input[name=character]");
      await textHas(page, "#hero-title", /miolafff/);
      await attrIs(page, ".topbar .nav-cta", "href", "/?channel=miolafff", '"Pick your fighter" keeps the channel');
      await attrIs(page, ".brand", "href", "/", "the brand goes home");
      // a ?channel= no channel can have opens the picker and leaves the remembered channel alone
      await page.goto(base + "/?channel=bad%20name");
      await page.waitForURL(base + "/play/");
      // the intro (/play/) offers the way back to the channel picked last
      await page.goto(base + "/play/");
      await waitText(page, "#hero-actions [data-pick]", /^Back to miolafff$/);
      await attrIs(page, "#hero-actions [data-pick]", "href", "/?channel=miolafff");
      await page.waitForSelector("#channel-list a");
      const homeBox = await page.locator("section.home").boundingBox();
      const pickBox = await page.locator("#pick").boundingBox();
      assert.ok(homeBox && pickBox && pickBox.y >= homeBox.y + homeBox.height - 1, "channel list sits under the duel");
      await page.locator("#pick").scrollIntoViewIfNeeded();
      await visibleIs(
        page,
        "#channel-list li:first-child a",
        true,
        "channel list stays reachable with a remembered channel",
      );
    });
  // 1c. With many channels signed up, eight rows show and the rest are a search away.
  await withPage(sizes[0], async (page) => {
    const many = ["nesszerra", "miolafff", ...Array.from({ length: 10 }, (_, i) => "streamer_" + i)];
    await page.route("**/api/picker", async (r) => {
      const real = await (await r.fetch()).json();
      return json(r, {
        ...real,
        channels: many.map(
          (login) => real.channels.find((c: { login: string }) => c.login === login) || { login, top: [] },
        ),
      });
    });
    await visit(page, "/play/", "#channel-list a");
    await countIs(page, "#channel-list li:visible", 8);
    await page.fill("#channel-q", "streamer_9");
    assert.deepEqual(await hrefs(page, "#channel-list li:visible a"), ["/?channel=streamer_9"]);
    await textIs(page, "#channel-status", "");
    await page.press("#channel-q", "Enter");
    await page.waitForURL(/channel=streamer_9/);
  });
  // 1d. A full site doesn't invite.
  for (const s of sizes)
    await withPage(s, async (page) => {
      await page.route("**/api/picker", async (r) => json(r, { ...(await (await r.fetch()).json()), full: true }));
      await visit(page, "/play/", "#channel-list a");
      await page.fill("#channel-q", "some_streamer");
      await countIs(page, "#channel-status a", 0, "no link from a full site");
      await countIs(page, "#channel-status button", 0, "no invite link to a full site");
      await shot(page, "viewer-picker-full-" + s.name, ".landing-inner");
    });

  // 1e. The picker starts with 12 tiles, so a signed-out visit fetches only their sheets, not all 194 (the voxel
  // tiles draw after a 1.2 s idle, so the wait lets any hidden tile's fetch land before the count).
  for (const s of sizes)
    await withPage(slow(9, s), async (page) => {
      const sheets: string[] = [];
      const idles: string[] = [];
      page.on("request", (r) => {
        if (/\/assets\/[^/?]+\.png(\?|$)/.test(r.url())) sheets.push(r.url());
        if (/\/assets\/idle\/[^/?]+\.png(\?|$)/.test(r.url())) idles.push(r.url());
      });
      await page.goto(base + "/?channel=nesszerra");
      await page.waitForSelector("#characters input[name=character]");
      await page.waitForTimeout(2000);
      await countIs(page, "#characters .char-option:visible", 12, "collapsed picker shows 12 tiles");
      // Cold open: built-in tiles show their ready WebP and request no idle picture; only the picked fighter's sheet may load, and its tile may use it.
      const builtInIds = await page.evaluate(async () => {
        // fetch().json() returns any; characters.json is this shape.
        const list = (await (await fetch("/assets/characters.json")).json()) as { id: string; url: string }[];
        return list.filter((e) => e.url === "/assets/" + e.id + ".png").map((e) => e.id);
      });
      // The picked fighter's idle picture is the stage preview's still, so it may load; no other built-in one may.
      const picked = await page.locator("#characters input[name=character]:checked").inputValue();
      const idleBuiltIn = idles.filter((u) =>
        builtInIds.some((id) => id !== picked && u.endsWith("/assets/idle/" + id + ".png")),
      );
      assert.deepEqual(idleBuiltIn, [], "built-in tiles requested idle pictures on open");
      assert.ok(
        sheets.length <= 1,
        "collapsed picker fetched " + sheets.length + " character sheets, want at most the picked one",
      );
      // Hovering a tile with a ready picture requests no sheet; the 3D stage previews it (checked below).
      const hoverTile = page.locator("#characters .char-option:visible:not(:has(input:checked))").nth(3);
      const sheetsBeforeHover = sheets.length;
      await hoverTile.hover();
      await page.waitForTimeout(1500);
      assert.equal(sheets.length - sheetsBeforeHover, 0, "hovering a ready-picture tile requests no sheet");
      // "Show all" loads only the tiles near the screen, also after a tab switch and back; the last one gets its 3D
      // thumbnail once scrolled to
      await page.click("#more-chars");
      await page.click("#tab-shop");
      await page.click("#tab-fighter");
      await page.waitForTimeout(3000);
      const tiles = await page.locator("#characters .char-option:visible").count();
      assert.ok(tiles > 150, "Show all shows every tile, got " + tiles);
      assert.ok(
        sheets.length < 100,
        "Show all fetched " + sheets.length + " character sheets without scrolling, want fewer than 100",
      );
      const last = page.locator("#characters .char-option").last();
      await last.scrollIntoViewIfNeeded();
      await last.locator(".thumb.has-vox").waitFor({ timeout: 15000 });
    });

  // 1f. Built-in tiles show their ready WebP picture after Show all and a full scroll: every picture decodes, no tile
  // falls back to a canvas. With the picture folder blocked, a visible tile falls back to the drawn 3D canvas.
  const builtInTiles = (page: Page) =>
    page.evaluate(async () => {
      // fetch().json() returns any; characters.json is this shape.
      const list = (await (await fetch("/assets/characters.json")).json()) as { id: string; url: string }[];
      const builtIn = new Set(list.filter((e) => e.url === "/assets/" + e.id + ".png").map((e) => e.id));
      return [...document.querySelectorAll<HTMLElement>("#characters .char-option")]
        .filter((tile) => tile.offsetParent !== null)
        .map((tile) => {
          const id = tile.querySelector<HTMLInputElement>("input[name=character]")?.value ?? "";
          const img = tile.querySelector<HTMLImageElement>("img.vox");
          return {
            id,
            builtIn: builtIn.has(id),
            naturalWidth: img?.naturalWidth ?? 0,
            canvases: tile.querySelectorAll("canvas").length,
          };
        });
    });
  for (const s of sizes)
    await withPage(slow(8, s), async (page) => {
      await page.goto(base + "/?channel=nesszerra");
      await page.waitForSelector("#characters input[name=character]");
      await page.click("#more-chars");
      await page.waitForTimeout(500);
      await page.evaluate(async () => {
        for (let y = 0; y <= document.documentElement.scrollHeight; y += 400) {
          window.scrollTo(0, y);
          await new Promise((done) => setTimeout(done, 120));
        }
      });
      await page.waitForTimeout(2500);
      // One slow frame on a box lets the scroll above pass tiles that were never drawn, so their lazy pictures never
      // start (measured: 4 blank tiles in 1 run of 4). Bring each such tile into view once more.
      for (let round = 0; softGpu && round < 20; round++) {
        const missed = (await builtInTiles(page)).find((t) => t.builtIn && t.naturalWidth === 0);
        if (!missed) break;
        await page
          .locator(`#characters .char-option:has(input[name=character][value="${missed.id}"])`)
          .evaluate((tile) => tile.scrollIntoView({ block: "center" }));
        await page.waitForTimeout(500);
      }
      const tiles = (await builtInTiles(page)).filter((t) => t.builtIn);
      assert.ok(tiles.length > 150, "Show all lists the built-in tiles, got " + tiles.length);
      const blank = tiles.filter((t) => t.naturalWidth === 0).map((t) => t.id);
      assert.deepEqual(blank, [], "built-in tiles without a loaded picture");
      const withCanvas = tiles.filter((t) => t.canvases > 0).map((t) => t.id);
      assert.deepEqual(withCanvas, [], "built-in tiles that fell back to a canvas");
    });

  await withPage(sizes[0], async (page) => {
    await page.route(/\/assets\/thumb\//, (r) => r.abort());
    await page.goto(base + "/?channel=nesszerra");
    await page.waitForSelector("#characters input[name=character]");
    const first = page.locator("#characters .char-option:visible").first();
    // the picker sits below the fold in the chat-first layout and tiles paint only near the viewport, so scroll to it like a user would
    await first.scrollIntoViewIfNeeded();
    // the image's span starts with has-vox, so wait for the fallback canvas, whose span gets it once painted
    await first.locator(".thumb.has-vox canvas.vox").waitFor({ timeout: 15000 });
    const drawn = await first.locator("canvas.vox").evaluate((c: HTMLCanvasElement) => {
      const data = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data; // canvas is 2d, see voxthumb.ts
      let opaque = 0;
      for (const alpha of data.filter((_, i) => i % 4 === 3)) if (alpha > 0) opaque++;
      return opaque;
    });
    assert.ok(drawn > 0, "fallback canvas drew no pixels");
  });

  // Hover previews the hovered character on the 3D stage (the readout names it), also on a tile never hovered before and
  // when its picture arrives late; leaving puts the picked character back.
  const labelOf = (page: Page, id: string) =>
    page.evaluate(async (want) => {
      // fetch().json() returns any; characters.json is this shape.
      const list = (await (await fetch("/assets/characters.json")).json()) as { id: string; label?: string }[];
      const e = list.find((c) => c.id === want);
      return e ? e.label || e.id : "";
    }, id);
  const readout = (page: Page) => page.locator("#readout-name").textContent();
  await withPage({ width: 1280, height: 800 }, async (page) => {
    await page.goto(base + "/?channel=nesszerra");
    await page.waitForSelector("#characters input[name=character]");
    const picked = await page.locator("#characters input[name=character]:checked").inputValue();
    const pickedName = await labelOf(page, picked);
    await page.waitForFunction((n) => document.querySelector("#readout-name")?.textContent === n, pickedName, {
      timeout: 15000,
    });
    const tile = page.locator("#characters .char-option:visible:not(:has(input:checked))").nth(5);
    const id = await tile.locator("input[name=character]").inputValue();
    const hoveredName = await labelOf(page, id);
    await tile.hover();
    await page.waitForFunction((n) => document.querySelector("#readout-name")?.textContent === n, hoveredName, {
      timeout: 10000,
    });
    await page.mouse.move(0, 0);
    await page.waitForFunction((n) => document.querySelector("#readout-name")?.textContent === n, pickedName, {
      timeout: 5000,
    });
    assert.equal(await readout(page), pickedName, "leaving the tile puts the picked character back");
  });
  await withPage({ width: 1280, height: 800 }, async (page) => {
    await page.goto(base + "/?channel=nesszerra");
    await page.waitForSelector("#characters input[name=character]");
    const picked = await page.locator("#characters input[name=character]:checked").inputValue();
    const pickedName = await labelOf(page, picked);
    await page.waitForFunction((n) => document.querySelector("#readout-name")?.textContent === n, pickedName, {
      timeout: 15000,
    });
    const tile = page.locator("#characters .char-option:visible:not(:has(input:checked))").nth(7);
    const id = await tile.locator("input[name=character]").inputValue();
    // the hovered tile's idle picture arrives 1 s late; the pointer leaves before it does
    await page.route(new RegExp("/assets/idle/" + id + "\\.png$"), async (r) => {
      await new Promise((done) => setTimeout(done, 1000));
      await r.continue();
    });
    await tile.hover();
    await page.waitForTimeout(300);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(1800);
    assert.equal(await readout(page), pickedName, "a late picture put the stage on the hovered character");
  });
  // With the picture folder blocked, a hovered tile falls back to its live sprite: it requests one sheet and walks.
  await withPage(slow(8, sizes[0]), async (page) => {
    await page.route(/\/assets\/thumb\//, (r) => r.abort());
    const sheets: string[] = [];
    page.on("request", (r) => {
      if (/\/assets\/[^/?]+\.png(\?|$)/.test(r.url())) sheets.push(r.url());
    });
    await page.goto(base + "/?channel=nesszerra");
    await page.waitForSelector("#characters input[name=character]");
    await page.waitForTimeout(2000);
    const tile = page.locator("#characters .char-option:visible:not(:has(input:checked))").nth(3);
    await tile.locator("canvas.sprite").first().waitFor({ state: "attached", timeout: 15000 });
    const before = sheets.length;
    await tile.hover();
    await page.waitForTimeout(1500);
    assert.equal(sheets.length - before, 1, "a hovered fallback tile requests one sheet");
    const frames = new Set<string>();
    for (let i = 0; i < 40 && frames.size < 2; i++) {
      await tile.hover({ position: { x: 20 + (i % 2), y: 20 } });
      // locator.evaluate hands the element as Element; a sprite is always a canvas here.
      frames.add(await tile.locator("canvas.sprite").evaluate((c) => (c as HTMLCanvasElement).toDataURL()));
      await page.waitForTimeout(250);
    }
    assert.ok(frames.size > 1, "a hovered fallback tile walks (its canvas changes)");
  });

  // 2. Signed out with Twitch configured (stubbed session): sign-in buttons show.
  await withPage(sizes[0], async (page) => {
    await stubSession(page, null);
    await visit(page, "/?channel=nesszerra", "#save-signin:visible");
    await page.screenshot({ path: shots + "/viewer-signed-out-configured-1280.png", fullPage: false });
  });

  // 2b. Character resets: a browser that signed in before is told the signed-out fighter isn't theirs, edits made
  // before signing in come back after it, and a viewer with no fighter here is offered the one from another channel.
  await withPage(sizes[1], async (page) => {
    let signedIn = false;
    await stubSession(page, () => (signedIn ? user : null));
    await page.route("**/api/access/nesszerra", (r) => json(r, viewerAccess));
    await page.route("**/api/profile/nesszerra", (r) => json(r, null));
    await page.route("**/api/profile/nesszerra/others", (r) =>
      json(r, {
        fighters: [
          { channel: "miolafff", avatar: "player", color: "#aabbcc", defaultAbility: "heal", lastSeen: 5 },
          { channel: "gone", avatar: "no-such-character", color: "#000000", defaultAbility: "strike", lastSeen: 1 },
        ],
      }),
    );
    await page.route("**/auth/login*", (r) => {
      signedIn = true;
      return r.fulfill({ status: 302, headers: { location: base + "/?channel=nesszerra&signed_in=1" } });
    });
    await visit(page, "/?channel=nesszerra", "#save-signin:visible");
    await textIs(page, "#save-status", "");
    await page.evaluate(() => localStorage.setItem("pixfray:signed-in", "1"));
    await page.reload();
    await waitText(page, "#save-status", /signed out/);
    await page.locator("#char-soldier").check({ force: true });
    await page.locator("#save-signin").click();
    await waitText(page, "#save-status", /from before you signed in are back/);
    await checkedIs(page, "#char-soldier", true, "the pick made while signed out came back");
    await hidden(page, "#others", "a restored draft is not replaced by an offer");
    await page.screenshot({ path: shots + "/viewer-draft-restored-390.png", fullPage: false });
    // A plain visit with no fighter here: one offer per usable fighter elsewhere. A fresh visit, not a reload:
    // a reload restores the scroll position, and past 40px the chat panel folds and hides the offer.
    await visit(page, "/?channel=nesszerra", "#others:not([hidden]) button");
    assert.deepEqual(
      await page.locator("#others button").allTextContents(),
      ["Use my miolafff fighter"],
      "unknown characters are not offered",
    );
    await page.locator("#others button").click();
    await checkedIs(page, "#char-player", true);
    await shot(page, "viewer-others-offer-390", false);
  });

  // 3. Signed-in viewer (stubbed session/profile/leaderboard; catalog and state are real).
  for (const s of sizes)
    await withPage(slow(12, s), async (page) => {
      let posted = null,
        bought = null,
        repriced = false;
      // The first confirmed buy meets a price a mod just changed (Mouse $10 -> $11); the page reloads the shop list.
      await page.route("**/api/shop/nesszerra", async (r) => {
        if (r.request().method() === "GET") {
          if (!repriced) return r.continue();
          const res = await r.fetch(),
            list = await res.json();
          list.pets = list.pets.map((p: { id: string }) => (p.id === "mouse" ? { ...p, price: 11 } : p));
          return r.fulfill({ response: res, json: list });
        }
        bought = r.request().postDataJSON();
        if (!repriced) {
          repriced = true;
          return json(r, { error: "price_changed", reason: "price_changed", price: 11 }, 409);
        }
        return json(r, {
          ok: true,
          reason: "bought",
          kind: "pet",
          id: bought.id,
          price: 11,
          dollars: 1,
          owned: { pets: [bought.id], hats: [], slots: 1 },
        });
      });
      await stubViewer(
        page,
        (r) => {
          if (r.request().method() !== "POST")
            return json(r, myFighter({ bonus: 1, checkins: 4, streak: 3, dollars: 12 }));
          posted = r.request().postDataJSON();
          return json(r, {
            profile: { ...board[1], bonus: 1, checkins: 4, streak: 3, dollars: 12, ...posted },
            revision: 9,
          });
        },
        board,
      );
      await visit(page, "/?channel=nesszerra", "#save:not([hidden])");
      await countIs(page, "input[name=ability]", 0, "no ability picker with quick duels");
      await hidden(page, "#admin-link");
      await page.waitForSelector("#leaderboard tr.me", { state: "attached" });
      await page.locator("label[for=char-adventurer]").click();
      await page.locator('.swatch[data-color="#34d399"]').click();
      // Builds: one free slot; the next costs $60.
      await buttonOff(page, "Buy build slot 2 for $60", "$12 is not enough for a slot");
      // Hats and upgrades: 2 wins + 1 check-in point = 3 points; the crown needs 20 wins.
      await textHas(page, "#points-note", /3 of 3 points/);
      await page.locator("#tab-shop").click();
      await page.locator("label[for=hat-cap]").click();
      assert.ok((await text(page, "#upgrades-help")).includes("2 from wins and 1 from check-ins"));
      // Shop: hats past the wins can be bought; a pet buy needs a second click to confirm, then the pet is picked.
      const crown = page.getByRole("button", { name: /^Buy Crown hat for \$60, you need \$48 more$/ });
      assert.equal(await crown.isDisabled(), true, "$12 is not enough for the crown");
      assert.equal(await crown.textContent(), "Need $48 more", "an item out of reach says how far off it is");
      // Cosmetics: every price is the channel's config default; trying one on blocks Save until it's bought.
      // The shop shows one section at a time; its section links switch between them.
      await hidden(page, "#shop-accessory", "only the Hats section shows first");
      await page.locator('.jump a[href="#shop-accessory"]').click();
      await hidden(page, "#hat-picker");
      await buttonOff(page, "Buy Cape for $25");
      await page.locator('.jump a[href="#shop-title"]').click();
      await textIs(page, ".jump a[aria-current]", "Titles");
      await buttonOff(page, "Buy Iron Wall title for $15");
      // A loot-only title: no price or Buy button, and it can't be tried on until a loot drop gives it.
      assert.equal(await page.locator("#title-goblin").isDisabled(), true, "a loot-only title can't be picked");
      assert.equal(await page.getByRole("button", { name: /^Buy Loot Goblin/ }).count(), 0, "never for sale");
      await page.locator("label[for=title-wall]").click();
      await page.locator("#save").click();
      assert.equal(posted, null);
      await page.locator("label[for=title-none]").click();
      await page.evaluate(() => scrollTo(0, 0));
      await page.screenshot({ path: shots + "/viewer-shop-" + s.name + ".png", fullPage: true });
      await page.locator("#tab-pets").click();
      // the pack's 3 places come first: the lead free and empty, the other two priced and locked
      await countIs(page, "#pet-slots .pet-slot", 3, "the Pets tab opens on 3 places");
      await textIs(page, "#pet-slots .pet-slot:nth-child(1) .pet-slot-name", "Empty");
      await countIs(page, "#pet-slots .pet-slot.is-locked", 2, "a fighter that bought no slot has one place open");
      await textIs(page, "#pet-total", "No pets brought yet. Tap an owned pet below.");
      await buttonOff(page, "Buy Dragon for $300");
      const buyMouse = page.getByRole("button", { name: "Buy Mouse for $10" });
      await buyMouse.click();
      assert.equal(bought, null, "the first click only asks to confirm");
      await buyMouse.click();
      await waitText(page, "#pet-status", /price changed/);
      assert.deepEqual(bought, { kind: "pet", id: "mouse", price: 10 });
      const buyMouse2 = page.getByRole("button", { name: "Buy Mouse for $11" });
      await buyMouse2.click();
      await buyMouse2.click();
      await waitText(page, "#pet-status", /^Bought/);
      assert.deepEqual(bought, { kind: "pet", id: "mouse", price: 11 });
      await checkedIs(page, "#pet-mouse", true, "a bought pet comes along at once");
      await textIs(page, "#pet-slots .pet-slot:nth-child(1) .pet-slot-name", "Mouse", "the bought pet leads the pack");
      await textIs(page, "#pet-total", "Total pet boost: +1 power");
      await textIs(page, "#stat-dollars", "$1");
      await textHas(page, "#pet-note", /1 owned, 1 of 3 slots, \$1 duel dollars/);
      await countIs(page, "#items-petcolor input", 12, "eleven pet colors (no Rainbow: fighters only) and none");
      await page.evaluate(() => scrollTo(0, 0));
      await page.screenshot({ path: shots + "/viewer-pets-" + s.name + ".png", fullPage: true });
      await page.locator("#tab-fighter").click();
      await page.getByRole("button", { name: "Put a level into Power for 1 point" }).click();
      await page.getByRole("button", { name: "Put a level into Power for 1 point" }).click();
      await page.getByRole("button", { name: "Put a level into Luck for 1 point" }).click();
      await buttonOff(page, "Put a level into Guard for 1 point", "no points left");
      await textHas(page, "#save-status", /unsaved/i);
      if (s.name === "1280")
        await page.screenshot({ path: shots + "/viewer-signed-in-editing-1280.png", fullPage: true });
      await page.locator("#save").click();
      await waitText(page, "#save-status", /^Saved/);
      assert.deepEqual(posted, {
        ...noItems,
        avatar: "adventurer",
        color: "#34d399",
        defaultAbility: "heal", // the saved ability is kept as is
        stats: { power: 2, guard: 0, luck: 1, crit: 0, dodge: 0, counter: 0, vitality: 0 },
        hat: "cap",
        pet: "mouse",
        morePets: [], // an untouched pack saves as an empty follower list, not a missing field
        petSpots: ["behind"], // a newly brought pet stands behind until it is moved
        build: 0,
      });
      await textHas(page, "#upgrade-list", /2 \/ 16 \+1/, "the mouse adds +1 power past the points");
      await textHas(page, "#upgrade-list", /\+12% damage dealt \(1 from your pet\)/, "plain numbers, pet included");
      await noOverflow(page, "viewer signed-in " + s.name);
      // the crown race above the leaderboard: last week's winner, rows, and no sideways scroll at this width
      await page.locator("#tab-ranks").click();
      await page.waitForFunction(() => document.querySelectorAll("#crown-table tbody tr").length === 2);
      await textHas(
        page,
        "#crown-champ",
        /Pixel won last week with 31 points and wears the crown/,
        "the champion is named at " + s.name,
      );
      await textHas(
        page,
        "#crown-table tbody tr:nth-child(2)",
        /Pixel\s*Champion\s*16/,
        "the tag follows the champion",
      );
      assert.ok(await fitsWrap(page, "#crown-table"), "crown table fits without sideways scrolling at " + s.name);
      if (s.name !== "1280") {
        // phones: explanation tables wrap instead of scrolling sideways, and the fighter bar stays at the bottom while picking
        await page.locator("#tab-rules").click();
        for (const w of await page.locator(".table-wrap:has(.prose-table)").all())
          assert.ok(await w.evaluate((n) => n.scrollWidth <= n.clientWidth + 1), "duel table fits at " + s.name);
        await page.locator("#tab-ranks").click();
        await visibleIs(page, "#leaderboard th.col-char", false, "no Character column on phones");
        assert.ok(await fitsWrap(page, "#leaderboard"), "leaderboard fits without sideways scrolling at " + s.name);
        // a section link from Ranks: the stage comes back and the jump lands below it in the same frame
        await page.evaluate(() => (location.hash = "upgrades"));
        await page.waitForFunction(
          () => document.querySelector("#tab-fighter")?.getAttribute("aria-selected") === "true",
        );
        const bar = await box(page, ".fight-stage"),
          vh = page.viewportSize()!.height; // newPage sets a viewport
        assert.ok(
          Math.abs(bar.y) <= 1 && bar.height < vh / 2,
          "preview bar sticks to the top of the screen at " + s.name + ": " + JSON.stringify(bar),
        );
        // the tabs stick under the compact preview, so the section clears them too
        const up = await box(page, "#upgrades"),
          tabRow = await box(page, ".fight-pick .tabs");
        assert.ok(
          up.y >= Math.max(bar.y + bar.height, tabRow.y + tabRow.height) - 1,
          "the picked section scrolls clear of the preview bar and tabs at " +
            s.name +
            ": " +
            JSON.stringify({ up, bar, tabRow }),
        );
        await page.screenshot({ path: shots + "/viewer-signed-in-picking-" + s.name + ".png" });
      }
      await page.screenshot({ path: shots + "/viewer-signed-in-" + s.name + ".png", fullPage: true });
      // last, because it scrolls the page
      await page.locator("#tab-ranks").click();
      // the picture waits for the tab's fade-in to end
      await page
        .locator("#panel-ranks")
        .evaluate((n) => Promise.all([n, ...n.children].flatMap((e) => e.getAnimations().map((a) => a.finished))));
      await shot(page, "viewer-ranks-" + s.name, "#panel-ranks");
    });

  // 3a. A purchase the server took but whose answer the page can't read: the page says it may have gone through and
  // doesn't offer the same buy again.
  await withPage(sizes[0], async (page) => {
    let buys = 0;
    await page.route("**/api/shop/nesszerra", async (r) => {
      if (r.request().method() === "GET") return r.continue();
      buys++;
      return json(r, { ok: true, reason: "bought" }); // no dollars or owned: unreadable to the page
    });
    await stubViewer(page, myFighter({ dollars: 12 }), board);
    await visit(page, "/?channel=nesszerra", "#save:not([hidden])");
    await page.locator("#tab-pets").click();
    const buyMouse = page.getByRole("button", { name: "Buy Mouse for $10" });
    await buyMouse.click();
    await buyMouse.click();
    await waitText(page, "#pet-status", /may have gone through/);
    await textIs(
      page,
      "#pet-status",
      "Your purchase may have gone through, but this page couldn't read the answer. Reload the page to check.",
    );
    assert.equal(await buyMouse.isDisabled(), true, "no second buy while the first may have gone through");
    assert.equal(buys, 1);
  });

  // 3a0. A pet slot being bought can't be bought again from a redrawn button, even when both slots cost the same; and
  //      the keyboard stays with the pets after a card is redrawn.
  await withPage(slow(8, sizes[0]!), async (page) => {
    let petSlots = 1,
      dollars = 900;
    const buys: Loose[] = []; // Loose: each /api/shop POST body, only counted
    const ownedNow = () => ({ pets: ["mouse", "frog"], hats: [], slots: 1, petSlots, rolls: {}, rerolled: [] });
    let answer = () => {};
    const held = new Promise<void>((done) => (answer = done));
    await page.route("**/api/shop/nesszerra", async (r) => {
      if (r.request().method() === "GET") return r.continue();
      buys.push(r.request().postDataJSON());
      await held;
      petSlots++;
      dollars -= 100;
      return json(r, { ok: true, reason: "bought", kind: "petslot", id: "", price: 100, dollars, owned: ownedNow() });
    });
    await stubViewer(page, (r) => json(r, myFighter({ bonus: 0, dollars, owned: ownedNow() })), board);
    await visit(page, "/?channel=nesszerra", "#save:not([hidden])");
    await clickSteady(page, "#tab-pets");
    const next = "#pet-slots .pet-slot.is-next .buy";
    await clickSteady(page, next);
    await clickSteady(page, next);
    await settles(async () => assert.equal(buys.length, 1));
    await page.evaluate(() => document.querySelector<HTMLInputElement>("#pet-mouse")?.click()); // redraws the strip
    await disabledIs(page, next, true, "the redrawn button waits for the answer");
    answer();
    await waitText(page, "#pet-status", /^Unlocked your 2nd pet slot/);
    assert.equal(buys.length, 1, "one slot, one purchase");
    await disabledIs(page, next, false, "the 3rd slot can be bought now");
    await page.evaluate(() => document.querySelector<HTMLInputElement>("#pet-frog")?.click());
    const focused = () => page.evaluate(() => document.activeElement?.id ?? "");
    await clickSteady(page, "#pet-slots .pet-slot:nth-child(2) .pet-slot-actions .btn:first-child");
    await textIs(page, "#pet-slots .pet-slot:nth-child(1) .pet-slot-name", "Frog", "Make lead");
    assert.equal(await focused(), "pet-pick-1", "on the new lead");
    await clickSteady(page, "#pet-pick-2");
    assert.equal(await focused(), "pet-pick-2", "on the pet picked for a spot");
    await clickSteady(page, "#pet-slots .pet-slot:nth-child(2) .pet-slot-actions .btn:last-child");
    assert.equal(await focused(), "pet-pick-1", "on the pet left after Remove");
  });

  // 3a1. The Pets tab brings up to 3 pets at once: the 3 places at the top, the 2nd and 3rd bought in order with duel
  //      dollars only, taps and keyboard Space to bring a pet and take it out, the summed boost, trying on a pet not
  //      owned, and the pack in the save, the Wearing list, the preview and the builds line. A bought slot needs no reload.
  for (const s of sizes)
    await withPage(slow(22, s), async (page) => {
      const ownedPets = ["mouse", "frog", "chick", "slime"];
      let petSlots = 1,
        dollars = 120;
      const buys: Loose[] = [], // Loose: each /api/shop POST body, read by field
        saves: Loose[] = []; // Loose: each saved profile body, read by field below
      const ownedNow = () => ({ pets: ownedPets, hats: [], slots: 1, petSlots, rolls: {}, rerolled: [] });
      // the channel sells the 2nd place for $100 and the 3rd for $250, in that order, at the price the page was shown
      await page.route("**/api/shop/nesszerra", async (r) => {
        if (r.request().method() === "GET") return r.continue();
        const body = r.request().postDataJSON();
        buys.push(body);
        const price = petSlots === 1 ? 100 : 250;
        if (body.kind !== "petslot" || body.id !== "" || body.price !== price)
          return json(r, { error: "price_changed", reason: "price_changed", price }, 409);
        petSlots++;
        dollars -= price;
        return json(r, {
          ok: true,
          reason: "bought",
          kind: "petslot",
          id: "",
          price,
          dollars,
          styleDollars: 40,
          owned: ownedNow(),
        });
      });
      await stubViewer(
        page,
        (r) => {
          if (r.request().method() !== "POST")
            return json(r, myFighter({ bonus: 0, dollars, styleDollars: 40, owned: ownedNow() }));
          const body = r.request().postDataJSON();
          saves.push(body);
          // duels since the page opened paid for the next place, and the answer brings the pack back
          dollars = 400;
          return json(r, { profile: { ...board[1], ...body, dollars, owned: ownedNow() }, revision: 11 });
        },
        board,
      );
      await visit(page, "/?channel=nesszerra", "#save:not([hidden])");
      await page.evaluate(() => {
        document.documentElement.dataset.petPage = "kept";
      });
      await page.locator("#tab-pets").click();
      // On a phone every locked place's Buy stays a 44px tap target, shown with 1 slot and with 2.
      const lockedBuysTall = async () => {
        const heights = await page
          .locator(".pet-slot .buy:visible")
          .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
        assert.ok(
          heights.length > 0 && heights.every((h) => h >= 44),
          "every visible locked-slot Buy is at least 44px tall at 390: " + heights.join(", "),
        );
      };

      // The 3 places lead the tab, then a checkbox per pet (several can be brought, so not a radio group).
      await countIs(page, "#pet-slots .pet-slot", 3, "3 places show as cards");
      await attrIs(page, "#pet-slots", "role", "group", "the places are a group");
      await textIs(page, "#pet-slots .pet-slot:nth-child(1) .pet-slot-role", "Lead");
      await textIs(page, "#pet-slots .pet-slot:nth-child(1) .pet-slot-name", "Empty");
      await textHas(page, "#pet-slots .pet-slot:nth-child(1)", /Pick a pet below/);
      await textIs(page, "#pet-slots .pet-slot:nth-child(2) .pet-slot-role", "2nd pet");
      await textIs(page, "#pet-slots .pet-slot:nth-child(2) .pet-slot-price", "$100");
      await textIs(page, "#pet-slots .pet-slot:nth-child(3) .pet-slot-price", "$250");
      await attrHas(page, "#pet-slots .pet-slot:nth-child(2)", "class", /is-next/, "only the next place is buyable");
      await textHas(page, "#pet-slots .pet-slot:nth-child(3)", /Unlock 2nd slot first/);
      await countIs(page, "#pet-slots .pet-slot:nth-child(3) .buy", 0, "the 3rd place isn't offered before the 2nd");
      if (s.name === "390") await lockedBuysTall();
      // The desktop thumb and the locked place's lock icon are both 64px square, so the row reads as one size.
      if (s.name === "1280") {
        const thumb = await box(page, "#pet-slots .pet-slot:nth-child(1) .thumb");
        const lock = await box(page, "#pet-slots .pet-slot:nth-child(2) .pet-slot-lock");
        assert.ok(
          Math.abs(thumb.width - 64) <= 1 && Math.abs(thumb.height - 64) <= 1,
          "pet thumb is 64px square at 1280: " + thumb.width + "x" + thumb.height,
        );
        assert.ok(
          Math.abs(lock.width - 64) <= 1 && Math.abs(lock.height - 64) <= 1,
          "locked place lock is 64px square at 1280: " + lock.width + "x" + lock.height,
        );
      }
      await attrIs(page, "#pet-list", "role", "group", "more than one pet can be brought, so it is not a radio group");
      await countIs(page, "#pet-list input[type=radio]", 0, "no radio is left in the pet grid");
      await countIs(page, "#pet-none", 0, "taking every pet out is Remove, not a No pet tile");
      assert.ok(
        (await page.locator("#pet-list input[name=pets]").count()) >= ownedPets.length,
        "every pet has a box to bring it",
      );
      await textIs(page, "#pet-note", "(4 owned, 1 of 3 slots, $120 duel dollars)");
      // pets and their places take duel dollars only: the $40 of style dollars never counts toward one
      const buyDragon = page.getByRole("button", { name: "Buy Dragon for $300, you need $180 more" });
      assert.equal(await buyDragon.isDisabled(), true, "$120 of duel dollars is short of a $300 pet");
      assert.equal(await buyDragon.textContent(), "Need $180 more");
      assert.equal(await buyDragon.getAttribute("title"), "Costs $300; you have $120 duel dollars");

      // Keyboard: Space brings the focused pet, and with one place a second owned pet swaps the lead instead of adding.
      await page.evaluate(() => document.querySelector<HTMLInputElement>("#pet-mouse")?.focus());
      await page.keyboard.press("Space");
      await checkedIs(page, "#pet-mouse", true, "Space brings the focused pet");
      await textIs(page, "#pet-slots .pet-slot:nth-child(1) .pet-slot-name", "Mouse");
      await textIs(page, "#pet-total", "Total pet boost: +1 power");
      await textIs(page, "#petcolor-help", "Tints your pet on stream.");
      await attrHas(page, "#preview", "aria-label", /with Mouse \(Behind\)$/);
      await page.evaluate(() => document.querySelector<HTMLInputElement>("#pet-frog")?.focus());
      await page.keyboard.press("Space");
      await checkedIs(page, "#pet-frog", true, "the pet that takes the place");
      await checkedIs(
        page,
        "#pet-mouse",
        false,
        "one place: tapping another owned pet swaps the lead, as easy as before",
      );
      await textIs(page, "#pet-slots .pet-slot:nth-child(1) .pet-slot-name", "Frog");
      await countIs(page, "#pet-slots .pet-slot.is-locked", 2, "swapping never opens a place that costs money");

      // Buying the 2nd place: the first click only asks to confirm, then the card redraws with no reload.
      await clickSteady(page, "#pet-slots .pet-slot.is-next .buy");
      assert.equal(buys.length, 0, "the first click only asks to confirm");
      await textIs(page, "#pet-slots .pet-slot.is-next .buy", "Confirm: spend $100");
      await clickSteady(page, "#pet-slots .pet-slot.is-next .buy");
      await waitText(page, "#pet-status", /^Unlocked your 2nd pet slot for \$100\./);
      await attrIs(page, "#pet-status", "class", "status ok");
      assert.deepEqual(buys.at(-1), { kind: "petslot", id: "", price: 100 }, "bought at the price the page showed");
      await textIs(page, "#pet-slots .pet-slot:nth-child(2) .pet-slot-name", "Empty", "the place is open now");
      await textHas(page, "#pet-slots .pet-slot:nth-child(2)", /Open slot/);
      await countIs(page, "#pet-slots .pet-slot.is-locked", 1, "only the 3rd place stays locked");
      await attrHas(page, "#pet-slots .pet-slot:nth-child(3)", "class", /is-next/, "the next place is buyable now");
      assert.equal(
        await page.evaluate(() => document.documentElement.dataset.petPage),
        "kept",
        "the bought place shows without reloading the page",
      );
      await textIs(page, "#stat-dollars", "$20");
      if (s.name === "390") await lockedBuysTall();

      // Two places: an owned pet joins the lead, and a third one says what to do instead of dropping a pet.
      await clickSteady(page, "label[for=pet-chick]");
      await checkedIs(page, "#pet-chick", true);
      await textIs(page, "#pet-slots .pet-slot:nth-child(2) .pet-slot-name", "Chick");
      await textIs(page, "#pet-total", "Total pet boost: +1 power, +1 luck");
      await textIs(page, "#pet-list .char-option:has(#pet-frog) .pet-place-badge", "Lead");
      await textIs(page, "#pet-list .char-option:has(#pet-chick) .pet-place-badge", "2nd");
      await clickSteady(page, "label[for=pet-mouse]");
      await checkedIs(page, "#pet-mouse", false, "a full pack keeps its pets");
      await textIs(
        page,
        "#pet-status",
        "All 2 pet slots are full. Tap a brought pet to remove it, or unlock the 3rd slot for $250.",
      );
      await attrIs(page, "#pet-status", "class", "status warning");

      // A pet not owned still tries on: it takes a place, names its price, and blocks Save until it is bought.
      await clickSteady(page, "label[for=pet-dragon]");
      await checkedIs(page, "#pet-dragon", true, "an unowned pet previews too");
      await checkedIs(page, "#pet-chick", false, "the try-on takes a place in the preview");
      await textHas(page, "#pet-status", /^Trying on Dragon in the preview\. Buy it to bring it on stream\./);
      await textIs(page, "#pet-slots .pet-slot:nth-child(2) .pet-slot-name", "Dragon");
      await textIs(page, "#pet-slots .pet-slot:nth-child(2) .muted.small", "Try-on · $300");
      await textHas(page, "#pet-total", /Total pet boost: \+1 power, \+1 to 4 random stats/);
      await textHas(page, "#save-status", /^Trying on Dragon\. Buy it to save this look\./);
      await clickSteady(page, "label[for=pet-cat]");
      await checkedIs(page, "#pet-cat", true, "a second try-on replaces the first, it never stacks");
      await checkedIs(page, "#pet-dragon", false);
      await page.locator("#save").click();
      await waitText(page, "#save-status", /^Not saved: buy Cat first/);
      assert.equal(saves.length, 0, "a tried-on pet in a follower place blocks the save as the lead's does");

      // Saving the pack: the lead stays in `pet` and the follower rides in the new `morePets`.
      await clickSteady(page, "label[for=pet-cat]");
      await checkedIs(page, "#pet-cat", false, "tapping a brought pet takes it out again");
      await clickSteady(page, "label[for=pet-mouse]");
      await checkedIs(page, "#pet-mouse", true, "an open place takes it");
      await page.locator("#save").click();
      await waitText(page, "#save-status", /^Saved/);
      assert.equal(saves.at(-1)?.pet, "frog", "the lead pet stays in the field an older server reads");
      assert.deepEqual(saves.at(-1)?.morePets, ["mouse"], "the follower goes in the new list");
      assert.deepEqual(
        buys.map((b) => b.kind),
        ["petslot"],
        "bringing a pet buys nothing by itself",
      );

      // The 3rd place, all 3 full, then the pack's own actions.
      assert.deepEqual(
        await page.locator("#pet-slots .pet-slot-name").allTextContents(),
        ["Frog", "Mouse"],
        "the save round trip keeps the lead and its follower, and the 3rd place is still locked",
      );
      await clickSteady(page, "#pet-slots .pet-slot.is-next .buy");
      await clickSteady(page, "#pet-slots .pet-slot.is-next .buy");
      await waitText(page, "#pet-status", /^Unlocked your 3rd pet slot for \$250\./);
      assert.deepEqual(buys.at(-1), { kind: "petslot", id: "", price: 250 });
      await countIs(page, "#pet-slots .pet-slot.is-locked", 0, "all 3 places are open");
      await textIs(page, "#stat-dollars", "$150");
      await textIs(page, "#pet-slots .pet-slot:nth-child(3) .pet-slot-name", "Empty");
      await clickSteady(page, "label[for=pet-chick]");
      assert.deepEqual(
        await page.locator("#pet-slots .pet-slot-name").allTextContents(),
        ["Frog", "Mouse", "Chick"],
        "an owned pet takes the open 3rd place instead of dropping out",
      );
      await textIs(page, "#pet-list .char-option:has(#pet-chick) .pet-place-badge", "3rd");
      await textIs(page, "#pet-total", "Total pet boost: +2 power, +1 luck");
      await clickSteady(page, "label[for=pet-slime]");
      await textIs(page, "#pet-status", "All 3 pet slots are full. Tap a brought pet to remove it first.");
      await clickSteady(page, "#pet-slots .pet-slot:nth-child(3) .pet-slot-actions button:nth-child(1)");
      await textIs(page, "#pet-slots .pet-slot:nth-child(1) .pet-slot-name", "Chick", "Make lead moves it up");
      await textIs(page, "#pet-slots .pet-slot:nth-child(2) .pet-slot-name", "Frog");
      await textIs(page, "#pet-slots .pet-slot:nth-child(3) .pet-slot-name", "Mouse");
      await clickSteady(page, "#pet-slots .pet-slot:nth-child(2) .pet-slot-actions button:nth-child(2)");
      await textIs(page, "#pet-slots .pet-slot:nth-child(2) .pet-slot-name", "Mouse", "the pets behind close the gap");
      await textIs(page, "#pet-slots .pet-slot:nth-child(3) .pet-slot-name", "Empty");
      await clickSteady(page, "label[for=pet-slime]");
      await textIs(page, "#pet-total", "Total pet boost: +1 power, guard and luck");
      await textIs(page, "#petcolor-help", "Tints all your pets on stream.");

      // Everywhere the look is named, all 3 pets show in place order.
      assert.deepEqual(
        await page.locator("#loadout dt").allTextContents(),
        ["Character", "Colors", "Hat", "Accessory", "Pets", "Trail", "Win effect", "Title"],
        "the Wearing list says Pets once 2 or more are brought",
      );
      await textIs(page, "#loadout dd.loadout-pets", "Chick, Mouse, Slime");
      await countIs(page, "#loadout dd.loadout-pets .loadout-pet", 3, "each brought pet is its own Wearing entry");
      await hidden(page, "#loadout-total", "nothing in the pack is left to buy");
      await attrHas(
        page,
        "#preview",
        "aria-label",
        /with Chick \(On the shoulder\), Mouse \(In front\), Slime \(Behind\)/,
      );
      await textIs(page, "#build-list .build .build-pets", "Chick, Mouse, Slime");
      await textHas(page, "#upgrade-list", /\(1 from your pets\)/, "each stat names what the pack adds to it");

      // Desktop: the 3 places share one row. Phone: they stack in one column, buttons stay 44px and on one row,
      // the heading/intro/total are never clipped or covered, and the pack never pushes the page sideways.
      const leadAt = await box(page, "#pet-slots .pet-slot:nth-child(1)"),
        secondAt = await box(page, "#pet-slots .pet-slot:nth-child(2)"),
        thirdAt = await box(page, "#pet-slots .pet-slot:nth-child(3)"),
        wide = page.viewportSize()?.width ?? 0; // newPage sets a viewport
      if (s.name === "1280") {
        assert.equal(leadAt.y, secondAt.y, "the 3 places share one row at " + s.name);
        assert.equal(secondAt.y, thirdAt.y, "the 3 places share one row at " + s.name);
        assert.ok(secondAt.x > leadAt.x && thirdAt.x > secondAt.x, "lead, then 2nd, then 3rd at " + s.name);
      } else {
        assert.ok(secondAt.y > leadAt.y && thirdAt.y > secondAt.y, "the 3 places stack vertically at 390");
        assert.ok(
          Math.abs(secondAt.x - leadAt.x) <= 1 && Math.abs(thirdAt.x - leadAt.x) <= 1,
          "the 3 places are one column at 390: " + JSON.stringify({ leadAt, secondAt, thirdAt }),
        );
        const actionHeights = await page
          .locator(".pet-slot-actions .btn:visible")
          .evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
        assert.ok(
          actionHeights.length > 0 && actionHeights.every((h) => h >= 44),
          "every slot action button is at least 44px tall at 390: " + actionHeights.join(", "),
        );
        for (const n of [2, 3]) {
          const makeLead = await box(
              page,
              `#pet-slots .pet-slot:nth-child(${n}) .pet-slot-actions button:nth-child(1)`,
            ),
            remove = await box(page, `#pet-slots .pet-slot:nth-child(${n}) .pet-slot-actions button:nth-child(2)`);
          assert.ok(
            Math.abs(makeLead.y - remove.y) < 4,
            `Make lead and Remove share a row on the ${n === 2 ? "2nd" : "3rd"} card at 390: ` +
              JSON.stringify({ makeLead, remove }),
          );
        }
        await page.locator("#pet-slots").scrollIntoViewIfNeeded();
        const slotsAt = await box(page, "#pet-slots");
        for (const sel of ["#pets > legend", "#pets > p.muted.small", "#pet-total"]) {
          const at = await box(page, sel),
            dims = await page.locator(sel).evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth }));
          assert.ok(dims.sw <= dims.cw + 1, sel + " is not clipped sideways at 390: " + JSON.stringify(dims));
          assert.ok(at.x >= -1 && at.x + at.width <= 391, sel + " stays within 390px: " + JSON.stringify(at));
          assert.ok(
            at.y + at.height <= slotsAt.y + 1 || at.y >= slotsAt.y + slotsAt.height - 1,
            sel + " does not overlap #pet-slots at 390: " + JSON.stringify({ at, slotsAt }),
          );
        }
        // Jumping to #pets from another tab lands the heading and intro below the sticky stage and tabs.
        await page.locator("#tab-ranks").click();
        await page.evaluate(() => {
          location.hash = "pets";
        });
        await page.waitForFunction(() => document.querySelector("#tab-pets")?.getAttribute("aria-selected") === "true");
        const stageAt = await box(page, ".fight-stage"),
          tabsAt = await box(page, ".fight-pick .tabs"),
          legendAt = await box(page, "#pets > legend"),
          introAt = await box(page, "#pets > p.muted.small"),
          clearY = Math.max(stageAt.y + stageAt.height, tabsAt.y + tabsAt.height) - 1;
        assert.ok(
          legendAt.y >= clearY && introAt.y >= clearY,
          "the Pets heading and intro clear the sticky stage and tabs at 390: " +
            JSON.stringify({ legendAt, introAt, stageAt, tabsAt }),
        );
        await page.locator("#tab-pets").click();
      }
      assert.ok(thirdAt.x + thirdAt.width <= wide + 1, "the last place stays inside the page at " + s.name);
      await noOverflow(page, "pets with 3 brought at " + s.name);
      await page.evaluate(() => scrollTo(0, 0));
      await shot(page, "viewer-pet-pack-" + s.name, "#pets");
    });

  // 3a1b. Pet spots: the chooser is hidden with no pet and shown with 1 to 3; one tap moves a lone pet; with a pack,
  //       tap a pet (its spot button or its card), then tap an empty spot to move or a taken spot to swap. Make lead
  //       and Remove keep each pet on its spot, keyboard Enter/Space select and Escape clears, Reset restores the
  //       defaults, and the chosen spots save and survive a reload. On a phone every target stays at least 44px.
  for (const s of sizes)
    await withPage(slow(22, s), async (page) => {
      const ownedNow = () => ({
        pets: ["mouse", "frog", "chick", "slime"],
        hats: [],
        slots: 1,
        petSlots: 3,
        rolls: {},
        rerolled: [],
      });
      let saved: Loose = null; // Loose: each saved profile body, sent back on reload by these fields
      await stubViewer(
        page,
        (r) => {
          if (r.request().method() !== "POST")
            return json(r, myFighter({ bonus: 0, dollars: 500, styleDollars: 0, owned: ownedNow(), ...saved }));
          saved = r.request().postDataJSON();
          return json(r, { profile: { ...board[1], ...saved, dollars: 500, owned: ownedNow() }, revision: 11 });
        },
        board,
      );
      const spotBtn = (spot: string) => `.pet-spot-btn[data-spot="${spot}"]`,
        canvasSize = () =>
          page.locator("#pet-spot-canvas").evaluate((c) => {
            // c is #pet-spot-canvas, always a canvas element here
            const canvas = c as HTMLCanvasElement;
            return { width: canvas.width, clientWidth: canvas.clientWidth };
          }),
        badgeIs = (slot: number, label: string, msg?: string) =>
          textIs(page, `#pet-slots .pet-slot:nth-child(${slot}) .pet-slot-spot`, label, msg);
      await visit(page, "/?channel=nesszerra", "#save:not([hidden])");
      await page.locator("#tab-pets").click();
      await hidden(page, "#pet-spots", "no spot chooser with no pet brought at " + s.name);
      // One pet: the chooser appears, the lone pet is already picked, and one tap on a spot moves it.
      await clickSteady(page, "label[for=pet-mouse]");
      await checkedIs(page, "#pet-mouse", true, "the mouse comes along");
      await visibleIs(page, "#pet-spots", true, "the spot chooser shows with one pet at " + s.name);
      await countIs(page, ".pet-spot-btn", 6, "six spots to choose from");
      await textIs(page, "#pet-spots-hint", "Tap a spot to move your pet.");
      await badgeIs(1, "Behind", "a pet nobody placed stands behind");
      await attrIs(page, spotBtn("behind"), "aria-label", "Behind: Mouse (Lead), selected");
      await attrIs(page, spotBtn("front"), "aria-label", "Move Mouse to In front");
      await attrIs(page, spotBtn("head"), "aria-label", "Move Mouse to On the head");
      await disabledIs(page, "#pet-spots-reset", true, "Reset spots is off at the default place");
      await clickSteady(page, spotBtn("head"));
      await badgeIs(1, "On the head", "one tap moves the lone pet onto the head");
      await attrHas(page, "#preview", "aria-label", /with Mouse \(On the head\)/, "the preview names the new spot");
      // Escape unpicks the lone pet (it stays picked after a move); one tap on an empty spot still moves it.
      await page.keyboard.press("Escape");
      await attrIs(page, spotBtn("head"), "aria-label", "On the head: Mouse (Lead). Select to move");
      await attrIs(page, spotBtn("head"), "aria-pressed", "false");
      await clickSteady(page, spotBtn("front"));
      await badgeIs(1, "In front", "one tap moves the lone pet again after Escape");
      await clickSteady(page, spotBtn("head"));
      await badgeIs(1, "On the head", "the lone pet moves back on the head");
      await disabledIs(page, "#pet-spots-reset", false, "Reset spots wakes up after a move");
      await page.locator("#save").click();
      await waitText(page, "#save-status", /^Saved/);
      assert.equal(saved?.pet, "mouse", "the lead pet still saves in the old field");
      assert.deepEqual(saved?.morePets, [], "no followers ride along");
      assert.deepEqual(saved?.petSpots, ["head"], "the chosen spot saves with the rest of the fighter");
      await visit(page, "/?channel=nesszerra", "#save:not([hidden])");
      await page.locator("#tab-pets").click();
      await badgeIs(1, "On the head", "the chosen spot survives a reload");
      await clickSteady(page, "#pet-spots-reset");
      await badgeIs(1, "Behind", "Reset spots restores the default place");
      await disabledIs(page, "#pet-spots-reset", true, "Reset spots is off once the defaults are back");
      await attrHas(page, "#preview", "aria-label", /with Mouse \(Behind\)/);
      // A full pack stands behind, in front and on the shoulder by default. Escape forgets the pick the lone pet kept.
      await clickSteady(page, "label[for=pet-frog]");
      await clickSteady(page, "label[for=pet-chick]");
      assert.deepEqual(
        await page.locator("#pet-slots .pet-slot-name").allTextContents(),
        ["Mouse", "Frog", "Chick"],
        "all 3 pets come along",
      );
      await badgeIs(1, "Behind");
      await badgeIs(2, "In front");
      await badgeIs(3, "On the shoulder");
      await page.keyboard.press("Escape");
      await textIs(page, "#pet-spots-hint", "Tap a pet, then tap a spot.");
      await attrIs(page, spotBtn("behind"), "aria-label", "Behind: Mouse (Lead). Select to move");
      // Tap a pet on its spot button, then an empty spot: the pet moves there alone.
      await clickSteady(page, spotBtn("front"));
      await textIs(page, "#pet-spots-hint", "Moving Frog: tap a spot or another pet to swap.");
      await attrIs(page, spotBtn("front"), "aria-label", "In front: Frog (2nd), selected");
      await attrIs(page, spotBtn("front"), "aria-pressed", "true");
      await attrIs(page, spotBtn("behind"), "aria-label", "Behind: Mouse. Swap with Frog");
      await clickSteady(page, spotBtn("head"));
      await badgeIs(1, "Behind", "only the moved pet changes place");
      await badgeIs(2, "On the head", "the frog now stands on the head");
      await badgeIs(3, "On the shoulder");
      await attrHas(
        page,
        "#preview",
        "aria-label",
        /with Mouse \(Behind\), Frog \(On the head\), Chick \(On the shoulder\)/,
      );
      // Tap a pet on its card, then a taken spot: the two pets swap spots.
      await clickSteady(page, "#pet-slots .pet-slot:nth-child(1) .pet-slot-pick");
      await textIs(page, "#pet-spots-hint", "Moving Mouse: tap a spot or another pet to swap.");
      await attrIs(page, "#pet-slots .pet-slot:nth-child(1) .pet-slot-pick", "aria-pressed", "true");
      await attrIs(page, spotBtn("behind"), "aria-label", "Behind: Mouse (Lead), selected");
      await clickSteady(page, spotBtn("shoulder"));
      await badgeIs(1, "On the shoulder", "the mouse takes the chick's spot");
      await badgeIs(2, "On the head");
      await badgeIs(3, "Behind", "the chick takes the mouse's spot");
      await attrHas(
        page,
        "#preview",
        "aria-label",
        /with Mouse \(On the shoulder\), Frog \(On the head\), Chick \(Behind\)/,
        "the preview names every swapped spot",
      );
      // Keyboard: Enter picks the pet on the focused spot, Escape clears the pick and returns focus to that spot;
      // Space picks the same way.
      await page.locator(spotBtn("head")).focus();
      await page.keyboard.press("Enter");
      await textIs(page, "#pet-spots-hint", "Moving Frog: tap a spot or another pet to swap.");
      await attrIs(page, spotBtn("head"), "aria-label", "On the head: Frog (2nd), selected");
      await attrIs(page, spotBtn("head"), "aria-pressed", "true");
      await page.keyboard.press("Escape");
      await textIs(page, "#pet-spots-hint", "Tap a pet, then tap a spot.");
      await attrIs(page, spotBtn("head"), "aria-pressed", "false");
      assert.equal(
        await page.evaluate(() => document.activeElement?.getAttribute("data-spot")),
        "head",
        "Escape puts focus back on the spot that was moving",
      );
      await page.locator(spotBtn("behind")).focus();
      await page.keyboard.press("Space");
      await attrIs(
        page,
        spotBtn("behind"),
        "aria-label",
        "Behind: Chick (3rd), selected",
        "Space picks the focused spot too",
      );
      await page.keyboard.press("Escape");
      // A pick made before a pack change must not follow the place index onto another pet.
      await clickSteady(page, "#pet-slots .pet-slot:nth-child(3) .pet-slot-pick");
      await attrIs(page, "#pet-slots .pet-slot:nth-child(3) .pet-slot-pick", "aria-pressed", "true");
      // Make lead and Remove move pets between places, never off their spots.
      await clickSteady(page, "#pet-slots .pet-slot:nth-child(3) .pet-slot-actions button:nth-child(1)");
      await textIs(page, "#pet-spots-hint", "Tap a pet, then tap a spot.", "the pack change clears the stale pick");
      await attrIs(
        page,
        "#pet-slots .pet-slot:nth-child(3) .pet-slot-pick",
        "aria-pressed",
        "false",
        "no pet in the old picked place stays picked",
      );
      assert.deepEqual(
        await page.locator("#pet-slots .pet-slot-name").allTextContents(),
        ["Chick", "Mouse", "Frog"],
        "Make lead moves the chick up",
      );
      await badgeIs(1, "Behind", "the new lead keeps the behind spot");
      await badgeIs(2, "On the shoulder", "the mouse keeps the shoulder spot as 2nd");
      await badgeIs(3, "On the head", "the frog keeps the head spot as 3rd");
      await clickSteady(page, "#pet-slots .pet-slot:nth-child(2) .pet-slot-actions button:nth-child(2)");
      assert.deepEqual(
        await page.locator("#pet-slots .pet-slot-name").allTextContents(),
        ["Chick", "Frog", "Empty"],
        "Remove takes the mouse out",
      );
      await badgeIs(1, "Behind", "the chick keeps its spot");
      await badgeIs(2, "On the head", "the frog keeps its spot without the mouse");
      // The remaining spots save in pack order and survive a reload; Reset restores the two-pet defaults.
      await page.locator("#save").click();
      await waitText(page, "#save-status", /^Saved/);
      assert.equal(saved?.pet, "chick", "the new lead saves in the old field");
      assert.deepEqual(saved?.morePets, ["frog"], "the follower saves behind it");
      assert.deepEqual(saved?.petSpots, ["behind", "head"], "each pet's spot saves in pack order");
      await visit(page, "/?channel=nesszerra", "#save:not([hidden])");
      await page.locator("#tab-pets").click();
      assert.deepEqual(await page.locator("#pet-slots .pet-slot-name").allTextContents(), ["Chick", "Frog", "Empty"]);
      await badgeIs(1, "Behind", "the lead's spot survives the reload");
      await badgeIs(2, "On the head", "the follower's spot survives the reload");
      await disabledIs(page, "#pet-spots-reset", false, "Reset spots is on away from the defaults");
      await clickSteady(page, "#pet-spots-reset");
      await badgeIs(1, "Behind");
      await badgeIs(2, "In front", "Reset restores the 2-pet default places");
      await disabledIs(page, "#pet-spots-reset", true, "Reset spots is off at the defaults again");
      // Touch pointer drag: press the frog on In front and release over On the head to move it there.
      const dragFrom = await page.locator(spotBtn("front")).boundingBox(),
        dragTo = await page.locator(spotBtn("head")).boundingBox();
      assert.ok(dragFrom && dragTo, "both spot buttons have boxes to drag between");
      await page.evaluate(
        ({ from, to, spot }) => {
          const el = document.querySelector(`.pet-spot-btn[data-spot="${spot}"]`);
          el?.dispatchEvent(
            new PointerEvent("pointerdown", {
              pointerType: "touch",
              bubbles: true,
              clientX: from.x + from.width / 2,
              clientY: from.y + from.height / 2,
            }),
          );
          window.dispatchEvent(
            new PointerEvent("pointerup", {
              pointerType: "touch",
              bubbles: true,
              clientX: to.x + to.width / 2,
              clientY: to.y + to.height / 2,
            }),
          );
        },
        { from: dragFrom, to: dragTo, spot: "front" },
      );
      await badgeIs(2, "On the head", "a touch drag moves the frog to the head");
      // Hidden tab plus a resize: the chooser canvas repaints at the stage's new real width.
      await page.locator("#tab-fighter").click();
      await page.setViewportSize({ width: s.name === "1280" ? 700 : 500, height: s.height });
      await clickSteady(page, "#tab-pets");
      await settles(async () => {
        const resizedCanvas = await canvasSize();
        assert.ok(resizedCanvas.clientWidth > 0, "the chooser canvas has a width back on the Pets tab");
        assert.equal(
          resizedCanvas.width,
          Math.round(resizedCanvas.clientWidth),
          "the chooser canvas matches its stage width after a hidden-tab resize",
        );
      });
      await page.setViewportSize({ width: s.width, height: s.height });

      if (s.name !== "1280") {
        // Phone: no sideways scrolling, and every spot, Reset and slot-action target is at least 44px both ways.
        for (const sel of [".pet-spot-btn", "#pet-spots-reset", ".pet-slot-pick", ".pet-slot-actions .btn:visible"]) {
          const sizesOf = await page.locator(sel).evaluateAll((els) => els.map((e) => e.getBoundingClientRect()));
          assert.ok(
            sizesOf.length > 0 && sizesOf.every((r) => r.width >= 44 && r.height >= 44),
            "every " +
              sel +
              " target is at least 44px at 390: " +
              sizesOf.map((r) => r.width + "x" + r.height).join(", "),
          );
        }
        await noOverflow(page, "pet spots with 2 pets at 390");
        // The chooser canvas paints at its real width, so the stage is not squished sideways.
        const stageCanvas = await canvasSize();
        assert.equal(
          stageCanvas.width,
          Math.round(stageCanvas.clientWidth),
          "the chooser canvas matches its stage width at 390",
        );
      }
      await shot(page, "viewer-pet-spots-" + s.name, "#pets");
    });

  // 3a2. Signed out, the Pets tab only invites a sign-in; signed in, an uploaded pet in the 2nd place survives a reload.
  await withPage(sizes[1], async (page) => {
    await page.goto(base + "/?channel=nesszerra");
    await page.waitForSelector("#tab-pets");
    await page.locator("#tab-pets").click();
    await textIs(page, "#pet-total", "Sign in and save to buy pets and extra slots.");
    await textIs(page, "#pet-note", "");
    await textHas(page, "#pet-slots .pet-slot:nth-child(2)", /Duel dollars only/);
    await countIs(page, "#pet-slots .pet-slot.is-locked", 2, "signed out, both paid places stay locked");
  });
  await withPage(sizes[0], async (page) => {
    const ownedNow = () => ({
      pets: ["mouse", "p-mochi"],
      hats: [],
      slots: 1,
      petSlots: 2,
      rolls: {},
      rerolled: [],
    });
    let saved: Loose = null; // Loose: each saved profile body, sent back on reload by these fields
    await stubViewer(
      page,
      (r) => {
        if (r.request().method() !== "POST")
          return json(
            r,
            myFighter({
              bonus: 0,
              dollars: 500,
              styleDollars: 0,
              owned: ownedNow(),
              pet: "mouse",
              morePets: [],
              ...saved,
            }),
          );
        saved = r.request().postDataJSON();
        return json(r, { profile: { ...board[1], ...saved, dollars: 500, owned: ownedNow() }, revision: 11 });
      },
      board,
    );
    await page.route("**/api/shop/nesszerra", async (r) => {
      if (r.request().method() !== "GET") return r.continue();
      const real = await (await r.fetch()).json();
      return json(r, {
        ...real,
        pets: [
          ...real.pets,
          {
            id: "p-mochi",
            label: "Mochi",
            tier: "rare",
            price: null,
            boost: { guard: 2 },
            custom: true,
            url: "/api/pets/nesszerra/p-mochi",
          },
        ],
      });
    });
    await page.route("**/api/pets/nesszerra/p-mochi", (r) =>
      r.fulfill({ status: 200, contentType: "image/png", body: spritePng([120, 200, 60, 255]) }),
    );
    await visit(page, "/?channel=nesszerra", "#save:not([hidden])");
    await page.locator("#tab-pets").click();
    await clickSteady(page, "label[for=pet-p-mochi]");
    await checkedIs(page, "#pet-p-mochi", true, "the uploaded pet comes along in the open 2nd place");
    await textIs(page, "#pet-slots .pet-slot:nth-child(2) .pet-slot-name", "Mochi");
    await textIs(page, "#pet-list .char-option:has(#pet-p-mochi) .pet-place-badge", "2nd");
    await textIs(page, "#pet-total", "Total pet boost: +1 power, +2 guard");
    await textIs(page, "#loadout dd.loadout-pets", "Mouse, Mochi");
    await page.locator("#save").click();
    await waitText(page, "#save-status", /^Saved/);
    assert.equal(saved?.pet, "mouse", "the lead stays in the field an older server reads");
    assert.deepEqual(saved?.morePets, ["p-mochi"], "the uploaded pet saves in the follower list");
    await visit(page, "/?channel=nesszerra", "#save:not([hidden])");
    await page.locator("#tab-pets").click();
    await textIs(
      page,
      "#pet-slots .pet-slot:nth-child(2) .pet-slot-name",
      "Mochi",
      "the uploaded pet is still 2nd after a reload",
    );
    await textIs(page, "#pet-list .char-option:has(#pet-p-mochi) .pet-place-badge", "2nd");
    await textIs(page, "#pet-total", "Total pet boost: +1 power, +2 guard");
    await textIs(page, "#loadout dd.loadout-pets", "Mouse, Mochi");
    await countIs(page, "#loadout dd.loadout-pets .loadout-pet", 2, "both pets are Wearing entries after a reload");
  });

  // 3b. First run: back from Twitch sign-in with no fighter, save one, then the next step until the first duel.
  for (const s of sizes)
    await withPage(s, async (page) => {
      let saved: Loose = null; // Loose: the saved profile, sent back by field
      await stubViewer(
        page,
        (r) => {
          if (r.request().method() !== "POST") return json(r, saved);
          saved = { ...user, username: user.login, ...r.request().postDataJSON(), elo: 1000, wins: 0, losses: 0 };
          return json(r, { profile: saved, revision: 3 });
        },
        board.filter((p) => p.userId !== user.id),
      );
      await page.goto(base + "/?channel=nesszerra&signed_in=1");
      await waitText(page, "#save-status", /^Signed in/);
      assert.equal(new URL(page.url()).search, "?channel=nesszerra", "the signed_in flag is gone from the address");
      await hidden(page, "#next-step");
      await page.locator("label[for=char-adventurer]").click();
      await page.locator("#save").click();
      // past 40px the chat folds, which hides the next step by CSS; back at the top it unfolds
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForSelector("#next-step:not([hidden])");
      await textIs(page, "#save-status", "", "the next step replaces the plain saved line");
      // 2c: a fresh save with no record swaps the form row for the gold next step; a change of look brings Send back
      await visibleIs(page, "#next-duel", true, "Next: try one duel shows after a fresh save at " + s.name);
      await textIs(page, "#next-duel", "Next: try one duel", "the gold next step reads Next: try one duel");
      assert.equal(
        await page.evaluate(() => document.activeElement?.id),
        "next-duel",
        "after a save the keyboard is on the next step at " + s.name,
      );
      await visibleIs(page, "#save", false, "the save button leaves the form row once the next step shows");
      await page.click("label[for=char-soldier]");
      await visibleIs(page, "#next-duel", false, "a change of look hides the next step");
      await visibleIs(page, "#save", true, "a change of look brings Send back");
      if (s.name !== "1280") {
        // the stage, its rail and the whole chat panel fit the first screen with the next step shown
        const stage = await box(page, ".fight-stage"),
          chat = await box(page, ".fight-chat"),
          vh = page.viewportSize()!.height; // newPage sets a viewport
        assert.ok(
          chat.y >= 0 && chat.y + chat.height <= vh + 1 && stage.y + stage.height <= chat.y + 1,
          "stage and chat panel fit the first screen with the next step at " +
            s.name +
            ": " +
            JSON.stringify({ stage, chat }),
        );
      }
      await shot(page, "viewer-first-run-" + s.name, false);
    });

  // 3c. Your own sprite: a picture becomes a pixel sprite, the AI redraw replaces it, and it goes to the mods.
  //     Only the viewer's own approved sprite is in their character list.
  for (const s of sizes)
    await withPage(slow(8, s), async (page) => {
      const ball = (w: number, h: number) =>
        makePng(w, h, {
          pixel: (x, y) =>
            (x - w / 2) ** 2 + (y - h / 2) ** 2 < (h / 3) ** 2
              ? Math.abs(y - h / 2) < h / 20
                ? [30, 40, 220, 255]
                : [220, 30, 30, 255]
              : [250, 250, 248, 255],
        });
      let sent: Loose = null, // Loose: the posted sprite body, read by field below
        redraws = 0;
      const status = () => ({
        live: { id: "v-mine-aaaaaa", label: "Mine", url: "/api/assets/nesszerra/v-mine-aaaaaa", status: "live" },
        pending: sent ? { id: "v-my-cat-cccccc", label: sent.label, status: "pending", createdAt: now } : null,
        rejected: null,
        submitsLeft: sent ? 5 : 6,
        aiLeft: 3 - redraws,
        ai: { available: true, left: 3 - redraws },
        limits: { maxSide: 128, maxLabel: 24 },
      });
      await stubViewer(page, myFighter({ bonus: 0, checkins: 0, streak: 0, dollars: 0 }), board);
      await page.route("**/api/catalog/nesszerra", async (r) => {
        const real = await (await r.fetch()).json(),
          mine = (id: string, owner: string, label: string) => ({
            id,
            label,
            url: "/api/assets/nesszerra/" + id,
            frames: [{ x: 0, y: 0, w: 48, h: 64 }],
            fps: 8,
            anchor: { x: 0.5, y: 1 },
            mode: "single",
            combatFallback: "effects",
            animations: {},
            custom: true,
            owner,
          });
        return json(r, [...real, mine("v-mine-aaaaaa", user.id, "Mine"), mine("v-other-bbbbbb", "5005", "Not mine")]);
      });
      await page.route(/\/api\/(assets\/nesszerra\/v-|sprite\/nesszerra\/pending)/, (r) =>
        r.fulfill({ status: 200, contentType: "image/png", body: spritePng([220, 120, 30, 255]) }),
      );
      await page.route("**/api/sprite/nesszerra/redraw", (r) => {
        redraws++;
        return json(r, { ok: true, image: Buffer.from(ball(256, 256)).toString("base64"), left: 3 - redraws });
      });
      await page.route("**/api/sprite/nesszerra", (r) => {
        if (r.request().method() === "POST") {
          sent = r.request().postDataJSON();
          return json(r, { ok: true, pending: status().pending }, 201);
        }
        return json(r, status());
      });
      // every request of the page and its workers, for the tap tool's "nothing before the first tap" check
      const seen: string[] = [];
      page.context().on("request", (r) => void seen.push(r.url()));
      // On a box the moving 3D stage keeps the CPU-drawn GPU busy and the thumbnail reads block for up to 2 s; held
      // still, the longest task is 147 ms (measured), under the same cap.
      if (softGpu && s.name === "1280") await page.emulateMedia({ reducedMotion: "reduce" });
      await visit(page, "/?channel=nesszerra", "#sprite-maker:not([hidden])");
      await countIs(page, "#char-v-mine-aaaaaa", 1, "the viewer's own sprite is in their list");
      await countIs(page, "#char-v-other-bbbbbb", 0, "another viewer's sprite is not");
      await textHas(page, "#sprite-current", /Mine is approved/);
      await disabledIs(page, "#sprite-send", true);
      await page
        .locator("#sprite-file")
        .setInputFiles({ name: "my_cat.png", mimeType: "image/png", buffer: ball(300, 200) });
      await page.waitForSelector("#sprite-send:enabled");
      await valueIs(page, "#sprite-name", "my cat");
      await textHas(page, "#sprite-size", /^\d+ x 116 px$/);
      const painted = () =>
        page.locator("#sprite-canvas").evaluate((c: HTMLCanvasElement) => {
          const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data; // a 2d canvas, so the context exists
          let n = 0;
          for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
          return n;
        });
      assert.ok((await painted()) > 1000, "the preview shows the sprite");
      await tapToSelect(page, seen, s.name === "1280" ? "works" : "fails");
      await page.locator("#sprite-ai").click();
      await waitText(page, "#sprite-status", /^Redrawn/);
      await visibleIs(page, "#sprite-plain", true);
      await textHas(page, "#sprite-note", /2 AI redraws/);
      await shot(page, "viewer-sprite-maker-" + s.name, "#sprite-maker");
      await page.locator("#sprite-send").click();
      await waitText(page, "#sprite-current", /waiting for a mod/);
      await textHas(page, "#sprite-status", /^Sent/);
      assert.deepEqual([sent.label, sent.ai, sent.image.startsWith("iVBORw0KGgo")], ["my cat", true, true]);
      await disabledIs(page, "#sprite-send", true, "the form clears after sending");
    });

  // 3d. Add a walk: ticked without a tap downloads nothing and sends the still; after a tap the walk is built and sent.
  await withPage(sizes[0], async (page) => {
    await fakeTapWorker(page);
    await fakePoseWorker(page);
    const seen: string[] = [];
    page.context().on("request", (r) => void seen.push(r.url()));
    const sent = await stubSpriteMaker(page, undefined, 300);
    await visit(page, "/?channel=nesszerra", "#sprite-maker:not([hidden])");
    await loadFigure(page);
    await checkedIs(page, "#sprite-walk", false);
    await page.locator("#sprite-walk").check();
    await textIs(page, "#sprite-walk-status", "Tap your character in the picture first.");
    await page.waitForSelector("#sprite-send:enabled");
    assert.deepEqual(
      seen.filter((u) => /pose-worker|pose_landmarker/.test(u)),
      [],
      "no pose request while ticked without a tap",
    );
    await page.locator("#sprite-send").click();
    await waitText(page, "#sprite-status", /^Sent/);
    assert.equal(sent.length, 1);
    assert.equal("walk" in (sent[0] ?? {}), false, "ticked without a tap sends the still only");
    await loadFigure(page);
    await page.locator("#sprite-walk").check();
    await page.locator("#sprite-tap").click();
    await waitText(page, "#sprite-status", /^Cut out what you tapped/);
    await page.waitForSelector("#sprite-walk-canvas:not([hidden])");
    assert.ok(
      seen.some((u) => /pose-worker|pose_landmarker/.test(u)),
      "after a tap the walk tool is asked for",
    );
    await page.waitForSelector("#sprite-send:enabled");
    await page.locator("#sprite-untap").click();
    await textIs(page, "#sprite-walk-status", "Tap your character in the picture first.");
    await hidden(page, "#sprite-walk-canvas");
    await page.waitForSelector("#sprite-send:enabled");
    await page.locator("#sprite-tap").click();
    await waitText(page, "#sprite-status", /^Cut out what you tapped/);
    await page.waitForSelector("#sprite-walk-canvas:not([hidden])");
    await page.waitForSelector("#sprite-send:enabled");
    await page.locator("#sprite-send").click();
    await disabledIs(page, "#sprite-walk", true, "the walk box is locked while sending");
    await waitText(page, "#sprite-status", /^Sent/);
    assert.equal(sent.length, 2);
    assert.equal(typeof sent[1]?.walk, "string", "a built walk is sent with the still");
  });

  // 3e. The walk model request is aborted: the message shows, Send stays available and sends the still only.
  await withPage(sizes[0], async (page) => {
    await fakeTapWorker(page);
    await page.context().route(POSE_MODEL_URL, (r) => r.abort());
    const sent = await stubSpriteMaker(page);
    await visit(page, "/?channel=nesszerra", "#sprite-maker:not([hidden])");
    await loadFigure(page);
    await page.locator("#sprite-tap").click();
    await waitText(page, "#sprite-status", /^Cut out what you tapped/);
    await page.waitForSelector("#sprite-send:enabled");
    await page.locator("#sprite-walk").check();
    await waitText(
      page,
      "#sprite-walk-status",
      /^The walk tool could not load\. You can still send it; it moves as sprites do today\./,
    );
    await page.waitForSelector("#sprite-send:enabled");
    await page.locator("#sprite-send").click();
    await waitText(page, "#sprite-status", /^Sent/);
    assert.equal("walk" in (sent[0] ?? {}), false, "a failed walk sends the still only");
  });

  // 3f. A tap failure while a new picture is still being read never turns Send back on for the old picture.
  await withPage(slow(11, sizes[0]), async (page) => {
    // a frame takes up to 2 s on a box (measured), so a quicker answer hides the state this test waits for
    await fakeTapWorker(page, softGpu ? 4800 : 800);
    const sent = await stubSpriteMaker(page);
    await visit(page, "/?channel=nesszerra", "#sprite-maker:not([hidden])");
    await loadFigure(page);
    await page.evaluate(() => {
      const w = window as unknown as { __releaseDecode?: () => void }; // as: a hook only this test adds
      const orig = window.createImageBitmap.bind(window);
      // as: the test wraps createImageBitmap with the same signature, held until the test releases the decode
      window.createImageBitmap = (async (...args: Parameters<typeof createImageBitmap>) => {
        await new Promise<void>((r) => {
          w.__releaseDecode = r;
        });
        return orig(...args);
        // as: same call shape, the overloads can't be restated
      }) as typeof createImageBitmap;
    });
    await page.locator("#sprite-tap").click();
    await page.locator("#sprite-file").setInputFiles({ name: "next.png", mimeType: "image/png", buffer: figurePng() });
    await waitText(page, "#sprite-status", /^The tap tool could not load\./);
    // an old sprite job started by tapFailed would finish here; on a box that takes frames of up to 2 s (measured)
    await page.waitForTimeout(softGpu ? 4000 : 200);
    await disabledIs(page, "#sprite-send", true, "Send stays off while the new picture is still being read");
    // as: the hook set above
    await page.evaluate(() => (window as unknown as { __releaseDecode?: () => void }).__releaseDecode?.());
    await page.waitForSelector("#sprite-send:enabled");
    await page.locator("#sprite-send").click();
    await waitText(page, "#sprite-status", /^Sent/);
    assert.equal(sent.length, 1, "the new picture can be sent once it is ready");
  });

  // 3g. A new picture during a walk build drops the old walk, so the body matches the preview.
  await withPage(slow(10, sizes[0]), async (page) => {
    await fakeTapWorker(page);
    // a frame takes up to 2 s on a box (measured), so a quicker answer hides the state this test waits for
    await fakePoseWorker(page, softGpu ? 2400 : 400);
    const sent = await stubSpriteMaker(page);
    await visit(page, "/?channel=nesszerra", "#sprite-maker:not([hidden])");
    await loadFigure(page);
    await page.locator("#sprite-walk").check();
    await page.locator("#sprite-tap").click();
    await waitText(page, "#sprite-status", /^Cut out what you tapped/);
    await waitText(page, "#sprite-walk-status", /^Building your walk/);
    await page
      .locator("#sprite-file")
      .setInputFiles({ name: "second.png", mimeType: "image/png", buffer: figurePng() });
    await page.waitForSelector("#sprite-send:enabled");
    // the old pose/walk answers land here and must be ignored; on a box they come after 2.4 s, plus frames of up to 2 s
    await page.waitForTimeout(softGpu ? 6000 : 1000);
    await hidden(page, "#sprite-walk-canvas");
    await textIs(page, "#sprite-walk-status", "Tap your character in the picture first.");
    await page.locator("#sprite-send").click();
    await waitText(page, "#sprite-status", /^Sent/);
    assert.equal(sent.length, 1);
    assert.equal("walk" in (sent[0] ?? {}), false, "a new picture during a walk build sends the still only");
  });

  // 3h. An AI redraw locks the walk maker until its answer arrives.
  await withPage(sizes[0], async (page) => {
    await fakeTapWorker(page);
    await fakePoseWorker(page);
    const sent = await stubSpriteMaker(page, () => ({ ok: true, image: "", left: 2 }));
    let redraws = 0,
      started = () => {};
    const began = new Promise<void>((r) => {
      started = r;
    });
    let release = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    await page.route("**/api/sprite/nesszerra/redraw", async (r) => {
      redraws++;
      started();
      await gate;
      return json(r, { ok: true, image: Buffer.from(spritePng([30, 40, 220, 255])).toString("base64"), left: 2 });
    });
    await visit(page, "/?channel=nesszerra", "#sprite-maker:not([hidden])");
    await loadFigure(page);
    await page.locator("#sprite-walk").check();
    await page.locator("#sprite-tap").click();
    await page.waitForSelector("#sprite-walk-canvas:not([hidden])");
    await page.locator("#sprite-ai").click();
    await began;
    await textIs(page, "#sprite-walk-status", "");
    await disabledIs(page, "#sprite-walk", true, "walk box locked during redraw");
    await disabledIs(page, "#sprite-file", true, "file picker locked during redraw");
    await disabledIs(page, "#sprite-tap", true, "tap button locked during redraw");
    await disabledIs(page, "#sprite-untap", true, "untap button locked during redraw");
    await disabledIs(page, "#sprite-send", true, "Send locked during redraw");
    await disabledIs(page, "#sprite-ai", true, "Redraw locked during redraw");
    assert.equal(redraws, 1, "one redraw request");
    release();
    await waitText(page, "#sprite-walk-status", /^An AI redraw can't walk\. Use your picture to add a walk\.$/);
    await page.waitForSelector("#sprite-send:enabled");
    await page.locator("#sprite-send").click();
    await waitText(page, "#sprite-status", /^Sent/);
    assert.equal(sent.length, 1, "Send works after the redraw");
  });

  // 3i. A tap held open with the box ticked says the walk is being built.
  await withPage(sizes[0], async (page) => {
    const releaseTap = await holdTapWorker(page);
    await stubSpriteMaker(page);
    await visit(page, "/?channel=nesszerra", "#sprite-maker:not([hidden])");
    await loadFigure(page);
    await page.locator("#sprite-walk").check();
    await page.locator("#sprite-tap").click();
    await textIs(page, "#sprite-walk-status", "Building your walk…");
    releaseTap();
  });

  // 3j. Unticking Remove the background after a walk drops the walk and says why.
  await withPage(sizes[0], async (page) => {
    await fakeTapWorker(page);
    await fakePoseWorker(page);
    const sent = await stubSpriteMaker(page);
    await visit(page, "/?channel=nesszerra", "#sprite-maker:not([hidden])");
    await loadFigure(page);
    await page.locator("#sprite-walk").check();
    await page.locator("#sprite-tap").click();
    await page.waitForSelector("#sprite-walk-canvas:not([hidden])");
    await page.locator("#sprite-bg").uncheck();
    await textIs(page, "#sprite-walk-status", "Turn on Remove the background to add a walk.");
    await page.waitForSelector("#sprite-send:enabled");
    await page.locator("#sprite-send").click();
    await waitText(page, "#sprite-status", /^Sent/);
    assert.equal(sent.length, 1);
    assert.equal("walk" in (sent[0] ?? {}), false, "no walk sent after the background option is off");
  });

  // 3k. A real tap with the box unticked finishes without loading the pose tool.
  await withPage(slow(9, sizes[0]), async (page) => {
    const seen: string[] = [];
    page.context().on("request", (r) => void seen.push(r.url()));
    await page.context().route(MODEL_URL, (r) =>
      fs.existsSync(MODEL_CACHE)
        ? r.fulfill({
            status: 200,
            contentType: "application/octet-stream",
            headers: { "access-control-allow-origin": "*" },
            body: fs.readFileSync(MODEL_CACHE),
          })
        : r.continue(),
    );
    await stubSpriteMaker(page);
    await visit(page, "/?channel=nesszerra", "#sprite-maker:not([hidden])");
    const ball = makePng(120, 120, {
      pixel: (x, y) => ((x - 60) ** 2 + (y - 60) ** 2 < 40 ** 2 ? [40, 60, 220, 255] : [250, 250, 248, 255]),
    });
    await page.locator("#sprite-file").setInputFiles({ name: "ball.png", mimeType: "image/png", buffer: ball });
    await page.waitForSelector("#sprite-send:enabled");
    await checkedIs(page, "#sprite-walk", false);
    await page.locator("#sprite-tap").click();
    await waitText(page, "#sprite-status", /^Cut out what you tapped/, { timeout: 60000 });
    await page.waitForSelector("#sprite-send:enabled");
    assert.deepEqual(
      seen.filter((u) => /pose-worker|pose_landmarker/.test(u)),
      [],
      "no pose tool request for a tap with the box unticked",
    );
  });

  // 3l. Unticking the walk box while a tap is held open keeps Send and Redraw locked; the tap's answer rebuilds.
  await withPage(sizes[0], async (page) => {
    const releaseTap = await holdTapWorker(page);
    await fakePoseWorker(page);
    const sent = await stubSpriteMaker(page, () => ({ ok: true, image: "", left: 2 }));
    await visit(page, "/?channel=nesszerra", "#sprite-maker:not([hidden])");
    await loadFigure(page);
    await page.locator("#sprite-walk").check();
    await page.locator("#sprite-tap").click();
    await page.locator("#sprite-walk").uncheck();
    await page.waitForTimeout(1000); // the untick's rebuild answer lands while the tap is still held
    await disabledIs(page, "#sprite-send", true, "Send stays locked while the tap is held");
    await disabledIs(page, "#sprite-ai", true, "Redraw stays locked while the tap is held");
    assert.equal(sent.length, 0, "nothing sent yet");
    releaseTap();
    await page.waitForSelector("#sprite-send:enabled");
    await page.locator("#sprite-send").click();
    await waitText(page, "#sprite-status", /^Sent/);
    assert.equal(sent.length, 1, "one click sends one picture");
    assert.equal("walk" in (sent[0] ?? {}), false, "no walk sent after unticking during the tap");
  });

  // 3m. The box ticked, unticked and ticked again during a held tap still builds the walk after release.
  await withPage(sizes[0], async (page) => {
    const releaseTap = await holdTapWorker(page);
    await fakePoseWorker(page);
    const sent = await stubSpriteMaker(page);
    await visit(page, "/?channel=nesszerra", "#sprite-maker:not([hidden])");
    await loadFigure(page);
    await page.locator("#sprite-walk").check();
    await page.locator("#sprite-tap").click();
    await page.locator("#sprite-walk").uncheck();
    await page.locator("#sprite-walk").check();
    releaseTap();
    await page.waitForSelector("#sprite-walk-canvas:not([hidden])");
    await page.waitForSelector("#sprite-send:enabled");
    await page.locator("#sprite-send").click();
    await waitText(page, "#sprite-status", /^Sent/);
    assert.equal(typeof sent[0]?.walk, "string", "a walk is built and sent after release");
  });

  // 3n. A new picture during a held tap turns Send on for it; the old tap's late answer changes nothing.
  await withPage(sizes[0], async (page) => {
    const releaseTap = await holdTapWorker(page);
    await stubSpriteMaker(page);
    await visit(page, "/?channel=nesszerra", "#sprite-maker:not([hidden])");
    await loadFigure(page);
    await page.locator("#sprite-walk").check();
    await page.locator("#sprite-tap").click();
    await page.locator("#sprite-file").setInputFiles({
      name: "second.png",
      mimeType: "image/png",
      buffer: figurePng(),
    });
    await page.waitForSelector("#sprite-send:enabled");
    releaseTap();
    await page.waitForTimeout(500); // the old tap's answer lands here and must be ignored
    await textIs(page, "#sprite-status", "", "the old tap's late answer changes no status");
    await page.waitForSelector("#sprite-send:enabled");
  });

  // 3o. A held send locks the form and ignores extra clicks on Send.
  await withPage(sizes[0], async (page) => {
    const sent = await stubSpriteMaker(page, () => ({ ok: true, image: "", left: 2 }));
    let posts = 0,
      started = () => {},
      release = () => {};
    const began = new Promise<void>((r) => {
      started = r;
    });
    const gate = new Promise<void>((r) => {
      release = r;
    });
    await page.route("**/api/sprite/nesszerra", async (r) => {
      if (r.request().method() !== "POST") return r.fallback();
      posts++;
      started();
      await gate;
      return r.fallback();
    });
    await visit(page, "/?channel=nesszerra", "#sprite-maker:not([hidden])");
    await loadFigure(page);
    await page.waitForSelector("#sprite-ai:enabled");
    await page.locator("#sprite-send").click();
    await began;
    await disabledIs(page, "#sprite-send", true, "Send locked while sending");
    await disabledIs(page, "#sprite-ai", true, "Redraw locked while sending");
    await disabledIs(page, "#sprite-walk", true, "walk box locked while sending");
    await disabledIs(page, "#sprite-file", true, "file picker locked while sending");
    await disabledIs(page, "#sprite-tap", true, "tap button locked while sending");
    await disabledIs(page, "#sprite-untap", true, "untap button locked while sending");
    await page.evaluate(() => {
      const b = document.querySelector("#sprite-send");
      b?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      b?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    release();
    await waitText(page, "#sprite-status", /^Sent/);
    assert.equal(posts, 1, "extra clicks on Send while it is held send one POST");
    assert.equal(sent.length, 1, "one picture sent");
  });

  // 4. Signed in but not a moderator -> admin gate.
  await withPage(sizes[0], async (page) => {
    await stubSession(page, user);
    await page.route("**/api/access/nesszerra", (r) => json(r, { ...viewerAccess, reason: "Moderator role required" }));
    await page.route("**/api/access/viewer_one", (r) =>
      json(r, { error: "PixFray is not enabled for this channel", off: "not_enabled" }, 403),
    );
    await page.goto(base + "/admin/?channel=nesszerra");
    await waitText(page, "#gate-text", /Only nesszerra/);
    await hidden(page, "#app");
    await page.screenshot({ path: shots + "/admin-not-mod-390.png", fullPage: true });
    // The bare page names no channel: a viewer without a channel of their own is pointed to /start.
    await page.goto(base + "/admin/");
    await waitText(page, "#gate-text", /PixFray isn't on for viewer_one yet/);
    await countIs(page, '#gate-actions a[href="/start/"]', 1);
    await shot(page, "admin-bare-gate-390");
  });

  // 4b. A moderator whose arena fails to load gets a gate with a retry, not controls that have no arena behind them.
  await withPage(sizes[0], async (page) => {
    await stubSession(page, mod);
    await page.route("**/api/access/nesszerra", (r) => json(r, modAccess));
    await page.route("**/api/admin/nesszerra", (r) => json(r, { error: "room error" }, 500));
    await page.goto(base + "/admin/?channel=nesszerra");
    await waitText(page, "#gate-text", /Couldn't load the arena/);
    await hidden(page, "#app");
    await textIs(page, "#gate-actions button", "Try again");
  });

  // 5. Moderator admin (fully stubbed). Covers toggle, cancel, resets, config save, 409 conflict and revert.
  for (const s of sizes)
    for (const role of ["mod", "owner"]) {
      if (role === "owner" && s.name === "390") continue;
      await withPage(s, async (page) => {
        page.on("dialog", (d) => d.accept());
        let version = 3,
          conflictNext = false,
          reconnectNext = true,
          quickOff = false, // quickOff: the HP-fight abilities only matter when config.quickDuel is false
          sizeFail = false, // sizeFail: the next overlaySize save is refused
          savedSize = 60; // the saved overlaySize, as the snapshot reports it
        let chatStatus = chatOn({ subscriptionId: "sub-1", lastNotificationAt: now - 4000, checkedAt: now - 600000 });
        const heavy = (damage: number) => ({
          ...config,
          abilities: { ...config.abilities, heavy: { damage, cooldownMs: 5000 } },
        });
        const history = [
          { version: 3, config: heavy(35), actorId: mod.id, at: now - 600000, note: "back to preset" },
          { version: 2, config: heavy(30), actorId: "3003", at: now - 3600000, note: "heavier heavy" },
          { version: 1, config, actorId: "system", at: now - 86400000, note: "" },
        ];
        const snapshot = () => ({
          revision: 40 + posts.length,
          chatStatus,
          history,
          customUsage: { count: 1, limit: 24, bytes: 48213 },
          config: { ...(quickOff ? { ...config, quickDuel: false } : config), overlaySize: savedSize },
          configVersion: version,
          round: 7,
          players: [
            { ...board[0], hp: 62, lastSeen: now - 20000, registered: true, respawnAt: 0 },
            { ...board[1], hp: 85, lastSeen: now - 5000, registered: true, respawnAt: 0 },
            { ...board[2], hp: 0, lastSeen: now - 9000, registered: true, respawnAt: now + 60000 },
            {
              ...fighter(["5005", "lurker", "lurker", "player", "#a78bfa", "strike", 1000, 0, 0]),
              hp: 100,
              lastSeen: now - 120000,
              registered: false,
              respawnAt: 0,
            },
          ],
          duels: [
            {
              id: "d1",
              a: "3003",
              b: "1001",
              status: "active",
              createdAt: now - 20000,
              expiresAt: now + 10000,
              startedAt: now - 15000,
              lastActionAt: now - 3000,
              hp: { 3003: 62, 1001: 85 },
              rules: { maxHp: 100 },
              round: 7,
            },
            {
              id: "d2",
              a: "5005",
              b: "4004",
              status: "pending",
              createdAt: now - 5000,
              expiresAt: now + 25000,
              round: 0,
            },
          ],
        });
        const posts = await stubAdmin(page, {
          who: role === "owner" ? owner : mod,
          isOwner: role === "owner",
          access: { owner: role === "owner", moderator: role === "mod", canManage: true },
          lb: board,
          snapshot,
          post: (body, r) => {
            if (conflictNext) {
              conflictNext = false;
              version = 4;
              return json(r, { ok: false, reason: "config_version_conflict", error: "config_version_conflict" }, 409);
            }
            const patch = body.payload?.patch ?? {};
            if (sizeFail && "overlaySize" in patch) {
              sizeFail = false;
              return json(r, { error: "Server is busy" }, 500);
            }
            if (patch.overlaySize !== undefined) savedSize = patch.overlaySize;
            if (body.action === "config" || body.action === "rollbackConfig") version += 1;
            if (body.action === "connectChat") {
              if (reconnectNext) {
                reconnectNext = false;
                return json(
                  r,
                  {
                    error:
                      "Twitch rejected the chat subscription: missing authorization. Reconnect Twitch at /auth/login?connect=1, then click Connect chat.",
                    reconnect: "/auth/login?connect=1",
                  },
                  403,
                );
              }
              chatStatus = { ...chatStatus, connected: true, status: "enabled", subscriptionId: "sub-2" };
              return json(r, { ok: true, reason: "chat_connected", revision: 51, chatStatus });
            }
            if (body.action === "giftDollars")
              return json(r, {
                ok: true,
                reason: "dollars_gifted",
                username: "cara",
                displayName: "Cara",
                amount: body.payload.amount,
                dollars: 75,
              });
            if (body.action === "crownOut") {
              const cara = { userId: "u-cara", username: "cara", displayName: "Cara" };
              const { out } = body.payload;
              return json(r, {
                ok: true,
                reason: out ? "crown_out" : "crown_in",
                displayName: "Cara",
                crownOut: out ? [cara] : [],
              });
            }
            if (body.action === "disconnectChat") {
              chatStatus = { ...chatStatus, connected: false, status: "disconnected", subscriptionId: "" };
              return json(r, { ok: true, reason: "chat_disconnected", revision: 52, chatStatus });
            }
            return json(r, { ok: true, reason: "ok", revision: 50 });
          },
        });
        await page.route("**/api/assets/nesszerra", (r) =>
          json(r, {
            items: [
              {
                id: "c-mascot",
                label: "Mascot",
                frames: [
                  { x: 0, y: 0, w: 128, h: 128 },
                  { x: 128, y: 0, w: 128, h: 128 },
                ],
                animations: { attack: [{ x: 256, y: 0, w: 128, h: 128 }] },
                bytes: 48213,
                createdBy: mod.id,
                createdAt: now - 7200000,
              },
            ],
            usage: { count: 1, limit: 24, bytes: 48213 },
            limits: { maxFrames: 24, frameSize: 128, maxAtlasBytes: 1572864, maxCharacters: 24 },
          }),
        );
        const spriteRow = (id: string, label: string, extra: object) => ({
          id,
          userId: "3003",
          username: "top_dog",
          displayName: "top_dog",
          label,
          bytes: 900,
          width: 48,
          height: 64,
          createdAt: now - 600000,
          reviewedBy: "",
          reviewedAt: 0,
          ...extra,
        });
        await page.route("**/api/sprites/nesszerra", (r) =>
          json(r, {
            pending: [spriteRow("v-dog-aaaaaa", "Dog", { status: "pending", ai: true })],
            live: [
              spriteRow("v-cat-bbbbbb", "Cat", {
                status: "live",
                ai: false,
                reviewedBy: "Mod_Two",
                reviewedAt: now - 3600000,
              }),
            ],
          }),
        );
        await page.route("**/api/sprites/nesszerra/*", (r) =>
          r.fulfill({ status: 200, contentType: "image/png", body: spritePng([120, 200, 60, 255]) }),
        );
        await visit(page, "/admin/", "#app:not([hidden])");
        // Rules sits in sections now, so "the groups that apply show" is read one section at a time: walk them all
        // and collect the legends each pane shows, in the order the form holds them.
        const ruleGroups = async () => {
          const shown: string[] = [];
          for (const sec of ["duels", "ranking", "checkins", "dollars", "shop"]) {
            await openSection(page, "rules", sec);
            const legends = await page
              .locator(`#panel-rules [data-section="${sec}"] .config-group:visible legend`)
              .allTextContents();
            shown.push(...legends.map((t) => t.trim()));
          }
          return shown;
        };
        await waitText(page, "#summary-title", /^Duels are live$/);
        await hidden(page, "#open-chat-setup", "no chat-setup shortcut while chat is live");
        await countIs(page, "#duels tbody tr", 2);
        await textHas(page, "#history tbody tr >> nth=1", /Heavy strike damage 35 HP → 30 HP/);
        await visibleIs(page, "#dev-open", role === "owner"); // on the Control room tab, shown first
        await textHas(page, "#stats", /Twitch chat\s*Connected/);
        await textHas(page, "#stats", /Duels\s*On\s*accepting commands/);
        // the summary holds at most the one primary action; the stats and then the moderation buttons follow, all inside the 1280x800 fold
        await countIs(
          page,
          ".summary #toggle-duels, .summary #reset-health, .summary #reset-round",
          0,
          "moderation buttons are not in the summary",
        );
        await countIs(page, ".summary .btn-primary:visible", 0, "no primary action while chat works");
        assert.ok(
          await page.locator(".moderation").evaluate(
            (n) => n.getBoundingClientRect().top > document.querySelector("#stats")!.getBoundingClientRect().bottom, // the page has this element
          ),
          "Moderation comes after the stats",
        );
        await hidden(page, "#panel-chat", "only the Control room tab shows at first");
        await page.click("#tab-chat");
        assert.equal(new URL(page.url()).hash, "#chat/steps", "the address keeps the open section");
        // the OBS Browser Source link moved here from the viewer page
        await valueHas(page, "#obs-url", /\/o\/nesszerra$/, "the link is the short address with no query");
        await attrHas(page, "#demo", "href", /\/overlay\.html\?channel=nesszerra&arena=1&demo=1&size=60$/);
        await countIs(page, "#panel-live #overlay-more #demo", 1, "the demo link sits under More on the Control room");
        // the tile carries the same link plus the name OBS reads on drop; the size slider moves only the demo link
        // read in the same step as the move: a page refresh may put an unfocused slider back to the saved size
        const linksAt = (value: string) =>
          page.locator("#size").evaluate((n: HTMLInputElement, v) => {
            n.value = v;
            n.dispatchEvent(new Event("input", { bubbles: true }));
            const href = (id: string) => document.querySelector(id)!.getAttribute("href"); // the page has both links
            return {
              link: document.querySelector<HTMLInputElement>("#obs-url")!.value, // the page has this field
              tile: href("#obs-tile"),
              demo: href("#demo") || "",
            };
          }, value);
        const layer = "?layer-name=PixFray%20overlay&layer-width=1920&layer-height=1080";
        for (const px of ["72", "60"]) {
          const { link, tile, demo } = await linksAt(px);
          assert.doesNotMatch(link, /size=/, "a new link has no size");
          assert.equal(tile, link + layer);
          assert.match(demo, new RegExp(`size=${px}$`));
        }
        if (await page.evaluate(() => matchMedia("(hover: hover) and (pointer: fine)").matches)) {
          await attrHas(page, "#obs-tile", "draggable", /^true$/);
          // a click or Enter copies the plain link and never leaves the page
          const before = page.url(),
            link = await page.inputValue("#obs-url");
          const clipboard = (works: boolean) =>
            page.evaluate((ok) => {
              delete document.body.dataset.copied;
              navigator.clipboard.writeText = async (text) => {
                if (!ok) throw new Error("refused");
                document.body.dataset.copied = text;
              };
            }, works);
          for (const act of [() => page.click("#obs-tile"), () => page.press("#obs-tile", "Enter")]) {
            await clipboard(true);
            await act();
            await page.waitForFunction(() => document.body.dataset.copied);
            assert.equal(await page.evaluate(() => document.body.dataset.copied), link);
            await waitText(page, "#copy-status", /^Link copied/);
          }
          // a refused clipboard shows the link, selected
          await clipboard(false);
          await page.click("#obs-tile");
          await waitText(page, "#copy-status", /copy it with/);
          await visibleIs(page, "#obs-url", true);
          assert.equal(await page.evaluate(() => getSelection()?.toString()), link);
          assert.equal(page.url(), before, "the tile never leaves the page");
          await page.click("#obs-manual > summary");
        } else await hidden(page, "#obs-tile", "no drag tile on touch screens");
        // the chat connection is its own section: open it, then the box and its buttons are on screen
        await openSection(page, "chat", "chat");
        await visibleIs(page, "#owner-chat", role === "owner");
        // the server refuses a mod's removePlayer (broadcaster or owner only), so a mod gets no Remove button on the
        // players or ranks rows; the owner does
        assert.equal(
          (await page.locator('[data-key^="remove:"], [data-key^="rank-remove:"]').count()) > 0,
          role === "owner",
          "Remove buttons for " + role,
        );
        if (s.name === "1280") {
          // first try: Twitch says the broadcaster authorization is missing, so the page points at the reconnect link
          await page.click("#connect-chat");
          await waitText(page, "#chat-status", /Reconnect Twitch/);
          assert.equal(
            (await page.locator('#chat-status a[href="/auth/login?connect=1"]').count()) +
              (await page.locator('#owner-chat a[href="/auth/login?connect=1"]').count()) >=
              1,
            true,
          );
          await page.click("#connect-chat");
          await waitText(page, "#chat-status", /Chat connected/);
          assert.deepEqual(posts.filter((p) => p.action === "connectChat").length, 2);
          await page.click("#disconnect-chat"); // dialog auto-accepted
          await waitText(page, "#chat-status", /Chat disconnected/);
          assert.equal(posts.at(-1).action, "disconnectChat");
          // chat offline: the Live tab points at the fix instead of offering to pause
          await page.click("#tab-live");
          await waitText(page, "#summary-title", /^Waiting for chat$/);
          await visibleIs(page, "#open-chat-setup", true);
          await textHas(page, "#stats", /Duels\s*Waiting\s*for chat/, 'Duels are not "On" while chat is down');
          await page.click("#open-chat-setup");
          await attrIs(page, "#tab-chat", "aria-selected", "true");
        }
        assert.ok(
          await page.evaluate(() =>
            // StubWindow: the WebSocket stub's list, not in lib.dom
            (window as unknown as StubWindow).__sockets.some((w) => w.url.endsWith("/api/live/nesszerra")),
          ),
          "live socket opened",
        );
        if ((await page.request.head(base + "/upload.js")).ok()) {
          // Lane D's uploader is mounted into the admin page
          await page.waitForFunction(
            () => !document.querySelector("#upload-root")!.textContent.includes("isn't available"), // the page has this element
          );
          await countIs(page, "#upload-root .status.error", 0, await text(page, "#upload-root"));
        }
        for (const tab of ["live", "players", "rules", "characters", "chat"]) {
          await page.click("#tab-" + tab);
          await visibleIs(page, "#panel-" + tab, true, tab + " panel shows");
          await countIs(page, "[role=tabpanel]:visible", 1, "one panel at a time");
          if (tab === "characters") {
            await textHas(page, "#tab-characters", /Characters \(1\)/);
          }
          if (tab === "rules") {
            // Health and duels, Ranking, Check-ins, Dollars, Shop; chat and HP-fight groups hidden
            const shown = await ruleGroups();
            assert.equal(shown.length, 5, "only the groups that apply show: " + shown.join(", "));
            // the overlay switches have one home: the Control room's Overlay box, not a Rules group
            await countIs(page, "#cfg-overlayShown", 0, "Rules has no Show overlay field");
            const legends = (await page.locator("#config-fields .config-group legend").allTextContents()).map((t) =>
              t.trim(),
            );
            assert.ok(!legends.includes("Overlay"), "Rules has no Overlay group: " + legends.join(", "));
            // the HP fight inputs sit in the Duels section, so open it before asking whether it shows them
            await openSection(page, "rules", "duels");
            await countIs(page, "#cfg-abilities-strike-damage", 1, "the HP fight inputs stay in the form");
            await visibleIs(
              page,
              "#cfg-abilities-strike-damage",
              false,
              "HP fight abilities are hidden unless quick duels are off",
            );
          }
          await shot(page, "admin-" + role + "-" + s.name + (tab === "live" ? "" : "-" + tab));
        }
        // arrow keys move between tabs
        await page.focus("#tab-chat");
        await page.keyboard.press("ArrowRight");
        await attrIs(page, "#tab-live", "aria-selected", "true");
        assert.equal(await page.evaluate(() => document.activeElement!.id), "tab-live"); // a page always has a focused element
        if (s.name === "390") {
          // phones: with unsaved rule changes the Save bar stays at the bottom of the screen
          await page.click("#tab-rules");
          await openSection(page, "rules", "duels"); // #cfg-maxHp sits in the Duels section
          await page.locator("#cfg-maxHp").fill("120");
          // the elements are on the page, so they have boxes; newPage sets a viewport
          const field = await box(page, "#cfg-maxHp"),
            bar = await box(page, "#config-bar"),
            vh = page.viewportSize()!.height; // as above
          assert.ok(
            bar.y + bar.height <= vh + 1 && bar.y > vh / 2,
            "Rules save bar sits at the bottom of the screen at 390",
          );
          assert.ok(field.y + field.height <= bar.y, "the field being edited is not hidden behind the bar");
          assert.equal(await page.locator("#config-save").isEnabled(), true);
          await page.screenshot({ path: shots + "/admin-" + role + "-390-rules-editing.png" });
        }
        if (s.name !== "1280" || role !== "mod") return;

        await page.locator("#toggle-duels").click();
        await page.waitForSelector("#action-status.ok", { state: "attached" });
        assert.deepEqual(posts.at(-1), {
          action: "config",
          payload: { patch: { enabled: false }, baseVersion: 3, note: "duels paused" },
        });
        await page.locator("#duels tbody tr").first().getByRole("button", { name: "Cancel duel" }).click();
        await waitText(page, "#action-status", /cancelled/);
        assert.deepEqual(posts.at(-1), { action: "cancelDuel", payload: { duelId: "d1" } });
        // These leave no status text to wait for, so wait (up to 2 s) for the click's POST to land.
        const posted = async (button: Locator, want: object) => {
          const before = posts.length;
          await button.click();
          for (let i = 0; i < 80 && posts.length === before; i++) await page.waitForTimeout(25);
          assert.deepEqual(posts.at(-1), want);
        };
        await posted(page.locator("#reset-health"), { action: "resetHealth" });
        await posted(page.locator("#reset-round"), { action: "resetRound" });
        await page.click("#tab-players");
        await openSection(page, "players", "ranks"); // the ranks table is its own section
        const resetRank = page.locator("#ranks tbody tr").first().getByRole("button", { name: "Reset rank" });
        await posted(resetRank, { action: "resetRank", payload: { userId: "3003" } });
        await hidden(page, "#reset-all-ranks", "resetting every rank is the broadcaster's");
        // mod gift: a Twitch name (with or without @) and a whole amount
        await openSection(page, "players", "gift");
        await page.locator("#gift-user").fill("@Cara");
        await page.locator("#gift-send").click();
        await textHas(page, "#gift-status", /whole number/);
        await page.locator("#gift-amount").fill("25");
        await page.locator("#gift-send").click();
        await waitText(page, "#gift-status", /^Gave/);
        assert.deepEqual(posts.at(-1), { action: "giftDollars", payload: { username: "Cara", amount: 25 } });
        // the crown race: out by Twitch name, back in from the list
        await openSection(page, "players", "crown");
        await page.locator("#crown-out-user").fill("@Cara");
        await page.locator("#crown-out-send").click();
        await waitText(page, "#crown-out-status", /^Cara is out of/);
        assert.deepEqual(posts.at(-1), { action: "crownOut", payload: { username: "Cara", out: true } });
        await shot(page, "admin-crown-out", "section[aria-labelledby=crown-out-title]");
        await page.locator("#crown-out").getByRole("button", { name: "Put Cara back in the crown race" }).click();
        await waitText(page, "#crown-out-status", /^Cara is back in/);
        assert.deepEqual(posts.at(-1), { action: "crownOut", payload: { username: "cara", out: false } });
        await textHas(page, "#crown-out", /Nobody/);
        // config: invalid value blocks save, valid value saves only the changed field
        await page.click("#tab-rules");
        await openSection(page, "rules", "duels");
        await visibleIs(page, "#history", false, "version history sits in its own section");
        const save = async () => {
          await page.locator("#config-save").click();
          await waitText(page, "#config-status", /^Saved as version/);
        };
        // hidden HP-fight inputs still round trip: saving another field sends only that field
        await page.locator("#cfg-maxHp").fill("120");
        await save();
        assert.deepEqual(posts.at(-1).payload.patch, { maxHp: 120 });
        await openSection(page, "rules", "checkins"); // the streak bonus sits in the Check-ins section
        await page.locator("#cfg-streakBonus").uncheck();
        await save();
        assert.deepEqual(posts.at(-1).payload.patch, { streakBonus: false });
        // with quick duels off the HP-fight group shows too (the five always-on groups plus it)
        quickOff = true;
        await page.reload();
        await page.waitForSelector("#app:not([hidden])");
        await page.click("#tab-rules");
        assert.equal((await ruleGroups()).length, 6, "the HP fight group joins the five");
        // the last group in the Duels section is the HP fight one
        await openSection(page, "rules", "duels");
        await textHas(page, `[data-section="duels"] .config-group:visible >> nth=-1 >> legend`, /HP fight abilities/);
        const strike = page.locator("#cfg-abilities-strike-damage");
        await strike.fill("5000");
        await disabledIs(page, "#config-save", true);
        await textHas(page, "#config-status", /between 1 HP and 1000 HP/);
        await strike.fill("12");
        await page.locator("#cfg-abilities-strike-cooldownMs").fill("2.5");
        await page.locator("#config-note").fill("faster strikes");
        const base0 = version;
        await save();
        assert.deepEqual(posts.at(-1), {
          action: "config",
          payload: {
            patch: { abilities: { strike: { damage: 12, cooldownMs: 2500 } } },
            baseVersion: base0,
            note: "faster strikes",
          },
        });
        // 409: reload and explain
        conflictNext = true;
        await page.locator("#cfg-maxHp").fill("150");
        await page.locator("#config-save").click();
        await waitText(page, "#config-status", /someone else saved/);
        await textHas(page, "#config-status", /Max health 100 HP → 150 HP/);
        await page.locator("#config-form").screenshot({ path: shots + "/admin-config-conflict-1280.png" });
        await openSection(page, "rules", "history"); // version history is its own section
        const revert = page.locator("#history tbody tr >> nth=1").getByRole("button", { name: /Revert to v2/ });
        await posted(revert, { action: "rollbackConfig", payload: { version: 2 } });
        await page.click("#tab-chat");
        await openSection(page, "chat", "steps"); // the on-stream sample sits in the Setup steps section
        // The banner, the exact size and the on-screen limit all live in the Control room's Overlay box now, open on
        // the tab (live overlays follow the channel config); the OBS link stays the short address.
        await page.locator("#sample-stage").scrollIntoViewIfNeeded(); // the picture loads once, then every size change reloads it
        await page.waitForSelector("#sample-frame[src]", { timeout: 10000 });
        await page.click("#tab-live");
        await textIs(page, "#cr-overlay-title", "Overlay");
        await countIs(page, "#overlay-settings", 0, "Stream setup keeps no overlay settings box");
        await checkedIs(page, 'input[name="cr-announce"][value="off"]', true, "the banner starts off");
        await page.click('#cr-announce label:has(input[name="cr-announce"][value="top"])');
        await waitText(page, "#announce-status", /within seconds/);
        await page.waitForSelector('input[name="cr-announce"]:enabled');
        assert.deepEqual(posts.at(-1).payload.patch, { announce: "top" });
        const obsLink = await page.inputValue("#obs-url");
        assert.ok(
          obsLink.endsWith("/o/nesszerra") && !obsLink.includes("?") && !obsLink.includes("size="),
          "the settings are not in the link",
        );
        // the exact size slider and the character limit sit under a closed More
        await visibleIs(page, "#size", false, "More starts closed");
        await page.click("#overlay-more > summary");
        // The on-stream limit is a channel setting too; out-of-range values are refused before posting.
        await page.fill("#cap", "9");
        await page.locator("#cap").dispatchEvent("change");
        await textHas(page, "#cap-status", /15 to 100/);
        await page.fill("#cap", "30");
        await page.locator("#cap").blur(); // the browser's own change: a made-up one would leave a second for later
        await waitText(page, "#cap-status", /up to 30/);
        await page.waitForSelector("#cap:enabled");
        assert.deepEqual(posts.at(-1).payload.patch, { maxOnStream: 30 });
        // the size slider previews while it is dragged and saves on change; a refused save puts everything back
        const slide = (value: string, event: string) =>
          page.locator("#size").evaluate(
            (n: HTMLInputElement, a: { v: string; e: string }) => {
              n.value = a.v;
              n.dispatchEvent(new Event(a.e, { bubbles: true }));
            },
            { v: value, e: event },
          );
        const before = posts.length;
        await page.locator("#size").focus();
        await slide("96", "input");
        await textIs(page, "#size-label", "96px");
        await attrHas(page, "#demo", "href", /size=96$/);
        await checkedIs(
          page,
          '#cr-size-picks input[name="pick-size"][value="96"]',
          true,
          "the drag checks the large pick",
        );
        assert.equal(posts.length, before, "a drag saves nothing");
        await slide("72", "input");
        await checkedIs(page, '#cr-size-picks input[name="pick-size"][value="96"]', false, "72 checks no pick");
        await slide("72", "change");
        await waitText(page, "#size-status", /^Saved\. Overlays resize to 72px within seconds\.$/);
        assert.deepEqual(posts.at(-1).payload.patch, { overlaySize: 72 });
        assert.equal(posts.length, before + 1, "one change saves once");
        sizeFail = true;
        await page.locator("#size").focus();
        await slide("96", "input");
        await slide("96", "change");
        await waitText(page, "#size-status", /^Couldn't save: .+\.$/);
        await valueIs(page, "#size", "72");
        await textIs(page, "#size-label", "72px");
        await attrHas(page, "#demo", "href", /size=72$/);
        await attrHas(page, "#sample-frame", "src", /size=72&/);
        await checkedIs(
          page,
          '#cr-size-picks input[name="pick-size"][value="96"]',
          false,
          "the refused size goes back",
        );
        // a later refresh shows a saved 60 again: the slider, label, tiles and pictures all follow it
        await page.locator("#size").evaluate((n: HTMLInputElement) => n.blur());
        savedSize = 60;
        // the Control room refetches every 10 s, longer than valueIs waits
        await page.waitForFunction(() => document.querySelector<HTMLInputElement>("#size")?.value === "60", null, {
          timeout: 15000,
        });
        await valueIs(page, "#size", "60", "the refresh moves the slider to the saved size");
        await textIs(page, "#size-label", "60px");
        await attrHas(page, "#demo", "href", /size=60$/);
        await attrHas(page, "#sample-frame", "src", /size=60&/);
        await checkedIs(
          page,
          '#cr-size-picks input[name="pick-size"][value="60"]',
          true,
          "the refresh checks the medium pick",
        );
      });
    }
  // 5b. The section switcher itself (src/admin/sections.ts, src/admin/rules.ts): the address opens a section and keeps
  //     it, one section shows at a time, keys and touch move between them, and the Rules form stays one version across
  //     its sections. Every case here is the same mod at 1280 px unless a phone is the point.
  {
    // A saved config a "config" post writes back, so a reload after a save reads the saved value. 24 versions plus the
    // HP-fight group (quickDuel off) make every Rules section long enough that switching cannot move the page.
    const layered = async (page: Page, over: Loose = {}, stub: Omit<AdminStub, "snapshot" | "post"> = {}) => {
      let version = 3;
      let saved: Loose = { ...config, quickDuel: false }; // Loose: the snapshot config, patched by the fields it holds
      const posts = await stubAdmin(page, {
        lb: board,
        ...stub,
        snapshot: () => ({
          revision: 40 + posts.length,
          ...botSite,
          chatStatus: chatOn({ source: "twitch", createdAt: now }),
          channelState: "on",
          points: pointsPanel,
          config: saved,
          configVersion: version,
          history: Array.from({ length: 24 }, (_, i) => ({
            version: 24 - i,
            config,
            actorId: mod.id,
            at: now - i * 3600000,
            note: i === 0 ? "wider arena" : "",
          })),
          ...over,
        }),
        post: (body, r) => {
          if (body.action === "config") {
            saved = { ...saved, ...body.payload.patch };
            version += 1;
          }
          return json(r, { ok: true, reason: "ok" });
        },
      });
      return posts;
    };

    // A section this channel or a mod's rights can't use leaves the switcher: its item hides with its pane, so the
    // only thing a mod sees is the sections that work here.
    const sectionShown = (page: Page, tab: string, section: string) =>
      page.locator(`#panel-${tab} li:has(> [data-section-link="${section}"])`).evaluate((n: HTMLElement) => !n.hidden);
    // the sections a tab's switcher shows, in order
    const shownSections = (page: Page, tab: string) =>
      page
        .locator(`#panel-${tab} li:not([hidden]) .sec-link`)
        .evaluateAll((a) => a.map((n) => n.getAttribute("data-section-link") ?? ""));

    // 5b1. #rules/shop opens Shop alone; a reload and an address to the tab or an unknown section name fall back the
    //      way the step says; one section is visible at a time with its link current; a tab comes back where it was left.
    await withPage(slow(7, sizes[0]), async (page) => {
      await layered(page);
      await visit(page, "/admin/?channel=nesszerra#rules/shop", "#app:not([hidden])");
      await attrIs(page, "#tab-rules", "aria-selected", "true", "#rules/shop opens the Rules tab");
      await walkSections(page, "rules", ["shop", "duels", "ranking", "checkins", "dollars", "history"]);
      await page.reload();
      await page.waitForSelector("#app:not([hidden])");
      await attrIs(
        page,
        '#panel-rules [data-section-link="history"]',
        "aria-current",
        "true",
        "a reload keeps History open",
      );
      assert.equal(await page.locator("#config-bar.dirty").count(), 0, "a reload drops the unsaved mark with the edit");
      await page.goto(base + "/admin/?channel=nesszerra#rules/no-such-section");
      await attrIs(
        page,
        '#panel-rules [data-section-link="duels"]',
        "aria-current",
        "true",
        "an unknown section opens the first one",
      );
      assert.equal(new URL(page.url()).hash, "#rules/duels", "the address is rewritten to the section that opened");
      await page.goto(base + "/admin/?channel=nesszerra#players");
      await attrIs(
        page,
        '#panel-players [data-section-link="ranks"]',
        "aria-current",
        "true",
        "#players opens Players at its first section",
      );
      // leave Players on Pair, so returning to the tab below must reopen Pair
      await walkSections(page, "players", ["pair"]);
      await page.click("#tab-rules");
      await attrIs(
        page,
        '#panel-rules [data-section-link="duels"]',
        "aria-current",
        "true",
        "Rules came back on the section its address last named",
      );
      await page.click("#tab-players");
      await attrIs(
        page,
        '#panel-players [data-section-link="pair"]',
        "aria-current",
        "true",
        "Players came back on Pair",
      );
      await page.goto(base + "/admin/?channel=nesszerra#live");
      await page.waitForSelector("#cr-frame");
      assert.equal(new URL(page.url()).hash, "", "#live opens the bare Control room address");
      await attrIs(page, "#tab-live", "aria-selected", "true", "the Control room opens");
      assert.equal(
        await page.locator("#panel-live .sec-link").count(),
        0,
        "the Control room keeps no section switcher of its own",
      );
      await page.click("#tab-characters");
      await walkSections(page, "characters", ["review", "custom", "pets"]);
      await page.click("#tab-chat");
      await walkSections(page, "chat", ["steps", "chat", "commands", "rewards", "help"]);
    });

    // 5b2. A live snapshot redraws the page without moving the mod off the section, the typed value or the caret.
    await withPage(slow(6, sizes[0]), async (page) => {
      const over: Loose = {};
      await layered(page, over);
      await visit(page, "/admin/?channel=nesszerra#rules/shop", "#app:not([hidden])");
      await typeInto(page, "#cfg-maxHp", "150"); // the Duels section is closed, so this is the field in words only
      await page.fill("#cfg-petPriceCommon", "55");
      await page.focus("#cfg-petPriceCommon");
      await settles(async () =>
        assert.equal(
          await page.locator("#config-bar.dirty").count(),
          1,
          "both sections are marked before the snapshot",
        ),
      );
      assert.deepEqual(
        await page
          .locator("#panel-rules .sec-badge:not([hidden])")
          .evaluateAll((a) => a.map((n) => n.textContent ?? "")),
        ["Edited", "Edited"],
        "Duels and Shop each carry their own mark",
      );
      // pushed as one string: the snapshot's shape is the page's, and `config` and `now` live on the Node side
      await page.evaluate(
        (sent: string) => {
          // StubWindow: the WebSocket stub's list (newPage), not in lib.dom
          const w = (window as unknown as StubWindow).__sockets.find((x) => x.url.endsWith("/api/live/nesszerra"));
          w?.onmessage?.({ data: sent });
        },
        JSON.stringify({
          type: "snapshot",
          revision: 91,
          paused: false,
          chat: { connected: true, status: "enabled", lastSeen: now },
          config: { ...config, quickDuel: false, petPriceCommon: 44 },
          configVersion: 3,
          round: 1,
          players: [
            {
              userId: "9002",
              username: "vex",
              displayName: "Vex",
              color: "#8ac",
              registered: true,
              respawnAt: now - 60000,
              hp: 20,
              elo: 1200,
              wins: 1,
              losses: 0,
              lastSeen: now - 60000,
            },
          ],
          duels: [],
          events: [],
        }),
      );
      await textHas(page, "#players tbody", /Vex/, "the live snapshot redraws the page");
      await attrIs(
        page,
        '#panel-rules [data-section-link="shop"]',
        "aria-current",
        "true",
        "a snapshot leaves the open section alone",
      );
      assert.equal(new URL(page.url()).hash, "#rules/shop", "a snapshot leaves the address alone");
      await valueIs(page, "#cfg-petPriceCommon", "55", "it keeps the half-typed value in the open section");
      assert.equal(await heldValue(page, "#cfg-maxHp"), "150", "and the half-typed value in the closed Duels section");
      assert.equal(
        await page
          .locator('#panel-rules [data-section-link="duels"] .sec-badge')
          .evaluate((n: HTMLElement) => n.hidden),
        false,
        "the closed section is still marked after the snapshot",
      );
      assert.equal(
        await page.evaluate(() => document.activeElement?.id ?? ""),
        "cfg-petPriceCommon",
        "and the caret stays in the field being typed into",
      );
      // the !fray reminder sits in the Chat bot group of Duels: a snapshot that drops the chat keeps the typed value on screen
      await openSection(page, "rules", "duels");
      await typeInto(page, "#cfg-reminderMin", "45");
      over.chatStatus = { connected: false };
      await page.evaluate(
        (sent: string) => {
          // StubWindow: the WebSocket stub's list (newPage), not in lib.dom
          const w = (window as unknown as StubWindow).__sockets.find((x) => x.url.endsWith("/api/live/nesszerra"));
          w?.onmessage?.({ data: sent });
        },
        JSON.stringify({
          type: "snapshot",
          revision: 92,
          paused: false,
          chat: { connected: false },
          config: { ...config, quickDuel: false },
          configVersion: 3,
          round: 1,
          players: [],
          duels: [],
          events: [],
        }),
      );
      await visibleIs(page, "#cfg-reminderMin", true, "the field stays on screen when the chat drops out");
      await valueIs(page, "#cfg-reminderMin", "45", "with the typed value still in it");
    });

    // 5b3. Arrow keys, Home and End move between the sections of the open tab, and a key typed in a field doesn't.
    await withPage(slow(7, sizes[0]), async (page) => {
      await layered(page);
      await visit(page, "/admin/?channel=nesszerra#rules/dollars", "#cfg-winDollars");
      const onLink = () => page.evaluate(() => document.activeElement?.getAttribute("data-section-link") ?? "");
      const goes = async (tab: string, key: string, want: string, why: string) => {
        await page.keyboard.press(key);
        await settles(async () => assert.equal(await openPane(page, tab), want, `${why}: ${key} opens ${want}`));
        assert.equal(new URL(page.url()).hash, `#${tab}/` + want, `${why}: the address follows the key`);
        assert.equal(await onLink(), want, `${why}: focus moves to the section's link`);
      };
      await page.focus('#panel-rules [data-section-link="dollars"]');
      assert.equal(await onLink(), "dollars", "the switcher link of the open section takes focus");
      await goes("rules", "Home", "duels", "Home opens the first section");
      await goes("rules", "ArrowDown", "ranking", "the list runs downwards");
      await goes("rules", "ArrowUp", "duels", "and back up");
      await goes("rules", "End", "history", "End opens the last section");
      await goes("rules", "ArrowRight", "duels", "past the last section it wraps to the first");
      await page.click("#tab-chat");
      await settles(async () => assert.equal(await openPane(page, "chat"), "steps", "Setup steps opens with the tab"));
      await page.click('#panel-chat [data-section-link="commands"]');
      await settles(async () =>
        assert.equal(await page.inputValue("#command-name"), "", "the bot command form is empty"),
      );
      await page.fill("#command-name", "zz");
      await page.keyboard.press("ArrowRight");
      assert.equal(await openPane(page, "chat"), "commands", "a key typed inside a section stays in that section");
      assert.equal(new URL(page.url()).hash, "#chat/commands", "and leaves the address as it was");
      await page.focus('#panel-chat [data-section-link="commands"]');
      await goes("chat", "ArrowRight", "rewards", "from the chip the key moves on");
      await goes("chat", "End", "help", "End opens the last section of this tab too");
      await goes("chat", "Home", "steps", "and Home the first");
      await page.click('#panel-chat [data-section-link="commands"]');
      await settles(async () => assert.equal(await openPane(page, "chat"), "commands", "back to the commands section"));
      await visibleIs(page, "#command-form", true, "the form shows again");
      await valueIs(page, "#command-name", "zz", "the half-typed command name survived the three switches");
      await page.click("#tab-rules");
      await settles(async () =>
        assert.equal(await openPane(page, "rules"), "duels", "Rules returns to the section the keys left it on"),
      );
    });

    // 5b4. Touch: the phone gets one scrolling chip row, the picked chip is scrolled into it, and it is still the only
    //      place a section is named, so a tap moves the section without widening the page.
    await withPage(slow(6, sizes[1]), async (page) => {
      await layered(page);
      await visit(page, "/admin/?channel=nesszerra#rules/history", "#app:not([hidden])");
      await settles(async () => {
        const chip = await box(page, "#panel-rules .sec-link[aria-current]");
        const row = await box(page, "#panel-rules .sec-nav");
        assert.ok(chip.x >= row.x - 1, "the open chip is not cut off on the left");
        assert.ok(chip.x + chip.width <= row.x + row.width + 1, "the open chip is not cut off on the right");
      });
      await visit(page, "/admin/?channel=nesszerra#players", "#app:not([hidden])");
      await page.evaluate(() => document.querySelector<HTMLElement>("#app")?.focus());
      await page.screenshot({ path: shots + "/ui-admin-sections-phone.png" });
      const navBox = await box(page, "#panel-players .sec-nav");
      const pageBox = await box(page, ".page");
      assert.ok(navBox.width <= pageBox.width + 1, "the chip row sits inside the page, not past it");
      await walkSections(page, "players", ["pair", "crown", "gift", "ranks"]);
      const rowState = () =>
        page.evaluate(() => {
          const nav = document.querySelector<HTMLElement>("#panel-players .sec-nav");
          return nav
            ? {
                left: Math.round(nav.scrollLeft),
                wide: nav.scrollWidth > nav.clientWidth + 4,
                fade: nav.classList.contains("can-scroll-right"),
              }
            : { left: -1, wide: false, fade: false };
        });
      const start = await rowState();
      assert.ok(start.wide && start.fade, "the chip row says more chips sit off the right edge");
      await page.evaluate(() =>
        document.querySelector<HTMLElement>('#panel-players [data-section-link="crown"]')?.focus(),
      );
      await page.keyboard.press("Enter");
      await settles(async () =>
        assert.equal(await openPane(page, "players"), "crown", "tapping the last chip opens Crown race"),
      );
      const moved = await rowState();
      assert.ok(moved.left > start.left, "the chip row scrolls sideways to the picked chip");
      assert.ok(!moved.fade, "and drops the fade once its end is in view");
      await openSection(page, "players", "gift");
      await settles(async () => assert.equal(await openPane(page, "players"), "gift", "the chip row moves to Gifts"));
      assert.equal(
        await page.evaluate(
          () => document.querySelectorAll<HTMLElement>("#panel-players .sec-pane:not([hidden])").length,
        ),
        1,
        "one section of Players shows",
      );
      await page.goto(base + "/admin/?channel=nesszerra#live");
      await page.waitForSelector("#cr-frame");
      assert.equal(
        await page.locator("#panel-live .sec-nav").count(),
        0,
        "the Control room gets no chip row on a phone",
      );
    });

    // 5b5. A channel without the bot has no chat to connect, no commands and no rewards: those sections leave the
    //      switcher, their pane stays shut, and an address to one opens Setup steps. A control the mod's rights don't
    //      cover is hidden inside the section that stays.
    await withPage(slow(7, sizes[0]), async (page) => {
      // botCommands and points are left out entirely (undefined, dropped by the JSON body): src/parse.ts takes their
      // absence but not a null, and a snapshot it rejects leaves the page at its gate with nothing drawn.
      await layered(
        page,
        { chatBot: null, botCommands: undefined, botStatus: null, points: undefined },
        { channel: "newstreamer" },
      );
      await visit(page, "/admin/?channel=newstreamer#chat/rewards", "#app:not([hidden])");
      await attrIs(page, "#tab-chat", "aria-selected", "true", "#chat/rewards opens the Stream setup tab");
      await settles(async () =>
        assert.equal(
          await openPane(page, "chat"),
          "steps",
          "a section this channel lacks opens nothing but steps, with " +
            (await page.evaluate(() =>
              [...document.querySelectorAll<HTMLElement>("#panel-chat .sec-pane")]
                .map((n) => (n.dataset.section ?? "?") + (n.hidden ? "-closed" : "-OPEN"))
                .join(" "),
            )),
        ),
      );
      assert.equal(new URL(page.url()).hash, "#chat/steps", "the address is rewritten to the section that opened");
      assert.deepEqual(
        await shownSections(page, "chat"),
        ["steps", "help"],
        "only the sections that work here are left",
      );
      assert.equal(await sectionShown(page, "chat", "rewards"), false, "the channel point section is gone");
      assert.equal(
        await sectionShown(page, "chat", "chat"),
        false,
        "as is the chat connection, with no bot to connect",
      );
      assert.equal(
        await page.evaluate(
          () => document.querySelectorAll<HTMLElement>("#panel-chat [data-section]:not([hidden])").length,
        ),
        1,
        "and one pane of Stream setup shows, so no blank panel is left on the page",
      );
      await page.goto(base + "/admin/?channel=newstreamer#chat/commands");
      await settles(async () =>
        assert.equal(await openPane(page, "chat"), "steps", "an address to the command section opens steps too"),
      );
      // the help section stays for a mod, but the switch that only the broadcaster may throw does not
      await page.goto(base + "/admin/?channel=newstreamer#chat/help");
      await settles(async () => assert.equal(await openPane(page, "chat"), "help", "Help & power opens by address"));
      await visibleIs(page, "#troubleshoot", true, "the troubleshooting list shows for a mod");
      await hidden(page, "#channel-power", "the off switch sits behind the broadcaster's own rights");
      await page.click("#tab-players");
      assert.deepEqual(await shownSections(page, "players"), ["ranks", "gift", "pair", "crown"]);
    });

    // 5b6. Dropping the chat connection takes the bot's commands out of the switcher while the chat section, which
    //      still has something to do about it, stays with its own word badge.
    await withPage(slow(6, sizes[0]), async (page) => {
      await layered(page, { chatStatus: disconnected });
      await visit(page, "/admin/?channel=nesszerra#chat/commands", "#app:not([hidden])");
      await settles(async () =>
        assert.equal(await openPane(page, "chat"), "steps", "with chat off the command section can't open"),
      );
      assert.equal(await sectionShown(page, "chat", "commands"), false, "and its item leaves the switcher");
      assert.equal(await sectionShown(page, "chat", "chat"), true, "the chat connection section stays: it has a fix");
      assert.equal(await sectionBadge(page, "chat", "chat"), "Off", "said in words on its own link");
      await page.goto(base + "/admin/?channel=nesszerra#chat/rewards");
      await settles(async () =>
        assert.equal(await openPane(page, "chat"), "rewards", "channel points still work without chat"),
      );
    });

    // 5b7. The sample picture only runs while the Stream setup steps are on screen: another tab and the Help & power
    //      section both leave it unloaded, and going back to the steps brings it up and pauses it on the way out.
    await withPage(slow(7, sizes[0]), async (page) => {
      await layered(page, { checkinTestAllowed: true, checkinTest: { until: Date.now() + 8000, by: "" } });
      // A picture that says it is ready, and counts the pause the page sends it instead of running a demo.
      const SAMPLE =
        '<!doctype html><html data-paused="-"><script>addEventListener("message", (e) => { if (e.data && "demoPaused" in e.data) document.documentElement.dataset.paused = String(e.data.demoPaused); }); parent.postMessage({ demoReady: true }, location.origin);</script></html>';
      let hits = 0;
      const asked: string[] = [];
      await page.route("**/overlay.html*", (r) => {
        hits += 1;
        asked.push(r.request().url());
        return r.fulfill({ status: 200, contentType: "text/html", body: SAMPLE });
      });
      const paused = () =>
        page.evaluate(
          () =>
            document.querySelector<HTMLIFrameElement>("#sample-frame")?.contentDocument?.documentElement.dataset
              .paused ?? "",
        );
      await visit(page, "/admin/?channel=nesszerra#chat/help", "#app:not([hidden])");
      await settles(async () => assert.equal(await openPane(page, "chat"), "help", "Help & power opens by address"));
      await visibleIs(page, "#troubleshoot", true, "its list shows");
      // test mode is on, then runs out and the card flips back by itself, with no reload from the server
      await textIs(page, "#checkin-test-title", "!daily test mode is on", "the test mode shows while it runs");
      await waitText(page, "#checkin-test-title", /^Test !daily while offline$/, { timeout: 20000 });
      await page.waitForTimeout(700);
      assert.equal(hits, 0, "with the steps closed no sample picture is asked for");
      assert.equal(
        await page.evaluate(() => document.querySelector("#sample-frame")?.getAttribute("src") ?? ""),
        "",
        "so the picture holds no demo URL at all",
      );
      await page.click('#panel-chat [data-section-link="steps"]');
      await settles(async () => assert.equal(await openPane(page, "chat"), "steps", "the steps section opens"));
      assert.ok(
        asked.every((u) => u.includes("demo=1")),
        "the sample picture asks for a demo, not a live preview",
      );
      await page.locator("#sample-stage").scrollIntoViewIfNeeded();
      await page.waitForSelector("#sample-frame[data-ready]");
      assert.equal(await paused(), "false", "on screen it runs");
      await page.click("#tab-players");
      await settles(async () => assert.equal(await paused(), "true", "leaving the tab pauses it"));
      const loaded = hits;
      await page.waitForTimeout(500);
      assert.equal(hits, loaded, "and a paused picture asks the server for nothing more");
      await page.click("#tab-chat");
      await settles(async () => assert.equal(await openPane(page, "chat"), "steps", "the tab returns to Setup steps"));
      await settles(async () => assert.equal(await paused(), "false", "the picture runs again on screen"));
      await page.click('#panel-chat [data-section-link="help"]');
      await settles(async () => assert.equal(await openPane(page, "chat"), "help", "Help & power opens"));
      await settles(async () => assert.equal(await paused(), "true", "and closes the demo as it goes"));
      await page.waitForTimeout(500);
      assert.equal(hits, loaded, "the Help & power section asks for no sample picture of its own");
    });

    // 5b8. A wrong value in the closed Duels section is named in words, said to belong to another section, and its
    //      button opens that section and puts the caret in the field.
    await withPage(slow(7, sizes[0]), async (page) => {
      await layered(page);
      await visit(page, "/admin/?channel=nesszerra#rules/shop", "#cfg-petPriceCommon");
      await typeInto(page, "#cfg-maxHp", "5000"); // past the cap, in a section that is closed right now
      await settles(async () =>
        assert.match(
          await text(page, "#config-status"),
          /Max health must be between 1 HP and 1000 HP\./,
          "the message names the field and its limits",
        ),
      );
      await textIs(page, "#config-status .sec-jump", "Go to Duels", "and says which section holds it");
      assert.equal(new URL(page.url()).hash, "#rules/shop", "reading the message keeps Shop open");
      assert.equal(await openPane(page, "rules"), "shop", "so the wrong value never moves the page");
      await settles(async () =>
        assert.equal(await sectionBadge(page, "rules", "duels"), "Error", "the closed section is marked Error"),
      );
      await visibleIs(
        page,
        '#panel-rules [data-section-link="duels"] .sec-badge.negative',
        true,
        "the badge marks it in words and as an error",
      );
      await disabledIs(page, "#config-save", true, "a wrong value blocks the save");
      const goTo = page.locator("#config-status .sec-jump");
      assert.ok(await goTo.isVisible(), "the way there is a real button, not a note");
      await goTo.click();
      await settles(async () =>
        assert.equal(await openPane(page, "rules"), "duels", "the button opens the Duels section"),
      );
      assert.equal(new URL(page.url()).hash, "#rules/duels", "the address follows it");
      assert.equal(
        await page.evaluate(() => document.activeElement?.id ?? ""),
        "cfg-maxHp",
        "and focuses the field it complains about",
      );
      await valueIs(page, "#cfg-maxHp", "5000", "the bad value is still there to fix");
      await attrIs(page, "#cfg-maxHp", "aria-invalid", "true", "the field itself is marked invalid");
      await countIs(page, "#config-status .sec-jump", 0, "with the section open the note needs no jump");
      await page.fill("#cfg-maxHp", "120");
      await settles(async () =>
        assert.equal(await sectionBadge(page, "rules", "duels"), "Edited", "fixing it turns Error into Edited"),
      );
      await disabledIs(page, "#config-save", false, "and the save frees");
      await textHas(page, "#config-status", /Unsaved changes\. Saving creates version 4\./);
    });

    // 5b8b. Someone else's save doesn't hide a wrong value in a closed section or the way to it, a save under way stays
    //       locked while the mod changes section, and an address with a name every object has opens the Control room.
    await withPage(slow(6, sizes[0]), async (page) => {
      const over: Loose = {};
      const posts = await layered(page, over);
      await visit(page, "/admin/?channel=nesszerra#constructor", "#app:not([hidden])");
      await attrIs(page, "#tab-live", "aria-selected", "true", "#constructor opens the Control room");
      await visit(page, "/admin/?channel=nesszerra#rules/shop", "#cfg-petPriceCommon");
      await typeInto(page, "#cfg-maxHp", "5000");
      await textIs(page, "#config-status .sec-jump", "Go to Duels");
      over.configVersion = 9; // the page reloads when a snapshot names a new version
      await page.evaluate(
        (sent: string) => {
          // StubWindow: the WebSocket stub's list (newPage), not in lib.dom
          const w = (window as unknown as StubWindow).__sockets.find((x) => x.url.endsWith("/api/live/nesszerra"));
          w?.onmessage?.({ data: sent });
        },
        JSON.stringify({
          type: "snapshot",
          revision: 92,
          paused: false,
          chat: { connected: true, status: "enabled", lastSeen: now },
          config: { ...config, quickDuel: false },
          configVersion: 9,
          round: 1,
          players: [],
          duels: [],
          events: [],
        }),
      );
      await textHas(page, "#config-status", /Version 9 was saved by someone else/);
      await textHas(page, "#config-status", /Max health must be between/, "the wrong value is still named");
      await textIs(page, "#config-status .sec-jump", "Go to Duels", "and still has its button");

      await page.click("#config-discard");
      let answer = () => {};
      const held = new Promise<void>((done) => (answer = done));
      await page.route("**/api/admin/nesszerra", async (r) => {
        if (r.request().method() === "POST") await held;
        await r.fallback();
      });
      await page.fill("#cfg-petPriceCommon", "55");
      await page.click("#config-save");
      await textIs(page, "#config-status", "Saving…");
      await openSection(page, "rules", "duels");
      await disabledIs(page, "#config-save", true, "a save under way stays locked in another section");
      await textIs(page, "#config-status", "Saving…", "and still says so");
      answer();
      await textHas(page, "#config-status", /Saved as version/);
      assert.equal(posts.length, 1, "one save, one request");
    });

    // 5b8c. Chat connection keeps itself fresh: a reply the bot failed to send shows without touching the page.
    await withPage(slow(14, sizes[0]), async (page) => {
      const over: Loose = {};
      await layered(page, over);
      await visit(page, "/admin/?channel=nesszerra#chat/chat", "#app:not([hidden])");
      await settles(async () => assert.equal(await sectionBadge(page, "chat", "chat"), "On"));
      over.botStatus = { heardAt: now, sentAt: now - 60000, failedAt: now };
      await page.waitForFunction(
        () => document.querySelector('#panel-chat [data-section-link="chat"] .sec-badge')?.textContent === "Issue",
        undefined,
        { timeout: 15000 },
      );
    });

    // 5b9. One section's Edited badge is the only place a mod learns the closed section has a change waiting.
    await withPage(slow(6, sizes[0]), async (page) => {
      await layered(page);
      await visit(page, "/admin/?channel=nesszerra#rules/duels", "#cfg-maxHp");
      await typeInto(page, "#cfg-maxHp", "150");
      await openSection(page, "rules", "dollars");
      await settles(async () =>
        assert.equal(await sectionBadge(page, "rules", "duels"), "Edited", "the closed section is marked in words"),
      );
      assert.equal(
        await page
          .locator('#panel-rules [data-section-link="duels"] .sec-badge')
          .evaluate((n: HTMLElement) => n.hidden),
        false,
        "and the mark shows while its section is closed",
      );
      await typeInto(page, "#cfg-winDollars", "9");
      await settles(async () =>
        assert.equal(await sectionBadge(page, "rules", "dollars"), "Edited", "the open section marks itself too"),
      );
      await openSection(page, "rules", "shop");
      await settles(async () =>
        assert.equal(await sectionBadge(page, "rules", "shop"), "", "a section nobody touched carries no mark"),
      );
      assert.ok(
        (await badgeWords(page, "rules", "shop")) === null || (await badgeWords(page, "rules", "shop")) === "",
        "and the empty badge holds no words either",
      );
    });

    // 5b10. Edited sections, one save for both values, and Discard taking both back.
    await withPage(slow(8, sizes[0]), async (page) => {
      const posts = await layered(page);
      await visit(page, "/admin/?channel=nesszerra#rules/duels", "#cfg-maxHp");
      await page.fill("#cfg-maxHp", "150");
      await openSection(page, "rules", "shop");
      await settles(async () =>
        assert.equal(await sectionBadge(page, "rules", "duels"), "Edited", "Duels keeps its mark once closed"),
      );
      await page.fill("#cfg-petPriceCommon", "55");
      await settles(async () =>
        assert.equal(await sectionBadge(page, "rules", "shop"), "Edited", "and Shop gets its own"),
      );
      assert.deepEqual(
        await page
          .locator("#panel-rules .sec-badge:not([hidden])")
          .evaluateAll((a) => a.map((n) => n.textContent ?? "")),
        ["Edited", "Edited"],
        "two sections marked, nothing else",
      );
      await visibleIs(page, "#config-bar .config-clean", false, "the bar says there is something to save");
      await disabledIs(page, "#config-save", false, "and Save works from the section that is open");
      await page.fill("#config-note", "HP fights, common pet");
      await page.click("#config-save");
      await settles(async () => assert.equal(posts.length, 1, "one Save sends one request"));
      assert.deepEqual(posts[0].payload.patch, { maxHp: 150, petPriceCommon: 55 }, "both values ride in it");
      assert.equal(posts[0].payload.note, "HP fights, common pet", "with the note that explains them");
      await textIs(page, "#config-status", "Saved as version 4.");
      await openSection(page, "rules", "history");
      await openSection(page, "rules", "duels");
      await textIs(
        page,
        "#config-status",
        "Saved as version 4.",
        "the save's answer stays while the mod moves between sections",
      );
      await settles(async () =>
        assert.deepEqual(
          await page
            .locator("#panel-rules .sec-badge:not([hidden])")
            .evaluateAll((a) => a.map((n) => n.textContent ?? "")),
          [],
          "both marks clear once saved",
        ),
      );
      await valueIs(page, "#config-note", "", "the note is spent");
      await openSection(page, "rules", "duels");
      await valueIs(page, "#cfg-maxHp", "150", "the saved value stays in its field");
      await typeInto(page, "#cfg-maxHp", "180");
      await openSection(page, "rules", "shop");
      await typeInto(page, "#cfg-petPriceCommon", "70");
      await settles(async () =>
        assert.equal(await page.locator("#config-bar.dirty").count(), 1, "both sections are marked again"),
      );
      await page.click("#config-discard");
      await settles(async () =>
        assert.deepEqual(
          await page
            .locator("#panel-rules .sec-badge:not([hidden])")
            .evaluateAll((a) => a.map((n) => n.textContent ?? "")),
          [],
          "Discard drops the marks of both sections",
        ),
      );
      await valueIs(page, "#cfg-petPriceCommon", "55", "the open section goes back to the saved value");
      await openSection(page, "rules", "duels");
      await valueIs(page, "#cfg-maxHp", "150", "and the closed one with it");
      assert.equal(posts.length, 1, "Discard asked the server for nothing");
    });

    // 5b11. Every section of every tab opens from the address, the switcher links carry exactly those addresses, and a
    //       section that needs attention says so in words while it stays closed.
    await withPage(slow(9, sizes[0]), async (page) => {
      await layered(page);
      await page.route("**/api/sprites/nesszerra", (r) =>
        json(r, {
          pending: [
            { id: "v-dog-aaaaaa", label: "Dog", status: "pending", ai: true, createdAt: now - 7200000 },
            { id: "v-cat-bbbbbb", label: "Cat", status: "pending", ai: false, createdAt: now - 3600000 },
          ],
          live: [],
        }),
      );
      await page.route("**/api/sprites/nesszerra/*", (r) =>
        r.fulfill({ status: 200, contentType: "image/png", body: spritePng([120, 200, 60, 255]) }),
      );
      const addresses: [string, string, string][] = [
        ["#players/ranks", "players", "ranks"],
        ["#players/gift", "players", "gift"],
        ["#players/pair", "players", "pair"],
        ["#players/crown", "players", "crown"],
        ["#rules/duels", "rules", "duels"],
        ["#rules/ranking", "rules", "ranking"],
        ["#rules/checkins", "rules", "checkins"],
        ["#rules/dollars", "rules", "dollars"],
        ["#rules/shop", "rules", "shop"],
        ["#rules/history", "rules", "history"],
        ["#characters/review", "characters", "review"],
        ["#characters/custom", "characters", "custom"],
        ["#characters/pets", "characters", "pets"],
        ["#chat/steps", "chat", "steps"],
        ["#chat/chat", "chat", "chat"],
        ["#chat/commands", "chat", "commands"],
        ["#chat/rewards", "chat", "rewards"],
        ["#chat/help", "chat", "help"],
      ];
      for (const [hash, tab, key] of addresses) {
        await visit(page, "/admin/?channel=nesszerra" + hash, "#app:not([hidden])");
        await attrIs(page, "#tab-" + tab, "aria-selected", "true", hash + " opens its tab");
        await settles(async () => assert.equal(await openPane(page, tab), key, hash + " opens that section"));
        assert.equal(new URL(page.url()).hash, hash, hash + " stays in the address");
        assert.equal(
          await page.locator(`#panel-${tab} .sec-pane:not([hidden])`).count(),
          1,
          hash + " leaves one section of its tab open",
        );
        assert.equal(
          await page.locator(`#panel-${tab} [data-section-link="${key}"]`).getAttribute("aria-current"),
          "true",
          hash + " marks its own link",
        );
      }
      // every switcher link's href is the address that opens its section, in the order the rail lists them
      assert.deepEqual(await hrefs(page, ".sec-link"), [
        "#players/ranks",
        "#players/gift",
        "#players/pair",
        "#players/crown",
        "#rules/duels",
        "#rules/ranking",
        "#rules/checkins",
        "#rules/dollars",
        "#rules/shop",
        "#rules/history",
        "#characters/review",
        "#characters/custom",
        "#characters/pets",
        "#chat/steps",
        "#chat/chat",
        "#chat/commands",
        "#chat/rewards",
        "#chat/help",
      ]);
      await page.click("#tab-characters");
      await settles(async () =>
        assert.equal(
          await sectionBadge(page, "characters", "review"),
          "2 waiting",
          "a closed section says what waits inside it",
        ),
      );
      await page.click("#tab-chat");
      assert.equal(await sectionBadge(page, "chat", "steps"), "1 to do", "the setup list counts what is left");
      assert.equal(await sectionBadge(page, "chat", "chat"), "On", "and the chat connection says how it reads");
      assert.equal(await sectionBadge(page, "chat", "help"), "", "a section with nothing wrong carries no mark");
      await countIs(
        page,
        "#panel-rules .sec-badge:not([hidden])",
        0,
        "no Rules section is marked while nothing is edited",
      );
    });

    // 5b12. On a phone the switcher is one row of chips above the section, and no section of any tab makes the page
    //       wider than the screen.
    await withPage(slow(9, sizes[1]), async (page) => {
      await layered(page);
      await visit(page, "/admin/?channel=nesszerra#players", "#app:not([hidden])");
      const nav = await box(page, "#panel-players .sec-nav");
      const layout = await box(page, "#panel-players .sec-layout");
      assert.ok(Math.abs(nav.width - layout.width) <= 1, "the switcher is one row across the phone");
      assert.ok(
        await page.evaluate(() => {
          const tops = [...document.querySelectorAll("#panel-players .sec-link")].map(
            (n) => n.getBoundingClientRect().top,
          );
          return tops.length > 1 && tops.every((top) => Math.abs(top - tops[0]!) < 1); // !: the rail always holds a chip
        }),
        "the chips of one tab sit side by side on a phone",
      );
      assert.ok(
        await page.evaluate(() => {
          const link = document.querySelector('#panel-players [data-section-link="pair"]');
          const chip = link?.getBoundingClientRect();
          return !!chip && chip.width >= 44 && chip.height >= 44;
        }),
        "each chip is a touch target",
      );
      const phoneTabs: [string, string[]][] = [
        ["players", ["ranks", "gift", "pair", "crown"]],
        ["rules", ["duels", "ranking", "checkins", "dollars", "shop", "history"]],
        ["characters", ["review", "custom", "pets"]],
        ["chat", ["steps", "chat", "commands", "rewards", "help"]],
      ];
      for (const [tab, keys] of phoneTabs) {
        await page.click("#tab-" + tab);
        for (const key of keys) {
          await openSection(page, tab, key);
          await settles(async () => assert.equal(await openPane(page, tab), key, `${tab}/${key} opens on a phone`));
          await noOverflow(page, `#/${tab}/${key}`);
          assert.ok(
            await page.evaluate((t: string) => {
              const open = document.querySelector(`#panel-${t} .sec-pane:not([hidden])`);
              const pane = open?.getBoundingClientRect();
              const rail = document.querySelector(`#panel-${t} .sec-nav`)?.getBoundingClientRect();
              if (!pane || !rail) return false;
              return (
                pane.height > 0 &&
                pane.left >= 0 &&
                pane.right <= window.innerWidth + 1 &&
                rail.top >= 0 &&
                rail.bottom <= window.innerHeight
              );
            }, tab),
            `${tab}/${key}: the switcher and the open section stay on the screen`,
          );
        }
      }
    });

    // 5b13. The Control room's OBS link and its summary pointer leave their own tab for the Setup steps section, and
    //       focus the step they name.
    await withPage(slow(8, sizes[0]), async (page) => {
      await layered(page, { overlays: 0, firstOverlayAt: 0 });
      await visit(page, "/admin/?channel=nesszerra#live", "#cr-frame");
      await textHas(page, "#cr-obs-status", /Not open in OBS/);
      await visibleIs(page, "#cr-obs-setup-link", true, "the picture says what to do about it");
      await attrIs(page, "#cr-obs-setup-link", "href", "#chat", "its address is the tab it opens");
      // the pointer sits in the Control room's summary, so it reads from there
      await textIs(
        page,
        "#setup-next",
        "Stream setup: 1 of 3 steps done. Next: open the overlay in OBS.",
        "the summary counts what the setup still needs, in words",
      );
      await visibleIs(page, "#setup-next", true, "the summary shows the pointer while a step is missing");
      await page.click("#setup-next a");
      await settles(async () =>
        assert.equal(await openPane(page, "chat"), "steps", "it opens Stream setup at its Setup steps section"),
      );
      assert.equal(new URL(page.url()).hash, "#chat/steps", "the address follows the section it opened");
      assert.equal(
        await page.evaluate(() => document.activeElement?.id ?? ""),
        "check-overlay",
        "and focuses the overlay step it names",
      );
      await page.goto(base + "/admin/?channel=nesszerra#live");
      await page.waitForSelector("#cr-frame");
      await page.evaluate(() => document.querySelector<HTMLElement>("#tab-live")?.focus());
      assert.equal(
        await page.evaluate(() => document.activeElement?.id ?? ""),
        "tab-live",
        "the caret starts on the Control room's own tab button",
      );
      await page.click("#cr-obs-setup-link");
      await settles(async () =>
        assert.equal(
          await page.evaluate(() => document.activeElement?.id ?? ""),
          "check-overlay",
          "the link under the picture leads to the same step from a fresh look",
        ),
      );
      assert.equal(await openPane(page, "chat"), "steps", "in the Setup steps section");
      assert.equal(new URL(page.url()).hash, "#chat/steps", "and its address");
    });

    // 5b14. A channel turned off shows its switch to the broadcaster, and the note on another section leads to it.
    await withPage(slow(7, sizes[0]), async (page) => {
      await layered(page, { channelState: "paused" }, { access: broadcasterAccess });
      await visit(page, "/admin/?channel=nesszerra#chat/help", "#power-toggle");
      await settles(async () => assert.equal(await openPane(page, "chat"), "help", "Help & power opens by address"));
      await visibleIs(page, "#channel-power", true, "the broadcaster gets the off switch");
      await textHas(page, "#power-title", /PixFray is off on nesszerra/);
      await textHas(page, "#paused-note", /Turn it back on/);
      await countIs(page, '#panel-chat [data-section-link="help"] .sec-badge.warning', 1, "the section is marked Off");
      await page.click("#paused-note a");
      await settles(async () => assert.equal(await openPane(page, "chat"), "help", "the note stays in its section"));
      assert.equal(
        await page.evaluate(() => document.activeElement?.id ?? ""),
        "power-toggle",
        "and focuses the switch it leads to",
      );
      assert.equal(new URL(page.url()).hash, "#chat/help", "the address names the section the note opened");
    });

    // 5b15. Phone: opening a section from the address scrolls the chip row sideways to its chip and leaves the page
    //       alone: the chip sits whole inside the row, clear of the fade, which follows a row that grows or shrinks.
    await withPage(slow(9, sizes[1]), async (page) => {
      const over: Loose = {};
      await layered(page, over, { who: owner, isOwner: true, access: ownerAccess });
      // Where the open chip sits inside its row: a negative `left` or `right` is how far it hangs past that edge, and
      // `fade` says the row still has chips off to the right under its fade.
      const chipRow = (tab: string) =>
        page.evaluate((t: string) => {
          const nav = document.querySelector<HTMLElement>(`#panel-${t} .sec-nav`);
          const chip = document.querySelector<HTMLElement>(`#panel-${t} .sec-link[aria-current="true"]`);
          if (!nav || !chip) return null;
          const row = nav.getBoundingClientRect(),
            link = chip.getBoundingClientRect();
          return {
            left: link.left - row.left,
            right: row.right - link.right,
            chip: link.width,
            row: row.width,
            y: window.scrollY,
            fade: nav.classList.contains("can-scroll-right"),
            slid: nav.scrollLeft,
            max: Math.max(0, nav.scrollWidth - nav.clientWidth),
          };
        }, tab);
      const check = async (where: string, tab: string, want: { atEnd?: boolean; moved?: boolean } = {}) => {
        const at = await chipRow(tab);
        assert.ok(at, `${where}: ${tab} has a switcher with exactly one open chip`);
        assert.equal(at.y, 0, `${where}: revealing the chip never scrolls the page (scrollY ${Math.round(at.y)})`);
        assert.ok(
          at.left >= -1,
          `${where}: the open chip is not cut off at the row's left edge (${Math.round(-at.left)} px past it)`,
        );
        assert.ok(
          at.right >= -1,
          `${where}: the open chip is not cut off at the row's right edge (${Math.round(-at.right)} px past it)`,
        );
        if (at.fade && at.chip <= at.row - 48)
          assert.ok(
            at.right >= 47,
            `${where}: the open chip sits clear of the row's fade (${Math.round(at.right)} px from its right edge)`,
          );
        if (want.atEnd)
          assert.ok(
            at.slid >= at.max - 1,
            `${where}: the row is scrolled to its end for its last chip (${Math.round(at.slid)} of ${Math.round(at.max)} px)`,
          );
        if (want.moved)
          assert.ok(
            at.slid > 0,
            `${where}: the row really moved sideways for that chip (${Math.round(at.slid)} px of ${Math.round(at.max)})`,
          );
      };
      // Each tab's far chip: the row has to move sideways to reach it, so these are the ones a load can leave hidden.
      const last = { atEnd: true, moved: true };
      for (const [hash, tab, far] of [
        ["#players/crown", "players", true],
        ["#rules/history", "rules", true],
        ["#characters/pets", "characters", true],
        ["#chat/chat", "chat", false],
      ] as const) {
        const want = far ? last : {};
        await visit(page, "/admin/?channel=nesszerra" + hash, "#app:not([hidden])");
        await settles(() => check(hash, tab, want));
        await page.waitForTimeout(500); // a reveal or a page scroll that lands a frame later shows up in this reading
        await check(hash, tab, want);
        await noOverflow(page, hash);
      }
      // A section change by key, then leaving the tab and coming back: both keep the chip revealed, sideways only.
      await page.click("#tab-players");
      await settles(() => check("#players/ranks after the tab switch", "players"));
      await page.focus('#panel-players [data-section-link="ranks"]');
      await page.keyboard.press("End"); // Crown race, the chip at the far end of the row
      await settles(async () => {
        assert.equal(await openPane(page, "players"), "crown", "End opens the last section");
        await check("#players/crown by key", "players", last);
      });
      await page.click("#tab-chat");
      await page.click("#tab-players");
      await settles(() => check("#players/crown after a round trip", "players", last));
      // A shorter window re-measures the row without moving the page or uncovering the chip.
      await page.setViewportSize({ width: 390, height: 600 });
      await settles(() => check("#players/crown at 390x600", "players", last));
      // A section that joins the chip row while the tab is open (chat connects, src/admin/channel.ts) is added without
      // uncovering the chip that stays open.
      await page.setViewportSize({ width: 390, height: 844 });
      over.chatStatus = { connected: false };
      await visit(page, "/admin/?channel=nesszerra#chat/help", "#app:not([hidden])");
      // an address that differs only by its hash is the same document: this reload reads the chat state again
      await page.reload();
      await page.waitForSelector("#app:not([hidden])");
      await settles(async () =>
        assert.equal(
          await sectionShown(page, "chat", "commands"),
          false,
          "Chat commands leaves the row while chat is off",
        ),
      );
      await settles(() => check("#chat/help while disconnected", "chat", last));
      over.chatStatus = { connected: true };
      // pushed as one string: the snapshot's shape is the page's, and its config lives on the Node side
      await page.evaluate(
        (sent: string) => {
          // StubWindow: the WebSocket stub's list (newPage), not in lib.dom
          const w = (window as unknown as StubWindow).__sockets.find((x) => x.url.endsWith("/api/live/nesszerra"));
          w?.onmessage?.({ data: sent });
        },
        JSON.stringify({
          type: "snapshot",
          revision: 92,
          paused: false,
          chat: { connected: true },
          config: { ...config, quickDuel: false },
          configVersion: 3,
          round: 1,
          players: [],
          duels: [],
          events: [],
        }),
      );
      await settles(async () => {
        assert.equal(await sectionShown(page, "chat", "commands"), true, "the returning section joins the row again");
        await check("#chat/help after chat connects", "chat", last);
      });
      // The Rules row fits while it is clean and fades once its badges make it wider: clearing the badges (Discard)
      // has to drop the fade too, or the row claims chips it no longer has.
      await page.setViewportSize({ width: 580, height: 844 });
      await visit(page, "/admin/?channel=nesszerra#rules/duels", "#app:not([hidden])");
      await settles(async () =>
        assert.equal((await chipRow("rules"))?.fade, false, "the clean Rules chip row fits with no fade"),
      );
      await typeInto(page, "#cfg-maxHp", "150");
      await openSection(page, "rules", "ranking");
      await typeInto(page, "#cfg-initialElo", "1100");
      await openSection(page, "rules", "checkins");
      await typeInto(page, "#cfg-checkinPoints", "2");
      await openSection(page, "rules", "duels");
      await settles(async () =>
        assert.equal((await chipRow("rules"))?.fade, true, "three Edited badges make the row wider than the screen"),
      );
      await page.click("#config-discard");
      await settles(async () =>
        assert.equal(
          (await chipRow("rules"))?.fade,
          false,
          "clearing badges removes the scroll fade when the row fits",
        ),
      );
    });
  }

  // 6b. Mod page walk review: a pending sprite with a walk shows its still, an animated canvas and the full four-frame
  //     strip; Approve with walk posts walk:true.
  for (const s of sizes)
    await withPage(s, async (page) => {
      page.on("dialog", (d) => d.accept());
      const width = 48,
        height = 64,
        frameW = width + 64,
        still = spritePng([120, 200, 60, 255]),
        frameColors = [
          [220, 60, 60, 255],
          [60, 190, 80, 255],
          [60, 90, 220, 255],
          [230, 200, 50, 255],
        ],
        walk = makePng(4 * frameW, height, {
          pixel: (x) => frameColors[Math.floor(x / frameW)] ?? [0, 0, 0, 255],
        });
      const pending: Loose[] = [],
        live: Loose[] = [],
        reviewPosts: Loose[] = [];
      const id = "v-walk-aaaaaa";
      await stubAdmin(page, { who: mod });
      // Viewer API: seed the pending walk sprite by sending it as a viewer would.
      await page.route("**/api/sprite/nesszerra", (r) => {
        if (r.request().method() !== "POST") return json(r, { error: "Method not allowed" }, 405);
        const body = r.request().postDataJSON();
        const row = {
          id,
          userId: user.id,
          username: user.login,
          displayName: user.displayName,
          label: body.label,
          status: "pending",
          ai: false,
          width,
          height,
          createdAt: now,
          reviewedBy: "",
          reviewedAt: 0,
          hasWalk: Boolean(body.walk),
          walkOk: false,
        };
        pending.splice(0, pending.length, row);
        return json(r, { ok: true, pending: row }, 201);
      });
      await page.route("**/api/sprites/nesszerra", (r) =>
        json(r, { pending, live, limits: { maxBytes: 65536, walkMaxBytes: 65536 } }),
      );
      await page.route("**/api/sprites/nesszerra/*", (r) => {
        const key = new URL(r.request().url()).pathname.split("/").pop() || "";
        if (r.request().method() === "POST") {
          const body = r.request().postDataJSON();
          reviewPosts.push(body);
          const row = pending.find((x) => x.id === key);
          if (body.action === "approve" && row) {
            pending.splice(pending.indexOf(row), 1);
            const walkOk = body.walk === true;
            live.push({ ...row, status: "live", reviewedBy: mod.displayName, reviewedAt: now, walkOk });
          }
          const status = body.action === "approve" ? "live" : body.action === "reject" ? "rejected" : "removed";
          return json(r, { ok: true, id: key, status });
        }
        return r.fulfill({ status: 200, contentType: "image/png", body: key.endsWith("_walk") ? walk : still });
      });
      await page.route("**/seed-walk", (r) => r.fulfill({ status: 200, contentType: "text/plain", body: "ok" }));
      await page.goto(base + "/seed-walk");
      await page.evaluate(
        async (data) => {
          await fetch("/api/sprite/nesszerra", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(data),
          });
        },
        { label: "Walker", image: b64(still), walk: b64(walk) },
      );
      await visit(page, "/admin/?channel=nesszerra", "#app:not([hidden])");
      await page.click("#tab-characters");
      await openSection(page, "characters", "review"); // the sprite review is its own section
      await page.waitForSelector("#sprite-pending img.sprite-walk-strip");
      await textHas(page, `[data-section="review"]`, /A walk shows its four frames; check each one before approving\./);
      await countIs(page, "#sprite-pending img.sprite-thumb", 1, "the still stays");
      await countIs(page, "#sprite-pending canvas.sprite-walk", 1, "the animated canvas shows");
      await countIs(page, "#sprite-pending img.sprite-walk-strip", 1, "the full strip shows");
      await page.waitForFunction(() => {
        const b = [...document.querySelectorAll("#sprite-pending button")].find(
          (x) => x.textContent === "Approve with walk",
        );
        return b instanceof HTMLButtonElement && !b.disabled;
      });
      const canvas = await page
        .locator("#sprite-pending canvas.sprite-walk")
        .evaluate((c: HTMLCanvasElement) => ({ w: c.width, h: c.height }));
      assert.deepEqual(canvas, { w: frameW, h: height });
      const strip = await page.locator("#sprite-pending img.sprite-walk-strip").evaluate((img: HTMLImageElement) => ({
        src: img.getAttribute("src"),
      }));
      assert.deepEqual(strip, { src: "/api/sprites/nesszerra/" + id + "_walk" });
      const edges = await page.locator("#sprite-pending img.sprite-walk-strip").evaluate((img: HTMLImageElement) => {
        const r = img.getBoundingClientRect(),
          wrapEl = img.closest(".table-wrap");
        if (!wrapEl) throw new Error("the walk strip is not inside its table wrap");
        const w = wrapEl.getBoundingClientRect();
        return { left: r.left, right: r.right, wrapLeft: w.left, wrapRight: w.right };
      });
      assert.ok(
        edges.left >= edges.wrapLeft - 1 && edges.right <= edges.wrapRight + 1,
        `the walk strip fits its scroll container at ${s.name}px: ${JSON.stringify(edges)}`,
      );
      await countIs(page, "#sprite-pending .toolbar button", 3, "three review buttons");
      await visibleIs(page, "#sprite-pending >> text=Approve without walk", true);
      await shot(page, "admin-walk-review-" + s.name);
      await page.getByRole("button", { name: "Approve with walk" }).click();
      await waitText(page, "#sprite-review-status", /approved and put on Viewer_One's fighter\./);
      assert.deepEqual(reviewPosts.at(-1), { action: "approve", walk: true });
      await waitText(page, "#sprite-pending", /Nothing waiting\./);
    });
  // 7. Setup checklist on a bot site: live states from /api/admin, the Live tab points at the first unfinished step.
  for (const s of sizes)
    await withPage(slow(20, s), async (page) => {
      let overlays = 0,
        botStatus: object | null = null,
        botEnabled = true,
        checkinTest: object | null = null,
        chatStatus: object = disconnected;
      const posts = await stubAdmin(page, {
        lb: board,
        snapshot: () => ({
          revision: 5,
          chatStatus,
          checkinTestAllowed: true,
          ...botSite,
          botStatus,
          checkinTest, // kept, so a refresh between two clicks still shows the test mode on
          config: { ...config, botEnabled },
          overlays,
          firstOverlayAt: overlays ? Date.now() : 0,
        }),
        post: (body, r) => {
          if (body.action !== "checkinTest") return null;
          checkinTest = body.value ? { until: Date.now() + 15 * 60000, by: "ModMia" } : null;
          return json(r, { ok: true, checkinTest });
        },
      });
      await visit(page, "/admin/", "#setup-next:not([hidden])");
      await textIs(page, "#setup-next", "Stream setup: 0 of 3 steps done. Next: add the PixFray bot to your chat.");
      await page.click("#setup-next a");
      await visibleIs(page, "#panel-chat", true);
      assert.equal(await page.evaluate(() => document.activeElement!.id), "check-bot"); // a page always has a focused element
      await textIs(page, "#check-title", "Stream setup: 0 of 3 steps done");
      await textHas(page, "#check-overlay", /To do.*Not added yet\./s);
      await textIs(page, "#check-bot [data-badge]", "To do");
      await textHas(page, "#check-mods", /Done.*Your Twitch moderators can sign in\./s);
      await shot(page, "admin-checklist-" + s.name, "#setup-check");
      // the bot reads chat, then an overlay opens in OBS: the next refresh finishes setup
      chatStatus = chatOn({ source: "twitch", createdAt: now });
      await waitText(page, "#check-bot [data-badge]", /^Done$/, { timeout: 15000 });
      await textHas(page, "#check-title", /^Stream setup: 1 of 3 steps done$/);
      await textIs(page, "#live", "Waiting for OBS");
      overlays = 1;
      await waitText(page, "#check-title", /^Stream setup: 2 of 3 steps done$/, { timeout: 15000 });
      await textIs(page, "#live", "It's working, look at OBS"); // the overlay connected just now: celebrate for 20 s
      await hidden(page, "#obs-drag");
      await textHas(page, "#check-overlay", /1 overlay is connected right now/);
      // the !fray step: waits, says why an answer didn't go out, then finishes on the bot's answer
      await textHas(page, "#check-fray", /To do.*Not tried yet\./s);
      await page.click("#check-fray .step-toggle");
      await textIs(page, "#fray-live", "Waiting for !fray");
      await attrIs(page, "#fray-open", "href", "https://www.twitch.tv/popout/nesszerra/chat");
      await shot(page, "admin-fray-step-" + s.name, "#check-fray");
      botStatus = botStatusOf({ heardAt: now, failedText: "Twitch rate limit (429)" });
      await waitText(page, "#fray-live", /its answer didn't go out: Twitch rate limit \(429\)$/, { timeout: 8000 });
      // folded, it still says the try failed
      await page.click("#check-bot .step-toggle");
      await textHas(page, "#check-fray", /To do.*The bot's answer didn't go out\./s);
      const small = await page
        .locator("#setup-account .btn:visible, .setup-steps .btn:visible")
        .evaluateAll((all) => all.filter((b) => b.getBoundingClientRect().height < 44).map((b) => b.textContent));
      assert.deepEqual(small, [], "every setup button is at least 44 px high");
      // the answer to !fray off doesn't finish the step: a bot that is off ignores every other command
      botEnabled = false;
      botStatus = botStatusOf({ heardAt: now, sentAt: now, sent: 1 });
      await waitText(page, "#check-fray [data-detail]", /^The bot is turned off\.$/, { timeout: 15000 });
      await textIs(page, "#check-fray [data-badge]", "To do");
      await page.click("#check-fray .step-toggle");
      botEnabled = true;
      botStatus = botStatusOf({ heardAt: now });
      await waitText(page, "#fray-text", /^The bot answers in your chat/, { timeout: 15000 });
      botStatus = botStatusOf({ heardAt: now, sentAt: now, sent: 1 });
      await waitText(page, "#fray-live", /^The bot answered\. Viewers can play now\.$/, { timeout: 8000 });
      await hidden(page, "#fray-setup");
      await textIs(page, "#check-title", "Stream setup is done");
      await hidden(page, "#setup-next");
      // a second overlay (PixFray added twice in OBS) shows Check even while the step is folded
      overlays = 2;
      await waitText(page, "#check-overlay [data-badge]", /^Check$/, { timeout: 15000 });
      await textHas(
        page,
        "#check-overlay [data-detail]",
        /^2 overlays are connected, so you may have added PixFray twice\. Delete the extra one/,
      );
      // check-in test mode: on for 15 minutes, then off again
      await openSection(page, "chat", "help"); // the !daily test sits in the Help & power section
      await page.click("#checkin-test-toggle");
      await waitText(page, "#checkin-test-title", /^!daily test mode is on$/);
      assert.deepEqual(posts.at(-1), { action: "checkinTest", value: true });
      await shot(page, "admin-checkin-test-" + s.name, "#checkin-test");
      await page.click("#checkin-test-toggle");
      await waitText(page, "#checkin-test-title", /^Test !daily while offline$/);
      assert.deepEqual(posts.at(-1), { action: "checkinTest", value: false });
    });
  // 7b. Quick picks under "Add the overlay to OBS": each pick saves one config patch, and the radios show the saved config.
  for (const s of sizes)
    await withPage(s, async (page) => {
      let cfg: Loose = config,
        version = 1,
        overlays = 0,
        refuse = false;
      const posts = await stubAdmin(page, {
        lb: board,
        snapshot: () => ({
          ...botSite,
          chatStatus: chatOn({ source: "twitch", createdAt: now }),
          overlays,
          firstOverlayAt: overlays ? Date.now() : 0,
          config: cfg,
          configVersion: version,
        }),
        post: (body, r) => {
          if (body.action !== "config") return null;
          if (refuse) return json(r, { error: "Config is locked by another mod" }, 409);
          cfg = { ...cfg, ...body.payload.patch };
          version += 1;
          return json(r, { ok: true });
        },
      });
      await visit(page, "/admin/", "#setup-next:not([hidden])");
      await textIs(page, "#check-title", "Stream setup: 1 of 3 steps done");
      await page.click("#setup-next a");
      await visibleIs(page, "#picks", true, "the picks show while OBS is not connected");
      await checkedIs(
        page,
        '#picks input[name="pick-loot"][value="chill"]',
        true,
        "the config's 30 min and no reminder check Chill",
      );
      await checkedIs(page, '#picks input[name="pick-loot"][value="lively"]', false);
      await checkedIs(page, '#picks input[name="pick-reply"][value="full"]', true);
      await shot(page, "admin-picks-" + s.name, "#picks");
      // the two bot picks stay here: a pick saves the channel setting and says so
      await page.click('#picks label.pick:has(input[name="pick-reply"][value="short"])');
      await waitText(page, "#picks-status", /^Saved\. Bot replies: compact\.$/);
      assert.deepEqual(posts.at(-1)?.payload.patch, { botCompact: true });
      await checkedIs(page, '#picks input[name="pick-reply"][value="short"]', true, "the saved pick stays checked");
      // two fast picks: both are saved, in order
      const before = posts.length;
      await page.click('#picks label.pick:has(input[name="pick-loot"][value="lively"])');
      await page.click('#picks label.pick:has(input[name="pick-reply"][value="full"])');
      await waitText(page, "#picks-status", /^Saved\. Bot replies: full lines\.$/);
      const sent = posts.slice(before);
      assert.deepEqual(
        sent.map((b) => b.payload.patch),
        [{ lootEveryMin: 15, reminderMin: 30 }, { botCompact: false }],
      );
      assert.ok(!sent.some((b) => "baseVersion" in b.payload), "another mod's save can't refuse a pick");
      await checkedIs(page, '#picks input[name="pick-loot"][value="lively"]', true);
      await checkedIs(page, '#picks input[name="pick-reply"][value="full"]', true, "the second pick saved too");
      // a refused save puts the radio back on the saved pick and says why
      refuse = true;
      await page.click('#picks label.pick:has(input[name="pick-loot"][value="chill"])');
      await waitText(page, "#picks-status", /^Couldn't save: Config is locked by another mod\.$/);
      await checkedIs(
        page,
        '#picks input[name="pick-loot"][value="lively"]',
        true,
        "the refused pick goes back to the saved one",
      );
      await checkedIs(page, '#picks input[name="pick-loot"][value="chill"]', false);
      refuse = false;
      // Fighter size and Duel sounds moved to the Control room's Overlay box: the size pick saves the channel setting
      // and the slider and the demo link follow it, and the sound switch saves on its own row.
      await page.click("#tab-live");
      await checkedIs(page, '#cr-size-picks input[name="pick-size"][value="60"]', true, "Medium is the saved size");
      await countIs(
        page,
        '#picks input[name="pick-size"], #picks input[name="pick-sound"]',
        0,
        "no size or sound pick is left on Stream setup",
      );
      await page.click('#cr-size-picks label:has(input[name="pick-size"][value="96"])');
      await waitText(page, "#cr-size-status", /^Saved\. Character size: large \(96px\)\.$/);
      assert.deepEqual(posts.at(-1)?.payload.patch, { overlaySize: 96 });
      await valueIs(page, "#size", "96", "the size pick moves the exact slider");
      await checkedIs(page, '#cr-size-picks input[name="pick-size"][value="96"]', true);
      await attrHas(page, "#demo", "href", /size=96$/);
      await checkedIs(page, "#switch-overlaySound", false, "the channel config has duel sounds off");
      await page.locator("#switch-overlaySound").check();
      await waitText(page, "#switch-overlaySound-status", /^Duel sounds on\./);
      assert.deepEqual(posts.at(-1)?.payload.patch, { overlaySound: true });
      // OBS connects: the picks go away with the drag tile
      await textIs(page, "#live", "Waiting for OBS");
      overlays = 1;
      await waitText(page, "#live", /^It's working, look at OBS$/, { timeout: 15000 });
      await hidden(page, "#obs-drag");
      await hidden(page, "#picks", "the picks hide once OBS connects");
    });
  // Without the PixFray bot the two bot picks have nothing to change, so the picks box hides; the Control room still
  // offers fighter size and duel sounds.
  await withPage(sizes[0]!, async (page) => {
    await stubAdmin(page, {
      lb: board,
      snapshot: () => ({
        ...botSite,
        chatBot: null,
        chatStatus: chatOn({ source: "twitch", createdAt: now }),
        overlays: 0,
        firstOverlayAt: 0,
        config,
        configVersion: 1,
      }),
    });
    await visit(page, "/admin/", "#setup-next:not([hidden])");
    await page.click("#setup-next a");
    await hidden(page, "#picks", "no bot: nothing is left for the picks to change");
    await page.click("#tab-live");
    await visibleIs(page, '#cr-size-picks input[name="pick-size"][value="60"]', true, "no bot: size still shows");
    await visibleIs(page, "#switch-overlaySound", true, "no bot: duel sounds still show");
  });
  // 7p. Show overlay: the switch first in the Control room's Overlay box, the notice above the tabs and its button.
  for (const s of sizes)
    await withPage(s, async (page) => {
      let cfg: Loose = { ...config, overlayShown: true };
      let version = 1;
      let refuse = false;
      const posts = await stubAdmin(page, {
        lb: board,
        snapshot: () => ({
          ...botSite,
          overlays: 1,
          firstOverlayAt: now,
          chatStatus: chatOn({ source: "twitch", createdAt: now }),
          config: cfg,
          configVersion: version,
        }),
        post: (body, r) => {
          if (body.action !== "config") return null;
          if (refuse) return json(r, { error: "Config is locked by another mod" }, 409);
          cfg = { ...cfg, ...body.payload.patch };
          version += 1;
          return json(r, { ok: true });
        },
      });
      await visit(page, "/admin/", "#app:not([hidden])");
      await waitText(page, "#summary-title", /^Duels are live$/);
      await hidden(page, "#overlay-hidden-note");
      // the Overlay box sits open on the Control room, and Show overlay is its first switch
      await textIs(page, "#cr-overlay-title", "Overlay");
      assert.equal(
        await page.locator('.cr-overlay input[type="checkbox"]').first().getAttribute("id"),
        "switch-overlayShown",
        "Show overlay is the first switch in the Overlay box",
      );
      await page.click("#tab-chat");
      await textHas(page, "#check-overlay [data-detail]", /^1 overlay is connected right now\.$/);
      await textHas(
        page,
        "#troubleshoot ol li >> nth=0",
        /Check that Show overlay on stream is turned on on the Control room tab/,
      );
      await page.click("#tab-live");
      await checkedIs(page, "#switch-overlayShown", true);
      await page.locator("#switch-overlayShown").uncheck();
      await waitText(
        page,
        "#switch-overlayShown-status",
        /^Show overlay off\. Open overlays change within seconds, no new link needed\.$/,
      );
      assert.deepEqual(posts.at(-1), {
        action: "config",
        payload: { patch: { overlayShown: false }, baseVersion: 1, note: "overlay off" },
      });
      await visibleIs(page, "#overlay-hidden-note", true);
      await textHas(
        page,
        "#overlay-hidden-note",
        /The overlay is hidden on stream\. Duels, chat commands, loot and ranks still work\./,
      );
      await textHas(page, "#check-overlay [data-detail]", /^1 overlay is connected right now\. Hidden on stream\.$/);
      for (const tab of ["live", "players", "rules", "characters", "chat"]) {
        await page.click("#tab-" + tab);
        await visibleIs(page, "#overlay-hidden-note", true, "hidden note on " + tab);
        if (tab === "rules") {
          const firstId = await page.evaluate(() => {
            const groups = [...document.querySelectorAll("#config-fields .config-group")];
            const group = groups.find((g) => g.querySelector("legend")?.textContent?.trim() === "Overlay");
            return group?.querySelector("input")?.id ?? "";
          });
          assert.equal(firstId, "", "the Rules tab has no Overlay group any more");
          await countIs(page, "#cfg-overlayShown", 0, "Show overlay is not a rule");
        }
        if (tab === "live") {
          await checkedIs(page, "#switch-overlayShown", false, "the Overlay box shows the saved state");
          await visibleIs(page, "#cr-hidden-cover", true, "the picture says the overlay is hidden");
        }
      }
      await page.click("#tab-live");
      await countIs(page, ".btn-primary:visible", 1, "one primary button on the screen");
      await countIs(page, "#overlay-hidden-note .btn-primary", 0, "Show overlay is a plain button");
      const buttonBox = await box(page, "#show-overlay-now");
      assert.ok(buttonBox.height >= 44, "Show overlay is at least 44 px high, it is " + buttonBox.height);
      const noteBox = await box(page, "#overlay-hidden-note");
      const tabsBox = await box(page, ".tabs");
      assert.ok(noteBox.y + noteBox.height <= tabsBox.y + 1, "the notice stands above the tabs");
      await noOverflow(page, "hidden note " + s.name);
      refuse = true;
      await page.click("#show-overlay-now");
      await waitText(page, "#show-overlay-status", /^Couldn't save: Config is locked by another mod\.$/);
      await visibleIs(page, "#overlay-hidden-note", true);
      await disabledIs(page, "#show-overlay-now", false, "the button is usable again after a failed save");
      assert.deepEqual(posts.at(-1), {
        action: "config",
        payload: { patch: { overlayShown: true }, baseVersion: 2, note: "overlay on" },
      });
      refuse = false;
      await page.click("#show-overlay-now");
      await hidden(page, "#overlay-hidden-note");
      await textIs(page, "#show-overlay-status", "");
      assert.deepEqual(posts.at(-1), {
        action: "config",
        payload: { patch: { overlayShown: true }, baseVersion: 2, note: "overlay on" },
      });
      for (const tab of ["live", "players", "rules", "characters", "chat"]) {
        await page.click("#tab-" + tab);
        await hidden(page, "#overlay-hidden-note", "no hidden note on " + tab + " when the overlay is shown");
      }
      await checkedIs(page, "#switch-overlayShown", true);
      await textHas(page, "#check-overlay [data-detail]", /^1 overlay is connected right now\.$/);
    });
  // 7q. Show overlay: the notice stands beside waiting for chat, paused duels and a paused channel; old servers stay clean.
  for (const s of sizes)
    await withPage(s, async (page) => {
      let cfg: Loose = { ...config, overlayShown: false };
      let version = 1;
      let overlays = 0;
      let chatStatus: Loose = disconnected;
      let channelState = "on";
      await stubAdmin(page, {
        who: owner,
        isOwner: true,
        access: ownerAccess,
        lb: board,
        snapshot: () => ({
          ...botSite,
          overlays,
          firstOverlayAt: overlays ? now : 0,
          chatStatus,
          config: cfg,
          configVersion: version,
          channelState,
        }),
      });
      await visit(page, "/admin/", "#app:not([hidden])");
      await waitText(page, "#summary-title", /^Waiting for chat$/);
      await visibleIs(page, "#open-chat-setup", true);
      await visibleIs(page, "#overlay-hidden-note", true, "the notice stands beside waiting for chat");
      await page.click("#tab-chat");
      assert.doesNotMatch(
        await text(page, "#check-overlay [data-detail]"),
        /Hidden on stream/,
        "no hidden suffix while no overlay is open",
      );
      cfg = { ...config, overlayShown: false, enabled: false };
      overlays = 1;
      chatStatus = chatOn({ source: "twitch", createdAt: now });
      version = 2;
      await page.reload();
      await page.waitForSelector("#app:not([hidden])");
      await waitText(page, "#summary-title", /^Duels are paused by a moderator$/);
      await visibleIs(page, "#overlay-hidden-note", true, "the notice stands beside paused duels");
      await textIs(page, "#toggle-duels", "Turn duels on");
      await page.click("#tab-chat");
      await textHas(page, "#check-overlay [data-detail]", /^1 overlay is connected right now\. Hidden on stream\.$/);
      await visibleIs(page, "#overlay-hidden-note", true, "the notice shows on Stream setup too");
      cfg = { ...config, overlayShown: false };
      channelState = "paused";
      version = 3;
      await page.reload();
      await page.waitForSelector("#paused-note:not([hidden])");
      await visibleIs(page, "#overlay-hidden-note", true, "the notice stands beside the paused channel note");
      await textHas(page, "#paused-note", /^PixFray is off on nesszerra/);
      cfg = { ...config };
      delete cfg.overlayShown;
      channelState = "on";
      version = 4;
      await page.reload();
      await page.waitForSelector("#app:not([hidden])");
      await hidden(page, "#overlay-hidden-note");
      await page.click("#tab-rules");
      const firstId = await page.evaluate(() => {
        const groups = [...document.querySelectorAll("#config-fields .config-group")];
        const group = groups.find((g) => g.querySelector("legend")?.textContent?.trim() === "Overlay");
        return group?.querySelector("input")?.id ?? "";
      });
      assert.equal(firstId, "", "the Rules tab has no Overlay group any more");
      await countIs(page, "#cfg-overlayShown", 0, "Show overlay is not a rule");
      assert.equal(
        await page.locator("#config-bar").evaluate((el) => el.classList.contains("dirty")),
        false,
        "an absent overlayShown leaves the save bar clean",
      );
      await disabledIs(page, "#config-save", true);
      await page.click("#tab-live");
      // the Control room reads an absent overlayShown as on, the way the overlay renders it
      await checkedIs(page, "#switch-overlayShown", true);
      await visibleIs(page, "#cr-hidden-cover", false, "no hidden cover while the overlay is shown");
    });
  // 7r. The Control room: its label, the desk above the fold at 1280x900, the phone order at 390, the live picture's
  //     lifecycle, and what the picture says when OBS isn't open, the arena is empty or the overlay is hidden.
  for (const s of sizes)
    await withPage(slow(9, s), async (page, context) => {
      let cfg: Loose = { ...config }; // Loose: the channel config, read and saved field by field
      let overlays = 0;
      let players: Loose[] = []; // Loose: the snapshot's player rows
      await stubAdmin(page, {
        lb: board,
        snapshot: () => ({
          ...botSite,
          chatStatus: chatOn({ source: "twitch", createdAt: now }),
          config: cfg,
          configVersion: 1,
          players,
          overlays,
          firstOverlayAt: overlays ? now : 0,
        }),
      });
      // The picture is the real overlay page in a frame. Here it answers nothing: these checks read the frame
      // element and the page around it, never its pixels.
      await context.route("**/overlay.html*", (r) =>
        r.fulfill({ contentType: "text/html", body: "<!doctype html><title>overlay</title>" }),
      );
      await visit(page, "/admin/", "#app:not([hidden])");
      await waitText(page, "#summary-title", /^Duels are live$/);
      // the first tab is the Control room, and it opens on it
      await textIs(page, "#tab-live", "Control room");
      await attrIs(page, "#tab-live", "aria-selected", "true", "the Control room is the open tab");
      await visibleIs(page, "#panel-live", true);
      if (s.name === "1280") {
        // nothing was scrolled: the picture and the main overlay controls are already on screen
        assert.equal(await page.evaluate(() => scrollY), 0, "the Control room opens at the top");
        const fold = page.viewportSize()!.height; // newPage sets a viewport
        const bottom = async (sel: string) => {
          const b = await box(page, sel);
          return b.y + b.height;
        };
        for (const sel of [
          "#cr-stage",
          ".cr-overlay",
          "#switch-overlayShown",
          "#cr-size-picks",
          "#switch-overlayBubbles",
          "#switch-overlayFx",
          "#switch-overlaySound",
          "#cr-announce",
        ])
          assert.ok((await bottom(sel)) <= fold, sel + " is above the 1280x900 fold");
        assert.ok(
          (await box(page, "#cr-stage")).width > (await box(page, ".cr-overlay")).width,
          "the picture is the wide half of the desk",
        );
      }
      if (s.name === "390") {
        // a phone reads: the picture, the Overlay box, the moderation buttons, then the lists
        const at = (sel: string) => page.locator(sel).evaluate((el) => el.getBoundingClientRect().top + scrollY); // each one is on the page
        const stage = await at("#cr-stage"),
          desk = await at(".cr-overlay"),
          mod = await at(".moderation"),
          list = await at("#duels");
        assert.ok(stage < desk && desk < mod && mod < list, `390 order: ${stage}, ${desk}, ${mod}, ${list}`);
      }
      // the Overlay box carries the short OBS link too, so nothing about the overlay needs another tab
      await valueHas(page, "#cr-obs-url", /\/o\/nesszerra$/, "the OBS link sits in the Overlay box");
      await countIs(page, "#cr-copy-link", 1, "beside its Copy link button");
      // the live picture: the preview link, silent by being a framed preview, and never a thing to click or tab into
      await countIs(page, "#cr-frame", 1, "the Control room mounts the picture");
      await attrIs(page, "#cr-frame", "tabindex", "-1", "the picture never takes keyboard focus");
      await attrHas(page, "#cr-frame", "title", /nesszerra/); // it says whose overlay the reader is looking at
      await attrHas(page, "#cr-frame", "src", /preview=1/); // a viewer connection, never counted as an OBS overlay
      assert.equal(
        await page.locator("#cr-frame").evaluate((el) => getComputedStyle(el).pointerEvents),
        "none",
        "the picture is a monitor, not a page to click through",
      );
      // leaving the tab, or going back behind the gate, takes the picture away so it holds no connection
      for (const away of ["rules", "chat"]) {
        await page.click("#tab-" + away);
        await countIs(page, "#cr-frame", 0, "the picture goes when the " + away + " tab opens");
      }
      await page.click("#tab-live");
      await countIs(page, "#cr-frame", 1, "the picture returns with the tab");
      await page.evaluate(() => {
        document.querySelector<HTMLElement>("#app")!.hidden = true; // the page has this element
      });
      await countIs(page, "#cr-frame", 0, "no picture while the page sits behind the gate");
      await page.evaluate(() => {
        document.querySelector<HTMLElement>("#app")!.hidden = false; // as above
      });
      await countIs(page, "#cr-frame", 1, "and it comes back past the gate");
      // no OBS overlay open: the caption says so under the picture and points at the setup step
      await textHas(page, "#cr-obs-status", /Not open in OBS/);
      await textIs(page, "#cr-obs-setup-link", "Open OBS setup");
      // an empty arena says fighters come from chat
      await visibleIs(page, "#cr-empty-note", true, "the picture says what stands on an empty stage");
      await textHas(page, "#cr-empty-note", /No fighters on stage yet\. Fighters appear when viewers chat\./);
      await hidden(page, "#cr-hidden-cover", "no cover while the overlay is shown");
      await clickSteady(page, "#cr-obs-setup-link");
      await visibleIs(page, "#panel-chat", true, "the caption opens Stream setup");
      assert.equal(new URL(page.url()).hash, "#chat/steps", "and the tab and section address follows");
      await visibleIs(page, "#check-overlay", true, "the OBS step is the one it opens");
      assert.equal(await page.evaluate(() => document.activeElement?.id), "check-overlay", "the step takes focus");
      // OBS open: the caption changes and stops offering the step
      overlays = 1;
      await page.reload();
      await page.waitForSelector("#app:not([hidden])");
      await page.click("#tab-live");
      await textHas(page, "#cr-obs-status", /OBS connected/);
      await countIs(page, "#cr-obs-setup-link", 0, "no setup link once OBS is open");
      // a fighter on stage retires the empty line
      players = [{ ...board[0], hp: 62, lastSeen: now, registered: true, respawnAt: 0 }];
      await page.reload();
      await page.waitForSelector("#app:not([hidden])");
      await page.click("#tab-live");
      await hidden(page, "#cr-empty-note", "the empty line goes once a fighter is on stage");
      // the overlay hidden on stream: the picture says so, and the Overlay box reads the same state
      cfg = { ...cfg, overlayShown: false };
      await page.reload();
      await page.waitForSelector("#app:not([hidden])");
      await page.click("#tab-live");
      await visibleIs(page, "#cr-hidden-cover", true, "the picture is covered when the overlay is hidden");
      await textHas(page, "#cr-hidden-cover", /Hidden on stream/);
      await hidden(page, "#cr-empty-note", "the cover speaks instead of the empty-stage line");
      await checkedIs(page, "#switch-overlayShown", false, "the Overlay box reads the hidden state");
      await shot(page, "admin-control-room-" + s.name);
    });
  // 7a. Chat commands: shown while the PixFray bot reads chat; add, edit, delete and set a counter.
  for (const s of sizes)
    await withPage(s, async (page) => {
      let data = {
        commands: [
          { name: "!nt", reply: "Nesszerra has tried $(count nt) times!" },
          { name: "!tablet", reply: "60Wx45H (CTL-472 700hz custom firmware)" },
        ],
        counters: [{ name: "nt", value: 1 }],
        max: 50,
      };
      const chatStatus = chatOn({ source: "twitch", checkedAt: now });
      const posts = await stubAdmin(page, {
        lb: board,
        post: (body, r) => {
          if (body.action === "saveCommand" && body.payload.name === "!fray")
            return json(r, { ok: false, reason: "command_name_taken", error: "command_name_taken" }, 400);
          if (body.action === "saveCommand")
            data = {
              ...data,
              commands: [
                ...data.commands.filter((c) => c.name !== body.payload.oldName && c.name !== body.payload.name),
                { name: body.payload.name, reply: body.payload.reply },
              ].sort((a, b) => a.name.localeCompare(b.name)),
            };
          if (body.action === "deleteCommand")
            data = { ...data, commands: data.commands.filter((c) => c.name !== body.payload.name) };
          if (body.action === "setCounter")
            data = {
              ...data,
              counters: data.counters.map((c) =>
                c.name === body.payload.name ? { ...c, value: body.payload.value } : c,
              ),
            };
          return json(r, { ok: true, botCommands: data });
        },
        snapshot: () => ({
          revision: 5,
          chatStatus,
          checkinTestAllowed: true,
          ...botSite,
          botCommands: data,
          botStatus: {
            heardAt: now - 60000,
            heard: "alice !fray",
            sentAt: now - 60000,
            sent: 41,
            failedAt: now - 30000,
            failed: 1,
            failedReason: "msg_duplicate",
            failedText: "the same line twice within 30 s (msg_duplicate)",
            heldAt: 0,
            heldReason: "",
            recent: 0,
            cap: 18,
          },
        }),
      });
      await page.goto(base + "/admin/");
      await page.click("#tab-chat");
      // the command form is its own section; the tab opens on Setup steps
      await openSection(page, "chat", "commands");
      await page.waitForSelector("#bot-commands:not([hidden])");
      // a bot site: the bot step is the chat step, Done while the bot reads chat
      await textIs(page, "#check-bot [data-badge]", "Done");
      await textIs(page, "#check-title", "Stream setup is done");
      // the bot's health: a drop newer than the last sent reply is a warning
      await textHas(
        page,
        "#bot-health",
        /^Bot: last command \d+ (s|min) ago \(alice !fray\), last reply sent \d+ (s|min) ago\. 41 sent, 1 dropped\. The last reply was dropped \d+ (s|min) ago: the same line twice within 30 s \(msg_duplicate\)\. Type !fray debug/,
      );
      // add (a PixFray name is refused with a reason), edit with a rename, set a counter, delete
      await page.fill("#command-name", "fray");
      await page.fill("#command-reply", "x");
      await page.click("#command-save");
      await waitText(page, "#command-status", /PixFray already uses that name/);
      await page.fill("#command-name", "Sens");
      await page.fill("#command-reply", "0.14 3600dpi");
      await page.click("#command-save");
      await waitText(page, "#command-status", /Added !sens/);
      assert.deepEqual(posts.at(-1), { action: "saveCommand", payload: { name: "!sens", reply: "0.14 3600dpi" } });
      await valueIs(page, "#command-name", "");
      await page.click('[data-edit="!tablet"]');
      await textIs(page, "#command-save", "Save changes");
      await page.fill("#command-name", "!pad");
      await page.click("#command-save");
      await waitText(page, "#command-status", /Saved !pad/);
      assert.deepEqual(posts.at(-1), {
        action: "saveCommand",
        payload: { name: "!pad", reply: "60Wx45H (CTL-472 700hz custom firmware)", oldName: "!tablet" },
      });
      assert.deepEqual(await page.locator("#bot-commands-table tbody td:first-child").allTextContents(), [
        "!nt",
        "!pad",
        "!sens",
      ]);
      await page.fill('[data-counter="nt"]', "20");
      await page.click('[data-save-counter="nt"]');
      await waitText(page, "#counter-status", /Counter nt is 20 now/);
      assert.deepEqual(posts.at(-1), { action: "setCounter", payload: { name: "nt", value: 20 } });
      for (const id of ["#bot-commands-table", "#bot-counters-table"])
        assert.ok(await fitsWrap(page, id), id + " does not scroll sideways at " + s.name);
      await shot(page, "admin-bot-commands-" + s.name, "#bot-commands");
      page.once("dialog", (d) => d.accept());
      await page.click('[data-delete="!sens"]');
      await waitText(page, "#command-status", /Deleted !sens/);
      assert.deepEqual(posts.at(-1), { action: "deleteCommand", payload: { name: "!sens" } });
    });
  // Step 4 "Let your moderators help" reads differently for the broadcaster, the site owner on another channel, and a moderator.
  {
    const reconnect = "/auth/login?channel=newstreamer&connect=mods";
    const roles = {
      owner: { channel: "miolafff", who: owner, access: ownerAccess },
      broadcaster: { channel: "newstreamer", who: newstreamer, access: broadcasterAccess },
      moderator: { channel: "miolafff", who: mod, access: modAccess },
    };
    const states = {
      "not connected": { extra: { modsReady: false }, badge: "Optional" },
      connected: { extra: { modsReady: true }, badge: "Done" },
      expired: { extra: { modsReady: false, modsLapsed: true }, badge: "Expired" },
    };
    // [who, mod access state, the step's text, its link if any]; the moderator's case also has duels paused
    const cases: [keyof typeof roles, keyof typeof states, string, string?][] = [
      [
        "owner",
        "not connected",
        "Mod access isn't connected. miolafff has to connect it from their own Stream setup page.",
      ],
      ["owner", "connected", "Your Twitch moderators can sign in."],
      ["owner", "expired", "Mod access expired. miolafff has to reconnect it from their own Stream setup page."],
      [
        "broadcaster",
        "not connected",
        "Your Twitch moderators can't sign in yet. PixFray needs permission to read your moderator list. Connect mod access",
        "Connect mod access",
      ],
      [
        "broadcaster",
        "expired",
        "Mod access expired, so your Twitch moderators can't sign in until you reconnect it. Reconnect mod access",
        "Reconnect mod access",
      ],
      ["moderator", "not connected", "Mod access isn't connected. Ask miolafff to connect it."],
    ];
    for (const [role, state, want, link] of cases)
      for (const s of sizes)
        await withPage(s, async (page) => {
          const { channel: ch, who, access } = roles[role],
            name = role + ", " + state,
            paused = role === "moderator";
          await stubAdmin(page, {
            channel: ch,
            who,
            isOwner: role === "owner",
            access,
            snapshot: () => ({
              config: { ...config, enabled: !paused },
              overlays: 0,
              channelState: "on",
              ...states[state].extra,
            }),
          });
          await visit(page, "/admin/?channel=" + ch + "#chat", "#app:not([hidden])");
          await waitText(page, "#check-mods [data-detail]", /[\s\S]/);
          const detail = (await text(page, "#check-mods [data-detail]")).trim();
          assert.equal(detail, want, name + " " + s.name);
          await textIs(page, "#check-mods [data-badge]", states[state].badge, name + " badge");
          if (link) {
            await textIs(page, "#check-mods a", link);
            await attrIs(page, "#check-mods a", "href", reconnect);
          } else await countIs(page, "#check-mods a", 0, name + ": no connect link for this viewer");
          if (paused) {
            await page.click("#tab-live");
            await textHas(page, "#stats", /Duels\s*Paused\s*commands ignored/);
          }
          if (s.name === "1280" && role === "owner" && state === "not connected")
            await page.locator("#check-mods").screenshot({ path: shots + "/admin-step4-owner-1280.png" });
        });
  }
  // 7c. The bot step for a signed-up channel: the broadcaster gets Add the PixFray bot (the one primary button while it's
  // next), coming back with bot=allowed only highlights Connect chat (nothing posts until it's pressed), and a mod is
  // told to ask the broadcaster.
  {
    const ch = "newstreamer";
    // [case, who, access, extra address query]
    const cases: [string, object, object, string][] = [
      ["broadcaster", newstreamer, broadcasterAccess, ""],
      ["broadcaster back with bot=allowed", newstreamer, broadcasterAccess, "&bot=allowed"],
      ["moderator", mod, modAccess, ""],
    ];
    for (const [name, who, access, query] of cases)
      for (const s of sizes)
        await withPage(s, async (page) => {
          let chatStatus: object = disconnected;
          const posts = await stubAdmin(page, {
            channel: ch,
            who,
            access,
            snapshot: () => ({
              chatStatus,
              channelState: "on",
              ...botSite,
            }),
            post: (_body, r) => {
              chatStatus = chatOn({ source: "twitch", createdAt: now });
              return json(r, { ok: true, chatStatus });
            },
          });
          await visit(page, "/admin/?channel=" + ch + query + "#chat", "#app:not([hidden])");
          await waitText(page, "#check-bot [data-detail]", /[\s\S]/);
          // Chat connection is its own section; the bot=allowed landing opens it itself, so only the other cases move.
          if (!query) await openSection(page, "chat", "chat");
          await visibleIs(page, "#chat-box", true, name + ": the chat connection shows on a signed-up channel");
          if (!query) await openSection(page, "chat", "steps"); // back to Setup steps, where the bot buttons sit
          if (query) {
            // the address only points at Connect chat: nothing is posted until the broadcaster presses it
            await waitText(page, "#bot-status", /bot is allowed.*Press Connect chat/);
            assert.deepEqual(posts, [], "bot=allowed posts nothing by itself");
            assert.equal(new URL(page.url()).searchParams.get("bot"), null, "the flag leaves the address");
            assert.equal(
              await page.evaluate(() => document.activeElement?.id),
              "connect-chat",
              "Connect chat has focus",
            );
            await page.click("#connect-chat");
            await waitText(page, "#check-bot [data-badge]", /^Done$/);
            assert.deepEqual(posts, [{ action: "connectChat" }], "pressing Connect chat connects once");
            await textHas(page, "#chat-status", /Chat connected/);
            await textIs(page, "#check-title", "Stream setup: 2 of 3 steps done");
          } else if (access === broadcasterAccess) {
            await textIs(page, "#check-bot [data-badge]", "To do");
            await textIs(page, "#check-title", "Stream setup: 1 of 3 steps done");
            await attrIs(page, "#bot-actions a", "href", "/auth/login?channel=newstreamer&connect=bot");
            await shot(page, "admin-bot-step-" + s.name, "#check-bot");
          } else {
            await textHas(
              page,
              "#check-bot [data-detail]",
              /^Ask newstreamer to open this page and click Add the PixFray bot, or to type \/mod pixfray/,
            );
            await page.click("#bot-actions button");
            await waitText(page, "#check-bot [data-badge]", /^Done$/);
            assert.deepEqual(posts, [{ action: "connectChat" }]);
          }
        });
  }
  // 7e. The bot's join result from the Twitch sign-in: bot=joined shows the chat state, and the flag leaves the address.
  // Joined: the bot step folds with "It joined when you signed in." and the overlay step opens. Not joined yet: the bot step stays open.
  for (const s of sizes)
    for (const connected of [true, false])
      await withPage(s, async (page) => {
        const chatStatus: object = connected ? chatOn({ source: "twitch", createdAt: now }) : disconnected;
        await stubAdmin(page, {
          channel: "newstreamer",
          who: newstreamer,
          access: broadcasterAccess,
          snapshot: () => ({ chatStatus, channelState: "on", ...botSite, overlays: 0 }),
        });
        await visit(page, "/admin/?channel=newstreamer&bot=joined#chat", "#app:not([hidden])");
        if (connected) {
          await textIs(page, "#check-bot [data-detail]", "It joined when you signed in.");
          await textIs(page, "#live", "Waiting for OBS");
          assert.ok(await page.evaluate(() => document.querySelector("#check-bot")?.classList.contains("fold")));
          assert.ok(!(await page.evaluate(() => document.querySelector("#check-overlay")?.classList.contains("fold"))));
          await visibleIs(page, "#obs-drag", true);
          await textHas(page, "#setup-account", /^\s*Setting up newstreamer\. Not the account you stream on\?/);
          await attrIs(page, "#setup-account a", "href", "/start/?switch=1");
          await shot(page, "admin-setup-account-" + s.name, "#setup-check");
        } else {
          await textIs(page, "#bot-status", "Twitch is checking the connection; this updates when it's done.");
          assert.ok(!(await page.evaluate(() => document.querySelector("#check-bot")?.classList.contains("fold"))));
        }
        assert.equal(new URL(page.url()).searchParams.get("bot"), null, "the flag leaves the address");
      });
  // 7f. The step titles line up at the same left edge whether a step is folded or open (1280 and 390).
  for (const s of sizes)
    await withPage(s, async (page) => {
      await stubAdmin(page, {
        channel: "newstreamer",
        who: newstreamer,
        access: broadcasterAccess,
        snapshot: () => ({ chatStatus: chatOn({ source: "twitch", createdAt: now }), channelState: "on", ...botSite }),
      });
      await visit(page, "/admin/?channel=newstreamer&bot=joined#chat", "#app:not([hidden])");
      const lefts = await page.evaluate(() =>
        ["#check-bot", "#check-overlay", "#check-fray", "#check-mods"].map(
          (id) => document.querySelector(id + " h3")?.getBoundingClientRect().left ?? -1,
        ),
      );
      assert.ok(Math.max(...lefts) - Math.min(...lefts) < 1, s.name + ": step titles differ by " + lefts.join(", "));
    });
  // 7g. Typed values survive the 10 second refresh (3 s while the overlay step waits): the focused field keeps its text and focus.
  await withPage(slow(11, sizes[0]), async (page) => {
    await stubAdmin(page, {
      channel: "miolafff",
      who: owner,
      isOwner: true,
      access: ownerAccess,
      snapshot: () => ({
        config,
        overlays: 0,
        chatStatus: chatOn({ source: "twitch", createdAt: now }),
        channelState: "on",
      }),
    });
    await visit(page, "/admin/?channel=miolafff#live", "#app:not([hidden])");
    // the field sits in a closed More on the Control room: open it the way a person would
    await page.click("#overlay-more > summary");
    await page.fill("#cap", "45");
    await page.focus("#cap");
    await page.waitForTimeout(11000);
    await valueIs(page, "#cap", "45");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "cap");
  });
  // 7d. Channel point rewards on a signed-up channel: the broadcaster allows them first, then adds and deletes rewards
  // (five at most); a moderator reads the rewards and redemptions without controls.
  {
    const ch = "newstreamer",
      login = "/auth/login?channel=newstreamer&connect=points";
    // [case, who, access, rewards allowed]
    const cases: [string, object, object, boolean][] = [
      ["broadcaster, not allowed yet", newstreamer, broadcasterAccess, false],
      ["broadcaster, allowed", newstreamer, broadcasterAccess, true],
      ["moderator", mod, modAccess, true],
      ["site owner, not allowed yet", owner, ownerAccess, false],
    ];
    for (const [name, who, access, ready] of cases)
      for (const s of sizes)
        await withPage(s, async (page) => {
          const limits = { titleMax: 45, costMax: 1000000, dollarsMax: 10000, maxRewards: 5 };
          let rewards = [
            {
              rewardId: "rw1",
              title: "PixFray $100",
              cost: 500,
              dollars: 100,
              status: "enabled",
              createdAt: now - 3600000,
            },
          ];
          const redemptions = [
            {
              id: "rd2",
              at: now - 60000,
              rewardId: "rw1",
              user: "alice",
              outcome: "granted",
              dollars: 100,
              marked: 200,
            },
            {
              id: "rd1",
              at: now - 120000,
              rewardId: "gone",
              user: "bob",
              outcome: "refunded",
              dollars: 0,
              marked: 401,
            },
          ];
          const posts = await stubAdmin(page, {
            channel: ch,
            who,
            access,
            snapshot: () => ({
              chatStatus: chatOn({ source: "twitch", createdAt: now }),
              channelState: "on",
              ...botSite,
              points: { rewards, redemptions, limits },
              pointsLogin: login,
              pointsReady: ready,
            }),
            post: (body, r) => {
              if (body.action === "createPointReward" && body.payload.title === "Taken")
                return json(
                  r,
                  { ok: false, reason: "points_rejected", error: "Twitch refused the reward: duplicate" },
                  400,
                );
              if (body.action === "createPointReward")
                rewards = [
                  ...rewards,
                  { rewardId: "rw" + (rewards.length + 2), status: "enabled", createdAt: now, ...body.payload },
                ];
              if (body.action === "deletePointReward")
                rewards = rewards.filter((x) => x.rewardId !== body.payload.rewardId);
              return json(r, { ok: true, rewards, redemptions, limits });
            },
          });
          await visit(page, "/admin/?channel=" + ch + "#chat/rewards", "#points:not([hidden])");
          assert.deepEqual(await page.locator("#points-table tbody tr").first().locator("td").allTextContents(), [
            "PixFray $100",
            "500",
            "$100",
            name === "moderator" ? "" : "Delete",
          ]);
          assert.deepEqual(
            await page.locator("#points-redemptions tbody td:nth-child(4)").allTextContents(),
            [
              "Style dollars added",
              "No saved fighter, points refunded. Twitch's request queue wasn't updated, so check it there",
            ],
            name + ": outcomes, and a refund Twitch refused",
          );
          await textIs(page, "#points-redemptions tbody td:nth-child(3) >> nth=1", "A deleted reward");
          if (name === "moderator") {
            await hidden(page, "#points-form");
            await hidden(page, "#points-connect");
          } else if (name === "site owner, not allowed yet") {
            await hidden(page, "#points-connect", "Twitch takes only the broadcaster's account");
            await hidden(page, "#points-form");
          } else if (!ready) {
            await hidden(page, "#points-form", "no form before the permission");
            await attrIs(page, "#points-login", "href", login);
          } else {
            await hidden(page, "#points-connect");
            await page.click("#points-add");
            await textIs(page, "#points-status", "Name the reward with 1 to 45 characters.", "checked before sending");
            await page.fill("#points-title-input", "Taken");
            await page.fill("#points-cost", "100");
            await page.fill("#points-dollars", "10");
            await page.click("#points-add");
            await waitText(page, "#points-status", /duplicate/);
            for (const n of [2, 3, 4, 5]) {
              await page.fill("#points-title-input", "Reward " + n);
              await page.fill("#points-cost", String(n * 100));
              await page.fill("#points-dollars", String(n * 10));
              await page.click("#points-add");
              await waitText(page, "#points-status", new RegExp("^Added Reward " + n));
            }
            assert.deepEqual(posts.at(-1), {
              action: "createPointReward",
              payload: { title: "Reward 5", cost: 500, dollars: 50 },
            });
            await countIs(page, "#points-table tbody tr", 5);
            await disabledIs(page, "#points-add", true, "five rewards is the limit");
            await textIs(page, "#points-note", "5 of 5 rewards. Delete one to add another.");
            for (const t of ["#points-table", "#points-redemptions"])
              assert.ok(await fitsWrap(page, t), t + " fits without sideways scrolling at " + s.name);
            await shot(page, "admin-points-" + s.name, "#points");
            page.once("dialog", (d) => d.accept());
            await page.click('[data-reward="rw1"]');
            await waitText(page, "#points-status", /^Deleted PixFray \$100\.$/);
            assert.deepEqual(posts.at(-1), { action: "deletePointReward", payload: { rewardId: "rw1" } });
            await disabledIs(page, "#points-add", false, "room for one more");
          }
        });
  }
  // 8. /: open sign-up, and each reason Twitch sign-in can send someone back on the onboarding screen, at 1280/390.
  for (const s of sizes)
    await withPage(slow(25, s), async (page) => {
      await steadyFrames(page);
      await page.goto(base + "/");
      await attrIs(page, "#signup-actions a.btn-primary", "href", "/auth/login?signup=1");
      await attrIs(
        page,
        "#ready-actions a.btn-primary",
        "href",
        "/auth/login?signup=1",
        "the last scene repeats the sign-in",
      );
      await hidden(page, "#signup-problem");
      // the arena is drawn behind the first scene, and the sign-in and the channel box share the first screen
      await sceneIs(page, "live");
      const form = await box(page, "#try-form");
      assert.ok(form.y + form.height <= s.height, "the channel box is in the first screen");
      assert.ok((await box(page, "#signup-actions a")).y < form.y, "the sign-in comes first");
      assert.equal(await page.locator(".beat.on").count(), 1, "one scene's copy at a time");
      // a pasted link becomes the channel's name, over the fighter
      await page.fill("#try-channel", "https://www.twitch.tv/NightOwl?x=1");
      await page.press("#try-channel", "Enter");
      assert.equal(await page.inputValue("#try-channel"), "NightOwl");
      await waitText(page, "#ring-tags .tag.lead span", /^NightOwl$/);
      await shot(page, "start-valid-" + s.name);
      // the longest name still fits
      await page.fill("#try-channel", "W".repeat(25));
      await page.press("#try-channel", "Enter");
      await waitText(page, "#ring-tags .tag.lead span", /^W{25}$/);
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        "a 25-letter name makes no sideways scroll at " + s.name,
      );
      // the scroll picks the scene, the keyboard brings a scene in too, and Again keeps the page where it is
      await scrollToScene(page, 2);
      await waitText(page, ".beat.on h2", /^A chest drops, chat grabs$/);
      // Playwright scrolls the page itself to click a button that is still fading in
      await page.waitForFunction(() => {
        const copy = document.querySelector(".beat.on");
        return copy && getComputedStyle(copy).opacity === "1" && !copy.getAnimations().length;
      });
      if (s.width > 760) {
        // the crowd's name tags stay clear of the copy beside them
        const tags = () =>
          page.evaluate(() => {
            const copy = document.querySelector(".beat.on h2")!.getBoundingClientRect(); // the wait above found it
            return [...document.querySelectorAll<HTMLElement>("#ring-tags .tag")]
              .filter((t) => t.style.opacity === "1")
              .map((t) => t.getBoundingClientRect().right < copy.left);
          });
        await page.waitForFunction(
          () =>
            [...document.querySelectorAll<HTMLElement>("#ring-tags .tag")].filter((t) => t.style.opacity === "1")
              .length > 2,
        );
        assert.ok((await tags()).every(Boolean), "no name tag touches the copy");
      }
      const at = await page.evaluate(() => scrollY);
      await page.click(".beat.on [data-again]");
      assert.equal(await page.evaluate(() => scrollY), at);
      await page.focus("#ready-actions a");
      await waitText(page, ".beat.on h2", /^Your chat versus your chat$/);
      await sceneIs(page, "live");
      // back from Twitch after cancelling the permission: offer setup without mod access, and drop ?error from the URL
      await visit(page, "/start/?error=denied", "#signup-problem:not([hidden])");
      await textHas(page, "#signup-problem", /cancelled the Twitch permission/);
      const problem = await box(page, "#signup-problem"),
        actions = await box(page, "#signup-actions");
      assert.ok(problem.y >= 56, "the problem starts under the header");
      assert.ok(actions.y + actions.height <= s.height, "both ways on are in the first screen");
      await countIs(page, "#try-form", 0, "a problem takes the place of the channel box");
      await countIs(page, '.onboard-bar a[href="/"]', 2, "the onboarding screen keeps both ways home");
      await visibleIs(page, '.onboard-bar a.onboard-home[href="/"]', true, "the way home is visible");
      await countIs(
        page,
        ".topbar, footer, #video, #setup, #permissions, .beat, #try-form, a.btn.watch-btn[data-pick]",
        0,
        "no home chrome, video, setup, permissions or footer on the onboarding screen",
      );
      assert.deepEqual(await hrefs(page, "#signup-actions a"), ["/auth/login?signup=1", "/auth/login?signup=1&mods=0"]);
      assert.equal(new URL(page.url()).search, "");
      if (s.name === "390") await page.locator("#signup").screenshot({ path: shots + "/start-denied-390.png" });
      for (const [error, re] of [
        ["full", /PixFray is full right now/],
        ["failed", /sign-in didn't finish/],
        ["expired", /ran out or was already used/],
      ] as const) {
        await visit(page, "/start/?error=" + error, "#signup-problem:not([hidden])");
        await textHas(page, "#signup-problem", re);
        await countIs(page, "#try-form", 0, "a problem takes the place of the channel box");
        await visibleIs(page, '.onboard-bar a.onboard-home[href="/"]', true, "the onboarding screen keeps a way home");
      }
      await page.goto(base + "/start/?invite=" + "ab".repeat(16));
      const invited = new URL(page.url());
      assert.equal(invited.pathname, "/", "an old invite link lands on the home page");
      assert.equal(invited.search, "?invite=" + "ab".repeat(16), "the invite query is kept");
      await page.waitForSelector("#try-form");
      await hidden(page, "#signup-problem", "an old invite link opens the plain sign-up");
    });

  // 8a. / with reduced motion: each scene is one picture, and only a press of a button changes it.
  await withPage(slow(20, sizes[0]), async (page) => {
    await steadyFrames(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(base + "/");
    await sceneIs(page, "live");
    const tags = () => page.locator("#ring-tags").innerHTML();
    const before = await tags();
    await page.waitForTimeout(1500);
    assert.equal(await tags(), before, "nothing moves by itself");
    // a new size draws the same moment again: back at the first size, every label is where it was
    const size = page.viewportSize()!; // set by withPage
    for (let i = 0; i < 5; i++) {
      await page.setViewportSize({ width: size.width - 40, height: size.height });
      await settles(async () => assert.notEqual(await tags(), before));
      await page.setViewportSize(size);
      await page.waitForTimeout(150);
    }
    await settles(async () => assert.equal(await tags(), before, "a resize and back moves nothing"));
    await page.fill("#try-channel", "nightowl");
    await page.press("#try-channel", "Enter");
    await waitText(page, "#ring-tags .tag.lead span", /^nightowl$/);
    // the channel question shows that channel's fighter
    await page.route("**/auth/confirm*", (r) =>
      json(r, {
        user: { id: "55", login: "nightowl", displayName: "NightOwl" },
        known: false,
        termsNeeded: false,
      }),
    );
    await visit(page, "/start/?confirm=1", "#signup-actions button");
    await waitText(page, "#ring-tags .tag.lead span", /^NightOwl$/);
  });

  // 8a1. / in a browser without a graphics card: pictures at once, and nothing 3D is downloaded for them.
  await withPage(slow(8, sizes[0]), async (page) => {
    const asked: string[] = [];
    page.on("request", (r) => /start-scene/.test(r.url()) && asked.push(r.url()));
    await drawnBy(page, "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)");
    await page.goto(base + "/");
    await sceneIs(page, "still");
    await page.waitForLoadState("load");
    assert.deepEqual(asked, [], "no 3D download");
    await steadyFrames(page);
    await page.reload();
    await sceneIs(page, "live");
    assert.ok(asked.length, "with a card it is downloaded");
  });

  // 8a2. / without the arena, at 1280/390: pictures behind the same copy, no buttons that do nothing, and sign-in
  // works. First the art can't load; then the graphics card drops the arena halfway.
  for (const s of sizes)
    await withPage(slow(7, s), async (page) => {
      await steadyFrames(page);
      const stills = async () => {
        await sceneIs(page, "still");
        await hidden(page, "#try-form", "no fight to start");
        assert.equal(await page.locator("[data-again]:visible").count(), 0, "nothing to play again");
        const pictures = await page
          .locator(".beat")
          .evaluateAll((all) => all.map((b) => /start-\w+-\d/.exec(getComputedStyle(b).backgroundImage)?.[0]));
        const kind = s.name === "390" ? "tall" : "wide";
        assert.deepEqual(
          pictures,
          [0, 1, 2, 3, 4].map((i) => "start-" + kind + "-" + i),
        );
        await page.waitForSelector("#signup-actions .btn-primary");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      };
      await page.route("**/assets/idle/*", (r) => r.fulfill({ contentType: "image/png", body: "no picture" }));
      await page.goto(base + "/");
      await stills();
      await shot(page, "start-still-" + s.name);
      await page.unroute("**/assets/idle/*");
      await page.reload();
      await sceneIs(page, "live");
      await scrollToScene(page, 3);
      await waitText(page, ".beat.on h2", /^A raid fills the floor$/);
      await page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>("#ring-scene");
        canvas?.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
      });
      await stills();
      await waitText(page, ".beat.on h2", /^A raid fills the floor$/); // the visitor stays at the scene they read
    });

  // 8b. /start after Twitch: the channel question. Yes finishes and opens setup, Use another account forgets it first,
  // and a changed account is asked about again.
  for (const s of sizes)
    await withPage(slow(18, s), async (page) => {
      const posts: string[] = [];
      let user: object | null = { id: "55", login: "nightowl", displayName: "NightOwl" },
        known = false,
        waitingFails = false,
        answer: { status: number; body: object } = { status: 409, body: { error: "changed" } };
      await page.route("**/auth/confirm*", (r) => {
        if (r.request().method() === "GET")
          return waitingFails ? json(r, { error: "Try again" }, 503) : json(r, { user, known, termsNeeded: false });
        const query = new URL(r.request().url()).search;
        posts.push(query);
        return query === "?cancel=1" ? json(r, { forgotten: true }) : json(r, answer.body, answer.status);
      });
      const card = "#signup";
      const homeLinks = async () => {
        await visibleIs(page, '.onboard-bar a.brand[href="/"]', true, "the brand goes straight home");
        await visibleIs(page, '.onboard-bar a.onboard-home[href="/"]', true, "Back to home is visible");
      };
      await visit(page, "/start/?confirm=1", "#signup-actions button");
      await textIs(page, "#signup-title", "Set up PixFray on NightOwl?");
      await homeLinks();
      // a reload keeps the question until it is answered
      await page.reload();
      await waitText(page, "#signup-title", /^Set up PixFray on NightOwl\?$/);
      await homeLinks();
      await countIs(page, "#ready", 0, "the home closing band is not on the onboarding screen");
      assert.deepEqual(await page.locator("#signup-actions button").allTextContents(), [
        "Yes, set it up",
        "Use another account",
      ]);
      await page.locator(card).screenshot({ path: shots + "/start-confirm-" + s.name + ".png" });
      await page.click("#signup-actions .btn-primary");
      await waitText(page, "#signup-problem", /Another account signed in since/);
      await page.click("#signup-actions button:not(.btn-primary)");
      await waitText(page, "#signup-title", /^Switch your Twitch account$/);
      await textHas(page, "#signup-text", /^Nothing was set up on NightOwl\./);
      await homeLinks();
      assert.equal(new URL(page.url()).search, "", "answered: a reload no longer asks");
      assert.deepEqual(await hrefs(page, "#signup-actions a"), ["https://www.twitch.tv/", "/auth/login?signup=1"]);
      await page.locator(card).screenshot({ path: shots + "/start-switch-" + s.name + ".png" });
      assert.deepEqual(posts, ["?user=55", "?cancel=1"]);
      // a yes that failed on the server may have turned the channel on: the page no longer says nothing was set up
      answer = { status: 503, body: { error: "Try again" } };
      await visit(page, "/start/?confirm=1", "#signup-actions button");
      await page.click("#signup-actions .btn-primary");
      await page.waitForSelector("#signup-problem:not([hidden])");
      await page.click("#signup-actions button:not(.btn-primary)");
      await waitText(page, "#signup-title", /^Switch your Twitch account$/);
      await textHas(page, "#signup-text", /^On Twitch, log out/);
      await homeLinks();
      // the question can't be read (a page restored with Back may already be set up): no claim either way
      waitingFails = true;
      await visit(page, "/start/?confirm=1", "#signup-problem:not([hidden])");
      await textIs(page, "#signup-title", "Couldn't check your Twitch account");
      await textIs(page, "#signup-text", "Try again in a moment.");
      await homeLinks();
      waitingFails = false;
      await page.reload();
      await waitText(page, "#signup-title", /^Set up PixFray on NightOwl\?$/);
      await homeLinks();
      // a channel already on PixFray, then the yes that goes through
      known = true;
      answer = { status: 200, body: { to: "/start/?error=full" } };
      await visit(page, "/start/?confirm=1", "#signup-actions button");
      await textIs(page, "#signup-title", "Open Stream setup for NightOwl?");
      await homeLinks();
      await page.click("#signup-actions .btn-primary");
      await waitText(page, "#signup-problem", /PixFray is full right now/); // the page went where the server said
      await homeLinks();
      // nothing waiting any more
      user = null;
      await visit(page, "/start/?confirm=1", "#signup-problem:not([hidden])");
      await textHas(page, "#signup-problem", /ran out or was already used/);
      await homeLinks();
      // Stream setup's Switch account
      await visit(page, "/start/?switch=1", "#signup-actions a");
      await textHas(page, "#signup-text", /^On Twitch, log out, then log in/);
      await homeLinks();
    });

  // 8c. /start?confirm=1 terms pact by mouse: the bot asks, three answers light three torches, a short tap on the seal
  // agrees to nothing, and holding it sends the yes with the terms version and opens the server's page.
  await withPage(slow(12, sizes[0]), async (page) => {
    const posts = await stubPact(page);
    await visit(page, "/start/?confirm=1", "#pact-next");
    await page.waitForFunction(() => {
      const c = document.documentElement.classList;
      return c.contains("is-pact") && c.contains("is-asking");
    });
    await countIs(page, ".pact", 1, "one pact panel");
    await textHas(page, ".pact-log", /Ready to open NightOwl's arena\. Is this the channel you stream on\?/);
    await textIs(page, "#pact-next", "Yes, that's my channel");
    await countIs(page, ".pact-torch", 3, "three torches");
    assert.deepEqual(await pactTorches(page), ["false", "false", "false"], "torches start unlit");
    const lightIs = (want: string, msg?: string) => attrIs(page, "html", "data-light", want, msg);
    const torchUi = async (lit: number, msg: string) => {
      await attrIs(page, ".pact-torches", "aria-label", `Arena torches: ${lit} of 3 lit`, msg);
      const statuses = await page.locator(".pact-torch .sr-only").allTextContents();
      assert.deepEqual(
        statuses,
        [0, 1, 2].map((i) => (i < lit ? ", lit" : ", not lit")),
        msg + ": torch screen-reader text",
      );
    };
    await lightIs("0", "the arena starts dark");
    await torchUi(0, "start");
    await visibleIs(
      page,
      ".pact-foot button:not(.btn-primary):not(.pact-seal)",
      true,
      "Use another account is offered",
    );
    await page.click("#pact-next");
    await waitText(
      page,
      ".pact-log",
      /I'll join your chat and answer commands\. I don't keep messages, except what people send with !feedback\./,
    );
    await textIs(page, "#pact-next", "Got it");
    assert.deepEqual(await pactTorches(page), ["false", "false", "false"], "the first answer lights no torch");
    await lightIs("0", "the first answer keeps the arena dark");
    await torchUi(0, "after the first answer");
    await page.click("#pact-next");
    await waitText(page, ".pact-log", /You stay in charge\. Pause duels or turn PixFray off at any time\./);
    await textIs(page, "#pact-next", "Sounds good");
    assert.deepEqual(await pactTorches(page), ["true", "false", "false"], "the Chat torch is lit");
    await lightIs("1", "the Chat torch brightens the arena to level 1");
    await torchUi(1, "after the Chat torch");
    await page.click("#pact-next");
    await waitText(
      page,
      ".pact-log",
      /One rule: keep it clean\. No hateful or stolen art, and Twitch's rules still count\./,
    );
    await textIs(page, "#pact-next", "Deal");
    assert.deepEqual(await pactTorches(page), ["true", "true", "false"], "the Control torch is lit");
    await lightIs("2", "the Control torch brightens the arena to level 2");
    await torchUi(2, "after the Control torch");
    await page.click("#pact-next");
    await page.waitForSelector("#pact-seal");
    await waitText(page, ".pact-log", /All three torches are lit\. Hold the seal to open your arena\./);
    assert.deepEqual(await pactTorches(page), ["true", "true", "true"], "the Clean torch is lit");
    await lightIs("3", "the Clean torch brightens the arena to level 3");
    await torchUi(3, "after the Clean torch");
    await countIs(page, "#pact-next", 0, "the next button is replaced by the seal");
    await textIs(page, "#pact-seal-title", "Hold to seal");
    await textHas(page, ".pact-legal", /Sealing means you agree to the Terms and have read the Privacy page\./);
    assert.deepEqual(
      await page
        .locator(".pact-legal a")
        .evaluateAll((all) =>
          all.map((a) => [a.getAttribute("href"), a.getAttribute("target"), a.getAttribute("rel")]),
        ),
      [
        ["/terms/", "_blank", "noopener"],
        ["/privacy/", "_blank", "noopener"],
      ],
    );
    assert.equal(await page.locator("#pact-seal").evaluate((el) => el.tagName), "BUTTON", "the seal is a real button");
    await visibleIs(
      page,
      ".pact-foot button:not(.btn-primary):not(.pact-seal)",
      true,
      "Use another account stays in Step 4",
    );
    // A short tap does not agree.
    const sealBox = await box(page, "#pact-seal");
    await page.mouse.move(sealBox.x + sealBox.width / 2, sealBox.y + sealBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(120);
    await page.mouse.up();
    await textIs(page, "#pact-seal-status", "Keep holding the seal to agree.");
    assert.equal(posts.length, 0, "a short tap sends nothing");
    await visibleIs(page, "#pact-seal", true);
    // Holding the seal stamps and sends the yes with the current terms version.
    const request = page.waitForRequest((r) => r.method() === "POST" && r.url().includes("/auth/confirm"));
    const heldBox = await box(page, "#pact-seal");
    await page.mouse.move(heldBox.x + heldBox.width / 2, heldBox.y + heldBox.height / 2);
    await page.mouse.down();
    const sent = await request;
    await lightIs("4", "the seal lights the whole arena");
    await page.mouse.up().catch(() => undefined);
    assert.equal(new URL(sent.url()).search, "?user=55&terms=" + TERMS_VERSION);
    assert.equal(posts.length, 1, "one POST for the seal");
    await page.waitForURL(/\/start\/\?error=full/);
  });

  // 8d. The same pact by keyboard: Enter and Space move the four steps, focus stays on the button and moves to the
  // seal, and one Enter on the seal stamps immediately without a hold.
  await withPage(slow(12, sizes[0]), async (page) => {
    const posts = await stubPact(page);
    await visit(page, "/start/?confirm=1", "#pact-next");
    await textIs(page, "#pact-next", "Yes, that's my channel");
    await page.focus("#pact-next");
    const steps = [
      ["Enter", "Got it"],
      ["Space", "Sounds good"],
      ["Enter", "Deal"],
    ];
    for (const [key, label] of steps) {
      await page.keyboard.press(key ?? "");
      await textIs(page, "#pact-next", label ?? "");
      await settles(async () =>
        assert.equal(
          await page.evaluate(() => document.activeElement?.id ?? ""),
          "pact-next",
          "focus stays on pact-next",
        ),
      );
    }
    await page.keyboard.press("Space");
    await page.waitForSelector("#pact-seal");
    await settles(async () =>
      assert.equal(await page.evaluate(() => document.activeElement?.id ?? ""), "pact-seal", "focus moves to the seal"),
    );
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/start\/\?error=full/);
    assert.deepEqual(posts, ["?user=55&terms=" + TERMS_VERSION]);
  });

  // 8d2. Holding Enter down does not answer several questions or stamp the seal: a repeated keydown is prevented,
  // so only one step is taken, no yes is sent, and after release single presses still reach the seal and stamp it.
  await withPage(slow(8, sizes[0]), async (page) => {
    const posts = await stubPact(page);
    await visit(page, "/start/?confirm=1", "#pact-next");
    await textIs(page, "#pact-next", "Yes, that's my channel");
    await page.focus("#pact-next");
    for (let i = 0; i < 12; i += 1) await page.keyboard.down("Enter");
    await textIs(page, "#pact-next", "Got it", "holding Enter takes only one step");
    await countIs(page, "#pact-seal", 0, "holding Enter does not reach the seal");
    assert.deepEqual(await pactTorches(page), ["false", "false", "false"], "no extra torches light");
    assert.equal(posts.length, 0, "holding Enter sends no yes");
    await page.keyboard.up("Enter");
    for (const label of ["Sounds good", "Deal"]) {
      await page.keyboard.press("Enter");
      await textIs(page, "#pact-next", label);
    }
    await page.keyboard.press("Enter");
    await page.waitForSelector("#pact-seal");
    assert.equal(posts.length, 0, "nothing is agreed before the seal");
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/start\/\?error=full/);
    assert.deepEqual(posts, ["?user=55&terms=" + TERMS_VERSION], "one Enter on the seal stamps once");
  });

  // 8e. The pact on a 390x700 phone: the button stays in the first screen at every step, targets are at least 44 px,
  // and there is no sideways scroll.
  await withPage(slow(14, { width: 390, height: 700 }), async (page) => {
    await steadyFrames(page);
    await stubPact(page);
    await visit(page, "/start/?confirm=1", "#pact-next");
    await sceneIs(page, "live");
    const slot = await box(page, ".onboard-slot");
    assert.ok(slot.y <= 56, "the onboarding slot starts under the header (" + slot.y + ")");
    const pageFits = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight,
    }));
    assert.ok(
      pageFits.scrollHeight <= pageFits.innerHeight,
      `the onboarding page fits the 390x700 screen (${pageFits.scrollHeight} > ${pageFits.innerHeight})`,
    );
    const openingPanel = await box(page, ".pact");
    assert.ok(
      openingPanel.y + openingPanel.height <= 500,
      "the opening pact leaves the arena visible below (" + (openingPanel.y + openingPanel.height) + ")",
    );
    const nextFillsRow = async () => {
      const m = await page.evaluate(() => {
        const foot = document.querySelector<HTMLElement>(".pact-foot");
        const next = document.querySelector<HTMLElement>("#pact-next");
        if (!foot || !next) return null;
        const f = foot.getBoundingClientRect(),
          s = getComputedStyle(foot),
          n = next.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(next);
        const label = range.getBoundingClientRect();
        return {
          footContent: f.width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight),
          button: n.width,
          labelOff: (label.left + label.right) / 2 - (n.left + n.right) / 2,
        };
      });
      assert.ok(m, "the foot and next button are on the page");
      assert.ok(
        Math.abs(m.button - m.footContent) <= 4,
        "the next button fills the foot row (" + m.button + " vs " + m.footContent + ")",
      );
      assert.ok(Math.abs(m.labelOff) <= 2, "the next label is centred (" + m.labelOff + ")");
    };
    const inScreen = async (sel: string) => {
      const b = await box(page, sel);
      assert.ok(
        b.y >= 0 && b.y + b.height <= 700,
        `${sel} sits inside the first 390x700 screen (bottom ${b.y + b.height})`,
      );
      assert.ok(b.width >= 44 && b.height >= 44, `${sel} is at least 44 px (${b.width}x${b.height})`);
    };
    await inScreen("#pact-next");
    await nextFillsRow();
    await inScreen(".pact-foot button:not(.btn-primary)");
    assert.equal(
      await page.locator(".pact-log").evaluate((el) => el.classList.contains("is-scrolled")),
      false,
      "no top fade before the chat scrolls",
    );
    const other = await page.locator(".pact-other").evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        height: el.getBoundingClientRect().height,
        background: style.backgroundColor,
        borders: [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor],
      };
    });
    assert.ok(other.height >= 44, ".pact-other is at least 44 px tall (" + other.height + ")");
    assert.equal(other.background, "rgba(0, 0, 0, 0)", ".pact-other has no background box");
    assert.deepEqual(
      other.borders,
      ["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)"],
      ".pact-other has no visible border",
    );
    await noOverflow(page, "pact step 0 at 390x700");
    for (const label of ["Got it", "Sounds good", "Deal"]) {
      await page.click("#pact-next");
      await textIs(page, "#pact-next", label);
      await inScreen("#pact-next");
      await nextFillsRow();
      await noOverflow(page, "pact " + label + " at 390x700");
    }
    await page.click("#pact-next");
    await page.waitForSelector("#pact-seal");
    assert.equal(
      await page.locator(".pact-log").evaluate((el) => el.classList.contains("is-scrolled")),
      true,
      "the chat fades its top once scrolled",
    );
    await inScreen("#pact-seal");
    await inScreen(".pact-foot button:not(.pact-seal)");
    const panel = await box(page, ".pact");
    assert.ok(panel.y >= 0 && panel.y + panel.height <= 700, "the whole pact panel is in the first 390x700 screen");
    assert.ok(
      panel.y + panel.height <= 500,
      "the pact leaves the arena visible below (" + (panel.y + panel.height) + ")",
    );
    await noOverflow(page, "pact step 4 at 390x700");
  });

  // 8f. A reload in the middle of the pact starts the chat again, with no torch lit and nothing agreed.
  await withPage(slow(8, sizes[0]), async (page) => {
    const posts = await stubPact(page);
    await visit(page, "/start/?confirm=1", "#pact-next");
    await page.click("#pact-next");
    await textIs(page, "#pact-next", "Got it");
    await page.click("#pact-next");
    await textIs(page, "#pact-next", "Sounds good");
    assert.deepEqual(await pactTorches(page), ["true", "false", "false"]);
    await page.reload();
    await page.waitForSelector("#pact-next");
    await textIs(page, "#pact-next", "Yes, that's my channel");
    await textHas(page, ".pact-log", /Ready to open NightOwl's arena/);
    assert.deepEqual(await pactTorches(page), ["false", "false", "false"], "a reload starts the chat again");
    await attrIs(page, "html", "data-light", "0", "a reload returns the arena to dark");
    assert.equal(posts.length, 0, "nothing was agreed");
  });

  // 8g. A failed yes on the seal: the seal and Use another account open again, --p resets, the torches stay lit,
  // the error shows, and a retry with Space succeeds.
  await withPage(slow(12, sizes[0]), async (page) => {
    let calls = 0;
    const posts = await stubPact(page, {
      post: (_query, r) => {
        calls++;
        return calls === 1 ? json(r, { error: "Try again" }, 500) : json(r, { to: "/start/?error=full" });
      },
    });
    await visit(page, "/start/?confirm=1", "#pact-next");
    await textIs(page, "#pact-next", "Yes, that's my channel");
    await pactToSeal(page);
    const response = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/auth/confirm"));
    const sealBox = await box(page, "#pact-seal");
    await page.mouse.move(sealBox.x + sealBox.width / 2, sealBox.y + sealBox.height / 2);
    await page.mouse.down();
    await response;
    await page.mouse.up().catch(() => undefined);
    await visibleIs(page, "#signup-problem", true, "the error shows");
    await textHas(page, "#signup-problem", /Try again/);
    await textIs(page, "#pact-seal-title", "Hold to seal again");
    await attrIs(page, "html", "data-light", "3", "a failed seal keeps the arena lit at level 3");
    assert.deepEqual(await pactTorches(page), ["true", "true", "true"], "the torches stay lit");
    assert.equal(await page.locator("#pact-seal").isEnabled(), true, "the seal opens again");
    assert.equal(
      await page.locator(".pact-foot button:not(.pact-seal)").isEnabled(),
      true,
      "Use another account is usable again",
    );
    const p = await page.locator("#pact-seal").evaluate((el) => getComputedStyle(el).getPropertyValue("--p").trim());
    assert.ok(p === "" || Number(p) === 0, "--p resets to 0, got " + p);
    const retry = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/auth/confirm"));
    await page.focus("#pact-seal");
    await page.keyboard.press("Space");
    await retry;
    await page.waitForURL(/\/start\/\?error=full/);
    assert.deepEqual(posts, ["?user=55&terms=" + TERMS_VERSION, "?user=55&terms=" + TERMS_VERSION]);
  });

  // 8g2. A slow Use another account: the seal is disabled while the cancel is in flight, Enter on it posts no yes,
  // and when the cancel fails the seal opens again and still stamps.
  await withPage(slow(12, sizes[0]), async (page) => {
    let releaseCancel = () => {};
    const cancelGate = new Promise<void>((resolve) => {
      releaseCancel = resolve;
    });
    const posts = await stubPact(page, {
      post: async (query, r) => {
        if (query === "?cancel=1") {
          await cancelGate;
          return json(r, { error: "Try again" }, 503);
        }
        return json(r, { to: "/start/?error=full" });
      },
    });
    await visit(page, "/start/?confirm=1", "#pact-next");
    await textIs(page, "#pact-next", "Yes, that's my channel");
    await pactToSeal(page);
    const cancelSent = page.waitForRequest((r) => r.method() === "POST" && r.url().includes("cancel=1"));
    await page.click(".pact-other");
    await cancelSent;
    await disabledIs(page, "#pact-seal", true, "the seal is disabled while Use another account is sent");
    await page.locator("#pact-seal").press("Enter");
    assert.deepEqual(posts, ["?cancel=1"], "Enter on the disabled seal posts no yes");
    releaseCancel();
    await disabledIs(page, "#pact-seal", false, "the seal opens again when the cancel fails");
    await visibleIs(page, "#signup-problem", true, "the cancel error shows");
    await textHas(page, "#signup-problem", /Try again/);
    const yes = page.waitForRequest((r) => r.method() === "POST" && r.url().includes("user=55"));
    await page.locator("#pact-seal").press("Enter");
    await yes;
    await page.waitForURL(/\/start\/\?error=full/);
    assert.deepEqual(posts, ["?cancel=1", "?user=55&terms=" + TERMS_VERSION]);
  });

  // 8h. Reduced motion: no typing delay, no typing dots, no torch flicker and no stamp animation.
  await withPage(slow(10, sizes[0]), async (page) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    let releasePost = () => {};
    const gate = new Promise<void>((resolve) => {
      releasePost = resolve;
    });
    await stubPact(page, {
      post: async (_query, r) => {
        await gate;
        return json(r, { to: "/start/?error=full" });
      },
    });
    await visit(page, "/start/?confirm=1", "#pact-next");
    await textIs(page, "#pact-next", "Yes, that's my channel");
    const immediate = await page.locator("#pact-next").evaluate(async (el: HTMLElement) => {
      el.click();
      for (let i = 0; i < 10; i++) await Promise.resolve();
      return {
        next: document.querySelector("#pact-next")?.textContent ?? "",
        dots: document.querySelectorAll(".pact-dots").length,
        log: document.querySelector(".pact-log")?.textContent ?? "",
        light: document.documentElement.dataset.light ?? "",
      };
    });
    assert.equal(immediate.next, "Got it", "no typing delay before the next button");
    assert.equal(immediate.dots, 0, "no typing dots under reduced motion");
    assert.match(immediate.log, /I'll join your chat and answer commands/, "the bot line shows at once");
    assert.equal(immediate.light, "0", "the first answer leaves the arena dark");
    const clickLight = (want: string, msg: string) =>
      page
        .locator("#pact-next")
        .evaluate((el: HTMLElement, want: string) => {
          el.click();
          return { light: document.documentElement.dataset.light ?? "", want };
        }, want)
        .then((r) => assert.equal(r.light, r.want, msg));
    await clickLight("1", "the Chat torch lights immediately under reduced motion");
    await textIs(page, "#pact-next", "Sounds good");
    await clickLight("2", "the Control torch lights immediately under reduced motion");
    await textIs(page, "#pact-next", "Deal");
    await clickLight("3", "the Clean torch lights immediately under reduced motion");
    await page.waitForSelector("#pact-seal");
    const calmCss = await page.evaluate(() => {
      const stage = document.querySelector<HTMLElement>(".onboard-stage");
      const pip = document.querySelector<HTMLElement>(".pact-pip");
      const before = stage ? getComputedStyle(stage, "::before") : null;
      return {
        beforeAnimation: before?.animationName ?? "",
        beforeTransition: before?.transitionDuration ?? "",
        beforeRunning: stage?.getAnimations().length ?? -1,
        pipAnimation: pip ? getComputedStyle(pip).animationName : "",
        pipTransition: pip ? getComputedStyle(pip).transitionDuration : "",
        pipRunning: pip?.getAnimations().length ?? -1,
      };
    });
    assert.equal(calmCss.beforeAnimation, "none", "no ::before animation under reduced motion");
    assert.equal(calmCss.beforeTransition, "0s", "no ::before transition under reduced motion");
    assert.equal(calmCss.beforeRunning, 0, "no ::before running animation under reduced motion");
    assert.equal(calmCss.pipAnimation, "none", "no torch pip animation under reduced motion");
    assert.equal(calmCss.pipTransition, "0s", "no torch pip transition under reduced motion");
    assert.equal(calmCss.pipRunning, 0, "no torch pip running animation under reduced motion");
    const torchAnims = await page.evaluate(() =>
      [...document.querySelectorAll(".pact-torch, .pact-torch *")].map((el) => ({
        name: getComputedStyle(el).animationName,
        running: el.getAnimations().length,
      })),
    );
    assert.ok(
      torchAnims.every((a) => a.name === "none" && a.running === 0),
      "no torch flicker under reduced motion",
    );
    const torchFlares = await page
      .locator(".pact-torch")
      .evaluateAll((all) => all.map((t) => getComputedStyle(t, "::before").animationName));
    assert.ok(
      torchFlares.every((name) => name === "none"),
      "no torch flare under reduced motion",
    );
    const holdBox = await box(page, "#pact-seal");
    await page.mouse.move(holdBox.x + holdBox.width / 2, holdBox.y + holdBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(150);
    const waxHold = await page.locator(".pact-seal-wax").evaluate((el) => getComputedStyle(el).transform);
    assert.equal(waxHold, "none", "the wax does not sink while held under reduced motion");
    await page.mouse.up();
    await page.focus("#pact-seal");
    await page.keyboard.press("Enter");
    await textIs(page, "#pact-seal-title", "Sealing…");
    const sealAnim = await page.locator("#pact-seal").evaluate((el) => ({
      name: getComputedStyle(el).animationName,
      running: el.getAnimations().length,
    }));
    assert.ok(sealAnim.name === "none" && sealAnim.running === 0, "no stamp animation under reduced motion");
    const stamped = await page.evaluate(() => {
      const embers = document.querySelector<HTMLElement>(".pact-embers");
      const wax = document.querySelector<HTMLElement>(".pact-seal-wax");
      if (!embers || !wax) return null;
      return {
        embers: getComputedStyle(embers).display,
        waxName: getComputedStyle(wax).animationName,
        waxAnims: wax.getAnimations().length,
      };
    });
    assert.ok(stamped, "the embers and wax are on the page");
    assert.equal(stamped.embers, "none", "no embers under reduced motion");
    assert.equal(stamped.waxName, "none", "no wax stamp animation under reduced motion");
    assert.equal(stamped.waxAnims, 0, "the wax runs no animations under reduced motion");
    releasePost();
    await page.waitForURL(/\/start\/\?error=full/);
  });

  // 8i. An account that already agreed to the current version keeps the short question, with no chat or pact.
  await withPage(slow(6, sizes[0]), async (page) => {
    await stubPact(page, { known: true, termsNeeded: false });
    await visit(page, "/start/?confirm=1", "#signup-actions button");
    await textIs(page, "#signup-title", "Open Stream setup for NightOwl?");
    assert.equal(
      await page.evaluate(() => document.documentElement.classList.contains("is-pact")),
      false,
      "no is-pact for an agreed account",
    );
    await countIs(page, ".pact", 0, "no pact panel for an agreed account");
    await countIs(page, "#pact-next", 0, "no pact-next for an agreed account");
  });

  // 8i2. A GET /auth/confirm without termsNeeded still asks for the pact: the default is termsNeeded !== false.
  await withPage(slow(6, sizes[0]), async (page) => {
    await page.route("**/auth/confirm*", (r) => json(r, { user: pactUser, known: false, waiting: false }));
    await visit(page, "/start/?confirm=1", "#pact-next");
    await visibleIs(page, ".pact", true, "the pact panel shows without termsNeeded");
    await visibleIs(page, "#pact-next", true, "the pact next button shows");
    await countIs(page, ".pact-torch:visible", 3, "three torches show");
    await hidden(page, "#signup-title", "the short question title stays hidden");
  });

  // 8j. The broadcaster's mod page notice: shown only when termsNeeded is true, plain .btn, error stays open, saved once.
  for (const s of sizes)
    await withPage(slow(6, s), async (page) => {
      let needed = true,
        fail = true;
      const posts = await stubAdmin(page, {
        channel: "newstreamer",
        who: newstreamer,
        access: broadcasterAccess,
        snapshot: () => ({ termsNeeded: needed, termsVersion: TERMS_VERSION }),
        post: (body, r) => {
          if (body.action !== "agreeTerms") return json(r, { ok: true });
          if (fail) return json(r, { error: "Try again" }, 503);
          needed = false;
          return json(r, { ok: true, termsNeeded: false, version: TERMS_VERSION, at: now });
        },
      });
      await visit(page, "/admin/?channel=newstreamer", "#app:not([hidden])");
      await visibleIs(page, "#terms-notice", true, "the terms notice shows");
      await textHas(page, "#terms-notice", /Review PixFray's Terms and Privacy page, then confirm you agree\./);
      assert.deepEqual(
        await page
          .locator("#terms-notice a")
          .evaluateAll((all) => all.map((a) => [a.getAttribute("href"), a.getAttribute("target")])),
        [
          ["/terms/", "_blank"],
          ["/privacy/", "_blank"],
        ],
      );
      await textIs(page, "#terms-agree", "I agree");
      const agreeClass = (await page.locator("#terms-agree").getAttribute("class")) ?? "";
      const classes = agreeClass.split(/\s+/);
      assert.ok(classes.includes("btn") && !classes.includes("btn-primary"), "I agree is a plain .btn");
      const noticeBox = await box(page, "#terms-notice");
      const tabsBox = await box(page, ".tabs");
      assert.ok(noticeBox.y + noticeBox.height <= tabsBox.y + 1, "the notice stands above the tabs");
      await page.click("#terms-agree");
      await waitText(page, "#terms-status", /Try again/);
      assert.equal(
        await page.locator("#terms-status").evaluate((el) => el.classList.contains("error")),
        true,
        "a failed save shows an error",
      );
      await visibleIs(page, "#terms-notice", true, "the notice stays open on error");
      assert.deepEqual(posts.at(-1), { action: "agreeTerms", version: TERMS_VERSION });
      assert.equal(await page.locator("#terms-agree").isEnabled(), true, "I agree works again after an error");
      fail = false;
      await page.click("#terms-agree");
      await hidden(page, "#terms-notice", "the notice hides once saved");
      assert.deepEqual(posts.at(-1), { action: "agreeTerms", version: TERMS_VERSION });
      await page.reload();
      await page.waitForSelector("#app:not([hidden])");
      await hidden(page, "#terms-notice", "no notice when termsNeeded is false");
    });

  // 8j2. A newer terms version arriving while I agree is in flight keeps the notice for the newer version.
  await withPage(slow(6, sizes[0]), async (page) => {
    const nextVersion = "2099-01-01";
    const posts = await stubAdmin(page, {
      channel: "newstreamer",
      who: newstreamer,
      access: broadcasterAccess,
      snapshot: () => ({ termsNeeded: true, termsVersion: TERMS_VERSION }),
      post: async (body, r) => {
        if (body.action !== "agreeTerms") return json(r, { ok: true });
        assert.equal(body.version, TERMS_VERSION, "the click sends the version it showed");
        await page.evaluate(async (v: string) => {
          // the path is in a variable: TypeScript cannot resolve a browser-served module path
          const modulePath = "/src/admin/state.ts";
          const { S } = await import(modulePath);
          if (S.admin) S.admin.termsVersion = v;
        }, nextVersion);
        return json(r, { ok: true, termsNeeded: false, version: TERMS_VERSION, at: now });
      },
    });
    await visit(page, "/admin/?channel=newstreamer", "#app:not([hidden])");
    await visibleIs(page, "#terms-notice", true, "the terms notice shows");
    await page.click("#terms-agree");
    await settles(async () => {
      assert.deepEqual(posts, [{ action: "agreeTerms", version: TERMS_VERSION }]);
      assert.equal(await page.locator("#terms-notice").isVisible(), true, "the newer version's notice stays");
    });
  });

  // 8k. The fighter page's signed-out viewer line: one small row at 1280 and 390, no overflow, hidden once signed in.
  for (const s of sizes)
    await withPage(slow(7, s), async (page) => {
      await stubSession(page, null);
      await visit(page, "/?channel=nesszerra", "#save-signin:visible");
      await visibleIs(page, "#viewer-terms", true, "the viewer terms line shows signed out");
      await textIs(page, "#viewer-terms", "By signing in you agree to the Terms.");
      await attrIs(page, "#viewer-terms a", "href", "/terms/");
      await attrIs(page, "#viewer-terms a", "target", "_blank");
      await noOverflow(page, "viewer terms " + s.name);
      const oneLine = await page.locator("#viewer-terms").evaluate((el) => {
        const style = getComputedStyle(el);
        const range = document.createRange();
        range.selectNodeContents(el);
        const tops = new Set(
          [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).map((r) => Math.round(r.top)),
        );
        return {
          height: el.getBoundingClientRect().height,
          lineHeight: parseFloat(style.lineHeight),
          lines: tops.size,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
        };
      });
      assert.equal(oneLine.lines, 1, "one line at " + s.name);
      assert.ok(oneLine.height <= oneLine.lineHeight * 1.5, "one line tall at " + s.name);
      assert.ok(oneLine.scrollWidth <= oneLine.clientWidth + 1, "the line does not overflow at " + s.name);
    });
  await withPage(slow(8, sizes[0]), async (page) => {
    const look = { ...noItems, color: "#60a5fa", stats: { power: 0, guard: 0, luck: 0 } };
    await stubViewer(
      page,
      myFighter({
        ...look,
        avatar: "player",
        bonus: 0,
        dollars: 500,
        build: 0,
        owned: { pets: [], hats: [], slots: 2 },
        builds: [{ ...look, avatar: "player" }],
      }),
    );
    await visit(page, "/?channel=nesszerra", "#save:not([hidden])");
    await hidden(page, "#viewer-terms", "the viewer terms line hides once signed in");
  });

  // 8l. Terms shows its version date, and Privacy names the streamer agreement record.
  await withPage(slow(5, sizes[0]), async (page) => {
    assert.match(TERMS_VERSION, /^\d{4}-\d{2}-\d{2}$/, "the terms version is a date");
    await page.goto(base + "/terms/");
    await textIs(page, ".page-header .meta", "Version " + TERMS_VERSION);
    await page.goto(base + "/privacy/");
    await textHas(
      page,
      ".section ul li:last-child",
      /^Streamer terms agreements: when a broadcaster agreed to the terms, which version they agreed to, and their Twitch account id and login name\. PixFray keeps this record for about 20 years as the record of what was agreed, even if the channel is removed from PixFray\. For a Kick channel, the same record keeps the broadcaster's Kick account id and login name for about 20 years\.$/,
    );
  });

  // 8m. The owner page's channel table has a Terms column (Agreed, Older, Not yet, or Unknown when listing fails)
  // and no page overflow at 390px.
  await withPage(slow(8, { width: 390, height: 844 }), async (page) => {
    let termsKnown = true;
    await page.route("**/api/session", (r) =>
      json(r, { user: owner, owner: true, configured: true, channels: ["nesszerra"], productionEnabled: false }),
    );
    await page.route("**/api/dev/**", (r) => {
      const u = new URL(r.request().url());
      const op = u.pathname.slice("/api/dev/".length);
      if (op === "settings") return json(r, { config: { enabled: true }, configVersion: 1, history: [] });
      if (op === "diagnostics")
        return json(r, {
          worker: { version: "0.2.0", deployedVersion: null },
          room: { chatStatus: { connected: false }, errors: 0, sockets: { live: 0 } },
          integrations: {
            github: { configured: false, missing: ["GITHUB_TOKEN", "GITHUB_REPO"], repo: "" },
            cloudflare: { configured: false, missing: [], versionMetadata: false },
          },
          usage: { configured: false },
        });
      if (op === "logs") return json(r, []);
      if (op === "stats") return json(r, { channel: "nesszerra", days: [] });
      if (op === "channels")
        return json(r, {
          builtin: ["nesszerra"],
          max: 200,
          progressBatch: 40,
          currentVersion: TERMS_VERSION,
          termsKnown,
          builtinTerms: { nesszerra: null },
          channels: [
            { login: "newer", enabledAt: now - 1000, terms: { version: TERMS_VERSION, at: now - 500 } },
            { login: "older", enabledAt: now - 2000, terms: { version: "2020-01-01", at: now - 1000 } },
            { login: "none", enabledAt: now - 3000, terms: null },
          ],
        });
      if (op === "progress") return json(r, { progress: {} });
      if (op === "signups") return json(r, { days: 30, from: 0, start: 0, signin: 0 });
      if (op === "runs") return json(r, []);
      if (op === "versions")
        return json(r, {
          production: { script: "x", deployments: [], versions: [] },
          test: { script: "y", deployments: [], versions: [] },
        });
      if (op === "restore") return json(r, { channel: "nesszerra", last: null, windowDays: 30 });
      return json(r, { error: "unexpected " + op }, 500);
    });
    await visit(page, "/admin/dev/", "#app:not([hidden])");
    await waitText(page, "#channels", /newer/);
    const headers = await page.locator("#channels").evaluate((tbody) => {
      const table = tbody.closest("table");
      return table ? [...table.querySelectorAll("thead th")].map((th) => (th.textContent ?? "").trim()) : [];
    });
    assert.deepEqual(
      headers,
      ["Channel", "Status", "Overlay in OBS", "Chat", "Last chat activity", "Terms", "Actions"],
      "the Terms column sits between Last chat activity and Actions",
    );
    const rows = await page.locator("#channels tr").evaluateAll((trs) =>
      trs.map((tr) => {
        const tds = [...tr.children];
        return {
          login: (tds[0]?.textContent ?? "").trim(),
          terms: (tds[5]?.textContent ?? "").replace(/\s+/g, " ").trim(),
          badge: tds[5]?.querySelector(".badge")?.className ?? "",
        };
      }),
    );
    const newer = rows.find((r) => r.login === "newer") ?? { login: "", terms: "", badge: "" };
    const older = rows.find((r) => r.login === "older") ?? { login: "", terms: "", badge: "" };
    const none = rows.find((r) => r.login === "none") ?? { login: "", terms: "", badge: "" };
    assert.ok(newer.terms.includes("Agreed") && newer.terms.includes(TERMS_VERSION), "current version shows Agreed");
    assert.ok(newer.badge.includes("positive"), "Agreed has a positive badge");
    assert.ok(older.terms.includes("Older") && older.terms.includes("2020-01-01"), "an older version shows Older");
    assert.ok(older.badge.includes("warning"), "Older has a warning badge");
    assert.equal(none.terms, "Not yet", "no agreement shows Not yet");
    termsKnown = false;
    await page.reload();
    await waitText(page, "#channels", /newer/);
    const unknownRows = await page.locator("#channels tr").evaluateAll((trs) =>
      trs.map((tr) => {
        const tds = [...tr.children];
        return {
          login: (tds[0]?.textContent ?? "").trim(),
          terms: (tds[5]?.textContent ?? "").replace(/\s+/g, " ").trim(),
        };
      }),
    );
    assert.deepEqual(
      unknownRows.map((r) => r.login),
      ["nesszerra", "newer", "older", "none"],
      "the channel list stays when the terms listing fails",
    );
    assert.deepEqual(
      unknownRows.map((r) => r.terms),
      ["Unknown", "Unknown", "Unknown", "Unknown"],
      "a failed terms listing shows Unknown, never Not yet",
    );
    await noOverflow(page, "owner channel table at 390px");
  });

  // 8n. The pact's unified torches and red wax seal at 1280 and 390x700: the three torch items sit on their own row
  // below the channel, the channel stays on one line at 390, the seal keeps its size, and holding presses the wax in.
  for (const size of [sizes[0], { name: "390x700", width: 390, height: 700 }])
    await withPage(slow(12, size), async (page) => {
      await stubPact(page);
      await visit(page, "/start/?confirm=1", "#pact-next");
      const channelBox = await box(page, ".pact-channel"),
        torchesBox = await box(page, ".pact-torches");
      assert.ok(
        torchesBox.y >= channelBox.y + channelBox.height - 1,
        size.name + ": the torches sit on their own row below the channel",
      );
      if (size.width === 390) {
        const lines = await page.locator(".pact-channel").evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return new Set(
            [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).map((r) => Math.round(r.top)),
          ).size;
        });
        assert.equal(lines, 1, "the channel title is one line at 390px");
      }
      const torches = await page.locator(".pact-torches .pact-torch").evaluateAll((all) =>
        all.map((torch) => ({
          pips: torch.querySelectorAll(".pact-pip").length,
          labels: torch.querySelectorAll(".sr-only").length,
          svgs: torch.querySelectorAll("svg").length,
        })),
      );
      assert.equal(torches.length, 3, size.name + ": three unified torch items");
      for (const torch of torches) {
        assert.equal(torch.pips, 1, size.name + ": each torch has a .pact-pip");
        assert.equal(torch.labels, 1, size.name + ": each torch has .sr-only status text");
        assert.equal(torch.svgs, 0, size.name + ": no inline SVG torch inside a .pact-torch");
      }
      await countIs(page, ".pact-torches svg", 0, size.name + ": no duplicate inline SVG torches inside .pact-torches");
      await countIs(page, ".pact-torches .pact-torch .pact-pip", 3, size.name + ": three torch pips");
      await countIs(page, ".pact-torches .pact-torch .sr-only", 3, size.name + ": three torch status labels");
      await pactToSeal(page);
      const sealBox = await box(page, "#pact-seal");
      const minSeal = size.width === 1280 ? 100 : 92,
        maxSeal = size.width === 1280 ? 108 : 100;
      assert.ok(
        sealBox.width >= minSeal && sealBox.width <= maxSeal && sealBox.height >= minSeal && sealBox.height <= maxSeal,
        size.name + ": the seal is " + minSeal + ".." + maxSeal + " px (" + sealBox.width + "x" + sealBox.height + ")",
      );
      const sealParts = await page.evaluate(() => {
        const seal = document.querySelector<HTMLElement>("#pact-seal");
        if (!seal) return null;
        const waxVar = getComputedStyle(seal).getPropertyValue("--pact-wax").trim();
        const probe = document.createElement("span");
        probe.style.color = "var(--pact-wax)";
        seal.appendChild(probe);
        const waxColor = getComputedStyle(probe).color;
        probe.remove();
        const match = /rgba?\((\d+), (\d+), (\d+)/.exec(waxColor);
        return {
          waxVar,
          rgb: match ? { red: Number(match[1]), green: Number(match[2]), blue: Number(match[3]) } : null,
          blob: seal.querySelectorAll(".pact-seal-blob").length,
          edge: seal.querySelectorAll(".pact-wax-edge").length,
          mark: seal.querySelectorAll(".pact-seal-mark").length,
          embers: seal.querySelectorAll(".pact-embers i").length,
        };
      });
      assert.ok(sealParts, "the seal is on the page");
      assert.ok(sealParts.waxVar.length > 0, size.name + ": --pact-wax is set");
      const rgb = sealParts.rgb;
      assert.ok(rgb, size.name + ": --pact-wax resolves to a color");
      const { red, green, blue } = rgb;
      assert.ok(red > 100 && red > green * 2 && red > blue * 2, size.name + ": --pact-wax is a saturated red");
      assert.equal(sealParts.blob, 1, "the seal has its wax blob");
      assert.equal(sealParts.edge, 1, "the seal has its wax edge");
      assert.equal(sealParts.mark, 1, "the seal has its mark");
      assert.equal(sealParts.embers, 8, "the seal has eight embers");
      // Holding the seal presses the wax in, and letting go early resets it without stamping.
      const holdBox = await box(page, "#pact-seal");
      await page.mouse.move(holdBox.x + holdBox.width / 2, holdBox.y + holdBox.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(150);
      const holding = await page.evaluate(() => {
        const seal = document.querySelector<HTMLElement>("#pact-seal");
        const wax = document.querySelector<HTMLElement>(".pact-seal-wax");
        if (!seal || !wax) return null;
        return {
          holding: seal.classList.contains("is-holding"),
          p: Number(getComputedStyle(seal).getPropertyValue("--p")),
          transform: getComputedStyle(wax).transform,
        };
      });
      assert.ok(holding, "the seal and wax are on the page");
      assert.equal(holding.holding, true, size.name + ": the seal is marked as held");
      assert.ok(holding.p > 0, size.name + ": holding advances --p");
      assert.notEqual(holding.transform, "none", size.name + ": holding presses the wax in");
      await page.mouse.up();
      await settles(async () => {
        const released = await page.evaluate(() => {
          const seal = document.querySelector<HTMLElement>("#pact-seal");
          if (!seal) return null;
          return {
            holding: seal.classList.contains("is-holding"),
            p: Number(getComputedStyle(seal).getPropertyValue("--p")),
          };
        });
        assert.ok(released, "the seal is on the page");
        assert.equal(released.holding, false, size.name + ": the hold class clears on release");
        assert.equal(released.p, 0, size.name + ": --p resets to 0 on release");
      });
    });

  // 8o. Full-screen cleanliness and zero-scroll fit across four viewports: the onboarding screen keeps only the
  // small brand, Back to home and its card or pact over the arena.
  const onboardingSizes = [
    { name: "390x700", width: 390, height: 700 },
    { name: "390x844", width: 390, height: 844 },
    { name: "1280x720", width: 1280, height: 720 },
    { name: "1440x900", width: 1440, height: 900 },
  ];
  for (const size of onboardingSizes)
    await withPage(slow(14, size), async (page) => {
      await steadyFrames(page);
      await stubPact(page);
      const clean = async (where: string) => {
        await countIs(
          page,
          ".topbar, footer, #video, #setup, #permissions, .beat, #try-form, a.btn.watch-btn[data-pick]",
          0,
          where + ": no home headline, nav, video, setup, permissions or footer",
        );
      };
      const fits = async (where: string) => {
        const m = await page.evaluate(() => ({
          sh: document.documentElement.scrollHeight,
          ih: innerHeight,
          sw: document.documentElement.scrollWidth,
          iw: innerWidth,
        }));
        assert.ok(m.sh <= m.ih, `${where}: no vertical scroll (${m.sh} > ${m.ih})`);
        assert.ok(m.sw <= m.iw, `${where}: no sideways scroll (${m.sw} > ${m.iw})`);
      };
      const homeLinks = async (where: string) => {
        const links = await page.locator('a[href="/"]').evaluateAll((all) =>
          all
            .map((a) => {
              const r = a.getBoundingClientRect(),
                s = getComputedStyle(a);
              return {
                visible: r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none",
                w: r.width,
                h: r.height,
              };
            })
            .filter((a) => a.visible),
        );
        assert.ok(links.length >= 2, `${where}: brand and Back to home link to /`);
        for (const link of links)
          assert.ok(link.w >= 44 && link.h >= 44, `${where}: a home link is at least 44 px (${link.w}x${link.h})`);
      };
      const target = async (sel: string, where: string) => {
        const b = await box(page, sel);
        assert.ok(
          b.x >= 0 && b.y >= 0 && b.x + b.width <= size.width && b.y + b.height <= size.height,
          `${where}: ${sel} is inside the viewport (${JSON.stringify(b)})`,
        );
        assert.ok(b.width >= 44 && b.height >= 44, `${where}: ${sel} is at least 44 px (${b.width}x${b.height})`);
      };
      const centered = async (where: string) => {
        const panel = await box(page, ".pact");
        assert.ok(
          Math.abs(panel.x + panel.width / 2 - size.width / 2) <= 4,
          `${where}: the pact is centered (${panel.x + panel.width / 2} vs ${size.width / 2})`,
        );
      };
      await visit(page, "/start/?confirm=1", "#pact-next");
      await sceneIs(page, "live");
      await clean(size.name + " step 0");
      await fits(size.name + " step 0");
      await homeLinks(size.name + " step 0");
      await target(".pact-other", size.name + " step 0");
      if (size.width > 760) await centered(size.name + " step 0");
      await pactToSeal(page);
      await waitText(page, ".pact-log", /All three torches are lit/);
      await clean(size.name + " step 4");
      await fits(size.name + " step 4");
      await homeLinks(size.name + " step 4");
      await target("#pact-seal", size.name + " step 4");
      await target(".pact-other", size.name + " step 4");
      if (size.width > 760) await centered(size.name + " step 4");
    });
  for (const size of [
    { name: "390x700", width: 390, height: 700 },
    { name: "1280x720", width: 1280, height: 720 },
  ])
    await withPage(slow(10, size), async (page) => {
      const clean = async (where: string) => {
        await countIs(
          page,
          ".topbar, footer, #video, #setup, #permissions, .beat, #try-form, a.btn.watch-btn[data-pick]",
          0,
          where + ": no home chrome",
        );
      };
      const fits = async (where: string) => {
        const m = await page.evaluate(() => ({
          sh: document.documentElement.scrollHeight,
          ih: innerHeight,
          sw: document.documentElement.scrollWidth,
          iw: innerWidth,
        }));
        assert.ok(m.sh <= m.ih, `${where}: no vertical scroll (${m.sh} > ${m.ih})`);
        assert.ok(m.sw <= m.iw, `${where}: no sideways scroll (${m.sw} > ${m.iw})`);
      };
      const homeLinks = async (where: string) => {
        const links = await page.locator('a[href="/"]').evaluateAll((all) =>
          all
            .map((a) => {
              const r = a.getBoundingClientRect(),
                s = getComputedStyle(a);
              return {
                visible: r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none",
                w: r.width,
                h: r.height,
              };
            })
            .filter((a) => a.visible),
        );
        assert.ok(links.length >= 2, `${where}: brand and Back to home link to /`);
        for (const link of links)
          assert.ok(link.w >= 44 && link.h >= 44, `${where}: a home link is at least 44 px (${link.w}x${link.h})`);
      };
      const check = async (where: string) => {
        await clean(where);
        await fits(where);
        await homeLinks(where);
      };
      await visit(page, "/start/?error=review", "#signup-problem:not([hidden])");
      await check(size.name + " error=review");
      await visit(page, "/start/?error=denied", "#signup-problem:not([hidden])");
      await check(size.name + " error=denied");
      await visit(page, "/start/?switch=1", "#signup-actions a");
      await check(size.name + " switch=1");
      await stubPact(page, { known: true, termsNeeded: false });
      await visit(page, "/start/?confirm=1", "#signup-actions button");
      await textIs(page, "#signup-title", "Open Stream setup for NightOwl?");
      await check(size.name + " agreed confirm=1");
    });

  // 8p. 3D arena framing and name-tag panel avoidance: desktop tags stay left or right of the pact, phone tags below it.
  for (const test of [
    { size: { width: 1280, height: 720 }, name: "", label: "1280" },
    { size: { width: 1280, height: 720 }, name: "W".repeat(25), label: "1280 with a 25-character name" },
    { size: { width: 390, height: 700 }, name: "", label: "390x700" },
  ])
    await withPage(slow(10, test.size), async (page) => {
      await steadyFrames(page);
      await stubPact(page, test.name ? { user: { ...pactUser, displayName: test.name } } : {});
      await visit(page, "/start/?confirm=1", "#pact-next");
      await sceneIs(page, "live");
      await waitText(page, "#ring-tags .tag.lead span", test.name ? new RegExp("^" + test.name + "$") : /^NightOwl$/);
      await page.waitForFunction(() =>
        [...document.querySelectorAll<HTMLElement>(".tag.lead")].some((t) => t.style.opacity === "1"),
      );
      const layout = await page.evaluate(async () => {
        // a new name changes a tag's width between two frames: look once the arena has drawn with it
        for (let i = 0; i < 2; i++) await new Promise((done) => requestAnimationFrame(done));
        const panel = document.querySelector(".pact")?.getBoundingClientRect();
        if (!panel) return null;
        const tags = [...document.querySelectorAll<HTMLElement>(".tag.lead")]
          .filter((t) => t.style.opacity === "1")
          .map((t) => {
            const r = t.getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
          });
        return {
          panel: { left: panel.left, right: panel.right, top: panel.top, bottom: panel.bottom },
          tags,
        };
      });
      assert.ok(layout, test.label + ": the pact panel is on the page");
      assert.ok(layout.tags.length > 0, test.label + ": at least one visible lead name tag");
      if (test.size.width > 760) {
        for (const tag of layout.tags) {
          const overlaps =
            tag.right > layout.panel.left &&
            tag.left < layout.panel.right &&
            tag.bottom > layout.panel.top &&
            tag.top < layout.panel.bottom;
          assert.ok(
            !overlaps,
            `${test.label}: a name tag intersects the pact (${JSON.stringify({ tag, panel: layout.panel })})`,
          );
          assert.ok(
            tag.right <= layout.panel.left || tag.left >= layout.panel.right,
            `${test.label}: a name tag sits left or right of the pact (${JSON.stringify({ tag, panel: layout.panel })})`,
          );
        }
      } else {
        for (const tag of layout.tags)
          assert.ok(
            tag.top >= layout.panel.bottom,
            `${test.label}: a name tag sits below the pact (${tag.top} < ${layout.panel.bottom})`,
          );
      }
    });

  // 8q. No-WebGL still picture: the CSS brightness steps strictly follow data-light from 0 through 4.
  for (const size of [
    { name: "1280x720", width: 1280, height: 720 },
    { name: "390x700", width: 390, height: 700 },
  ])
    await withPage(slow(12, size), async (page) => {
      const asked: string[] = [];
      page.on("request", (r) => /start-scene/.test(r.url()) && asked.push(r.url()));
      let releasePost = () => {};
      const gate = new Promise<void>((resolve) => {
        releasePost = resolve;
      });
      await stubPact(page, {
        post: async (_query, r) => {
          await gate;
          return json(r, { error: "Try again" }, 500);
        },
      });
      await drawnBy(page, "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)");
      await visit(page, "/start/?confirm=1", "#pact-next");
      await sceneIs(page, "still");
      const readStage = () =>
        page.evaluate(() => {
          const stage = document.querySelector<HTMLElement>(".onboard-stage");
          const style = stage ? getComputedStyle(stage, "::before") : null;
          return {
            scene: document.documentElement.dataset.scene ?? "",
            light: document.documentElement.dataset.light ?? "",
            background: style?.backgroundImage ?? "",
            filter: style?.filter ?? "",
          };
        });
      const brightnessAt = async (want: string, wait: boolean) => {
        await page.waitForFunction((w) => document.documentElement.dataset.light === w, want);
        if (wait) await page.waitForTimeout(550);
        const s = await readStage();
        assert.equal(s.scene, "still", size.name + ": still picture at light " + want);
        assert.equal(s.light, want, size.name + ": data-light is " + want);
        const m = /brightness\(([0-9.]+)\)/.exec(s.filter);
        assert.ok(m, size.name + ": a brightness filter is set at light " + want + " (" + s.filter + ")");
        return Number(m[1]);
      };
      const initial = await readStage();
      const picture = size.width <= 760 ? "start-tall-0" : "start-wide-4";
      assert.ok(
        initial.background.includes(picture),
        `${size.name}: the still background uses ${picture} (${initial.background})`,
      );
      const b0 = await brightnessAt("0", false);
      await page.click("#pact-next");
      await textIs(page, "#pact-next", "Got it");
      await page.click("#pact-next");
      await textIs(page, "#pact-next", "Sounds good");
      const b1 = await brightnessAt("1", true);
      await page.click("#pact-next");
      await textIs(page, "#pact-next", "Deal");
      const b2 = await brightnessAt("2", true);
      await page.click("#pact-next");
      await page.waitForSelector("#pact-seal");
      const b3 = await brightnessAt("3", true);
      await page.focus("#pact-seal");
      await page.keyboard.press("Enter");
      const b4 = await brightnessAt("4", true);
      const steps = [b0, b1, b2, b3, b4];
      for (let i = 1; i < steps.length; i++) {
        const before = steps[i - 1],
          after = steps[i];
        assert.ok(
          before !== undefined && after !== undefined && after > before,
          `${size.name}: brightness rises from light ${i - 1} to ${i} (${before} -> ${after})`,
        );
      }
      assert.deepEqual(asked, [], size.name + ": no start-scene module request without a graphics card");
      releasePost();
    });

  // 8r. /start/ redirects to the home page in the browser, keeping other query parameters.
  await withPage(slow(6, sizes[0]), async (page) => {
    await page.goto(base + "/start/?ref=discord&utm=1");
    await page.waitForSelector("#try-form", { state: "attached" });
    const landed = new URL(page.url());
    assert.equal(landed.pathname, "/", "bare /start/ redirects to /");
    assert.equal(landed.search, "?ref=discord&utm=1", "the other query parameters are kept");
    for (const sel of ["#try-form", "#video", "#setup", "#permissions", "footer"])
      await countIs(page, sel, 1, sel + " is on the home page");
  });

  // 9. A signed-up channel's own admin page: connect mod access later, turn PixFray off and back on.
  for (const s of sizes)
    await withPage(s, async (page) => {
      let channelState = "on";
      const posts = await stubAdmin(page, {
        channel: "newstreamer",
        who: newstreamer,
        access: broadcasterAccess,
        snapshot: () => ({ overlays: 0, modsReady: false, channelState }),
        post: (body, r) => {
          channelState = body.action === "pauseChannel" ? "paused" : "on";
          return json(r, { ok: true, channelState });
        },
      });
      page.on("dialog", (d) => d.accept());
      await visit(page, "/admin/?channel=newstreamer&mods=denied#chat", "#app:not([hidden])");
      await waitText(page, "#check-status", /permission was cancelled/);
      assert.equal(new URL(page.url()).search, "?channel=newstreamer", "the mods flag is dropped from the URL");
      await attrIs(page, "#check-mods a", "href", "/auth/login?channel=newstreamer&connect=mods");
      await hidden(page, "#chat-box", "Twitch chat connection is for nesszerra only");
      // the section leaves the switcher with its box
      await hidden(page, '#panel-chat [data-section-link="chat"]', "no Chat connection section for this channel");
      await openSection(page, "chat", "help"); // the fixes and the power switch sit in Help & power
      await visibleIs(page, "#troubleshoot", true);
      assert.deepEqual(await page.locator("#checklist > li:not([hidden]) h3").allTextContents(), [
        "Add the overlay to OBS",
        "Let your moderators help",
      ]);
      await textIs(page, "#summary-title", "Waiting for chat");
      await textHas(page, "#stats", /Duels\s*Waiting\s*for chat/);
      await visibleIs(page, "#channel-power", true);
      await hidden(page, "#paused-note");
      await page.click("#power-toggle");
      await page.waitForSelector("#paused-note:not([hidden])");
      assert.deepEqual(posts.at(-1), { action: "pauseChannel" });
      await textIs(page, "#power-title", "PixFray is off on newstreamer");
      await textIs(page, "#power-toggle", "Turn PixFray back on");
      await shot(page, "admin-paused-" + s.name, false);
      await page.locator("#channel-power").screenshot({ path: shots + "/admin-power-" + s.name + ".png" });
      await page.click("#power-toggle");
      await page.waitForSelector("#paused-note", { state: "hidden" });
      assert.deepEqual(posts.at(-1), { action: "resumeChannel" });
    });

  // 10. The viewer page of a channel that is off, or was never set up.
  await withPage(sizes[0], async (page) => {
    let off = "paused";
    await page.route("**/api/state/*", (r) => json(r, { error: "off", off }, 403));
    await visit(page, "/?channel=newstreamer", "#off-note:not([hidden])");
    await textHas(page, "#off-note", /PixFray is off on newstreamer's channel right now/);
    await visibleIs(page, ".fight-chat", true);
    off = "not_enabled";
    await visit(page, "/?channel=nobodyhere", "#off-note:not([hidden])");
    await textHas(page, "#off-note", /isn't set up on nobodyhere's channel/);
    for (const gone of [".fight-chat", ".loadout"]) await hidden(page, gone);
    await page.waitForSelector("#showcase.has-3d", { state: "attached" }); // the 3D code loads late and must not bring the stage back
    await hidden(page, "#showcase");
    await shot(page, "viewer-not-set-up-390", false);
  });
  // 11. Builds: looking at another saved build is not an unsaved edit; leaving warns only after a real change.
  // 12. A paused channel: the signed-in viewer sees their fighter; saving and buying say they're closed.
  for (const paused of [false, true])
    await withPage(sizes[0], async (page) => {
      const look = { ...noItems, color: "#60a5fa", stats: { power: 0, guard: 0, luck: 0 } };
      await stubViewer(
        page,
        myFighter({
          ...look,
          avatar: "player",
          bonus: 0,
          dollars: 500,
          build: 0,
          owned: { pets: [], hats: [], slots: 2 },
          builds: [
            { ...look, avatar: "player" },
            { ...look, avatar: "adventurer", color: "#34d399" },
          ],
        }),
      );
      if (paused) await page.route("**/api/state/nesszerra", (r) => json(r, { error: "off", off: "paused" }, 403));
      await visit(page, "/?channel=nesszerra", "#save:not([hidden])");
      const leaving = () =>
        page.evaluate(() => {
          const e = new Event("beforeunload", { cancelable: true });
          dispatchEvent(e);
          return e.defaultPrevented;
        });
      if (!paused) {
        assert.equal(await leaving(), false, "nothing edited yet");
        await page.locator("#build-list button.build").nth(1).click();
        await textHas(page, "#save-status", /Build 2 isn't on stream/);
        assert.equal(await leaving(), false, "only looking at build 2");
        await page.locator('.swatch[data-color="#f472b6"]').click();
        assert.equal(await leaving(), true, "build 2 was changed");
        await page.locator("#build-list button.build").nth(0).click();
        assert.equal(await leaving(), true, "the edit in build 2 is still unsaved");
      } else {
        await page.waitForSelector("#off-note:not([hidden])");
        await disabledIs(page, "#save", true);
        await textHas(
          page,
          "#save-status",
          /PixFray is off on this channel right now, so saving and buying are closed. Your fighter is kept./,
        );
        await hidden(page, "#next-step");
        await page.locator("#tab-shop").click();
        await page.locator('.jump a[href="#shop-title"]').click();
        await buttonOff(page, "Buy Iron Wall title for $15", "buying is closed");
        await shot(page, "viewer-paused-signed-in-1280", false);
      }
    });
  // 13. Every build slot bought: nothing is for sale, so the list holds the five builds and no stray text after them.
  await withPage(sizes[0], async (page) => {
    await stubViewer(
      page,
      myFighter({
        avatar: "player",
        color: "#60a5fa",
        stats: { power: 0, guard: 0, luck: 0 },
        bonus: 0,
        dollars: 500,
        build: 0,
        owned: { pets: [], hats: [], slots: 5 },
        builds: [{ avatar: "player", color: "#60a5fa" }],
      }),
    );
    await visit(page, "/?channel=nesszerra", "#build-list button.build");
    await countIs(page, "#build-list > *", 5, "five builds and no buy button");
    assert.doesNotMatch(await text(page, "#build-list"), /null/, "no slot for sale leaves no text");
  });
  // The intro (/play/): the headline, the links and the chat are there before the 3D arena is, Send plays the
  // example duel to kai's win, and nothing overflows. A first visit offers the channel list under the duel.
  for (const size of sizes)
    await withPage(slow(13, size), async (page) => {
      await page.route("**/api/leaderboard/**", (r) => json(r, board));
      await page.goto(base + "/intro/");
      assert.equal(new URL(page.url()).pathname, "/", "the old /intro/ address moves to the home page");
      await page.goto(base + "/play/");
      assert.equal(new URL(page.url()).pathname, "/play/", "the intro lives at /play/");
      await attrIs(page, "#hero-actions [data-pick]", "href", "#pick");
      for (const sel of ["h1", "#hero-actions", "#log", "#send"])
        assert.ok(await page.locator(sel).isVisible(), `home ${size.name}: ${sel} hidden before the arena is up`);
      await countIs(page, ".btn-primary:visible", 1, "one gold button");
      await page.waitForSelector("#loader.is-done", { state: "attached", timeout: 30000 });
      await noOverflow(page, `home ${size.name} waiting`);
      // other text gets the bot's help line, an empty box gets the hint; neither starts a duel
      await page.fill("#line", "<b>hi</b>");
      await page.click("#send");
      await textHas(page, "#log", /kai: <b>hi<\/b>\s*PixFray: Type !fight @rin to start\./, "typed text stays text");
      await page.fill("#line", "");
      // The hint hides itself after 2.6 s and a slow box can answer later than that, so the page reads it at the submit.
      await page.evaluate(() => {
        const hint = document.querySelector("#chat-hint");
        window.addEventListener(
          "submit",
          () => (document.documentElement.dataset.hintSeen = String(hint?.checkVisibility() ?? false)),
          { once: true },
        );
      });
      await page.click("#send");
      await attrIs(page, "html", "data-hint-seen", "true");
      await attrIs(page, "#picture", "data-state", "idle");
      // sending again halfway starts the duel over: one winner line, not two
      await page.fill("#line", "!fight @rin");
      await page.click("#send");
      await waitText(page, "#log", /rin: !accept/);
      await page.click("#send");
      await waitText(page, "#send", /^Send again$/);
      assert.equal((await text(page, "#log")).match(/kai wins/g)?.length, 1, "one winner line");
      await textHas(page, "#roll", /^kai wins\. Elo 1000 to 1015, \+\$5$/);
      await textHas(page, "#hp-rin", /0 \/ 100/);
      await noOverflow(page, `home ${size.name} after the duel`);
      await shot(page, "home-duel-end-" + size.name);
    });
  // The home page (/) is the 3D arena: its one pick button goes to /play/, and a remembered channel changes it.
  // Sign-in messages (?error, ?confirm, ?switch) hide the pick button while the sign-up panel asks.
  for (const size of sizes)
    await withPage(size, async (page) => {
      await page.goto(base + "/");
      await attrIs(page, "a.btn.watch-btn[data-pick]", "href", "/play/");
      await textIs(page, "a.btn.watch-btn[data-pick]", "Pick your fighter");
      await visibleIs(page, "a.btn.watch-btn[data-pick]", true, "pick button shows on /");
      await countIs(page, "#signup-actions a.btn-primary", 1, "one gold sign-in button");
      await noOverflow(page, `home arena ${size.name}`);
    });
  await withPage(sizes[0], async (page) => {
    await page.addInitScript(() => localStorage.setItem("pixfray:channel", "miolafff"));
    await page.goto(base + "/");
    await waitText(page, "a.btn.watch-btn[data-pick]", /^Back to miolafff$/);
    await attrIs(page, "a.btn.watch-btn[data-pick]", "href", "/?channel=miolafff");
    await visibleIs(page, "a.btn.watch-btn[data-pick]", true, "remembered pick button shows on /");
  });
  for (const query of ["?error=full", "?confirm=1", "?switch=1"])
    await withPage(sizes[0], async (page) => {
      await page.goto(base + "/start/" + query);
      await page.waitForFunction(() => document.documentElement.classList.contains("is-onboarding"));
      await countIs(page, "a.btn.watch-btn[data-pick]", 0, "no pick button on /start/" + query);
      await visibleIs(page, '.onboard-bar a.onboard-home[href="/"]', true, "the way home shows on /start/" + query);
      await visibleIs(page, '.onboard-bar a.brand[href="/"]', true, "the brand goes home on /start/" + query);
    });
  await withPage(sizes[0], async (page) => {
    await page.goto(base + "/?signed_in=1");
    await visibleIs(page, "a.btn.watch-btn[data-pick]", true, "pick button shows on / with signed_in");
    await attrIs(page, "a.btn.watch-btn[data-pick]", "href", "/play/");
    await countIs(page, "#signup-actions a.btn-primary", 1, "one gold sign-in button with signed_in");
    await noOverflow(page, "home arena signed_in");
  });
  // The footer and header on the intro carry one link to each place, and the brand goes home.
  await withPage(sizes[0], async (page) => {
    await page.goto(base + "/play/");
    await attrIs(page, ".brand", "href", "/");
    await countIs(page, "footer nav a[href='/play/']", 1, "one Pick your fighter link in the footer");
    await countIs(page, "footer nav a[href='/start/']", 1, "one For streamers link in the footer");
    for (const sel of [".landing-3d", ".landing-who", ".landing-links", ".how"])
      await countIs(page, sel, 0, sel + " is gone from the intro");
  });
  // On phones no header link touches the wordmark or another link, on every page, down to 320px. The fighter page is
  // measured as a mod sees it, with its Mods link.
  const fighterPage = "/?channel=nesszerra";
  for (const path of [
    "/",
    fighterPage,
    "/play/",
    "/start/",
    "/privacy/",
    "/terms/",
    "/stream-avatars-alternative/",
    "/changelog/",
    "/admin/",
    "/admin/dev/",
    "/404.html",
  ])
    await withPage({ width: 390, height: 844 }, async (page) => {
      if (path === fighterPage) {
        await stubAdmin(page);
        await visit(page, path, "#admin-link:not([hidden])");
      } else await page.goto(base + path);
      for (const width of [320, 360, 390, 430, 480]) {
        await page.setViewportSize({ width, height: 844 });
        const links = await page.locator(".topbar .brand, .topbar nav a").evaluateAll((all) =>
          all
            .map((a) => {
              const range = document.createRange();
              range.selectNodeContents(a);
              const { left, right } = range.getBoundingClientRect();
              return { name: a.textContent, left, right };
            })
            .filter((a) => a.right > a.left)
            .sort((a, b) => a.left - b.left),
        );
        assert.ok(
          links.length >= 2 && links[0]?.name === "PixFray",
          `${path} ${width}: the header shows its wordmark and links`,
        );
        links.forEach((a, i) => {
          const end = links[i + 1]?.left ?? width;
          assert.ok(a.right + 8 <= end, `${path} ${width}: "${a.name}" ends at ${a.right}, the next starts at ${end}`);
        });
      }
    });
  // 3d. Picks by tile, arrow, grid and typed name: each pick shows its fighter, and Send or Enter saves that
  //     fighter with exactly one POST whose body names it, with the same fields every time.
  await withPage(slow(6, sizes[0]), async (page) => {
    const posted: Loose[] = []; // Loose: each save body the page sent, by field
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/api/profile/nesszerra")) posted.push(r.postDataJSON());
    });
    await stubViewer(page, (r) => {
      if (r.request().method() !== "POST") return json(r, myFighter({ avatar: "adventurer" }));
      const body = r.request().postDataJSON();
      return json(r, { profile: myFighter({ avatar: body.avatar }), revision: 4 });
    });
    await page.goto(base + "/?channel=nesszerra");
    await page.waitForSelector("#rail-tiles .rail-tile");
    const pickedId = async () =>
      (await page.locator('input[id^="char-"]:checked').getAttribute("id"))?.slice("char-".length);
    // networkidle alone returns at once when the page was idle before the save started, so wait for the save's answer
    const answered = () =>
      page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/profile/nesszerra"));
    const saveAndCheck = async (want: string | undefined, how: string) => {
      const before = posted.length;
      await Promise.all([answered(), page.locator("#save").click()]);
      await page.waitForLoadState("networkidle");
      assert.equal(posted.length, before + 1, how + ": exactly one POST");
      assert.equal(posted.at(-1)?.avatar, want, how + ": the POST names the picked fighter");
    };
    assert.equal(await pickedId(), "adventurer", "the stub's saved fighter is picked on load");

    const tileId = await page.locator('#rail-tiles .rail-tile[aria-pressed="false"]').first().getAttribute("data-id");
    assert.ok(tileId, "the rail has an unpicked tile");
    await page.locator(`#rail-tiles .rail-tile[data-id="${tileId}"]`).click();
    assert.equal(await pickedId(), tileId, "a tile pick selects that fighter");
    await page.waitForLoadState("networkidle");
    assert.equal(posted.length, 0, "a tile pick alone does not save");
    await saveAndCheck(tileId, "tile then Send");

    await page.locator("#rail-next").click();
    const arrowId = await pickedId();
    assert.notEqual(arrowId, tileId, "the arrow moves the pick");
    assert.equal(
      await page.locator('#rail-tiles .rail-tile[aria-pressed="true"]').getAttribute("data-id"),
      arrowId,
      "the rail marks the arrow's pick",
    );
    await saveAndCheck(arrowId, "arrow then Send");

    const gridId = (
      await page.$$eval('#characters input[id^="char-"]', (els) => els.map((e) => e.id.slice("char-".length)))
    ).find((id) => id !== tileId && id !== arrowId);
    assert.ok(gridId, "the grid lists a fighter other than the first two");
    await page.locator(`label[for="char-${gridId}"]`).click();
    assert.equal(await pickedId(), gridId, "a grid pick selects that fighter");
    await saveAndCheck(gridId, "grid then Send");

    const typed = (
      await page.$$eval("#rail-tiles .rail-tile", (els) =>
        els.map((e) => [e.getAttribute("data-id"), e.querySelector(".rail-name")?.textContent ?? ""]),
      )
    ).find(([id]) => ![tileId, arrowId, gridId].includes(id ?? ""));
    assert.ok(typed?.[0] && typed[1], "the rail shows a fighter other than the three picked");
    const before = posted.length;
    await page.locator("#chat-line").fill("I fight as " + typed[1]);
    await Promise.all([answered(), page.locator("#chat-line").press("Enter")]);
    await page.waitForLoadState("networkidle");
    assert.equal(posted.length, before + 1, "typed Enter: exactly one POST");
    assert.equal(posted.at(-1)?.avatar, typed[0], "typed Enter: the POST names the typed fighter");
    assert.equal(
      new Set(posted.map((body) => Object.keys(body).sort().join(","))).size,
      1,
      "every save POST carries the same fields",
    );
  });

  // 3e. Phone: the chat log shows above the form inside the fixed panel, with room to read it.
  await withPage(sizes[1], async (page) => {
    await stubViewer(page, myFighter({ avatar: "adventurer" }));
    await visit(page, "/?channel=nesszerra", "#chat-log");
    await visibleIs(page, "#chat-log", true, "the chat log shows at 390");
    const log = await box(page, "#chat-log"),
      chat = await box(page, ".fight-chat"),
      vh = page.viewportSize()?.height ?? 0; // newPage sets a viewport
    assert.ok(
      log.height > 0 &&
        log.y >= chat.y &&
        log.y + log.height <= chat.y + chat.height + 1 &&
        chat.y + chat.height <= vh + 1,
      "the chat log sits inside the panel at 390: " + JSON.stringify({ log, chat, vh }),
    );
  });

  // 3f. No horizontal overflow on the fighter page at 1440, 1280, 1000, 390 and 320, signed out and signed in.
  for (const width of [1440, 1280, 1000, 390, 320])
    for (const signedIn of [false, true])
      await withPage({ width, height: 900 }, async (page) => {
        if (signedIn) await stubViewer(page, myFighter({ avatar: "adventurer" }));
        else await stubSession(page, null);
        await visit(page, "/?channel=nesszerra", "#rail-tiles .rail-tile");
        await noOverflow(page, "fighter page at " + width + (signedIn ? " signed in" : " signed out"));
      });

  // 3g. Fighter page fixes: the rail arrows' glyphs sit centred in their buttons; the picked tile's corners stay clear
  // of its name, and at 1280x800 the name keeps 8 px above the window bottom with the rail still on the first screen;
  // a signed-in viewer with no saved fighter sees one status line, and a saved fighter sees no "Pick a fighter" line.
  for (const size of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ])
    await withPage(size, async (page) => {
      await stubSession(page, null);
      await visit(page, "/?channel=nesszerra", "#rail-tiles .rail-tile");
      for (const id of ["rail-prev", "rail-next"]) {
        const glyph = await page.evaluate((btnId: string) => {
          const btn = document.getElementById(btnId);
          const node = btn && document.createTreeWalker(btn, NodeFilter.SHOW_TEXT).nextNode();
          if (!btn || !node) return null;
          const range = document.createRange();
          range.selectNodeContents(node);
          const g = range.getBoundingClientRect();
          const b = btn.getBoundingClientRect();
          return { dx: g.x + g.width / 2 - (b.x + b.width / 2), dy: g.y + g.height / 2 - (b.y + b.height / 2) };
        }, id);
        assert.ok(glyph, id + " has a glyph");
        assert.ok(
          Math.abs(glyph.dx) <= 2 && Math.abs(glyph.dy) <= 2,
          id +
            " glyph centre is off its button centre by " +
            JSON.stringify(glyph) +
            " at " +
            size.width +
            "x" +
            size.height,
        );
      }
    });

  // a phone on its side: the chat sits beside the fighter, clear of the top bar, and practice keeps a usable stage
  for (const size of [
    { width: 844, height: 390 },
    { width: 667, height: 375 },
  ])
    await withPage(size, async (page) => {
      await stubViewer(page, null);
      await visit(page, "/?channel=nesszerra", "#rail-tiles .rail-tile");
      const clear = async (when: string) => {
        const stage = await box(page, ".fight-stage");
        const chat = await box(page, ".fight-chat");
        const bar = await box(page, ".topbar");
        const at = when + " at " + size.width + "x" + size.height + ": " + JSON.stringify({ stage, chat, bar });
        assert.ok(stage.x + stage.width <= chat.x, "the chat is beside the stage " + at);
        assert.ok(chat.y >= bar.y + bar.height, "the chat is clear of the top bar " + at);
        assert.ok(chat.y + chat.height <= size.height + 1, "the chat ends on the screen " + at);
        assert.ok(stage.height >= 200, "the stage is at least 200 px tall " + at);
      };
      await page.waitForSelector("#showcase.has-3d"); // the stage is hidden until the 3D view is up
      await clear("on the fighter page");
      await page.evaluate(() => document.getElementById("try-duel")?.click());
      await page.waitForSelector("#showcase.practicing");
      await clear("in practice");
      await noOverflow(page, "practice at " + size.width + "x" + size.height);
    });

  await withPage({ width: 1280, height: 800 }, async (page) => {
    await stubSession(page, null);
    await visit(page, "/?channel=nesszerra", "#rail-tiles .rail-tile");
    const tile = '#rail-tiles .rail-tile[aria-pressed="true"]';
    const t = await box(page, tile);
    const name = await box(page, tile + " .rail-name");
    const rail = await box(page, "#rail");
    assert.ok(
      name.y + name.height <= 800 - 8,
      "the name ends 8 px or more above the window bottom: " + JSON.stringify(name),
    );
    assert.ok(rail.y + rail.height <= 800, "the rail is on the first screen: " + JSON.stringify(rail));
    // the lock-on corners are the picked tile's ::after, inset 4 px and 64 px tall from its top
    assert.ok(name.y >= t.y + 4 + 64, "the name starts below the corners: " + JSON.stringify({ t, name }));
  });

  for (const size of [sizes[0], sizes[1]]) {
    await withPage(size, async (page) => {
      await stubViewer(page, null);
      await visit(page, "/?channel=nesszerra", "#rail-tiles .rail-tile");
      await page.waitForLoadState("networkidle");
      await textHas(
        page,
        "#chat-greet",
        /Pick a fighter, then press Send\./,
        "the signed-in, no-fighter greeting at " + size.name,
      );
      await textIs(page, "#save-status", "", "no second status line with no fighter at " + size.name);
      await countIs(
        page,
        ':text("You don\'t have a saved profile yet")',
        0,
        "no duplicate no-fighter line at " + size.name,
      );
    });
    await withPage(size, async (page) => {
      await stubViewer(page, myFighter({ avatar: "adventurer" }));
      await visit(page, "/?channel=nesszerra", "#rail-tiles .rail-tile");
      await page.waitForLoadState("networkidle");
      await hidden(page, "#chat-greet", "a saved fighter hides the greeting at " + size.name);
      assert.doesNotMatch(
        await text(page, "#save-status"),
        /Pick a fighter, then press Send\./,
        "no Pick line above Saved at " + size.name,
      );
    });
  }

  // The practice duel: signed out and signed in with no record, play to the win, repeat, leave halfway and re-enter,
  // copy both ways, and no request leaves for our API or Twitch while practice runs. Twitch is blocked, and window.open is stubbed.
  const practiceCommand = "!fight @trainingbot";
  const practiceWin = "You win. Practice moves no Elo.";
  const practicePopout = "https://www.twitch.tv/popout/nesszerra/chat";
  const practiceGuard = async (context: BrowserContext) => {
    await context.route(/twitch\.tv|ttvnw|jtvnw/, (r) => r.abort());
    await context.addInitScript(
      "window.__opened = []; window.open = (...args) => { window.__opened.push(args); return null; };",
    );
  };
  // Every request to our API or Twitch the page makes; cleared each time practice starts.
  const practiceLeaks = (page: Page) => {
    const leaks: string[] = [];
    page.on("request", (r) => {
      if (/twitch\.tv|ttvnw|jtvnw|\/api\//.test(r.url())) leaks.push(r.method() + " " + r.url());
    });
    return leaks;
  };
  const practiceShows = (page: Page, text: string) =>
    page.waitForFunction((t: string) => document.body.innerText.includes(t), text, { timeout: 20000 });
  const practiceEnter = async (page: Page, leaks: string[]) => {
    await page.click("#try-duel");
    await visibleIs(page, "#practice-form", true, "practice form shows");
    await visibleIs(page, "#chat-form", false, "chat form hides");
    await visibleIs(page, "#practice-stage", true, "practice stage shows");
    assert.equal(await page.inputValue("#practice-input"), practiceCommand, "the command is prefilled");
    leaks.length = 0;
  };
  const practiceToWin = async (page: Page, leaks: string[]) => {
    await page.click("#practice-send");
    await practiceShows(page, practiceWin);
    assert.deepEqual(leaks, [], "no request leaves while the duel runs");
  };
  const practiceRun = async (page: Page, leaks: string[]) => {
    await visit(page, fighterPage, "#try-duel");
    await page.fill("#chat-line", "draft kept");
    await practiceEnter(page, leaks);
    await practiceToWin(page, leaks);
    await page.click("#practice-back");
    await visibleIs(page, "#chat-form", true, "Back shows the chat form");
    assert.equal(await page.inputValue("#chat-line"), "draft kept", "Back restores the typed draft");
    // leave halfway: Back is pressed while the duel runs
    await practiceEnter(page, leaks);
    await page.click("#practice-send");
    await page.waitForTimeout(1500);
    assert.ok(!(await page.innerText("body")).includes(practiceWin), "the duel is still running after 1.5 s");
    await page.click("#practice-back");
    await visibleIs(page, "#chat-form", true, "Back after leaving halfway shows the chat form");
    assert.equal(await page.inputValue("#chat-line"), "draft kept", "the draft survives leaving halfway");
    await practiceEnter(page, leaks);
    assert.ok(!(await page.innerText("body")).includes(practiceWin), "a new practice starts without the old result");
    await practiceToWin(page, leaks);
    // Fight again: the brief allows it beside or under the copy button; Fight again starts the same duel over with the rival still there.
    const copyBox = await box(page, "#practice-copy"),
      againBox = await box(page, "#practice-again");
    const beside = Math.abs(copyBox.y - againBox.y) < 8;
    const under = againBox.y >= copyBox.y + copyBox.height - 1;
    assert.ok(beside || under, "Fight again sits beside or under the copy button");
    await page.click("#practice-again");
    await visibleIs(page, "#practice-copy", false, "Fight again hides the copy button");
    assert.ok(!(await page.innerText("body")).includes(practiceWin), "Fight again clears the old result");
    await practiceToWin(page, leaks);
    // copy: a granted clipboard, then a refused one; each opens the chat popout
    await page.evaluate(() =>
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: (t: string) => {
            // the test records what was copied
            (window as Window & { __copied?: string }).__copied = t;
            return Promise.resolve();
          },
        },
      }),
    );
    await page.click("#practice-copy");
    await practiceShows(page, "PixFray: Copied. Add a name in chat and press Send.");
    assert.equal(
      // __copied is the field the stub above sets
      await page.evaluate(() => (window as Window & { __copied?: string }).__copied),
      "!fight @",
      "the copy writes !fight @",
    );
    await page.evaluate(() =>
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: () => Promise.reject(new Error("refused")) },
      }),
    );
    await page.click("#practice-copy");
    await practiceShows(page, "PixFray: Couldn't copy. Type !fight @name in chat.");
    assert.deepEqual(
      await page.evaluate("window.__opened"),
      [
        [practicePopout, "_blank", "noopener"],
        [practicePopout, "_blank", "noopener"],
      ],
      "copy opens the chat popout each time",
    );
    await page.click("#practice-back");
    assert.deepEqual(leaks, [], "no request leaves for our API or Twitch during practice");
  };
  await withPage(slow(29, sizes[0]), async (page, context) => {
    await practiceGuard(context);
    await practiceRun(page, practiceLeaks(page));
  });
  await withPage(slow(29, sizes[0]), async (page, context) => {
    await practiceGuard(context);
    await stubViewer(page, myFighter({ registered: false }));
    await practiceRun(page, practiceLeaks(page));
  });
  // Practice opened while a save is on its way: the save still finishes, and Back shows the saved page.
  await withPage(sizes[0], async (page, context) => {
    await practiceGuard(context);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(String(err)));
    await stubViewer(page, myFighter({ registered: false }));
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route("**/api/profile/nesszerra", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await held;
      return route.fulfill({ status: 401, contentType: "application/json", body: '{"error":"signed_out"}' });
    });
    await visit(page, "/?channel=nesszerra", "#rail-tiles .rail-tile");
    await page.click("#save");
    await page.click("#try-duel");
    await visibleIs(page, "#practice-form", true, "practice opens during a save");
    answer();
    await waitText(page, "#save-status", /Your session expired/, { timeout: 5000 });
    await page.click("#practice-back");
    await textHas(page, "#chat-greet", /sign in with Twitch to save it/, "Back shows the signed-out greeting");
    assert.deepEqual(errors, [], "a save that ends during practice throws nothing");
  });
  // Practice opened before the 3D code has loaded: the viewer's fighter is drawn when it arrives, without leaving.
  await withPage(slow(8, sizes[0]), async (page, context) => {
    await practiceGuard(context);
    let load = () => {};
    const held = new Promise<void>((resolve) => (load = resolve));
    await page.route(/\/src\/fighter3d\.ts/, async (route) => {
      await held;
      return route.continue();
    });
    await stubSession(page, null);
    await visit(page, "/?channel=nesszerra", "#rail-tiles .rail-tile");
    await page.click("#try-duel");
    await page.click("#practice-send");
    load();
    await page.waitForSelector("#showcase.has-3d.practicing");
    await waitText(page, "#readout-name", /\S/, { timeout: 5000 });
    await practiceShows(page, practiceWin);
  });
  // Fighters on three other channels: every offer can be reached and the form stays on screen, upright and sideways.
  for (const size of [
    sizes[0],
    sizes[1],
    { name: "390x664", width: 390, height: 664 },
    { name: "844x390", width: 844, height: 390 },
    { name: "667x375", width: 667, height: 375 },
  ])
    await withPage(size, async (page) => {
      await stubViewer(page, null);
      const other = (channel: string) => ({ channel, avatar: "adventurer", color: "#60a5fa", defaultAbility: "heavy" });
      await page.route("**/api/profile/nesszerra/others", (r) =>
        json(r, { fighters: [other("a_quite_long_channel"), other("another_long_channel"), other("third_channel")] }),
      );
      await visit(page, "/?channel=nesszerra", "#others:not([hidden]) button");
      const out = await page.evaluate(() => {
        const onTop = (el: Element) => {
          const r = el.getBoundingClientRect(),
            at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return r.top >= 0 && r.bottom <= innerHeight && (at === el || el.contains(at));
        };
        const save = document.querySelector("#save");
        const buttons = [...document.querySelectorAll("#others button")];
        return {
          send: !!save && onTop(save),
          offers: buttons.map((b) => {
            b.scrollIntoView({ block: "nearest" });
            return onTop(b);
          }),
          sendAfter: !!save && onTop(save),
        };
      });
      await shot(page, "viewer-others-three-" + size.name, false);
      assert.deepEqual(
        out,
        { send: true, offers: [true, true, true], sendAfter: true },
        "three offers and Send at " + size.name,
      );
    });
  // Practice opened before the viewer's profile has loaded: the page still finishes loading behind it.
  await withPage(sizes[0], async (page, context) => {
    await practiceGuard(context);
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(String(err)));
    let load = () => {};
    const held = new Promise<void>((resolve) => (load = resolve));
    await stubViewer(page, async (r) => {
      await held;
      return json(r, myFighter({ registered: true }));
    });
    const board = page.waitForRequest("**/api/leaderboard/nesszerra*");
    await visit(page, "/?channel=nesszerra", "#rail-tiles .rail-tile");
    await page.click("#try-duel");
    await visibleIs(page, "#practice-form", true, "practice opens before the profile");
    load();
    await board; // asked for only after the profile is on the page
    await page.click("#practice-back");
    await visibleIs(page, "#save", true, "Back shows Send");
    assert.deepEqual(errors, [], "a profile that arrives during practice throws nothing");
  });
  // Desktop: the Wearing list shows what the fighter wears; phones leave it out.
  for (const size of [sizes[0], sizes[1]])
    await withPage(size, async (page) => {
      await stubSession(page, null);
      await visit(page, "/?channel=nesszerra", "#rail-tiles .rail-tile");
      await visibleIs(page, "#loadout", size === sizes[0], "the Wearing list at " + size.width);
    });
  // The stage is in view once Send is pressed, at 1280x800 and 390x844; on the phone Send is pressed after scrolling down to the chat.
  const stageInView = async (page: Page, when: string) => {
    const stage = await box(page, ".fight-stage"),
      vh = page.viewportSize()!.height; // newPage sets a viewport
    assert.ok(stage.y >= 0 && stage.y + stage.height <= vh + 1, when + ": " + JSON.stringify(stage));
  };
  for (const s of [{ name: "1280x800", width: 1280, height: 800 }, sizes[1]])
    await withPage(slow(10, s), async (page, context) => {
      await practiceGuard(context);
      const leaks = practiceLeaks(page);
      await visit(page, fighterPage, "#try-duel");
      await practiceEnter(page, leaks);
      if (s.name === "390") await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await practiceToWin(page, leaks);
      await stageInView(page, "the stage is in view on Send at " + s.name);
      await visibleIs(page, "#practice-again", true, "Fight again shows after the win at " + s.name);
    });
  // Send, Copy and Fight again: each label sits in the middle of its button, within 2 px each way, at both widths.
  for (const s of sizes)
    await withPage(slow(10, s), async (page, context) => {
      await practiceGuard(context);
      const leaks = practiceLeaks(page);
      await visit(page, fighterPage, "#try-duel");
      await practiceEnter(page, leaks);
      const offCentre = async (sel: string) => {
        const o = await page.evaluate((target: string) => {
          const button = document.querySelector<HTMLElement>(target);
          if (!button) return null;
          const label = document.createRange();
          label.selectNodeContents(button);
          const t = label.getBoundingClientRect(),
            b = button.getBoundingClientRect();
          return {
            x: (t.left + t.right) / 2 - (b.left + b.right) / 2,
            y: (t.top + t.bottom) / 2 - (b.top + b.bottom) / 2,
          };
        }, sel);
        assert.ok(o, sel + " is on the page");
        assert.ok(
          Math.abs(o.x) <= 2 && Math.abs(o.y) <= 2,
          s.name + ": " + sel + " label is off centre " + JSON.stringify(o),
        );
      };
      await offCentre("#practice-send");
      await practiceToWin(page, leaks);
      await offCentre("#practice-copy");
      await offCentre("#practice-again");
    });
  // Phones: after a win the log ends on the newest line, and that line is visible above the buttons.
  await withPage(slow(9, sizes[1]), async (page, context) => {
    await practiceGuard(context);
    const leaks = practiceLeaks(page);
    await visit(page, fighterPage, "#try-duel");
    await practiceEnter(page, leaks);
    await hidden(page, "#viewer-terms", "viewer terms line stays hidden during practice");
    await practiceToWin(page, leaks);
    const newest = await page.evaluate(() => {
      // index.html always renders #chat-log and #practice-copy, and the win line is in the log, so these `!` are safe.
      const log = document.querySelector<HTMLElement>("#chat-log")!;
      // The log always holds the win line after a win, so it has a last child.
      const newestLine = log.lastElementChild!;
      const last = newestLine.getBoundingClientRect();
      const top = log.getBoundingClientRect();
      // #practice-copy is in index.html and was shown by the win, so the lookup finds it.
      const copy = document.querySelector<HTMLElement>("#practice-copy")!.getBoundingClientRect();
      return {
        text: newestLine.textContent,
        visible: last.top >= top.top && last.bottom <= Math.min(top.bottom, copy.top),
      };
    });
    assert.equal(newest.text, practiceWin, "the log ends on the win line");
    assert.ok(newest.visible, "the win line is visible above the buttons");
  });
  // 1280: the "On stream" preview keeps its height in practice, so the chat panel does not jump.
  await withPage(sizes[0], async (page, context) => {
    await practiceGuard(context);
    await visit(page, fighterPage, "#try-duel");
    const figure = () =>
      page.evaluate(() => {
        // index.html always renders the preview figure, so this `!` is safe.
        const fig = document.querySelector<HTMLElement>(".fight-chat .preview")!;
        // index.html always renders the preview canvas, so this `!` is safe.
        const canvas = document.querySelector<HTMLElement>("#preview")!;
        return { figure: fig.getBoundingClientRect().height, canvas: canvas.getBoundingClientRect().height };
      });
    const outside = await figure();
    await practiceEnter(page, practiceLeaks(page));
    const inside = await figure();
    assert.ok(
      Math.abs(outside.figure - inside.figure) <= 1,
      "the preview keeps its height in practice: " + JSON.stringify({ outside, inside }),
    );
    assert.equal(inside.canvas, 230, "the preview canvas stays 230 px in practice");
  });
  // Phones: the roll line sits on its own full-width line above the two HP plates, and each gap is 8 px or more at 390 and 320.
  for (const s of [sizes[1], { name: "320", width: 320, height: 640 }])
    await withPage(s, async (page, context) => {
      await practiceGuard(context);
      await visit(page, fighterPage, "#try-duel");
      await practiceEnter(page, practiceLeaks(page));
      const roll = await box(page, "#practice-roll"),
        kai = await box(page, "#practice-hp-kai"),
        rin = await box(page, "#practice-hp-rin");
      assert.ok(
        kai.y - (roll.y + roll.height) >= 8,
        s.name + ": the roll is 8 px or more above the plates: " + JSON.stringify({ roll, kai }),
      );
      assert.ok(
        rin.x - (kai.x + kai.width) >= 8,
        s.name + ": the plates are 8 px or more apart: " + JSON.stringify({ kai, rin }),
      );
      // the hit number shows clear of the roll line and the HP number, not under either
      await page.click("#practice-send");
      await page.waitForSelector("#practice-hp-rin em:not([hidden])");
      const hit = await box(page, "#practice-hp-rin em"),
        hp = await box(page, "#practice-hp-rin > span"),
        line = await box(page, "#practice-roll");
      assert.ok(
        hit.y >= line.y + line.height && hit.x >= hp.x + hp.width,
        s.name + ": the hit number is readable: " + JSON.stringify({ hit, hp, line }),
      );
    });
  // 1a: at each size, the two fighters' boxes never overlap, each is at least half as wide as tall, and both stay on the canvas, before Send and at every tenth of a second of the duel
  for (const size of [sizes[0], sizes[1], { name: "390x664", width: 390, height: 664 }]) {
    await withPage(slow(13, size), async (page) => {
      const leaks = practiceLeaks(page);
      await visit(page, fighterPage, "#try-duel");
      await practiceEnter(page, leaks);
      const css = await page.evaluate(() => {
        const r = document.querySelector("#preview3d")?.getBoundingClientRect();
        return { width: r?.width ?? 0, height: r?.height ?? 0 };
      });
      const samples = await page.evaluate(async (canvasCss: { width: number; height: number }) => {
        type Box = { x0: number; y0: number; x1: number; y1: number };
        type Sample = { at: string; kai: Box | null; rival: Box | null };
        // the path is in a variable: TypeScript cannot resolve a browser-served module path
        const modulePath = "/src/fighter3d.ts";
        const { createFighter3D } = await import(modulePath);
        const look = (seed: number) => {
          const body = document.createElement("canvas");
          body.width = 32;
          body.height = 48;
          const g = body.getContext("2d")!; // a 2D context is always available in the browser
          g.fillStyle = "hsl(" + seed * 60 + " 70% 50%)";
          g.fillRect(4, 4, 24, 40);
          return { key: "look" + seed, body, frameH: 48, pet: null, petH: 0 };
        };
        // a stand-in look at the dashboard's preview size and zoom
        const canvas = document.createElement("canvas");
        canvas.style.cssText = `position: fixed; top: 0; left: 0; width: ${canvasCss.width}px; height: ${canvasCss.height}px`;
        document.body.appendChild(canvas);
        const f = createFighter3D(canvas, { zoom: 1.2 });
        f.set(look(1));
        f.setRival(look(2));
        const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
        const out: Sample[] = [];
        // Both fighters are built first: 1.5 s and 60 frames, as a slow machine draws few a second. screen() measures a
        // body on its first call and keeps that size, so an earlier call would keep the scattered cubes' size.
        await wait(1500);
        for (let i = 0; i < 60; i++) await new Promise((r) => requestAnimationFrame(r));
        // then the camera settles on the duel framing: the rival's box holds still
        for (let i = 0, still = 0, last = ""; i < 60 && still < 4; i++) {
          await wait(250);
          const b = f.screen().rival,
            now = b ? [b.x0, b.y0, b.x1, b.y1].map(Math.round).join() : "";
          still = now && now === last ? still + 1 : 0;
          last = now;
        }
        out.push({ at: "before Send", ...f.screen() });
        for (let i = 0; i < 70; i++) {
          f.duel(i / 10);
          await wait(60);
          out.push({ at: (i / 10).toFixed(1) + " s", ...f.screen() });
        }
        return out;
      }, css);
      assert.ok(
        samples.some((s) => s.rival !== null),
        "the rival is on the canvas during the duel at " + size.name,
      );
      for (const s of samples) {
        for (const [who, b] of [
          ["kai", s.kai],
          ["rival", s.rival],
        ] as const) {
          if (!b) continue;
          assert.ok(
            b.x0 >= 0 && b.y0 >= 0 && b.x1 <= css.width && b.y1 <= css.height,
            who + " stays on the canvas at " + size.name + " " + s.at,
          );
          assert.ok(
            b.x1 - b.x0 >= (b.y1 - b.y0) / 2,
            who + " is at least half as wide as tall at " + size.name + " " + s.at,
          );
        }
        if (s.kai && s.rival) {
          const overlapX = Math.min(s.kai.x1, s.rival.x1) - Math.max(s.kai.x0, s.rival.x0);
          const overlapY = Math.min(s.kai.y1, s.rival.y1) - Math.max(s.kai.y0, s.rival.y0);
          assert.ok(overlapX <= 0 || overlapY <= 0, "the two fighters do not overlap at " + size.name + " " + s.at);
        }
      }
    });
  }

  // 1d: on a phone, practice is its own screen. The tabs hide, the page opens at the top, the stage is not sticky and fills the room between the title and the chat; Back restores the tabs, the open tab and the scroll position.
  await withPage(sizes[1], async (page) => {
    const leaks = practiceLeaks(page);
    await visit(page, fighterPage, "#try-duel");
    // the page scrolls itself to the fighter once its state loads (save.ts), so wait for the position to hold still before and after each scroll
    const settle = async () => {
      let last = await page.evaluate(() => scrollY);
      for (let i = 0; i < 20; i++) {
        await page.waitForTimeout(300);
        const now = await page.evaluate(() => scrollY);
        if (now === last) break;
        last = now;
      }
      return last;
    };
    await settle();
    // a fixed scroll, so the Back check always has a real position to bring back
    await page.evaluate(() => window.scrollTo(0, 400));
    // the click on Try scrolls the button into view when it sits under the fold, so bring it into view here and read the position it will be entered from
    await page.locator("#try-duel").scrollIntoViewIfNeeded();
    const scrolled = await settle();
    assert.ok(scrolled > 0, "the page is scrolled down before practice opens");
    await practiceEnter(page, leaks);
    assert.equal(await page.evaluate(() => scrollY), 0, "practice opens at the top of the page");
    await visibleIs(page, ".tabs", false, "the tabs hide in practice on a phone");
    const layout = await page.evaluate(() => {
      const stage = document.querySelector("#showcase");
      const h1 = document.querySelector("#hero-title")?.getBoundingClientRect();
      const chat = document.querySelector(".fight-chat")?.getBoundingClientRect();
      const box = stage?.getBoundingClientRect();
      return {
        position: stage ? getComputedStyle(stage).position : "",
        stageTop: box?.top ?? 0,
        stageBottom: box?.bottom ?? 0,
        titleBottom: h1?.bottom ?? 0,
        chatTop: chat?.top ?? 0,
      };
    });
    assert.notEqual(layout.position, "sticky", "the practice stage is not sticky on a phone");
    assert.ok(layout.stageTop >= layout.titleBottom, "the stage starts below the title");
    assert.ok(layout.chatTop - layout.stageBottom <= 16, "the stage fills the room above the chat panel");
    await page.click("#practice-back");
    await visibleIs(page, ".tabs", true, "Back restores the tabs");
    assert.equal(
      await page.getAttribute("#tab-fighter", "aria-selected"),
      "true",
      "the open tab is still the fighter tab",
    );
    assert.equal(await page.evaluate(() => scrollY), scrolled, "Back restores the scroll position");
  });

  // Disposal: a rival still walking off when a look is swapped in neither leaks nor flashes. 5 cycles return the GPU counts to the start.
  await withPage(slow(22, sizes[0]), async (page) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(base + fighterPage);
    await page.waitForTimeout(1500);
    const run = await page.evaluate(async () => {
      // the path is in a variable: TypeScript cannot resolve a browser-served module path
      const modulePath = "/src/fighter3d.ts";
      const { createFighter3D } = await import(modulePath);
      const look = (seed: number) => {
        const body = document.createElement("canvas");
        body.width = 32;
        body.height = 48;
        const g = body.getContext("2d")!; // a 2D context is always available in the browser
        g.fillStyle = "hsl(" + seed * 60 + " 70% 50%)";
        g.fillRect(4, 4, 24, 40);
        g.fillStyle = "#222";
        g.fillRect(10, 8 + seed * 2, 4 + seed, 4);
        return { key: "look" + seed, body, frameH: 48, pet: null, petH: 0 };
      };
      // a fixed 160px canvas at the top-left, so the fighter's frame loop runs while it is in view
      const canvas = document.createElement("canvas");
      canvas.width = 160;
      canvas.height = 160;
      canvas.style.cssText = "position: fixed; top: 0; left: 0; width: 160px; height: 160px";
      document.body.appendChild(canvas);
      const f = createFighter3D(canvas);
      const A = look(1),
        B = look(2),
        R = look(3);
      const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
      const cycle = async (i: number) => {
        f.setRival(R);
        f.duel(0);
        await wait(200);
        f.duel(null);
        f.setRival(null);
        await wait(50);
        f.set(i % 2 ? A : B); // the look is swapped while the rival is still walking off
        const mid = f.memory();
        await wait(1200);
        for (let n = 0; n < 50 && f.memory().leaving; n++) await wait(100); // a slow machine draws the exit late
        return { i, mid, after: f.memory() };
      };
      f.set(A);
      await wait(1500);
      // Warm up first: a slow machine uploads late and drops the bloom pass after 50 slow frames, which changes the
      // counts once. The start is two cycles in a row with the same counts, 120 frames in. A leak never gets there.
      let frames = 0;
      const count = () => {
        frames++;
        requestAnimationFrame(count);
      };
      requestAnimationFrame(count);
      let start = f.memory(),
        steady = false;
      const cycles: Awaited<ReturnType<typeof cycle>>[] = [];
      const measure = async () => {
        steady = false;
        cycles.length = 0;
        for (let i = 0; i < 40 && !steady; i++) {
          const { after } = await cycle(i);
          steady = frames >= 120 && JSON.stringify(after) === JSON.stringify(start);
          start = after;
        }
        for (let i = 0; i < 5; i++) cycles.push(await cycle(i));
        f.set(A);
        await wait(1500);
      };
      await measure();
      // The bloom pass can also drop during the 5 cycles, on a machine right at the limit: count once more without it.
      if (f.memory().slow !== start.slow) await measure();
      return { steady, start, end: f.memory(), cycles };
    });
    assert.deepEqual(errors, [], "no page errors during the disposal cycles");
    assert.ok(run.steady, "the counts hold still before the 5 cycles: " + JSON.stringify(run.start));
    assert.deepEqual(run.end, run.start, "back to the start counts after 5 cycles");
    for (const c of run.cycles) {
      assert.equal(c.after.geometries, run.start.geometries, "geometries return to the start in cycle " + c.i);
      assert.equal(c.after.textures, run.start.textures, "textures return to the start in cycle " + c.i);
      assert.equal(c.after.leaving, 0, "nothing is left walking off after cycle " + c.i);
      assert.equal(c.mid.rivalsLeaving, 1, "cycle " + c.i + " swapped the look with a rival walking off");
    }
  });
  // With reduced motion the duel's result shows at once.
  await withPage(sizes[0], async (page) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(base + "/play/");
    // read in the same step as the click, so a duel that plays out first fails here
    const shown = await page.evaluate(() => {
      document.querySelector<HTMLButtonElement>("#send")!.click(); // the page has this button
      return document.querySelector("#roll")!.textContent; // and this line
    });
    assert.match(shown, /^kai wins/);
  });
  // Stream setup: the sample stream, the test chat and the picks that talk back there. Each test here blocks the Twitch
  // hosts and records any request that leaves the dev server.
  type SetupState = { overlays: number; refuse: boolean; current: Loose }; // Loose: the config the mock saves into
  const newState = (): SetupState => ({ overlays: 0, refuse: false, current: config });
  // A picture that says it is ready but never answers. It counts the demoDuel messages it gets in dataset.got.
  const QUIET =
    '<!doctype html><html data-got="0"><script>addEventListener("message", (e) => { if (e.data && e.data.demoDuel) document.documentElement.dataset.got = String(Number(document.documentElement.dataset.got) + 1); }); parent.postMessage({ demoReady: true }, location.origin);</script></html>';
  const waitPicture = async (page: Page) => {
    await page.locator("#sample-stage").scrollIntoViewIfNeeded();
    await page.waitForSelector("#sample-frame[data-ready]"); // set when the picture says it listens for duels
  };
  const pictureFrame = async (page: Page) => {
    const handle = await page.locator("#sample-frame").elementHandle();
    const frame = await handle?.contentFrame();
    assert.ok(frame, "the picture has a frame");
    return frame;
  };
  // Opens Stream setup (step 2 open when the bot has joined) as a mod, with the picture loaded unless picture is false.
  const openSetup = async (page: Page, context: BrowserContext, state: SetupState, picture = true) => {
    const externals: string[] = [];
    await context.route(/twitch\.tv|ttvnw|jtvnw/, (r) => r.abort());
    page.on("request", (req) => {
      if (!req.url().startsWith(base) && !req.url().startsWith("data:")) externals.push(req.url());
    });
    const posts = await stubAdmin(page, {
      lb: board,
      snapshot: () => ({
        ...botSite,
        chatStatus: chatOn({ source: "twitch", createdAt: now }),
        overlays: state.overlays,
        firstOverlayAt: state.overlays ? now : 0,
        config: state.current,
      }),
      post: (body, r) => {
        if (state.refuse) return json(r, { error: "Config is locked by another mod" }, 409);
        state.current = { ...state.current, ...body.payload.patch };
        return undefined;
      },
    });
    await visit(page, "/admin/", "#app:not([hidden])");
    await page.click("#tab-chat");
    await page.waitForSelector("#check-overlay");
    if (picture) await waitPicture(page);
    return { posts, externals };
  };
  const logLines = (page: Page) =>
    page.evaluate(() =>
      [...document.querySelectorAll("#test-log p")].map((p) => {
        const who = p.querySelector("b");
        return { who: who?.textContent ?? "", tone: who?.className ?? "", text: p.textContent ?? "" };
      }),
    );
  // Look 3 and 4: the bot's lines take the bot colour, and Bean and Mochi keep theirs.
  const checkTones = async (page: Page, label: string) => {
    const want: Record<string, string> = { PixFray: "n-bot", Bean: "n-you", Mochi: "n-kai" };
    for (const line of await logLines(page)) {
      const name = line.who.replace(/:$/, "");
      if (name) assert.equal(line.tone, want[name], label + ": the tone of the " + name + " line");
    }
  };
  const countLines = async (page: Page, needle: string) =>
    (await logLines(page)).filter((line) => line.text.includes(needle)).length;

  // B1 at 1280x800 with step 2 open: the tile, the waiting status, the picture and the test chat fit, and the right
  // column sticks under the topbar.
  await withPage({ width: 1280, height: 800 }, async (page, context) => {
    await openSetup(page, context, newState());
    await textIs(page, "#setup-title", "Stream setup for nesszerra", "B1: the h1 names the channel");
    await visibleIs(page, "#obs-drag", true, "B1: the tile is shown");
    await textHas(page, "#live", /Waiting for OBS/, "B1: the status waits for OBS");
    await textHas(
      page,
      "#obs-drop-note",
      /^Drop it on the preview in OBS and click Yes when OBS asks\./,
      "B1: the drop note",
    );
    await attrHas(page, "#test-input", "class", /chat-line/);
    const topbar = await box(page, ".topbar");
    const tile = await box(page, "#obs-drag .obs-tile");
    const title = await box(page, "#check-title");
    const intro = await box(page, "#check-intro");
    const live = await box(page, "#live");
    const note = await box(page, "#obs-drop-note");
    const stage = await box(page, "#sample-stage");
    const frame = await box(page, "#sample-frame");
    const side = await box(page, ".setup-side");
    const send = await box(page, "#test-send");
    const drag = await box(page, "#obs-drag");
    assert.equal(await page.evaluate(() => window.scrollY), 0, "B1: the page starts unscrolled");
    assert.ok(Math.abs(tile.height - 132) < 1, "B1: the tile is 132px high, it is " + tile.height);
    assert.ok(tile.width >= drag.width - 2, "B1: the tile fills its step column, " + tile.width + " of " + drag.width);
    // The section rail narrows the column at 1280, so the intro takes its own line; the promise is that the head
    // stays two short lines, so the checklist keeps its place on the first screen.
    assert.ok(
      intro.y >= title.y && intro.y + intro.height <= title.y + 60,
      `B1: the head stays under two lines, title at ${title.y}, intro ends ${intro.y + intro.height}`,
    );
    assert.ok(note.x >= live.x + live.width - 1, "B1: the drop note sits right of #live");
    assert.ok(Math.abs(note.y - live.y) < 24, "B1: the drop note is on #live's row");
    assert.ok(Math.abs(stage.width / stage.height - 16 / 9) < 0.03, "B1: the picture is 16:9");
    const fits = (name: string, b: { y: number; height: number }) =>
      assert.ok(b.y >= 0 && b.y + b.height <= 800, "B1: the " + name + " ends at " + (b.y + b.height) + ", past 800");
    fits("tile", tile);
    fits("picture", frame);
    fits("test chat Send", send);
    fits("right column", side);
    const topBottom = topbar.y + topbar.height;
    await page.evaluate(() => window.scrollTo(0, 400));
    await page.waitForFunction(() => window.scrollY >= 300);
    const stuck = await box(page, ".setup-side");
    assert.ok(
      Math.abs(stuck.y - topBottom) <= 1,
      "B1: the right column sticks under the topbar at " + topBottom + ", it is at " + stuck.y,
    );
  });

  // Pick groups: every group fits its column, no two tiles or columns overlap, a group's tiles stay in one row and
  // every tile is tall enough, at 390, 1101, 1280 and 1440 wide. The two bot picks stay on Stream setup; fighter size
  // and the banner are the Control room's segmented groups.
  for (const width of [390, 1101, 1280, 1440])
    await withPage({ width, height: 800 }, async (page, context) => {
      await openSetup(page, context, newState());
      await visibleIs(page, "#picks", true, "picks " + width + ": the picks show");
      // one measure pass over a container: the boxes that hold a group, the groups and their tiles
      const measure = (root: string, tileMin: number) =>
        page.evaluate(
          ([sel, min]) => {
            const rect = (el: Element) => {
              const r = el.getBoundingClientRect();
              return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height };
            };
            const shown = (list: string) =>
              [...document.querySelectorAll<HTMLElement>(sel + " " + list)].filter(
                (el) => el.getClientRects().length > 0,
              );
            const holder = (el: Element) => el.closest("fieldset, .cr-item");
            // a column is named by its legend or its row label; a tile by the text it shows
            const head = (el: Element) =>
              el.matches("fieldset, .cr-item")
                ? (el.querySelector("legend, .cr-row > span")?.textContent?.trim() ?? "")
                : (el.textContent?.trim().replace(/\s+/g, " ") ?? "");
            return {
              min,
              columns: shown("fieldset, .cr-item").map((el) => ({ name: head(el), ...rect(el) })),
              groups: shown(".picks, .cr-seg").map((el) => ({
                name: holder(el)?.querySelector("legend, .cr-row > span")?.textContent?.trim() ?? "",
                rows: new Set([...el.querySelectorAll("label")].map((t) => Math.round(t.getBoundingClientRect().top)))
                  .size,
                column: holder(el) ? rect(holder(el) as Element) : null, // the box that holds the group
                ...rect(el),
              })),
              tiles: shown(".picks label.pick, .cr-seg label").map((el) => ({ name: head(el), ...rect(el) })),
            };
          },
          [root, tileMin] as const,
        );
      type Desk = Awaited<ReturnType<typeof measure>>;
      const overlaps = (a: { left: number; right: number; top: number; bottom: number }, b: typeof a) =>
        a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      const check = (label: string, geometry: Desk) => {
        assert.ok(geometry.tiles.length >= 4, label + ": the four or more tiles show");
        geometry.tiles.forEach((a, i) =>
          geometry.tiles.slice(i + 1).forEach((b) => {
            assert.ok(!overlaps(a, b), label + ": tile " + a.name + " overlaps tile " + b.name);
          }),
        );
        geometry.columns.forEach((a, i) =>
          geometry.columns.slice(i + 1).forEach((b) => {
            assert.ok(!overlaps(a, b), label + ": column " + a.name + " overlaps " + b.name);
          }),
        );
        assert.ok(geometry.groups.length >= 2, label + ": the groups show");
        for (const group of geometry.groups) {
          assert.ok(group.column, label + ": a group sits in its box");
          assert.ok(
            group.left >= group.column.left - 0.5 && group.right <= group.column.right + 0.5,
            label +
              ": a group runs past its column, " +
              group.name +
              " " +
              group.left +
              "-" +
              group.right +
              ", column " +
              group.column.left +
              "-" +
              group.column.right,
          );
          assert.equal(group.rows, 1, label + ": " + group.name + " keeps its tiles in one row");
        }
        for (const tile of geometry.tiles)
          assert.ok(tile.height >= geometry.min, label + ": tile " + tile.name + " is " + tile.height + " px high");
      };
      check("picks " + width, await measure("#picks", 44));
      await page.click("#tab-live");
      await visibleIs(page, "#cr-size-picks", true, "control room " + width + ": the Overlay box shows");
      check("control room " + width, await measure(".cr-overlay", width <= 900 ? 44 : 36));
      await countIs(page, ".cr-overlay .cr-seg", 2, "the Overlay box holds the size and banner groups");
    });

  // B3: two duels in a row play Bean against Mochi in the picture, Bean wins both, and nothing leaves the page.
  // Look 3: the bot's result line takes the bot colour.
  await withPage(slow(16, { width: 1280, height: 800 }), async (page, context) => {
    const { externals } = await openSetup(page, context, newState());
    await textHas(
      page,
      "#test-log",
      /^PixFray: Type a command\. It plays in the picture above, not on your stream\./,
      "B3: the first test-chat line",
    );
    for (const n of [1, 2]) {
      await page.click("#test-send");
      if (n === 1) {
        await page.click("#test-send");
        await textHas(page, "#test-hint", /^Wait for the duel to end\.$/, "B3: a send during a duel waits");
      }
      await page.waitForFunction(
        (want) =>
          [...document.querySelectorAll("#test-log p")].filter((p) =>
            (p.textContent ?? "").includes("PixFray: Bean beat Mochi."),
          ).length >= want,
        n,
        { timeout: 60000 },
      );
      await textIs(page, "#test-send", "Send again", "B3: the button reads Send again after duel " + n);
    }
    assert.equal(await countLines(page, "Bean: !fight @Mochi"), 2, "B3: two Bean commands");
    assert.equal(await countLines(page, "Mochi: !accept"), 2, "B3: two accepts");
    await checkTones(page, "B3");
    assert.deepEqual(externals, [], "B3: no request left the dev server");
  });

  // B4: only the demo picture plays a test duel. The live overlay ignores {demoDuel:true} from its parent, from a
  // sibling window, and from another origin (this server under its other local name).
  await withPage(slow(32, { width: 1280, height: 800 }), async (page, context) => {
    await context.route(/twitch\.tv|ttvnw|jtvnw/, (r) => r.abort());
    const overlayUrl = base + "/overlay.html?channel=nesszerra&arena=1&size=64&cap=6";
    const listen = () => {
      document.body.dataset.done = "{}";
      window.addEventListener("message", (e) => {
        const name = [...document.querySelectorAll("iframe")].find((f) => f.contentWindow === e.source)?.dataset.probe;
        if (!name || !e.data?.demoDuelDone) return;
        const seen: Record<string, number> = JSON.parse(document.body.dataset.done ?? "{}");
        seen[name] = (seen[name] ?? 0) + 1;
        document.body.dataset.done = JSON.stringify(seen);
      });
    };
    const addProbe = (p: Page, name: string, src: string) =>
      p.evaluate(
        ({ name, src }: { name: string; src: string }) =>
          new Promise<void>((resolve) => {
            const f = document.createElement("iframe");
            f.dataset.probe = name;
            f.src = src;
            f.addEventListener("load", () => resolve());
            document.body.appendChild(f);
          }),
        { name, src },
      );
    const sendTo = (name: string) =>
      page.evaluate((name) => {
        document
          .querySelector<HTMLIFrameElement>('iframe[data-probe="' + name + '"]')
          ?.contentWindow?.postMessage({ demoDuel: true }, "*");
      }, name);
    const doneCounts = async (p: Page) => {
      const counts: Record<string, number> = JSON.parse((await p.evaluate(() => document.body.dataset.done)) ?? "{}");
      return counts;
    };
    await visit(page, "/", "body");
    await page.evaluate(listen);
    await addProbe(page, "live", overlayUrl);
    await addProbe(page, "demo", overlayUrl + "&demo=1");
    await sendTo("live");
    await page.waitForTimeout(4000);
    assert.equal((await doneCounts(page)).live ?? 0, 0, "B4: the live overlay plays nothing for {demoDuel:true}");
    await page.evaluate(() => {
      const sibling = document.createElement("iframe");
      sibling.dataset.sibling = "1";
      document.body.appendChild(sibling);
    });
    const siblingHandle = await page.locator("iframe[data-sibling]").elementHandle();
    const siblingFrame = await siblingHandle?.contentFrame();
    assert.ok(siblingFrame, "B4: the sibling window exists");
    await siblingFrame.evaluate(() => {
      parent.document
        .querySelector<HTMLIFrameElement>('iframe[data-probe="demo"]')
        ?.contentWindow?.postMessage({ demoDuel: true }, "*");
    });
    await page.waitForTimeout(4000);
    assert.equal((await doneCounts(page)).demo ?? 0, 0, "B4: a message from a sibling window is ignored in demo mode");
    const other = await context.newPage();
    const elsewhere = new URL("/", base);
    elsewhere.hostname = elsewhere.hostname === "localhost" ? "127.0.0.1" : "localhost";
    assert.notEqual(elsewhere.origin, new URL(base).origin, "B4: the other page has another origin");
    await other.goto(elsewhere.href);
    await other.waitForSelector("body");
    await other.evaluate(listen);
    await addProbe(other, "demo", overlayUrl + "&demo=1");
    await other.waitForTimeout(2000);
    await other.evaluate(() => {
      document
        .querySelector<HTMLIFrameElement>('iframe[data-probe="demo"]')
        ?.contentWindow?.postMessage({ demoDuel: true }, "*");
    });
    await other.waitForTimeout(4000);
    assert.equal((await doneCounts(other)).demo ?? 0, 0, "B4: a message from another origin is ignored in demo mode");
    await other.close();
    await sendTo("demo");
    // a random duel is on by now; the scripted one stops it, so it still ends inside the test chat's time limit
    await page.waitForFunction(() => Number(JSON.parse(document.body.dataset.done ?? "{}").demo) >= 1, undefined, {
      timeout: DUEL_TIMEOUT_MS,
    });
  });

  // B5: the picks save, and a failed save puts the pick back with a message and no chat line. Fighter size and Duel
  // sounds now sit in the Control room's Overlay box: the size pick saves the channel setting and moves the slider,
  // the picks and the picture, and the sound switch saves on its own.
  await withPage({ width: 1280, height: 800 }, async (page, context) => {
    const state = newState();
    state.refuse = true;
    const { posts } = await openSetup(page, context, state);
    const pick = (name: string, value: string, where = "#picks") =>
      where + ' label:has(input[name="' + name + '"][value="' + value + '"])';
    const save = async (sel: string) => {
      await Promise.all([
        page.waitForResponse((res) => res.request().method() === "POST" && res.url().includes("/api/admin/nesszerra")),
        page.click(sel),
      ]);
    };
    await save(pick("pick-loot", "lively"));
    await waitText(page, "#picks-status", /Couldn't save/, { timeout: 10000 });
    await checkedIs(
      page,
      'input[name="pick-loot"][value="chill"]',
      true,
      "B5: the failed loot pick goes back to chill",
    );
    await save(pick("pick-reply", "short"));
    await waitText(page, "#picks-status", /Couldn't save/, { timeout: 10000 });
    await checkedIs(
      page,
      'input[name="pick-reply"][value="full"]',
      true,
      "B5: the failed reply pick goes back to full",
    );
    // Duel sounds is a switch in the Overlay box now, so its failed save speaks through its own status, not the chat.
    await page.click("#tab-live");
    await save("#switch-overlaySound");
    await waitText(page, "#switch-overlaySound-status", /Couldn't save/, { timeout: 10000 });
    await checkedIs(page, "#switch-overlaySound", false, "B5: the failed sound switch goes back to off");
    await save(pick("pick-size", "96", "#cr-size-picks"));
    await waitText(page, "#cr-size-status", /Couldn't save/, { timeout: 10000 });
    await checkedIs(
      page,
      '#cr-size-picks input[name="pick-size"][value="60"]',
      true,
      "B5: the failed size pick goes back to medium",
    );
    assert.equal(await countLines(page, "Duel sounds"), 0, "B5: a failed save says nothing in the chat");
    state.refuse = false;
    await save("#switch-overlaySound");
    await waitText(page, "#switch-overlaySound-status", /^Duel sounds on\./, { timeout: 10000 });
    assert.deepEqual(posts.at(-1)?.payload.patch, { overlaySound: true }, "B5: the switch saves its own field");
    assert.equal(typeof posts.at(-1)?.payload.baseVersion, "number", "B5: a switch save sends the version it read");
    await save(pick("pick-size", "96", "#cr-size-picks"));
    await waitText(page, "#cr-size-status", /^Saved\. Character size: large \(96px\)\.$/, { timeout: 10000 });
    assert.deepEqual(
      posts.slice(-1).map((b) => b.payload.patch),
      [{ overlaySize: 96 }],
      "B5: the size pick saves the channel setting once",
    );
    assert.equal(posts.at(-1)?.payload.baseVersion, undefined, "B5: a pick sends no baseVersion");
    await valueIs(page, "#size", "96", "B5: the size pick moves the slider");
    await textIs(page, "#size-label", "96px", "B5: and its label");
    await attrHas(page, "#demo", "href", /size=96$/);
    await page.click("#tab-chat");
    await save(pick("pick-loot", "lively"));
    await waitText(page, "#picks-status", /^Saved\. Bot posts: loot every 15 min\.$/, { timeout: 10000 });
    await save(pick("pick-reply", "short"));
    await waitText(page, "#picks-status", /^Saved\. Bot replies: compact\.$/, { timeout: 10000 });
    await attrHas(page, "#sample-frame", "src", /size=96/); // B5: the size pick reloads the picture at 96
    assert.deepEqual(
      posts.slice(-2).map((b) => b.payload.patch),
      [{ lootEveryMin: 15, reminderMin: 30 }, { botCompact: true }],
      "B5: the saved picks, in order",
    );
    await textHas(
      page,
      "#test-log",
      /PixFray: The bot posts loot every 15 minutes, with a !fray reminder\./,
      "B5: the loot line",
    );
    await textHas(page, "#test-log", /PixFray: Bot replies are compact\./, "B5: the reply line");
    await textHas(page, "#test-log", /PixFray: Characters are large\./, "B5: the size line");
    const lines = await logLines(page);
    assert.equal(
      lines.find((line) => line.text.includes("Bot replies are compact"))?.tone,
      "n-bot",
      "B5: the pick line takes the bot tone",
    );
    await checkTones(page, "B5");
  });

  // Behaviour: the duel waits for the picture (lazy). The 0.7 s accept and the 20 s timeout run on a fake clock, so no test
  // sleeps for them. A late demoDuelDone after the timeout adds no line and does not finish the duel that starts next.
  // A size change mid-duel ends that duel and leaves the page ready for the next one.
  const ANSWERS =
    '<!doctype html><html><script>addEventListener("message", (e) => { if (e.data && e.data.demoDuel) setTimeout(() => parent.postMessage({ demoDuelDone: true }, location.origin), 300); }); parent.postMessage({ demoReady: true }, location.origin);</script></html>';
  // The picture's size, as the frame's own URL says it (the picture reloads when the size changes).
  const waitPictureSize = (page: Page, size: string) =>
    page.waitForFunction((want) => {
      const win = document.querySelector<HTMLIFrameElement>("#sample-frame")?.contentWindow;
      return (
        win?.location.pathname === "/overlay.html" &&
        win.location.search.includes("size=" + want + "&") === true &&
        document.querySelector("#sample-frame[data-ready]") !== null
      );
    }, size);
  // (b) !fight before the picture has loaded: the hint asks for a scroll and resend, the input stays usable, and the
  // send works once the picture arrives. The picture request is held until the test answers it.
  await withPage({ width: 1280, height: 800 }, async (page, context) => {
    let hold: (route: Route) => void = () => {};
    const held = new Promise<Route>((resolve) => {
      hold = resolve;
    });
    await context.route(
      (url) => url.pathname === "/overlay.html" && url.searchParams.get("demo") === "1",
      (r) => hold(r),
    );
    await openSetup(page, context, newState(), false);
    await page.click("#test-send");
    await textHas(
      page,
      "#test-hint",
      /^The picture hasn't loaded yet\. Scroll to it, then send again\.$/,
      "(b) the hint asks for a scroll and a resend",
    );
    assert.equal(await countLines(page, "Bean: !fight"), 0, "(b) no duel started before the picture loaded");
    await disabledIs(page, "#test-input", false, "(b) the input is usable before the picture loads");
    await page.fill("#test-input", "!fight @Mochi");
    await valueIs(page, "#test-input", "!fight @Mochi", "(b) the input takes a command before the picture loads");
    await page.locator("#sample-stage").scrollIntoViewIfNeeded();
    await (await held).fulfill({ contentType: "text/html", body: ANSWERS });
    await waitPicture(page);
    await page.click("#test-send");
    await waitText(page, "#test-log", /PixFray: Bean beat Mochi\. Viewers see fights like this\./, { timeout: 30000 });
    await disabledIs(page, "#test-input", false, "(b) the input is usable after the duel");
  });
  // (a) a late demoDuelDone after the 20 s timeout adds no line and does not finish the duel that starts next.
  await withPage({ width: 1280, height: 800 }, async (page, context) => {
    await page.clock.install();
    await context.route("**/overlay.html*", (r) => r.fulfill({ contentType: "text/html", body: QUIET }));
    await openSetup(page, context, newState());
    const picture = await pictureFrame(page);
    await page.click("#test-send");
    await page.clock.fastForward(ACCEPT_MS);
    assert.equal(await countLines(page, "Mochi: !accept"), 1, "(a) Mochi accepts after the accept delay");
    await page.clock.fastForward(DUEL_TIMEOUT_MS);
    await waitText(page, "#test-log", /PixFray: The picture didn't play\. Reload the page to try again\./, {
      timeout: 5000,
    });
    assert.equal(
      await picture.evaluate(() => document.documentElement.dataset.got),
      "1",
      "(a) the duel sent one demoDuel",
    );
    await textIs(page, "#test-send", "Send", "(a) the button is back to Send after the timeout");
    await page.click("#test-send");
    await waitText(page, "#test-log", /The picture is still finishing the last duel\./, { timeout: 5000 });
    const beforeLate = (await logLines(page)).length;
    await picture.evaluate(() => window.parent.postMessage({ demoDuelDone: true }, location.origin));
    await page.waitForTimeout(300);
    assert.equal((await logLines(page)).length, beforeLate, "(a) the late done adds no line");
    await page.click("#test-send");
    await page.clock.fastForward(ACCEPT_MS);
    assert.equal(await countLines(page, "Mochi: !accept"), 2, "(a) the next duel starts after the late done");
    await page.waitForTimeout(300);
    assert.equal(
      await countLines(page, "PixFray: Bean beat Mochi."),
      0,
      "(a) the late done did not finish the next duel",
    );
    assert.equal(
      await picture.evaluate(() => document.documentElement.dataset.got),
      "2",
      "(a) the next duel sent its demoDuel",
    );
  });
  // (c) a size change mid-duel ends that duel with one line; input stays usable and the next duel finishes in the reloaded picture.
  await withPage(slow(9, { width: 1280, height: 800 }), async (page, context) => {
    const { externals } = await openSetup(page, context, newState());
    await page.click("#test-send");
    await page.waitForFunction(
      () => [...document.querySelectorAll("#test-log p")].some((p) => (p.textContent ?? "").includes("Bean: !fight")),
      undefined,
      { timeout: 10000 },
    );
    // (c) the exact size slider sits under More on the Control room tab; the duel needs the picture on this tab, so
    // the test drives the same slider from here rather than switching tabs mid-duel.
    await countIs(page, "#panel-live #overlay-more #size", 1, "(c) the slider's home is the Control room's More");
    await Promise.all([
      page.waitForResponse((res) => res.request().method() === "POST" && res.url().includes("/api/admin/nesszerra")),
      page.evaluate(() => {
        const size = document.querySelector<HTMLInputElement>("#size");
        if (size) {
          size.value = "96";
          size.dispatchEvent(new Event("input", { bubbles: true }));
          size.dispatchEvent(new Event("change", { bubbles: true }));
        }
      }),
    ]);
    await waitText(page, "#size-status", /^Saved\. Overlays resize to 96px within seconds\.$/, { timeout: 10000 });
    await waitText(page, "#test-log", /PixFray: The picture changed size, so the duel stopped\./, { timeout: 5000 });
    assert.equal(await countLines(page, "PixFray: The picture changed size"), 1, "(c) the size change adds one line");
    await textIs(page, "#test-send", "Send", "(c) a size change ends the duel with the button back to Send");
    await disabledIs(page, "#test-input", false, "(c) the input is usable after the size change");
    await waitPictureSize(page, "96");
    await page.click("#test-send");
    await waitText(page, "#test-log", /PixFray: Bean beat Mochi\. Viewers see fights like this\./, { timeout: 30000 });
    await textIs(page, "#test-send", "Send again", "(c) the next duel finishes in the reloaded picture");
    assert.deepEqual(externals, [], "no request left the dev server");
  });
  await withPage({ width: 1280, height: 800 }, async (page, context) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await context.route("**/overlay.html*", (r) => r.fulfill({ contentType: "text/html", body: QUIET }));
    await openSetup(page, context, newState());
    await page.click("#test-send");
    await waitText(page, "#test-log", /PixFray: Bean beat Mochi\. Viewers see fights like this\./, { timeout: 3000 });
    const picture = await pictureFrame(page);
    assert.equal(
      await picture.evaluate(() => document.documentElement.dataset.got),
      "0",
      "reduced motion does not ask the picture to play",
    );
  });

  // Text rules and the test chat's own lines.
  await withPage({ width: 1280, height: 800 }, async (page, context) => {
    await openSetup(page, context, newState(), false);
    await page.fill("#test-input", "");
    await page.click("#test-send");
    await textIs(page, "#test-hint", "Type a message first.", "an empty send");
    await page.fill("#test-input", "hello");
    await page.click("#test-send");
    await textHas(page, "#test-log", /PixFray: Type !fight @Mochi to try a duel\./, "other text gets the hint");
  });
  await withPage({ width: 1280, height: 800 }, async (page, context) => {
    const state = newState();
    await openSetup(page, context, state, false);
    state.overlays = 1;
    await waitText(page, "#test-log", /PixFray: OBS is connected\./, { timeout: 30000 });
    await page.waitForTimeout(4000);
    assert.equal(await countLines(page, "OBS is connected"), 1, "the connect line is said once");
  });

  // B8: no sideways overflow at each width (shot() checks it and saves the picture).
  for (const width of [1440, 1280, 1000, 390, 320])
    await withPage({ width, height: 900 }, async (page, context) => {
      await openSetup(page, context, newState());
      await shot(page, "setup-overflow-" + width);
    });

  // B9: keyboard only. Tab reaches the test input, Enter sends the duel, and the focus ring shows.
  await withPage({ width: 1280, height: 800 }, async (page, context) => {
    await openSetup(page, context, newState());
    let presses = 0;
    while ((await page.evaluate(() => document.activeElement?.id)) !== "test-input") {
      assert.ok(presses++ < 200, "B9: Tab reaches #test-input within 200 presses");
      await page.keyboard.press("Tab");
    }
    const look = () =>
      page.evaluate(() => {
        const style = getComputedStyle(document.querySelector("#test-input")!); // !: Tab just reached it
        return [style.outlineStyle, style.outlineColor, style.boxShadow, style.borderColor].join(" ");
      });
    const focused = await look();
    await page.evaluate(() => document.querySelector<HTMLElement>("#test-input")?.blur());
    assert.notEqual(focused, await look(), "B9: the focused input looks different from the unfocused one");
    await page.focus("#test-input");
    await page.keyboard.press("Enter");
    await waitText(page, "#test-log", /Bean: !fight @Mochi/, { timeout: 10000 });
    await page.keyboard.press("Tab");
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "test-send",
      "B9: Tab moves from the input to Send",
    );
  });

  // Kick UI and full Kick streamer path. Every /api and /auth answer is stubbed, so nothing leaves the browser.
  const stubNoNetwork = async (page: Page) => {
    await page.route("**/api/**", (r) => json(r, { error: "Not stubbed" }, 404));
    await page.route("**/auth/**", (r) => json(r, { error: "Not stubbed" }, 404));
  };
  const kickSession = (user: object | null, enabled: boolean, configured: boolean) => ({
    user,
    owner: false,
    configured: true,
    channels: ["nesszerra"],
    productionEnabled: false,
    kickEnabled: enabled,
    kickConfigured: configured,
  });
  const twitchViewer = { id: "1001", login: "viewer_one", displayName: "Viewer_One" };
  const kickViewerUser = { id: "kick:55", login: "kick_viewer", displayName: "Kick_Viewer", platform: "kick" };
  const kickBroadcaster = { id: "kick:99", login: "demo_ch", displayName: "Demo_Ch", platform: "kick" };
  const kickOtherViewer = { id: "kick:200", login: "viewer_k", displayName: "Viewer_K", platform: "kick" };
  // A channel page's answers: session, catalog, state, shop, leaderboard, crown, profile and access.
  const stubDash = async (page: Page, session: object, profile: object | null = null) => {
    await page.route("**/api/session", (r) => json(r, session));
    await page.route("**/api/catalog/*", (r) => json(r, []));
    await page.route("**/api/state/*", (r) => json(r, { config }));
    await page.route("**/api/shop/*", (r) => json(r, { pets: [] }));
    await page.route("**/api/pets/*", (r) => json(r, { pets: [] }));
    await page.route("**/api/leaderboard/*", (r) => json(r, []));
    await page.route("**/api/crown/*", (r) => json(r, { champion: null, rows: [] }));
    await page.route("**/api/profile/*", (r) => json(r, profile));
    await page.route("**/api/profile/*/others", (r) => json(r, { fighters: [] }));
    await page.route("**/api/access/*", (r) => json(r, viewerAccess));
  };
  const visibleText = (page: Page) => page.locator("body").innerText();

  // Test A. Kick off and on: home sign-in buttons, bare /admin/, and the unconfigured notices at 1280 and 390 px.
  for (const s of sizes)
    await withPage(slow(8, s), async (page) => {
      await stubNoNetwork(page);
      // Kick off: the home page and bare /admin/ offer Twitch only.
      await stubDash(page, kickSession(null, false, false));
      const offResponse = page.waitForResponse((r) => r.url().endsWith("/api/session"));
      await page.goto(base + "/");
      await offResponse;
      await page.waitForTimeout(150);
      assert.deepEqual(await page.locator("#signup-actions a").allTextContents(), ["Sign in with Twitch"]);
      assert.deepEqual(await hrefs(page, "#signup-actions a"), ["/auth/login?signup=1"]);
      await countIs(page, '#signup-actions a[href^="/auth/kick/login"]', 0, "Kick off: no Kick sign-in");
      assert.deepEqual(await page.locator("#ready-actions a").allTextContents(), ["Sign in with Twitch"]);
      await countIs(page, '#ready-actions a[href^="/auth/kick/login"]', 0, "Kick off: ready band has no Kick sign-in");
      await shot(page, "kick-off-home-" + s.name, false);
      await page.goto(base + "/admin/");
      await page.waitForFunction(() => !document.querySelector("#gate-text")?.textContent?.includes("Checking"));
      await countIs(page, '#gate-actions a[href^="/auth/kick/login"]', 0, "Kick off: bare admin has no Kick button");
      await textHas(page, "#gate-actions", /Sign in with Twitch/);
      await shot(page, "kick-off-admin-" + s.name, false);

      // Kick on and configured: Kick is a plain button beside Twitch, never the primary one.
      await stubDash(page, kickSession(null, true, true));
      const onResponse = page.waitForResponse((r) => r.url().endsWith("/api/session"));
      await page.goto(base + "/");
      await onResponse;
      await page.waitForSelector('#signup-actions a[href="/auth/kick/login?signup=1"]');
      await page.waitForSelector('#ready-actions a[href="/auth/kick/login?signup=1"]');
      assert.deepEqual(await page.locator("#signup-actions a").allTextContents(), [
        "Sign in with Twitch",
        "Sign in with Kick",
      ]);
      assert.deepEqual(await hrefs(page, "#signup-actions a"), ["/auth/login?signup=1", "/auth/kick/login?signup=1"]);
      await countIs(page, "#signup-actions a.btn-primary", 1, "only Twitch is the primary sign-in");
      await attrIs(page, '#signup-actions a[href="/auth/kick/login?signup=1"]', "class", "btn");
      assert.deepEqual(await page.locator("#ready-actions a").allTextContents(), [
        "Sign in with Twitch",
        "Sign in with Kick",
      ]);
      assert.deepEqual(await hrefs(page, "#ready-actions a"), ["/auth/login?signup=1", "/auth/kick/login?signup=1"]);
      await countIs(page, "#ready-actions a.btn-primary", 1, "only Twitch is the primary sign-in in the last scene");
      await shot(page, "kick-on-home-" + s.name, false);
      await page.goto(base + "/admin/");
      await page.waitForSelector('#gate-actions a[href="/auth/kick/login?next=%2Fadmin%2F"]');
      assert.deepEqual(await hrefs(page, "#gate-actions a"), [
        "/auth/login?next=%2Fadmin%2F",
        "/auth/kick/login?next=%2Fadmin%2F",
        "/start/",
      ]);
      assert.deepEqual(await page.locator("#gate-actions a").allTextContents(), [
        "Sign in with Twitch",
        "Sign in with Kick",
        "Set up PixFray for your channel",
      ]);
      await shot(page, "kick-on-admin-" + s.name, false);

      // Kick on but not configured: a quiet notice on /, and clear messages on the Kick viewer and admin pages.
      await stubDash(page, kickSession(null, true, false));
      const unconfiguredResponse = page.waitForResponse((r) => r.url().endsWith("/api/session"));
      await page.goto(base + "/");
      await unconfiguredResponse;
      await waitText(page, "#signup .hint", /^Kick sign-in isn't set up yet\.$/);
      assert.deepEqual(await page.locator("#signup-actions a").allTextContents(), ["Sign in with Twitch"]);
      assert.deepEqual(await hrefs(page, "#signup-actions a"), ["/auth/login?signup=1"]);
      await countIs(page, '#signup-actions a[href^="/auth/kick/login"]', 0, "unconfigured Kick adds no sign-in");
      assert.deepEqual(await page.locator("#ready-actions a").allTextContents(), ["Sign in with Twitch"]);
      await countIs(page, '#ready-actions a[href^="/auth/kick/login"]', 0);
      await shot(page, "kick-unconfigured-home-" + s.name, false);
      await stubDash(page, kickSession(null, true, false));
      await visit(page, "/?channel=kick:demo_ch", "#signin-note:visible");
      await textHas(page, "#signin-note", /Kick sign-in isn't set up on this server yet/);
      await textHas(page, "#who", /Kick sign-in isn't set up on this server yet/);
      await hidden(page, "#save-signin", "no sign-in button when Kick is unconfigured");
      await shot(page, "kick-unconfigured-viewer-" + s.name, false);
      await page.goto(base + "/admin/?channel=kick:demo_ch");
      await waitText(
        page,
        "#gate-text",
        /^Kick sign-in isn't set up on this server yet, so mod controls are unavailable\.$/,
      );
      await hidden(page, "#app");
      await shot(page, "kick-unconfigured-admin-" + s.name, false);
    });

  // Test B. Kick viewer page, wrong-platform notices and the /play/ picker at 1280 and 390 px.
  for (const s of sizes)
    await withPage(slow(10, s), async (page) => {
      await stubNoNetwork(page);
      // Signed out on a Kick channel: Kick heading and sign-in link, no Twitch-only wording.
      await stubDash(page, kickSession(null, true, true));
      await visit(page, "/?channel=kick:demo_ch", "#save-signin:visible");
      await textIs(page, "#hero-title", "Your fighter in demo_ch's chat");
      await textIs(page, "#save-signin", "Sign in with Kick to save");
      await attrHas(page, "#save-signin", "href", /^\/auth\/kick\/login\?/);
      const signedOutHref = new URL((await page.locator("#save-signin").getAttribute("href")) ?? "", base);
      assert.equal(signedOutHref.pathname, "/auth/kick/login");
      assert.equal(signedOutHref.searchParams.get("channel"), "kick:demo_ch");
      assert.equal(decodeURIComponent(signedOutHref.searchParams.get("next") ?? ""), "/?channel=kick:demo_ch");
      assert.equal((await visibleText(page)).includes("Twitch"), false, "Kick viewer page has no Twitch wording");
      await shot(page, "kick-viewer-signed-out-" + s.name, false);

      // Signed in with Twitch on a Kick channel: the note names both platforms and offers Kick sign-in.
      await stubDash(page, kickSession(twitchViewer, true, true));
      await visit(page, "/?channel=kick:demo_ch", "#signin-note:visible");
      await textIs(
        page,
        "#signin-note",
        "You're signed in with Twitch as Viewer_One. This is a Kick channel — sign in with Kick to save your fighter here.",
      );
      await textIs(page, "#save-signin", "Sign in with Kick");
      await attrHas(page, "#save-signin", "href", /^\/auth\/kick\/login\?/);
      await hidden(page, "#save", "wrong-platform viewer cannot save");
      await shot(page, "kick-viewer-wrong-twitch-" + s.name, false);

      // Signed in with Kick on a Twitch channel: the note names both platforms and offers Twitch sign-in.
      await stubDash(page, kickSession(kickViewerUser, true, true));
      await visit(page, "/?channel=nesszerra", "#signin-note:visible");
      await textIs(
        page,
        "#signin-note",
        "You're signed in with Kick as Kick_Viewer. This is a Twitch channel — sign in with Twitch to save your fighter here.",
      );
      await textIs(page, "#save-signin", "Sign in with Twitch");
      await attrHas(page, "#save-signin", "href", /^\/auth\/login\?/);
      await hidden(page, "#save", "wrong-platform Kick viewer cannot save on a Twitch channel");
      await shot(page, "kick-viewer-wrong-kick-" + s.name, false);

      // The /play/ picker lists a Kick channel with its badge and finds it by name or pasted Kick link.
      await page.route("**/api/session", (r) => json(r, kickSession(null, true, true)));
      await page.route("**/api/picker", (r) =>
        json(r, { channels: [{ login: "kick:demo_ch", top: [] }], catalog: [] }),
      );
      await page.goto(base + "/play/");
      await page.waitForSelector("#channel-list a");
      const row = '#channel-list li[data-login="kick:demo_ch"]';
      await countIs(page, row, 1, "the picker lists the Kick channel");
      await attrIs(page, row + " a", "href", "/?channel=kick%3Ademo_ch");
      await textIs(page, row + " .badge", "Kick");
      await page.fill("#channel-q", "demo_ch");
      await visibleIs(page, row, true, "search finds demo_ch");
      await countIs(page, "#channel-list li:visible", 1);
      await page.fill("#channel-q", "https://kick.com/demo_ch");
      await visibleIs(page, row, true, "search finds a pasted Kick link");
      await countIs(page, "#channel-list li:visible", 1);
      await attrIs(page, row + " a", "href", "/?channel=kick%3Ademo_ch");
      await shot(page, "kick-picker-" + s.name, false);
    });

  // Test C. Kick streamer's whole path: sign-up pact, review and switch pages, mod page and non-broadcaster gate.
  for (const s of sizes)
    await withPage(slow(18, s), async (page) => {
      await stubNoNetwork(page);
      // The Kick sign-up pact: Kick wording, three torches, and the seal sends user=kick:99 with the terms version.
      const confirmPosts: string[] = [];
      await page.route("**/auth/confirm*", (r) => {
        if (r.request().method() === "GET")
          return json(r, {
            user: { id: "kick:99", login: "demo_ch", displayName: "Demo_Ch" },
            platform: "kick",
            channel: "kick:demo_ch",
            known: false,
            waiting: false,
            termsNeeded: true,
            termsVersion: TERMS_VERSION,
          });
        confirmPosts.push(new URL(r.request().url()).search);
        return json(r, { to: "/start/?error=full" });
      });
      await visit(page, "/start/?confirm=1", "#pact-next");
      await textIs(page, "#pact-next", "Yes, that's my channel");
      await textHas(page, ".pact-log", /Ready to open Demo_Ch's arena\./);
      for (const label of ["Got it", "Sounds good", "Deal"]) {
        await page.click("#pact-next");
        await textIs(page, "#pact-next", label);
      }
      await page.click("#pact-next");
      await page.waitForSelector("#pact-seal");
      assert.deepEqual(await pactTorches(page), ["true", "true", "true"]);
      await waitText(
        page,
        ".pact-log",
        /One rule: keep it clean\. No hateful or stolen art, and Kick's rules still count\./,
      );
      assert.equal((await text(page, ".pact")).includes("Twitch"), false, "the Kick pact has no Twitch wording");
      await shot(page, "kick-start-pact-" + s.name, false);
      const sealRequest = page.waitForRequest((r) => r.method() === "POST" && r.url().includes("/auth/confirm"));
      await page.focus("#pact-seal");
      await page.keyboard.press("Enter");
      const sealed = await sealRequest;
      const sealedUrl = new URL(sealed.url());
      assert.equal(sealedUrl.pathname, "/auth/confirm");
      assert.equal(sealedUrl.searchParams.get("user"), "kick:99");
      assert.equal(sealedUrl.searchParams.get("terms"), TERMS_VERSION);
      await page.waitForURL(/\/start\/\?error=full/);
      assert.deepEqual(confirmPosts, ["?" + new URLSearchParams({ user: "kick:99", terms: TERMS_VERSION }).toString()]);

      // Kick review and switch pages: Kick copy, Kick links, and no Twitch mentions.
      await page.goto(base + "/start/?error=review&platform=kick");
      await page.waitForSelector("#signup-problem:not([hidden])");
      await textIs(page, "#signup-title", "Sign in with the Kick account you stream on");
      await textHas(page, "#signup-problem", /waiting for the site owner's approval/);
      await textHas(page, "#signup-problem", /New Kick channels without active subscribers are reviewed first/);
      assert.deepEqual(await hrefs(page, "#signup-actions a"), ["/auth/kick/login?signup=1"]);
      assert.deepEqual(await page.locator("#signup-actions a").allTextContents(), ["Sign in with Kick"]);
      assert.equal((await visibleText(page)).includes("Twitch"), false, "Kick review page has no Twitch wording");
      assert.equal((await page.title()).includes("Twitch"), false, "Kick review page title has no Twitch");
      await shot(page, "kick-start-review-" + s.name, false);
      await page.goto(base + "/start/?switch=1&platform=kick");
      await page.waitForSelector("#signup-actions a");
      await textIs(page, "#signup-title", "Switch your Kick account");
      await textHas(page, "#signup-text", /^On Kick, log out/);
      assert.deepEqual(await hrefs(page, "#signup-actions a"), ["https://kick.com/", "/auth/kick/login?signup=1"]);
      assert.deepEqual(await page.locator("#signup-actions a").allTextContents(), ["Open Kick", "Sign in with Kick"]);
      assert.equal((await visibleText(page)).includes("Twitch"), false, "Kick switch page has no Twitch wording");
      assert.equal((await page.title()).includes("Twitch"), false, "Kick switch page title has no Twitch");
      await shot(page, "kick-start-switch-" + s.name, false);

      // The Kick broadcaster's mod page: Kick chat, hyphenated gift, Kick setup wording and hidden points.
      const adminPosts = await stubAdmin(page, {
        channel: "kick:demo_ch",
        who: kickBroadcaster,
        access: { broadcaster: true, canManage: true },
        snapshot: () => ({
          platform: "kick",
          points: null,
          chatStatus: { connected: true, source: "kick", status: "enabled" },
          chatBot: { login: "PixFray", debug: false },
          channelState: "on",
          overlays: 0,
          firstOverlayAt: 0,
        }),
        post: (body, r) => {
          if (body.action === "giftDollars")
            return json(r, {
              ok: true,
              reason: "dollars_gifted",
              username: "cool-viewer",
              displayName: "Cool-Viewer",
              amount: 10,
              dollars: 10,
            });
          return null;
        },
      });
      await page.route("**/api/session", (r) => json(r, kickSession(kickBroadcaster, true, true)));
      await page.route("**/api/sprites/*", (r) => json(r, { pending: [], live: [] }));
      await page.route("**/api/pets/*", (r) => json(r, { pets: [], limits: { maxPets: 24 } }));
      await visit(page, "/admin/?channel=kick:demo_ch", "#app:not([hidden])");
      await textHas(page, "#stats", /Kick chat/);
      assert.equal((await text(page, "#stats")).includes("Twitch chat"), false, "Control room says Kick chat");
      assert.equal((await visibleText(page)).includes("Twitch"), false, "Kick mod page has no visible Twitch wording");
      await shot(page, "kick-admin-control-" + s.name, false);
      await page.goto(base + "/admin/?channel=kick:demo_ch#players/gift");
      await page.waitForSelector("#app:not([hidden])");
      await visibleIs(page, "#gift-form", true);
      await textIs(page, 'label[for="gift-user"]', "Viewer (Kick name)");
      await page.fill("#gift-user", "cool-viewer");
      await page.fill("#gift-amount", "10");
      await page.click("#gift-send");
      await textIs(page, "#gift-status", "Gave $10 to Cool-Viewer. They have $10 now.");
      assert.deepEqual(adminPosts.at(-1), { action: "giftDollars", payload: { username: "cool-viewer", amount: 10 } });
      await page.goto(base + "/admin/?channel=kick:demo_ch#chat/steps");
      await page.waitForSelector("#app:not([hidden])");
      await visibleIs(page, "#check-bot", true);
      if (await page.locator("#check-bot .step-toggle").isVisible()) await page.click("#check-bot .step-toggle");
      await textHas(page, "#check-bot", /PixFray reads your Kick chat and answers duel commands as a bot\./);
      assert.equal((await text(page, "#check-bot")).includes("/mod"), false, "Kick bot step never asks for /mod");
      await settles(async () => assert.match(await heldValue(page, "#obs-url"), /\/o\/kick%3Ademo_ch$/));
      await attrIs(page, "#fray-open", "href", "https://kick.com/demo_ch");
      await textHas(page, "#check-mods", /Kick moderators use chat commands/);
      await countIs(page, "#check-mods a", 0, "no Twitch mod connect link on Kick");
      assert.equal(await page.locator('a[href*="connect=mods"]').count(), 0);
      await textIs(page, "#chat-title", "Kick chat connection");
      await hidden(page, "#points");
      await visibleIs(page, '#panel-chat [data-section-link="rewards"]', false, "rewards section hidden for Kick");
      await attrIs(page, "#setup-account a", "href", "/start/?switch=1&platform=kick");
      await visibleIs(page, "#setup-account", true, "switch account note shows for the broadcaster");
      assert.equal(
        (await visibleText(page)).includes("Twitch"),
        false,
        "Kick stream setup has no visible Twitch wording",
      );
      await shot(page, "kick-admin-stream-" + s.name, false);
      await page.goto(base + "/admin/?channel=kick:demo_ch#chat/chat");
      await page.waitForSelector("#chat-box:not([hidden])");
      await textIs(page, "#chat-title", "Kick chat connection");
      await textHas(
        page,
        "#chat-text",
        /PixFray reads your Kick chat through Kick webhooks and replies as a bot, never as your personal account\./,
      );
      assert.equal(
        (await visibleText(page)).includes("Twitch"),
        false,
        "Kick chat connection has no visible Twitch wording",
      );

      // A Kick viewer who is not the broadcaster sees the gate's Kick wording.
      await stubAdmin(page, {
        channel: "kick:demo_ch",
        who: kickOtherViewer,
        access: { broadcaster: false, moderator: false, owner: false, canManage: false },
      });
      await page.route("**/api/session", (r) => json(r, kickSession(kickOtherViewer, true, true)));
      await page.goto(base + "/admin/?channel=kick:demo_ch");
      await waitText(
        page,
        "#gate-text",
        /^Only the demo_ch Kick account can open mod controls\. Kick moderators use chat commands/,
      );
      await hidden(page, "#app");
      await attrIs(page, "#gate-actions a", "href", "/?channel=kick:demo_ch");
      await shot(page, "kick-admin-gate-" + s.name, false);
    });

  await allPages();
  // a browser without WebGL2 gets the text-only page and this one deliberate error
  // (in dev, Vite's client also logs when it can't forward that error to the server, and the worker's dev HMR client
  // logs a failed websocket connection when the test serves the worker with its CSP header)
  assert.deepEqual(
    errors.filter(
      (e) =>
        !/WebGL2 is not available|Failed to send error to Vite server|\[vite\] failed to connect to websocket/.test(e),
    ),
    [],
  );
  if (selection.kind === "all")
    console.log(
      "PASS: viewer + admin UI at 1280/390, signed-out (real server), signed-in viewer save, mod gate, admin actions, config save/409/revert; no page errors.",
    );
  else {
    const all = tests.map((t) => t.line);
    if (ran.length === 0) throw new Error("ui: no test ran");
    if (selection.kind === "lines") {
      const missed = missedLines(selection.starts, { all, ran });
      if (missed.length > 0) throw new Error("ui: no test ran at line " + missed.join(", "));
    }
    console.log(`PASS: ${ran.length} selected tests of tests/ui.ts; no page errors.`);
    console.log(REPORT + JSON.stringify({ all, ran }));
  }
} finally {
  await Promise.all(browsers.map((b) => b.close()));
}
