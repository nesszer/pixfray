// scripts/lib/box-browser.ts: when a box run that did not pass runs again in Chromium. A box that never started the job
// (exit 0 with no start line, NO BOX) is no fault of the browser, so it must not rerun there.
import assert from "node:assert/strict";
import test from "node:test";
import { fallsBack } from "../scripts/lib/box-browser.ts";
import { jobVerdict } from "../scripts/lib/test-box.ts";

test("a box that exits 0 without its start line is NO BOX and does not fall back", () => {
  assert.equal(jobVerdict("some output without the start marker\n", 0), "NO BOX");
  assert.equal(fallsBack(undefined, false, 0), false);
});

test("a started job that fails falls back, and one that passed or had a browser chosen does not", () => {
  assert.equal(jobVerdict("check:box: started\n", 1), "FAIL");
  assert.equal(fallsBack(undefined, false, 1), true);
  assert.equal(fallsBack(undefined, true, 0), false);
  assert.equal(fallsBack("chromium", false, 1), false);
});
