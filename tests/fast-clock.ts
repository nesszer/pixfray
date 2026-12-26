// Preloaded into a check script that a test runs against tests/site-check-fake.ts: its clock and timers run
// SITE_CLOCK_SPEED times faster, so a test need not sit through the real 10.5 s edge window. The fake uses the same clock.
export const fastNow = (epoch: number, speed: number, real: number): number => epoch + (real - epoch) * speed;

const speed = Number(process.env["SITE_CLOCK_SPEED"] ?? 1);
const epoch = Number(process.env["SITE_CLOCK_EPOCH"] ?? 0);
if (speed > 1) {
  const realNow = Date.now.bind(Date);
  const realPerf = performance.now.bind(performance);
  const realTimeout = globalThis.setTimeout;
  Date.now = () => fastNow(epoch, speed, realNow());
  performance.now = () => realPerf() * speed;
  const fast = (run: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => realTimeout(run, ms / speed, ...args);
  globalThis.setTimeout = Object.assign(fast, realTimeout);
}
