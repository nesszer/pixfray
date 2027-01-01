// On-demand !drop: a moderator may open at most MOD_DROPS_PER_DAY drops per channel per UTC day; the broadcaster is
// not limited, and automatic drops do not count against the cap.
import test from "node:test";
import assert from "node:assert/strict";
import { MOD_DROPS_PER_DAY } from "../server/loot.ts";
import { openLootDrop } from "../server/room-bot.ts";
import { shortWaits } from "./short-waits.ts";
import { botRoom, fakeTwitch, LOOT, lootOpenAt } from "./channel-room.ts";

shortWaits();

async function closeWindow(r: ReturnType<typeof botRoom> extends Promise<infer T> ? T : never) {
  if (lootOpenAt(r)) {
    r.sql("UPDATE loot_drop SET closes_at = ? WHERE id = 1", Date.now() - 1000);
    await r.alarm();
  }
}

test("loot: a mod's on-demand !drop is capped per day; the broadcaster and automatic drops are not", async (t) => {
  const tw = fakeTwitch(t);
  const r = await botRoom({ ...tw.env, ...LOOT }, "alice");
  await r.save("u2", "modmia");
  await r.devLive(true);
  for (let i = 0; i < MOD_DROPS_PER_DAY; i++) {
    await closeWindow(r);
    r.botReplies = [];
    const open = await r.line("u2", "modmia", "!drop", { mod: true });
    assert.equal(open, "", "mod drop " + i + " opened");
  }
  await closeWindow(r);
  r.botReplies = [];
  const count = () =>
    Number(r.sql("SELECT n FROM loot_manual WHERE day = ?", Math.floor(Date.now() / 86400000))[0]?.n ?? 0);
  assert.equal(count(), MOD_DROPS_PER_DAY, "the mod's 10 drops were counted");
  const refused = await r.line("u2", "modmia", "!drop", { mod: true });
  assert.match(refused, /Mods can open 10 loot drops a day/, "the 11th mod drop is refused");
  assert.equal(count(), MOD_DROPS_PER_DAY, "a refused drop is not counted");
  // The broadcaster is not capped, and their drop does not count against the mod cap.
  const byBroadcaster = await r.line("owner1", "nesszerra", "!drop");
  assert.equal(byBroadcaster, "", "the broadcaster can still open a drop");
  assert.equal(count(), MOD_DROPS_PER_DAY, "the broadcaster's drop is not counted");
  await closeWindow(r);
  // An automatic drop is not counted against the mod cap.
  assert.equal(await openLootDrop(r, "nesszerra", Date.now()), "", "an automatic drop still opens");
  assert.equal(count(), MOD_DROPS_PER_DAY, "an automatic drop is not counted");
});
