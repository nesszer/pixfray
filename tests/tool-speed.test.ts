// Command-line tools run as child processes: scripts/ops.ts postdeploy (a fake Playwright and a fake owner API) and
// scripts/devtools.ts clean (a local fake test site). The fakes live in this process or on 127.0.0.1. Every child gets a
// made-up token and a secrets path that does not exist, so nothing reaches a real host.
// Run with: node --import ./tests/register.ts --test tests/tool-speed.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import site from "../site.config.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const opsScript = path.join(root, "scripts", "ops.ts");
const devtoolsScript = path.join(root, "scripts", "devtools.ts");
const FAKE_TOKEN = "made-up-token-for-tests";
const CHILD_TIMEOUT_MS = 30_000;
const channel = site.defaultChannel.toLowerCase();
const PROFILE_HINT =
  "ops: set PIXFRAY_CHROME_PROFILE to a Chrome user data folder signed in to Twitch and to the site as the owner\n";
const USAGE = "node scripts/ops.ts postdeploy [--test]\n";

type Run = { status: number | null; stdout: string; stderr: string };

// Async on purpose: the fake site lives in this process, so the child must not block the event loop.
function runChild(args: string[], env: Record<string, string>): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: root,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), CHILD_TIMEOUT_MS);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "tool-speed-"));
}

