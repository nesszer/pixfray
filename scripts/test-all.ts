// Runs every check and stops at the first failure. Format, lint, type checks and unit tests run beside both cf builds
// and the start of a local `cf dev` (own port, own state folder, seeded test sessions); the workerd upload test waits
// for the unit tests, because its workerd dropped connections twice while they ran.
// Then the browser and end-to-end tests in two rounds. ui reads the real channel's state, and e2e resets and pauses that
// channel, so e2e waits for ui. The arena test stubs every API it reads, smoke's overlay talks to no room and dev-ui only
// reads the owner page, so those three need no order with e2e. launchChrome() lets one of the four have Chrome at a time.
// Usage: bun run test:all          (MINI_PORT=5199 by default; set MINI_BASE_URL to reuse a running, seeded server
//                                   that was started with MINI_LOCAL_TEST=1, and MINI_AUTH_SECRET to its AUTH_SECRET)
//          node scripts/test-all.ts <name>...  runs only the named tests, in the order given. The two builds run first only when a named test reads their output (no noBuild).
//                                   Names: build-versions, upload-workerd, ui, e2e-local, smoke, dev-ui, arena-browser,
//                                   encode-failures, browser-match (box only), overlay-gpu-restart, shaders, twitch-loop. `bun run test:all:box` runs the suite on cloud boxes.
// Nothing here deploys or talks to Twitch or a deployed site. The local `cf dev` runs with MINI_LOCAL_TEST=1, so
// Connect chat records a local subscription, and e2e-local.ts signs EventSub webhooks with the AUTH_SECRET from
// .dev.vars. That value is passed to the e2e process environment only and is never printed.
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { seed } from "../tests/seed-local.ts";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = process.env.MINI_PORT || "5199";
const persist = ".cloudflare/e2e-state";
const external = process.env.MINI_BASE_URL;
const base = external || "http://127.0.0.1:" + port;
const results: [name: string, status: string, time: string][] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// A .dev.vars value (MINI_<name> in the environment wins); it goes to a child's environment only, never to output.
function devVar(name: string) {
  const file = path.join(root, ".dev.vars");
  if (process.env["MINI_" + name]) return process.env["MINI_" + name];
  if (!fs.existsSync(file)) throw new Error(".dev.vars is missing; it must define " + name);
  const value = new RegExp(`^${name}=(.*)$`, "m").exec(fs.readFileSync(file, "utf8"))?.[1];
  if (value === undefined) throw new Error(".dev.vars does not define " + name);
  return value.trim().replace(/^(["'])(.*)\1$/, "$2");
}
function finish(code: number): never {
  for (const child of steps) kill(child);
  stop();
  summary();
  process.exit(code);
}
// Ends a child and everything it started. Elsewhere than Windows the dev server runs in its own process group
// (detached), so the whole group goes; a step's shell has no group of its own, so only the shell is signalled.
function kill(child: ChildProcess) {
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else if (child.pid === undefined) return;
  else
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      child.kill();
    }
}
const steps = new Set<ChildProcess>();
// One step; a failure ends the run. A step that runs beside another (quiet) holds its output until it ends, so the
// logs don't interleave.
function run(name: string, cmd: string, env: Record<string, string | undefined> = {}, quiet = false) {
  const started = Date.now();
  const header = "\n=== " + name + ": " + cmd;
  if (!quiet) console.log(header);
  const child = spawn(cmd, {
    cwd: root,
    shell: true,
    stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
    env: { ...process.env, ...env },
  });
  steps.add(child);
  const out: Buffer[] = [];
  child.stdout?.on("data", (d: Buffer) => out.push(d));
  child.stderr?.on("data", (d: Buffer) => out.push(d));
  return new Promise<void>((resolve) =>
    child.on("close", (code) => {
      steps.delete(child);
      if (quiet) console.log(header + "\n" + Buffer.concat(out).toString().trimEnd());
      results.push([name, code === 0 ? "PASS" : "FAIL", Math.round((Date.now() - started) / 1000) + " s"]);
      if (code !== 0) finish(1);
      resolve();
    }),
  );
}
let server: ChildProcess | null = null;
async function start() {
  console.log("\n=== start: bunx cf dev on " + base + " (state " + persist + ")");
  server = spawn("bunx cf dev", {
    cwd: root,
    shell: true,
    stdio: "ignore",
    detached: process.platform !== "win32", // its own process group, so stop() ends cf dev and its workerd too
    env: { ...process.env, MINI_PORT: port, MINI_PERSIST: persist, MINI_LOCAL_TEST: "1" },
  });
  for (let i = 0; i < 120; i++) {
    let status = 0;
    try {
      status = (await fetch(base + "/api/health")).status;
    } catch {}
    if (status === 200) return;
    // /api/health is 503 only when INTERNAL_SECRET or AUTH_SECRET is missing: a fresh worktree has no .dev.vars
    if (status === 503)
      throw new Error(".dev.vars is missing or incomplete in " + root + ": copy it from the main checkout");
    await sleep(500);
  }
  throw new Error("dev server did not answer on " + base);
}
function stop() {
  if (!server) return;
  kill(server); // only the tree this script started
  server = null;
}
const began = Date.now();
function summary() {
  console.log("\n=== summary");
  for (const [name, status, time] of results) console.log(status.padEnd(5) + name.padEnd(22) + time);
  console.log("total".padEnd(27) + Math.round((Date.now() - began) / 1000) + " s");
}
process.on("exit", stop);
// Ctrl-C no longer reaches the detached dev server's group, so the run ends it here.
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => finish(130));

type TestSpec = {
  label: string;
  cmd: string;
  server: boolean;
  quiet: boolean;
  env?: () => Record<string, string | undefined>;
  // Only needs `cf dev`, which serves the source and never reads the build output (.cloudflare/output). Named mode
  // skips both cf builds when every named test sets it.
  noBuild?: boolean;
};
// Every named test: its display name, its command, whether it needs the seeded server (and MINI_BASE_URL), and whether
// its output is held until it ends (quiet).
const TESTS: Record<string, TestSpec> = {
  "build-versions": { label: "module versions", cmd: "node tests/build-versions.ts", server: false, quiet: false },
  "upload-workerd": { label: "upload (workerd)", cmd: "node tests/upload-workerd.ts", server: false, quiet: false },
  ui: { label: "ui (dashboard/admin)", cmd: "node tests/ui.ts", server: true, quiet: false, noBuild: true },
  "e2e-local": {
    label: "e2e local",
    cmd: "node tests/e2e-local.ts",
    server: true,
    quiet: false,
    env: () => ({ MINI_AUTH_SECRET: devVar("AUTH_SECRET") }), // read only when this test runs
    noBuild: true,
  },
  smoke: { label: "smoke (v1 overlay)", cmd: "node tests/smoke.ts", server: true, quiet: true, noBuild: true },
  "dev-ui": { label: "dev-ui (owner page)", cmd: "node tests/dev-ui.ts", server: true, quiet: true, noBuild: true },
  "arena-browser": {
    label: "arena browser",
    cmd: "node tests/arena-browser.ts",
    server: true,
    quiet: true,
    noBuild: true,
  },
  "overlay-gpu-restart": {
    label: "overlay graphics restart",
    cmd: "node tests/overlay-gpu-restart.ts",
    server: true,
    quiet: true,
  },
  "encode-failures": {
    label: "encode failures",
    cmd: "node tests/encode-failures.ts",
    server: true,
    quiet: true,
    noBuild: true,
  },
  "browser-match": {
    label: "Blood against Chromium",
    cmd: "node tests/browser-match.ts",
    server: false,
    quiet: true,
    noBuild: true,
  },
  shaders: { label: "home page shaders", cmd: "node tests/shaders.ts", server: false, quiet: true },
  // reads the test site's build, which is the last of the two builds
  "twitch-loop": { label: "sign-up to first !fray", cmd: "node tests/twitch-loop.ts", server: false, quiet: true },
};
// Named mode: every name must be known before any build or child process starts.
const names = process.argv.slice(2);
for (const name of names) {
  if (!Object.prototype.hasOwnProperty.call(TESTS, name)) {
    console.error(`unknown test: ${name}. Known: ${Object.keys(TESTS).join(", ")}`);
    process.exit(2);
  }
}
function runTest(name: string) {
  // as: every caller passes a key of TESTS; names from the command line are checked first
  const test = TESTS[name] as TestSpec;
  const env: Record<string, string | undefined> = test.server ? { MINI_BASE_URL: base } : {};
  return run(test.label, test.cmd, { ...env, ...(test.env ? test.env() : {}) }, test.quiet);
}
// Starts the server, seeds the test sessions with it stopped, and starts it again.
async function startSeeded() {
  await start(); // first start creates the local AuthStore, then sessions are seeded with the server stopped
  await fetch(base + "/api/session", { headers: { Cookie: "__Host-mini_session=" + "0".repeat(64) } });
  stop();
  await sleep(1500);
  const cookies = seed(path.join(root, persist));
  process.env.MINI_OWNER_COOKIE = cookies.owner;
  await start();
}

try {
  if (names.length) {
    // as: every name was checked against TESTS above
    if (names.some((name) => !(TESTS[name] as TestSpec).noBuild)) {
      await run("cf build", "bunx cf build");
      await run("cf build (test)", "bunx cf build --mode test");
    }
    // as: every name was checked against TESTS above
    if (!external && names.some((name) => (TESTS[name] as TestSpec).server)) await startSeeded();
    for (const name of names) await runTest(name);
  } else {
    const built = (async () => {
      await run("cf build", "bunx cf build");
      await run("cf build (test)", "bunx cf build --mode test");
      await runTest("build-versions");
    })();
    await Promise.all([
      (async () => {
        await run("format, lint, types, unit tests", "bun run check", {}, true);
        await built;
        await runTest("upload-workerd");
      })(),
      (async () => {
        await built;
        if (!external) await startSeeded();
      })(),
    ]);
    await runTest("ui");
    await Promise.all([
      runTest("e2e-local"),
      (async () => {
        await runTest("smoke");
        await runTest("dev-ui");
        await runTest("arena-browser");
        await runTest("encode-failures");
        await runTest("overlay-gpu-restart");
        await runTest("shaders");
        await runTest("twitch-loop");
      })(),
    ]);
  }
} catch (error) {
  console.error(error);
  results.push(["harness", "FAIL", ""]);
  finish(1);
}
finish(0);
