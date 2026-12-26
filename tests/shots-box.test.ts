// scripts/shots-box.ts: takes page screenshots on a cloud box, in parallel, and brings the PNG files back to the Mac.
// The tests put a fake "box" on PATH and check what it is asked, what it prints and what the script writes.
// Run with: node --test tests/shots-box.test.ts
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { readArgs, readLine, shotList, verdict } from "../scripts/lib/shots-box.ts";

const REPO = resolve(import.meta.dirname, "..");
const SCRIPT = join(REPO, "scripts", "shots-box.ts");
const SYSTEM_PATH = "/usr/bin:/bin";
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TOOLS = ["bun", "bunx", "chromium"];

// The fake box. It reads its rules from SHOTS_TEST_DIR/rules.json, appends its arguments to calls.log, prints the
// start line (when the rule says started), then the rule's lines, in 64 KB writes, and exits with the rule's code.
const BOX_SOURCE = String.raw`#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const dir = process.env.SHOTS_TEST_DIR;
const rules = JSON.parse(fs.readFileSync(path.join(dir, "rules.json"), "utf8"));
fs.appendFileSync(path.join(dir, "calls.log"), JSON.stringify({ args: process.argv.slice(2) }) + "\n");
let text = rules.started ? "check:box: started\n" : "";
for (const line of rules.lines) text += line + "\n";
const buf = Buffer.from(text);
let off = 0;
while (off < buf.length) off += fs.writeSync(1, buf, off, Math.min(65536, buf.length - off));
process.exit(rules.code);
`;

type Rules = { started: boolean; code: number; lines: string[] };
type Pic = { page: string; width: number; bytes: Buffer };
type Call = { args: string[] };

// Makes a temp dir with bin/box (unless withBox is false), fake bun, bunx and chromium that only log their name,
// and a node link for the box's shebang. PATH for a run is only this bin plus the system dirs.
function fakeTools(t: TestContext, rules: Rules, { withBox = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "shots-box-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(dir, "rules.json"), JSON.stringify(rules));
  if (withBox) writeExecutable(join(bin, "box"), BOX_SOURCE);
  for (const name of TOOLS) {
    writeExecutable(join(bin, name), "#!/bin/sh\necho " + name + ' >> "$SHOTS_TEST_DIR/started.log"\n');
  }
  // node itself is on the fake PATH so the box's #!/usr/bin/env node line resolves
  symlinkSync(process.execPath, join(bin, "node"));
  return {
    dir,
    bin,
    calls: join(dir, "calls.log"),
    started: join(dir, "started.log"),
    outDir: join(dir, "shots"),
  };
}

function writeExecutable(path: string, body: string) {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

function runShots(tools: ReturnType<typeof fakeTools>, args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: REPO,
    encoding: "utf8",
    env: {
      PATH: tools.bin + ":" + SYSTEM_PATH,
      HOME: tools.dir,
      TMPDIR: tools.dir,
      SHOTS_TEST_DIR: tools.dir,
    },
    timeout: 120_000,
  });
}

function calls(log: string): Call[] {
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l));
}

// The command the script sent to the box is the last argument of "box run".
function sentCommand(log: string): string {
  const all = calls(log);
  assert.equal(all.length, 1, "box should be called exactly once");
  const args = all[0]?.args ?? [];
  assert.equal(args[0], "run", "box should be called with run");
  return args[args.length - 1] ?? "";
}

