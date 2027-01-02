// Shared HTTP helpers: fromBase64 keeps the atob result/error while using native decoding when the runtime has it.
// Run with: node --import ./tests/register.ts --test tests/http.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { fromBase64 } from "../server/http.ts";
import { validateSprite } from "../server/sprites.ts";
import { makePng, b64 } from "./upload-helpers.ts";

const bytes = new TextEncoder().encode("hello pixfray bytes");
const encoded = b64(bytes);

test("fromBase64: roundtrip, whitespace and unpadded input decode the same bytes", () => {
  assert.deepEqual(fromBase64(encoded), bytes);
  assert.deepEqual(fromBase64("aGVs bG8=\n"), new TextEncoder().encode("hello"));
  assert.deepEqual(fromBase64("aGVsbG8"), new TextEncoder().encode("hello"));
});

test("fromBase64: invalid base64 and data: prefixes throw the same atob error", () => {
  for (const bad of ["***", "a", "data:image/png;base64,aGVsbG8="]) {
    assert.throws(
      () => fromBase64(bad),
      (e: unknown) => e instanceof DOMException && e.name === "InvalidCharacterError",
      bad,
    );
  }
});

test("fromBase64: without Uint8Array.fromBase64 the atob fallback gives the same result and error", () => {
  const key = "fromBase64";
  const desc = Object.getOwnPropertyDescriptor(Uint8Array, key);
  // Runtimes without native fromBase64 (Node 22.18) already run the fallback; only remove/restore when present.
  if (desc) assert.ok(Reflect.deleteProperty(Uint8Array, key));
  try {
    assert.equal(typeof Reflect.get(Uint8Array, key), "undefined");
    assert.deepEqual(fromBase64(encoded), bytes);
    assert.deepEqual(fromBase64("aGVs bG8="), new TextEncoder().encode("hello"));
    assert.throws(
      () => fromBase64("***"),
      (e: unknown) => e instanceof DOMException && e.name === "InvalidCharacterError",
    );
  } finally {
    if (desc) Object.defineProperty(Uint8Array, key, desc);
  }
});

test("sprite call site still accepts a data:image/png;base64 prefix", () => {
  const sprite = validateSprite({ label: "Knight", image: "data:image/png;base64," + b64(makePng(64, 96)) });
  assert.ok(sprite.bytes);
});
