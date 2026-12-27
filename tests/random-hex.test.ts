// The hex ids the server makes (server/room-shared.ts randomHex, server/digest.ts hex): a stored id reads back the same
// and a new one keeps the 48-digit lowercase form it had before.
// Run with: node --import ./tests/register.ts --test tests/random-hex.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { hex } from "../server/digest.ts";
import { randomHex } from "../server/room-shared.ts";

// The body randomHex had before it called hex: the reference the new one must match byte for byte.
const oldHex = (bytes: Uint8Array): string => Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");

test("hex writes the same digits as the old randomHex body, for any 24 bytes", () => {
  for (let i = 0; i < 200; i += 1) {
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    assert.equal(hex(bytes), oldHex(bytes));
  }
  assert.equal(hex(new Uint8Array([0, 1, 15, 16, 171, 255])), "00010f10abff");
});

test("randomHex keeps its 48-digit lowercase hex form and stays random", () => {
  const ids = Array.from({ length: 50 }, () => randomHex());
  for (const id of ids) assert.match(id, /^[0-9a-f]{48}$/);
  assert.equal(new Set(ids).size, ids.length);
});
