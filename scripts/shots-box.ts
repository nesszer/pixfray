// Takes full-page screenshots of the local site on one cloud box, up to 8 at a time, and brings the PNG files back to a
// folder outside the repo. Prints their absolute paths. Usage: bun run shots:box <path>... [--widths 390,1280] [--jobs 8]
//   [--as owner|alice|bob|carol] [--out <folder outside the repo, empty or new>]
// The box builds the site, starts a local server, takes the pictures with no network (unshare -n) and prints them as
// base64 lines. This machine only checks each picture (PNG signature, sha256), saves it and prints the path.
// A box that cannot start says NO BOX. Any failure exits 1 and names the page and width; bad arguments exit 2.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { STARTED } from "./lib/check-box.ts";
import {
  FRAME_SCRIPT,
  readArgs,
  readLine,
  remoteCommand,
  shotList,
  verdict,
  type Bad,
  type Line,
  type Options,
  type Shot,
} from "./lib/shots-box.ts";

const REPO = resolve(import.meta.dirname, "..");
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const COOKIE = "__Host-mini_session";
const PORT = 5197;
const BASE = "http://127.0.0.1:" + PORT;
const PERSIST = ".cloudflare/shots-state";
const SERVER_LOG = ".cloudflare/shots-server.log";
const PAGE_TIME_MS = 75_000;
// the box's software GPU cannot hold a layer taller than 8192 px: without the first flag a taller page's picture starts over at its top
const CHROME_ARGS = ["--disable-gpu-compositing", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"];
// scrolls to the bottom and back so lazy pictures load before the full-page shot
const SCROLL =
  "(async()=>{const h=innerHeight;for(let y=h,i=0;y<document.documentElement.scrollHeight&&i<12;y+=h,i++){scrollTo({top:y,behavior:'instant'});await new Promise(r=>setTimeout(r,100))}scrollTo({top:0,behavior:'instant'})})()";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function refuse(text: string): never {
  console.error("shots:box: " + text);
  process.exit(2);
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

// The real path of a folder that may not exist yet: the nearest existing parent, resolved, plus the rest.
function realOf(path: string): string {
  let dir = resolve(path);
  const rest: string[] = [];
  while (!existsSync(dir)) {
    rest.unshift(basename(dir));
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return join(realpathSync.native(dir), ...rest);
}

// Runs on the box only, with no network. Prints SHOT, BAD and TIME lines on stdout; build and server output go to stderr.
async function runOnBox(args: string[]) {
  const internal = Object.values(networkInterfaces()).every((list) => (list ?? []).every((i) => i.internal));
  if (process.platform !== "linux" || !internal)
    refuse("--on-box is refused here: it runs only on a box with no network");
  process.setMaxListeners(40); // launchChrome adds one exit listener per browser
  // loaded here only: the Mac side imports this file and must not load the browser code
  const { launchChrome } = await import("../tests/chrome.ts");
  const { cookies, seed } = await import("../tests/seed-local.ts");
  type Chrome = Awaited<ReturnType<typeof launchChrome>>;

  let server: ChildProcess | null = null;
  const startServer = () => {
    mkdirSync(dirname(SERVER_LOG), { recursive: true });
    const log = openSync(SERVER_LOG, "w");
    server = spawn("bunx cf dev", {
      shell: true,
      stdio: ["ignore", log, log],
      detached: true, // its own process group, so stopServer ends cf dev and its workerd too
      env: { ...process.env, MINI_PORT: String(PORT), MINI_PERSIST: PERSIST, MINI_LOCAL_TEST: "1" },
    });
    closeSync(log); // the child keeps its own copy
  };
  const stopServer = () => {
    const pid = server?.pid;
    if (pid !== undefined) {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        // already gone
      }
    }
    server = null;
  };
  process.on("SIGTERM", () => {
    stopServer();
    process.exit(1);
  });
  const healthy = async (): Promise<boolean> => {
    for (let i = 0; i < 120; i++) {
      let status = 0;
      try {
        status = (await fetch(BASE + "/api/health")).status;
      } catch {
        // not up yet
      }
      if (status === 200) return true;
      if (status === 503) break;
      await sleep(500);
    }
    return false;
  };
  // a server that does not answer ends the run with its log, so the cause is on screen
  const mustBeHealthy = async () => {
    if (await healthy()) return;
    stopServer();
    const log = existsSync(SERVER_LOG) ? readFileSync(SERVER_LOG, "utf8") : "";
    console.error("shots:box: the dev server did not answer on " + BASE + ". Last lines of its log:");
    console.error(log.slice(-2000));
    process.exit(1);
  };

  try {
    const opts: Options = readArgs(args);
    const shots = shotList(opts);
    const built = spawnSync("bunx cf build", {
      shell: true,
      encoding: "utf8",
      maxBuffer: 50 * 1024 * 1024,
    });
    if (built.status !== 0) {
      const output = (built.stdout ?? "") + (built.stderr ?? "");
      console.error(output.slice(-2000));
      console.error("shots:box: bunx cf build failed with " + (built.status ?? "no status"));
      process.exit(1);
    }
    rmSync(join(REPO, PERSIST), { recursive: true, force: true });

    const cookie = opts.as === null ? null : cookies[opts.as];
    startServer();
    await mustBeHealthy();
    // the first request creates the local auth store; the test sessions are then written into it (as test-all does)
    await fetch(BASE + "/api/session", { headers: { cookie: COOKIE + "=" + "0".repeat(64) } }).catch(() => undefined);
    stopServer();
    await sleep(1500);
    seed(PERSIST);
    startServer();
    await mustBeHealthy();
    const began = Date.now();

    const shoot = async (chrome: Chrome, s: Shot, stage: (name: string) => void): Promise<Buffer> => {
      const context = await chrome.newContext({
        viewport: { width: s.width, height: s.width < 600 ? 844 : 900 },
        reducedMotion: "reduce",
      });
      const errors: string[] = [];
      try {
        await context.addInitScript({ content: FRAME_SCRIPT });
        // secure is needed: Chrome refuses a __Host- cookie that is not secure
        if (cookie !== null)
          await context.addCookies([{ name: COOKIE, value: cookie, domain: "127.0.0.1", path: "/", secure: true }]);
        const tab = await context.newPage();
        tab.on("pageerror", (e) => errors.push("page error: " + e.message));
        tab.on("crash", () => errors.push("the page crashed"));
        stage("opening the page");
        const response = await tab.goto(BASE + s.page, { waitUntil: "load", timeout: 40_000 });
        if (response !== null && response.status() >= 400) errors.push("status " + response.status());
        const origin = new URL(tab.url() || BASE).origin;
        if (origin !== BASE) errors.push("left the local site: " + origin);
        stage("scrolling");
        await tab.evaluate(SCROLL);
        stage("waiting for the network");
        await tab.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
        await tab.waitForTimeout(1500);
        // stop the 3D frames before the picture; a frame that is already gone is fine
        for (const frame of tab.frames()) await frame.evaluate("window.__shotHold = true").catch(() => undefined);
        stage("taking the picture");
        const bytes = await tab.screenshot({ fullPage: true, type: "png", animations: "disabled", timeout: 40_000 });
        if (errors.length > 0) throw new Error(errors.join("; "));
        return bytes;
      } finally {
        await context.close().catch(() => undefined);
      }
    };

    // pages in the given order, and within a page the widest width first
    const queue: Shot[] = shots
      .slice()
      .sort((a, b) => opts.pages.indexOf(a.page) - opts.pages.indexOf(b.page) || b.width - a.width);
    let failed = 0;
    // one line at a time: each write waits until it has left the process
    const send = (line: string) => new Promise<void>((done) => process.stdout.write(line + "\n", () => done()));
    const lane = async () => {
      let chrome: Chrome = await launchChrome(CHROME_ARGS);
      for (let s = queue.shift(); s !== undefined; s = queue.shift()) {
        let stage = "opening the page";
        let timer: ReturnType<typeof setTimeout> | undefined;
        const limit = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("timed out while " + stage)), PAGE_TIME_MS);
        });
        const work = shoot(chrome, s, (name) => {
          stage = name;
        });
        work.catch(() => undefined); // a late failure of a timed-out picture is not reported twice
        try {
          const bytes = Buffer.from(await Promise.race([work, limit]));
          await send("SHOT " + s.page + " " + s.width + " " + sha256(bytes) + " " + bytes.toString("base64"));
        } catch (error) {
          failed++;
          const reason = message(error).replace(/\s+/g, " ").slice(0, 300);
          await send("BAD " + s.page + " " + s.width + " " + reason);
          if (reason.startsWith("timed out while ")) {
            // the old Chrome may be stuck: the next picture gets a new one, and the old one is not waited for
            const old = chrome;
            chrome = await launchChrome(CHROME_ARGS);
            old.close().catch(() => undefined);
          }
        } finally {
          clearTimeout(timer);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(opts.jobs, shots.length) }, lane));
    const seconds = ((Date.now() - began) / 1000).toFixed(2);
    await send("TIME " + seconds + " " + opts.jobs);
    stopServer();
    process.exit(failed === 0 ? 0 : 1);
  } catch (error) {
    console.error("shots:box: " + message(error));
    stopServer();
    process.exit(1);
  }
}

