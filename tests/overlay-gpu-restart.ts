// Recolored fighters and pets stay visible after the browser's graphics process restarts (OBS on a busy or updating
// graphics driver). Crashes the graphics process of its own headless Chrome; every API is stubbed and sockets go nowhere.
// Usage: MINI_BASE_URL=http://127.0.0.1:5199 node tests/overlay-gpu-restart.ts
import assert from "node:assert/strict";
import { launchChrome } from "./chrome.ts";
import { makePng } from "./upload-helpers.ts";

declare const window: { __baked: Set<OffscreenCanvas>; __stageLost: boolean; __again: Set<unknown> | null };
const base = process.env.MINI_BASE_URL || "http://127.0.0.1:5173";
const json = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
const looks = ["ice", "rainbow"];
const player = (recolor: string, i: number) => ({
  userId: String(900 + i),
  username: "gpu" + i,
  displayName: "Gpu" + i,
  avatar: "block",
  color: "#ffffff",
  registered: true,
  defaultAbility: "strike",
  hp: 100,
  elo: 1000,
  wins: 0,
  losses: 0,
  lastSeen: Date.now(),
  recolor,
  pet: "cat",
  petColor: "ice",
});
const state = {
  channel: "nesszerra",
  revision: 1,
  paused: false,
  chat: { connected: true, lastSeen: Date.now(), status: "enabled" },
  config: { maxHp: 100 },
  players: looks.map(player),
  duels: [],
  events: [],
};
const catalog = [
  { id: "block", label: "Block", url: "/assets/gpu-block.png", frames: [{ x: 0, y: 0, w: 32, h: 32 }], fps: 8 },
];
const browser = await launchChrome();
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  await page.routeWebSocket(/./, () => {});
  await page.route("**/api/**", (route) => {
    const url = route.request().url();
    return route.fulfill(json(url.includes("/state/") ? state : url.includes("/catalog/") ? catalog : {}));
  });
  await page.route("**/assets/gpu-block.png", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: makePng(32, 32, { pixel: () => [200, 80, 80, 255] }),
    }),
  );
  await page.addInitScript(() => {
    window.__baked = new Set();
    window.__stageLost = false;
    window.__again = null;
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (this: CanvasRenderingContext2D, ...args: unknown[]) {
      if (args[0] instanceof OffscreenCanvas) {
        window.__baked.add(args[0]);
        window.__again?.add(args[0]);
      }
      return Reflect.apply(draw, this, args);
    };
  });
  await page.goto(base + "/overlay.html?arena=1&debug=1&cap=8&size=64");
  // How many cached pictures were drawn, and how many of them have no visible pixel.
  const probe = () =>
    page.evaluate(() => {
      let blank = 0;
      for (const source of window.__baked) {
        const copy = document.createElement("canvas");
        copy.width = source.width;
        copy.height = source.height;
        const g = copy.getContext("2d", { willReadFrequently: true })!; // a new canvas has a 2d context
        g.drawImage(source, 0, 0);
        if (!g.getImageData(0, 0, copy.width, copy.height).data.some((v, i) => i % 4 === 3 && v > 40)) blank++;
      }
      return { total: window.__baked.size, blank };
    });
  // ice body, a few rainbow steps, the pet
  await page.waitForFunction(() => window.__baked.size >= 5, null, { timeout: 20_000 });
  assert.equal((await probe()).blank, 0, "every cached picture is visible before the restart");
  await page.evaluate(() => {
    document.querySelector("#stage")!.addEventListener("contextlost", () => (window.__stageLost = true)); // overlay.html has it
    document.querySelector("#stage")!.addEventListener("contextrestored", () => (window.__again = new Set()));
  });
  const cdp = await browser.newBrowserCDPSession();
  // never answers: the process it asks is the one that dies
  cdp.send("Browser.crashGpuProcess").catch(() => {});
  await page.waitForFunction(() => window.__stageLost, null, { timeout: 15_000 });
  await page.waitForFunction(() => (window.__again?.size ?? 0) >= 5, null, { timeout: 15_000 });
  const after = await probe();
  assert.ok(after.total >= 5);
  assert.equal(after.blank, 0, `${after.blank} of ${after.total} cached pictures went blank with the graphics process`);
  console.log("overlay-gpu-restart: ok");
} finally {
  await browser.close();
}
