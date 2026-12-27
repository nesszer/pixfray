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
