// A local fake of the PixFray site for the speed tests. It listens on 127.0.0.1 only (port 0) and never reaches a real host.
// It answers the pages, API and live socket that scripts/lib/prod-check.ts and scripts/lib/staging-check.ts read, and it
// applies the edge rate limit from docs/CONTRACTS.md section 2: more than 20 counted requests in 10 s gives an HTML 429
// with Retry-After: 10 for 10 s, sockets included. Every answer waits ANSWER_DELAY_MS, so checks that run their requests
// one after another take longer than checks that run them side by side.
import http from "node:http";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Socket } from "node:net";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import site from "../site.config.js";
import { fastNow } from "./fast-clock.ts";
import { headersFor, parseHeadersFile } from "../scripts/lib/staging-check.ts";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REGISTER = path.join(ROOT, "tests", "register.ts");
export const PROD_CHECK = path.join(ROOT, "tests", "prod-check.ts");
export const STAGING_CHECK = path.join(ROOT, "tests", "staging-check.ts");
const FAST_CLOCK = path.join(ROOT, "tests", "fast-clock.ts");
export const FAKE_TOKEN = "made-up-token-for-tests";
export const COMMIT = "c".repeat(40);
export const CHILD_TIMEOUT_MS = 30_000;

const ANSWER_DELAY_MS = 150;
const WINDOW_MS = 10_000;
const LIMIT = 20;
const BLOCK_MS = 10_000;
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const COUNTED =
  /^\/(?:$|index\.html$|robots\.txt$|sitemap\.xml$|(?:admin|start|play|changelog|privacy|terms|intro)|api\/(?!eventsub)|auth\/)/;

export type SiteOptions = {
  // Version the health check reports, by milliseconds since the fake started.
  versionAt?: (elapsedMs: number) => string;
  // Version the changelog page shows, by milliseconds since the fake started. Defaults to versionAt.
  changelogAt?: (elapsedMs: number) => string;
  // Answer chat posts with 409 real_chat_connected, as a channel with a real Twitch chat does.
  realChat?: boolean;
  // Keep a copy of /api/state made just before the duel for 2 s, so the first reads after !fight do not show it.
  staleDuel?: boolean;
  // Serve the changelog page without its promised headers, by milliseconds since the fake started.
  changelogBareAt?: (elapsedMs: number) => boolean;
  // Run the fake and the check script on a clock this many times faster. Every time a test gives or reads is on that clock.
  speed?: number;
  // Health answers 503 until this many milliseconds have passed.
  healthReadyMs?: number;
};

export type SiteStats = {
  counted: number; // requests the edge rule counts
  blocked: number; // counted requests answered 429
  peak: number; // most counted requests seen in any 10 s window
  maxInFlight: number; // most requests being answered at the same time
  chatPosts: number; // POSTs to a channel chat route
  paths: string[]; // "METHOD /path" in arrival order
};

export type FakeSite = {
  url: string;
  stats(): SiteStats;
  firstRequestAt(): number | null;
  epoch: number; // when the fake started, in real time
  speed: number;
  close(): Promise<void>;
};

export type ScriptRun = {
  status: number | null;
  stdout: string;
  stderr: string;
  ms: number; // from the fake's first request to the child's exit
  stats: SiteStats;
};

// Client frames are masked; the fake only needs text, ping, and close frames from the tools.
function readFrames(buf: Buffer): { payloads: { opcode: number; text: string }[]; rest: Buffer } {
  const at8 = (i: number): number => buf[i] ?? 0;
  const payloads: { opcode: number; text: string }[] = [];
  let at = 0;
  while (buf.length - at >= 2) {
    const opcode = at8(at) & 0x0f;
    const masked = (at8(at + 1) & 0x80) !== 0;
    let len = at8(at + 1) & 0x7f;
    let p = at + 2;
    if (len === 126) {
      if (buf.length - p < 2) break;
      len = at8(p) * 256 + at8(p + 1);
      p += 2;
    } else if (len === 127) {
      if (buf.length - p < 8) break;
      len = at8(p + 4) * 16777216 + at8(p + 5) * 65536 + at8(p + 6) * 256 + at8(p + 7);
      p += 8;
    }
    const maskLen = masked ? 4 : 0;
    if (buf.length - p < maskLen + len) break;
    const mask = [at8(p), at8(p + 1), at8(p + 2), at8(p + 3)];
    p += maskLen;
    const data = Buffer.from(buf.subarray(p, p + len));
    if (masked) for (let i = 0; i < data.length; i++) data[i] = (data[i] ?? 0) ^ (mask[i % 4] ?? 0);
    payloads.push({ opcode, text: data.toString("utf8") });
    at = p + len;
  }
  return { payloads, rest: buf.subarray(at) };
}

// Server frames are not masked.
function textFrame(text: string): Buffer {
  const data = Buffer.from(text, "utf8");
  const head =
    data.length < 126
      ? Buffer.from([0x81, data.length])
      : Buffer.from([0x81, 126, data.length >> 8, data.length & 0xff]);
  return Buffer.concat([head, data]);
}

