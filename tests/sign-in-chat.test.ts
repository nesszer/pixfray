// Sign-in joins the PixFray bot to chat (server/sign-in-chat.ts): paused channels, deliberate disconnects and failures.
import test from "node:test";
import assert from "node:assert/strict";
import { record } from "../server/auth.ts";
import { channelState, setPaused } from "../server/channels.ts";
import { joinChatOnSignIn } from "../server/sign-in-chat.ts";
import type { ChannelRecord } from "../server/channels.ts";
import type { ChatStatus } from "../server/game.ts";
import type { Env } from "../server/env.ts";
import { asEnv } from "./fakes.ts";
import { sqliteAuth } from "./worker-fakes.ts";

function chatStatus(over: Partial<ChatStatus> = {}): ChatStatus {
  return {
    connected: false,
    source: "",
    status: "disconnected",
    subscriptionId: "",
    createdAt: 0,
    lastNotificationAt: 0,
    lastRevocationReason: "",
    checkedAt: 0,
    ...over,
  };
}
const DAY = 86400000;
function environment() {
  const { store, ctx, calls, AUTH } = sqliteAuth();
  return { env: asEnv({ AUTH }), store, ctx, calls };
}
/** Writes a channel record the way the rest of the Worker does (a day's expiry), with any field overridden. */
function saveChannel(env: Env, login: string, over: Partial<ChannelRecord> = {}) {
  return record(env, "channel:" + login, { id: "77", login, enabledAt: 1, ...over }, Date.now() + DAY);
}
function fakeChat(
  status: ChatStatus | (() => Promise<Response>),
  onConnect: (channel: string) => Promise<unknown> = async () => {},
) {
  const calls: string[] = [];
  return {
    calls,
    chat: {
      status: async (channel: string) => {
        calls.push("status " + channel);
        return typeof status === "function" ? status() : Response.json(status);
      },
      connect: async (channel: string) => {
        calls.push("connect " + channel);
        await onConnect(channel);
        return new Response("{}");
      },
      disconnect: async (channel: string) => {
        calls.push("disconnect " + channel);
        return new Response("{}");
      },
    },
  };
}

test("a fresh channel with no chat yet joins the bot", async () => {
  const { env } = environment();
  const { calls, chat } = fakeChat(chatStatus());
  assert.equal(await joinChatOnSignIn(env, "fresh", false, chat), true);
  assert.deepEqual(calls, ["status fresh", "connect fresh"]);
});

test("a chat already connected is reported joined without connecting again", async () => {
  const { env } = environment();
  const { calls, chat } = fakeChat(chatStatus({ connected: true, status: "enabled", checkedAt: 5 }));
  assert.equal(await joinChatOnSignIn(env, "live", false, chat), true);
  assert.deepEqual(calls, ["status live"]);
});

test("a deliberately disconnected chat stays disconnected on sign-in", async () => {
  const { env } = environment();
  const { calls, chat } = fakeChat(chatStatus({ status: "disconnected", checkedAt: 9 }));
  assert.equal(await joinChatOnSignIn(env, "quiet", false, chat), false);
  assert.deepEqual(calls, ["status quiet"]);
});

test("a clicked Add the PixFray bot reconnects a deliberately disconnected chat", async () => {
  const { env } = environment();
  const { calls, chat } = fakeChat(chatStatus({ status: "disconnected", checkedAt: 9 }));
  assert.equal(await joinChatOnSignIn(env, "quiet", true, chat), true);
  assert.deepEqual(calls, ["status quiet", "connect quiet"]);
});

test("a channel paused a moment ago is left alone, even while this isolate remembers it on", async () => {
  const { env } = environment();
  await record(env, "channel:paused", { id: "77", login: "paused", enabledAt: 1 }, Date.now() + 86400000);
  assert.equal(await channelState(env, "paused"), "on"); // now cached for a minute
  await record(env, "channel:paused", { id: "77", login: "paused", enabledAt: 1, pausedAt: 1 }, Date.now() + 86400000);
  const { calls, chat } = fakeChat(chatStatus());
  assert.equal(await joinChatOnSignIn(env, "paused", true, chat), false);
  assert.deepEqual(calls, []);
});

// Runs fn with console.warn silenced; the warnings are not what the test checks.
async function withSilentWarn<T>(fn: () => Promise<T>): Promise<T> {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = warn;
  }
}

test("a chat status that throws finishes with false and a logged warning", async () => {
  const { env } = environment();
  const { chat } = fakeChat(() => Promise.reject(new Error("room down")));
  const warnings: unknown[][] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args);
  try {
    assert.equal(await joinChatOnSignIn(env, "broken", false, chat), false);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(warnings, [["sign-in chat join skipped", "room down"]]);
});

