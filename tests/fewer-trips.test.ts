// Fewer AuthStore and room requests for the same answers: the mod page's refresh, a fighter save and a plain chat line
// the PixFray bot reads. Each test counts the requests one real Worker request makes.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { record } from "../server/auth.ts";
import { forgetChannel } from "../server/channels.ts";
import { eventsubSecret, signEventsub } from "../server/eventsub.ts";
import { asEnv, asExecutionContext } from "./fakes.ts";
import { ORIGIN, SECRETS, VIEWER, call, namespace, signIn, sqliteAuth } from "./worker-fakes.ts";
import type { User } from "./worker-fakes.ts";

const DAY = 86400000;
const STREAMER: User = { id: "77", login: "streamer_a", displayName: "Streamer_A" };

/** The Worker over a real AuthStore with streamer_a signed up; `rooms` lists each room request as "channel path". */
async function site(vars: object = {}, room: (path: string) => Response | null = () => null) {
  const auth = sqliteAuth(),
    rooms: string[] = [];
  const env = asEnv({
    ...SECRETS,
    AUTH: auth.AUTH,
    ROOMS: namespace(async (channel, url) => {
      const path = new URL(url).pathname;
      rooms.push(channel + " " + path);
      return room(path) ?? Response.json(path === "/catalog" ? [] : { ok: true, path });
    }),
    ASSETS: { fetch: async () => Response.json([{ id: "player" }]) },
    ...vars,
  });
  await record(env, "owner:nesszerra", { id: "1" }, Date.now() + DAY);
  await record(env, "channel:streamer_a", { id: "77", login: "streamer_a", enabledAt: 1 }, Date.now() + DAY);
  const reads = (prefix: string) => auth.calls.filter((c) => c.startsWith("auth read " + prefix)).length;
  const reset = () => {
    auth.calls.length = 0;
    rooms.length = 0;
  };
  return { env, auth, rooms, reads, reset };
}

// ---------- the mod page's refresh ----------
test("mod page: 20 refreshes read the mod access marker once, and the token every time", async () => {
  const s = await site();
  const cookie = await signIn(s.env, STREAMER);
  await record(s.env, "broadcaster:streamer_a", { sealed: "x", touched: Date.now() }, Date.now() + DAY);
  // written straight to the store, as another isolate would
  s.auth.store.write("modsconnected:streamer_a", { at: 1 }, Date.now() + DAY);
  const view = async () => {
    const r = await call(s.env, "/api/admin/streamer_a", "GET", undefined, cookie);
    assert.equal(r.status, 200);
    return [r.body.modsReady, r.body.modsLapsed];
  };
  s.reset();
  for (let i = 0; i < 20; i++) assert.deepEqual(await view(), [true, false]);
  assert.equal(s.reads("broadcaster:"), 20, "the token is read fresh on each refresh");
  assert.ok(s.reads("modsconnected:") <= 1, `the marker was read ${s.reads("modsconnected:")} times`);
  // a token that expires shows as lapsed on the very next refresh, and a new one as ready
  s.auth.store.remove("broadcaster:streamer_a");
  assert.deepEqual(await view(), [false, true], "lapsed at once");
  s.auth.store.write("broadcaster:streamer_a", { sealed: "y", touched: Date.now() }, Date.now() + DAY);
  assert.deepEqual(await view(), [true, false], "reconnected at once");
});

test("mod page: a channel never connected is not remembered as such, and one channel's marker is not another's", async () => {
  const s = await site();
  const cookie = await signIn(s.env, STREAMER);
  await record(s.env, "channel:streamer_b", { id: "78", login: "streamer_b", enabledAt: 1 }, Date.now() + DAY);
  const other = await signIn(s.env, { id: "78", login: "streamer_b", displayName: "Streamer_B" });
  const view = async (channel: string, as: string) => {
    const { body } = await call(s.env, "/api/admin/" + channel, "GET", undefined, as);
    return [body.modsReady, body.modsLapsed];
  };
  assert.deepEqual(await view("streamer_a", cookie), [false, false], "never connected");
  s.auth.store.write("modsconnected:streamer_a", { at: 1 }, Date.now() + DAY);
  assert.deepEqual(await view("streamer_a", cookie), [false, true], "a marker from another isolate shows at once");
  assert.deepEqual(await view("streamer_b", other), [false, false], "the other channel keeps its own answer");
});

// ---------- a fighter save ----------
const LOOK = { color: "#123456", defaultAbility: "strike" };

test("save: a built-in character asks the room once, for the save itself", async () => {
  const s = await site();
  const cookie = await signIn(s.env, VIEWER);
  s.reset();
  const r = await call(s.env, "/api/profile/streamer_a", "POST", { ...LOOK, avatar: "player" }, cookie);
  assert.deepEqual([r.status, r.body], [200, { ok: true, path: "/profile" }]);
  assert.deepEqual(s.rooms, ["streamer_a /profile"]);
});

