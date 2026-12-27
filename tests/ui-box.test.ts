// scripts/lib/ui-box.ts: the shards, the line choice, the coverage check and the summary of the box run of tests/ui.ts.
// Run with: node --import ./tests/register.ts --test tests/ui-box.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSync } from "vite";
import { readBrowser } from "../scripts/lib/box-browser.ts";
import { STARTED } from "../scripts/lib/check-box.ts";
import {
  missedLines,
  SHARDS,
  chooseLines,
  coverage,
  linesRun,
  picks,
  readReport,
  readSelection,
  rerunLines,
  shardRun,
  shareOut,
  testSpans,
  uiSummary,
  timeLine,
  wrongSeconds,
} from "../scripts/lib/ui-box.ts";

const UI = readFileSync(join(import.meta.dirname, "ui.ts"), "utf8");
const SMALL = [
  "start();",
  "await withPage(a, async () => {",
  "  one();",
  "});",
  "for (const s of sizes)",
  "  await withPage(s, async () => {",
  "    two();",
  "  });",
  "",
].join("\n");

test("each test is in exactly one shard, slowest first, and the shards take about as long", () => {
  // a few slow tests and many quick ones, like tests/ui.ts
  const tests = Array.from({ length: 174 }, (_, i) => ({ line: i + 1, seconds: i % 9 === 0 ? 10 + (i % 4) * 8 : 2 }));
  const runs = Array.from({ length: SHARDS }, (_, i) => picks({ kind: "shard", index: i + 1, count: SHARDS }, tests));
  assert.deepEqual(
    runs.flat().toSorted((a, b) => a - b),
    tests.map((_, i) => i),
  );
  const seconds = (run: number[]) => run.map((i) => tests[i]?.seconds ?? 0);
  for (const run of runs)
    assert.deepEqual(
      seconds(run),
      seconds(run).toSorted((a, b) => b - a),
    );
  const totals = runs.map((run) => seconds(run).reduce((a, b) => a + b, 0));
  assert.ok(Math.max(...totals) - Math.min(...totals) <= 4, totals.join(","));
});

test("a very slow test gets a place of its own, and its box still takes quick tests beside it", () => {
  const tests = [2, 2, 2, 2, 20].map((seconds, line) => ({ line, seconds }));
  assert.deepEqual(shareOut(tests, 1), [0, 0, 0, 0, 0]);
  assert.deepEqual(picks({ kind: "shard", index: 1, count: 2 }, tests), [4, 1]);
  assert.deepEqual(picks({ kind: "lines", starts: [1, 4] }, tests), [4, 1]);
  assert.deepEqual(picks({ kind: "all" }, tests), [4, 0, 1, 2, 3]);
});

test("a test whose noted seconds are far off is named", () => {
  const output = [timeLine(5, 30.4, 2), timeLine(6, 11, 2), timeLine(7, 60, 45), timeLine(8, 10, 36)].join("\n");
  assert.deepEqual(wrongSeconds(output), [
    "ui: the test at line 5 took 30 s, its withPage call notes 2",
    "ui: the test at line 8 took 10 s, its withPage call notes 36",
  ]);
});

test("testSpans finds the same calls as a real parser", () => {
  const { program } = parseSync("ui.ts", UI);
  const lineAt = (offset: number) => UI.slice(0, offset).split("\n").length;
  const found: { start: number; end: number }[] = [];
  const walk = (node: unknown) => {
    if (typeof node !== "object" || node === null) return;
    if (Array.isArray(node)) return node.forEach(walk);
    if ("type" in node && node.type === "AwaitExpression" && "argument" in node) {
      const call = node.argument;
      if (typeof call === "object" && call !== null && "callee" in call && "start" in node && "end" in node) {
        const callee = call.callee;
        if (typeof callee === "object" && callee !== null && "name" in callee && callee.name === "withPage")
          found.push({ start: lineAt(Number(node.start)), end: lineAt(Number(node.end)) });
      }
    }
    Object.values(node).forEach(walk);
  };
  walk(program);
  assert.ok(found.length >= 50, "the parser found " + found.length);
  assert.deepEqual(
    testSpans(UI),
    found.toSorted((a, b) => a.start - b.start),
  );
});

test("a line picks its test by the call line or a line inside it, and anything else is refused", () => {
  assert.deepEqual(testSpans(SMALL), [
    { start: 2, end: 4 },
    { start: 6, end: 8 },
  ]);
  assert.deepEqual(chooseLines(["2"], SMALL), [2]);
  assert.deepEqual(chooseLines(["7", "8", "3"], SMALL), [6, 2]);
  assert.throws(() => chooseLines(["5"], SMALL), /^Error: ui: no test at line 5 of tests\/ui\.ts$/);
  assert.throws(() => chooseLines(["abc"], SMALL), /^Error: ui: "abc" is not a line number of tests\/ui\.ts$/);
});

