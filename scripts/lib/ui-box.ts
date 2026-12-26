// The pure parts of the box run of tests/ui.ts: where each withPage call is, which tests a run picks, the shards, the
// report a run prints, the coverage check and the summary. No process or file access here (scripts/ui-box.ts and
// tests/ui.ts do that).
import { BOX_PRELUDE, STARTED } from "./check-box.ts";
import { DEV_VARS_LINE, type Row } from "./test-box.ts";

// box run allows 8 boxes per folder. One stays free, so a check:box beside this run runs its other parts here.
export const SHARDS = 7;

// The span of each withPage call, 1-based: the call's line, and the line that closes its block when that line starts
// with ) or } after its indent. A call without such a line is one line long. (Same result as a real parser on four
// versions of tests/ui.ts.)
export function testSpans(source: string): { start: number; end: number }[] {
  const lines = source.split("\n");
  const indentOf = (line: string) => line.length - line.trimStart().length;
  const spans: { start: number; end: number }[] = [];
  lines.forEach((line, i) => {
    if (!/^\s*await withPage\(/.test(line)) return;
    const indent = indentOf(line);
    let end = i + 1;
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j] ?? "";
      if (next.trim() === "" || indentOf(next) > indent) continue;
      if (/^[)}]/.test(next.trim())) end = j + 1;
      break;
    }
    spans.push({ start: i + 1, end });
  });
  return spans;
}

export type Selection =
  | { kind: "all" }
  | { kind: "shard"; index: number; count: number }
  | { kind: "lines"; starts: number[] };

// The start line of the test that each line belongs to, unique and in the order given. Throws for a line that is not a
// number or lies in no test.
export function chooseLines(args: string[], source: string): number[] {
  const spans = testSpans(source);
  const starts: number[] = [];
  for (const arg of args) {
    if (!/^\d+$/.test(arg)) throw new Error(`ui: "${arg}" is not a line number of tests/ui.ts`);
    const n = Number(arg);
    const span = spans.find((s) => s.start <= n && n <= s.end);
    if (!span) throw new Error(`ui: no test at line ${n} of tests/ui.ts`);
    if (!starts.includes(span.start)) starts.push(span.start);
  }
  return starts;
}

// Args win; then UI_LINES (comma-separated lines); then UI_SHARD (i/n). Empty values count as not set.
export function readSelection(
  args: string[],
  env: { UI_SHARD?: string | undefined; UI_LINES?: string | undefined },
  source: string,
): Selection {
  const lines = env.UI_LINES ?? "";
  const shard = env.UI_SHARD ?? "";
  if (lines !== "" && shard !== "") throw new Error("ui: UI_LINES and UI_SHARD cannot both be set");
  if (args.length > 0) return { kind: "lines", starts: chooseLines(args, source) };
  if (lines !== "") return { kind: "lines", starts: chooseLines(lines.split(","), source) };
  if (shard !== "") {
    const m = /^(\d+)\/(\d+)$/.exec(shard);
    if (!m) throw new Error(`ui: UI_SHARD must be i/n, got "${shard}"`);
    const index = Number(m[1]);
    const count = Number(m[2]);
    if (index < 1 || count < 1 || index > count) throw new Error(`ui: UI_SHARD must be i/n, got "${shard}"`);
    return { kind: "shard", index, count };
  }
  return { kind: "all" };
}

// 0-based shard of a test's index (its position in the withPage order). The shift per round spreads the slow 1280 and
// fast 390 tests of each pair over the shards.
export function shardOf(index: number, count: number): number {
  return (index + Math.floor(index / count)) % count;
}

// index is the test's 0-based position in the withPage order; line is its withPage call line.
export function isSelected(selection: Selection, index: number, line: number): boolean {
  if (selection.kind === "all") return true;
  if (selection.kind === "shard") return shardOf(index, selection.count) === selection.index - 1;
  return selection.starts.includes(line);
}

// What a run prints last: every withPage line in order (all), and the indexes it ran (ran).
export type Report = { all: number[]; ran: number[] };
export const REPORT = "ui-report ";

