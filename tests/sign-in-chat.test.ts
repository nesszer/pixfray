// Sign-in joins the PixFray bot to chat (server/sign-in-chat.ts): paused channels, deliberate disconnects and failures.
import test from "node:test";
import assert from "node:assert/strict";
import { record } from "../server/auth.ts";
import { channelState } from "../server/channels.ts";
import { joinChatOnSignIn } from "../server/sign-in-chat.ts";
import type { ChatStatus } from "../server/game.ts";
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
function environment() {
  const { store, ctx, AUTH } = sqliteAuth();
  return { env: asEnv({ AUTH }), store, ctx };
}
function fakeChat(status: ChatStatus | (() => Promise<Response>)) {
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
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await joinChatOnSignIn(env, "taken", true, chat), false);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(calls, ["connect taken"]);
});

test("a join Twitch never answers lets sign-in go on, and finishes after the response", async () => {
  const { env } = environment();
  const left: Promise<unknown>[] = [];
  let answer: (res: Response) => void = () => {};
  const chat = {
    status: async () => Response.json(chatStatus()),
    connect: () => new Promise<Response>((resolve) => (answer = resolve)),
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
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await joinChatOnSignIn(env, "unknown", false, chat), false);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(calls, ["status unknown"]);
});