function listDir(dir: string): string[] {
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function png(tag: string): Buffer {
  return Buffer.concat([SIG, Buffer.from(tag)]);
}

function shotLine(pic: Pic, sha: string = sha256(pic.bytes)): string {
  return "SHOT " + pic.page + " " + pic.width + " " + sha + " " + Buffer.from(pic.bytes).toString("base64");
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

function failLine(page: string, width: number): RegExp {
  return new RegExp("^FAIL " + escapeRe(page) + " at " + width + ": ", "m");
}

const GOOD_RULES: Rules = { started: true, code: 0, lines: [] };

const SIX_PICS: Pic[] = [
  { page: "/?channel=abc", width: 1440, bytes: png("a") },
  { page: "/", width: 390, bytes: png("b") },
  { page: "/", width: 1440, bytes: png("c") },
  { page: "/?channel=abc", width: 390, bytes: png("d") },
  { page: "/", width: 1280, bytes: png("e") },
  { page: "/?channel=abc", width: 1280, bytes: png("f") },
];

function assertNoBox(tools: ReturnType<typeof fakeTools>, r: ReturnType<typeof runShots>) {
  const all = r.stdout + r.stderr;
  assert.notEqual(r.status, 0, all);
  assert.match(all, /NO BOX/);
  for (const name of TOOLS) assert.equal(existsSync(tools.started), false, name + " must not start: " + all);
}

test("good run: 6 mixed pictures come back as absolute paths outside the repo, with the same bytes", (t) => {
  const tools = fakeTools(t, { started: true, code: 0, lines: [...SIX_PICS].reverse().map((p) => shotLine(p)) });
  const r = runShots(tools, ["/", "/?channel=abc"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const paths = r.stdout.trim().split("\n");
  assert.equal(paths.length, 6, r.stdout);
  for (const p of paths) {
    assert.ok(isAbsolute(p), p + " is not absolute");
    assert.ok(!p.startsWith(REPO + sep), p + " is inside the repo");
    assert.ok(existsSync(p), p + " does not exist");
  }
  const got = paths.map((p) => sha256(readFileSync(p))).sort();
  const sent = SIX_PICS.map((p) => sha256(p.bytes)).sort();
  assert.deepEqual(got, sent);
  for (const pic of SIX_PICS) {
    assert.ok(!r.stdout.includes(Buffer.from(pic.bytes).toString("base64")), "a picture was printed as base64");
  }
  assert.equal(sentCommand(tools.calls).includes("unshare -n"), true);
  for (const name of TOOLS) assert.equal(existsSync(tools.started), false, name + " started on the Mac");
});

test("large picture: 3 MB of data in chunks comes back byte for byte", (t) => {
  const big: Pic = { page: "/", width: 390, bytes: Buffer.concat([SIG, randomBytes(3 * 1024 * 1024)]) };
  const tools = fakeTools(t, { started: true, code: 0, lines: [shotLine(big)] });
  const r = runShots(tools, ["/", "--widths", "390"]);
  assert.equal(r.status, 0, r.stdout.slice(0, 300) + r.stderr.slice(0, 300));
  const paths = r.stdout.trim().split("\n");
  assert.equal(paths.length, 1);
  assert.equal(sha256(readFileSync(paths[0] ?? "")), sha256(big.bytes));
});

test("one picture missing with box exit 0: exit 1, names the page and width, the others are saved", (t) => {
  const lines = SIX_PICS.filter((p) => !(p.page === "/" && p.width === 1280)).map((p) => shotLine(p));
  const tools = fakeTools(t, { started: true, code: 0, lines });
  const r = runShots(tools, ["/", "/?channel=abc", "--out", tools.outDir]);
  const all = r.stdout + r.stderr;
  assert.equal(r.status, 1, all);
  assert.match(all, failLine("/", 1280));
  assert.equal(listDir(tools.outDir).length, 5, "the other five pictures must be saved");
});

test("sha256 mismatch and a matching non-PNG: exit 1, both named, neither file written", (t) => {
  const lines = [
    shotLine({ page: "/", width: 390, bytes: png("x") }, sha256(png("other"))),
    shotLine({ page: "/", width: 1280, bytes: Buffer.from("not a png") }),
  ];
  const tools = fakeTools(t, { started: true, code: 0, lines });
  const r = runShots(tools, ["/", "--widths", "390,1280", "--out", tools.outDir]);
  const all = r.stdout + r.stderr;
  assert.equal(r.status, 1, all);
  assert.match(all, failLine("/", 390));
  assert.match(all, failLine("/", 1280));
  assert.deepEqual(listDir(tools.outDir), []);
});

test("BAD line with its picture and box exit 0: still exit 1, and the FAIL line has the page, width and reason", (t) => {
  const tools = fakeTools(t, {
    started: true,
    code: 0,
    lines: ["BAD / 390 layout broke", shotLine({ page: "/", width: 390, bytes: png("z") })],
  });
  const r = runShots(tools, ["/", "--widths", "390"]);
  const all = r.stdout + r.stderr;
  assert.equal(r.status, 1, all);
  assert.match(all, /^FAIL \/ at 390: .*layout broke/m);
});

test("box stops midway: exit 1, the saved picture stays, every other page and width is named", (t) => {
  const tools = fakeTools(t, {
    started: true,
    code: 125,
    lines: [shotLine({ page: "/", width: 390, bytes: png("m") })],
  });
  const r = runShots(tools, ["/", "/?channel=abc", "--widths", "390,1280", "--out", tools.outDir]);
  const all = r.stdout + r.stderr;
  assert.equal(r.status, 1, all);
  assert.equal(listDir(tools.outDir).length, 1, "the picture that came back must stay");
  assert.match(all, failLine("/", 1280));
  assert.match(all, failLine("/?channel=abc", 390));
  assert.match(all, failLine("/?channel=abc", 1280));
});

test("all pictures arrive but the box exits 1: the run exits non-zero", (t) => {
  const tools = fakeTools(t, {
    started: true,
    code: 1,
    lines: [shotLine({ page: "/", width: 390, bytes: png("q") })],
  });
  const r = runShots(tools, ["/", "--widths", "390"]);
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
});

test("NO BOX: no box command on PATH exits non-zero and starts no bun, bunx or chromium", (t) => {
  const tools = fakeTools(t, GOOD_RULES, { withBox: false });
  assertNoBox(tools, runShots(tools, ["/"]));
});

test("NO BOX: box exits 125 with no start line exits non-zero and starts nothing", (t) => {
  const tools = fakeTools(t, { started: false, code: 125, lines: [] });
  assertNoBox(tools, runShots(tools, ["/"]));
});

test("NO BOX: box exits 0 with no start line exits non-zero and starts nothing", (t) => {
  const tools = fakeTools(t, { started: false, code: 0, lines: [] });
  assertNoBox(tools, runShots(tools, ["/"]));
});

const REFUSED: [string, string[]][] = [
  ["no page", []],
  ["an https URL", ["https://example.com/"]],
  ["a //host path", ["//example.com/"]],
  ["a page without a leading slash", ["play/"]],
  ["a page with a single quote", ["/a'b"]],
  ["a page with $(id)", ["/$(id)"]],
  ["widths 0", ["/", "--widths", "0"]],
  ["widths abc", ["/", "--widths", "abc"]],
  ["jobs 9", ["/", "--jobs", "9"]],
  ["jobs 0", ["/", "--jobs", "0"]],
  ["as mallory", ["/", "--as", "mallory"]],
  ["an unknown option", ["/", "--nope"]],
  ["an --out inside the repo", ["/", "--out", join(REPO, "shots-box-test-out")]],
];

for (const [name, args] of REFUSED) {
  test("refused before any box call, exit 2: " + name, (t) => {
    const tools = fakeTools(t, GOOD_RULES);
    const r = runShots(tools, args);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.equal(existsSync(tools.calls), false, "box must not be called");
    assert.equal(existsSync(tools.started), false, "no tool may start");
  });
}

test("refused: --out to a folder that already holds a file, and the file is unchanged", (t) => {
  const tools = fakeTools(t, GOOD_RULES);
  mkdirSync(tools.outDir);
  writeFileSync(join(tools.outDir, "keep.txt"), "keep");
  const r = runShots(tools, ["/", "--out", tools.outDir]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(existsSync(tools.calls), false, "box must not be called");
  assert.deepEqual(listDir(tools.outDir), ["keep.txt"]);
  assert.equal(readFileSync(join(tools.outDir, "keep.txt"), "utf8"), "keep");
});

test("two runs with no --out write to two different folders", (t) => {
  const tools = fakeTools(t, { started: true, code: 0, lines: [shotLine({ page: "/", width: 390, bytes: png("w") })] });
  const first = runShots(tools, ["/", "--widths", "390"]);
  const second = runShots(tools, ["/", "--widths", "390"]);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.equal(second.status, 0, second.stdout + second.stderr);
  const a = (first.stdout.trim().split("\n")[0] ?? "").replace(/\/[^/]+$/, "");
  const b = (second.stdout.trim().split("\n")[0] ?? "").replace(/\/[^/]+$/, "");
  assert.ok(a.length > 0 && b.length > 0);
  assert.notEqual(a, b);
});

test("the command sent to the box: unshare -n, --on-box, quoted pages, no 64-hex value, under 12,000 characters", (t) => {
  const lines = ["/", "/?channel=abc"].map((page) => shotLine({ page, width: 390, bytes: png("s") }));
  const tools = fakeTools(t, { started: true, code: 0, lines });
  const r = runShots(tools, ["/", "/?channel=abc", "--jobs", "1", "--as", "alice", "--widths", "390"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const cmd = sentCommand(tools.calls);
  assert.ok(cmd.includes("unshare -n"), "unshare -n is missing");
  assert.ok(cmd.includes("--on-box"), "--on-box is missing");
  assert.ok(cmd.includes("'/'"), "the page / is not single-quoted");
  assert.ok(cmd.includes("'/?channel=abc'"), "the page /?channel=abc is not single-quoted");
  assert.doesNotMatch(cmd, /[0-9a-f]{64}/);
  assert.ok(cmd.length < 12_000, "command is " + cmd.length + " characters");
  assert.match(cmd, /jobs[= ]'?1'?(?!\d)/);
  assert.match(cmd, /alice/);
});

test("on this Mac, --on-box is refused: exit non-zero, says refused, starts no bun, bunx or chromium", (t) => {
  const tools = fakeTools(t, GOOD_RULES);
  const r = runShots(tools, ["--on-box", "/", "--widths", "390"]);
  const all = r.stdout + r.stderr;
  assert.notEqual(r.status, 0, all);
  assert.match(all, /refused/);
  assert.equal(existsSync(tools.started), false, "no tool may start");
  assert.equal(existsSync(tools.calls), false, "box must not be called");
});

test("readArgs defaults are 390, 1280, 1440, jobs 8, as null, out null", () => {
  const got = readArgs(["/"]);
  assert.deepEqual(got.widths, [390, 1280, 1440]);
  assert.equal(got.jobs, 8);
  assert.equal(got.as, null);
  assert.equal(got.out, null);
  assert.deepEqual(got.pages, ["/"]);
});

test("readArgs removes repeated pages and widths", () => {
  const got = readArgs(["/", "/", "--widths", "390,390,1280"]);
  assert.deepEqual(got.pages, ["/"]);
  assert.deepEqual(got.widths, [390, 1280]);
});

test("readArgs reads --as and --jobs", () => {
  const got = readArgs(["/", "--as", "bob", "--jobs", "3"]);
  assert.equal(got.as, "bob");
  assert.equal(got.jobs, 3);
});

test("readArgs throws on bad input", () => {
  assert.throws(() => readArgs(["https://example.com/"]));
  assert.throws(() => readArgs(["/", "--jobs", "9"]));
  assert.throws(() => readArgs(["/", "--widths", "0"]));
  assert.throws(() => readArgs(["/", "--as", "mallory"]));
  assert.throws(() => readArgs(["/", "--nope"]));
});

test("shotList gives every page at every width, with unique file names, the first one 1-home-390.png", () => {
  const list = shotList({ pages: ["/", "/a"], widths: [390, 1280], jobs: 8, as: null, out: null });
  assert.equal(list.length, 4);
  const names = list.map((s) => s.file);
  assert.equal(new Set(names).size, 4);
  assert.equal(names[0], "1-home-390.png");
  const pairs = list.map((s) => s.page + " " + s.width).sort();
  assert.deepEqual(pairs, ["/ 1280", "/ 390", "/a 1280", "/a 390"]);
});

test("shotList keeps /a-b and /a/b apart", () => {
  const list = shotList({ pages: ["/a-b", "/a/b"], widths: [390], jobs: 8, as: null, out: null });
  const names = list.map((s) => s.file);
  assert.equal(new Set(names).size, 2);
});

test("readLine reads shot, bad and time lines, handles a trailing \\r, and gives null for other output", () => {
  assert.equal(readLine("SHOT / 390 " + "a".repeat(64) + " AAAA")?.kind, "shot");
  const bad = readLine("BAD /a 1280 layout broke");
  assert.equal(bad?.kind, "bad");
  assert.equal(bad?.page, "/a");
  assert.equal(bad?.width, 1280);
  assert.equal(bad?.reason, "layout broke");
  const time = readLine("TIME 12.5 8");
  assert.equal(time?.kind, "time");
  assert.equal(time?.seconds, 12.5);
  assert.equal(time?.jobs, 8);
  assert.equal(readLine("TIME 3 2\r")?.kind, "time");
  assert.equal(readLine("npm warn something"), null);
  assert.equal(readLine("check:box: started"), null);
});

test("verdict: a clean run is code 0", () => {
  const shot = { page: "/", width: 390, file: "1-home-390.png" };
  const got = verdict({ started: true, status: 0, shots: [shot], saved: new Set(["1-home-390.png"]), bad: [] });
  assert.equal(got.code, 0, got.lines.join("\n"));
});

test("verdict: a missing picture names the page and width", () => {
  const shots = [
    { page: "/", width: 390, file: "1-home-390.png" },
    { page: "/", width: 1280, file: "2-home-1280.png" },
  ];
  const got = verdict({ started: true, status: 0, shots, saved: new Set(["1-home-390.png"]), bad: [] });
  assert.notEqual(got.code, 0);
  assert.ok(
    got.lines.some((l) => l.startsWith("FAIL / at 1280: ")),
    got.lines.join("\n"),
  );
});

test("verdict: a bad entry fails the run and the FAIL line has its reason", () => {
  const shot = { page: "/", width: 390, file: "1-home-390.png" };
  const got = verdict({
    started: true,
    status: 0,
    shots: [shot],
    saved: new Set(["1-home-390.png"]),
    bad: [{ page: "/", width: 390, reason: "layout broke" }],
  });
  assert.notEqual(got.code, 0);
  assert.ok(
    got.lines.some((l) => /^FAIL \/ at 390: .*layout broke/.test(l)),
    got.lines.join("\n"),
  );
});

test("verdict: a non-zero box status fails the run", () => {
  const shot = { page: "/", width: 390, file: "1-home-390.png" };
  const got = verdict({ started: true, status: 1, shots: [shot], saved: new Set(["1-home-390.png"]), bad: [] });
  assert.notEqual(got.code, 0);
});

test("verdict: a run that never started says NO BOX and fails", () => {
  const got = verdict({ started: false, status: 0, shots: [], saved: new Set<string>(), bad: [] });
  assert.notEqual(got.code, 0);
  assert.ok(
    got.lines.some((l) => /NO BOX/.test(l)),
    got.lines.join("\n"),
  );
});

test("package.json has shots:box and DEVELOPMENT.md tells agents to use it", () => {
  const pkg: { scripts: Record<string, string> } = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8"));
  assert.equal(pkg.scripts["shots:box"], "node scripts/shots-box.ts");
  const doc = readFileSync(join(REPO, "docs", "DEVELOPMENT.md"), "utf8");
  assert.ok(doc.includes("bun run shots:box"), "docs/DEVELOPMENT.md does not mention bun run shots:box");
});
