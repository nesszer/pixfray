#!/usr/bin/env node
// The no-browser staging check (docs/DEVTOOLS.md): pages, headers, edge caching and the public API with fetch, the live
// socket with Node's WebSocket, and a duel through the test site's fake chat. It never posts in Twitch chat: chat lines go
// to POST /api/devtools/<channel>/chat on a channel whose chat isn't real, and the room refuses one that is (409
// real_chat_connected). Test site only; the token is never printed. The helpers are scripts/lib/staging-check.ts.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import siteConfig from "../site.config.js";
import { encodePng } from "../scripts/lib/png-io.ts";
import { commitMatches } from "../scripts/lib/prod-check.ts";
import { orderedChecks, requestPacer, waitForBuild } from "../scripts/lib/site-check.ts";
import {
  baseUrl,
  comparableLists,
  devToken,
  edgeHit,
  edgeWaitMs,
  headerProblems,
  headersFor,
  jsonOf,
  parseFlags,
  parseHeadersFile,
  pickChatChannel,
  productionRefusal,
  realChatReason,
  redact,
  secretsPath,
  snapshotProblem,
  summarize,
} from "../scripts/lib/staging-check.ts";
import type { PublicChat } from "../scripts/lib/staging-check.ts";

/** A duel as public /api/state shows it, as far as this check reads it. */
type StateDuel = { id: string; a: string; b: string; status: string; createdAt: number };
type PublicState = { revision: number; chat?: PublicChat; duels?: StateDuel[] };
/** A fake chat answer (/api/devtools/<c>/chat). */
type ChatAnswer = { reply?: string; replies?: string[]; reason?: string; error?: string };

const BASE = baseUrl(process.env, siteConfig);
const refusal = productionRefusal(BASE, siteConfig);
if (refusal) {
  console.error("staging-check: " + refusal);
  process.exit(1);
}
let flags;
try {
  flags = parseFlags(process.argv.slice(2), siteConfig.defaultChannel);
} catch (error) {
  console.error("staging-check: " + (error instanceof Error ? error.message : String(error)));
  process.exit(1);
}
const SECRETS = secretsPath(process.env);
const TOKEN = devToken(process.env, fs.existsSync(SECRETS) ? fs.readFileSync(SECRETS, "utf8") : null);
const TIMEOUT_MS = 10_000;
const RUN = Date.now().toString(36); // varies every chat line between runs
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const clean = (text: string) => redact(text, [TOKEN]);

