// Encode failures in the browser: overlapping character picks and repacks, a null toBlob, and a failed sprite encode in Send and AI redraw.
// Each case patches the page before its action and keeps the other encode calls untouched.
// Usage: HEADLESS=1 MINI_BASE_URL=http://127.0.0.1:5173 node tests/encode-failures.ts
import type { BrowserContext, Page, Route } from "@playwright/test";
import assert from "node:assert/strict";
import { enforceCsp } from "./csp-helper.ts";
import { launchChrome } from "./chrome.ts";
import { b64, makePng } from "./upload-helpers.ts";

const base = process.env.MINI_BASE_URL || "http://127.0.0.1:5173";
const browser = await launchChrome();

// Page globals this test sets and reads: the toBlob, convertToBlob and createImageBitmap patches.
type EncodeWindow = {
  createImageBitmap: (source: ImageBitmapSource) => Promise<ImageBitmap>;
  __lateDecode: "" | "started" | "done";
  __releaseDecode: () => void;
  __toBlobCalls: number;
  __slowBlob: number;
  __nullBlob: number;
  __failEncode: boolean;
};
declare const window: EncodeWindow;

const json = (route: Route, data: unknown, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
const now = Date.now();
const user = { id: "1001", login: "viewer_one", displayName: "Viewer_One" };
const viewerAccess = { owner: false, moderator: false, canManage: false };
const fighter = {
  ...user,
  hp: 100,
  registered: true,
  respawnAt: 0,
  lastSeen: now,
  bonus: 0,
  checkins: 0,
  streak: 0,
  dollars: 0,
};

const solid = (width: number, height: number) => makePng(width, height, { pixel: () => [200, 60, 60, 255] });
// The AI draws on plain white, so its picture has a red figure in a white field that background removal keeps.
const redrawn = () =>
  makePng(28, 42, {
    pixel: (x, y) => (x >= 8 && x < 20 && y >= 8 && y < 34 ? [200, 60, 60, 255] : [255, 255, 255, 255]),
  });
const pngSize = (base64: string) => {
  const bytes = Buffer.from(base64, "base64");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
};

// A page on the site origin with the character upload mounted from /upload.js.
async function openUpload(context: BrowserContext) {
  const page = await context.newPage();
  await page.goto(base + "/?channel=nesszerra");
  await page.evaluate(async () => {
    window.__toBlobCalls = 0;
    window.__slowBlob = -1;
    window.__nullBlob = -1;
    const real = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
      const call = ++window.__toBlobCalls;
      if (call === window.__nullBlob) return callback(null);
      if (call === window.__slowBlob) return setTimeout(() => real.call(this, callback, type, quality), 800);
      return real.call(this, callback, type, quality);
    };
    const modulePath = "/upload.js";
    // The served module is a browser ES module; its export shape is pinned by src/served/upload.ts.
    const mod = (await import(modulePath)) as { mountUpload: (root: Element, ctx: object) => void };
    const root = document.createElement("div");
    root.id = "up-root";
    document.body.appendChild(root);
    mod.mountUpload(root, {
      channel: "nesszerra",
      usage: { count: 0, limit: 8, bytes: 0 },
      limits: { maxFrames: 24, frameSize: 128, maxAtlasBytes: 1572864, maxCharacters: 8 },
      items: [],
      refresh: () => {},
    });
  });
  await page.locator("#up-mode-single").check({ force: true });
  return page;
}

// Save sends the body of the atlas the page shows; the save route records it.
async function captureSave(page: Page) {
  const saved: Record<string, unknown>[] = [];
  await page.route("**/api/assets/nesszerra", async (r) => {
    if (r.request().method() !== "POST")
      return json(r, { items: [], usage: { count: 0, limit: 8, bytes: 0 }, limits: {} });
    saved.push(r.request().postDataJSON());
    return json(r, { ok: true }, 201);
  });
  return saved;
}

// Waits up to 10 s for the save request to arrive; the caller asserts how many came.
async function firstSave(page: Page, saved: unknown[]) {
  for (let i = 0; i < 100 && !saved.length; i++) await page.waitForTimeout(100);
}

