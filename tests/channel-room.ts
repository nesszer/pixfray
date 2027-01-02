// The ChannelRoom test harness shared by tests/channel*.test.ts: real SQLite behind a minimal fake DO context.
import type { TestContext } from "node:test";
import type { SQLInputValue } from "node:sqlite";
import { ChannelRoom } from "../server/channel.ts";
import { AuthStore } from "../server/auth.ts";
import { createInitialState, defaultConfig } from "../server/game.ts";
import { asEnv, fakeCtx, must, rpcOf } from "./fakes.ts";
import { forgetAppToken } from "../server/eventsub.ts";
import type { FakeSocketLike, FakeState, Loose } from "./fakes.ts";
import type { Duel, GameState } from "../server/model.ts";
import { BOT_WORDS } from "../server/replies.ts";
import { b64, makePng } from "./upload-helpers.ts";

export const SECRET = "test-only-internal-secret-0123456789";
export const SITE = "https://test.example/?channel=nesszerra";
export const DEV = { DEV_TOOLS_TOKEN: "x".repeat(40) };
export const noFighter = (who: string) => `@${who}, you have no fighter in the arena yet! Gear up at ${SITE}`;
export const noRival = (who: string) => `@${who} has no fighter in the arena yet! Send them to ${SITE}`;

/** A hibernatable WebSocket stand-in: records what the room sends and how it closed it. */
export type FakeSocket = FakeSocketLike & {
  // Loose: the frames are the room's JSON messages, which tests read by property
  sent: Loose[];
  closed: [number | undefined, string | undefined] | null;
  att: unknown;
  send(m: string): void;
  close(code?: number, reason?: string): void;
  /** The close handshake ends: the socket leaves the room's listing (readyState 3). */
  finishClose(): void;
  serializeAttachment(a: unknown): void;
  deserializeAttachment(): unknown;
};

export function fakeSocket(attachment: unknown, tag: string): FakeSocket {
  return {
    tags: [tag],
    readyState: 1,
    sent: [],
    closed: null,
    att: attachment,
    send(m) {
      this.sent.push(JSON.parse(m));
    },
    close(code, reason) {
      this.closed = [code, reason];
      this.readyState = 2; // CLOSING: Cloudflare keeps listing the socket until the close finishes
    },
    finishClose() {
      this.readyState = 3;
    },
    serializeAttachment(a) {
      this.att = a;
    },
    deserializeAttachment() {
      return this.att;
    },
  };
}

type CallOptions = { method?: string; body?: unknown; userId?: string | undefined; secret?: string };
export type Extra = Record<string, unknown>;
type Actor = { actorId?: string; actorName?: string; actorRole?: string };
// Loose: a leaderboard or player row from a JSON reply; tests read whichever fields they assert on
export type Ranked = Loose;
// Loose: a console.error or dev-log record; tests read message and context fields
export type LogRow = Loose;
export const OWNER: Actor = { actorId: "owner1", actorName: "nesszerra" };

// as: WebSocketPair and WebSocketRequestResponsePair are Workers globals declared outside globalThis's type; tests swap
// in fakes and restore them
const workerGlobals = globalThis as unknown as {
  WebSocketPair?: unknown;
  WebSocketRequestResponsePair?: unknown;
};

/** A completed duel, which always carries the time the stream reveals it (Duel types revealAt as optional). */
type Revealed = Duel & { revealAt: number };

export const BOT = "u9"; // the bot account's id, under either login
const LOGIN_IDS: Record<string, string> = {
  alice: "u1",
  bob: "u2",
  cara: "u3",
  dan: "u4",
  pixbot: BOT,
  pixfray: BOT,
};
/** The chatter fields of an EventSub chat message. */
export const chatter = (id: string, who: string) => ({
  chatter_user_id: id,
  chatter_user_login: who,
  chatter_user_name: who,
});

/** A ChannelRoom with request helpers for the tests; its fake context stays readable. */
export class TestRoom extends ChannelRoom {
  declare ctx: FakeState;
  #events = 0;

