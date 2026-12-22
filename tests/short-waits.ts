/** The timer as it was, for a test that measures a real wait. */
export const realSetTimeout = globalThis.setTimeout;

// The Worker waits out Twitch's limits with real timers: 1.1 s between chat lines, 0.5 s before a retry. A test file
// that calls shortWaits() first sits through about a tenth of that. Waits under half a second keep their length, and
// the shortened ones stay longer than those and in the same order, so what fires before what doesn't change.
export function shortWaits(): void {
  const short = (run: () => void, ms = 0) => realSetTimeout(run, ms >= 500 && ms <= 10_000 ? 110 + ms / 100 : ms);
  // as: the callers pass a callback and a wait, nothing else
  globalThis.setTimeout = Object.assign(short, realSetTimeout) as typeof setTimeout;
}
