// What scripts/check-box.ts does with a finished `box run`.

// The box prints this line right before the check, so an exit code after it is the check's own. Without it the box or its
// setup failed, whatever the code: box exits 2 for its own errors, and so does tsc for type errors.
export const STARTED = "check:box: started";

// The exit status to pass on, or "run here" when the check never started on the box.
export function boxVerdict(output: string, status: number | null): number | "run here" {
  if (!output.split(/\r?\n/).includes(STARTED)) return "run here";
  return status ?? 1;
}
