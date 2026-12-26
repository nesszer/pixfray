import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { terminalSafe } from "../scripts/lib/terminal-text.ts";

describe("terminalSafe", () => {
  test("shows a newline, carriage return and tab as visible escapes", () => {
    assert.equal(terminalSafe("a\nb\rc\td"), "a\\nb\\rc\\td");
  });

  test("shows other C0 controls, ESC and DEL as \\uXXXX", () => {
    assert.equal(terminalSafe("\u0000\u001b[2J\u007f"), "\\u0000\\u001b[2J\\u007f");
  });

  test("shows C1 controls, U+2028 and U+2029 as \\uXXXX", () => {
    assert.equal(terminalSafe("\u0085\u009b\u2028\u2029"), "\\u0085\\u009b\\u2028\\u2029");
  });

  test("shows bidi overrides and isolates as \\uXXXX", () => {
    assert.equal(terminalSafe("\u202a\u202e\u2066\u2069"), "\\u202a\\u202e\\u2066\\u2069");
  });

  test("leaves normal text unchanged", () => {
    const text = 'Tiếng Việt, 日本語, café, emoji 🎮 and a family 👨‍👩‍👧, "quotes" and !fight @name';
    assert.equal(terminalSafe(text), text);
  });
});
