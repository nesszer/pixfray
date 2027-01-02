// The loose cubes on /start (src/start-props.ts): only cubes that moved are sent to the graphics card, and what the
// card holds after many mixed steps must be the full matrix array.
import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { buildCubes } from "../src/start-props.ts";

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

const tint = new THREE.Color(0xffc850);
const point = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

test("no cubes in the air sends nothing; one moving cube sends only its span", () => {
  const cubes = buildCubes(40, false),
    attr = cubes.mesh.instanceMatrix,
    sent: Sent = { copy: null, version: 0, lastBytes: 0, partial: 0 };
  draw(attr, sent);
  cubes.move(0.016);
  draw(attr, sent);
  assert.equal(sent.version, attr.version);
  const version = attr.version;
  cubes.toss(point(0, 1, 0), [0, 2, 0], 0.08, 2, tint);
  cubes.move(0.016);
  assert.equal(attr.updateRanges.length, 1);
  assert.equal(attr.updateRanges[0]?.count, 16);
  draw(attr, sent);
  assert.equal(sent.lastBytes, 64);
  assert.deepEqual(sent.copy, attr.array);
  assert.ok(attr.version > version);
});

test("sent ranges rebuild the full buffer after many mixed steps", () => {
  const cubes = buildCubes(40, false),
    attr = cubes.mesh.instanceMatrix,
    sent: Sent = { copy: null, version: 0, lastBytes: 0, partial: 0 };
  let partialDraws = 0;
  const drawNow = () => {
    const before = sent.partial;
    draw(attr, sent);
    if (sent.partial > before) partialDraws++;
    assert.deepEqual(sent.copy, attr.array);
  };
  drawNow();
  let n = 0;
  for (let i = 0; i < 60; i++) {
    if (i % 3 === 0) cubes.toss(point(i * 0.05, 1, 0), [0.4, 2, -0.3], 0.07, 0.4 + (i % 5) * 0.2, tint);
    if (i % 5 === 0) cubes.burst(0, 1, 0, 4, 2, [0xffd070, 0xffb040], 0.05);
    if (i % 7 === 0) cubes.send(point(-1, 1, 0), point(1, 0.5, 0.3), 0.6, 0.08, 0xffc850);
    cubes.move(0.03 + (i % 4) * 0.01);
    drawNow();
  }
  // let them all fall and die
  for (let i = 0; i < 120; i++) {
    cubes.move(0.08);
    drawNow();
  }
  assert.ok(partialDraws > 10, "partial uploads: " + partialDraws);
  const version = attr.version;
  cubes.move(0.1);
  drawNow();
  assert.equal(attr.version, version, "nothing live: nothing sent");
  // two moves before one draw: both spans must reach the card
  cubes.toss(point(0, 1, 0), [0, 1, 0], 0.08, 2, tint);
  cubes.move(0.02);
  cubes.toss(point(1, 1, 0), [0, 1, 0], 0.08, 2, tint);
  cubes.move(0.02);
  assert.equal(attr.updateRanges.length, 1, "one range that covers both, so a hidden mesh never collects a list");
  drawNow();
  assert.deepEqual(sent.copy, attr.array);
});

test("a cube that dies gets its last zero-size write sent", () => {
  const cubes = buildCubes(8, false),
    attr = cubes.mesh.instanceMatrix,
    sent: Sent = { copy: null, version: 0, lastBytes: 0, partial: 0 };
  draw(attr, sent);
  cubes.toss(point(0, 1, 0), [0, 0, 0], 0.08, 0.05, tint);
  cubes.move(0.02);
  draw(attr, sent);
  assert.deepEqual(sent.copy, attr.array);
  cubes.move(0.05); // dies this step
  draw(attr, sent);
  assert.deepEqual(sent.copy, attr.array);
  for (const i of [0, 5, 10]) assert.ok(Math.abs(attr.array[i] ?? 1) < 1e-6, "zero scale at " + i);
  const version = attr.version;
  cubes.move(0.05);
  draw(attr, sent);
  assert.equal(attr.version, version);
});
