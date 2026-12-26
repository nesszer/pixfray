// Every browser test runs in hidden (headless) Chrome with WebGL on the GPU; HEADLESS=0 shows the windows. Either way
// it never takes focus from the window the owner is using: Chrome starts without a window, each page opens as a
// background window (on the second monitor when shown; BROWSER_POS="x,y" moves it) through CDP, and Playwright drives
// it over connectOverCDP. --hide-scrollbars keeps widths like a phone's overlay scrollbars. Chrome is ended when the
// test process ends, however it ends, by a small watcher process. On a cloud box CHROME_PATH is scripts/box-chrome.sh,
// which starts Blood Browser (or Chromium with TEST_BROWSER=chromium).
import { chromium } from "@playwright/test";
import type { Browser, BrowserContext, BrowserContextOptions, CDPSession, Page } from "@playwright/test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const CHROME =
  process.env.CHROME_PATH ||
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : process.platform === "linux"
      ? "/usr/bin/chromium"
      : "C:/Program Files/Google/Chrome/Application/chrome.exe");
// The GPU backend: Direct3D 11 on Windows, Metal on macOS (both give hardware WebGL2, even headless); a Linux box has no
// GPU, so a software driver draws WebGL2 on the CPU there (on our boxes Mesa's, which scripts/box-chrome.sh picks).
const ANGLE = process.platform === "darwin" ? "metal" : process.platform === "linux" ? "swiftshader" : "d3d11";
// WebGL is drawn on the CPU: tests/light-chrome.ts draws less there.
export const SOFTWARE_GL = ANGLE === "swiftshader";
const [left = -3400, top = -1000] = (process.env.BROWSER_POS || "").split(",").filter(Boolean).map(Number);

const PROFILE = "pixfray-test-chrome-";
const PROFILE_NAME = /^pixfray-test-chrome-(\d{1,5})$/;
const DAY = 24 * 60 * 60 * 1000;

// Hidden unless HEADLESS=0.
export function modeFlags(headless: string | undefined): string[] {
  return headless === "0" ? [] : ["--headless=new"];
}

// The port of a profile folder old enough to remove (exact name, older than a day), else null.
export function leftoverPort(name: string, mtimeMs: number, now: number): number | null {
  const port = Number(PROFILE_NAME.exec(name)?.[1] ?? NaN);
  return port <= 65535 && now - mtimeMs > DAY ? port : null;
}

// Whether something may be listening on a local port: only a refused connection counts as nothing there.
function listening(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", (error: NodeJS.ErrnoException) => resolve(error.code !== "ECONNREFUSED"));
  });
}

// Removes the profile folders under `dir` that earlier runs left: old, and no Chrome listening on their port. One at a
// time and best effort, so a folder that cannot be removed is skipped.
export async function removeLeftovers(dir: string, now = Date.now()) {
  for (const name of await fs.promises.readdir(dir)) {
    if (!PROFILE_NAME.test(name)) continue;
    try {
      const folder = path.join(dir, name);
      const stat = await fs.promises.lstat(folder);
      const port = leftoverPort(name, stat.mtimeMs, now);
      if (port === null || !stat.isDirectory() || (await listening(port))) continue;
      await fs.promises.rm(folder, { recursive: true, force: true });
    } catch {
      // another run removed it, or it cannot be removed: try again next launch
    }
  }
}

// Run by a second node process: its stdin closes when this process ends, however it ends, and then it ends Chrome.
const WATCH = 'process.stdin.resume().on("end", () => { try { process.kill(Number(process.argv[1])); } catch {} });';

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        address && typeof address === "object" ? resolve(address.port) : reject(new Error("no port")),
      );
    });
  });
}

// One browser test at a time on a machine, across every checkout: the process that has Chrome open listens on this port.
// A port and not a lock file, because the OS frees it however the process ends. It sits below every OS's range of
// automatic ports, so nothing gets it by chance.
export const TURN_PORT = 18797;
const TURN_WAIT_MS = 45 * 60 * 1000;