// Runs the remote command with the box command and passes each line on. Never runs the pictures here.
function runBox(
  remote: string,
  onLine: (line: Line) => void,
): Promise<{ started: boolean; status: number | null; stderr: string }> {
  return new Promise((resolveRun) => {
    let started = false;
    let rest = "";
    let stderr = "";
    const handle = (raw: string) => {
      const text = raw.replace(/\r$/, "");
      if (text === STARTED) {
        started = true;
        return;
      }
      const parsed = readLine(text);
      if (parsed !== null) onLine(parsed);
      else if (text.length > 0) stderr = (stderr + text + "\n").slice(-8000);
    };
    let child: ChildProcess;
    try {
      child = spawn("box", ["run", remote], { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      resolveRun({ started: false, status: null, stderr: message(error) });
      return;
    }
    const stop = () => {
      child.kill();
      process.exit(130);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      const parts = (rest + chunk).split("\n");
      rest = parts.pop() ?? "";
      for (const part of parts) handle(part);
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-8000);
    });
    // a missing box command is an error event: nothing runs here instead
    child.on("error", (error) => resolveRun({ started: false, status: null, stderr: stderr + message(error) }));
    child.on("close", (code) => {
      if (rest.length > 0) handle(rest);
      resolveRun({ started, status: code, stderr });
    });
  });
}

