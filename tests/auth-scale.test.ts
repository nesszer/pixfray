// AuthStore load: RPC calls, the app token and bot record kept in memory, rate-limit shards, and the KV registry copy.
import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { record } from "../server/auth.ts";
import { publicChannels, setPaused, signUp, isFull, REGISTRY_KEY, REGISTRY_RECHECKS } from "../server/channels.ts";
import { sendChatMessage } from "../server/eventsub.ts";
import { AUTH_SHARDS, shardOf, siteAiLimit, writeLimit } from "../server/ratelimit.ts";
import { asEnv } from "./fakes.ts";
import { SECRETS, memoryKv, sqliteAuth } from "./worker-fakes.ts";

const DAY = 86400000;
const line = { broadcasterId: "1", senderId: "9", message: "hello", sleep: async () => {} };

/** Twitch for sendChatMessage: each app token fetch answers tok-<n>; `unauthorized` makes the next Helix call a 401. */
function twitch(t: TestContext) {
  const tw = { tokens: 0, unauthorized: false, bearers: [] as string[] }; // as: an empty array has no element type
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init: RequestInit = {}) => {
    if (String(url).startsWith("https://id.twitch.tv/oauth2/token"))
      return Response.json({ access_token: "tok-" + ++tw.tokens, expires_in: 5000 });
    // as: appHelix always sends a plain headers object
    tw.bearers.push((init.headers as Record<string, string>).Authorization ?? "");
    if (tw.unauthorized) {
      tw.unauthorized = false;
      return new Response("expired", { status: 401 });
    }
    return Response.json({ data: [{ is_sent: true }] });
  });
  return tw;
}

test("a bot reply reads the app token from memory while it is valid; a 401 or its expiry fetches a new one", async (t) => {
  const auth = sqliteAuth(),
    env = asEnv({ ...SECRETS, AUTH: auth.AUTH }),
    tw = twitch(t);
  assert.deepEqual(await sendChatMessage(env, line), { sent: true, reason: "" });
  assert.deepEqual(auth.calls, ["auth read app-token:twitch", "auth write app-token:twitch"], "first: stored once");
  auth.calls.length = 0;
  await sendChatMessage(env, { ...line, message: "again" });
  assert.deepEqual(auth.calls, [], "the second reply doesn't touch AuthStore");
  assert.equal(tw.tokens, 1);
  tw.unauthorized = true;
  await sendChatMessage(env, { ...line, message: "after a 401" });
  assert.equal(tw.tokens, 2, "a 401 drops the memory copy and fetches once");
  assert.deepEqual(tw.bearers.slice(-2), ["Bearer tok-1", "Bearer tok-2"]);
  auth.calls.length = 0;
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 5000 * 1000); // past the token's expiry
  await sendChatMessage(env, { ...line, message: "next day" });
  assert.equal(tw.tokens, 3, "an expired copy is fetched again");
  assert.deepEqual(auth.calls, ["auth read app-token:twitch", "auth write app-token:twitch"]);
  assert.equal(tw.bearers.at(-1), "Bearer tok-3");
});

test("the bot and owner records are read once per isolate, and a write here replaces the copy at once", async () => {
  const auth = sqliteAuth(),
    env = asEnv({ ...SECRETS, AUTH: auth.AUTH });
  assert.equal(await record(env, "bot:twitch"), null);
  assert.equal(await record(env, "bot:twitch"), null);
  assert.equal(auth.calls.length, 2, "a missing record isn't kept, so a first sign-in counts at once");
  await record(env, "bot:twitch", { id: "99", login: "pixbot" }, Date.now() + DAY);
  auth.calls.length = 0;
  for (let i = 0; i < 3; i++) assert.equal((await record(env, "bot:twitch")).id, "99");
  await record(env, "owner:nesszerra", { id: "1" }, Date.now() + DAY);
  assert.equal((await record(env, "owner:nesszerra")).id, "1");
  assert.deepEqual(auth.calls, ["auth write owner:nesszerra"], "served from memory after the write");
  await record(env, "bot:twitch", { id: "100", login: "pixbot" }, Date.now() + DAY);
  assert.equal((await record(env, "bot:twitch")).id, "100", "a new bot sign-in in this isolate shows at once");
  await record(env, "session:x", { user: { id: "2" } }, Date.now() + DAY);
  auth.calls.length = 0;
  await record(env, "session:x");
  await record(env, "session:x");
  assert.equal(auth.calls.length, 2, "sessions are always read from AuthStore");
});

