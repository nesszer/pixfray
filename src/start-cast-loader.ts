// Loads the rest of the start scene's cast pictures and builds its fighters after the first drawing.
// Reduced motion uses loadAll() to finish the whole cast before its one still; everything else builds in short slices after the first drawing.
import { loadImage } from "./intro/voxels.ts";
import { ATTACKS } from "./start-duel.ts";
import { missingCast, nextCastUnit, type CastUnit } from "./start-cast.ts";

type CastLoaderOptions = {
  units: CastUnit[];
  builders: ReadonlyMap<string, () => void>;
  idle: Map<string, HTMLImageElement>;
  sheets: Map<string, HTMLImageElement>;
  progress: () => number;
  onError: (error?: unknown) => void;
  load?: (url: string) => Promise<HTMLImageElement>;
};

type Picture = { map: Map<string, HTMLImageElement>; id: string; url: string };

export function createCastLoader(o: CastLoaderOptions) {
  const { units, builders, idle, sheets, progress, onError, load = loadImage } = o;
  const done = new Set<string>(),
    requested = new Set<string>(),
    inflight = new Map<string, Promise<void>>();
  let stopped = false,
    failed = false,
    started = false,
    pumpQueued = false,
    cancelIdle: (() => void) | null = null;

  function unitPicture(unit: CastUnit): Picture {
    const at = unit.key.indexOf(":"),
      kind = unit.key.slice(0, at),
      id = unit.key.slice(at + 1);
    if (kind === "attack") {
      const sheet = ATTACKS[id];
      if (!sheet) throw new Error("no attack sheet for " + id);
      return { map: sheets, id, url: sheet.url };
    }
    return { map: idle, id, url: `/assets/idle/${id}.png` };
  }
  const imageReady = (unit: CastUnit) => {
    const { map, id } = unitPicture(unit);
    return map.has(id);
  };
  const ready = (scene: number) => missingCast(units, done, scene).length === 0;
  function cancelPending() {
    cancelIdle?.();
    cancelIdle = null;
    pumpQueued = false;
  }
  function report(error: unknown) {
    if (failed || stopped) return;
    failed = true;
    cancelPending();
    onError(error);
  }
  function runUnit(unit: CastUnit) {
    if (stopped || failed) return false;
    const build = builders.get(unit.key);
    if (!build) return false;
    try {
      build();
    } catch (error) {
      report(error);
      return false;
    }
    done.add(unit.key);
    return true;
  }
  function schedulePump() {
    if (stopped || failed || pumpQueued || done.size >= units.length) return;
    pumpQueued = true;
    let idleId: number | undefined,
      timerId: ReturnType<typeof setTimeout> | undefined,
      finished = false;
    const run = () => {
      if (finished) return;
      finished = true;
      if (idleId !== undefined) cancelIdleCallback(idleId);
      clearTimeout(timerId);
      pumpQueued = false;
      cancelIdle = null;
      pump();
    };
    if (typeof requestIdleCallback === "function") idleId = requestIdleCallback(run, { timeout: 100 });
    // the timer keeps the build moving when the page is busy enough that idle callbacks never run
    timerId = setTimeout(run, 0);
    cancelIdle = () => {
      finished = true;
      if (idleId !== undefined) cancelIdleCallback(idleId);
      clearTimeout(timerId);
      pumpQueued = false;
    };
  }
  function pump() {
    if (stopped || failed) return;
    const until = performance.now() + 24; // one short slice, then hand the main thread back
    for (;;) {
      const unit = nextCastUnit(units, done, progress(), imageReady);
      if (!unit) return;
      if (!runUnit(unit)) return;
      if (performance.now() >= until) break;
    }
    schedulePump();
  }
  /** Requests each picture once; each returned promise resolves once that picture has settled. */
  function requestPictures(targets: Picture[], after?: () => void): Promise<void>[] {
    const pending: Promise<void>[] = [];
    for (const target of targets) {
      if (target.map.has(target.id) || requested.has(target.url)) {
        // an already-started load is still in flight: hand its promise back so callers can await it
        const started = inflight.get(target.url);
        if (started) pending.push(started);
        continue;
      }
      requested.add(target.url);
      const loadPromise = load(target.url)
        .then(
          (img) => {
            if (stopped || failed) return;
            target.map.set(target.id, img);
            after?.();
          },
          () => report(undefined),
        )
        .finally(() => {
          inflight.delete(target.url);
        });
      inflight.set(target.url, loadPromise);
      pending.push(loadPromise);
    }
    return pending;
  }
  function restTargets(): Picture[] | undefined {
    const targets: Picture[] = [];
    for (const unit of units) {
      if (done.has(unit.key)) continue;
      try {
        targets.push(unitPicture(unit));
      } catch (error) {
        report(error);
        return undefined;
      }
    }
    return targets;
  }
  /** Starts loading the rest of the cast's pictures without building; startRest() builds once it is called. */
  function prefetch() {
    if (stopped || failed) return;
    const targets = restTargets();
    if (!targets) return;
    requestPictures(targets, () => {
      if (started) schedulePump();
    });
  }
  function startRest() {
    if (stopped || failed) return;
    started = true;
    const targets = restTargets();
    if (!targets) return;
    requestPictures(targets, () => schedulePump());
    schedulePump();
  }
  /** Reduced motion: load every picture and build every unit in order, yielding between builds. */
  async function loadAll() {
    if (stopped || failed) return;
    const targets: Picture[] = [];
    for (const unit of units) {
      try {
        targets.push(unitPicture(unit));
      } catch (error) {
        report(error);
        return;
      }
    }
    await Promise.all(requestPictures(targets));
    for (const unit of units) {
      if (stopped || failed) return;
      await new Promise<void>((go) => setTimeout(go)); // lets the page answer between heavy builds
      if (stopped || failed) return;
      if (done.has(unit.key)) continue;
      runUnit(unit);
    }
  }
  function stop() {
    stopped = true;
    cancelPending();
  }
  return { done, ready, prefetch, startRest, loadAll, stop };
}
