// The fighter page's load: signed-in reads start from the session answer, access doesn't hold up Save, and an
// identical channel catalog doesn't rebuild the grid.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { applyAccessLater, sameCatalog, startSignedInLoads } from "../src/dashboard/load.ts";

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

test("the fighter page starts the signed-in reads from the session and skips a matching grid build", () => {
  const src = fs.readFileSync("src/dashboard.ts", "utf8");
  assert.match(src, /startSignedInLoads\(sessionCall/);
  assert.match(src, /if \(!gridAlreadyDrawn\) renderCharacters\(\);/);
  assert.match(src, /void applyAccessLater\(signedInLoaded\.access, \$<HTMLElement>\("#admin-link"\)\);/);
  assert.doesNotMatch(src, /await Promise\.all\(\[\s*loadProfile\(\)/);
});