  call = async (path: string, { method = "GET", body, userId, secret = SECRET }: CallOptions = {}) => {
    const headers: Record<string, string> = { "X-Mini-Internal": secret, "X-Mini-Channel": "nesszerra" };
    if (userId) headers["X-Mini-User-Id"] = userId;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const init = { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) };
    const res = await this.fetch(new Request("https://room" + path, init));
    const type = res.headers.get("content-type") || "";
    // Loose: the room's JSON (or text) reply, which each test reads by property and asserts on
    return { status: res.status, body: type.includes("json") ? await res.json<Loose>() : await res.text() };
  };
  post = (path: string, body: unknown, userId?: string) => this.call(path, { method: "POST", body, userId });
  save = (id: string, login: string, extra: Extra = {}) => {
    const look = { avatar: "player", color: "#123456", defaultAbility: "strike" };
    return this.post("/profile", { userId: id, username: login, displayName: login, ...look, ...extra }, id);
  };
  /** Saves each login in turn under its id in LOGIN_IDS. */
  saveAll = async (...logins: string[]) => {
    for (const login of logins) await this.save(must(LOGIN_IDS[login]), login);
  };
  shop = (userId: string, kind: string, id = "", extra: Extra = {}) =>
    this.post("/shop", { userId, kind, id, ...extra }, userId);
  // Chat arrives as verified EventSub messages that the Worker forwards to POST /eventsub.
  connectChat = (subscriptionId = "sub-1", status = "enabled") =>
    this.post("/chat", { action: "connected", subscriptionId, status, createdAt: Date.now() });
  disconnect = () => this.post("/chat", { action: "disconnected", reason: "disconnected" });
  notify = (messageType: string, extra: Extra = {}) => {
    const delivery = { messageId: "e" + ++this.#events, messageType, subscriptionType: "channel.chat.message" };
    const subscription = { id: "sub-1", status: "enabled" };
    return this.post("/eventsub", { ...delivery, timestamp: Date.now(), subscription, event: null, ...extra });
  };
  chat = (id: string, login: string, text: string, { color = "#FF4500", ...extra }: { color?: string } & Extra = {}) =>
    this.notify("notification", {
      event: {
        broadcaster_user_login: "nesszerra",
        ...chatter(id, login),
        message_id: "m" + (this.#events + 1),
        message: { text },
        color,
      },
      ...extra,
    });
  live = (lootDelta = false) => {
    const ws = fakeSocket({ kind: "live", channel: "nesszerra", ...(lootDelta ? { lootDelta: true } : {}) }, "live");
    this.ctx.sockets.push(ws);
    return ws;
  };
  state = () => this.readState("nesszerra");
  edit = (change: (s: GameState) => void) => {
    const s = this.state();
    change(s);
    this.writeState(s);
  };
  player = (userId: string) => must(this.state().players.find((p) => p.userId === userId));
  // as: a completed duel always carries its reveal time; paid is the room's own field on top of Duel
  completed = () => must(this.state().duels.find((d) => d.status === "completed")) as Revealed & { paid?: boolean };
  /** Clears rematch locks and knockouts so the same fighters can duel again at once. */
  rested = () =>
    this.edit((s) => {
      s.rematchLocks = [];
      for (const p of s.players) p.respawnAt = 0;
    });
  // Loose: SQL rows, read by column
  sql = (query: string, ...params: SQLInputValue[]): Loose[] => this.ctx.storage.sql.exec(query, ...params).toArray();
  profile = async (userId: string) => (await this.call("/profile?userId=" + userId)).body;
  // The broadcaster's role unless a test asks for another: a mod's gifts have limits of their own.
  admin = (action: string, payload?: unknown, { actorId = "mod1", actorName, actorRole = "broadcaster" }: Actor = {}) =>
    this.post("/admin", { actorId, actorName, actorRole, action, payload });
  adminView = async () => (await this.call("/admin")).body;
  cfg = (patch: Extra) => this.admin("config", { patch });
  logs = async (source?: string): Promise<LogRow[]> =>
    (await this.call(source ? "/dev/logs?source=" + source : "/dev/logs")).body;
  board = async (mods?: boolean): Promise<Ranked[]> =>
    (await this.call(mods ? "/leaderboard?private=1" : "/leaderboard")).body;
  devLive = (live: boolean, streamId?: string) => this.post("/dev-live", live ? { live, streamId } : { live });
  devChat = (id: string, login: string, text: string, extra: Extra = {}) =>
    this.post("/dev-chat", { userId: id, username: login, displayName: login, text, ...extra });
}

// HP-fight tests run with quick duels off; pass { quick: true } for the one-hit mode.
export function room(env: Extra = {}, { quick = false } = {}) {
  const r = new TestRoom(fakeCtx(), asEnv({ INTERNAL_SECRET: SECRET, ...env }));
  if (!quick) r.writeState({ ...createInitialState("nesszerra"), config: { ...defaultConfig(), quickDuel: false } });
  return r;
}
export const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
// Loose (Ranked): rows read by property
export const ranks = (rows: Ranked[]) => rows.flatMap((p) => [p.elo, p.wins, p.losses]);

/** A room wired to a real AuthStore, with Twitch's token and Helix endpoints faked; `helix` sets the Helix answer. */
export function helixRoom(t: TestContext, bot = false) {
  const store = new AuthStore(fakeCtx(), asEnv({ INTERNAL_SECRET: SECRET }));
  const fetch = (url: string, init?: RequestInit) => store.fetch(new Request(url, init));
  const app = { AUTH_SECRET: "a".repeat(64), TWITCH_CLIENT_ID: "client-id", TWITCH_CLIENT_SECRET: "client-secret" };
  const env = { AUTH: { idFromName: () => "auth", get: () => ({ fetch, ...rpcOf(store) }) }, ...app };
  forgetAppToken(); // a fresh store: the token comes from Twitch again, as in a new isolate
  const r = bot ? newBotRoom(env) : room(env);
  const calls: string[] = [];
  const noSubscriptions: (url: string) => Response = () => Response.json({ data: [], pagination: {} });
  const fake = { r, calls, helix: noSubscriptions };
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    fake.calls.push(String(url));
    if (String(url).startsWith("https://id.twitch.tv/oauth2/token"))
      return Response.json({ access_token: "app-token", expires_in: 3600 });
    return fake.helix(String(url));
  });
  return fake;
}

