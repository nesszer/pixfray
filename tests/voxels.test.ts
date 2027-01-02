// The fighters made of cubes (src/intro/voxels.ts): a cube that isn't moving is not written again, so what is on screen
// after many small steps must be what one full rewrite gives.
import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { VoxelFighter } from "../src/intro/voxels.ts";

const COLS = 12,
  ROWS = 20;
const build = (scatter: "rain" | "burst") =>
  new VoxelFighter(
    {
      cols: COLS,
      rows: ROWS,
      cells: Array.from({ length: COLS * ROWS }, (_, i) => {
        const q = i % COLS,
          r = Math.floor(i / COLS);
        return { q, r, color: new THREE.Color(q / COLS, r / ROWS, 0.5), x: q - (COLS - 1) / 2, y: ROWS - 1 - r };
      }),
    },
    { size: 0.05, layers: 5, scatter, seed: 4 },
  );
const matrices = (f: VoxelFighter) => Array.from(f.mesh.instanceMatrix.array);

// What the graphics card holds, replayed from three's updateRanges the way WebGLAttributes.updateBuffer does.
type Sent = { copy: Float32Array | null; version: number; lastBytes: number; partial: number };
const fullUpload = (attr: THREE.BufferAttribute) => attr.array.BYTES_PER_ELEMENT * attr.array.length;
function draw(attr: THREE.BufferAttribute, sent: Sent) {
  if (!sent.copy) {
    sent.copy = new Float32Array(attr.array);
    sent.version = attr.version;
    sent.lastBytes = fullUpload(attr);
    return;
  }
  if (attr.version <= sent.version) {
    sent.lastBytes = 0;
    return;
  }
  let bytes = 0;
  const ranges = attr.updateRanges;
  if (!ranges.length) {
    sent.copy.set(attr.array);
    bytes = fullUpload(attr);
  } else {
    for (const r of ranges) {
      sent.copy.set(attr.array.subarray(r.start, r.start + r.count), r.start);
      bytes += r.count * attr.array.BYTES_PER_ELEMENT;
    }
    attr.clearUpdateRanges();
    if (bytes < fullUpload(attr)) sent.partial++;
  }
  sent.version = attr.version;
  sent.lastBytes = bytes;
}

test("cubes left alone because they rest are where a full rewrite puts them", () => {
  for (const scatter of ["rain", "burst"] as const) {
    const f = build(scatter);
    const steps: [name: string, t: number, hurt: number][] = [];
    for (let i = 0; i <= 10; i++) steps.push(["flying in", i / 10, 0]);
    steps.push(["hit", 1, 0.2], ["hit harder", 1, 0.55], ["healed", 1, 0]);
    steps.push(["falling apart", 0.5, 0], ["gone", 0, 0], ["back", 1, 0]);
    for (const [name, t, hurt] of steps) {
      f.hurt = hurt;
      f.hurtAt = { x: 0.1, y: 0.5 };
      f.update(t);
      const stepped = matrices(f);
      f.update(t, true);
      assert.deepEqual(stepped, matrices(f), scatter + ": " + name);
    }
  }
});

test("a cube in flight stands and turns as three itself would place it", () => {
  const f = build("rain"),
    t = 0.4,
    at = (a: Float32Array, i: number) => new THREE.Vector3().fromArray(a, i * 3),
    written = new THREE.Matrix4();
  f.update(t);
  let flying = 0;
  for (let i = 0; i < f.count; i++) {
    const part = Math.min(1, Math.max(0, (t - f.delay[i]! * 0.55) / 0.45)), // in range: i is below count
      a = 1 - (1 - part) ** 3;
    if (a <= 0 || a >= 1) continue;
    flying++;
    const turn = at(f.spin, i).multiplyScalar(1 - a),
      size = 0.18 + 0.82 * a * a,
      wanted = new THREE.Matrix4().compose(
        at(f.from, i).lerp(at(f.home, i), a),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(turn.x, turn.y, turn.z)),
        new THREE.Vector3(size, size, size),
      );
    f.mesh.getMatrixAt(i, written);
    written.elements.forEach((v, k) => assert.ok(Math.abs(v - wanted.elements[k]!) < 1e-5, "cube " + i)); // 16 each
  }
  assert.ok(flying > 100, flying + " cubes in flight");
});

test("a fighter at rest is not sent to the graphics card again", () => {
  const f = build("burst");
  f.update(1);
  f.hurt = 0.3;
  f.update(1);
  const sent = f.mesh.instanceMatrix.version;
  for (let i = 0; i < 50; i++) {
    f.hurt += 0.00001; // damage easing toward its value for ever
    f.update(1);
  }
  assert.equal(f.mesh.instanceMatrix.version, sent);
  f.hurt = 0.4;
  f.update(1);
  assert.equal(f.mesh.instanceMatrix.version, sent + 1, "a real hit is");
});

test("only the changed span of cubes is sent, and the sent ranges rebuild the full buffer", () => {
  const f = build("rain"),
    attr = f.mesh.instanceMatrix,
    sent: Sent = { copy: null, version: 0, lastBytes: 0, partial: 0 };
  let partialDraws = 0;
  const step = (t: number, force = false) => {
    f.update(t, force);
    const before = sent.partial;
    draw(attr, sent);
    if (sent.partial > before) partialDraws++;
    assert.deepEqual(sent.copy, attr.array);
  };
  // first upload sends the whole buffer
  step(0);
  assert.equal(sent.lastBytes, fullUpload(attr));
  for (let i = 0; i <= 80; i++) step(i / 80);
  for (let i = 0; i < 30; i++) {
    f.hurt = 0.1 + i * 0.01;
    f.hurtAt = { x: 0.05, y: 0.3 };
    step(1);
  }
  for (let i = 0; i < 20; i++) {
    f.hurt += 0.00001;
    step(1);
  }
  f.pointer = { x: 0.05, y: 0.3 };
  for (let i = 0; i < 10; i++) step(1);
  f.pointer = null;
  for (let i = 0; i < 40; i++) step(1 - i / 40);
  for (let i = 0; i <= 40; i++) step(i / 40);
  assert.ok(partialDraws > 10, "partial uploads: " + partialDraws);
  // two updates before one draw: both spans must reach the card
  const sentBefore = sent.version;
  f.hurt = 0.6;
  f.update(1);
  f.hurtAt = { x: -0.05, y: 0.8 };
  f.hurt = 0.2;
  f.update(1);
  assert.equal(attr.updateRanges.length, 1, "one range that covers both, so a hidden mesh never collects a list");
  draw(attr, sent);
  assert.ok(sent.version > sentBefore);
  assert.deepEqual(sent.copy, attr.array);
});

test("a cube that dies gets its last zero-size write sent", () => {
  const f = build("burst"),
    attr = f.mesh.instanceMatrix,
    sent: Sent = { copy: null, version: 0, lastBytes: 0, partial: 0 };
  f.update(0.5);
  draw(attr, sent);
  assert.deepEqual(sent.copy, attr.array);
  f.update(0);
  draw(attr, sent);
  assert.deepEqual(sent.copy, attr.array);
  const zeroed = new Float32Array(16);
  zeroed[15] = 1;
  for (let i = 0; i < f.count; i++) assert.deepEqual(attr.array.subarray(i * 16, i * 16 + 16), zeroed);
});
