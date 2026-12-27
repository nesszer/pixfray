// releaseCommand (server/chat-budget.ts): a command the room failed to handle gives back its chatter's count.
// Run with: node --import ./tests/register.ts --test tests/chat-budget-release.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { admitCommand, CHATTER_PER_MINUTE, releaseCommand } from "../server/chat-budget.ts";
import { ChannelRoom } from "../server/channel.ts";
import type { BotMessage } from "../server/room-shared.ts";
import { asEnv, fakeCtx } from "./fakes.ts";

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const msg: BotMessage = { event: { chatter_user_id: "1001", chatter_user_login: "alice" } };

test("releaseCommand gives back the chatter's minute count and its dedupe row", () => {
  const room = new ChannelRoom(fakeCtx(), asEnv({ INTERNAL_SECRET: "test-internal" }));
  for (let i = 0; i < CHATTER_PER_MINUTE; i++) assert.equal(admitCommand(room, msg, "c" + i, NOW, NOW), "");
  assert.equal(admitCommand(room, msg, "c20", NOW, NOW), "chatter_limit");
  releaseCommand(room, msg, "c19", NOW);
  assert.equal(admitCommand(room, msg, "c19", NOW, NOW), "", "the released id is claimed again within the freed count");
  assert.equal(admitCommand(room, msg, "c21", NOW, NOW), "chatter_limit", "the minute count is back at the limit");
});

test("releaseCommand also gives back the chatter's hour count", () => {
  const room = new ChannelRoom(fakeCtx(), asEnv({ INTERNAL_SECRET: "test-internal" }));
  for (let minute = 0; minute < 15; minute++) {
    const at = NOW + minute * MINUTE;
    for (let i = 0; i < CHATTER_PER_MINUTE; i++)
      assert.equal(admitCommand(room, msg, "h" + minute + "-" + i, at, at), "");
  }
  const later = NOW + 15 * MINUTE; // a new minute, so only the hour count still holds the chatter
  assert.equal(admitCommand(room, msg, "late", later, later), "chatter_limit");
  releaseCommand(room, msg, "h14-19", later);
  assert.equal(admitCommand(room, msg, "late", later, later), "", "the hour count was given back");
  assert.equal(admitCommand(room, msg, "late2", later, later), "chatter_limit", "the hour count is back at the limit");
});