export function readReport(output: string): Report | null {
  const line = output
    .split(/\r?\n/)
    .filter((l) => l.startsWith(REPORT))
    .pop();
  if (line === undefined) return null;
  let value: unknown;
  try {
    value = JSON.parse(line.slice(REPORT.length));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || !("all" in value) || !("ran" in value)) return null;
  const whole = (list: unknown): list is number[] =>
    Array.isArray(list) && list.every((n) => Number.isInteger(n) && n >= 0);
  return whole(value.all) && whole(value.ran) ? { all: value.all, ran: value.ran } : null;
}

// The asked lines whose tests did not all run, a line the run never reached included.
export function missedLines(starts: number[], report: Report): number[] {
  return starts.filter(
    (start) =>
      !report.all.includes(start) || report.all.some((line, index) => line === start && !report.ran.includes(index)),
  );
}

// The fonts of a box: no Noto Sans, which is wider than the fonts the page is measured with (measured: the header at
// 360 px overflowed). Arial is on the box.
const FONT_XML =
  '<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig>' +
  ["system-ui", "sans-serif", "sans"]
    .map(
      (family) =>
        '<match target="pattern"><test name="family"><string>' +
        family +
        '</string></test><edit name="family" mode="assign" binding="strong"><string>Arial</string></edit></match>',
    )
    .join("") +
  "</fontconfig>";
export const FONTS_LINE =
  "mkdir -p \"$HOME/.config/fontconfig\" && printf '%s' '" + FONT_XML + '\' > "$HOME/.config/fontconfig/fonts.conf"';

// The remote command of one box run of tests/ui.ts. UI_JOBS=1: two pages at once starve each other on a box (no GPU,
// so one frame can take 2 s). Measured: with 2 the purchase test's second click came 6.5 s after the first, the button
// had reset after 6 s, and nothing was bought; with 1 the second click took 1.5-2.3 s and the test passed.
export function uiRemote(choice: string): string {
  return [
    ...BOX_PRELUDE,
    DEV_VARS_LINE,
    FONTS_LINE,
    "echo " + STARTED,
    `timeout 480 env ${choice} UI_JOBS=1 node scripts/test-all.ts ui`,
  ].join("\n");
}

// Problems and the count of the tests that ran. A test that ran twice is still one test.
export function coverage(reports: (Report | null)[]): { total: number; ran: number; problems: string[] } {
  const problems: string[] = [];
  reports.forEach((report, i) => {
    if (report === null) problems.push(`shard ${i + 1} reported no tests`);
  });
  const present = reports.filter((r): r is Report => r !== null);
  const all = present[0]?.all ?? [];
  if (all.length === 0) problems.push("tests/ui.ts has no tests");
  if (present.some((r) => JSON.stringify(r.all) !== JSON.stringify(all)))
    problems.push("the shards saw different versions of tests/ui.ts");
  const count = Array.from({ length: all.length }, () => 0);
  for (const report of present)
    for (const index of report.ran) {
      if (index < 0 || index >= all.length) problems.push(`ran outside the list: test ${index + 1}`);
      else count[index] = (count[index] ?? 0) + 1;
    }
  let ran = 0;
  all.forEach((line, index) => {
    const n = count[index] ?? 0;
    if (n > 0) ran += 1;
    if (n === 0) problems.push(`missing: test ${index + 1} (line ${line})`);
    if (n > 1) problems.push(`ran twice: test ${index + 1} (line ${line})`);
  });
  return { total: all.length, ran, problems };
}

// The line numbers of the rerun commands a run printed, once each.
export function rerunLines(output: string): number[] {
  const found = [...output.matchAll(/bun run test:ui:box (\d+)/g)].map((m) => Number(m[1] ?? ""));
  return [...new Set(found)];
}

// The summary lines and the exit code. The success line comes only when every shard passed and nothing is missing.
export function uiSummary(
  rows: Row[],
  cover: { total: number; ran: number; problems: string[] },
): { text: string; code: number } {
  const allPass = rows.every((r) => r.status === "PASS");
  const lines = ["=== summary", ...rows.map((r) => r.status.padEnd(7) + r.name.padEnd(16) + r.seconds + " s")];
  if (allPass && cover.problems.length === 0) {
    lines.push(`ui: ${cover.ran} of ${cover.total} tests ran`);
    return { text: lines.join("\n"), code: 0 };
  }
  for (const problem of cover.problems) lines.push("ui: FAILED, " + problem);
  if (!allPass && cover.problems.length === 0) lines.push("ui: FAILED, a shard did not pass");
  return { text: lines.join("\n"), code: 1 };
}
