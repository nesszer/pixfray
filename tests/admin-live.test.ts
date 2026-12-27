// The mod page's load(), loadLeaderboard() and the live snapshot in connectLive() (src/admin/state.ts), on a page of
// plain EventTargets with a fake server behind fetch and a fake WebSocket. The real page runs in tests/ui.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { defaultConfig } from "../server/game.ts";

class FakeElement extends EventTarget {
  id = "";
  name = "";
  value = "";
  checked = false;
  hidden = false;
  textContent = "";
  className = "";
  dataset = {};
  classList = { add() {}, remove() {}, toggle() {} };
  querySelector(): FakeElement | null {
    return null;
  }
  querySelectorAll: (selector: string) => FakeElement[] = () => [];
  setAttribute() {}
  replaceChildren() {}
}
const nodes = new Map<string, FakeElement>();
function node(selector: string) {
  const found = nodes.get(selector) ?? new FakeElement();
  nodes.set(selector, found);
  return found;
}
const page = Object.assign(new FakeElement(), { querySelector: node, getElementById: (id: string) => node("#" + id) });
const globals = {
  HTMLElement: FakeElement,
  HTMLInputElement: FakeElement,
  document: page,
  location: new URL("https://pixfray.test/admin/?channel=nesszerra"),
  history: { replaceState() {} },
  addEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {} }),
};
for (const [key, value] of Object.entries(globals))
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });

// The fake socket keeps the page's handlers so a test can deliver a frame by hand.
class FakeSocket {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  url: string;
  constructor(url: string) {
    this.url = url;
  }
  close() {}
}
Object.defineProperty(globalThis, "WebSocket", { value: FakeSocket, configurable: true, writable: true });

// The server: the admin read and the leaderboard. `chatBoth` sets the admin read's chat and chatStatus together.
const config = defaultConfig();
const row = {
  userId: "u1",
  username: "alice",
  displayName: "alice",
  color: "#ffffff",
  avatar: "",
  elo: 1000,
  wins: 1,
  losses: 0,
};
let chatBoth = { connected: false };
let chatStatusOnly: object | null = null; // overrides the admin read's chatStatus alone
let leaderboardOk = true;
const reads: string[] = [];
globalThis.fetch = async (url) => {
  const path = String(url);
  reads.push(path);
  if (path.includes("/api/leaderboard/"))
    return leaderboardOk ? Response.json([row]) : Response.json({ ok: false, error: "Try again." }, { status: 500 });
  return Response.json({
    channel: "nesszerra",
    revision: 1,
    configVersion: 1,
    config,
    paused: false,
    round: 0,
    players: [],
    duels: [],
    events: [],
    history: [],
    chat: chatBoth,
    chatStatus: chatStatusOnly ?? chatBoth,
    chatBot: { login: "pixfray" },
    lootOn: true,
  });
};

// Loaded by a computed path: src/ui.ts checks only against the browser's types, never Node's (tsconfig.web.json).
type Admin = {
  revision: number;
  configVersion: number;
  chat?: { connected?: boolean };
  chatStatus?: { connected?: boolean; source?: string; subscriptionId?: string; lastNotificationAt?: number };
};
type State = {
  S: { admin: Admin | null; leaderboard: { username: string }[]; socket: FakeSocket | null };
  load(): Promise<unknown>;
  loadLeaderboard(): Promise<void>;
  connectLive(): void;
  liveChat(a: Admin): { connected?: boolean };
  admin(): Admin;
};
const module = (name: string) => import("../src/admin/" + name + ".ts");
const { S, load, loadLeaderboard, connectLive, liveChat, admin }: State = await module("state");
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("bug-33: a live snapshot with minimal chat keeps the admin read's chat source and subscription", async () => {
  chatBoth = { connected: true };
  chatStatusOnly = { connected: true, source: "twitch", subscriptionId: "sub-1", lastNotificationAt: 1000 };
  try {
    assert.equal(await load(), true);
    connectLive();
    const socket = S.socket;
    assert.ok(socket);
    socket.onmessage?.({
      data: JSON.stringify({
        type: "snapshot",
        revision: 2,
        configVersion: admin().configVersion,
        config,
        paused: false,
        round: 0,
        chat: { connected: true, lastSeen: 5000 },
        players: [],
        duels: [],
        events: [],
      }),
    });
    assert.equal(liveChat(admin()).connected, true);
    assert.deepEqual([admin().chatStatus?.source, admin().chatStatus?.subscriptionId], ["twitch", "sub-1"]);
    assert.equal(admin().chatStatus?.lastNotificationAt, 5000);
  } finally {
    chatStatusOnly = null;
    chatBoth = { connected: false };
  }
});

test("bug-34: a failed leaderboard read keeps the rows already on screen", async () => {
  await loadLeaderboard();
  assert.deepEqual(
    S.leaderboard.map((r) => r.username),
    ["alice"],
  );
  leaderboardOk = false;
  await loadLeaderboard();
  assert.deepEqual(
    S.leaderboard.map((r) => r.username),
    ["alice"],
  );
});

test("bug-33: a live snapshot that connects chat turns the chat status connected at once", async () => {
  chatBoth = { connected: false };
  assert.equal(await load(), true);
  connectLive();
  const socket = S.socket;
  assert.ok(socket);
  const reads0 = reads.length;
  socket.onmessage?.({
    data: JSON.stringify({
      type: "snapshot",
      revision: 2,
      configVersion: admin().configVersion,
      config,
      paused: false,
      round: 0,
      chat: { connected: true },
      players: [],
      duels: [],
      events: [],
    }),
  });
  assert.equal(liveChat(admin()).connected, true);
  await tick();
  assert.ok(reads.length > reads0, "the connected flip reloads the admin read");
});