test("rate-limit counters go to the auth:<n> shards; durable keys stay on 'auth'", async () => {
  const auth = sqliteAuth(),
    env = asEnv({ ...SECRETS, AUTH: auth.AUTH });
  assert.equal(await writeLimit(env, "u1"), null);
  assert.equal(await siteAiLimit(env), null);
  await record(env, "session:abc", { user: { id: "2" } }, Date.now() + DAY);
  await record(env, "channel:abc", { id: "5", login: "abc", enabledAt: 1 }, Date.now() + DAY);
  assert.deepEqual(auth.calls, [
    "auth:" + shardOf("w:u1") + " hit w:u1",
    // the daily total for a viewer write runs in the shard after the minute check passes
    "auth:" + shardOf("w:u1") + " daily w:u1",
    "auth:" + shardOf("ai:site") + " daily ai:site",
    "auth write session:abc",
    "auth write channel:abc",
  ]);
  const used = new Set(Array.from({ length: 200 }, (_, i) => shardOf("w:" + i)));
  assert.equal(used.size, AUTH_SHARDS, "user keys spread over every shard");
});

test("an AuthStore RPC that rejects: the write limit lets the write through, the AI cap refuses", async (t) => {
  t.mock.method(console, "warn", () => {});
  const reject = async () => {
    throw new Error("down");
  };
  const env = asEnv({
    ...SECRETS,
    AUTH: { idFromName: (x: string) => x, get: () => ({ hit: reject, daily: reject }) },
  });
  assert.equal(await writeLimit(env, "u1"), null, "fail open");
  const refused = await siteAiLimit(env);
  assert.equal(refused?.status, 503, "fail closed");
  assert.equal((await refused?.json<{ reason: string }>())?.reason, "ai_unavailable");
});

test("with the WRITE_LIMIT binding the write limit asks the Workers rate limiter, not AuthStore", async (t) => {
  const auth = sqliteAuth(),
    keys: string[] = [];
  let success = true;
  const WRITE_LIMIT = {
    async limit({ key }: { key: string }) {
      keys.push(key);
      return { success };
    },
  };
  const env = asEnv({ ...SECRETS, AUTH: auth.AUTH, WRITE_LIMIT });
  assert.equal(await writeLimit(env, "u1"), null);
  success = false;
  const refused = await writeLimit(env, "u1");
  assert.equal(refused?.status, 429);
  assert.equal(refused?.headers.get("Retry-After"), "60", "a whole window: the binding doesn't say when it ends");
  assert.equal((await refused?.json<{ reason: string }>())?.reason, "rate_limited");
  assert.deepEqual(keys, ["w:u1", "w:u1"]);
  // only the allowed write reaches AuthStore (its daily total); the refused minute check never does
  assert.deepEqual(auth.calls, ["auth:" + shardOf("w:u1") + " daily w:u1"], "the daily total is in AuthStore");
  // other limits than the binding's, or a binding that throws, count in the AuthStore shard
  assert.equal(await writeLimit(env, "u2", { limit: 5 }), null);
  t.mock.method(console, "warn", () => {});
  WRITE_LIMIT.limit = async () => {
    throw new Error("limiter down");
  };
  assert.equal(await writeLimit(env, "u3"), null);
  assert.deepEqual(auth.calls, [
    "auth:" + shardOf("w:u1") + " daily w:u1",
    "auth:" + shardOf("w:u2") + " hit w:u2",
    "auth:" + shardOf("w:u2") + " daily w:u2",
    "auth:" + shardOf("w:u3") + " hit w:u3",
    "auth:" + shardOf("w:u3") + " daily w:u3",
  ]);
});

/** The real AuthStore plus a KV registry, with one channel already signed up. */
async function registry(kv = memoryKv()) {
  const auth = sqliteAuth(),
    env = asEnv({ ...SECRETS, AUTH: auth.AUTH, REGISTRY: kv.kv });
  await record(env, "channel:first", { id: "5", login: "first", enabledAt: 1 }, Date.now() + DAY);
  auth.calls.length = 0;
  return { auth, env, kv };
}
const lists = (calls: string[]) => calls.filter((c) => c.includes(" list ")).length;

test("the registry: a KV miss lists AuthStore and fills KV once; later isolates read KV", async (t) => {
  const { auth, env, kv } = await registry();
  const listed = await publicChannels(env);
  assert.ok(listed.includes("first"));
  assert.equal(lists(auth.calls), 2, "listed, then listed again after the put");
  assert.deepEqual(kv.calls, ["get " + REGISTRY_KEY, "put " + REGISTRY_KEY]);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 61000); // this isolate's copies are over a minute old
  kv.calls.length = 0;
  assert.deepEqual(await publicChannels(env), listed);
  assert.equal(await isFull(env), false);
  assert.equal(lists(auth.calls), 2, "read from KV, not AuthStore");
  assert.deepEqual(kv.calls, ["get " + REGISTRY_KEY]);
});

