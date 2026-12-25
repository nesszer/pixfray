import assert from "node:assert/strict";
import test from "node:test";
import { parseChatLine } from "../src/dashboard/chat-line.ts";

const fighters = [
  { id: "ninja", label: "Ninja" },
  { id: "ninja-2", label: "Ninja Two" },
  { id: "knight", label: "Sir Knight" },
  { id: "bear" },
];

test("an empty or spaces-only line asks for nothing", () => {
  assert.deepEqual(parseChatLine("", fighters), { kind: "empty" });
  assert.deepEqual(parseChatLine("  \t ", fighters), { kind: "empty" });
});

test("I fight as picks by label, ignoring case and extra spaces", () => {
  assert.deepEqual(parseChatLine("  i   FIGHT as  sir  knight ", fighters), { kind: "pick", id: "knight" });
});

test("a name with spaces matches the whole label", () => {
  assert.deepEqual(parseChatLine("I fight as Ninja Two", fighters), { kind: "pick", id: "ninja-2" });
});

test("an exact label wins over a longer label that starts with it", () => {
  assert.deepEqual(parseChatLine("I fight as ninja", fighters), { kind: "pick", id: "ninja" });
});

test("a unique prefix picks, a prefix shared by two fighters is missing", () => {
  assert.deepEqual(parseChatLine("I fight as sir k", fighters), { kind: "pick", id: "knight" });
  assert.deepEqual(parseChatLine("I fight as nin", fighters), { kind: "missing", name: "nin" });
});

test("a fighter without a label matches by id", () => {
  assert.deepEqual(parseChatLine("I fight as bear", fighters), { kind: "pick", id: "bear" });
});

test("an unknown name is missing and keeps the typed text as it was", () => {
  assert.deepEqual(parseChatLine("I fight as <b>x</b>", fighters), { kind: "missing", name: "<b>x</b>" });
});

test("other text, and the bare phrase, are not a pick", () => {
  assert.deepEqual(parseChatLine("hello there", fighters), { kind: "other" });
  assert.deepEqual(parseChatLine("I fight as", fighters), { kind: "other" });
});

test("an owner-only fighter is left out of the list, so naming it is missing", () => {
  // pickable() drops owner-only sprites before parsing, so the parser only sees the list it is given
  assert.deepEqual(parseChatLine("I fight as Owner Sprite", fighters), { kind: "missing", name: "Owner Sprite" });
});
