import assert from "node:assert/strict";
import { test } from "node:test";
import { STARTED, boxVerdict } from "../scripts/lib/check-box.ts";

test("check:box passes on the check's own status once it started on the box", () => {
  for (const status of [0, 1, 2, 4, 125]) assert.equal(boxVerdict("4\n" + STARTED + "\nok\n", status), status);
  assert.equal(boxVerdict(STARTED + "\n", null), 1, "a killed run is a failure");
});

test("check:box runs the check here when it never started on the box", () => {
  for (const status of [null, 0, 2, 4, 125]) assert.equal(boxVerdict("box: could not start\n", status), "run here");
});