test("the registry: a sign-up or pause shows in this isolate at once and rewrites KV once", async () => {
  const { env, kv } = await registry();
  await publicChannels(env);
  kv.calls.length = 0;
  await signUp(env, { id: "6", login: "second", displayName: "second" });
  assert.ok((await publicChannels(env)).includes("second"), "no minute's wait here");
  assert.deepEqual(kv.calls, ["put " + REGISTRY_KEY]);
  await setPaused(env, "second", true);
  assert.equal((await publicChannels(env)).includes("second"), false);
  assert.equal(kv.calls.filter((c) => c.startsWith("put")).length, 2);
  // as: the KV value is the JSON list putRegistry wrote
  const stored = JSON.parse(kv.values.get(REGISTRY_KEY) as string);
  assert.ok(
    stored.find((r: { key: string; value: { pausedAt?: number } }) => r.key === "channel:second").value.pausedAt,
  );
});

test("the registry: KV is checked against AuthStore hourly and rewritten only when they differ", async (t) => {
  const { auth, env, kv } = await registry();
  await publicChannels(env);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 3601000);
  await record(env, "channel:sneaky", { id: "7", login: "sneaky", enabledAt: 2 }, now + DAY); // bypassed saveChannel
  kv.calls.length = 0;
  assert.ok((await publicChannels(env)).includes("sneaky"));
  assert.deepEqual(kv.calls, ["get " + REGISTRY_KEY, "put " + REGISTRY_KEY], "the missed change is written");
  t.mock.method(Date, "now", () => now + 2 * 3601000);
  kv.calls.length = 0;
  auth.calls.length = 0;
  await publicChannels(env);
  assert.equal(lists(auth.calls), 1, "checked again");
  assert.deepEqual(kv.calls, ["get " + REGISTRY_KEY], "the same list isn't written again");
});

test("the registry: a change another isolate made during the put is written over the older list", async () => {
  const { env, kv } = await registry();
  await publicChannels(env);
  const put = kv.kv.put.bind(kv.kv);
  let raced = false;
  // the first put lands after another isolate saved "racer" and wrote its list: this put carries the older list
  kv.kv.put = async (...args: Parameters<KVNamespace["put"]>) => {
    if (!raced) {
      raced = true;
      await record(env, "channel:racer", { id: "8", login: "racer", enabledAt: 3 }, Date.now() + DAY);
    }
    return put(...args);
  };
  await signUp(env, { id: "6", login: "second", displayName: "second" });
  // as: the KV value is the JSON list putRegistry wrote
  const stored = JSON.parse(kv.values.get(REGISTRY_KEY) as string).map((r: { key: string }) => r.key);
  assert.ok(stored.includes("channel:racer"), "the recheck wrote the newer list");
  assert.ok(stored.includes("channel:second"));
  assert.equal(kv.calls.filter((c) => c.startsWith("put")).length, 3, "the fill, the stale put, the fix");
});

test("the registry: changes that outlast the rechecks are picked up by the next read, not an hour later", async (t) => {
  const { env, kv } = await registry();
  await publicChannels(env);
  const put = kv.kv.put.bind(kv.kv);
  let saves = 0;
  // another isolate saves a channel during every put of this change, the last one included
  kv.kv.put = async (...args: Parameters<KVNamespace["put"]>) => {
    if (saves <= REGISTRY_RECHECKS) {
      saves++;
      const login = "racer" + saves;
      await record(env, "channel:" + login, { id: "8" + saves, login, enabledAt: 2 + saves }, Date.now() + DAY);
    }
    return put(...args);
  };
  await signUp(env, { id: "6", login: "second", displayName: "second" });
  const last = "racer" + (REGISTRY_RECHECKS + 1);
  assert.equal(kv.values.get(REGISTRY_KEY)?.includes("channel:" + last), false, "the last save missed every recheck");
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 61000); // this isolate's copies are over a minute old
  assert.ok((await publicChannels(env)).includes(last));
  assert.ok(kv.values.get(REGISTRY_KEY)?.includes("channel:" + last), "KV is repaired for the other isolates");
});

test("the registry: without REGISTRY, or when KV fails, it lists AuthStore", async (t) => {
  t.mock.method(console, "warn", () => {});
  const plain = sqliteAuth(),
    env = asEnv({ ...SECRETS, AUTH: plain.AUTH });
  await record(env, "channel:first", { id: "5", login: "first", enabledAt: 1 }, Date.now() + DAY);
  assert.ok((await publicChannels(env)).includes("first"));
  assert.equal(lists(plain.calls), 1);
  const { auth, env: kvEnv, kv } = await registry(memoryKv(new Map(), { down: true }));
  assert.ok((await publicChannels(kvEnv)).includes("first"));
  assert.equal(lists(auth.calls), 1);
  assert.deepEqual(kv.calls, [], "nothing is written over a KV it can't read");
});
