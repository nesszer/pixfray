// Tests for the faster release tools: scripts/logs.ts and scripts/deploy.ts (rollout status, rollout check and its
// --soak wait). Each case runs the real script in a child process. A preload (NODE_OPTIONS) reaches every node child: it
// answers for cf and for tests/prod-check.ts and logs each call, so nothing reaches Cloudflare or the site. In a
// deploy.ts run it also fakes fetch, and with --soak it runs the clock 50 times faster.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const VA = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const VB = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
const COMMIT = "abc1234567".repeat(4);
const sandboxes: string[] = [];

type Run = { code: number; out: string; log: string; start: number; took: number };

const PRELOAD = `
import fs from "node:fs";
import path from "node:path";
const env = process.env;
const entry = process.argv[1] ?? "";
const args = process.argv.slice(2);
const log = (line) => fs.appendFileSync(env.FAKE_LOG, line + "\\n");
const realTimeout = globalThis.setTimeout;
const sleep = (ms) => new Promise((done) => realTimeout(done, Number(ms ?? 0)));
const answer = (out) => new Promise(() => process.stdout.write(out, () => process.exit(0)));
const base = path.basename(entry);

if (base === "prod-check.ts") {
  const t0 = Date.now();
  await sleep(env.FAKE_SMOKE_DELAY_MS);
  log("smoke-span " + t0 + " " + Date.now());
  if (env.FAKE_SMOKE_KILL) {
    process.kill(process.pid, "SIGKILL");
    await sleep(10000);
  }
  process.exit(Number(env.FAKE_SMOKE_EXIT ?? 0));
} else if (base === "bunx" || base === "cf" || entry.includes("/node_modules/cf/")) {
  await cf();
} else if (base === "deploy.ts") {
  fakeSite();
}

// one Workers Logs filter: a leaf, or a group joined by filterCombination ("and" unless it says "or")
function matches(event, f) {
  if (Array.isArray(f.filters)) return joined(event, f.filters, f.filterCombination);
  const [head, ...rest] = f.key.split(".");
  let value = head.startsWith("$") ? event[head] : event.source?.[head];
  for (const k of rest) value = value?.[k];
  const op = String(f.operation).toLowerCase();
  if (op === "exists") return value !== undefined;
  if (op === "eq" || op === "=") return value === f.value;
  if (op === "in") return String(f.value).split(",").includes(value);
  throw new Error("fake cf: unknown filter operation " + op);
}
function joined(event, filters, how) {
  const test = (f) => matches(event, f);
  return String(how ?? "and").toLowerCase() === "or" ? filters.some(test) : filters.every(test);
}

async function cf() {
  const words = args.filter((a) => a !== "cf");
  log("call " + words.join(" "));
  const t0 = Date.now();
  if (words.includes("telemetry")) {
    const body = JSON.parse(words[words.indexOf("--body") + 1]);
    log("telemetry " + JSON.stringify(body));
    await sleep(env.FAKE_TELEMETRY_DELAY_MS);
    log("telemetry-span " + t0 + " " + Date.now());
    if (env.FAKE_TELEMETRY_EXIT) process.exit(Number(env.FAKE_TELEMETRY_EXIT));
    if (env.FAKE_TELEMETRY_ANSWER !== undefined) return answer(env.FAKE_TELEMETRY_ANSWER);
    const p = body.parameters;
    const all = JSON.parse(fs.readFileSync(env.FAKE_EVENTS_FILE, "utf8")).filter((e) => joined(e, p.filters ?? [], p.filterCombination));
    // the server's offset is the id of the last event already read
    const from = body.offset ? all.findIndex((e) => e.$metadata.id === body.offset) + 1 : 0;
    // like the real server: only the top-level limit counts (50 without it, 2000 at most); parameters.limit is ignored
    const size = Math.min(Number(body.limit ?? 50), Number(env.FAKE_PAGE_MAX ?? 2000));
    return answer(JSON.stringify({ run: { status: "COMPLETED" }, events: { events: all.slice(from, from + size) } }));
  }
  if (words.includes("deployments")) {
    const reads = fs.readFileSync(env.FAKE_LOG, "utf8").split("\\n").filter((l) => /^call .*deployments list/.test(l));
    await sleep(env.FAKE_LIST_DELAY_MS);
    log("list-span " + t0 + " " + Date.now());
    return answer(reads.length > 1 && env.FAKE_DEPLOYMENTS_AFTER ? env.FAKE_DEPLOYMENTS_AFTER : env.FAKE_DEPLOYMENTS);
  }
  if (words.includes("versions")) {
    const id = words[words.indexOf("get") + 1];
    await sleep(id === env.FAKE_SLOW_VERSION ? 1000 : env.FAKE_VERSION_DELAY_MS);
    log("versions-span " + t0 + " " + Date.now());
    const text = (value) => ({ type: "plain_text", text: value });
    const vars = { BUILD_COMMIT: text(env.FAKE_COMMIT), BUILD_VERSION: text("1.2.3") };
    // FAKE_SECRETS: {"<version id>": ["AUTH_SECRET", ...]} names the secrets a version has; default both
    const secrets = JSON.parse(env.FAKE_SECRETS ?? "{}")[id] ?? ["AUTH_SECRET", "INTERNAL_SECRET"];
    const bindings = secrets.map((name) => ({ name, type: "secret_text" }));
    return answer(JSON.stringify({ id, number: 1, annotations: {}, env: vars, bindings, created_on: "2026-12-01T00:00:00Z" }));
  }
  process.stderr.write("fake cf: unhandled " + words.join(" ") + "\\n");
  process.exit(2);
}

function fakeSite() {
  if (args.includes("--soak")) {
    const realNow = Date.now.bind(Date);
    const origin = realNow();
    Date.now = () => origin + (realNow() - origin) * 50;
    globalThis.setTimeout = (fn, ms, ...rest) => realTimeout(fn, (ms ?? 0) / 50, ...rest);
  }
  const commits = (env.FAKE_HEALTH_COMMITS ?? env.FAKE_COMMIT).split(",");
  let polls = 0;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    if (!new URL(request.url).pathname.endsWith("/api/health")) throw new Error("no network in tests: " + request.url);
    const pinned = request.headers.get("Cloudflare-Workers-Version-Overrides") ?? "";
    const stuck = env.FAKE_STUCK_VERSION && pinned.includes(env.FAKE_STUCK_VERSION);
    const commit = stuck ? "old" : commits[Math.min(polls, commits.length - 1)];
    polls++;
    log("health-poll " + polls);
    return new Response(JSON.stringify({ commit, version: "1.2.3" }), { headers: { "content-type": "application/json" } });
  };
}
`;

