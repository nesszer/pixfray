// Repro: new edge from #375. runLocalChat now marks dev_chat.used=1 for every bridge line (server/local-chat.ts:75-77),
// on production too (the table comment in server/channel.ts:268-269 still says production never writes it). The next
// real Twitch chat connect after a disconnect then sets dev_chat.skip_through = now (server/room-routes.ts:458-459),
// so a real Twitch duel that completed before the disconnect, and was still waiting for its reveal, is silently never
// announced by the bot (dueResults filter, server/channel.ts:993-1009). Any bridged viewer (YouTube etc.) can type any
// '!' line in the streamer's other chat during the disconnect gap to cause it; the line itself needs no profile or mod.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../server/worker.ts";
import { forgetChannel } from "../server/channels.ts";
import { INTERNAL_HEADER } from "../server/internal-key.ts";
import { forgetIngestDedupe, issueIngestSecret, signIngestRequest } from "../server/ingest.ts";
import { asEnv } from "./fakes.ts";
import type { Loose } from "./fakes.ts";
import { INTERNAL, ORIGIN, SECRETS, memoryAuth, namespace, realRooms } from "./worker-fakes.ts";
import type { Env } from "../server/env.ts";

const NOW_SEC = () => Math.floor(Date.now() / 1000);

async function saveProfile(
  rooms: ReturnType<typeof realRooms>,
  channel: string,
  userId: string,
  username: string,
): Promise<void> {
  const r = await rooms.room(channel).fetch(
    new Request("https://room/profile", {
      method: "POST",
      headers: {
        [INTERNAL_HEADER]: INTERNAL,
        "X-Mini-Channel": channel,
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
  assert.equal(r.status, 200, "profile saved");
}

async function roomPost(
  room: ReturnType<ReturnType<typeof realRooms>["room"]>,
  channel: string,
  path: string,
  body: Loose,
) {
  return room.fetch(
    new Request("https://room" + path, {
      method: "POST",
      headers: {
        [INTERNAL_HEADER]: INTERNAL,
        "X-Mini-Channel": channel,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }),
  );
}

async function eventsubBot(
  room: ReturnType<ReturnType<typeof realRooms>["room"]>,
  channel: string,
  msgId: string,
  subId: string,
  userId: string,
  login: string,
  text: string,
): Promise<Loose> {
  const r = await roomPost(room, channel, "/eventsub", {
    messageId: msgId,
    messageType: "notification",
    bot: true,
    botId: "999",
    timestamp: Date.now(),
    subscription: { id: subId, status: "enabled" },
    event: {
      broadcaster_user_id: "777",
      broadcaster_user_login: channel,
      chatter_user_id: userId,
      chatter_user_login: login,
      chatter_user_name: login,
      message_id: msgId,
      message: { text },
    },
  });
  assert.equal(r.status, 200);
  return r.json<Loose>();
}

async function signedIngest(env: Env, channel: string, secret: string, payload: Loose) {
  const raw = JSON.stringify(payload);
  const ts = String(NOW_SEC());
  const request = new Request(ORIGIN + "/api/ingest/" + channel, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-PixFray-Timestamp": ts,
      "X-PixFray-Signature": await signIngestRequest(secret, ts, raw),
    },
    body: raw,
  });
  const res = await worker.fetch(request, env);
  return { status: res.status, body: await res.json<Loose>().catch(() => null) };
}

function setup(channel: string) {
  forgetIngestDedupe();
  forgetChannel();
  const entries = new Map<string, Loose>();
  entries.set("channel:" + channel, { id: "777", login: channel, enabledAt: 1 });
  const auth = memoryAuth(entries);
  const rooms = realRooms({
    AUTH_SECRET: SECRETS.AUTH_SECRET,
    AUTH: auth,
    CHAT_BOT: "1",
    BOT_LOGIN: "pixfray",
    TWITCH_CLIENT_ID: "cid",
  });
  const env: Env = asEnv({
    ...SECRETS,
    AUTH: auth,
    ROOMS: namespace(rooms.fetch),
    ASSETS: { fetch: async () => Response.json([]) },
  });
  return { rooms, env };
}

// Plays one real Twitch duel to completion over the bot EventSub path, leaves its reveal still pending.
async function completedTwitchDuel(channel: string, withBridgeLine: boolean) {
  const { rooms, env } = setup(channel);
  const secret = await issueIngestSecret(env, channel);
  await saveProfile(rooms, channel, "1001", "alice");
  await saveProfile(rooms, channel, "1002", "bob");
  const room = rooms.room(channel);

  // Real Twitch chat connected.
  assert.equal(
    (
      await roomPost(room, channel, "/chat", {
        action: "connected",
        subscriptionId: "sub-tw",
        status: "enabled",
        createdAt: Date.now(),
      })
    ).status,
    200,
  );
  const fight = await eventsubBot(room, channel, "ev-fight", "sub-tw", "1001", "alice", "!fight @bob");
  assert.equal(fight.ok, true, "challenge opened: " + JSON.stringify(fight));
  const accept = await eventsubBot(room, channel, "ev-accept", "sub-tw", "1002", "bob", "!accept");
  assert.equal(accept.ok, true, "duel completed: " + JSON.stringify(accept));

  // The duel has completed; move its revealAt into the past (as it would be a few seconds after the fight).
  const st = room.readState(channel);
  const duel = st.duels.find((d) => d.status === "completed");
  assert.ok(duel, "the Twitch duel completed");
  duel.revealAt = Date.now() - 1;
  room.writeState(st);

  // Twitch chat drops (revocation / streamer reconnect): the bot cannot announce the result while disconnected.
  assert.equal(
    (await roomPost(room, channel, "/chat", { action: "disconnected", reason: "disconnected" })).status,
    200,
  );
  const dueWhileDown = room.dueResults(room.readState(channel), Date.now());
  assert.equal(dueWhileDown.length, 0, "botSource is false while disconnected, so nothing was posted yet");

  // During the gap, a bridged viewer types any '!' line in the other chat.
  if (withBridgeLine) {
    const line = await signedIngest(env, channel, secret, {
      platform: "youtube",
      messageId: "yt-line-1",
      user: { id: "u1", login: "viewer", displayName: "Viewer" },
      text: "!fray",
    });
    assert.equal(line.status, 200);
    assert.equal(line.body?.accepted, true, "bridge line accepted: " + JSON.stringify(line.body));
  }

  // Real Twitch chat reconnects.
  assert.equal(
    (
      await roomPost(room, channel, "/chat", {
        action: "connected",
        subscriptionId: "sub-tw-2",
        status: "enabled",
        createdAt: Date.now(),
      })
    ).status,
    200,
  );
  const dev = room.ctx.storage.sql
    .exec<{ used: number; skip_through: number }>("SELECT used, skip_through FROM dev_chat WHERE id = 1")
    .toArray()[0];
  const due = room.dueResults(room.readState(channel), Date.now());
  return { dev, due, duelId: duel.id };
}

test("a bridge line during a Twitch chat disconnect does not suppress the pending Twitch duel result", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("no network expected");
  });
  const control = await completedTwitchDuel("twctrl", false);
  console.log(
    "control (no bridge line): dev_chat:",
    JSON.stringify(control.dev),
    "dueResults:",
    JSON.stringify(control.due.map((d) => d.id)),
  );
  assert.equal(control.due.length, 1, "control: the real Twitch duel is announced after reconnect");

  const hit = await completedTwitchDuel("twbridged", true);
  console.log(
    "with bridge line: dev_chat:",
    JSON.stringify(hit.dev),
    "dueResults:",
    JSON.stringify(hit.due.map((d) => d.id)),
  );
  assert.equal(Number(hit.dev?.skip_through || 0), 0, "no dev_chat skip was set by a bridge line");
  assert.equal(hit.due.length, 1, "the real Twitch duel result is announced after reconnect");
});
