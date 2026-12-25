// What scripts/check-box.ts does with a finished `box run`.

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
// with no HEAD, so the throwaway repo is made new each time. No line here may start with `echo ` (tests/check-box.test.ts).
export const BOX_PRELUDE: string[] = [
  "set -e",
  'want=$(node -p \'require("./package.json").packageManager.split("@")[1]\')',
  'if [ "$(bun --version 2>/dev/null)" != "$want" ]; then',
  '  npm i --no-save --prefix "$HOME/.pixfray-bun" "bun@$want" >/dev/null',
  '  export PATH="$HOME/.pixfray-bun/node_modules/.bin:$PATH"',
  "fi",
  "rm -rf .git",
  "git init -q .",
  "git add -A",
  "git -c user.name=box -c user.email=box@example.invalid commit -q --no-verify --allow-empty -m box",
  "bun install --frozen-lockfile",
];