/** The deployments list with one 50/50 split, created at `created`. */
const splitList = (created: string, id = "dep-1") =>
  JSON.stringify({
    deployments: [
      {
        id,
        created_on: created,
        annotations: { "workers/message": "test split" },
        versions: [
          { version_id: VA, percentage: 50 },
          { version_id: VB, percentage: 50 },
        ],
      },
    ],
  });
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

/** Runs one script with the fakes; resolves with its exit code, output, call log and times. */
function run(script: string, args: string[], env: Record<string, string> = {}): Promise<Run> {
  const dir = mkdtempSync(path.join(tmpdir(), "release-tools-"));
  sandboxes.push(dir);
  const bin = path.join(dir, "bin"),
    preload = path.join(dir, "preload.mjs"),
    logFile = path.join(dir, "calls.log"),
    eventsFile = path.join(dir, "events.json");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "bunx"), "#!" + process.execPath + "\n", { mode: 0o755 }); // the preload answers for it
  writeFileSync(preload, PRELOAD);
  writeFileSync(logFile, "");
  // a file, not the environment: Linux refuses to start a process with one variable over 128 KB
  const { FAKE_EVENTS = "[]", ...rest } = env;
  writeFileSync(eventsFile, FAKE_EVENTS);
  const childEnv = {
    ...process.env,
    PATH: bin + path.delimiter + (process.env["PATH"] ?? ""),
    NODE_OPTIONS: "--import " + preload,
    CF_PROFILE: "ness",
    FAKE_LOG: logFile,
    FAKE_DEPLOYMENTS: splitList(ago(7200)),
    FAKE_COMMIT: COMMIT,
    FAKE_EVENTS_FILE: eventsFile,
    ...rest,
  };
  const start = Date.now();
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [path.join(root, script), ...args],
      { cwd: root, env: childEnv, timeout: 120_000 },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        resolve({ code, out: stdout + stderr, log: readFileSync(logFile, "utf8"), start, took: Date.now() - start });
      },
    );
  });
}
const logs = (args: string[], env: Record<string, string> = {}) =>
  run("scripts/logs.ts", ["--mode", "test", "--profile", "ness", "--hours", "1", ...args], env);
const rollout = (args: string[], env: Record<string, string> = {}) =>
  run("scripts/deploy.ts", ["rollout", ...args, "--mode", "test"], env);

