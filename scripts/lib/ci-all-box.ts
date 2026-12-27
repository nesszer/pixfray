// The parts of bun run ci:all:box: the three commands and the last lines. Pure (scripts/ci-all-box.ts starts them).
export type Run = { name: string; script: string; args: string[] };
export type Done = { name: string; output: string; code: number | null };

// The most boxes one folder may use at once. The three commands start 15: 3, 5 and 7.
export const BOXES = 16;

export const RUNS: Run[] = [
  { name: "ci:box", script: "check-box.ts", args: ["--ci"] },
  { name: "test:all:box", script: "test-box.ts", args: ["--no-check"] }, // ci:box runs the check
  { name: "test:ui:box", script: "ui-box.ts", args: [] },
];

// The commit status main requires before a merge (docs/DEVELOPMENT.md "Pull requests and review"). GitHub matches it by name.
export const STATUS = "box tests";

// owner/name from the address of a GitHub remote; undefined for any other address.
export function githubRepo(remote: string): string | undefined {
  return /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(remote.trim())?.[1];
}

// The lines a run ends with, and its exit code. The last line names the commit, for the pull request.
export function finalLines(commit: string, done: Done[], changed: boolean, seconds: number) {
  const lines = done.map((d) => (d.code === 0 ? "PASS" : "FAIL").padEnd(7) + d.name);
  // where ci:box ran, and what only passed in Chromium, are easy to miss further up
  for (const { output } of done)
    lines.push(...output.split(/\r?\n/).filter((l) => /^(ci:box: \w+ (passed|FAILED) |did not pass in Blood)/.test(l)));
  if (changed) lines.push("files changed during the run, so the result is not about one commit; run it again");
  const pass = !changed && done.length === RUNS.length && done.every((d) => d.code === 0);
  lines.push(`ci:all:box: ${commit} ${pass ? "passed" : "FAILED"} in ${seconds} s`);
  return { lines, code: pass ? 0 : 1 };
}
