import { launchChrome } from "./chrome.ts";
import type { Page } from "@playwright/test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { enforceCsp, watchErrors } from "./csp-helper.ts";
// The fake socket the init script below puts in place of WebSocket, as the page and the test read it.
type FakeSocket = {
  url: string;
  readyState: number;
  sent: string[];
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (event: { data: string }) => void;
  close(): void;
};
// The init script's test hooks on window, which lib.dom doesn't know.
type MockWindow = { __draw: boolean; __sockets: FakeSocket[]; __irc(data: string): void };
// Page callbacks below run in the overlay, where the init script adds them.
declare const window: Window & typeof globalThis & MockWindow;
// the /play/ page's 3D scene is drawn on the CPU on a box, so it gets its own Chrome
// No test here reaches Twitch: its names don't resolve.
const noTwitch = ["--host-resolver-rules=MAP *.twitch.tv ~NOTFOUND"];
const [browser, homeBrowser] = await Promise.all([launchChrome(noTwitch), launchChrome(noTwitch)]);
const base = process.env.MINI_BASE_URL || "http://127.0.0.1:5173";
const out = fileURLToPath(new URL("../screenshots", import.meta.url));
fs.mkdirSync(out, { recursive: true });
const errors: string[] = [];
const watch = (page: Page) => watchErrors(page, errors);
const statusHas = (page: Page, text: string, timeout = 30000) =>
  page.waitForFunction((t) => document.querySelector("#status")?.textContent?.includes(t), text, { timeout });