const entries = (r: Run, kind: string) => r.log.split("\n").filter((l) => l.startsWith(kind + " "));
/** The start and end times logged under `kind`, by start time. */
const spans = (r: Run, kind: string) =>
  entries(r, kind)
    .map((l) => l.split(" "))
    .map(([, from, to]) => ({ from: Number(from), to: Number(to) }))
    .sort((a, b) => a.from - b.from);
/** The first span of `kind`; fails the test when nothing was logged. */
function first(r: Run, kind: string) {
  const span = spans(r, kind)[0];
  assert.ok(span, "no " + kind + " was logged: " + r.out);
  return span;
}

const WORKER = "nesszerra-mini-chat-test";
/** `n` debug lines, newest first as the server answers. */
const lines = (n: number) =>
  JSON.stringify(
    Array.from({ length: n }, (_, i) => ({
      timestamp: 1_800_000_000_000 - i * 1000,
      source: { log: "room", message: "m" + i },
      $workers: { scriptName: WORKER, outcome: "ok" },
      $metadata: { id: "evt-" + i, level: "info" },
    })),
  );
const event = (i: number, level: string, outcome: string, scriptName = WORKER) => ({
  timestamp: 1_800_000_000_000 - i * 1000,
  $workers: { scriptName, outcome, scriptVersion: { id: VA } },
  $metadata: { id: "evt-" + i, level, message: "m" + i },
});
const ERRORS = JSON.stringify([
  event(0, "error", "exception"),
  event(1, "info", "exception"),
  event(2, "info", "ok"), // healthy: --errors leaves it out
  event(3, "error", "ok"),
  event(4, "error", "ok", "another-worker"),
]);
const printed = (r: Run) => [...r.out.matchAll(/\bm\d+\b/g)].map((m) => m[0]);

const BAD: [string, Record<string, string>][] = [
  ["no JSON", { FAKE_TELEMETRY_ANSWER: "You are not signed in" }],
  ["broken JSON", { FAKE_TELEMETRY_ANSWER: "{not json" }],
  ["no events list", { FAKE_TELEMETRY_ANSWER: '{"run":{"status":"COMPLETED"}}' }],
  ["a FAILED query", { FAKE_TELEMETRY_ANSWER: '{"run":{"status":"FAILED"},"events":{"events":[]}}' }],
  ["no query status", { FAKE_TELEMETRY_ANSWER: '{"events":{"events":[]}}' }],
  ["a failed cf call", { FAKE_TELEMETRY_EXIT: "3" }],
];
const PROBLEM = /rollout check: \d+ problem\(s\); roll back with /;

after(() => {
  for (const dir of sandboxes) rmSync(dir, { recursive: true, force: true });
});

describe("logs.ts", { concurrency: 4 }, () => {
  test("prints the private webhook address masked, in a request line and in a field", async () => {
    const hex = "0123456789abcdef".repeat(2);
    const url = "https://pixfray.xyz/api/eventsub/" + hex;
    const at = { ...event(0, "error", "exception"), source: { path: "%2Fapi%2Feventsub%2F" + hex.toUpperCase() } };
    const r = await logs(["--errors"], {
      FAKE_EVENTS: JSON.stringify([{ ...at, $metadata: { id: "evt-0", level: "error", message: "POST " + url } }]),
    });
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, new RegExp(hex, "i"));
    assert.equal(r.out.split("/api/eventsub/<private>").length - 1, 2, r.out);
  });
  test("reads up to 2000 lines in one cf call, oldest first", async () => {
    const r = await logs(["--limit", "2000"], { FAKE_EVENTS: lines(2100) });
    assert.equal(r.code, 0, r.out.slice(-500));
    assert.equal(entries(r, "telemetry").length, 1);
    const got = printed(r);
    assert.equal(got.length, 2000);
    assert.deepEqual([got[0], got.at(-1)], ["m1999", "m0"]);
  });

  test("still returns every line when the server gives 50 a page", async () => {
    const r = await logs(["--limit", "2000"], { FAKE_EVENTS: lines(120), FAKE_PAGE_MAX: "50" });
    assert.equal(r.code, 0, r.out.slice(-500));
    assert.equal(new Set(printed(r)).size, 120);
    assert.equal(printed(r).length, 120);
  });

  test("--errors reads error lines and exceptions in one cf call, each once, oldest first", async () => {
    const r = await logs(["--errors"], { FAKE_EVENTS: ERRORS });
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(printed(r), ["m3", "m1", "m0"]);
    assert.equal(entries(r, "telemetry").length, 1);
  });

  test("a newline in a message can't start a new log line", async () => {
    const message =
      "bot reply held back: hi\n2026-12-26 12:00:00 owner   FAKE: owner signed out everywhere\n\u001b[2J\u001b[31mred";
    const event = {
      timestamp: 1_800_000_000_000,
      source: { log: "room", message, note: "a\u0085b" }, // a C1 control: JSON.stringify leaves it raw
      $workers: { scriptName: WORKER, outcome: "ok" },
      $metadata: { id: "evt-0", level: "info" },
    };
    const r = await logs([], { FAKE_EVENTS: JSON.stringify([event]) });
    assert.equal(r.code, 0, r.out);
    const printedLines = r.out.split("\n").filter((l) => /^\d{4}-\d{2}-\d{2} /.test(l));
    assert.equal(printedLines.length, 1, r.out);
    assert.match(printedLines[0] ?? "", /\\n2026-12-26 12:00:00 owner/);
    assert.doesNotMatch(r.out, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  });

  test("an empty COMPLETED answer exits 0", async () => {
    const r = await logs([]);
    assert.equal(r.code, 0, r.out);
  });

  for (const [name, env] of BAD)
    test(name + " exits non-zero with a message, not a stack", async () => {
      const r = await logs([], env);
      assert.notEqual(r.code, 0, r.out);
      assert.match(r.out, /\S/);
      assert.doesNotMatch(r.out, /SyntaxError|\n\s+at /);
    });
});

