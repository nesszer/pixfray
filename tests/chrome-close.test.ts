import assert from "node:assert/strict";
import { test } from "node:test";
import { askToClose } from "./chrome.ts";

const LIMIT = { timeout: 5000 };

function never<T = unknown>() {
  return new Promise<T>(() => {});
}

function delay(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

test("a Chrome that exits without answering closes without an error", LIMIT, async () => {
  const exited = delay(20);
  await askToClose(() => never(), exited);
});

test("a Chrome that answers closes once, and waits for no exit", LIMIT, async () => {
  let asked = 0;
  await askToClose(() => {
    asked += 1;
    return Promise.resolve("ok");
  }, never());
  assert.equal(asked, 1);
});

test("a refused close request does not throw", LIMIT, async () => {
  await askToClose(() => Promise.reject(new Error("refused")), never());
});

test("with no answer and no exit, the close keeps waiting until Chrome exits", LIMIT, async () => {
  let resolveExit: () => void = () => {};
  const exited = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });
  let done = false;
  const closing = askToClose(() => never(), exited).then(() => {
    done = true;
  });
  await Promise.race([closing, delay(50)]);
  assert.equal(done, false, "it must still be waiting after 50 ms");
  resolveExit();
  await closing;
  assert.equal(done, true);
});