const statusText = async (page: Page) => (await page.locator("#status").textContent()) ?? "";
try {
  const home = async () => {
    const page = await homeBrowser.newPage({ viewport: { width: 1920, height: 1080 } });
    await enforceCsp(page);
    watch(page);
    // The fake clock below catches what a timer or an animation frame throws and only logs it with console.error, so no
    // pageerror comes: count those logs as page errors. A failed download is logged too, and never was a page error.
    page.on("console", (m) => {
      if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) errors.push("home: " + m.text());
    });
    // A box draws WebGL on the CPU, so only the frame in the picture is drawn: the other draw calls do nothing.
    await page.addInitScript(() => {
      window.__draw = false;
      for (const name of [
        "drawArrays",
        "drawElements",
        "drawArraysInstanced",
        "drawElementsInstanced",
        "clear",
        "clearBufferfv",
        "blitFramebuffer",
        "generateMipmap",
      ] as const) {
        const draw = WebGL2RenderingContext.prototype[name];
        Reflect.set(
          WebGL2RenderingContext.prototype,
          name,
          function (this: WebGL2RenderingContext, ...args: unknown[]) {
            if (window.__draw) Reflect.apply(draw, this, args);
          },
        );
      }
    });
    await page.clock.install();
    await page.goto(base + "/play/");
    await page.locator(".is-3d").waitFor();
    await page.clock.pauseAt(Date.now() + 1000);
    // 3 s of the scene: src/intro/main.ts moves at most 0.05 s a frame
    for (let i = 0; i < 60; i++) await page.clock.fastForward(50);
    await page.evaluate(() => {
      window.__draw = true;
    });
    await page.clock.runFor(20);
    await page.screenshot({ path: out + "/setup-preview.png", fullPage: true });
    await page.close();
  };
  const demo = async () => {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await enforceCsp(page);
    watch(page);
    await page.goto(base + "/overlay.html?demo=1&debug=1&cap=50&size=64");
    // cap=50, but 1920 px holds 1920 / (1.1 × 64) = 27 fighters (stageFit, docs/PAGES.md `cap`)
    await statusHas(page, "8/27");
    // Sprites load and frames render asynchronously: wait for the fighters to paint instead of sampling after a pause.
    const pixels = await page
      .waitForFunction(() => {
        // !: the overlay page always has the #stage canvas, and a canvas always gives a 2d context here
        const c = document.querySelector<HTMLCanvasElement>("#stage")!,
          ctx = c.getContext("2d")!;
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let bottom = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i]) bottom++;
        return bottom > 1000 && { top: ctx.getImageData(20, 20, 1, 1).data[3] };
      })
      .then((handle) => handle.jsonValue());
    assert.equal(pixels && pixels.top, 0, "the corner of the stage stays transparent");
    await page.screenshot({ path: out + "/overlay-preview.png", omitBackground: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => document.querySelector<HTMLCanvasElement>("#stage")?.width === 390);
    await page.close();
  };
  const chat = async () => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    await enforceCsp(context);
    await context.addInitScript(() => {
      window.__sockets = [];
      class FakeWS {
        declare url: string;
        declare readyState: number;
        declare sent: string[];
        declare onopen?: () => void;
        declare onclose?: () => void;
        constructor(url: string) {
          this.url = url;
          this.readyState = 1;
          this.sent = [];
          window.__sockets.push(this);
          setTimeout(() => this.onopen?.(), 0);
        }
        send(m: string) {
          this.sent.push(m);
        }
        close() {
          this.readyState = 3;
          this.onclose?.();
        }
      }
      // as typeof WebSocket: the fake has only the members the overlay's chat client uses
      window.WebSocket = FakeWS as unknown as typeof WebSocket;
      // !: __irc is called only after the waits below saw a socket
      window.__irc = (data) => window.__sockets.at(-1)!.onmessage?.({ data });
    });
    const mock = await context.newPage();
    watch(mock);
    const irc = (data: string) => mock.evaluate((m) => window.__irc(m), data);
    const message = (id: string, user: string, text: string) =>
      `@id=${id};user-id=${user};display-name=${user};color=#aabbcc :${user}!${user}@${user}.tmi.twitch.tv` +
      ` PRIVMSG #nesszerra :${text}\r\n`;
    // the cosmetics key the !avatar and !color commands save; null before the first one
    const prefs = () =>
      mock.evaluate(() => JSON.parse(localStorage.getItem("mini-chat:cosmetics:nesszerra") ?? "null"));
    await mock.goto(base + "/overlay.html?debug=1&cap=2");
    await mock.waitForFunction(() => window.__sockets.length > 0);
    await mock.waitForFunction(() => window.__sockets.at(-1)?.sent.some((line) => line.startsWith("NICK ")));
    await irc(":tmi.twitch.tv 001 justinfan1 :Welcome, GLHF!\r\n");
    const opened = await mock.evaluate(() => ({
      url: window.__sockets.at(-1)?.url,
      sent: window.__sockets.at(-1)?.sent,
    }));
    assert.equal(opened.url, "wss://irc-ws.chat.twitch.tv:443");
    assert.match(
      opened.sent?.join("") ?? "",
      /^CAP REQ :twitch\.tv\/tags [^\r]*\r\n(PASS [^\r]*\r\n)?NICK justinfan\d+\r\nJOIN #nesszerra\r\n$/,
    );
    await irc(":tmi.twitch.tv 366 anon #nesszerra :End of /NAMES list\r\n");
    await irc(message("a", "alice", "!avatar soldier"));
    await statusHas(mock, "1/2");
    await irc(message("b", "alice", "!color #ff8844"));
    await irc(message("c", "bob", "hello") + message("d", "charlie", "hello"));
    assert.match(await statusText(mock), /2\/2/);
    await irc("@target-user-id=bob :tmi.twitch.tv CLEARCHAT #nesszerra :bob\r\n");
    assert.match(await statusText(mock), /1\/2/);
    await mock.reload();
    await mock.waitForFunction(() => window.__sockets.length > 0);
    const { avatar, color } = (await prefs()).alice;
    assert.deepEqual([avatar, color], ["soldier", "#ff8844"], "!avatar and !color are saved and survive the reload");
    await irc(message("e", "alice", "!jump"));
    await statusHas(mock, "1/2");
    await irc(":tmi.twitch.tv CLEARCHAT #nesszerra\r\n");
    assert.match(await statusText(mock), /0\/2/);
    // !: the socket the overlay opened, waited for above
    await mock.evaluate(() => window.__sockets.at(-1)!.close());
    await statusHas(mock, "reconnecting");
    await mock.waitForFunction(() => window.__sockets.length === 2, {}, { timeout: 5000 });
    await mock.close();
    await context.close();
  };
  const live = async () => {
    const page = await browser.newPage();
    await enforceCsp(page);
    watch(page);
    const socket = page.waitForEvent("websocket", (ws) => ws.url().startsWith("wss://irc-ws.chat.twitch.tv"));
    await page.goto(base + "/overlay.html?channel=nesszerra&debug=1");
    await socket;
    await statusHas(page, "reconnecting", 15000);
    await page.close();
  };

  await Promise.all([home(), demo(), chat(), live()]);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: setup URL, transparent sprite rendering, resize, commands/preferences, cap, moderation, reload, reconnect, IRC handshake, CSP lets the IRC socket open; no page errors.",
  );
} finally {
  await Promise.all([browser.close(), homeBrowser.close()]);
}
