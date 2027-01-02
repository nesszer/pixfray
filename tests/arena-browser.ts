// Overlay arena client against stubbed sockets: contract-shaped snapshots and events (docs/CONTRACTS.md section 3),
// event dedupe, reconnect, transparent drawing and the local-only demo duel.
// Usage: MINI_BASE_URL=http://127.0.0.1:5199 node tests/arena-browser.ts
import type { Page, Route } from "@playwright/test";
import assert from "node:assert/strict";
import { enforceCsp } from "./csp-helper.ts";
import { launchLight } from "./light-chrome.ts";
import type { Loose } from "./fakes.ts";
import { makePng } from "./upload-helpers.ts";

/** The stub socket the init script puts in place of WebSocket; tests push frames through its handlers. */
type FakeSocket = {
  url: string;
  readyState: number;
  sent: unknown[];
  onopen?: () => void;
  onclose?: (event: CloseEvent) => void;
  onmessage?: (event: { data: string }) => void;
  send(value: unknown): void;
  close(): void;
};
// Loose: a fighter, duel or replay row from the overlay's ?debug=1 snapshot (src/served/overlay.ts); the test finds rows
// and reads whichever fields it asserts on.
type ArenaRow = Loose;
/** One fighter's Elo change in a duel's ratings. */
type Rating = { before: number; after: number; delta: number };
/** The overlay's ?debug=1 snapshot, as far as this test reads it. */
type ArenaDebug = {
  revision: number;
  profiles: number;
  announce: string;
  build: string;
  staleBuild: boolean;
  buildChanged: boolean;
  ownVersion: string;
  shown: boolean;
  cap: number;
  stageCap: number;
  players: ArenaRow[];
  duels: ArenaRow[];
  replays: ArenaRow[];
  results: { text: string; at: number }[];
  banners: string[];
  announcement: string;
  meets: number[];
  fx: string;
  sparks: number;
  glows: number;
  push: boolean;
  loot: { shown: boolean; open: boolean; x: number; grabs: number; flying: number };
};
/**
 * The page globals this test reads in browser callbacks: the hooks its init scripts add and the overlay's ?debug=1
 * hooks. It shadows lib.dom's window in this module only; the overlay defines __arenaDebug by the time the test calls
 * it without `?.` (the waits use `?.` while the page loads).
 */
type ArenaWindow = {
  __arenaSockets: FakeSocket[];
  __chatSockets: FakeSocket[];
  __sendArena(index: number, payload: unknown): void;
  __sendIrc(message: string): void;
  __arenaDebug: () => ArenaDebug;
  __arenaMove(userId: string, x: number): void;
  __stageFilters: string[];
  __tick(ms: number): void; // handClock below
  __sounds: number; // spyInit below
  __raf: number; // spyInit below
  devicePixelRatio: number;
  requestAnimationFrame(draw: FrameRequestCallback): number;
  WebSocket: unknown; // replaced by the init script's FakeWebSocket
};
declare const window: ArenaWindow;

const base = process.env.MINI_BASE_URL || "http://127.0.0.1:5173";
const ARENA = "arena=1&debug=1&cap=8&size=64";
const ARIA = {
  userId: "101",
  username: "aria",
  displayName: "Aria Prime",
  avatar: "neon",
  color: "#22cc88",
  registered: true,
};
const BEX = {
  userId: "202",
  username: "bex",
  displayName: "Bex Prime",
  avatar: "soldier",
  color: "#cc88ff",
  registered: true,
};
const NEON = [
  { id: "neon", label: "Neon", url: "/assets/player.png", frames: [{ x: 0, y: 0, w: 80, h: 110 }], fps: 8 },
];
const json = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
const debugOf = (page: Page) => page.evaluate(() => window.__arenaDebug());
const byId = (rows: ArenaRow[], id: string) => rows.find((p) => p.userId === id);
const sendArena = (page: Page, payload: unknown, index = 0) =>
  page.evaluate(({ i, p }) => window.__sendArena(i, p), { i: index, p: payload });
const sendEvent = (page: Page, revision: number, event: Record<string, unknown>) =>
  sendArena(page, { type: "event", revision, event: { at: Date.now(), ...event } });
const sendIrc = (page: Page, lines: string[]) => page.evaluate((all) => all.forEach((l) => window.__sendIrc(l)), lines);
const irc = (login: string, id: string, text: string) =>
  `@id=${login}-${text.length};user-id=${id};display-name=${login};color=#ff0000 :${login}!${login}@${login}.tmi.twitch.tv PRIVMSG #nesszerra :${text}\n`;
