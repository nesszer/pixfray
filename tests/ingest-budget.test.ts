// The local bridge webhook obeys the chat command budget (server/chat-budget.ts), durable dedupe, the bot-off switch
// and the local-chat duel guard, like Twitch chat does.
import test from "node:test";
import assert from "node:assert/strict";
import { forgetChannel } from "../server/channels.ts";
import { CHANNEL_PER_DAY, CHATTER_PER_MINUTE } from "../server/chat-budget.ts";
import { claimMessage, commandsToday } from "../server/dedupe.ts";
import { INTERNAL_HEADER } from "../server/internal-key.ts";
import { forgetIngestDedupe, issueIngestSecret, signIngestRequest } from "../server/ingest.ts";
import { asEnv } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import { INTERNAL, ORIGIN, SECRETS, memoryAuth, namespace, realRooms } from "./worker-fakes.ts";
import worker from "../server/worker.ts";
import type { Env } from "../server/env.ts";

const CHANNEL = "kick:demo_ch";
const NOW_SEC = () => Math.floor(Date.now() / 1000);

function setup() {
  forgetIngestDedupe();
  forgetChannel();
  const entries = new Map<string, Loose>();
  entries.set("channel:" + CHANNEL, { id: "kick:99", login: "demo_ch", platform: "kick", enabledAt: 1 });
  const rooms = realRooms({ AUTH_SECRET: SECRETS.AUTH_SECRET });
  const env: Env = asEnv({
    ...SECRETS,
    ENABLED_PLATFORMS: "kick",
    AUTH: memoryAuth(entries),
    ROOMS: namespace(rooms.fetch),
    ASSETS: { fetch: async () => Response.json([]) },
  });
  return { rooms, env };
}

function payload(over: Record<string, unknown> = {}): Loose {
  return {
    platform: "youtube",
    messageId: "m-" + Math.random().toString(36).slice(2),
    user: { id: "u1", login: "alice", displayName: "Alice", color: "#ff0000" },
    text: "!fray",
    ...over,
  };
}

async function signedPost(env: Env, secret: string, body: Loose): Promise<{ status: number; body: Loose }> {
  const raw = JSON.stringify(body);
  const ts = String(NOW_SEC());
  const request = new Request(ORIGIN + "/api/ingest/" + CHANNEL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-PixFray-Timestamp": ts,
      "X-PixFray-Signature": await signIngestRequest(secret, ts, raw),
    },
    body: raw,
  });
  const response = await worker.fetch(request, env);
  return { status: response.status, body: await response.json<Loose>().catch(() => null) };
}

async function saveProfile(rooms: ReturnType<typeof realRooms>, userId: string, username: string): Promise<void> {
  const r = await rooms.room(CHANNEL).fetch(
    new Request("https://room/profile", {
      method: "POST",
      headers: {
        [INTERNAL_HEADER]: INTERNAL,
        "X-Mini-Channel": CHANNEL,
        "X-Mini-User-Id": userId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        userId,
        username,
        displayName: username,
        avatar: "player",
        color: "#123456",
        defaultAbility: "strike",
      }),
    }),
  );
  assert.equal(r.status, 200);
}

test("bridge commands obey the per-chatter minute limit and the channel daily limit", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("no network expected");
  });
  const { rooms, env } = setup();
  const secret = await issueIngestSecret(env, CHANNEL);
  const room = rooms.room(CHANNEL);
  for (let i = 0; i < CHATTER_PER_MINUTE; i++) {
    const ok = await signedPost(env, secret, payload({ messageId: "min-" + i }));
    assert.equal(ok.status, 200);
    assert.notEqual(ok.body.reason, "chatter_limit");
    assert.equal(ok.body.accepted, true);
  }
  const refused = await signedPost(env, secret, payload({ messageId: "min-over" }));
  assert.equal(refused.body.accepted, false);
  assert.equal(refused.body.reason, "chatter_limit");
  assert.equal(commandsToday(room.ctx.storage.sql, Date.now()), CHATTER_PER_MINUTE);

  // The channel's day limit: a room already at CHANNEL_PER_DAY refuses another bridge command, writes no row.
  const ctx2 = setup();
  const secret2 = await issueIngestSecret(ctx2.env, CHANNEL);
  const room2 = ctx2.rooms.room(CHANNEL);
  for (let i = commandsToday(room2.ctx.storage.sql, Date.now()); i < CHANNEL_PER_DAY; i++)
    claimMessage(room2.ctx.storage.sql, "spent-" + i, Date.now(), Date.now());
  const before = commandsToday(room2.ctx.storage.sql, Date.now());
  const full = await signedPost(
    ctx2.env,
    secret2,
    payload({ messageId: "day-over", user: { id: "u9", login: "zoe" } }),
  );
  assert.equal(full.body.accepted, false);
  assert.equal(full.body.reason, "channel_limit");
  assert.equal(commandsToday(room2.ctx.storage.sql, Date.now()), before);
});

test("bridge quick and game commands stay silent while the bot is switched off", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("no network expected");
  });
  const { rooms, env } = setup();
  const secret = await issueIngestSecret(env, CHANNEL);
  await saveProfile(rooms, "yt:u1", "alice");
  await saveProfile(rooms, "yt:u2", "bob");
  const room = rooms.room(CHANNEL);
  const off = room.advance(
    CHANNEL,
    {
      type: "admin",
      actorId: "kick:99",
      actorName: "boss",
      action: "config",
      payload: { patch: { botEnabled: false } },
      note: "bot off",
    },
    Date.now(),
  );
  assert.equal(off.result.ok, true);
  const wallet = await signedPost(env, secret, payload({ messageId: "off-wallet", text: "!wallet" }));
  assert.equal(wallet.body.reason, "bot_off");
  assert.equal(wallet.body.reply, "");
  const fight = await signedPost(env, secret, payload({ messageId: "off-fight", text: "!fight @bob" }));
  assert.equal(fight.body.reason, "bot_off");
  assert.equal(room.readState(CHANNEL).duels.filter((d) => d.status === "pending").length, 0);
  const fray = await signedPost(env, secret, payload({ messageId: "off-fray", text: "!fray" }));
  assert.equal(fray.body.reason, "bot_off");
});

test("bridge messageIds are deduped durably in the room, and bridge lines do not mark dev_chat used", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("no network expected");
  });
  const { rooms, env } = setup();
  const secret = await issueIngestSecret(env, CHANNEL);
  const room = rooms.room(CHANNEL);
  const first = await signedPost(env, secret, payload({ messageId: "same-id", text: "!fray" }));
  assert.equal(first.body.accepted, true);
  forgetIngestDedupe(); // a fresh isolate forgets its in-memory map; the room must still refuse the replay
  const replay = await signedPost(env, secret, payload({ messageId: "same-id", text: "!fray" }));
  assert.equal(replay.body.accepted, false);
  assert.equal(replay.body.reason, "duplicate");
  const used = room.ctx.storage.sql.exec<{ used: number }>("SELECT used FROM dev_chat WHERE id = 1").toArray()[0];
  assert.equal(used?.used ?? 0, 0, "only test-site fake chat marks dev_chat, so real Twitch results are not skipped");
});
