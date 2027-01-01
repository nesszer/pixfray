// Repro: the local bridge (ingest) path skips BOT_TARGET_ACTIONS: a bridge viewer can !give dollars to the PixFray bot
// (the Twitch bot path refuses "The bot doesn't take dollars"). Run from REPO:
// node --import ./tests/register.ts --test .hunt-repro/admin-bot/ingest-bot-target.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { newBotRoom, DEV } from "./channel-room.ts";

test("ingest !give @pixfray obeys the bot-target rule like Twitch chat", async () => {
  const r = newBotRoom({ ...DEV, BOT_LOGIN: "pixfray" });
  await r.save("yt:alice", "alice");
  await r.save("u9", "pixfray"); // the bot account's saved fighter (needed for the target to resolve)
  await r.cfg({ giveMinDuels: 0, giveEnabled: true });
  r.sql("UPDATE profiles SET dollars = 100 WHERE user_id = 'yt:alice'");
  await r.devLive(true, "s1");
  const msg = {
    messageId: "ing-1",
    messageType: "notification",
    timestamp: Date.now(),
    subscription: { id: "ingest", status: "enabled" },
    event: {
      broadcaster_user_id: "owner1",
      broadcaster_user_login: "nesszerra",
      chatter_user_id: "yt:alice",
      chatter_user_login: "alice",
      chatter_user_name: "alice",
      message_id: "ing-1",
      message: { text: "!give @pixfray 5" },
    },
  };
  const out = await r.post("/ingest-chat", msg);
  assert.match(String(out.body?.reply), /doesn't take dollars/, "ingest give to the bot is refused");
  const rows = r.sql("SELECT username, dollars FROM profiles WHERE user_id IN ('yt:alice','u9') ORDER BY username");
  // Control: the same give through the Twitch bot path is refused by BOT_TARGET_ACTIONS.
  const r2 = newBotRoom({ ...DEV, BOT_LOGIN: "pixfray" });
  await r2.save("u1", "alice");
  await r2.save("u9", "pixfray");
  await r2.connectChat("sub-bot");
  await r2.cfg({ giveMinDuels: 0, giveEnabled: true });
  r2.sql("UPDATE profiles SET dollars = 100 WHERE user_id = 'u1'");
  await r2.devLive(true, "s1");
  const control = await r2.say("u1", "alice", "!give @pixfray 5");
  assert.match(String(control.reply), /doesn't take dollars/);
  assert.equal(rows.find((x) => x.username === "pixfray")?.dollars, 0, "bot received no dollars via ingest");
  assert.equal(rows.find((x) => x.username === "alice")?.dollars, 100, "the giver kept their dollars");
});
