#!/usr/bin/env node
// One headless browser check of the deployed overlay (docs/DEVTOOLS.md): the demo overlay (?demo=1, fake chatters, no
// Twitch connection) paints fighters on a transparent #stage canvas, and the canvas follows a viewport resize. It types
// in no chat, and every request to Twitch is blocked. Test site only (MINI_BASE_URL, else site.config.js origins.test).
import assert from "node:assert/strict";
import siteConfig from "../site.config.js";
import { baseUrl, productionRefusal } from "../scripts/lib/staging-check.ts";
import { launchChrome } from "./chrome.ts";

const BASE = baseUrl(process.env, siteConfig);
const refusal = productionRefusal(BASE, siteConfig);
if (refusal) {
  console.error("staging-overlay: " + refusal);
  process.exit(1);
}
const channel = siteConfig.defaultChannel;
const url = `${BASE}/overlay.html?channel=${channel}&demo=1`;
console.log("staging overlay: " + url);
const browser = await launchChrome();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const twitch: string[] = [];
  await page.route(/twitch\.tv/, (route) => {
    twitch.push(route.request().url());
    return route.abort();
  });
  // page.route doesn't see WebSockets, and the overlay's only Twitch traffic would be the IRC socket (src/served/chat.ts).
  await page.routeWebSocket(/twitch\.tv/, (ws) => {
    twitch.push(ws.url());
    return ws.close();
  });
  page.on("websocket", (ws) => {
    if (/twitch\.tv/.test(ws.url())) twitch.push(ws.url());
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  // Sprites load and frames draw asynchronously: wait for painted pixels instead of sampling after a pause.
  const painted = await page
    .waitForFunction(
      () => {
        // !: the overlay page always has the #stage canvas, and a canvas always gives a 2d context here
        const c = document.querySelector<HTMLCanvasElement>("#stage")!,
          ctx = c.getContext("2d")!; // see above
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let count = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i]) count++;
        return count > 1000 && { corner: ctx.getImageData(2, 2, 1, 1).data[3], count };
      },
      undefined,
      { timeout: 30_000 },
    )
    .then((handle) => handle.jsonValue());
  assert.ok(painted, "the demo fighters paint the stage");
  assert.equal(painted.corner, 0, "the stage background is transparent");
  console.log(`PASS  overlay paints (${painted.count} pixels) on a transparent stage`);
  await page.setViewportSize({ width: 390, height: 844 });
  const fits = () =>
    page.evaluate(() => {
      // !: as above
      const c = document.querySelector<HTMLCanvasElement>("#stage")!,
        ratio = Math.min(devicePixelRatio || 1, 2);
      return c.width === Math.round(innerWidth * ratio) && c.height === Math.round(innerHeight * ratio) && c.width;
    });
  await page.waitForFunction(
    () => document.querySelector<HTMLCanvasElement>("#stage")?.style.width === "390px",
    undefined,
    { timeout: 10_000 },
  );
  assert.ok(await fits(), "the canvas matches the resized viewport");
  console.log("PASS  canvas follows the resize to 390x844");
  assert.deepEqual(twitch, [], "the demo overlay asks Twitch for nothing");
  assert.deepEqual(errors, [], "no page errors");
  console.log("PASS  no Twitch requests, no page errors");
} finally {
  await browser.close();
}