// Waits until this process holds `port`, then returns the function that gives it up.
export async function takeTurn(port = TURN_PORT, waitMs = TURN_WAIT_MS, everyMs = 1000): Promise<() => Promise<void>> {
  const started = Date.now();
  for (let told = false; ; told = true) {
    const server = net.createServer((socket) => socket.destroy());
    const code = await new Promise<string | undefined>((resolve) => {
      server.once("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
      server.listen(port, "127.0.0.1", () => resolve(undefined));
    });
    if (code === undefined) {
      server.unref(); // holding the turn never keeps a finished test running
      if (told) console.log("browser turn: started after " + Math.round((Date.now() - started) / 1000) + " s");
      return () => new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (code !== "EADDRINUSE") throw new Error("browser turn: cannot listen on port " + port + ": " + code);
    if (Date.now() - started >= waitMs)
      throw new Error("browser turn: port " + port + " is still taken after " + Math.round(waitMs / 1000) + " s");
    if (!told) console.log("browser turn: waiting for another browser test on this machine (port " + port + ")");
    await sleep(everyMs);
  }
}

// Every Chrome of this process shares one turn; the last one to close gives it up.
let turn: Promise<() => Promise<void>> | null = null;
let open = 0;
async function leaveTurn() {
  if (--open > 0 || !turn) return;
  const held = turn;
  turn = null;
  const leave = await held;
  await leave();
}

// Opens a page of `context` as a background window. Playwright attaches to the new target and reports it as the
// context's page, with the context's viewport, routes and cookies applied.
async function backgroundPage(cdp: CDPSession, context: BrowserContext, browserContextId: string) {
  const page = context.waitForEvent("page");
  await cdp.send("Target.createTarget", {
    url: "about:blank",
    browserContextId,
    newWindow: true,
    background: true,
    left,
    top,
    width: 1300,
    height: 950,
  });
  const p = await page;
  // a background window has no focus, so pages see focus as they would in the front window
  await (await context.newCDPSession(p)).send("Emulation.setFocusEmulationEnabled", { enabled: true });
  return p;
}

// Asks Chrome to close. Chrome can be gone before its answer is read, and then the answer never comes and nothing keeps this process alive (exit code 13), so Chrome's exit ends the wait too.
export async function askToClose(ask: () => Promise<unknown>, exited: Promise<unknown>): Promise<void> {
  await Promise.race([ask().catch(() => {}), exited]);
}

// A Playwright Browser on a Chrome that never activates a window. newContext, context.newPage and browser.newPage open
// background windows; close() also ends the Chrome it started and removes its profile folder (one per debugging port).
// It first waits for its turn (takeTurn), so two test runs never share the GPU with each other.
export async function launchChrome(extra: string[] = []): Promise<Browser> {
  open++;
  // a test that runs one process per browser takes the turn itself, for all of them
  turn ??= process.env.BROWSER_TURN === "held" ? Promise.resolve(async () => {}) : takeTurn();
  try {
    await turn;
  } catch (error) {
    open--;
    turn = null; // a later launch asks again
    throw error;
  }
  const port = await freePort();
  const profile = path.join(os.tmpdir(), PROFILE + port);
  fs.mkdirSync(profile, { recursive: true });
  // a reused folder keeps its old time; touch it so another run's cleanup leaves it alone while this Chrome starts
  fs.utimesSync(profile, new Date(), new Date());
  // not awaited: removing gigabytes must not hold up the launch
  void removeLeftovers(os.tmpdir()).catch(() => {});
  const child = spawn(
    CHROME,
    [
      "--user-data-dir=" + profile,
      "--remote-debugging-port=" + port,
      "--no-startup-window",
      "--no-first-run",
      "--no-default-browser-check",
      "--enable-gpu",
      `--use-angle=${ANGLE}`,
      "--ignore-gpu-blocklist",
      "--hide-scrollbars",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      ...modeFlags(process.env.HEADLESS),
      ...extra,
    ],
    { stdio: "ignore" },
  );
  const exited = new Promise<boolean>((resolve) => child.once("exit", () => resolve(true)));
  // detached: Ctrl-C or a closed terminal signals the whole process group and must not end the watcher first
  const watcher = spawn(process.execPath, ["-e", WATCH, String(child.pid)], {
    stdio: ["pipe", "ignore", "ignore"],
    detached: true,
    windowsHide: true,
  });
  watcher.unref();
  // Chrome is gone: stop the watcher, so it never signals a reused pid
  child.once("exit", () => watcher.kill());
  const stop = () => child.kill();
  process.on("exit", stop);
  let connected: Browser | null = null;
  for (let i = 0; i < 80 && !connected; i++)
    connected = await chromium.connectOverCDP("http://127.0.0.1:" + port).catch(async () => {
      await new Promise((r) => setTimeout(r, 250));
      return null;
    });
  if (!connected) {
    stop();
    await leaveTurn();
    throw new Error("Chrome did not open its debugging port " + port);
  }
  const browser = connected;
  const cdp = await browser.newBrowserCDPSession();
  const contextIds = async () => (await cdp.send("Target.getBrowserContexts")).browserContextIds;
  let queue = Promise.resolve();
  const newContext = browser.newContext.bind(browser);
  // The new context's CDP id is the one Target.getBrowserContexts gains; the queue keeps two creations from overlapping.
  browser.newContext = (options?: BrowserContextOptions) => {
    const made = queue.then(async () => {
      const before = new Set(await contextIds());
      const context = await newContext(options);
      const id = (await contextIds()).find((c) => !before.has(c));
      if (!id) throw new Error("the new browser context has no CDP id");
      // one page at a time: backgroundPage takes the context's next new page as its own
      let pages: Promise<unknown> = Promise.resolve();
      context.newPage = () => {
        const page = pages.then(() => backgroundPage(cdp, context, id));
        pages = page.catch(() => {});
        return page;
      };
      return context;
    });
    queue = made.then(
      () => {},
      () => {},
    );
    return made;
  };
  // like Playwright's browser.newPage: the page owns its context
  browser.newPage = async (options?: BrowserContextOptions) => {
    const context = await browser.newContext(options);
    const page: Page = await context.newPage();
    page.on("close", () => void context.close().catch(() => {}));
    return page;
  };
  const disconnect = browser.close.bind(browser);
  let closed = false;
  browser.close = async () => {
    await askToClose(() => cdp.send("Browser.close"), exited);
    await disconnect().catch(() => {});
    stop();
    process.off("exit", stop);
    if (!closed) {
      closed = true;
      await Promise.race([exited, sleep(5000, false, { ref: false })]);
      await leaveTurn();
    }
    // only once Chrome has really exited; if it has not after 5 s, a later launch removes the folder
    if (await Promise.race([exited, sleep(5000, false, { ref: false })]))
      await fs.promises.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  };
  return browser;
}