// Sprite maker page signed in with the given redraw answer.
async function openSpriteMaker(context: BrowserContext, redraw?: () => unknown) {
  const page = await context.newPage();
  const sent: Record<string, unknown>[] = [];
  await page.route("**/api/session", (r) =>
    json(r, { user, owner: false, configured: true, channels: ["nesszerra"], productionEnabled: false }),
  );
  await page.route("**/api/access/nesszerra", (r) => json(r, viewerAccess));
  await page.route("**/api/leaderboard/nesszerra*", (r) => json(r, []));
  await page.route("**/api/profile/nesszerra", (r) => json(r, fighter));
  if (redraw) await page.route("**/api/sprite/nesszerra/redraw", (r) => json(r, redraw()));
  await page.route("**/api/sprite/nesszerra", async (r) => {
    if (r.request().method() === "POST") {
      // The sprite form posts JSON; the stub only reads the fields the assertions name.
      const body = r.request().postDataJSON() as Record<string, unknown>;
      sent.push(body);
      return json(
        r,
        {
          ok: true,
          pending: { id: "v-test-cccccc", label: body.label, status: "pending", createdAt: now, hasWalk: false },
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
  await page.goto(base + "/?channel=nesszerra");
  await page.waitForSelector("#sprite-maker:not([hidden])");
  return { page, sent };
}

async function loadFigure(page: Page) {
  // A solid picture with no tap has nothing left after background removal, so keep the background.
  await page.uncheck("#sprite-bg");
  await page
    .locator("#sprite-file")
    .setInputFiles({ name: "figure.png", mimeType: "image/png", buffer: solid(28, 42) });
  await page.fill("#sprite-name", "Hero");
  await page.waitForSelector("#sprite-send:enabled");
}

// Waits for the sprite status line to reach a kind; on timeout the message says what the line reads instead.
const waitForStatus = (page: Page, kind: "ok" | "error") =>
  page.waitForSelector(`#sprite-status.${kind}`, { timeout: 5000 }).catch(async () => {
    throw new Error(`no ${kind} status; the line reads "${await page.locator("#sprite-status").textContent()}"`);
  });

const failEncodeOnce = (context: BrowserContext) =>
  context.addInitScript(() => {
    const real = OffscreenCanvas.prototype.convertToBlob;
    OffscreenCanvas.prototype.convertToBlob = function (options) {
      if (window.__failEncode) {
        window.__failEncode = false;
        return Promise.reject(new Error("encode failed"));
      }
      return real.call(this, options);
    };
  });

const cases: [string, (context: BrowserContext) => Promise<void>][] = [
  [
    "overlapping repack keeps the newest atlas",
    async (context) => {
      const page = await openUpload(context);
      const saved = await captureSave(page);
      await page.fill("#up-name", "Hero");
      // The first toBlob call (set A) answers late; set B answers at once and must win.
      await page.evaluate(() => {
        window.__slowBlob = window.__toBlobCalls + 1;
      });
      await page.locator("#up-single").setInputFiles({ name: "a.png", mimeType: "image/png", buffer: solid(32, 32) });
      await page.locator("#up-single").setInputFiles({ name: "b.png", mimeType: "image/png", buffer: solid(64, 48) });
      await page.waitForFunction(() => {
        const save = [...document.querySelectorAll("button")].find((el) => el.textContent === "Save character");
        return save !== undefined && !save.disabled;
      });
      await page.waitForTimeout(1500);
      await page.getByRole("button", { name: "Save character" }).click();
      await page.waitForFunction(() => document.querySelector("#up-atlas-info") !== null);
      await firstSave(page, saved);
      assert.equal(saved.length, 1, "one save request");
      // The save body's atlas is a data URL; the stub records one body per save, checked by the assert above.
      const atlas = (saved[0] as { atlas: string }).atlas;
      // split always returns at least one part, so pop is defined.
      const sent = pngSize(String(atlas).split(",").pop()!);
      assert.deepEqual(sent, { width: 64, height: 48 }, "Save sends the second set's atlas");
      await page.close();
    },
  ],
  // An older pick whose picture decodes late must not replace the newer one, in either artwork mode.
  ...(["single", "slot-idle"] as const).map((input): [string, (context: BrowserContext) => Promise<void>] => [
    `a slow older pick loses to the newest one (${input})`,
    async (context) => {
      const page = await openUpload(context);
      const saved = await captureSave(page);
      if (input !== "single") await page.locator("#up-mode-frames").check({ force: true });
      await page.fill("#up-name", "Hero");
      await page.evaluate(() => {
        const real = window.createImageBitmap;
        window.__lateDecode = "";
        // By name, because the page around the upload decodes pictures of its own.
        window.createImageBitmap = async (source) => {
          if (!(source instanceof File) || source.name !== "a.png") return real.call(window, source);
          window.__lateDecode = "started";
          await new Promise<void>((resolve) => (window.__releaseDecode = resolve));
          const image = await real.call(window, source);
          window.__lateDecode = "done";
          return image;
        };
      });
      const picker = page.locator("#up-" + input);
      await picker.setInputFiles({ name: "a.png", mimeType: "image/png", buffer: solid(32, 32) });
      await page.waitForFunction(() => window.__lateDecode === "started");
      await picker.setInputFiles({ name: "b.png", mimeType: "image/png", buffer: solid(64, 48) });
      await page.locator("#up-atlas-info", { hasText: "Atlas 64 x 48 px" }).waitFor(); // the newest pick is packed
      await page.evaluate(() => window.__releaseDecode());
      await page.waitForFunction(() => window.__lateDecode === "done");
      await page.waitForTimeout(300); // time for a wrong repack of the late picture to finish
      await page.getByRole("button", { name: "Save character" }).click();
      await firstSave(page, saved);
      assert.equal(saved.length, 1, "one save request");
      // The save body's atlas is a data URL; split always returns at least one part, so pop is defined.
      const sent = pngSize((saved[0] as { atlas: string }).atlas.split(",").pop()!);
      assert.deepEqual(sent, { width: 64, height: 48 }, "Save sends the newest pick");
      await page.close();
    },
  ]),
  [
    "null toBlob shows a message and the next good pick works",
    async (context) => {
      const page = await openUpload(context);
      const saved = await captureSave(page);
      await page.fill("#up-name", "Hero");
      await page.evaluate(() => {
        window.__nullBlob = window.__toBlobCalls + 1;
      });
      await page.locator("#up-single").setInputFiles({ name: "bad.png", mimeType: "image/png", buffer: solid(32, 32) });
      await page
        .getByText("Could not pack the pictures. Try fewer or smaller frames.")
        .waitFor({ state: "visible", timeout: 5000 });
      await page
        .locator("#up-single")
        .setInputFiles({ name: "good.png", mimeType: "image/png", buffer: solid(32, 32) });
      await page.waitForFunction(() => {
        const save = [...document.querySelectorAll("button")].find((el) => el.textContent === "Save character");
        return save !== undefined && !save.disabled;
      });
      await page.getByRole("button", { name: "Save character" }).click();
      await firstSave(page, saved);
      assert.equal(saved.length, 1, "Save works after a good pick");
      await page.close();
    },
  ],
  [
    "failed encode in Send shows an error and a second Send works",
    async (context) => {
      const { page, sent } = await openSpriteMaker(context);
      await loadFigure(page);
      await page.evaluate(() => {
        window.__failEncode = true;
      });
      await page.locator("#sprite-send").click();
      await waitForStatus(page, "error");
      await page.locator("#sprite-send").click();
      await waitForStatus(page, "ok"); // a sent picture clears the form, so Send stays disabled after it
      assert.equal(sent.length, 1, "second Send posts once");
      await page.close();
    },
  ],
  [
    "failed encode in AI redraw shows an error and a second redraw works",
    async (context) => {
      const { page } = await openSpriteMaker(context, () => ({ image: b64(redrawn()), left: 2 }));
      await loadFigure(page);
      await page.evaluate(() => {
        window.__failEncode = true;
      });
      await page.locator("#sprite-ai").click();
      await waitForStatus(page, "error");
      await page.locator("#sprite-ai").click();
      await waitForStatus(page, "ok");
      await page.close();
    },
  ],
];

const failures: string[] = [];
try {
  for (const [name, run] of cases) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await enforceCsp(context);
    await failEncodeOnce(context);
    try {
      await run(context);
      console.log("PASS: " + name);
    } catch (error) {
      const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
      failures.push("FAIL: " + name + " | " + message);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
if (failures.length) {
  for (const line of failures) console.error(line);
  process.exitCode = 1;
} else {
  console.log("PASS: encode failures handled in " + cases.length + " cases.");
}
