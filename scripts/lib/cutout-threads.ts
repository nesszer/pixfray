// scoreSet(subjectMask) spread over a few threads, since one picture takes a third of a second. Each thread runs this
// same file, scores every THREADS-th picture and posts its scores; the result is in the set's own order.
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { subjectMask } from "../../src/autosprite.ts";
import { loadSet, scoreSet, type PictureScore } from "./cutout-score.ts";

const THREADS = 4;

const scoreShare = (share: number) =>
  new Promise<PictureScore[]>((done, fail) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { cutoutShare: share } });
    worker.once("message", done); // our own scores, posted below
    worker.once("error", fail);
    worker.once("exit", (code) => fail(new Error(`cutout thread ${share} ended with code ${code} and no scores`)));
  });

export async function scoreInThreads(): Promise<PictureScore[]> {
  const shares = await Promise.all(Array.from({ length: THREADS }, (_, share) => scoreShare(share)));
  const total = shares.reduce((sum, scores) => sum + scores.length, 0);
  return Array.from({ length: total }, (_, i) => {
    const score = shares[i % THREADS]?.[Math.floor(i / THREADS)];
    if (!score) throw new Error(`no score for picture ${i}`);
    return score;
  });
}

// as: scoreShare above is the only sender
const share = (workerData as { cutoutShare?: number } | null)?.cutoutShare;
if (!isMainThread && share !== undefined)
  parentPort?.postMessage(
    scoreSet(
      subjectMask,
      loadSet().filter((_, i) => i % THREADS === share),
    ),
  );
