// The Stream setup tab's pure text: the test chat's replies, the duel signal, the pick lines and the picture's URL.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isDuelDone, parseTestChat, pickLine, sampleSrc, sayLine } from "../src/admin/chat-lines.ts";

test("bot lines: the PixFray name takes the bot tone, other lines stay plain", () => {
  assert.deepEqual(sayLine("PixFray: Duel sounds are on."), {
    who: "PixFray",
    text: "Duel sounds are on.",
    tone: "bot",
  });
  assert.deepEqual(sayLine("Plain line"), { who: "", text: "Plain line" });
});

test("test chat: the duel command starts a duel, in any case and with spaces around it", () => {
  assert.deepEqual(parseTestChat("!fight @Mochi", false), { action: "duel" });
  assert.deepEqual(parseTestChat("  !FIGHT @mochi ", false), { action: "duel" });
});

test("test chat: other text gets the command hint as a reply", () => {
  assert.deepEqual(parseTestChat("hello", false), {
    action: "reply",
    text: "PixFray: Type !fight @Mochi to try a duel.",
  });
});

test("test chat: an empty message and a send during a duel get their hints", () => {
  assert.deepEqual(parseTestChat("   ", false), { action: "hint", text: "Type a message first." });
  assert.deepEqual(parseTestChat("!fight @Mochi", true), { action: "hint", text: "Wait for the duel to end." });
  assert.deepEqual(parseTestChat("", true), { action: "hint", text: "Wait for the duel to end." });
});

test("duel signal: only the picture's demoDuelDone switch counts", () => {
  assert.equal(isDuelDone({ demoDuelDone: true }), true);
  assert.equal(isDuelDone({ demoDuelDone: false }), false);
  assert.equal(isDuelDone({ demoDuelDone: "yes" }), false);
  assert.equal(isDuelDone({ demoPaused: true }), false);
  assert.equal(isDuelDone(null), false);
  assert.equal(isDuelDone("demoDuelDone"), false);
});

test("pick lines: each saved value says what changed", () => {
  assert.equal(pickLine("pick-sound", "on"), "PixFray: Duel sounds are on.");
  assert.equal(pickLine("pick-sound", "off"), "PixFray: Duel sounds are off.");
  assert.equal(pickLine("pick-size", "48"), "PixFray: Characters are small.");
  assert.equal(pickLine("pick-size", "64"), "PixFray: Characters are medium.");
  assert.equal(pickLine("pick-size", "96"), "PixFray: Characters are large.");
  assert.equal(pickLine("pick-reply", "full"), "PixFray: Bot replies are detailed.");
  assert.equal(pickLine("pick-reply", "short"), "PixFray: Bot replies are compact.");
  assert.equal(pickLine("pick-loot", "chill"), "PixFray: The bot posts loot every 30 minutes.");
  assert.equal(pickLine("pick-loot", "lively"), "PixFray: The bot posts loot every 15 minutes, with a !fray reminder.");
});

test("pick lines: unknown names and values have no line", () => {
  assert.equal(pickLine("pick-size", "72"), undefined);
  assert.equal(pickLine("pick-loot", "off"), undefined);
  assert.equal(pickLine("pick-other", "on"), undefined);
});

test("sample picture: the demo overlay for the channel, six fighters, at the picked size", () => {
  assert.equal(sampleSrc("mochi", "64"), "/overlay.html?channel=mochi&arena=1&demo=1&size=64&cap=6");
});