test("a connect that is refused (another site holds the chat) finishes with false and no takeover", async () => {
  const { env } = environment();
  const calls: string[] = [];
  const chat = {
    status: async () => Response.json(chatStatus()),
    connect: async (channel: string) => {
      calls.push("connect " + channel);
      throw new Error("chat already joined elsewhere");
    },
    disconnect: async () => new Response("{}"),
  };
  assert.equal(await withSilentWarn(() => joinChatOnSignIn(env, "taken", true, chat)), false);
  assert.deepEqual(calls, ["connect taken"]);
});

test("a join Twitch never answers lets sign-in go on, and finishes after the response", async () => {
  const { env } = environment();
  const left: Promise<unknown>[] = [];
  let answer: (res: Response) => void = () => {};
  const chat = {
    status: async () => Response.json(chatStatus()),
    connect: () => new Promise<Response>((resolve) => (answer = resolve)),
    disconnect: async () => new Response("{}"),
    waitUntil: (p: Promise<unknown>) => void left.push(p),
  };
  assert.equal(await joinChatOnSignIn(env, "slow", true, chat, 20), false);
  assert.equal(left.length, 1);
  answer(new Response("{}"));
  assert.equal(await left[0], true);
});

test("a chat status that answers an error never reconnects the chat", async () => {
  const { env } = environment();
  const { calls, chat } = fakeChat(async () => Response.json({ error: "room error" }, { status: 500 }));
  assert.equal(await withSilentWarn(() => joinChatOnSignIn(env, "unknown", false, chat)), false);
  assert.deepEqual(calls, ["status unknown"]);
});

test("a channel turned off while the connect waits is disconnected again, and sign-in reports not joined", async () => {
  const { env } = environment();
  await saveChannel(env, "during");
  const { calls, chat } = fakeChat(chatStatus(), async () => {
    await saveChannel(env, "during", { pausedAt: 2, pausedBy: "owner" });
  });
  assert.equal(await joinChatOnSignIn(env, "during", false, chat), false);
  assert.deepEqual(calls, ["status during", "connect during", "disconnect during"]);
});

test("a channel turned off and back on while the connect waits stays connected", async () => {
  const { env } = environment();
  await saveChannel(env, "flip");
  const { calls, chat } = fakeChat(chatStatus(), async () => {
    await saveChannel(env, "flip", { pausedAt: 2, pausedBy: "owner" });
    await saveChannel(env, "flip");
  });
  assert.equal(await joinChatOnSignIn(env, "flip", false, chat), true);
  assert.deepEqual(calls, ["status flip", "connect flip"]);
});

test("a channel deleted while the connect waits is disconnected again", async () => {
  const { env } = environment();
  await saveChannel(env, "gone");
  const { calls, chat } = fakeChat(chatStatus(), async () => {
    await record(env, "channel:gone", null);
  });
  assert.equal(await joinChatOnSignIn(env, "gone", false, chat), false);
  assert.deepEqual(calls, ["status gone", "connect gone", "disconnect gone"]);
});

test("a pause after sign-in finished is the off switch's write: it is kept and chat is not touched", async () => {
  const { env } = environment();
  await saveChannel(env, "after");
  const { calls, chat } = fakeChat(chatStatus());
  assert.equal(await joinChatOnSignIn(env, "after", false, chat), true);
  await setPaused(env, "after", true, "owner");
  assert.notEqual((await record<ChannelRecord>(env, "channel:after"))?.pausedAt, undefined);
  assert.deepEqual(calls, ["status after", "connect after"]);
});

test("a second read of the channel record that fails keeps chat connected and logs one line", async () => {
  const { AUTH } = sqliteAuth();
  await saveChannel(asEnv({ AUTH }), "flaky");
  let channelReads = 0;
  const env = asEnv({
    AUTH: {
      ...AUTH,
      get: (name: string) => {
        const stub = AUTH.get(name);
        return {
          ...stub,
          read: (key: string) =>
            key === "channel:flaky" && ++channelReads === 2 ? Promise.reject(new Error("store down")) : stub.read(key),
        };
      },
    },
  });
  const { calls, chat } = fakeChat(chatStatus());
  const warnings: unknown[][] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args);
  try {
    assert.equal(await joinChatOnSignIn(env, "flaky", false, chat), true);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(warnings, [["sign-in chat recheck skipped", "store down"]]);
  assert.deepEqual(calls, ["status flaky", "connect flaky"]);
});

test("a normal sign-in on an on channel connects once, with no extra Twitch call and one more store read", async () => {
  const { env, calls: storeCalls } = environment();
  await saveChannel(env, "normal");
  storeCalls.length = 0;
  const { calls, chat } = fakeChat(chatStatus());
  assert.equal(await joinChatOnSignIn(env, "normal", false, chat), true);
  assert.deepEqual(calls, ["status normal", "connect normal"]);
  assert.equal(storeCalls.filter((call) => call === "auth read channel:normal").length, 2);
});