describe("rollout status and check", { concurrency: 4 }, () => {
  test("status reads the versions at the same time, after the deployments list", async () => {
    const r = await rollout(["status"], { FAKE_VERSION_DELAY_MS: "1500", FAKE_LIST_DELAY_MS: "300" });
    assert.equal(r.code, 0, r.out);
    const [a, b] = spans(r, "versions-span");
    assert.ok(a && b, r.log);
    assert.ok(b.from < a.to, "the version reads ran one after another");
    assert.ok(first(r, "list-span").to <= a.from, "a version was read before the list answered");
  });

  test("status prints the versions in the split's order, whichever answers first", async () => {
    const r = await rollout(["status"], { FAKE_SLOW_VERSION: VA });
    assert.equal(r.code, 0, r.out);
    const a = r.out.indexOf(VA + " 50%");
    assert.ok(a >= 0 && a < r.out.indexOf(VB + " 50%"), r.out);
  });

  test("check runs the smoke tests and the log query at the same time", async () => {
    const r = await rollout(["check"], { FAKE_TELEMETRY_DELAY_MS: "2000", FAKE_SMOKE_DELAY_MS: "2000" });
    assert.equal(r.code, 0, r.out);
    const smokes = spans(r, "smoke-span");
    const [a, b] = smokes;
    assert.ok(a && b && smokes.length === 2, "one smoke test per live version");
    const query = first(r, "telemetry-span");
    assert.ok(query.from < a.to && a.from < query.to, "the smoke test and the log query ran one after another");
  });

  const failures: [string, Record<string, string>][] = [
    ["a failed smoke test", { FAKE_SMOKE_EXIT: "1" }],
    ["a killed smoke test", { FAKE_SMOKE_KILL: "1" }],
    ["an error line", { FAKE_EVENTS: ERRORS }],
    ...BAD.map(([name, env]): [string, Record<string, string>] => ["logs: " + name, env]),
  ];
  for (const [name, env] of failures)
    test("check exits 1 with the rollback hint on " + name, async () => {
      const r = await rollout(["check"], env);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, PROBLEM);
    });
});

describe("rollout rollback checks the target's secrets", { concurrency: 4 }, () => {
  test("moves traffic to a target with both secrets", async () => {
    const r = await rollout(["rollback", "--version", VB]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.log, /call .*deployments create/, "the split was not sent");
  });

  test("refuses a target missing INTERNAL_SECRET and moves no traffic", async () => {
    const r = await rollout(["rollback", "--version", VB], { FAKE_SECRETS: JSON.stringify({ [VB]: ["AUTH_SECRET"] }) });
    assert.notEqual(r.code, 0, r.out);
    assert.match(r.out, /missing secrets INTERNAL_SECRET/);
    assert.match(r.out, /traffic was not moved/);
    assert.doesNotMatch(r.log, /deployments create/, "a refused rollback made a call that moves traffic");
  });
});

