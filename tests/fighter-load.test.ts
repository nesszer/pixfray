// The fighter page's load: signed-in reads start from the session answer, access doesn't hold up Save, and an
// identical channel catalog doesn't rebuild the grid.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { applyAccessLater, catalogOrStatic, sameCatalog, startSignedInLoads } from "../src/dashboard/load.ts";

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

test("signed-in reads start as soon as the session says someone is signed in", async () => {
  const session = deferred<{ ok: boolean; data?: { user?: { id: string; login: string } | null } | null }>();
  let profiles = 0,
    accesses = 0;
  const started = startSignedInLoads(session.promise, () => {
    profiles++;
    accesses++;
    return { profile: Promise.resolve("profile"), access: Promise.resolve("access") };
  });
  assert.deepEqual([profiles, accesses], [0, 0], "nothing starts before the session answers");
  session.resolve({ ok: true, data: { user: { id: "1", login: "alice" } } });
  const loads = await started;
  assert.deepEqual([profiles, accesses], [1, 1]);
  assert.ok(loads);
  assert.equal(await loads.profile, "profile");
  assert.equal(await loads.access, "access");
});

test("signed-out and failed sessions start no profile or access request", async () => {
  for (const answer of [
    { ok: true, data: { user: null } },
    { ok: false, data: { error: "bad" } },
  ]) {
    let started = 0;
    const loads = await startSignedInLoads(Promise.resolve(answer), () => {
      started++;
      return { profile: Promise.resolve(null), access: Promise.resolve(null) };
    });
    assert.equal(loads, null);
    assert.equal(started, 0);
  }
});

test("a failed profile answer still lets access update the admin link when it arrives", async () => {
  const link = { hidden: true };
  const access = deferred<{ ok: boolean; data?: { canManage?: boolean } | null }>();
  const pending = applyAccessLater(access.promise, link);
  await Promise.resolve();
  assert.equal(link.hidden, true, "the link waits for the access answer");
  access.resolve({ ok: false, data: null });
  await pending;
  assert.equal(link.hidden, true, "a 401 leaves the link hidden");
  const shown = applyAccessLater(Promise.resolve({ ok: true, data: { canManage: true } }), link);
  await shown;
  assert.equal(link.hidden, false);
  const hidden = applyAccessLater(Promise.resolve({ ok: true, data: { canManage: false } }), link);
  await hidden;
  assert.equal(link.hidden, true);
});

test("the channel catalog skips the grid build only when it has the same entries as the static list", () => {
  const early = [{ id: "player", label: "Player", frames: [1, 2] }];
  assert.equal(sameCatalog(early, [{ id: "player", label: "Player", frames: [1, 2] }]), true);
  assert.equal(sameCatalog(early, [...early, { id: "c-robot", custom: true }]), false, "a channel original differs");
  assert.equal(sameCatalog(early, [{ id: "player", label: "Changed", frames: [1, 2] }]), false);
  assert.equal(sameCatalog(early, []), false);
});

test("the channel catalog falls back to the static list only when it fails or is empty", async () => {
  let staticCalls = 0;
  const staticList = () => {
    staticCalls++;
    return Promise.resolve({ ok: true, data: [{ id: "static" }] });
  };
  assert.deepEqual(await catalogOrStatic(Promise.resolve({ ok: true, data: [{ id: "channel" }] }), staticList), [
    { id: "channel" },
  ]);
  assert.equal(staticCalls, 0, "a working channel catalog never fetches the static list");
  assert.deepEqual(await catalogOrStatic(Promise.resolve({ ok: false }), staticList), [{ id: "static" }]);
  assert.deepEqual(await catalogOrStatic(Promise.resolve({ ok: true, data: [] }), staticList), [{ id: "static" }]);
  assert.equal(staticCalls, 2);
  assert.equal(
    await catalogOrStatic(Promise.resolve({ ok: false }), () => Promise.resolve({ ok: false })),
    null,
    "both lists failing leaves no catalog",
  );
});

test("the fighter page draws once from the channel catalog and starts 3D and voxel thumbnails after first paint", () => {
  const src = fs.readFileSync("src/dashboard.ts", "utf8");
  const state = fs.readFileSync("src/dashboard/state.ts", "utf8");
  const thumb = fs.readFileSync("src/dashboard/thumb.ts", "utf8");
  assert.match(src, /startSignedInLoads\(sessionCall/);
  assert.match(src, /catalogOrStatic(?:<[^>]+>)?\(catalog, \(\) => api\("\/assets\/characters\.json"\)\)/);
  assert.doesNotMatch(src, /const early = await api\("\/assets\/characters\.json"\)/);
  assert.doesNotMatch(src, /earlyCatalog/);
  assert.match(src, /renderAll\(\);\s*\/\/[^\n]*\n\s*startFighter3d\(\);\s*startVoxThumb\(\);/);
  assert.match(src, /void applyAccessLater\(signedInLoaded\.access, \$<HTMLElement>\("#admin-link"\)\);/);
  assert.doesNotMatch(src, /await Promise\.all\(\[\s*loadProfile\(\)/);
  assert.match(state, /export function startFighter3d\(\)[\s\S]*import\("\.\.\/fighter3d\.ts"\)/);
  assert.match(thumb, /export function startVoxThumb\(\)[\s\S]*import\("\.\.\/voxthumb\.ts"\)/);
  assert.doesNotMatch(state, /^import (?!type ).*from "\.\.\/fighter3d\.ts";/m);
  assert.doesNotMatch(thumb, /^import (?!type ).*from "\.\.\/voxthumb\.ts";/m);
});
