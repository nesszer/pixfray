// What the overlay costs a streamer: a full 1920x1080 stage of dressed-up fighters at 30 fps (the OBS setting the docs
// give), first on the graphics card and then without one (OBS with browser hardware acceleration off). Prints the
// script time per frame, the CPU time per frame of each Chrome process, the frame gaps, and what loading it fetched. No server and no network:
// it serves src/served and public itself, and every API and socket is stubbed.
// Usage: node tests/overlay-bench.ts [--root <checkout>[,<checkout>]] [--fighters 29] [--secs 8] [--mode gpu|software] [--scene busy] [--shot x.png]
import { readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { linkServed, servedSources, stripServed } from "../scripts/lib/served.ts";
import type { WebSocketRoute } from "playwright-core";
import { launchChrome } from "./chrome.ts";

declare const window: {
  __draws: number[];
  __gaps: number[];
  __long: number[];
  __arenaDebug?: () => { players: unknown[] };
};
const arg = (name: string, fallback: string) => {
  const at = process.argv.indexOf("--" + name);
  return at < 0 ? fallback : (process.argv[at + 1] ?? fallback);
};
const roots = arg("root", ".")
  .split(",")
  .map((dir) => path.resolve(dir)); // several: compared in one Chrome turn
const count = Number(arg("fighters", "29"));
const secs = Number(arg("secs", "8"));
const only = arg("mode", "");
const busy = arg("scene", "steady") === "busy"; // fighters walk on one by one while duels play, every cache cold
const shot = arg("shot", "");
const height = Number(arg("height", "1080"));

async function served(root: string) {
  const sources = servedSources(path.join(root, "src/served"));
  const names = sources.map((m) => m.name);
  const code = new Map<string, string>();
  for (const m of sources)
    code.set(m.name, linkServed(await stripServed(m.file, readFileSync(m.file, "utf8")), names, ""));
  return code;
}

const pick = (list: string[], i: number) => list[i % list.length] ?? "";
const LOOKS = ["adventurer", "toon-ranger", "knight", "samurai-warrior", "goblin-mage", "pixel-green", "ninja", "cat"];
const HATS = ["crown", "", "wizard", "", "cap", "", "halo"];
const PETS = ["dragon", "", "cat", "", "", "phoenix"];
const WEAR = ["cape", "", "glasses", "", "wings", "chain", "", "scarf"];
const players = Array.from({ length: count }, (_, i) => ({
  userId: String(1000 + i),
  username: "bench" + i,
  displayName: "BenchViewer" + i,
  avatar: pick(LOOKS, i),
  color: pick(["#fb923c", "#60a5fa", "#f472b6", "#4ade80"], i),
  registered: true,
  defaultAbility: "strike",
  hp: 100,
  elo: 900 + i * 7,
  wins: 1,
  losses: 1,
  lastSeen: Date.now(),
  hat: pick(HATS, i),
  pet: pick(PETS, i),
  petTier: pick(["legendary", "", "common"], i),
  recolor: pick(["", "", "violet", "", "ice"], i),
  accessory: pick(WEAR, i),
  trail: pick(["", "", "", "sparkles"], i),
  title: pick(["", "champion", ""], i),
}));
const state = {
  channel: "bench",
  revision: 1,
  paused: false,
  chat: { connected: true, lastSeen: Date.now(), status: "enabled" },
  config: { maxHp: 100, maxOnStream: 100 },
  players,
  duels: [],
  events: [],
};
const TYPES: Record<string, string> = { ".png": "image/png", ".json": "application/json", ".html": "text/html" };
const at = (list: number[], share: number) =>
  [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * share))] ?? 0;

// One fighter walks on every quarter second; a quick duel between two of them starts every two seconds.
async function play(room: WebSocketRoute | undefined, seconds: number) {
  let revision = 2;
  const duels: unknown[] = [],
    events: unknown[] = [];
  for (let tick = 0; tick < seconds * 4; tick++) {
    const on = players.slice(0, Math.min(count, 5 + tick)),
      now = Date.now();
    if (tick % 8 === 4) {
      const n = Math.floor(tick / 8),
        a = 1000 + n * 2 + "",
        b = 1001 + n * 2 + "",
        duelId = "d" + n;
      const at = { at: now, duelId, round: 1 };
      const blow = (id: string, extra: object) => ({
        id: duelId + id,
        type: "duel_action",
        ...at,
        userId: a,
        targetId: b,
        ability: "heavy",
        ...extra,
      });
      duels.push({ id: duelId, a, b, hp: { [a]: 66, [b]: 0 }, status: "completed", winnerId: a, round: 1 });
      events.push(
        { id: duelId + "s", type: "duel_started", ...at, a, b, hp: { [a]: 100, [b]: 100 } },
        blow("1", { amount: 50, hp: { [a]: 100, [b]: 50 }, crit: true, die: 6 }),
        blow("2", { userId: b, targetId: a, ability: "strike", amount: 34, hp: { [a]: 66, [b]: 50 }, die: 5 }),
        blow("3", { amount: 50, hp: { [a]: 66, [b]: 0 }, finisher: true, die: 6 }),
        { id: duelId + "e", type: "duel_completed", ...at, winnerId: a, loserId: b, respawnAt: now + 3000 },
      );
    }
    room?.send(JSON.stringify({ ...state, type: "snapshot", revision: revision++, players: on, duels, events }));
    await sleep(250);
  }
}

