// Pins the automatic cutout's score on the picture set in tests/fixtures/cutout/ (scripts/cutout-set.ts), so a change
// to subjectMask can't make cutouts worse unnoticed. Raise the pin with `node scripts/sprite-score.ts
// --write-baseline` in the same PR when a change improves it. Its own file because png-io needs Node's Buffer types
// (tsconfig.node-dom.json).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { TAP_CUT } from "../src/spritify.ts";
import {
  CUTOUT_DIR,
  GROUPS,
  iou,
  loadSet,
  readBaseline,
  regressions,
  summarize,
  type PictureScore,
} from "../scripts/lib/cutout-score.ts";
import { scoreInThreads } from "../scripts/lib/cutout-threads.ts";

// how far a mean may slip below the pin (float noise across machines), and the per-picture drop the message names
const SLACK = 0.01,
  NAMED_DROP = 0.05;

test("cutout score set: 20-30 pictures, every group at least 3, inputs opaque and at most 512 px", () => {
  const set = loadSet();
  assert.ok(set.length >= 20 && set.length <= 30, `${set.length} pictures`);
  for (const g of GROUPS)
    assert.ok(set.filter((p) => p.entry.group === g).length >= 3, `group ${g} has fewer than 3 pictures`);
  for (const { entry, img, truth } of set) {
    assert.ok(Math.max(img.width, img.height) <= 512, entry.name);
    assert.ok(/^(public domain|cc0)/i.test(entry.license), `${entry.name}: license ${entry.license}`);
    assert.equal(entry.expected_whole, entry.mask_method === "whole", entry.name);
    if (entry.expected_whole)
      assert.ok(
        truth.every((v) => v === 1),
        `${entry.name}: whole truth`,
      );
    else assert.ok(truth.some((v) => v === 1) && truth.some((v) => v === 0), `${entry.name}: truth is all one value`);
  }
});

test("cutout score: IoU counts the overlap over the union, and two empty masks agree", () => {
  assert.equal(iou(Uint8Array.from([1, 1, 0, 0]), Uint8Array.from([1, 0, 1, 0])), 1 / 3);
  assert.equal(iou(new Uint8Array(4), new Uint8Array(4)), 1);
});

test("cutout score: subjectMask stays at or above the pinned baseline", async () => {
  const base = readBaseline();
  const scores: PictureScore[] = await scoreInThreads();
  const sum = summarize(scores);
  const fell = regressions(scores, base, NAMED_DROP);
  const why = `${fell.length ? "fell by more than " + NAMED_DROP + ": " + fell.join(", ") : "no single picture fell by more than " + NAMED_DROP}`;
  assert.equal(sum.total, base.total, "the set changed: rewrite the baseline with --write-baseline");
  assert.ok(sum.mean_iou >= base.mean_iou - SLACK, `mean IoU ${sum.mean_iou.toFixed(3)} < ${base.mean_iou}; ${why}`);
  assert.ok(
    sum.subject_mean_iou >= base.subject_mean_iou - SLACK,
    `subject mean IoU ${sum.subject_mean_iou.toFixed(3)} < ${base.subject_mean_iou}; ${why}`,
  );
  assert.ok(sum.whole_right >= base.whole_right, `whole decisions ${sum.whole_right} < ${base.whole_right}; ${why}`);
});

test("cutout score: the checked-in tap run covers every subject picture against the current baseline", () => {
  // our own file, written by `node scripts/sprite-score-tap.ts --write tests/fixtures/cutout/tap-scores.json`
  const run = JSON.parse(readFileSync(path.join(CUTOUT_DIR, "tap-scores.json"), "utf8")) as {
    ships: { mask: string; cut: number };
    per_picture: { name: string; baseline: number; raw: number }[];
  };
  assert.deepEqual(run.ships, { mask: "raw", cut: TAP_CUT }, "the run scores the cut the fighter page uses");
  const base = readBaseline(),
    subjects = loadSet().filter((p) => !p.entry.expected_whole);
  assert.deepEqual(
    run.per_picture.map((r) => r.name),
    subjects.map((p) => p.entry.name),
  );
  for (const r of run.per_picture) {
    assert.equal(r.baseline, base.per_picture[r.name], `${r.name}: rerun the tap score after a baseline change`);
    assert.ok(r.raw >= 0 && r.raw <= 1, r.name);
  }
});
