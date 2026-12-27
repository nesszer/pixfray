import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { cachedModel } from "../scripts/lib/model-file.ts";

const GOOD = new TextEncoder().encode("fake model bytes");
const GOOD_SHA = createHash("sha256").update(GOOD).digest("hex");

// Replaces fetch with a stub that answers every request with the given body and status and records each URL.
function stubFetch(body: Uint8Array, status = 200) {
  const urls: string[] = [];
  const stub = async (url: string | URL) => {
    urls.push(String(url));
    return new Response(body, { status });
  };
  // The stub answers only the calls cachedModel makes, so it is cast to fetch's full type.
  globalThis.fetch = stub as unknown as typeof fetch;
  return urls;
}

function scratch() {
  const dir = mkdtempSync(path.join(tmpdir(), "cached-model-"));
  return { file: path.join(dir, "model.task"), dir };
}

test("cachedModel downloads a model with the right size and SHA-256 and keeps it", async () => {
  const realFetch = globalThis.fetch;
  const { file, dir } = scratch();
  try {
    const urls = stubFetch(GOOD);
    const bytes = await cachedModel({ url: "https://example.test/m.task", bytes: GOOD.length, sha256: GOOD_SHA, file });
    assert.deepEqual(new Uint8Array(bytes), GOOD);
    assert.deepEqual(urls, ["https://example.test/m.task"]);
    assert.deepEqual(new Uint8Array(readFileSync(file)), GOOD);
  } finally {
    globalThis.fetch = realFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cachedModel refuses a download whose SHA-256 is wrong and leaves the file for inspection", async () => {
  const realFetch = globalThis.fetch;
  const { file, dir } = scratch();
  try {
    stubFetch(GOOD);
    const wrongSha = createHash("sha256").update("other bytes").digest("hex");
    await assert.rejects(
      cachedModel({ url: "https://example.test/m.task", bytes: GOOD.length, sha256: wrongSha, file }),
      (err: Error) => {
        assert.match(err.message, /sha256 [0-9a-f]{64}; delete it to download again/);
        assert.ok(err.message.includes(file));
        return true;
      },
    );
    assert.equal(existsSync(file), true);
  } finally {
    globalThis.fetch = realFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cachedModel uses a cached file without downloading", async () => {
  const realFetch = globalThis.fetch;
  const { file, dir } = scratch();
  try {
    writeFileSync(file, GOOD);
    const urls = stubFetch(new Uint8Array(0), 500);
    const bytes = await cachedModel({ url: "https://example.test/m.task", bytes: GOOD.length, sha256: GOOD_SHA, file });
    assert.deepEqual(new Uint8Array(bytes), GOOD);
    assert.deepEqual(urls, []);
  } finally {
    globalThis.fetch = realFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cachedModel reports an HTTP error from the download and writes nothing", async () => {
  const realFetch = globalThis.fetch;
  const { file, dir } = scratch();
  try {
    stubFetch(new Uint8Array(0), 404);
    await assert.rejects(
      cachedModel({ url: "https://example.test/m.task", bytes: GOOD.length, sha256: GOOD_SHA, file }),
      /model download: HTTP 404/,
    );
    assert.equal(existsSync(file), false);
  } finally {
    globalThis.fetch = realFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});