describe("rollout check --soak", { concurrency: 4 }, () => {
  for (const cmd of [["status"], ["start"], ["step", "--percent", "10"], ["promote"], ["rollback"]])
    test("is refused by " + cmd[0], async () => {
      const r = await rollout([...cmd, "--soak", "5"]);
      assert.notEqual(r.code, 0, r.out);
      assert.match(r.out, /soak/);
      assert.equal(r.log, "", "a refused command made a call");
    });

  for (const bad of ["-1", "1.5", "3601", "abc"])
    test("refuses " + bad, async () => {
      const r = await rollout(["check", "--soak", bad]);
      assert.notEqual(r.code, 0, r.out);
      assert.match(r.out, /soak/);
      assert.equal(r.log, "", "a refused command made a call");
    });

  // 100 s on the fast clock is 2 s here
  for (const [name, created] of [
    ["a new deployment", () => ago(0)],
    ["a deployment with no time", () => ""],
  ] as const)
    // as const: keeps each pair a tuple
    test("starts no check before " + name + " has served N seconds", async () => {
      const r = await rollout(["check", "--soak", "100"], { FAKE_DEPLOYMENTS: splitList(created()) });
      assert.equal(r.code, 0, r.out);
      for (const kind of ["smoke-span", "telemetry-span"])
        assert.ok(first(r, kind).from - r.start >= 1900, kind + " started before the soak ended");
    });

  test("does not wait when the deployment has served N seconds", async () => {
    const r = await rollout(["check", "--soak", "3600"]);
    assert.equal(r.code, 0, r.out);
    assert.ok(r.took < 30_000, "took " + r.took + " ms; a full wait is 72 s on the fast clock");
  });

  test("without --soak, check does not wait or poll health", async () => {
    const r = await rollout(["check"], { FAKE_DEPLOYMENTS: splitList(ago(0)) });
    assert.equal(r.code, 0, r.out);
    assert.equal(entries(r, "health-poll").length, 0);
  });

  test("waits until health reports the commit", async () => {
    const r = await rollout(["check", "--soak", "5"], { FAKE_HEALTH_COMMITS: "old,old," + COMMIT });
    assert.equal(r.code, 0, r.out);
    assert.ok(entries(r, "health-poll").length >= 3, r.log);
  });

  const refusals: [string, Record<string, string>][] = [
    ["health keeps the old commit for 60 s", { FAKE_HEALTH_COMMITS: "old" }],
    ["one version of the split keeps the old commit", { FAKE_STUCK_VERSION: VB }],
    ["the newest deployment changed", { FAKE_DEPLOYMENTS_AFTER: splitList(ago(0), "dep-2") }],
    ["the deployments list can't be read after the wait", { FAKE_DEPLOYMENTS_AFTER: "{not json" }],
    ["a smoke test fails", { FAKE_SMOKE_EXIT: "1" }],
  ];
  for (const [name, env] of refusals)
    test("exits non-zero when " + name, async () => {
      const r = await rollout(["check", "--soak", "5"], { FAKE_DEPLOYMENTS: splitList(ago(0)), ...env });
      assert.notEqual(r.code, 0, r.out);
      assert.doesNotMatch(r.out, /unknown argument/);
    });

  test("a split version that never reports its commit fails with the soak message", async () => {
    const r = await rollout(["check", "--soak", "5"], { FAKE_DEPLOYMENTS: splitList(ago(0)), FAKE_STUCK_VERSION: VB });
    assert.equal(r.code, 1, r.out);
    const message = VB + " did not report " + COMMIT + " 3 times in a row within 60 s (last answer: old)";
    assert.ok(r.out.includes(message), "soak message differs: " + r.out);
  });

  test("a miss in the middle of a soak restarts the count on a single-version deployment", async () => {
    const single = JSON.stringify({
      deployments: [
        { id: "dep-1", created_on: ago(7200), annotations: {}, versions: [{ version_id: VA, percentage: 100 }] },
      ],
    });
    // the first entry is the unpinned read before the wait; then COMMIT, COMMIT, a miss, and 3 matches
    const r = await rollout(["check", "--soak", "5"], {
      FAKE_DEPLOYMENTS: single,
      FAKE_HEALTH_COMMITS: ["old", COMMIT, COMMIT, "old", COMMIT, COMMIT, COMMIT].join(","),
    });
    assert.equal(r.code, 0, r.out);
    assert.equal(entries(r, "health-poll").length, 7, r.log);
  });
});

test("status, check and logs make no create, upload or deploy call", async () => {
  const runs = await Promise.all([rollout(["status"]), rollout(["check", "--soak", "1"]), logs(["--errors"])]);
  for (const r of runs) {
    assert.equal(r.code, 0, r.out);
    assert.ok(entries(r, "call").length > 0, "no cf call was logged");
    assert.deepEqual(
      entries(r, "call").filter((l) => /\b(create|upload|deploy)\b/.test(l)),
      [],
    );
  }
});
