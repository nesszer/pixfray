// What scripts/check-box.ts does with the boxes' output, and what each box runs.

// The box prints this line right before the check, so an exit code after it is the check's own. Without it the box or its
// setup failed, whatever the code: box exits 2 for its own errors, and so does tsc for type errors.
export const STARTED = "check:box: started";

// The exit status to pass on, or "run here" when the check never started on the box.
export function boxVerdict(output: string, status: number | null): number | "run here" {
  if (!output.split(/\r?\n/).includes(STARTED)) return "run here";
  return status ?? 1;
}

// The box setup, run before the check. box sends the files without .git, and the check lists files through git, so the
// box gets a throwaway repo. The box ships its own Bun, so when it differs from package.json's packageManager the pinned
// one is installed under $HOME (`npm i -g` has no permission there). A box started from a saved copy can hold a .git
// with no HEAD, so the throwaway repo is made new each time. A pinned Bun kept from an earlier run is used again when its
// version matches. Nothing has to be added to git, because strict-check also lists untracked files. No line here may start
// with `echo ` (tests/check-box.test.ts).
export const BOX_PRELUDE: string[] = [
  "set -e",
  'export PATH="$HOME/.pixfray-bun/node_modules/.bin:$PATH"',
  'want=$(node -p \'require("./package.json").packageManager.split("@")[1]\')',
  'if [ "$(bun --version 2>/dev/null)" != "$want" ]; then',
  '  npm i --no-save --prefix "$HOME/.pixfray-bun" "bun@$want" >/dev/null',
  "fi",
  "rm -rf .git",
  "git init -q .",
  "git -c user.name=box -c user.email=box@example.invalid commit -q --no-verify --allow-empty -m box",
  "bun install --frozen-lockfile",
];

// How many boxes the check is split over. Each box runs one shard of the unit tests (see scripts/check.ts).
export const PARTS = 3;

// The commands each box runs, one list per box. The first box also runs the build and the audit for ci.
export function boxCommands(ci: boolean): string[][] {
  return Array.from({ length: PARTS }, (_, i) => {
    const check = "bun run check --shard=" + (i + 1) + "/" + PARTS;
    return ci && i === 0 ? [check, "bunx cf build", "bun run audit"] : [check];
  });
}

// Shell lines that run each command at once, each with its output held, then print every command's output in order.
// The lines exit 1 when any command failed. Commands are single-quoted in the report, so they must not contain
// newlines.
export function sideBySide(commands: string[]): string[] {
  const quote = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";
  const lines = ["logs=$(mktemp -d)"];
  commands.forEach((command, i) => {
    lines.push(
      "( code=0; " + command + ' || code=$?; echo "$code" >"$logs/' + i + '.code" ) >"$logs/' + i + '.log" 2>&1 &',
    );
  });
  lines.push("wait", "failed=0");
  commands.forEach((command, i) => {
    lines.push(
      'cat "$logs/' + i + '.log"',
      'code=$(cat "$logs/' + i + '.code" 2>/dev/null || true)',
      "if [ \"$code\" = 0 ]; then printf '%s\\n' " +
        quote("passed " + command) +
        "; else printf '%s %s\\n' " +
        quote("FAILED " + command) +
        ' "(exit ${code:-unknown, it never finished})"; failed=1; fi',
    );
  });
  lines.push('rm -rf "$logs"', "exit $failed");
  return lines;
}

// The remote text for one box: the setup, the start line, then the commands (one at a time, or side by side).
export function boxRemote(commands: string[]): string {
  const body = commands.length === 1 ? commands : sideBySide(commands);
  return [...BOX_PRELUDE, "echo " + STARTED, ...body].join("\n");
}