/** A check that throws Skip prints SKIP; any other throw prints FAIL with the error (token redacted). Lines print in declared order. */
class Skip extends Error {}
const { results, check } = orderedChecks(
  (line) => console.log(line),
  (error) => clean(error instanceof Error ? error.message : String(error)),
  (error) => error instanceof Skip,
);
const pace = requestPacer(); // at most 18 counted requests per 10.5 s (docs/CONTRACTS.md section 2)
function expect(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

/** A GET (or POST with a body, or the method asked for) to the site; the token goes only on dev-token calls and is never printed. */
async function call(
  pathname: string,
  // as: the defaults are typed here, not by a named options type
  { body, method, token = false, redirect = "follow" as RequestRedirect, fresh = false, timeoutMs = 0 } = {} as {
    body?: unknown;
    method?: "DELETE";
    token?: boolean;
    redirect?: RequestRedirect;
    fresh?: boolean;
    timeoutMs?: number;
  },
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = "Bearer " + TOKEN;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  // fresh: a new connection. On plain http, Node on a Mac stalls about 2 s when it reuses one that sat idle.
  if (fresh) headers.connection = "close";
  // The edge rate limit answers HTML 403/429 (docs/CONTRACTS.md §2): wait its Retry-After and try again, twice.
  for (let tries = 0; ; tries++) {
    await pace(pathname);
    const r = await fetch(BASE + pathname, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers,
      redirect,
      signal: AbortSignal.timeout(timeoutMs || TIMEOUT_MS),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const wait = edgeWaitMs(r.status, r.headers.get("content-type"), r.headers.get("retry-after"));
    if (!wait || tries >= 2) return r;
    if (r.body) await r.body.cancel().catch(() => {});
    await sleep(wait);
  }
}
const stateOf = async (channel: string) => jsonOf<PublicState>(await call(`/api/state/${channel}`));

/** A live socket that keeps every frame, with waits that time out instead of hanging. */
function openLive(channel: string) {
  const frames: string[] = [];
  const waiters: (() => void)[] = [];
  const ws = new WebSocket(BASE.replace(/^http/, "ws") + `/api/live/${channel}`);
  let closed: { code: number; reason: string } | null = null;
  const wake = () => waiters.splice(0).forEach((w) => w());
  ws.addEventListener("message", (e) => {
    frames.push(typeof e.data === "string" ? e.data : "");
    wake();
  });
  ws.addEventListener("close", (e) => {
    closed = { code: e.code, reason: e.reason };
    wake();
  });
  ws.addEventListener("error", wake);
  /** Waits until a frame from index `from` on passes `test`; resolves to it, rejects after `ms`. */
  const next = (test: (frame: string) => boolean, from = 0, ms = TIMEOUT_MS) =>
    new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no matching frame within ${ms} ms`)), ms);
      const look = () => {
        const hit = frames.slice(from).find(test);
        if (hit !== undefined) {
          clearTimeout(timer);
          resolve(hit);
        } else if (closed) {
          clearTimeout(timer);
          reject(new Error(`socket closed ${closed.code} ${closed.reason}`));
        } else waiters.push(look);
      };
      look();
    });
  const close = () =>
    new Promise<void>((resolve) => {
      if (ws.readyState === WebSocket.CLOSED) return resolve();
      // 500 ms: a server that answers the close at once is fast; a silent one stops waiting here.
      const timer = setTimeout(resolve, 500);
      ws.addEventListener("close", () => (clearTimeout(timer), resolve()));
      ws.close(1000, "staging check done");
    });
  return { ws, frames, next, close };
}
const isSnapshot = (frame: string) => frame.startsWith("{") && frame.includes('"type":"snapshot"');
const revisionOf = (frame: string) => Number((JSON.parse(frame) as { revision?: unknown }).revision) || 0; // a snapshot frame

console.log(`staging check: ${BASE} (channel ${flags.channel})`);
const channel = flags.channel;
/** The commit this checkout builds, for --wait when --expect-commit is not given. */
function headCommit(): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      encoding: "utf8",
    }).trim();
  } catch {
    console.error("staging-check: git rev-parse HEAD failed; pass --expect-commit <sha>");
    process.exit(1);
  }
}

// --wait: the build check runs first; the other checks read the live build once it answers.
const waitFor = flags.wait;
if (waitFor !== undefined) {
  const expected = flags.expectCommit ?? headCommit();
  await check("wait for the build", async () =>
    waitForBuild({
      read: async () => {
        const body = await jsonOf<{ commit?: unknown }>(await call("/api/health", { fresh: true }));
        return commitMatches(body.commit, expected)
          ? ""
          : "commit is " + String(body.commit) + ", expected " + expected;
      },
      seconds: waitFor,
    }),
  );
}

// ---- 1. pages and HTTP: read-only routes, fetch only. They start together and print in this order. ----
const rules = parseHeadersFile(fs.readFileSync(new URL("../public/_headers", import.meta.url), "utf8"));
const pending: Promise<unknown>[] = [];
let channels: string[] = [];
pending.push(
  check("GET /api/health", async () => {
    const r = await call("/api/health");
    const body = await jsonOf<{ ok?: unknown }>(r);
    expect(r.status === 200 && body.ok === true, `${r.status} ${JSON.stringify(body)}`);
  }),
);
pending.push(
  check("GET /api/channels", async () => {
    const r = await call("/api/channels");
    const body = await jsonOf<{ channels?: unknown }>(r);
    expect(r.status === 200 && Array.isArray(body.channels), `${r.status} ${JSON.stringify(body).slice(0, 120)}`);
    channels = body.channels.filter((c): c is string => typeof c === "string");
    expect(channels.includes(channel), `${channel} is not listed`);
    return channels.length + " channels";
  }),
);
for (const page of ["/", "/play/", "/admin/"])
  pending.push(
    check("page " + page, async () => {
      const r = await call(page);
      expect(r.status === 200, "status " + r.status);
      expect(r.headers.get("content-type")?.includes("text/html"), "content-type " + r.headers.get("content-type"));
      const problems = headerProblems(r.headers, headersFor(rules, new URL(r.url).pathname), [
        "content-security-policy",
        "x-frame-options",
        "x-content-type-options",
        "referrer-policy",
        "strict-transport-security",
      ]);
      expect(!problems.length, problems.join("; "));
    }),
  );
pending.push(
  check("overlay.html redirect", async () => {
    const r = await call(`/overlay.html?channel=${channel}`);
    expect(r.status === 200, "status " + r.status);
    const final = new URL(r.url).pathname;
    const problems = headerProblems(r.headers, headersFor(rules, final), [
      "content-security-policy",
      "x-robots-tag",
      "cache-control",
    ]);
    expect(!problems.length, problems.join("; "));
    return "landed on " + final + (r.redirected ? " (redirected)" : "");
  }),
);
pending.push(
  check("short overlay address /o/<channel>", async () => {
    for (const path of [`/o/${channel}`, `/o/${channel}/`]) {
      const r = await call(path, { redirect: "manual" });
      expect(r.status === 302, `${path}: status ${r.status}`);
      const robots = r.headers.get("x-robots-tag") || "";
      expect(/noindex/i.test(robots) && /nofollow/i.test(robots), `${path}: x-robots-tag "${robots}"`);
      const location = r.headers.get("location") || "";
      const target = new URL(location, BASE);
      expect(target.pathname === "/overlay", `${path}: location ${location}`);
      expect(target.searchParams.get("channel") === channel, `${path}: channel ${target.searchParams.get("channel")}`);
      expect(target.searchParams.get("arena") === "1", `${path}: arena ${target.searchParams.get("arena")}`);
      if (r.body) await r.body.cancel().catch(() => {});
    }
    const r = await call(`/o/${channel}`);
    expect(r.status === 200, "status " + r.status);
    const final = new URL(r.url);
    expect(final.pathname === "/overlay", "landed on " + final.pathname);
    expect(final.searchParams.get("channel") === channel, "channel " + final.searchParams.get("channel"));
    expect(final.searchParams.get("arena") === "1", "arena " + final.searchParams.get("arena"));
    const problems = headerProblems(r.headers, headersFor(rules, final.pathname), [
      "content-security-policy",
      "x-robots-tag",
      "cache-control",
    ]);
    expect(!problems.length, problems.join("; "));
    return "landed on " + final.pathname + (r.redirected ? " (redirected)" : "");
  }),
);
pending.push(
  check("live without Upgrade is 426", async () => {
    const r = await call(`/api/live/${channel}`);
    expect(r.status === 426, "status " + r.status);
  }),
);
pending.push(
  check("static art Cache-Control and security headers", async () => {
    const r = await call("/assets/adventurer.png");
    expect(r.status === 200, "status " + r.status);
    const problems = headerProblems(r.headers, headersFor(rules, "/assets/adventurer.png"));
    expect(!problems.length, problems.join("; "));
  }),
);
// The edge cache is per colo, so a second read may still miss once: up to three repeat reads.
for (const route of ["/api/picker", `/api/catalog/${channel}`, `/api/state/${channel}`])
  pending.push(
    check("edge cache " + route, async () => {
      const first = await call(route);
      expect(first.status === 200, "status " + first.status);
      await first.arrayBuffer();
      for (let i = 1; i <= 3; i++) {
        const again = await call(route);
        await again.arrayBuffer();
        if (edgeHit(again.headers)) return `hit on repeat ${i}`;
        await sleep(200);
      }
      throw new Error("no X-PixFray-Edge: hit on three repeat reads");
    }),
  );
pending.push(
  check(`catalog ?fresh=1 skips the edge cache`, async () => {
    let r = await call(`/api/catalog/${channel}?fresh=1`);
    await r.arrayBuffer();
    // a copy read under 1 s ago may still answer a fresh read; wait past that window and ask again
    if (edgeHit(r.headers)) {
      await sleep(1100);
      r = await call(`/api/catalog/${channel}?fresh=1`);
      await r.arrayBuffer();
    }
    expect(r.status === 200, "status " + r.status);
    expect(!edgeHit(r.headers), "answered from the edge cache");
  }),
);

// ---- 2. the live socket (starts with section 1, prints after it) ----
pending.push(
  check("live socket: snapshot, ping/pong, clean close", async () => {
    await pace(`/api/live/${channel}`);
    const live = openLive(channel);
    try {
      const first = await live.next(() => true);
      const problem = snapshotProblem(first, channel);
      expect(!problem, "first frame: " + problem);
      const from = live.frames.length;
      live.ws.send("ping");
      await live.next((f) => f === "pong", from, 5000);
      return "revision " + revisionOf(first);
    } finally {
      await live.close();
    }
  }),
);
await Promise.all(pending);

// ---- 3. fake chat: a duel and bot replies, never on real chat ----
const BOTS = ["a", "b"].map((l) => ({ userId: "testbot:" + l, username: "testbot_" + l, displayName: "testbot_" + l }));
const [A, B] = BOTS as [(typeof BOTS)[number], (typeof BOTS)[number]]; // two entries above
let chatChannel = "";
await check("fake chat: channel without real chat", async () => {
  if (flags.noChat) throw new Skip("--no-chat");
  if (!TOKEN) throw new Skip("no DEV_TOOLS_TOKEN in the environment or " + SECRETS);
  if (flags.chatChannel) {
    const why = realChatReason((await stateOf(flags.chatChannel)).chat);
    expect(!why, `${flags.chatChannel}: ${why}`);
    chatChannel = flags.chatChannel;
    return chatChannel + " (--chat-channel)";
  }
  const picked = await pickChatChannel(channels, async (c) => (await stateOf(c)).chat ?? null);
  expect(picked.channel, "none: " + picked.passed.join("; "));
  chatChannel = picked.channel;
  return chatChannel + (picked.passed.length ? ` (passed over ${picked.passed.join("; ")})` : "");
});
if (chatChannel) {
  await pace(`/api/live/${chatChannel}`);
  const live = openLive(chatChannel);
  let refused = false;
  /** Bots whose profile the room saved: the cleanup removes exactly these, whatever stopped the run. */
  const saved: (typeof BOTS)[number][] = [];
  /** One fake chat line; a 409 real_chat_connected stops the section (fail-safe, never retried elsewhere). */
  const say = async (who: (typeof BOTS)[number], text: string): Promise<ChatAnswer> => {
    const r = await call(`/api/devtools/${chatChannel}/chat`, { body: { ...who, text }, token: true });
    const body = await jsonOf<ChatAnswer>(r);
    if (r.status === 409 && body.reason === "real_chat_connected") {
      refused = true;
      throw new Error(`FAIL-SAFE: ${chatChannel} is on real Twitch chat, the room refused (409 real_chat_connected)`);
    }
    expect(r.ok, `${r.status} ${JSON.stringify(body).slice(0, 160)}`);
    return body;
  };
  const replyOf = (a: ChatAnswer) => (a.replies?.length ? a.replies.join(" | ") : a.reply) || "";
  try {
    let startRevision = 0;
    await check("fake chat: live socket snapshot", async () => {
      const first = await live.next(() => true);
      const problem = snapshotProblem(first, chatChannel);
      expect(!problem, problem);
      startRevision = revisionOf(first);
    });
    const burstFrom = live.frames.length;
    const seeded = await check("fake chat: seed testbot_a and testbot_b", async () => {
      for (const bot of BOTS) {
        const r = await call(`/api/devtools/${chatChannel}/profile`, { body: bot, token: true });
        expect(r.ok, `profile ${bot.username}: ${r.status} ${(await r.text()).slice(0, 120)}`);
        saved.push(bot);
        await say(bot, `hi from the staging check ${RUN}`);
      }
    });
    let duelStart = 0;
    if (seeded && !refused)
      await check("fake chat: !fight and !accept get bot replies", async () => {
        duelStart = Date.now();
        const fight = await say(A, `!fight @${B.username}`);
        expect(replyOf(fight), "no reply to !fight: " + JSON.stringify(fight));
        const accept = await say(B, "!accept");
        expect(replyOf(accept), "no reply to !accept: " + JSON.stringify(accept));
        return `${fight.reason ?? "no reason"}, ${accept.reason ?? "no reason"}: ${replyOf(accept).slice(0, 80)}`;
      });
    if (duelStart && !refused)
      await check("fake chat: the duel ends in /api/state", async () => {
        const deadline = Date.now() + 90_000;
        const seenBy = Date.now() + 4000; // the duel may take a moment to reach /api/state
        let turn = 0;
        for (;;) {
          expect(!refused, "stopped: the room refused fake chat");
          const duel = ((await stateOf(chatChannel)).duels || [])
            .filter((d) => [d.a, d.b].includes(A.userId) && [d.a, d.b].includes(B.userId))
            .filter((d) => d.createdAt >= duelStart - 5000)
            .at(-1);
          if (!duel && Date.now() < seenBy) {
            await sleep(1000);
            continue;
          }
          expect(duel, "no duel between the test bots");
          if (["completed", "expired", "cancelled", "declined"].includes(duel.status)) {
            expect(duel.status === "completed", "ended " + duel.status);
            return duel.status;
          }
          expect(Date.now() < deadline, "still " + duel.status + " after 90 s");
          // An HP fight (quickDuel off): the bots trade strikes until it ends.
          if (duel.status === "active") await say(turn++ % 2 ? B : A, "!strike").catch(() => ({}));
          await sleep(1200);
        }
      });
    if (seeded && !refused)
      await check("fake chat: !wallet answers", async () => {
        const answer = await say(A, "!wallet");
        expect(replyOf(answer), "no reply: " + JSON.stringify(answer));
        return replyOf(answer).slice(0, 80);
      });
    if (seeded && !refused)
      await check("fake chat: live updates are coalesced snapshots", async () => {
        await sleep(500); // the room flushes coalesced updates every 100 ms
        const snaps = live.frames.slice(burstFrom).filter(isSnapshot);
        expect(snaps.length > 0, "no snapshot during the burst");
        const last = revisionOf(snaps.at(-1) ?? "{}");
        const changes = last - startRevision;
        expect(changes > 0, `revision did not move (${startRevision} -> ${last})`);
        expect(snaps.length <= changes, `${snaps.length} snapshots for ${changes} revisions`);
        return `${snaps.length} snapshots for ${changes} revisions`;
      });
  } finally {
    await live.close();
    // The token may remove a player (server/developer.ts DEV_TOKEN_ALLOWED). Every bot whose profile was saved is
    // removed, even after a 409 mid-seed: removePlayer is an admin action, allowed on a room on real chat too.
    if (saved.length)
      await check("fake chat: clean up the test bots", async () => {
        for (const bot of saved) {
          const r = await call(`/api/admin/${chatChannel}`, {
            body: { action: "removePlayer", userId: bot.userId },
            token: true,
          });
          expect(r.ok, `removePlayer ${bot.username}: ${r.status} ${(await r.text()).slice(0, 120)}`);
        }
      });
  }
}

// ---- 4. restore, then undo, on site.config.js restoreTestChannel (never the owner's channel) ----
// Cloudflare finds the point for a time only approximately (over a minute off when a channel was restored just before),
// but the undo point is exact. So the restore goes back an hour, where this run's player can't be, and the undo must
// bring back exactly the lists from before the restore.
const restoreChannel = siteConfig.restoreTestChannel;
await check("restore and undo: the leaderboard and character list follow", async () => {
  if (flags.noRestore) throw new Skip("--no-restore");
  if (!TOKEN) throw new Skip("no DEV_TOOLS_TOKEN in the environment or " + SECRETS);
  if (!restoreChannel) throw new Skip("no restoreTestChannel in site.config.js");
  expect(restoreChannel !== siteConfig.owner.login, "restoreTestChannel is the owner's own channel");
  const label = "Restore " + RUN; // only this run's player and character carry it
  const bot = { ...A, displayName: label };
  const lists = async () => {
    const [board, catalog] = await Promise.all([
      call(`/api/leaderboard/${restoreChannel}`),
      call(`/api/catalog/${restoreChannel}?fresh=1`),
    ]);
    expect(board.ok && catalog.ok, `leaderboard ${board.status}, catalog ${catalog.status}`);
    return comparableLists(await jsonOf(board), await jsonOf(catalog));
  };
  // Cloudflare usually restores in a second, but took 12 s once
  const restore = async (what: { at: number } | { undo: true }) => {
    const r = await call("/api/dev/restore", {
      body: { channel: restoreChannel, ...what },
      token: true,
      timeoutMs: 60_000,
    });
    const text = await r.text();
    expect(r.ok, `${JSON.stringify(what)}: ${r.status} ${text.slice(0, 160)}`);
    return text;
  };
  const removeBot = async () => {
    const sprite = await call(`/api/devtools/${restoreChannel}/sprite`, {
      body: { login: bot.username },
      method: "DELETE",
      token: true,
    });
    const player = await call(`/api/admin/${restoreChannel}`, {
      body: { action: "removePlayer", userId: bot.userId },
      token: true,
    });
    expect(sprite.ok && player.ok, `could not remove ${bot.username}: ${sprite.status}, ${player.status}`);
  };
  await removeBot(); // left by a run that was stopped
  try {
    const saved = await call(`/api/devtools/${restoreChannel}/profile`, { body: bot, token: true });
    expect(saved.ok, `profile: ${saved.status}`);
    const image = Buffer.from(encodePng({ width: 16, height: 16, data: Buffer.alloc(16 * 16 * 4, 255) }));
    const sprite = await call(`/api/devtools/${restoreChannel}/sprite`, {
      body: { login: bot.username, label, image: image.toString("base64") },
      token: true,
    });
    expect(sprite.ok, `sprite: ${sprite.status} ${(await sprite.text()).slice(0, 120)}`);
    const before = await lists();
    expect(before.board.includes(label), "the leaderboard did not show the test player");
    expect(before.catalog.includes(label), "the character list did not show the test character");
    const answer = await restore({ at: Date.now() - 3_600_000 });
    try {
      expect(answer.includes('"undoSaved":true'), "the restore kept no undo point");
      const earlier = await lists();
      expect(!earlier.board.includes(label), "the leaderboard still shows the test player after the restore");
      expect(!earlier.catalog.includes(label), "the character list still shows the test character after the restore");
    } finally {
      await restore({ undo: true });
    }
    // Twice: right after the restart, and once the room has answered from what it kept.
    for (const when of ["after the undo", "on the second read"]) {
      const now = await lists();
      expect(now.board === before.board, "the leaderboard differs " + when);
      expect(now.catalog === before.catalog, "the character list differs " + when);
      if (when === "after the undo") await sleep(1500);
    }
  } finally {
    await removeBot();
  }
  return restoreChannel;
});

const { line, failed } = summarize(results);
console.log(line);
process.exit(failed ? 1 : 0);