function readLog(file: string): string[] {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

// ---- ops: a fake Playwright that logs when it is loaded, and a fake owner API behind page.evaluate ----

type AdminFake = { delayMs: number; status: number; body: unknown };
type OwnerFake = { channels: unknown; admin: Record<string, AdminFake> };

// The fake module body. CONFIG (log path and owner fixtures) is written above it by writeFakePlaywright.
const FAKE_PLAYWRIGHT_BODY = `import fs from "node:fs";
const LOG = CONFIG.log;
const OWNER = CONFIG.owner;
function note(line) {
  fs.appendFileSync(LOG, line + "\\n");
}
note("loaded @playwright/test");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const ADMIN = "/api/admin/";
async function ownerFetch(url) {
  const u = String(url);
  note("api start " + u);
  let reply = { status: 404, body: null };
  if (u === "/api/dev/channels") reply = { status: 200, body: OWNER.channels };
  if (u.startsWith(ADMIN) && OWNER.admin[u.slice(ADMIN.length)]) {
    const cfg = OWNER.admin[u.slice(ADMIN.length)];
    await sleep(cfg.delayMs);
    reply = { status: cfg.status, body: cfg.body };
  }
  note("api end " + u);
  return new Response(JSON.stringify(reply.body), {
    status: reply.status,
    headers: { "content-type": "application/json" },
  });
}
export const chromium = {
  async launchPersistentContext(dir, options) {
    note("launch " + JSON.stringify({ dir, options }));
    return {
      async newPage() {
        return {
          async goto(url) {
            note("goto " + url);
          },
          async evaluate(fn, arg) {
            const real = globalThis.fetch;
            globalThis.fetch = ownerFetch;
            try {
              return await fn(arg);
            } finally {
              globalThis.fetch = real;
            }
          },
        };
      },
      async close() {
        note("close");
      },
    };
  },
};
`;

// Writes the fake module and a preload that makes "@playwright/test" resolve to it. Returns the log and the preload URL.
function writeFakePlaywright(dir: string, owner: OwnerFake): { log: string; preload: string } {
  const log = path.join(dir, "load.log");
  const fakeFile = path.join(dir, "fake-playwright.mjs");
  const preloadFile = path.join(dir, "preload.mjs");
  fs.writeFileSync(fakeFile, "const CONFIG = " + JSON.stringify({ log, owner }) + ";\n" + FAKE_PLAYWRIGHT_BODY);
  const fakeUrl = JSON.stringify(pathToFileURL(fakeFile).href);
  fs.writeFileSync(
    preloadFile,
    `import { registerHooks } from "node:module";
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@playwright/test") return { url: ${fakeUrl}, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
`,
  );
  return { log, preload: pathToFileURL(preloadFile).href };
}

const EMPTY_OWNER: OwnerFake = { channels: { builtin: [], channels: [] }, admin: {} };

function adminBody(connected: boolean, error?: string) {
  return {
    config: { botEnabled: true },
    chatStatus: connected ? { connected: true } : { connected: false, error },
    lootOn: false,
  };
}

// alpha is the slowest read and comes first, so an overlapping implementation would show it.
function owner(betaConnected: boolean, betaError?: string): OwnerFake {
  return {
    channels: {
      builtin: ["alpha", "beta"],
      channels: [
        { login: "gamma", pausedAt: null },
        { login: "delta", pausedAt: 1767225600000 },
      ],
    },
    admin: {
      alpha: { delayMs: 150, status: 200, body: adminBody(true) },
      beta: { delayMs: 20, status: 200, body: adminBody(betaConnected, betaError) },
      gamma: { delayMs: 60, status: 200, body: adminBody(false, "not yet") },
      delta: { delayMs: 0, status: 200, body: adminBody(true) },
    },
  };
}

// A row as ops prints it: the flag, the login padded to 16, the status, the chat part, then the bot and loot parts.
const row = (flag: "ok  " | "FAIL", login: string, chat: string) =>
  `${flag} ${login.padEnd(16)} 200 ${chat}, bot on, no loot`;

const ADMIN_START = "api start /api/admin/";
const ADMIN_END = "api end /api/admin/";

// True when two /api/admin reads are open at once in the order the fake recorded them.
function adminReadsOverlap(lines: string[]): boolean {
  let open = 0;
  for (const line of lines) {
    if (line.startsWith(ADMIN_START)) {
      if (open > 0) return true;
      open++;
    } else if (line.startsWith(ADMIN_END)) {
      open--;
    }
  }
  return false;
}

function adminStarts(lines: string[]): string[] {
  return lines.filter((l) => l.startsWith(ADMIN_START)).map((l) => l.slice(ADMIN_START.length));
}

test("ops: help, an unknown command and a missing profile answer without loading Playwright", async () => {
  const dir = tempDir();
  try {
    const { log, preload } = writeFakePlaywright(dir, EMPTY_OWNER);
    const env = { PIXFRAY_CHROME_PROFILE: "" };

    const noArgs = await runChild(["--import", preload, opsScript], env);
    assert.equal(noArgs.status, 0, noArgs.stderr);
    assert.equal(noArgs.stdout, USAGE);
    assert.deepEqual(readLog(log), []);

    const unknown = await runChild(["--import", preload, opsScript, "nope"], env);
    assert.equal(unknown.status, 1, unknown.stderr);
    assert.equal(unknown.stdout, USAGE);
    assert.deepEqual(readLog(log), []);

    const empty = await runChild(["--import", preload, opsScript, "postdeploy"], env);
    assert.equal(empty.status, 1, empty.stdout);
    assert.equal(empty.stderr, PROFILE_HINT);
    assert.deepEqual(readLog(log), []);

    const missing = path.join(dir, "no-such-profile");
    const absent = await runChild(["--import", preload, opsScript, "postdeploy"], {
      PIXFRAY_CHROME_PROFILE: missing,
    });
    assert.equal(absent.status, 1, absent.stdout);
    assert.equal(absent.stderr, PROFILE_HINT);
    assert.deepEqual(readLog(log), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ops: postdeploy still opens the profile and prints the channels in order", async () => {
  const dir = tempDir();
  try {
    const profile = path.join(dir, "profile");
    fs.mkdirSync(profile);
    const { log, preload } = writeFakePlaywright(dir, owner(true));
    const r = await runChild(["--import", preload, opsScript, "postdeploy"], { PIXFRAY_CHROME_PROFILE: profile });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(
      r.stdout,
      [
        row("ok  ", "alpha", "chat ok"),
        row("ok  ", "beta", "chat ok"),
        row("ok  ", "gamma", "chat NOT connected (not yet)"),
      ].join("\n") + "\n",
    );

    const lines = readLog(log);
    const launch = lines.find((l) => l.startsWith("launch "));
    assert.ok(launch, "the Chrome profile was never opened");
    assert.equal(JSON.parse(launch.slice("launch ".length)).dir, profile);
    assert.deepEqual(adminStarts(lines), ["alpha", "beta", "gamma"]);
    assert.equal(adminReadsOverlap(lines), false, "two /api/admin reads overlapped");
    assert.ok(lines.includes("close"), "the browser context was not closed");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ops: postdeploy fails when a built-in channel is not connected", async () => {
  const dir = tempDir();
  try {
    const profile = path.join(dir, "profile");
    fs.mkdirSync(profile);
    const { preload } = writeFakePlaywright(dir, owner(false, "boom"));
    const r = await runChild(["--import", preload, opsScript, "postdeploy"], { PIXFRAY_CHROME_PROFILE: profile });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(
      r.stdout,
      [
        row("ok  ", "alpha", "chat ok"),
        row("FAIL", "beta", "chat NOT connected (boom)"),
        row("ok  ", "gamma", "chat NOT connected (not yet)"),
      ].join("\n") + "\n",
    );
    assert.equal(r.stderr, "ops: 1 built-in or loot channel(s) not connected\n");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- devtools: a local fake test site that records each request with its start and end order ----

type Req = { method: string; path: string; body: unknown };
type Reply = { status: number; body: unknown };
type Route = (req: Req) => Reply;
type Seen = Req & { start: number; end: number };

// Each request is answered after about 100 ms. start and end are counters in arrival order, so overlap and order
// are read from sequence numbers, never from the clock.
async function fakeSite(route: Route): Promise<{ base: string; seen: Seen[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
  let seq = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    req.on("end", () => {
      const start = seq++;
      const raw = Buffer.concat(chunks).toString("utf8");
      const request: Req = {
        method: req.method ?? "",
        path: req.url ?? "",
        body: raw ? JSON.parse(raw) : undefined,
      };
      const reply = route(request);
      setTimeout(() => {
        const end = seq++;
        seen.push({ ...request, start, end });
        res.writeHead(reply.status, { "content-type": "application/json" });
        res.end(JSON.stringify(reply.body));
      }, 100);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("the fake site has no port");
  return {
    base: "http://127.0.0.1:" + address.port,
    seen,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

// The value of one JSON field of a request body, or undefined.
function field(body: unknown, key: string): unknown {
  if (typeof body !== "object" || body === null) return undefined;
  return Object.entries(body).find(([name]) => name === key)?.[1];
}

const stateRoute = `/api/state/${channel}`;
const spritePath = `/api/devtools/${channel}/sprite`;
const adminPath = `/api/admin/${channel}`;

const cleanRoute: Route = (req) => {
  if (req.method === "GET" && req.path === stateRoute)
    return {
      status: 200,
      body: {
        players: [{ userId: "testbot:a" }, { userId: "testbot:b" }, { userId: "testbot:z" }, { userId: "424242" }],
      },
    };
  if (req.method === "DELETE" && req.path === spritePath) return { status: 200, body: { removed: [] } };
  if (req.method === "POST" && req.path === adminPath) return { status: 200, body: { ok: true } };
  return { status: 404, body: { error: "not faked" } };
};

// The first reply that `refuse` returns wins; otherwise the base route answers.
function withRefusal(refuse: (req: Req) => Reply | undefined, base: Route): Route {
  return (req) => refuse(req) ?? base(req);
}

function devtoolsEnv(base: string, secrets: string): Record<string, string> {
  return { MINI_DEVTOOLS_BASE: base, DEV_TOOLS_TOKEN: FAKE_TOKEN, MINI_SECRETS: secrets };
}

// True when two of the requests were in flight at once.
function overlapping(list: Seen[]): boolean {
  return list.some((a) => list.some((b) => a !== b && a.start < b.end && b.start < a.end));
}

test("devtools clean: same requests, each step together, sprites before bots", async () => {
  const dir = tempDir();
  const fake = await fakeSite(cleanRoute);
  try {
    const r = await runChild([devtoolsScript, "clean"], devtoolsEnv(fake.base, path.join(dir, "no-secrets.json")));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `removed test bots, their profiles and their viewer sprites from ${channel}\n`);

    const seen = fake.seen;
    assert.equal(seen.length, 10, JSON.stringify(seen));
    const gets = seen.filter((s) => s.method === "GET");
    const deletes = seen.filter((s) => s.method === "DELETE");
    const posts = seen.filter((s) => s.method === "POST");
    assert.equal(gets.length, 1);
    assert.equal(deletes.length, 4);
    assert.equal(posts.length, 5);
    const [state] = gets;
    assert.ok(state, "no state read");
    assert.equal(state.path, stateRoute);
    assert.ok(deletes.every((d) => d.path === spritePath));
    assert.deepEqual(deletes.map((d) => field(d.body, "login")).sort(), [
      "testbot_a",
      "testbot_b",
      "testbot_c",
      "testbot_d",
    ]);
    assert.ok(posts.every((p) => p.path === adminPath && field(p.body, "action") === "removePlayer"));
    assert.deepEqual(posts.map((p) => field(p.body, "userId")).sort(), [
      "testbot:a",
      "testbot:b",
      "testbot:c",
      "testbot:d",
      "testbot:z",
    ]);

    assert.ok(
      state.end < Math.min(...deletes.map((d) => d.start)),
      "the state read must finish before the first sprite delete starts",
    );
    assert.ok(
      Math.max(...deletes.map((d) => d.end)) < Math.min(...posts.map((p) => p.start)),
      "every sprite delete must finish before the first removePlayer starts",
    );
    assert.ok(overlapping(deletes), "the sprite deletes must overlap in time");
    assert.ok(overlapping(posts), "the removePlayer requests must overlap in time");
  } finally {
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("devtools clean: a refused step stops the next one", async () => {
  const dir = tempDir();
  const secrets = path.join(dir, "no-secrets.json");
  try {
    // (a) the state read is refused: no write may reach the site.
    const stateRefused = await fakeSite(
      withRefusal(
        (req) =>
          req.method === "GET" && req.path === stateRoute
            ? { status: 401, body: { error: "unauthorized" } }
            : undefined,
        cleanRoute,
      ),
    );
    try {
      const a = await runChild([devtoolsScript, "clean"], devtoolsEnv(stateRefused.base, secrets));
      assert.equal(a.status, 1, a.stdout + a.stderr);
      assert.equal(a.stdout, "");
      const lines = a.stderr.trim().split("\n");
      assert.equal(lines.length, 1, a.stderr);
      assert.ok(lines[0]?.startsWith(`devtools: GET /api/state/${channel} `), a.stderr);
      assert.equal(
        stateRefused.seen.filter((s) => s.method !== "GET").length,
        0,
        "a write reached the site after the state read was refused",
      );
    } finally {
      await stateRefused.close();
    }

    // (b) one sprite delete is refused: no removePlayer may be sent.
    const spriteRefused = await fakeSite(
      withRefusal(
        (req) =>
          req.method === "DELETE" && req.path === spritePath && field(req.body, "login") === "testbot_b"
            ? { status: 500, body: { error: "boom" } }
            : undefined,
        cleanRoute,
      ),
    );
    try {
      const b = await runChild([devtoolsScript, "clean"], devtoolsEnv(spriteRefused.base, secrets));
      assert.equal(b.status, 1, b.stdout + b.stderr);
      assert.equal(b.stdout, "");
      const lines = b.stderr.trim().split("\n");
      assert.equal(lines.length, 1, b.stderr);
      assert.ok(lines[0]?.startsWith(`devtools: DELETE ${spritePath} `), b.stderr);
      assert.equal(
        spriteRefused.seen.filter((s) => s.method === "POST").length,
        0,
        "a removePlayer was sent after a sprite delete was refused",
      );
    } finally {
      await spriteRefused.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