test("the selection comes from the arguments, then UI_SHARD", () => {
  assert.deepEqual(readSelection([], {}, SMALL), { kind: "all" });
  assert.deepEqual(readSelection([], { UI_SHARD: "" }, SMALL), { kind: "all" });
  assert.deepEqual(readSelection(["3"], { UI_SHARD: "1/7" }, SMALL), { kind: "lines", starts: [2] });
  assert.deepEqual(readSelection([], { UI_SHARD: "7/7" }, SMALL), { kind: "shard", index: 7, count: 7 });
  for (const bad of ["0/7", "8/7", "1/0", "1", "a/b", "1.5/7"])
    assert.throws(() => readSelection([], { UI_SHARD: bad }, SMALL), /UI_SHARD must be i\/n, got/, bad);
});

test("a run's report is read from its last report line, and a broken one counts as none", () => {
  const good = 'ui-report {"all":[2,6],"ran":[1]}';
  assert.deepEqual(readReport("x\nui-report {}\n" + good + "\ny"), { all: [2, 6], ran: [1] });
  for (const bad of ["", "ui-report {", 'ui-report {"all":[2]}', 'ui-report {"all":[2],"ran":["0"]}'])
    assert.equal(readReport(bad), null, bad);
});

test("coverage passes only when every test ran exactly once", () => {
  const all = [2, 6, 6];
  const problems = (...reports: Parameters<typeof coverage>[0]) => coverage(reports).problems.join("; ");
  assert.deepEqual(
    coverage([
      { all, ran: [0, 2] },
      { all, ran: [1] },
    ]),
    { total: 3, ran: 3, problems: [] },
  );
  assert.equal(problems({ all, ran: [0, 2] }, { all, ran: [] }), "missing: test 2 (line 6)");
  assert.equal(problems({ all, ran: [0, 1, 2] }, { all, ran: [1] }), "ran twice: test 2 (line 6)");
  assert.match(problems({ all, ran: [0, 1, 2] }, null), /shard 2 reported no tests/);
  assert.match(problems({ all, ran: [0, 1, 2] }, { all: [2, 6], ran: [] }), /different versions/);
  assert.match(problems({ all, ran: [0, 1, 2, 3] }), /outside the list/);
  assert.match(problems({ all: [], ran: [] }), /no tests/);
});

test("the success line is printed only when every shard passed and nothing is missing", () => {
  const row = { name: "shard 1/1", status: "PASS" as const, seconds: 5 };
  const clean = { total: 3, ran: 3, problems: [] };
  const line = /^ui: 3 of 3 tests ran$/m;
  const pass = uiSummary([row], clean);
  assert.equal(pass.code, 0);
  assert.match(pass.text, line);
  for (const failed of [
    uiSummary([{ ...row, status: "FAIL" }], clean),
    uiSummary([{ ...row, status: "NO BOX" }], clean),
    uiSummary([row], { ...clean, problems: ["missing: test 2 (line 6)"] }),
  ]) {
    assert.equal(failed.code, 1);
    assert.doesNotMatch(failed.text, line);
    assert.match(failed.text, /^ui: FAILED, /m);
  }
});

test("the rerun lines of an output are listed once each", () => {
  assert.deepEqual(rerunLines("bun run test:ui:box 6]\nbun run test:ui:box 2\nbun run test:ui:box 6"), [6, 2]);
});

test("the box command is short enough, starts the chosen browser and holds no secret", () => {
  const remote = shardRun(3, "blood").at(-1) ?? "";
  assert.ok(remote.length < 4000, String(remote.length));
  assert.match(
    remote,
    /env TEST_BROWSER=blood CHROME_PATH="\$PWD\/scripts\/box-chrome\.sh" UI_SHARD=3\/7 node scripts\/test-all\.ts ui$/,
  );
  const lines = remote.split("\n");
  const setup = lines.indexOf("bash scripts/box-browser.sh blood");
  assert.ok(setup > 0 && setup < lines.indexOf("echo " + STARTED), "the browser is set up before the start line");
  assert.match(shardRun(3, "chromium").at(-1) ?? "", /box-browser\.sh chromium\n[^]*env TEST_BROWSER=chromium /);
  assert.doesNotMatch(remote, /[0-9a-f]{64}/i);
});

test("a line run keeps its box awake, and leaves .dev.vars alone, or every run would need a new server", () => {
  const args = linesRun([2, 6], "blood");
  const remote = args.pop() ?? "";
  assert.deepEqual(args, ["run", "--stay", "5m"]);
  assert.match(remote, / TEST_BROWSER=blood [^\n]* node scripts\/ui-ready\.ts 2 6$/);
  assert.doesNotMatch(remote, /\.dev\.vars/);
});

test("box tests use Blood Browser unless TEST_BROWSER names Chromium", () => {
  assert.equal(readBrowser(undefined), "blood");
  assert.equal(readBrowser(""), "blood");
  assert.equal(readBrowser("chromium"), "chromium");
  assert.throws(() => readBrowser("chrome"), /TEST_BROWSER must be blood or chromium, got "chrome"/);
});

test("a line run counts only when every test at every asked line ran", () => {
  assert.deepEqual(missedLines([786, 920], { all: [786, 920, 920], ran: [0, 1, 2] }), []);
  assert.deepEqual(missedLines([786, 920], { all: [786], ran: [0] }), [920], "a line the run never reached");
  assert.deepEqual(missedLines([920], { all: [786, 920, 920], ran: [1] }), [920], "one test of a loop is missing");
});