function snapshot(revision: number): Record<string, unknown> {
  return {
    type: "snapshot",
    channel: site.defaultChannel,
    revision,
    paused: false,
    chat: { connected: true, status: "enabled", bot: false, local: true },
    config: {},
    players: [],
    duels: [],
    events: [],
  };
}

const CHAT_REPLIES: Record<string, string> = {
  "!new": "PixFray 1",
  "!changelog": "!changelog is now !new. x",
  "!top": "Use !ranks instead of !top. x",
  "!elo": "!elo is retired. Use !ranks for the leaderboard.",
};

export async function startSite(opts: SiteOptions = {}): Promise<FakeSite> {
  const epoch = Date.now();
  const speed = opts.speed ?? 1;
  const clock = (): number => fastNow(epoch, speed, Date.now());
  const started = epoch;
  const versionAt = opts.versionAt ?? (() => "0.0.0");
  const changelogAt = opts.changelogAt ?? versionAt;
  const healthReadyMs = opts.healthReadyMs ?? 0;
  const rules = parseHeadersFile(fs.readFileSync(path.join(ROOT, "public", "_headers"), "utf8"));
  let firstAt: number | null = null;
  let revision = 5;
  let blockedUntil = 0;
  let inFlight = 0;
  let duel: { id: string; a: string; b: string; status: string; createdAt: number } | null = null;
  let cachedState: { at: number; body: Record<string, unknown> } | null = null;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  const stamps: number[] = [];
  const seenEdge = new Set<string>();
  const sockets = new Set<Socket>();
  const live = new Set<Socket>();
  const stats: SiteStats = { counted: 0, blocked: 0, peak: 0, maxInFlight: 0, chatPosts: 0, paths: [] };

  const snap = (): Record<string, unknown> => ({ ...snapshot(revision), duels: duel ? [duel] : [] });

  // Every change is pushed to the open sockets, a burst as one snapshot 100 ms later.
  function bump(): void {
    revision += 1;
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      for (const s of live) s.write(textFrame(JSON.stringify(snap())));
    }, 100 / speed);
  }

  // True when this request is answered 429. Every counted request, blocked or not, is in the window.
  function limited(pathname: string): boolean {
    if (!COUNTED.test(pathname)) return false;
    const now = clock();
    stats.counted += 1;
    while (stamps.length > 0 && now - (stamps[0] ?? 0) >= WINDOW_MS) stamps.shift();
    stamps.push(now);
    stats.peak = Math.max(stats.peak, stamps.length);
    if (now < blockedUntil || stamps.length > LIMIT) {
      blockedUntil = Math.max(blockedUntil, now + BLOCK_MS);
      stats.blocked += 1;
      return true;
    }
    return false;
  }

  function begin(method: string, pathname: string): void {
    if (firstAt === null) firstAt = clock();
    inFlight += 1;
    stats.maxInFlight = Math.max(stats.maxInFlight, inFlight);
    stats.paths.push(method + " " + pathname);
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;
    const method = req.method ?? "GET";
    begin(method, pathname);
    res.once("close", () => {
      inFlight -= 1;
    });
    const blocked = limited(pathname);
    const chat = method === "POST" && /^\/api\/devtools\/[^/]+\/chat$/.test(pathname);
    if (chat) stats.chatPosts += 1;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      setTimeout(() => {
        const elapsed = clock() - started;
        const send = (code: number, body: unknown, headers: Record<string, string> = {}): void => {
          res.writeHead(code, { "content-type": "application/json", ...headers });
          res.end(JSON.stringify(body));
        };
        if (blocked) {
          res.writeHead(429, { "content-type": "text/html", "retry-after": "10" });
          res.end("<h1>Rate limited</h1>");
          return;
        }
        if (pathname === "/changelog/" || pathname === "/changelog") {
          const promised = opts.changelogBareAt?.(elapsed) ? {} : headersFor(rules, pathname);
          res.writeHead(200, { ...promised, "content-type": "text/html" });
          res.end('<span id="current-version">' + changelogAt(elapsed) + "</span>");
          return;
        }
        if (!pathname.startsWith("/api/")) {
          if (pathname === "/overlay.html") {
            res.writeHead(302, { ...headersFor(rules, pathname), location: "/overlay/" });
            res.end();
            return;
          }
          res.writeHead(200, {
            ...headersFor(rules, pathname),
            "content-type": pathname.endsWith(".png") ? "image/png" : "text/html",
          });
          res.end(pathname.endsWith(".png") ? "png" : "<!doctype html><title>PixFray</title>");
          return;
        }
        const edge = (): Record<string, string> => {
          const hit = seenEdge.has(pathname) && url.search === "";
          seenEdge.add(pathname);
          return hit ? { "x-pixfray-edge": "hit" } : {};
        };
        if (pathname === "/api/health") {
          if (elapsed < healthReadyMs) return send(503, { ok: false });
          return send(200, { ok: true, version: versionAt(elapsed), commit: COMMIT });
        }
        if (pathname === "/api/channels") return send(200, { channels: site.builtinChannels });
        if (pathname.startsWith("/api/live/")) return send(426, { error: "upgrade_required" });
        if (pathname.startsWith("/api/state/")) {
          // The edge keeps a state answer for 2 s.
          if (cachedState && clock() - cachedState.at < 2000)
            return send(200, cachedState.body, { "x-pixfray-edge": "hit" });
          cachedState = { at: clock(), body: snap() };
          return send(200, cachedState.body);
        }
        if (pathname === "/api/picker" || pathname.startsWith("/api/catalog/")) {
          const fresh = url.searchParams.get("fresh") === "1";
          return send(200, {}, { "cache-control": "no-store", ...(fresh ? {} : edge()) });
        }
        if (chat) {
          if (opts.realChat) return send(409, { error: "real_chat_connected", reason: "real_chat_connected" });
          bump();
          let text = "";
          try {
            text = String(
              // as: a chat post is a JSON object; only text is read, and String() takes any type
              (JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { text?: unknown }).text ?? "",
            );
          } catch {
            text = "";
          }
          const word = text.split(" ")[0] ?? "";
          let reply = CHAT_REPLIES[word] ?? "ok";
          if (word.startsWith("!fight")) {
            if (opts.staleDuel) cachedState = { at: clock(), body: snap() };
            duel = { id: "d", a: "testbot:a", b: "testbot:b", status: "pending", createdAt: clock() };
            reply = "challenge";
          } else if (word === "!accept") {
            if (duel) duel.status = "completed";
            reply = duel ? "Fight on" : "";
          }
          return send(200, { reply, replies: reply ? [reply] : [], reason: "ok" });
        }
        bump();
        return send(200, { ok: true });
      }, ANSWER_DELAY_MS / speed);
    });
  });

  server.on("connection", (s: Socket) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
    s.on("error", () => {});
  });

  server.on("upgrade", (req, socket: Socket) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    begin("GET", pathname);
    socket.once("close", () => {
      inFlight -= 1;
      live.delete(socket);
    });
    socket.on("error", () => {});
    if (limited(pathname)) {
      socket.end(
        "HTTP/1.1 429 Too Many Requests\r\nRetry-After: 10\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n<h1>Rate limited</h1>",
      );
      return;
    }
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string") {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      return;
    }
    const accept = createHash("sha1")
      .update(key + WS_GUID)
      .digest("base64");
    setTimeout(() => {
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
          accept +
          "\r\n\r\n",
      );
      live.add(socket);
      socket.write(textFrame(JSON.stringify(snap())));
      let pending = Buffer.alloc(0);
      socket.on("data", (chunk: Buffer) => {
        pending = Buffer.concat([pending, chunk]);
        const { payloads, rest } = readFrames(pending);
        pending = rest;
        for (const frame of payloads) {
          if (frame.opcode === 0x8) {
            socket.end(Buffer.from([0x88, 0x00]));
            return;
          }
          if (frame.opcode === 0x1 && frame.text === "ping") {
            setTimeout(() => socket.write(textFrame("pong")), ANSWER_DELAY_MS / speed);
          }
        }
      });
    }, ANSWER_DELAY_MS / speed);
  });

  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  // as: a server listening on a TCP port has an AddressInfo
  const port = (server.address() as AddressInfo).port;

  return {
    url: "http://127.0.0.1:" + port,
    stats: () => ({ ...stats, paths: [...stats.paths] }),
    firstRequestAt: () => firstAt,
    epoch,
    speed,
    close: () =>
      new Promise<void>((ok) => {
        if (flushTimer) clearTimeout(flushTimer);
        for (const s of sockets) s.destroy();
        server.close(() => ok());
      }),
  };
}

// Runs one check script as a child process against the fake. Async on purpose: the fake lives in this process.
export function runSiteScript(
  site: FakeSite,
  script: string,
  args: string[],
  extraEnv: Record<string, string> = {},
): Promise<ScriptRun> {
  // A secrets path that does not exist, so no real token file is read.
  const secrets = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "site-check-")), "missing-secrets.json");
  const now = (): number => fastNow(site.epoch, site.speed, Date.now());
  const spawnedAt = now();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", REGISTER, "--import", FAST_CLOCK, script, ...args], {
      cwd: ROOT,
      env: {
        ...process.env,
        MINI_BASE_URL: site.url,
        MINI_SECRETS: secrets,
        DEV_TOOLS_TOKEN: FAKE_TOKEN,
        SITE_CLOCK_SPEED: String(site.speed),
        SITE_CLOCK_EPOCH: String(site.epoch),
        ...extraEnv,
      },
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
      const exitedAt = now();
      resolve({ status, stdout, stderr, ms: exitedAt - (site.firstRequestAt() ?? spawnedAt), stats: site.stats() });
    });
  });
}
