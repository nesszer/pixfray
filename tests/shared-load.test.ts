// src/shared-load.ts: the tap worker's shared load. Concurrent taps wait on one start, a failure lets a later tap
// retry, and a CPU retry waits for a GPU start before starting again.
import test from "node:test";
import assert from "node:assert/strict";
import { sharedLoader } from "../src/shared-load.ts";

type Segmenter = { delegate: "GPU" | "CPU"; id: number };
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("shared load: taps during the first load share one start", async () => {
  let starts = 0,
    nextId = 0;
  const first = deferred<Segmenter>();
  const load = sharedLoader<Segmenter>(
    (cpu) => {
      starts++;
      return starts === 1 ? first.promise : Promise.resolve({ delegate: cpu ? "CPU" : "GPU", id: ++nextId });
    },
    (s) => s.delegate,
  );
  const a = load(),
    b = load();
  assert.equal(starts, 1, "the second tap waits instead of starting the runtime again");
  const value = { delegate: "GPU" as const, id: 1 };
  first.resolve(value);
  assert.equal(await a, value);
  assert.equal(await b, value);
  assert.equal(starts, 1);
});

test("shared load: a failed load clears so a later tap can retry", async () => {
  let starts = 0;
  const first = deferred<Segmenter>();
  const load = sharedLoader<Segmenter>(
    () => {
      starts++;
      return starts === 1 ? first.promise : Promise.resolve({ delegate: "CPU", id: starts });
    },
    (s) => s.delegate,
  );
  const a = load(),
    b = load();
  const error = new Error("model download: HTTP 503");
  first.reject(error);
  await assert.rejects(a, (e) => e === error);
  await assert.rejects(b, (e) => e === error);
  assert.equal(starts, 1, "a tap already waiting sees the same failure");
  assert.deepEqual(await load(), { delegate: "CPU", id: 2 });
  assert.equal(starts, 2, "a later tap retries");
});

test("shared load: a CPU retry after a GPU load starts on the CPU", async () => {
  const seen: boolean[] = [];
  let nextId = 0;
  const load = sharedLoader<Segmenter>(
    async (cpu) => {
      seen.push(cpu);
      return { delegate: cpu ? ("CPU" as const) : ("GPU" as const), id: ++nextId };
    },
    (s) => s.delegate,
  );
  assert.equal((await load()).delegate, "GPU");
  const cpu = await load(true);
  assert.equal(cpu.delegate, "CPU");
  assert.deepEqual(seen, [false, true]);
});

test("shared load: a CPU retry waits for a running GPU start, then opens on the CPU", async () => {
  const starts: boolean[] = [];
  const gpu = deferred<Segmenter>();
  const load = sharedLoader<Segmenter>(
    (cpu) => {
      starts.push(cpu);
      return starts.length === 1 ? gpu.promise : Promise.resolve({ delegate: "CPU", id: 2 });
    },
    (s) => s.delegate,
  );
  const first = load(),
    retry = load(true);
  assert.deepEqual(starts, [false]);
  gpu.resolve({ delegate: "GPU", id: 1 });
  assert.equal((await first).delegate, "GPU");
  assert.deepEqual(await retry, { delegate: "CPU", id: 2 });
  assert.deepEqual(starts, [false, true]);
});