const browser = await launchLight();
const errors: string[] = [];
const apiReads: { path: string; method: string }[] = [];
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await enforceCsp(context);
  await context.addInitScript(() => {
    window.__arenaSockets = [];
    window.__chatSockets = [];
    class FakeWebSocket implements FakeSocket {
      url: string;
      readyState = 0;
      sent: unknown[] = [];
      declare onopen?: () => void;
      declare onclose?: (event: CloseEvent) => void;
      declare onmessage?: (event: { data: string }) => void;
      constructor(url: string | URL) {
        this.url = String(url);
        (this.url.includes("/api/live/") ? window.__arenaSockets : window.__chatSockets).push(this);
        setTimeout(() => {
          this.readyState = 1;
          this.onopen?.();
        }, 0);
      }
      send(value: unknown) {
        this.sent.push(value);
      }
      close() {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.onclose?.(new CloseEvent("close", { code: 1006 })); // a browser always passes the event
      }
    }
    window.WebSocket = FakeWebSocket;
    window.__sendArena = (index, payload) => {
      window.__arenaSockets[index]?.onmessage?.({ data: JSON.stringify(payload) });
    };
    window.__sendIrc = (message) => {
      window.__chatSockets.at(-1)?.onmessage?.({ data: message });
    };
    // The stage canvas never draws with ctx.filter: a filter pass over the whole 1920x1080 canvas hitched the stream on hits.
    window.__stageFilters = [];
    // !: lib.dom's CanvasRenderingContext2D.prototype has the filter accessor with a getter and a setter (also below)
    const set = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, "filter")!.set!;
    Object.defineProperty(CanvasRenderingContext2D.prototype, "filter", {
      set(this: CanvasRenderingContext2D, v: string) {
        if (this.canvas.isConnected && v !== "none") window.__stageFilters.push(v);
        set.call(this, v);
      },
      // !: filter is an accessor on the 2d context prototype
      get: Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, "filter")!.get!,
    });
  });
  async function openOverlay(query: string, routes: Record<string, (route: Route) => unknown>, init?: () => void) {
    const page = await context.newPage();
    if (init) await page.addInitScript(init);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (m) => {
      if (/Content Security Policy|Refused to (load|execute|apply|connect|create)/.test(m.text()))
        errors.push("CSP: " + m.text());
    });
    for (const [glob, handler] of Object.entries(routes)) await page.route(glob, handler);
    await page.goto(base + "/overlay.html?" + query);
    return page;
  }
  const logRead = (route: Route) =>
    apiReads.push({ path: new URL(route.request().url()).pathname, method: route.request().method() });
  // Chat looks are saved per channel, so read the keys of every channel.
  const savedLooks = (page: Page) =>
    page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("mini-chat:cosmetics:")));
  // The two demo pages (fx on, fx=off) run on the demo's own clock and share nothing with the stubbed-socket pages
  // below, so they run beside each other and beside those; the run waits for them before its last checks.
  async function demoChecks() {
    const demoApiReads: string[] = [];
    const demoPage = await openOverlay("arena=1&demo=1&debug=1", {
      "**/api/**": (route) => {
        demoApiReads.push(route.request().method() + " " + new URL(route.request().url()).pathname);
        return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
      },
    });
    // !: an element's textContent is a string; lib.dom types it nullable for documents and doctypes
    await demoPage.waitForFunction(() => document.querySelector("#arena-mode")?.textContent!.includes("not saved"));
    // A loot drop (the demo runs one about every minute): the chest comes down, three fighters grab, each prize floats
    // over its fighter, then the chest leaves. Wait for a drop with a grab still to come or a prize still floating: the last
    // prize floats from about 10 s to 13 s into the 16 s window, so a drop found later has no float left and the next one
    // is 40 s away. The duel checks below can outlast the first drop, so this watches beside them from the start.
    const loot = (async () => {
      await demoPage.waitForFunction(
        () => {
          const d = window.__arenaDebug?.();
          return (
            d?.loot.open &&
            (d.loot.grabs < 3 || d.players.some((p) => /^\+\$\d+$|recolor|trail|Nothing!/.test(p.float)))
          );
        },
        null,
        { timeout: 60000 },
      );
      await demoPage.waitForFunction(
        () => window.__arenaDebug().players.some((p) => /^\+\$\d+$|recolor|trail|Nothing!/.test(p.float)),
        null,
        { timeout: 15000 },
      );
      await demoPage.waitForFunction(() => window.__arenaDebug().loot.grabs === 3, null, { timeout: 15000 });
      await demoPage.waitForFunction(() => !window.__arenaDebug().loot.open, null, { timeout: 20000 });
    })();
    loot.catch(() => {}); // a failure surfaces from the await below
    await demoPage.waitForFunction(() =>
      window.__arenaDebug?.().duels.some((duel) => Object.values<number>(duel.hp || {}).some((hp) => hp < 100)),
    );
    // The demo plays quick duels like the channel: dice above the fighters, then the result once the replay ends.
    await demoPage.waitForFunction(() => window.__arenaDebug?.().players.some((p) => p.die >= 1 && p.die <= 6), null, {
      timeout: 10000,
    });
    const demo = await debugOf(demoPage);
    assert.equal(demo.duels[0].status, "completed", "a demo duel arrives settled, like a real !accept");
    assert.ok(
      Object.values<Rating>(demo.duels[0].ratings).every((r) => r.after - r.before === r.delta),
      "demo ratings carry before, after and delta",
    );
    // Landed blows flash and throw sparks; the knockout pushes the view in.
    assert.equal(demo.fx, "on");
    await demoPage.waitForFunction(() => window.__arenaDebug().sparks > 0 && window.__arenaDebug().glows > 0, null, {
      timeout: 15000,
    });
    // A crit or the knockout shakes the struck fighter only, never the whole stage.
    await demoPage.waitForFunction(() => window.__arenaDebug().players.filter((p) => p.shake).length === 1, null, {
      timeout: 45000,
    });
    await demoPage.waitForFunction(() => window.__arenaDebug().push, null, { timeout: 45000 });
    assert.deepEqual(
      await demoPage.evaluate(() => window.__stageFilters),
      [],
      "hit flashes are baked into cached frames, not ctx.filter",
    );
    await demoPage.waitForFunction(() => window.__arenaDebug?.().results.some((r) => /wins/.test(r.text)), null, {
      timeout: 45000,
    });
    const won = await debugOf(demoPage);
    assert.ok(
      won.players.some((p) => p.bubble),
      "the winner says its taunt in a bubble",
    );
    await loot;
    assert.equal(
      await demoPage.evaluate(() => window.__arenaSockets.length + window.__chatSockets.length),
      0,
      "arena demo uses no arena or Twitch websocket",
    );
    assert.deepEqual(demoApiReads, [], "arena demo does not write or read arena APIs");
    assert.deepEqual(await savedLooks(demoPage), [], "the demo saves no chat looks");
    await demoPage.close(); // an open demo keeps drawing
  }
  // fx=off: blows still land (dice, numbers, burst) without the glow, sparks or push-in. Every frame of the first duel is
  // read, because the push-in comes only with the knockout.
  async function flatChecks() {
    const flatPage = await openOverlay("arena=1&demo=1&debug=1&fx=off&bubbles=0", {
      "**/api/**": (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{}" }),
    });
    await flatPage.waitForFunction(() => window.__arenaDebug?.().players.length === 8);
    const flat = await flatPage.evaluate(
      () =>
        new Promise<Record<string, unknown>>((resolve) => {
          const seen = { hurt: false, sparks: 0, glows: 0, push: false, won: false };
          setTimeout(() => resolve(seen), 45000);
          const tick = () => {
            const d = window.__arenaDebug();
            seen.hurt ||= d.duels.some((duel) => Object.values<number>(duel.hp || {}).some((hp) => hp < 100));
            seen.sparks = Math.max(seen.sparks, d.sparks);
            seen.glows = Math.max(seen.glows, d.glows);
            seen.push ||= d.push;
            seen.won = d.results.length > 0;
            if (seen.won) resolve(seen);
            else requestAnimationFrame(tick);
          };
          tick();
        }),
    );
    assert.deepEqual(flat, { hurt: true, sparks: 0, glows: 0, push: false, won: true }, "fx=off through a whole duel");
    // bubbles=0: the winner's taunt shows no bubble either.
    assert.deepEqual(
      (await debugOf(flatPage)).players.filter((p) => p.bubble),
      [],
      "no bubbles with bubbles=0",
    );
    await flatPage.close();
  }
  const demoRun = Promise.all([demoChecks(), flatChecks()]);
  demoRun.catch(() => {}); // a failure surfaces from the await below

  const initial = {
    channel: "nesszerra",
    revision: 1,
    paused: false,
    chat: { connected: true, lastSeen: Date.now(), status: "enabled" },
    config: { maxHp: 100 },
    players: [
      { ...ARIA, defaultAbility: "strike", hp: 100, elo: 1720, wins: 8, losses: 2 },
      { ...BEX, defaultAbility: "heavy", hp: 100, elo: 1690, wins: 7, losses: 3 },
    ],
    duels: [
      {
        id: "duel-1",
        a: "101",
        b: "202",
        hp: { 101: 80, 202: 100 },
        status: "active",
        round: 1,
        rules: { maxHp: 100 },
      },
    ],
    events: [],
  };
  // The looks page waits about 15 s for the retry of its failed lookup, so it runs beside the pages below too.
  const looksRun = looksChecks();
  looksRun.catch(() => {}); // a failure surfaces from the await below

  const page = await openOverlay(ARENA, {
    "**/api/state/**": (route) => (logRead(route), route.fulfill(json(initial))),
    "**/api/catalog/**": (route) => (logRead(route), route.fulfill(json(NEON))),
  });
  await page.waitForFunction(() => window.__arenaSockets.length === 1 && window.__chatSockets.length === 1);
  await page.waitForFunction(() => window.__arenaDebug?.().profiles === 2);
  await sendArena(page, {
    ...initial,
    type: "snapshot",
    revision: 3,
    build: "build-1",
    chat: { connected: true, lastSeen: Date.now(), status: "enabled" },
    config: { maxHp: 100, announce: "top", maxOnStream: 15, overlayChatText: true },
    duels: [{ ...initial.duels[0], hp: { 101: 65, 202: 100 } }],
    events: [
      {
        id: "evt-1",
        type: "duel_action",
        at: Date.now(),
        duelId: "duel-1",
        userId: "202",
        targetId: "101",
        ability: "heavy",
        amount: 15,
        hp: { 101: 65, 202: 100 },
      },
    ],
  });
  await page.waitForFunction(() => window.__arenaDebug?.().revision === 3);
  const live = await debugOf(page);
  assert.equal(
    apiReads.filter((r) => r.path.startsWith("/api/state/")).length,
    1,
    "a fresh overlay load reads the state once",
  );
  assert.equal(live.announce, "top", "the channel setting in the snapshot turns the banner on without a new link");
  assert.equal(live.build, "build-1");
  assert.equal(live.cap, 8, "the lower of ?cap=8 in the link and the channel limit (15) applies");

  await sendIrc(
    page,
    ["!color #ff0000", "hi all"].map((text) => irc("aria", "101", text).replace("name=aria", "name=Chat\\sOverride")),
  );
  const ranked = await debugOf(page);
  const aria = byId(ranked.players, "101");
  assert.equal(aria.bubble, "hi all", "her chat lines reach the stage");
  assert.equal(aria.label, "Aria Prime", "IRC display names do not replace ranked profiles");
  assert.equal(aria.color, "#22cc88", "IRC color commands do not replace ranked profile color");
  assert.equal(aria.avatar, "neon", "arena catalog avatars are resolved from the server catalog");
  assert.equal(aria.elo, 1720);
  assert.equal(ranked.duels[0].hp["101"], 65);
  assert.deepEqual(await savedLooks(page), [], "arena-ranked cosmetics are not persisted locally");

  const completed = {
    id: "evt-2",
    type: "duel_completed",
    duelId: "duel-1",
    winnerId: "101",
    loserId: "202",
    flawless: true,
    ratings: {
      101: { before: 1720, after: 1731, delta: 11, bonus: 3 },
      202: { before: 1690, after: 1679, delta: -11 },
    },
  };
  await sendEvent(page, 4, completed);
  await page.waitForFunction(() =>
    window.__arenaDebug().results.some((r) => r.text === "Aria Prime wins, FLAWLESS! +11 Elo"),
  );
  // The same event id again (here with a different winner) must not be replayed.
  await sendEvent(page, 4, { ...completed, winnerId: "202", loserId: "101" });
  const deduped = await debugOf(page);
  assert.deepEqual(
    deduped.results.map((r) => r.text),
    ["Aria Prime wins, FLAWLESS! +11 Elo"],
    "duplicate event IDs are not replayed",
  );
  assert.deepEqual(deduped.banners, [], "no winner banner with the announce setting on");
  // An unrated duel (anti-farming: new account or pair cap) moves no Elo: "Just for fun", never "+0 Elo".
  await sendEvent(page, 4, {
    id: "evt-unrated",
    type: "duel_completed",
    duelId: "duel-1",
    winnerId: "202",
    loserId: "101",
    unrated: "pair_cap",
    ratings: { 202: { before: 1690, after: 1690, delta: 0 }, 101: { before: 1731, after: 1731, delta: 0 } },
  });
  await page.waitForFunction(() => window.__arenaDebug().results.some((r) => r.text === "Bex Prime wins!"));
  const fun = await debugOf(page);
  assert.equal(byId(fun.players, "202").float, "Just for fun", 'unrated win floats "Just for fun"');
  assert.doesNotMatch(fun.players.map((p) => p.float || "").join("|"), /[+−-]0 Elo/, 'no "+0 Elo" or "-0 Elo" float');
  // Events older than 10 s (for example replayed after a reconnect) are not announced.
  await sendEvent(page, 4, { id: "evt-old", type: "challenge_created", a: "202", b: "101", at: Date.now() - 60000 });
  assert.doesNotMatch((await debugOf(page)).announcement, /challenges/, "stale events are not announced");

  // Sprites load and frames render asynchronously: wait for paint instead of sampling once.
  const canvas = await page
    .waitForFunction(
      () => {
        // !: the overlay page always has the #stage canvas with a 2d context
        const c = document.querySelector<HTMLCanvasElement>("#stage")!,
          d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data; // !: a canvas gives a 2d context
        let painted = 0;
        // !: i stays below the pixel data's length
        for (let i = 3; i < d.length; i += 4) if (d[i]! > 0) painted++;
        return painted > 500 && [c.width, c.height, getComputedStyle(document.body).backgroundColor];
      },
      null,
      { timeout: 6000 },
    )
    .then((handle) => handle.jsonValue())
    .catch(() => assert.fail("ranked characters and arena bars render onto a transparent canvas"));
  assert.deepEqual(canvas, [1280, 720, "rgba(0, 0, 0, 0)"]);

  await page.evaluate(() => window.__arenaSockets[0]!.close()); // !: the wait above saw this page's one arena socket
  await page.waitForFunction(() => window.__arenaSockets.length === 2, null, { timeout: 6000 });
  await sendArena(
    page,
    {
      ...initial,
      type: "snapshot",
      revision: 9,
      chat: { connected: true, lastSeen: Date.now(), status: "enabled" },
      players: [
        { ...ARIA, defaultAbility: "strike", elo: 1731 },
        { ...BEX, defaultAbility: "heavy", elo: 1679 },
      ],
      duels: [{ ...initial.duels[0], id: "duel-2", hp: { 101: 41, 202: 100 }, round: 2 }],
    },
    1,
  );
  await page.waitForFunction(() => window.__arenaDebug?.().revision === 9);
  assert.equal((await debugOf(page)).duels.find((x) => x.id === "duel-2").hp["101"], 41);
  await page.close();

  // A quick duel is finished on the server before the overlay hears of it: the overlay replays it with HP bars
  // and knocks the loser out only after the finisher.
  const quick = await openOverlay(ARENA, {
    "**/api/state/**": (route) => route.fulfill(json({ ...initial, duels: [] })),
    "**/api/catalog/**": (route) => route.fulfill(json([])),
  });
  await quick.waitForFunction(() => window.__arenaSockets.length === 1 && window.__arenaDebug?.().profiles === 2);
  await quick.waitForFunction(() => window.__arenaDebug().players.length === 2);
  await quick.evaluate(() => {
    window.__arenaMove("101", 1200);
    window.__arenaMove("202", 60);
  }); // opposite edges, as in OBS
  const now = Date.now(),
    full = { 101: 100, 202: 100 };
  const blow = (id: string, extra: Record<string, unknown>) => ({
    id,
    type: "duel_action",
    at: now,
    duelId: "duel-9",
    userId: "202",
    targetId: "101",
    ability: "heavy",
    ...extra,
  });
  await sendArena(quick, {
    ...initial,
    type: "snapshot",
    revision: 5,
    chat: { connected: true, lastSeen: now, status: "enabled" },
    config: { maxHp: 100, maxOnStream: 5 },
    players: [
      { ...ARIA, hp: 0, respawnAt: now + 3000, elo: 1708, wins: 8, losses: 3 },
      { ...BEX, hp: 100, respawnAt: 0, elo: 1702, wins: 8, losses: 3 },
    ],
    duels: [
      {
        id: "duel-9",
        a: "101",
        b: "202",
        hp: { 101: 0, 202: 100 },
        status: "completed",
        winnerId: "202",
        round: 1,
        rules: { maxHp: 100 },
        ratings: { 101: { before: 1720, after: 1708, delta: -12 }, 202: { before: 1690, after: 1702, delta: 12 } },
      },
    ],
    events: [
      { id: "q1", type: "duel_started", at: now, duelId: "duel-9", a: "101", b: "202", round: 1, hp: full },
      blow("q2", { userId: "101", targetId: "202", ability: "strike", amount: 0, hp: full, miss: true, die: 3 }),
      blow("q3", { amount: 50, hp: { 101: 50, 202: 100 }, crit: true, die: 6 }),
      blow("q3b", { amount: 34, hp: { 101: 16, 202: 100 }, counter: true, die: 2 }),
      blow("q3c", { amount: 16, hp: { 101: 0, 202: 100 }, finisher: true, die: 5 }),
      {
        id: "q4",
        type: "duel_completed",
        at: now,
        duelId: "duel-9",
        winnerId: "202",
        loserId: "101",
        round: 1,
        respawnAt: now + 3000,
        ratings: { 202: { delta: 12 }, 101: { delta: -12 } },
      },
    ],
  });
  let q = await debugOf(quick);
  assert.equal(q.cap, 5, "a channel limit below the link's ?cap=8 applies");
  assert.equal(q.replays[0]?.hp["101"], 100, "replay starts at full health");
  assert.equal(byId(q.players, "101").ko, false, "loser stands until the finisher");
  assert.equal(byId(q.players, "101").shownElo, 1720, "nameplate keeps the pre-duel Elo during the replay");
  // Each roll shows its die above the fighter who rolled, then its outcome floats: aria's miss (3), bex's crit (6),
  // and a counter, where aria rolls 2 so the die is hers and bex answers.
  const waitRoll = async (roller: string, die: number, other: string, float: string, timeout: number) => {
    await quick.waitForFunction(
      ({ roller, die }) => window.__arenaDebug().players.find((p) => p.userId === roller).die === die,
      { roller, die },
      { timeout },
    );
    await quick.waitForFunction(
      ({ other, float }) => window.__arenaDebug().players.find((p) => p.userId === other).float === float,
      { other, float },
      { timeout: 2000 },
    );
  };
  await waitRoll("101", 3, "202", "MISS", 5000);
  q = await debugOf(quick);
  assert.ok(
    q.players.filter((p) => p.userId === "101" || p.userId === "202").every((p) => p.grow > 1.3),
    "fighters grow during the duel",
  );
  await waitRoll("202", 6, "101", "CRIT! -50", 3000);
  await waitRoll("101", 2, "202", "COUNTER", 3000);
  await quick.waitForFunction(() => window.__arenaDebug().replays[0]?.hp["101"] === 0, null, { timeout: 5000 });
  const xs = (await debugOf(quick)).players.filter((p) => p.userId === "101" || p.userId === "202").map((p) => p.x);
  assert.ok(Math.abs(xs[0] - xs[1]) < 230, "fighters have met before the deciding roll (" + xs.join(" vs ") + ")");
  // The finishing blow knocks aria down before the result arrives. The KO lasts 4 s, so a long timeout can't miss it;
  // page timers run late on a loaded machine.
  await quick.waitForFunction(() => window.__arenaDebug().players.find((p) => p.userId === "101").ko, null, {
    timeout: 5000,
  });
  await quick.waitForFunction(() => window.__arenaDebug().replays.length === 0, null, { timeout: 3000 });
  q = await debugOf(quick);
  assert.deepEqual(
    q.results.map((r) => r.text),
    ["Bex Prime wins! +12 Elo"],
    "the winner is recorded",
  );
  assert.deepEqual(q.banners, [], "no winner banner");
  assert.equal(byId(q.players, "202").float, "+12 Elo", "Elo change floats above the winner");
  assert.equal(byId(q.players, "101").float, "−12 Elo", "Elo change floats above the loser");
  // The KO hold runs 2500 ms on the page clock from the result's time. Read 1500 ms after that time, timed in the page,
  // so a slow CDP round trip doesn't push it past the hold.
  const [held, sinceResult] = await quick.evaluate(() => {
    // !: the duel above recorded one result
    const at = window.__arenaDebug().results[0]!.at;
    return new Promise<[ArenaRow, number]>((resolve) =>
      setTimeout(
        () => resolve([window.__arenaDebug().players.find((p) => p.userId === "101"), Date.now() - at]),
        Math.max(0, at + 1500 - Date.now()),
      ),
    );
  });
  assert.equal(held.ko, true, `KO is held after the replay (read ${sinceResult} ms after the result)`);
  assert.equal(held.shownElo, 1708, "new Elo after the knockout");
  await quick.close();

  // Two duels at once: each keeps its own line in the top banner, and a bystander standing on the meeting
  // point walks clear of the fighters so nameplates don't run together.
  const viewer = (userId: string, displayName: string, color: string) => ({
    userId,
    username: displayName.toLowerCase(),
    displayName,
    avatar: "player",
    color,
    elo: 1000,
    registered: true,
  });
  const cast = [...initial.players, viewer("303", "Cy", "#ffaa22"), viewer("404", "Dot", "#22aaff")];
  const crowd = await openOverlay(ARENA, {
    "**/api/state/**": (route) => route.fulfill(json({ ...initial, players: cast, duels: [] })),
    "**/api/catalog/**": (route) => route.fulfill(json([])),
  });
  await crowd.waitForFunction(() => window.__arenaSockets.length === 1 && window.__arenaDebug?.().players.length === 4);
  // The four joined in one snapshot: each walked on at the most open spot. That leaves 243 px or more between them here;
  // four random spots leave 160 px only about one time in seven.
  const joined = (await debugOf(crowd)).players.map((p) => Number(p.x)).sort((a, b) => a - b);
  for (let i = 1; i < joined.length; i++)
    assert.ok((joined[i] ?? 0) - (joined[i - 1] ?? 0) >= 160, `co-spawned fighters stand apart (${joined.join(", ")})`);
  // A window too narrow for the cap holds fewer (150 px at size 64 fits 2); widening it again lets the
  // next snapshot bring the sent-off chatter back.
  await crowd.setViewportSize({ width: 150, height: 720 });
  await crowd.waitForFunction(() => window.__arenaDebug().stageCap === 2 && window.__arenaDebug().players.length === 2);
  await crowd.setViewportSize({ width: 1280, height: 720 });
  await crowd.waitForFunction(() => window.__arenaDebug().stageCap === 8);
  await sendArena(crowd, { ...initial, type: "snapshot", revision: 10, players: cast, duels: [] });
  await crowd.waitForFunction(() => window.__arenaDebug().players.length === 4, null, { timeout: 5000 });
  await crowd.evaluate(() => {
    window.__arenaMove("101", 500);
    window.__arenaMove("202", 700);
    window.__arenaMove("303", 600);
    window.__arenaMove("404", 1100);
  });
  await sendEvent(crowd, 20, { id: "c1", type: "challenge_created", duelId: "duel-21", a: "101", b: "202" });
  await sendEvent(crowd, 21, { id: "c2", type: "challenge_created", duelId: "duel-22", a: "404", b: "303" });
  const two = (await debugOf(crowd)).announcement;
  assert.match(two, /Aria Prime challenges Bex Prime/, "first duel keeps its line");
  assert.match(two, /Dot challenges Cy/, "second duel gets its own line");
  await sendEvent(crowd, 22, {
    id: "s1",
    type: "duel_started",
    duelId: "duel-21",
    a: "101",
    b: "202",
    round: 4,
    hp: full,
  });
  await crowd.waitForFunction(() => /Round 4: Aria Prime vs Bex Prime/.test(window.__arenaDebug().announcement));
  assert.doesNotMatch(
    (await debugOf(crowd)).announcement,
    /Aria Prime challenges/,
    "the round line replaces that duel's challenge line",
  );
  await crowd.evaluate(() => window.__arenaMove("303", 600)); // put the bystander back on the meeting point
  // Budget step time, not wall time: the overlay caps each frame's step at 50 ms, so below 20 fps fighters walk slower
  // than the clock. Sum the same capped step per frame in the page and stop at 4 s of it. The walk-out rule (90 px/s)
  // clears 215 px in about 2.4 s; idle wandering (34 px/s at most) covers under 140 px, so a broken rule still fails.
  // A 30 s timer ends the wait if frames stall or crawl (below about 2.7 fps), so the evaluate always settles.
  // On failure the assert reports where Cy stopped.
  const stepped = await crowd.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let last = performance.now(),
          step = 0;
        setTimeout(() => resolve(step), 30000);
        const tick = (now: number) => {
          step += Math.min(0.05, Math.max(0, (now - last) / 1000));
          last = now;
          const d = window.__arenaDebug(),
            x = d.players.find((p) => p.userId === "303")?.x,
            m = d.meets[0];
          const clear = x !== undefined && m !== undefined && Math.abs(x - m) > 95 + 120;
          if (clear || step >= 4) resolve(step);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
  const c = await debugOf(crowd);
  const cy = byId(c.players, "303").x,
    meet = c.meets[0]!; // !: the duel started above has a meeting point
  // fighters stand 95 px either side of the meeting point; nameplates are 20px bold text, so 'Aria Prime · 1720'
  // and 'Cy · 1000' need well over 64 px between their centers
  assert.ok(
    Math.abs(cy - meet) > 95 + 120,
    `bystander walked clear of the duel and its nameplates (cy ${cy}, meet ${meet}, ${stepped.toFixed(2)} s of steps)`,
  );
  await crowd.close();

  // A chat-only viewer with a saved fighter (a viewer who has only chatted) gets the
  // saved look from /api/looks instead of a random one; lookups are batched and cached, misses included. A failed lookup
  // (the edge rate limit's 429) is retried, not cached as "no saved fighter".
  async function looksChecks() {
    const lookReads: (string | null)[] = [];
    const looksPage = await openOverlay(ARENA, {
      "**/api/state/**": (route) => route.fulfill(json({ ...initial, players: [], duels: [] })),
      "**/api/catalog/**": (route) => route.fulfill(json(NEON)),
      "**/api/looks/**": (route) => {
        lookReads.push(new URL(route.request().url()).searchParams.get("u"));
        if (lookReads.length === 1)
          return route.fulfill({ status: 429, contentType: "text/plain", body: "rate limited" });
        return route.fulfill(
          json({ cleo: { avatar: "neon", color: "#11aa55", hat: "", displayName: "Cleo Saved", elo: 1033 } }),
        );
      },
    });
    await looksPage.waitForFunction(() => window.__arenaSockets.length === 1 && window.__chatSockets.length === 1);
    await sendIrc(looksPage, [irc("cleo", "701", "hi"), irc("dan", "702", "hello")]);
    await looksPage.waitForFunction(() => window.__arenaDebug().players.some((p) => p.label === "Cleo Saved"), null, {
      timeout: 20_000,
    });
    let looks = (await debugOf(looksPage)).players;
    const cleo = byId(looks, "701"),
      dan = byId(looks, "702");
    assert.deepEqual(
      [cleo.avatar, cleo.color, cleo.elo],
      ["neon", "#11aa55", 1033],
      "the saved look replaces the random pick",
    );
    assert.deepEqual([dan.label, dan.elo], ["dan", undefined], "a viewer with no saved fighter keeps the chat look");
    await sendIrc(looksPage, [irc("cleo", "701", "again"), irc("dan", "702", "again!")]);
    await looksPage.waitForTimeout(2500);
    assert.deepEqual(
      lookReads,
      ["cleo,dan", "cleo,dan"],
      "a 429 is retried once as a batch; then hits and misses are cached",
    );
    // Cleo changes her fighter on the website: the server lists her and the stream shows the new look. Ten quiet minutes
    // later the server drops her, and the stream keeps the new look instead of the one fetched at her first message.
    const cleoNew = {
      userId: "701",
      username: "cleo",
      displayName: "Cleo Remade",
      avatar: "neon",
      color: "#3355ff",
      defaultAbility: "strike",
      hp: 100,
      elo: 1049,
      registered: true,
      lastSeen: Date.now(),
    };
    await sendArena(looksPage, { ...initial, type: "snapshot", revision: 5, players: [cleoNew], duels: [] });
    await looksPage.waitForFunction(() => window.__arenaDebug().players.some((p) => p.label === "Cleo Remade"));
    await sendArena(looksPage, { ...initial, type: "snapshot", revision: 6, players: [], duels: [] });
    await looksPage.waitForFunction(() => window.__arenaDebug().revision === 6);
    looks = (await debugOf(looksPage)).players;
    const remade = byId(looks, "701");
    assert.deepEqual(
      [remade?.label, remade?.color, remade?.elo],
      ["Cleo Remade", "#3355ff", 1049],
      "a viewer the server dropped keeps the look from its last snapshot",
    );
    // Writes to a viewer the server doesn't list arrive as a looks push: a rank reset, then a deleted fighter (null) that
    // sends her back to her chat look. reset (all ranks reset) asks again for everyone on stage.
    const pushed = await looksPage.evaluate(
      async (look) => {
        const seen = () => window.__arenaDebug().players.find((p) => p.userId === "701");
        window.__sendArena(0, { type: "looks", looks: { cleo: look } });
        await new Promise((r) => setTimeout(r, 100));
        const reset = seen();
        window.__sendArena(0, { type: "looks", looks: { cleo: null } });
        await new Promise((r) => setTimeout(r, 100));
        const gone = seen();
        return [reset.label, reset.elo, gone.label, gone.color, gone.elo, window.__arenaDebug().revision];
      },
      { avatar: "neon", color: "#3355ff", displayName: "Cleo Remade", elo: 1000 },
    );
    assert.deepEqual(
      pushed,
      ["Cleo Remade", 1000, "cleo", "#ff0000", undefined, 6],
      "pushed looks apply at once and leave the revision alone",
    );
    const readsBefore = lookReads.length;
    await sendArena(looksPage, { type: "looks", looks: {}, reset: true });
    await looksPage.waitForFunction(() => window.__arenaDebug().players.some((p) => p.label === "Cleo Saved"), null, {
      timeout: 5000,
    });
    assert.deepEqual(lookReads.slice(readsBefore), ["cleo,dan"], "a reset refetches everyone on stage in one batch");
    await looksPage.close();
  }

  // Show overlay: a hidden overlay draws nothing and plays no sound, stays connected and reconnects hidden, and shows
  // the present moment again without replaying what happened while it was hidden.
  async function hiddenChecks() {
    const spyInit = () => {
      window.__sounds = 0;
      window.__raf = 0;
      const next = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (draw) => {
        window.__raf++;
        return next(draw);
      };
      class FakeAudio {
        currentTime = 0;
        sampleRate = 44100;
        destination = {};
        createGain() {
          return {
            connect() {},
            gain: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          };
        }
        createOscillator() {
          return {
            type: "",
            frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
            connect() {},
            start() {
              window.__sounds++;
            },
            stop() {},
          };
        }
        createBuffer(_channels: number, length: number) {
          return { getChannelData: () => new Float32Array(length) };
        }
        createBufferSource() {
          return {
            buffer: null,
            connect() {},
            start() {
              window.__sounds++;
            },
          };
        }
        createBiquadFilter() {
          return { type: "", frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
        }
      }
      Object.defineProperty(window, "AudioContext", { value: FakeAudio, configurable: true, writable: true });
    };
    const paintedPixels = (page: Page) =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>("#stage");
        const ctx = c?.getContext("2d");
        if (!c || !ctx) return -1;
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let painted = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i]) painted++;
        return painted;
      });
    const assertTransparent = async (page: Page, label: string) =>
      assert.equal(await paintedPixels(page), 0, label + ": #stage is 100% transparent");
    const statusOf = (page: Page) =>
      page.evaluate(() => {
        const s = document.querySelector<HTMLElement>("#status");
        return s ? { text: s.textContent ?? "", hidden: s.hidden } : null;
      });
    const assertStatusHidden = async (page: Page, label: string) => {
      const s = await statusOf(page);
      assert.equal(s?.text, "", label + ": #status is empty");
      assert.equal(s?.hidden, true, label + ": #status is hidden");
    };
    const stageScale = (page: Page) =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>("#stage");
        const ctx = c?.getContext("2d");
        if (!ctx) return null;
        const m = ctx.getTransform();
        return { a: m.a, d: m.d, ratio: Math.min(window.devicePixelRatio || 1, 2) };
      });
    const assertZoomOne = async (page: Page, label: string) => {
      const scale = await stageScale(page);
      assert.ok(scale, label + ": the stage has a 2d context");
      assert.ok(scale.a === scale.ratio && scale.d === scale.ratio, label + ": zoom is 1, transform " + scale.a);
    };
    const cfgShown = { maxHp: 100, overlayShown: true, overlaySound: true, announce: "top", maxOnStream: 15 };
    const hiddenState = { ...initial, config: { maxHp: 100, overlayShown: false, overlaySound: true } };
    const shownState = { ...initial, config: cfgShown };
    // 1. Initial load while hidden: nothing is drawn and the status stays hidden even with debug=1.
    const p1 = await openOverlay(
      ARENA,
      {
        "**/api/state/**": (route) => route.fulfill(json(hiddenState)),
        "**/api/catalog/**": (route) => route.fulfill(json(NEON)),
      },
      spyInit,
    );
    await p1.waitForFunction(() => window.__arenaSockets.length === 1 && window.__arenaDebug?.().revision === 1);
    await p1.waitForTimeout(300);
    assert.equal(await p1.evaluate(() => window.__arenaDebug().shown), false, "initial load while hidden stays hidden");
    await assertTransparent(p1, "initial hidden load");
    await assertStatusHidden(p1, "initial hidden load");
    await sendIrc(p1, [irc("aria", "101", "hidden hello")]);
    await p1.waitForTimeout(200);
    await assertTransparent(p1, "chat while hidden");
    await assertStatusHidden(p1, "chat while hidden");
    await p1.close();
    // 2. Before the first snapshot settles, the stage and status are still blank and hidden.
    let stateCalls = 0;
    let releaseState = () => {};
    const stateGate = new Promise<void>((resolve) => {
      releaseState = resolve;
    });
    const p2 = await openOverlay(
      ARENA,
      {
        "**/api/state/**": async (route) => {
          stateCalls++;
          if (stateCalls === 1) return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
          await stateGate;
          return route.fulfill(json(hiddenState));
        },
        "**/api/catalog/**": (route) => route.fulfill(json(NEON)),
      },
      spyInit,
    );
    await p2.waitForFunction(() => window.__arenaDebug?.().revision === null);
    assert.equal(await p2.evaluate(() => window.__arenaDebug().shown), false, "pre-snapshot is hidden");
    await assertTransparent(p2, "pre-snapshot");
    await assertStatusHidden(p2, "pre-snapshot");
    await sendIrc(p2, [irc("newbie", "303", "hello before snapshot")]);
    await p2.waitForTimeout(150);
    await assertTransparent(p2, "chat before snapshot");
    await assertStatusHidden(p2, "chat before snapshot");
    releaseState();
    await p2.waitForFunction(() => window.__arenaDebug?.().revision === 1);
    await p2.waitForTimeout(150);
    await assertTransparent(p2, "hidden first snapshot");
    await assertStatusHidden(p2, "hidden first snapshot");
    await p2.close();
    // 3. show=0 in the link hides the overlay even when the channel's overlayShown is on.
    const p3 = await openOverlay(
      ARENA + "&show=0",
      {
        "**/api/state/**": (route) => route.fulfill(json(shownState)),
        "**/api/catalog/**": (route) => route.fulfill(json(NEON)),
      },
      spyInit,
    );
    await p3.waitForFunction(() => window.__arenaDebug?.().revision === 1);
    assert.equal(await p3.evaluate(() => window.__arenaDebug().shown), false, "show=0 overrides overlayShown: true");
    await assertTransparent(p3, "show=0");
    await assertStatusHidden(p3, "show=0");
    await p3.close();
    // 4. Hiding stops frames and sound, keeps the role=overlay socket open, stays hidden across a reconnect, and
    //    showing again draws the present moment without a backlog burst.
    let currentState: Loose = shownState;
    const p4 = await openOverlay(
      ARENA,
      {
        "**/api/state/**": (route) => route.fulfill(json(currentState)),
        "**/api/catalog/**": (route) => route.fulfill(json(NEON)),
      },
      spyInit,
    );
    await p4.waitForFunction(
      () =>
        window.__arenaSockets.length === 1 &&
        window.__arenaDebug?.().revision === 1 &&
        window.__arenaDebug().profiles === 2,
    );
    await p4.waitForFunction(
      () => {
        const c = document.querySelector<HTMLCanvasElement>("#stage");
        const ctx = c?.getContext("2d");
        if (!c || !ctx) return false;
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let painted = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i]) painted++;
        return painted > 500;
      },
      null,
      { timeout: 6000 },
    );
    const socketBefore = await p4.evaluate(() => ({
      count: window.__arenaSockets.length,
      url: window.__arenaSockets[0]?.url ?? "",
      state: window.__arenaSockets[0]?.readyState,
    }));
    assert.equal(socketBefore.count, 1);
    assert.match(
      socketBefore.url,
      /\/api\/live\/nesszerra\?role=overlay&loot=delta$/,
      "the role=overlay socket is open",
    );
    assert.equal(socketBefore.state, 1);
    await sendEvent(p4, 2, {
      id: "shown-hit",
      type: "duel_action",
      duelId: "duel-1",
      userId: "202",
      targetId: "101",
      ability: "heavy",
      amount: 15,
      die: 5,
      hp: { 101: 65, 202: 100 },
    });
    await p4.waitForFunction(() => window.__sounds > 0, null, { timeout: 5000 });
    const hiddenSnapshot = {
      ...shownState,
      type: "snapshot",
      revision: 3,
      config: { ...cfgShown, overlayShown: false },
      players: shownState.players,
      duels: shownState.duels,
      events: [],
    };
    await sendArena(p4, hiddenSnapshot);
    await p4.waitForFunction(() => window.__arenaDebug?.().shown === false && window.__arenaDebug().revision === 3);
    await p4.waitForTimeout(200);
    await assertTransparent(p4, "hidden after shown");
    await assertStatusHidden(p4, "hidden after shown");
    const rafBefore = await p4.evaluate(() => window.__raf);
    await p4.waitForTimeout(500);
    assert.equal(await p4.evaluate(() => window.__raf), rafBefore, "hidden stops asking for animation frames");
    const soundsBefore = await p4.evaluate(() => window.__sounds);
    const hiddenAt = Date.now();
    await sendEvent(p4, 4, {
      id: "hidden-hit",
      type: "duel_action",
      duelId: "duel-1",
      userId: "202",
      targetId: "101",
      ability: "heavy",
      amount: 15,
      die: 5,
      hp: { 101: 50, 202: 100 },
    });
    await sendEvent(p4, 5, {
      id: "hidden-complete",
      type: "duel_completed",
      duelId: "duel-1",
      winnerId: "101",
      loserId: "202",
      flawless: true,
      ratings: {
        101: { before: 1720, after: 1731, delta: 11 },
        202: { before: 1690, after: 1679, delta: -11 },
      },
    });
    await sendArena(p4, {
      type: "loot",
      openedAt: hiddenAt,
      closesAt: hiddenAt + 10000,
      grabs: [{ userId: "101", login: "aria", prize: "$5" }],
    });
    await sendIrc(p4, [irc("aria", "101", "hidden bubble")]);
    await p4.waitForTimeout(900);
    assert.equal(await p4.evaluate(() => window.__sounds), soundsBefore, "hidden plays no sound");
    await assertTransparent(p4, "hidden after events");
    const socketHidden = await p4.evaluate(() => ({
      count: window.__arenaSockets.length,
      state: window.__arenaSockets[0]?.readyState,
      shown: window.__arenaDebug().shown,
    }));
    assert.deepEqual(socketHidden, { count: 1, state: 1, shown: false }, "hidden keeps the overlay socket open");
    currentState = { ...hiddenSnapshot, revision: 4 };
    await p4.evaluate(() => window.__arenaSockets[0]?.close());
    await p4.waitForFunction(() => window.__arenaSockets.length === 2, null, { timeout: 6000 });
    await p4.waitForFunction(() => window.__arenaSockets[1]?.readyState === 1, null, { timeout: 4000 });
    await p4.waitForTimeout(200);
    assert.equal(await p4.evaluate(() => window.__arenaDebug().shown), false, "reconnect while hidden stays hidden");
    await assertTransparent(p4, "reconnected while hidden");
    await assertStatusHidden(p4, "reconnected while hidden");
    const nowBack = Date.now();
    const returnSnapshot = {
      ...shownState,
      type: "snapshot",
      revision: 6,
      config: cfgShown,
      players: shownState.players,
      duels: [{ ...initial.duels[0], hp: { 101: 70, 202: 100 }, round: 2 }],
      events: [
        {
          id: "backlog-hit",
          type: "duel_action",
          at: nowBack,
          duelId: "duel-1",
          userId: "202",
          targetId: "101",
          ability: "heavy",
          amount: 15,
          die: 5,
          hp: { 101: 70, 202: 100 },
        },
        {
          id: "backlog-done",
          type: "duel_completed",
          at: nowBack,
          duelId: "duel-1",
          winnerId: "101",
          loserId: "202",
          flawless: true,
          ratings: {
            101: { before: 1720, after: 1731, delta: 11 },
            202: { before: 1690, after: 1679, delta: -11 },
          },
        },
        { id: "backlog-challenge", type: "challenge_created", at: nowBack, duelId: "duel-2", a: "101", b: "202" },
      ],
      loot: {
        openedAt: nowBack - 1000,
        closesAt: nowBack + 10000,
        grabs: [{ userId: "101", login: "aria", prize: "$5" }],
      },
    };
    const soundsBeforeBack = await p4.evaluate(() => window.__sounds);
    await sendArena(p4, returnSnapshot, 1);
    await p4.waitForFunction(
      () => window.__arenaDebug?.().shown === true && window.__arenaDebug().revision === 6,
      null,
      { timeout: 5000 },
    );
    await p4.waitForFunction(
      () => {
        const c = document.querySelector<HTMLCanvasElement>("#stage");
        const ctx = c?.getContext("2d");
        if (!c || !ctx) return false;
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let painted = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i]) painted++;
        return painted > 500;
      },
      null,
      { timeout: 6000 },
    );
    const back = await debugOf(p4);
    assert.equal(back.players.length, 2, "the present fighters are back");
    assert.equal(byId(back.players, "101").label, "Aria Prime");
    assert.equal(back.duels[0].status, "active");
    assert.equal(back.duels[0].hp["101"], 70, "the open duel shows its present state");
    assert.deepEqual(back.results, [], "no result from the hidden window");
    assert.deepEqual(back.banners, [], "no banner from the hidden window");
    assert.equal(back.announcement, "", "no announcement from the hidden window");
    assert.deepEqual(back.replays, [], "no replay from the hidden window");
    assert.ok(
      back.players.every((p) => !p.anim && !p.bubble && !p.float),
      "nobody is stuck in an old pose, bubble or float",
    );
    assert.deepEqual([back.sparks, back.glows, back.push], [0, 0, false], "no old effects");
    assert.deepEqual(
      [back.loot.shown, back.loot.open, back.loot.grabs, back.loot.flying],
      [true, true, 1, 0],
      "loot shows at its present state without replaying grabs",
    );
    assert.equal(await p4.evaluate(() => window.__sounds), soundsBeforeBack, "no backlog chime or coin sound");
    await assertZoomOne(p4, "shown again");
    await p4.close();
    // 5. The deploy watcher keeps checking the page version while hidden.
    let versionChecks = 0;
    const p5 = await openOverlay(
      ARENA,
      {
        "**/api/state/**": (route) =>
          route.fulfill(json({ ...initial, config: { maxHp: 100, overlayShown: false }, build: "build-old" })),
        "**/api/catalog/**": (route) => route.fulfill(json(NEON)),
        "**/overlay.js*": async (route) => {
          const response = await route.fetch();
          const text = (await response.text()).replaceAll("./overlay-sync.js", "./overlay-sync.js?v=aaaaaa");
          await route.fulfill({ status: response.status(), headers: response.headers(), body: text });
        },
        "**/overlay.html*": async (route) => {
          if (route.request().resourceType() === "fetch") {
            versionChecks++;
            return route.fulfill({
              status: 200,
              contentType: "text/html",
              body: '<!doctype html><script type="module" src="./overlay.js?v=bbbbbb"></script>',
            });
          }
          return route.fallback();
        },
      },
      spyInit,
    );
    await p5.waitForFunction(
      () => window.__arenaDebug?.().revision === 1 && window.__arenaDebug().ownVersion === "aaaaaa",
      null,
      { timeout: 6000 },
    );
    await sendArena(p5, {
      ...initial,
      type: "snapshot",
      revision: 2,
      build: "build-new",
      config: { maxHp: 100, overlayShown: false },
    });
    await p5.waitForFunction(() => window.__arenaDebug?.().buildChanged === true, null, { timeout: 5000 });
    await p5.waitForFunction(() => window.__arenaDebug?.().staleBuild === true, null, { timeout: 12000 });
    assert.ok(versionChecks > 0, "the hidden overlay checked for a new page version");
    assert.equal(await p5.evaluate(() => window.__arenaDebug().shown), false, "still hidden after the deploy check");
    await assertTransparent(p5, "deploy check while hidden");
    await p5.close();
    // 6. The welcome fight does not start while hidden; hiding a zoomed welcome resets zoom to 1.
    const p6 = await openOverlay(
      ARENA,
      {
        "**/api/state/**": (route) =>
          route.fulfill(json({ ...initial, players: [], duels: [], config: { maxHp: 100, overlayShown: false } })),
        "**/api/catalog/**": (route) => route.fulfill(json(NEON)),
      },
      spyInit,
    );
    await p6.waitForFunction(() => window.__arenaSockets.length === 1 && window.__arenaDebug?.().revision === 1);
    await sendArena(p6, { type: "welcome" });
    await p6.waitForTimeout(500);
    assert.equal((await debugOf(p6)).players.length, 0, "no welcome fight while hidden");
    await assertTransparent(p6, "welcome while hidden");
    await p6.close();
    const p7 = await openOverlay(
      ARENA,
      {
        "**/api/state/**": (route) =>
          route.fulfill(json({ ...initial, players: [], duels: [], config: { maxHp: 100, overlayShown: true } })),
        "**/api/catalog/**": (route) => route.fulfill(json(NEON)),
      },
      spyInit,
    );
    await p7.waitForFunction(() => window.__arenaSockets.length === 1 && window.__arenaDebug?.().revision === 1);
    await sendArena(p7, { type: "welcome" });
    await p7.waitForFunction(() => window.__arenaDebug?.().players.length === 2, null, { timeout: 4000 });
    await p7.waitForFunction(
      () => {
        const c = document.querySelector<HTMLCanvasElement>("#stage");
        const ctx = c?.getContext("2d");
        if (!ctx) return false;
        return ctx.getTransform().a > Math.min(window.devicePixelRatio || 1, 2) * 1.1;
      },
      null,
      { timeout: 4000 },
    );
    await sendArena(p7, {
      ...initial,
      type: "snapshot",
      revision: 2,
      config: { maxHp: 100, overlayShown: false },
    });
    await p7.waitForFunction(() => window.__arenaDebug?.().shown === false && window.__arenaDebug().revision === 2);
    await p7.waitForTimeout(150);
    await assertTransparent(p7, "welcome hidden");
    await assertZoomOne(p7, "hidden after a zoomed welcome");
    await sendArena(p7, {
      ...initial,
      type: "snapshot",
      revision: 3,
      config: { maxHp: 100, overlayShown: true },
    });
    await p7.waitForFunction(() => window.__arenaDebug?.().shown === true && window.__arenaDebug().revision === 3);
    await assertZoomOne(p7, "shown after a zoomed welcome");
    await p7.close();
    // 7. The demo overlay is unaffected: show=0 does not hide it and it still draws.
    const p8 = await openOverlay("arena=1&demo=1&debug=1&show=0&cap=8&size=64", {
      "**/api/**": (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{}" }),
    });
    await p8.waitForFunction(() => window.__arenaDebug?.().players.length === 8, null, { timeout: 10000 });
    assert.equal(await p8.evaluate(() => window.__arenaDebug().shown), true, "demo ignores show=0");
    await p8.waitForTimeout(300);
    assert.ok((await paintedPixels(p8)) > 500, "demo still draws");
    await p8.close();
  }
  // Walk sheets: four flat walk frames draw only while moving and only when the sheet is exactly 4 frames wide and one
  // frame high. The walker's still is magenta and its sheet green; lost's sheet answers 404 and wide's is 32x16.
  {
    type Rgb = [number, number, number];
    const flat = (width: number, [r, g, b]: Rgb) => makePng(width, 16, { pixel: () => [r, g, b, 255] });
    const sheets: Record<string, Buffer | null> = {
      "walker-still": flat(16, [255, 0, 255]),
      "walker-walk": flat(64, [0, 255, 0]),
      "lost-still": flat(16, [0, 255, 255]),
      "lost-walk": null,
      "wide-still": flat(16, [255, 255, 0]),
      "wide-walk": flat(32, [0, 0, 255]),
    };
    const served = new Set<string>();
    const walkCatalog = [
      ...["walker", "lost", "wide"].map((id) => ({
        id,
        label: id,
        url: `/assets/${id}-still.png`,
        frames: [{ x: 0, y: 0, w: 16, h: 16 }],
        fps: 8,
        walk: { url: `/assets/${id}-walk.png`, frames: [0, 1, 2, 3].map((i) => ({ x: i * 16, y: 0, w: 16, h: 16 })) },
      })),
      ...NEON,
    ];
    // The walk stays off while the fighter strikes, is in the air, stands or is knocked out. The page's frames and clock
    // are stepped by hand, so a busy machine can't skip the short states. An active duel moves its fighters to their
    // meeting point even mid-strike, in the air or knocked out, so only the state under test keeps the walk off.
    const handClock = () => {
      let now = Date.now(),
        frames: FrameRequestCallback[] = [];
      const start = now;
      Date.now = () => now;
      performance.now = () => now - start;
      Object.assign(window, {
        requestAnimationFrame: (f: FrameRequestCallback) => frames.push(f),
        __tick: (ms: number) => {
          now += ms;
          const due = frames;
          frames = [];
          for (const f of due) f(now - start);
        },
      });
    };
    const fighter = (userId: string, username: string, avatar = username) => ({
      userId,
      username,
      displayName: username,
      avatar,
      color: "#ffffff",
      registered: true,
      defaultAbility: "strike",
      hp: 100,
      elo: 1000,
    });
    const walker = fighter("505", "walker"),
      rival = fighter("606", "rival", "neon");
    const duelOf = (id: string, a: string, b: string) => ({
      id,
      a,
      b,
      hp: { [a]: 100, [b]: 100 },
      status: "active",
      round: 1,
      rules: { maxHp: 100 },
    });
    const duelState = { ...initial, players: [walker, rival], duels: [duelOf("wd-1", "505", "606")] };
    const statePage = await openOverlay(
      ARENA,
      {
        "**/api/state/**": (route) => route.fulfill(json(duelState)),
        "**/api/catalog/**": (route) => route.fulfill(json(walkCatalog)),
        "**/assets/*-{still,walk}.png": async (route) => {
          const name = new URL(route.request().url()).pathname.slice("/assets/".length, -".png".length);
          const body = sheets[name];
          await route.fulfill(body ? { status: 200, contentType: "image/png", body } : { status: 404, body: "" });
          served.add(name);
        },
      },
      handClock,
    );
    // Puts the walker at x, hands the overlay a payload, then draws frames 32 ms apart and reads each one.
    const steps = (frames: number, x: number, payload?: { type: string; [key: string]: unknown }) =>
      statePage.evaluate(
        ({ frames, x, payload }) => {
          window.__arenaMove("505", x);
          if (payload)
            window.__sendArena(
              0,
              payload.event ? { ...payload, event: { at: Date.now(), ...payload.event } } : payload,
            );
          const c = document.querySelector<HTMLCanvasElement>("#stage")!; // the overlay has this canvas
          const at = () => window.__arenaDebug().players.find((p) => p.userId === "505")!; // !: the state above has it
          return Array.from({ length: frames }, () => {
            const from = at().x;
            window.__tick(32);
            // the part of the stage the walker is drawn in: scanning all of it after every frame took half the test's time
            const p = at(),
              wide = 320,
              d = c.getContext("2d")!.getImageData(Math.round(p.x) - wide / 2, 0, wide, c.height).data, // a 2d canvas
              end = d.length;
            let still = 0,
              walk = 0,
              feet = 0;
            for (let i = 0; i < end; i += 4) {
              if (d[i + 3]! < 100) continue; // a knocked-out fighter is drawn at 55% alpha, which shifts its colours a little
              // !: i steps by whole pixels inside d
              const magenta = d[i]! > 230 && d[i + 1]! < 25 && d[i + 2]! > 230,
                // and green the same way
                green = d[i]! < 25 && d[i + 1]! > 230 && d[i + 2]! < 25;
              if (magenta) still++;
              if (green) walk++;
              if (magenta || green) feet = Math.floor(i / 4 / wide);
            }
            return {
              still,
              walk,
              feet,
              moved: p.x !== from,
              ko: p.ko,
              anim: p.anim,
            };
          });
        },
        { frames, x, payload },
      );
    type Step = Awaited<ReturnType<typeof steps>>[number];
    const walkOff = (state: string, seen: Step[], least: number) => {
      assert.ok(seen.length >= least, `${state}: ${seen.length} frames in that state, wanted ${least}`);
      for (const s of seen) {
        assert.ok(s.still > 0, `${state}: the still colour is on the canvas`);
        assert.equal(s.walk, 0, `${state}: the walk colour never shows`);
      }
    };
    await statePage.waitForFunction(() => window.__arenaDebug?.().players.length === 2, null, { polling: 50 });
    // Both sheets load in real time; frames are drawn by hand until the walk shows.
    let walking: Step[] = [];
    for (let i = 0; i < 100 && !walking.some((s) => s.walk > 0); i++) {
      walking = await steps(2, 60);
      await statePage.waitForTimeout(50);
    }
    walking = await steps(10, 60);
    assert.ok(
      walking.every((s) => s.moved && s.walk > 0 && s.still === 0),
      "walking to the duel: every frame shows the walk",
    );
    const floor = Math.max(...walking.map((s) => s.feet));
    const action = (event: Record<string, unknown>) => ({
      type: "event",
      revision: 2,
      event: { type: "duel_action", ability: "strike", ...event },
    });
    const strike = action({
      id: "walk-strike",
      userId: "505",
      targetId: "606",
      amount: 5,
      hp: { 505: 100, 606: 95 },
    });
    const striking = (await steps(20, 60, strike)).filter((s) => s.anim === "attack" && s.moved);
    walkOff("striking", striking.slice(5), 8); // the first 30% of a strike flashes the body white
    // A miss makes its target hop.
    const miss = action({
      id: "walk-miss",
      userId: "606",
      targetId: "505",
      amount: 0,
      miss: true,
    });
    const hop = await steps(20, 60, { ...miss, revision: 3 });
    walkOff(
      "above the stage",
      hop.filter((s) => s.feet < floor - 8 && s.moved && !s.anim),
      5,
    );
    const { meets } = await debugOf(statePage);
    walkOff(
      "standing",
      (await steps(150, meets[0]!)).slice(-10).filter((s) => !s.moved && !s.anim), // !: one running duel
      10,
    );
    const down = { ...duelState, type: "snapshot", revision: 10 };
    const respawnAt = (await statePage.evaluate(() => Date.now())) + 60000;
    const ko = await steps(10, 60, {
      ...down,
      players: [{ ...walker, respawnAt }, rival],
    });
    walkOff(
      "knocked out",
      ko.filter((s) => s.ko && s.moved),
      8,
    );
    // Broken sheets: both fighters walk to their own duel and keep their still.
    await sendArena(statePage, {
      ...initial,
      type: "snapshot",
      revision: 11,
      players: [fighter("707", "lost"), fighter("808", "wide")],
      duels: [duelOf("wd-2", "707", "808")],
    });
    const brokenSteps = (frames: number) =>
      statePage.evaluate((frames) => {
        window.__arenaMove("707", 60);
        window.__arenaMove("808", 1220);
        const c = document.querySelector<HTMLCanvasElement>("#stage")!; // the overlay has this canvas
        const xs = () => window.__arenaDebug().players.map((p) => p.x);
        return Array.from({ length: frames }, () => {
          const from = xs();
          window.__tick(32);
          const moved = xs().every((x, i) => x !== from[i]);
          // one number per pixel: alpha, blue, green, red
          const d = new Uint32Array(c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data.buffer); // a 2d canvas
          return { moved, lost: d.includes(0xffffff00), wide: d.includes(0xff00ffff), walk: d.includes(0xffff0000) };
        });
      }, frames);
    for (let i = 0; i < 100 && !(served.has("lost-walk") && served.has("wide-walk")); i++) {
      await brokenSteps(1);
      await statePage.waitForTimeout(50);
    }
    await statePage.waitForTimeout(100); // the served sheets reach their load handlers
    for (const s of await brokenSteps(10))
      assert.deepEqual(s, { moved: true, lost: true, wide: true, walk: false }, "a missing or wrong-size walk sheet");
    // Outside a duel a fighter strolls to spots of its own and rests between them: the walk shows then too.
    await sendArena(statePage, { ...initial, type: "snapshot", revision: 12, players: [walker], duels: [] });
    let strolled = false;
    for (let i = 0; i < 10 && !strolled; i++) strolled = (await steps(60, 640)).some((s) => s.moved && s.walk > 0);
    assert.ok(strolled, "strolling outside a duel: the walk shows");
    await statePage.close();
  }
  await Promise.all([demoRun, looksRun]);
  await hiddenChecks();
  assert.deepEqual(errors, []);
  await context.close();
  console.log(
    "PASS: authoritative profiles, health snapshots, event deduplication, reconnect, transparent drawing, local-only demo duel, hit effects, fighter-only shake, no stage filter, fx=off and bubbles=0.",
  );
} finally {
  await browser.close();
}