/** Runs `open` with a fake WebSocketPair. Node's Response can't build a 101, so the upgrade's own throw is ignored. */
export async function withFakePair(open: () => Promise<unknown>) {
  const saved = workerGlobals.WebSocketPair;
  workerGlobals.WebSocketPair = class {
    declare 0: unknown;
    declare 1: FakeSocket;
    constructor() {
      this[0] = {};
      this[1] = fakeSocket(null, "live");
    }
  };
  try {
    await open().catch(() => {});
  } finally {
    workerGlobals.WebSocketPair = saved;
  }
}

export function upgradeAt(target: TestRoom, ip: string, overlay: boolean, trusted = false) {
  const headers = { Upgrade: "websocket", "X-Mini-Client-Ip": ip };
  return target.upgrade(new Request("https://room/live", { headers }), "live", "nesszerra", overlay, trusted);
}

// BOT_DEBUG: the bot account (u9 pixbot) plays back. The Worker forwards the subscription's bot id and a mod flag.
export class BotRoom extends TestRoom {
  #lines = 0;
  botOrigin = "https://staging.example";
  /** Posts a chat line as the bot's EventSub delivery; resolves to the room's JSON reply (reply, replies, reason). */
  say = async (id: string, login: string, text: string, { mod = false, sub = "sub-bot" } = {}) => {
    const n = ++this.#lines;
    const delivery = { messageId: "d" + n, messageType: "notification", bot: true, botId: "u9", timestamp: Date.now() };
    const event = { broadcaster_user_id: "owner1", broadcaster_user_login: "nesszerra", ...chatter(id, login), mod };
    const subscription = { id: sub, status: "enabled" };
    const body = { ...delivery, subscription, event: { ...event, message_id: "dm" + n, message: { text } } };
    return (await this.post("/eventsub?origin=" + encodeURIComponent(this.botOrigin), body)).body;
  };
  /** The bot's reply text to one chat line. */
  line = async (id: string, login: string, text: string, opts: { mod?: boolean; sub?: string } = {}): Promise<string> =>
    (await this.say(id, login, text, opts)).reply;
  /** A command as a chat line: the bot's word for the action, then an optional @target and amount. Resolves to the reply. */
  reply = (
    id: string,
    login: string,
    action: string,
    target = "",
    { amount = "" }: { amount?: string | number } = {},
  ) =>
    this.line(
      id,
      login,
      [BOT_WORDS[action as keyof typeof BOT_WORDS], target && "@" + target, amount].filter(Boolean).join(" "),
    );
}

export const newBotRoom = (env: Extra = {}) =>
  new BotRoom(fakeCtx(), asEnv({ INTERNAL_SECRET: SECRET, CHAT_BOT: "1", ...env }));
/** A bot room for tests that read the bot's replies: test-site origin, chat connected, quick duels as in room(). */
export async function benchRoom(env: Extra = {}, { quick = false } = {}) {
  const r = newBotRoom({ ...env });
  r.botOrigin = "https://test.example";
  if (!quick) r.writeState({ ...createInitialState("nesszerra"), config: { ...defaultConfig(), quickDuel: false } });
  await r.connectChat("sub-bot");
  return r;
}
/** A bot room with the dev tools on: saves the given fighters, then connects the bot's chat subscription. */
export async function botRoom(env: Extra, ...logins: string[]) {
  const r = newBotRoom({ ...DEV, ...env });
  await r.saveAll(...logins);
  await r.connectChat("sub-bot");
  return r;
}