function outFolder(out: string | null): string {
  if (out === null) return realpathSync.native(mkdtempSync(join(tmpdir(), "shots-box-")));
  const target = realOf(out);
  const repo = realpathSync.native(REPO);
  if (target === repo || target.startsWith(repo + sep)) refuse("--out must be outside the repo: " + target);
  if (existsSync(target)) {
    if (!statSync(target).isDirectory()) refuse("--out is not a folder: " + target);
    if (readdirSync(target).length > 0) refuse("--out is not empty: " + target);
  }
  try {
    mkdirSync(target, { recursive: true });
  } catch (error) {
    refuse("cannot make the --out folder: " + message(error));
  }
  return target;
}

async function runHere(argv: string[]) {
  let opts: Options;
  try {
    opts = readArgs(argv);
  } catch (error) {
    refuse(message(error));
  }
  const out = outFolder(opts.out);
  const shots = shotList(opts);
  const bad: Bad[] = [];
  const saved = new Set<string>();
  const onLine = (line: Line) => {
    if (line.kind === "time") {
      console.error("shots:box: pictures took " + line.seconds + " s, " + line.jobs + " at a time");
      return;
    }
    if (line.kind === "bad") {
      bad.push({ page: line.page, width: line.width, reason: line.reason });
      return;
    }
    if (line.kind !== "shot") return;
    const target = shots.find((s) => s.page === line.page && s.width === line.width);
    if (target === undefined) return;
    const bytes = Buffer.from(line.base64, "base64");
    if (!bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
      bad.push({ page: target.page, width: target.width, reason: "not a PNG" });
    } else if (sha256(bytes) !== line.sha256) {
      bad.push({ page: target.page, width: target.width, reason: "sha256 does not match what the box sent" });
    } else {
      const path = join(out, target.file);
      try {
        writeFileSync(path, bytes, { flag: "wx" }); // never replaces a file that appeared since the start
        saved.add(target.file);
        console.log(path); // printed as each picture arrives
      } catch (error) {
        bad.push({ page: target.page, width: target.width, reason: "not saved: " + message(error) });
      }
    }
  };
  const result = await runBox(remoteCommand(opts), onLine);
  const { lines, code } = verdict({ started: result.started, status: result.status, shots, saved, bad });
  for (const l of lines) console.error(l);
  if (code !== 0) {
    const tail = result.stderr.trimEnd().split("\n").slice(-25).join("\n");
    if (tail.length > 0) console.error("=== box output, last lines\n" + tail);
  }
  // a folder made for this run and left with no picture is removed
  if (opts.out === null && saved.size === 0) rmdirSync(out);
  process.exitCode = code;
}

const argv = process.argv.slice(2);
if (argv.includes("--on-box")) {
  await runOnBox(argv.filter((a) => a !== "--on-box"));
} else {
  await runHere(argv);
}