test("save: a boss-only character is refused before it reaches the room", async () => {
  const s = await site();
  s.env.ASSETS.fetch = async () => Response.json([{ id: "player" }, { id: "jaw", boss: true }]);
  const cookie = await signIn(s.env, VIEWER);
  s.reset();
  const r = await call(s.env, "/api/profile/streamer_a", "POST", { ...LOOK, avatar: "jaw" }, cookie);
  assert.deepEqual([r.status, r.body.error], [400, "That one only appears as a chat boss. Pick another character."]);
  assert.deepEqual(s.rooms, ["streamer_a /dev/log"]);
});

test("save: the channel's own characters are still looked up, refused and matched as before", async () => {
  const own = [
    { id: "c-robot" },
    { id: "s-mine", owner: "2" },
    { id: "s-theirs", owner: "3" },
    { id: "player", owner: "3" },
  ];
  const s = await site({}, (path) => (path === "/catalog" ? Response.json(own) : null));
  const cookie = await signIn(s.env, VIEWER);
  const save = async (avatar: string) => {
    s.reset();
    const r = await call(s.env, "/api/profile/streamer_a", "POST", { ...LOOK, avatar }, cookie);
    return [r.status, r.body.error ?? "", ...s.rooms.map((x) => x.split(" ")[1])];
  };
  assert.deepEqual(await save("c-robot"), [200, "", "/catalog", "/profile"]);
  assert.deepEqual(await save("s-mine"), [200, "", "/catalog", "/profile"]);
  assert.deepEqual(await save("s-theirs"), [403, "That sprite belongs to another viewer", "/catalog", "/dev/log"]);
  assert.deepEqual(await save("ghost"), [400, "Unknown character", "/catalog", "/dev/log"]);
  assert.equal((await save("player"))[0], 200, "the built-in entry wins over a channel's row with its id");
});

// ---------- plain chat read by the PixFray bot ----------
let sent = 0;
/** One signed chat line on streamer_a on an isolate with no copy of the channel; `reader` is the account the subscription reads as. */
async function chat(s: Awaited<ReturnType<typeof site>>, text: string, { reader = "99", login = "streamer_a" } = {}) {
  forgetChannel();
  s.reset();
  const condition = { broadcaster_user_id: "77", user_id: reader };
  const event = {
    broadcaster_user_id: "77",
    broadcaster_user_login: login,
    chatter_user_id: "2",
    chatter_user_login: "viewer",
    chatter_user_name: "Viewer",
    message_id: "chat-" + ++sent,
    message: { text, fragments: [{ type: "text", text }] },
  };
  const body = JSON.stringify({
      subscription: { id: "sub-1", status: "enabled", type: "channel.chat.message", condition },
      event,
    }),
    id = "m-" + sent,
    at = new Date().toISOString();
  const headers = {
    "Content-Type": "application/json",
    "Twitch-Eventsub-Message-Id": id,
    "Twitch-Eventsub-Message-Timestamp": at,
    "Twitch-Eventsub-Message-Type": "notification",
    "Twitch-Eventsub-Subscription-Type": "channel.chat.message",
    "Twitch-Eventsub-Message-Signature": await signEventsub(await eventsubSecret(s.env), id, at, body),
  };
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p) };
  const r = await worker.fetch(
    new Request(ORIGIN + "/api/eventsub", { method: "POST", headers, body }),
    s.env,
    asExecutionContext(ctx),
  );
  await Promise.all(waits);
  return { status: r.status, channelReads: s.reads("channel:"), rooms: [...s.rooms] };
}

test("chat: a plain line the bot reads costs no request; a command still checks the channel and reaches its room", async () => {
  const s = await site({ CHAT_BOT: "1" });
  for (const text of ["hello there", "  gg wp", ""])
    assert.deepEqual(await chat(s, text), { status: 204, channelReads: 0, rooms: [] }, JSON.stringify(text));
  for (const text of ["!ranks", "  !ranks"])
    assert.deepEqual(await chat(s, text), { status: 204, channelReads: 1, rooms: ["streamer_a /eventsub"] }, text);
});

test("chat: a command on a channel that is off or never signed up still reaches no room", async () => {
  const s = await site({ CHAT_BOT: "1" });
  const paused = { id: "77", login: "streamer_a", enabledAt: 1, pausedAt: 1, pausedBy: "broadcaster" };
  await record(s.env, "channel:streamer_a", paused, Date.now() + DAY);
  assert.deepEqual((await chat(s, "!ranks")).rooms, []);
  assert.deepEqual((await chat(s, "!ranks", { login: "stranger" })).rooms, []);
});

test("chat: plain lines the room needs still reach it", async () => {
  // read as the broadcaster (no bot): every line refreshes the chatter's presence in the room
  const own = await site();
  assert.deepEqual((await chat(own, "hello", { reader: "77" })).rooms, ["streamer_a /eventsub"]);
  // a sentry channel counts plain lines too, but only while the channel is on
  const s = await site({ CHAT_BOT: "1", SENTRY_CONFIG: '{"channels":["streamer_a"]}' });
  assert.deepEqual((await chat(s, "hello")).rooms, ["streamer_a /sentry/chat"]);
  const paused = { id: "77", login: "streamer_a", enabledAt: 1, pausedAt: 1, pausedBy: "broadcaster" };
  await record(s.env, "channel:streamer_a", paused, Date.now() + DAY);
  assert.deepEqual((await chat(s, "hello")).rooms, [], "off: not counted");
});