for (const mode of ["gpu", "software"].filter((m) => !only || m === only)) {
  const browser = await launchChrome(mode === "software" ? ["--disable-gpu"] : []);
  try {
    for (const root of roots) {
      const code = await served(root);
      const page = await (await browser.newContext({ viewport: { width: 1920, height } })).newPage();
      let room: WebSocketRoute | undefined;
      await page.routeWebSocket(/\/api\//, (ws) => void (room = ws));
      await page.routeWebSocket(/twitch/, () => {});
      let sheets = 0,
        bytes = 0;
      await page.route("**/*", (route) => {
        const name = new URL(route.request().url()).pathname.slice(1);
        if (name.startsWith("api/")) {
          const body = name.includes("/state/")
            ? busy
              ? { ...state, players: players.slice(0, 4) }
              : state
            : name.includes("/catalog/")
              ? []
              : {};
          return route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
        }
        const js = code.get(name.replace(/\.js$/, ""));
        if (js !== undefined) return route.fulfill({ contentType: "text/javascript", body: js });
        try {
          const body = readFileSync(path.join(root, "public", name));
          if (name.endsWith(".png")) [sheets, bytes] = [sheets + 1, bytes + body.length];
          return route.fulfill({ contentType: TYPES[path.extname(name)] ?? "application/octet-stream", body });
        } catch {
          return route.fulfill({ status: 404, body: "" });
        }
      });
      await page.addInitScript(() => {
        // 30 fps like the OBS source, and each frame timed. Same stage on every run: a fixed random sequence.
        let seed = 7,
          last = 0;
        Math.random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
        window.__draws = [];
        window.__gaps = [];
        window.__long = [];
        new PerformanceObserver((l) => window.__long.push(...l.getEntries().map((e) => e.duration))).observe({
          type: "longtask",
          buffered: true,
        });
        const raf = requestAnimationFrame.bind(globalThis);
        globalThis.requestAnimationFrame = (draw) => {
          const step = (now: number): void => {
            if (now - last < 30) return void raf(step);
            window.__gaps.push(now - last);
            last = now;
            const start = performance.now();
            draw(now);
            window.__draws.push(performance.now() - start);
          };
          return raf(step);
        };
      });
      await page.goto("http://bench.localhost/overlay.html?channel=bench&arena=1&debug=1");
      await page.waitForFunction((n) => (window.__arenaDebug?.().players.length ?? 0) >= n, busy ? 4 : count, {
        timeout: 20_000,
      });
      await page.waitForTimeout(3000); // sprites decoded, caches filled
      const cdp = await browser.newBrowserCDPSession();
      const cpu = async () => {
        const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
        const sum: Record<string, number> = {};
        for (const p of processInfo) sum[p.type] = (sum[p.type] ?? 0) + p.cpuTime * 1000;
        return sum;
      };
      const atStart = { sheets, bytes }; // a busy scene downloads more as fighters walk on
      const start = await page.evaluate(() => ({ long: window.__long, gap: Math.max(...window.__gaps.slice(1)) }));
      await page.evaluate(() => (window.__draws.length = window.__gaps.length = 0));
      const before = await cpu();
      if (busy) await play(room, secs);
      else await page.waitForTimeout(secs * 1000);
      const after = await cpu();
      const { draws, gaps } = await page.evaluate(() => ({ draws: window.__draws, gaps: window.__gaps }));
      const per = (type: string) => (((after[type] ?? 0) - (before[type] ?? 0)) / draws.length).toFixed(2);
      console.log(
        (roots.length > 1 ? path.basename(root) + " " : "") +
          mode.padEnd(8) +
          " " +
          count +
          " fighters, " +
          (draws.length / secs).toFixed(1) +
          " fps" +
          " | script ms/frame p50 " +
          at(draws, 0.5).toFixed(2) +
          " p95 " +
          at(draws, 0.95).toFixed(2) +
          " worst " +
          at(draws, 1).toFixed(1) +
          " | cpu ms/frame page " +
          per("renderer") +
          " gpu process " +
          per("GPU") +
          " | frame gap p99 " +
          at(gaps, 0.99).toFixed(0) +
          " max " +
          at(gaps, 1).toFixed(0) +
          " ms" +
          " | start: " +
          atStart.sheets +
          " pictures " +
          (atStart.bytes / 1e6).toFixed(1) +
          " MB, long tasks " +
          (start.long.map((ms) => ms.toFixed(0)).join("+") || 0) +
          " ms, worst gap " +
          start.gap.toFixed(0) +
          " ms",
      );
      if (shot) await page.screenshot({ path: shot.replace(/(\.png)?$/, "-" + mode + ".png"), omitBackground: false });
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