// Twitch for the bot's Helix posts: an app token, then each chat line recorded; down: true fails every send (503).
export function fakeTwitch(t: TestContext) {
  // Loose: the Helix chat bodies the room sent; tests read message and reply fields
  const sent: Loose[] = [];
  // an AuthStore that holds nothing and takes every write (the app token is fetched from Twitch each time)
  const AUTH = {
    idFromName: () => "auth",
    get: () => ({ fetch: async () => Response.json(null), read: async () => null, write: async () => ({ ok: true }) }),
  };
  forgetAppToken();
  // hold: when set, each send waits on it (waiting counts the sends that are waiting).
  const tw = {
    sent,
    down: false,
    hold: null as Promise<unknown> | null,
    waiting: 0,
    env: { AUTH, AUTH_SECRET: "test-auth-secret", TWITCH_CLIENT_ID: "cid" },
  };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    if (url.startsWith("https://id.twitch.tv/oauth2/token"))
      return Response.json({ access_token: "app", expires_in: 3600 });
    if (url.endsWith("/helix/chat/messages")) {
      if (tw.down) return new Response("unavailable", { status: 503 });
      if (tw.hold) {
        tw.waiting += 1;
        await tw.hold;
      }
      sent.push(JSON.parse(init.body as string)); // as: the room sends Helix chat as a JSON string body
      return Response.json({ data: [{ is_sent: true }] });
    }
    throw new Error("unexpected fetch " + url);
  });
  return tw;
}

// Loot drops in the room (server/loot.ts, room-bot.ts): !drop opens a window, !loot rolls once per fighter, the summary
// and the timed drop post as the bot. Twitch is fake (fakeTwitch); the live state comes from devLive.
export const LOOT = { LOOT_CHANNELS: '["nesszerra"]' };
// A bot result line: it opens with the winner and one of the result line's verbs (replies.ts resultHeadline).
export const RESULT_LINE = /^(?:Upset! )?\S+ (?:beat|came back|countered|knocked out|finished) /;
export const lootOpenAt = (r: TestRoom) => Number(r.sql("SELECT closes_at FROM loot_drop WHERE id = 1")[0]!.closes_at);
export const lootRolls = (r: TestRoom) => r.sql("SELECT user_id, outcome FROM loot_roll ORDER BY user_id");

// The summary a closed window still owes chat (loot_drop.summary), or null.
export const lootSummaryOwed = (r: TestRoom) => r.sql("SELECT summary FROM loot_drop WHERE id = 1")[0]!.summary;
export const LOOT_CLOSED = /^The loot drop flew away\./;
// A drop opened by a mod, with one roll; returns the room and the window's close.
export async function lootWindowWithRoll(tw: ReturnType<typeof fakeTwitch>) {
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.devLive(true);
  await r.cfg({ lootNothingPct: 0 }); // a paying roll, so the summary names a winner
  await r.line("u2", "modmia", "!drop", { mod: true });
  await r.line("u1", "alice", "!loot");
  return { r, close: lootOpenAt(r) };
}

/** The board the way a mod reads it (private=1), one comparable line per fighter. */
export const shown = async (r: TestRoom) =>
  (await r.board(true)).map((p) => [p.userId, p.displayName, p.color, p.elo, p.wins, p.losses, p.dollars].join("|"));
/** The same board, straight from the profiles table in rank order. */
export const truthBoard = (r: TestRoom) =>
  r
    .sql(
      "SELECT user_id, display_name, color, elo, wins, losses, dollars FROM profiles ORDER BY elo DESC, wins DESC, username COLLATE NOCASE ASC",
    )
    .map((p) => [p.user_id, p.display_name, p.color, p.elo, p.wins, p.losses, p.dollars].join("|"));
/** The character list: custom characters first, then live sprites, as the room answers GET /catalog. */
// Loose (any) because the response body is untyped JSON here; only .id is read.
export const catalog = async (r: TestRoom): Promise<string[]> =>
  (await r.call("/catalog")).body.map((entry: Loose) => entry.id);
export const catalogTruth = (r: TestRoom) =>
  [
    ...r.sql("SELECT id FROM custom_characters ORDER BY created_at, id"),
    ...r.sql("SELECT id FROM viewer_sprites WHERE status = 'live' ORDER BY reviewed_at, id"),
  ].map((row) => row.id);

export const strip = (w: number, h: number, n: number) =>
  Array.from({ length: n }, (_, i) => ({ x: i * w, y: 0, w, h }));
export const character = () => ({
  label: "Night Knight",
  mode: "frames",
  fps: 8,
  atlas: b64(makePng(256, 64)),
  frames: strip(64, 64, 4),
  animations: { idle: strip(64, 64, 1), walk: strip(64, 64, 4) },
});
export const sprite = (name: string) => ({
  userId: "u1",
  username: "alice",
  displayName: name,
  label: name,
  image: b64(makePng(64, 96)),
});

/** Records every SQL text the room runs from now on. */
export function recordQueries(r: TestRoom): string[] {
  const sql = r.ctx.storage.sql;
  const queries: string[] = [];
  const exec = sql.exec;
  Reflect.set(sql, "exec", (query: string, ...params: unknown[]) => {
    queries.push(query);
    return Reflect.apply(exec, sql, [query, ...params]);
  });
  return queries;
}
