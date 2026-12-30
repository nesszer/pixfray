// The onboarding arena's pure 3D rules: light levels, torch placement, camera framing and name tags clear of the card.
import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import {
  avoidPanel,
  buildPactTorches,
  createArenaLighting,
  frameOnboarding,
  ONBOARD_LEVELS,
  stepLight,
  TORCH_SPOTS_DESKTOP,
  TORCH_SPOTS_PHONE,
  torchSpots,
} from "../src/start-onboarding-3d.ts";
import { addNightLights, buildIsland, buildIslets, buildLanterns, buildSky } from "../src/intro/world.ts";

test("ONBOARD_LEVELS brightens from dark to sealed", () => {
  assert.equal(ONBOARD_LEVELS.length, 5);
  const keys = [
    "hemi",
    "cool",
    "key",
    "rim",
    "env",
    "skyMul",
    "moon",
    "rune",
    "lanternFlame",
    "lanternCone",
    "torchLight",
    "litTorches",
  ] as const;
  for (let i = 1; i < ONBOARD_LEVELS.length; i++) {
    const before = ONBOARD_LEVELS[i - 1]!; // in range
    const after = ONBOARD_LEVELS[i]!; // in range
    for (const key of keys) assert.ok(after[key] >= before[key], `${key} rises at level ${i}`);
  }
  const dark = ONBOARD_LEVELS[0]!; // in range
  assert.equal(dark.litTorches, 0);
  assert.equal(dark.lanternCone, 0);
  assert.ok(dark.hemi < 0.1 && dark.key < 0.2, "level 0 is dark");
  for (const level of [1, 2, 3] as const) assert.equal(ONBOARD_LEVELS[level]!.litTorches, level); // in range
  const sealed = ONBOARD_LEVELS[4]!; // in range
  assert.equal(sealed.litTorches, 3);
  assert.ok(sealed.lanternCone > 0 && sealed.lanternFlame > 2, "sealed lights the ring lanterns");
  assert.ok(sealed.key > 2 && sealed.rune > 1 && sealed.skyMul >= 1, "sealed is full brightness");
  for (const key of ["hemi", "cool", "key", "rim"] as const) {
    assert.ok(ONBOARD_LEVELS[2]![key] >= ONBOARD_LEVELS[1]![key] * 1.5, `${key} jumps clearly at level 2`); // in range
    assert.ok(ONBOARD_LEVELS[3]![key] >= ONBOARD_LEVELS[2]![key] * 1.3, `${key} jumps clearly at level 3`); // in range
    assert.ok(ONBOARD_LEVELS[4]![key] >= ONBOARD_LEVELS[3]![key] * 1.2, `${key} jumps clearly at level 4`); // in range
  }
});

test("stepLight snaps under calm and eases without overshoot otherwise", () => {
  assert.equal(stepLight(0, 3, 0, true), 3);
  assert.equal(stepLight(4, 0, 0, true), 0);
  assert.equal(stepLight(0, 3, 0, false), 0);
  let current = 0;
  for (let i = 0; i < 120; i++) {
    const next = stepLight(current, 4, 1 / 60, false);
    assert.ok(next >= current && next <= 4, `stays between ${current} and 4`);
    current = next;
  }
  assert.ok(current > 3.9 && current < 4, "settles near the target: " + current);
  let down = 4;
  for (let i = 0; i < 120; i++) {
    const next = stepLight(down, 0, 1 / 60, false);
    assert.ok(next <= down && next >= 0, "never below 0");
    down = next;
  }
  assert.ok(down > 0 && down < 0.1, "settles near 0: " + down);
});

test("torch rows: one tall desktop row and one lower phone row, chosen by the portrait test", () => {
  assert.equal(torchSpots(false), TORCH_SPOTS_DESKTOP);
  assert.equal(torchSpots(true), TORCH_SPOTS_PHONE);
  for (const spots of [TORCH_SPOTS_DESKTOP, TORCH_SPOTS_PHONE]) {
    assert.equal(spots.length, 3);
    const [left, mid, right] = spots;
    assert.ok(left && mid && right); // exactly three
    assert.equal(left.x, -right.x);
    assert.equal(mid.x, 0);
    assert.equal(left.z, right.z);
    assert.equal(left.z, mid.z);
    assert.equal(left.shaftH, right.shaftH);
    assert.equal(left.flameY, right.flameY);
    assert.equal(left.lightY, right.lightY);
    assert.equal(left.distance, right.distance);
  }
  assert.ok(TORCH_SPOTS_DESKTOP[0]!.shaftH > TORCH_SPOTS_PHONE[0]!.shaftH, "desktop torches stand taller"); // in range
  assert.ok(TORCH_SPOTS_DESKTOP[0]!.flameY > TORCH_SPOTS_PHONE[0]!.flameY, "desktop flames sit higher"); // in range
});

function onboardCamera(W: number, H: number) {
  const tall = W / H < 0.8,
    camera = new THREE.PerspectiveCamera(tall ? 52 : 36, W / H, 0.1, 200),
    pos = new THREE.Vector3(),
    look = new THREE.Vector3();
  frameOnboarding(camera, pos, look, W, H, 0, 0, true, { x: 0, y: 0, sx: 0, sy: 0 }, 0);
  camera.updateMatrixWorld();
  return camera;
}

function project(camera: THREE.PerspectiveCamera, W: number, H: number, x: number, y: number, z: number) {
  const p = new THREE.Vector3(x, y, z).project(camera);
  return { x: (p.x * 0.5 + 0.5) * W, y: (0.5 - p.y * 0.5) * H };
}

test("camera projects torch flames and the ring into place at every onboarding size", () => {
  for (const { W, H } of [
    { W: 1280, H: 720 },
    { W: 1440, H: 900 },
    { W: 390, H: 700 },
    { W: 390, H: 844 },
  ]) {
    const tall = W / H < 0.8,
      camera = onboardCamera(W, H),
      spots = torchSpots(tall),
      flames = spots.map((s) => project(camera, W, H, s.x, s.flameY, s.z));
    if (!tall) {
      const xs = flames.map((p) => (p.x / W) * 100);
      assert.ok(xs[0]! >= 20 && xs[0]! <= 25, `${W}x${H}: left flame at ${xs[0]}%`); // in range: three torches
      assert.ok(xs[1]! >= 48 && xs[1]! <= 52, `${W}x${H}: middle flame at ${xs[1]}%`); // in range: three torches
      assert.ok(xs[2]! >= 75 && xs[2]! <= 80, `${W}x${H}: right flame at ${xs[2]}%`); // in range: three torches
      for (const [i, p] of flames.entries()) {
        const y = (p.y / H) * 100;
        assert.ok(y >= 10 && y <= 19, `${W}x${H}: flame ${i} centre at ${y}% down`);
        assert.ok(y < 26, `${W}x${H}: flame ${i} above the name tags`);
        const spot = spots[i]!; // in range: spots has three entries
        const bottom = project(camera, W, H, spot.x, spot.flameY - 0.31, spot.z);
        if (H === 720) {
          const panelTop = (H - 460) / 2;
          assert.ok(bottom.y < panelTop, `${W}x${H}: flame ${i} clears the tallest panel (${bottom.y} < ${panelTop})`);
        }
      }
    } else {
      const xs = flames.map((p) => (p.x / W) * 100);
      assert.ok(Math.abs(xs[1]! - 50) <= 1, `${W}x${H}: middle flame at ${xs[1]}%`); // in range: three torches
      if (H === 700) {
        assert.ok(xs[0]! >= 10 && xs[0]! <= 15, `${W}x${H}: left flame at ${xs[0]}%`); // in range: three torches
        assert.ok(xs[2]! >= 85 && xs[2]! <= 90, `${W}x${H}: right flame at ${xs[2]}%`); // in range: three torches
      }
      for (const [i, spot] of spots.entries()) {
        const head = project(camera, W, H, 1.45, 2.6, 0.2),
          bottom = project(camera, W, H, spot.x, spot.flameY - 0.31, spot.z);
        assert.ok(bottom.y < head.y, `${W}x${H}: flame ${i} stays above the fighter's head`);
        const top = project(camera, W, H, spot.x, spot.flameY + 0.31, spot.z);
        assert.ok(top.y > H * 0.56, `${W}x${H}: flame ${i} stays below the panel`);
        for (const dx of [-0.17, 0.17])
          for (const dy of [-0.31, 0.31]) {
            const corner = project(camera, W, H, spot.x + dx, spot.flameY + dy, spot.z);
            assert.ok(corner.x >= 0 && corner.x <= W, `${W}x${H}: flame ${i} fully inside ${W} px (${corner.x})`);
          }
      }
    }
    const ring: { x: number; y: number }[] = [];
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * Math.PI * 2;
      ring.push(project(camera, W, H, Math.cos(a) * 2.66, 0.006, Math.sin(a) * 2.66));
    }
    const minX = Math.min(...ring.map((p) => p.x)),
      maxX = Math.max(...ring.map((p) => p.x)),
      minY = Math.min(...ring.map((p) => p.y)),
      maxY = Math.max(...ring.map((p) => p.y)),
      width = maxX - minX,
      height = maxY - minY;
    assert.ok(width >= height * 1.5, `${W}x${H}: the ring reads as a wide ellipse (${width}x${height})`);
    assert.ok(height >= width * 0.25, `${W}x${H}: the ring is not edge-on (${width}x${height})`);
    assert.ok(minY > H * 0.5 && maxY < H, `${W}x${H}: the ring lies under the fighters (${minY}..${maxY})`);
  }
});

test("onboarding dark hides the glowing island veins, lanterns and islet stones, then relights them", () => {
  const scene = new THREE.Scene(),
    island = buildIsland(),
    lanterns = buildLanterns(),
    islets = buildIslets(),
    sky = buildSky(),
    torches = buildPactTorches(),
    lights = addNightLights(scene, { hemi: 0.7, cool: 0.8, key: 2, rim: 1.6, shadowMap: 64, shadowBox: {} });
  assert.equal(island.userData.vein.value, 1, "the home page keeps its glowing veins");
  assert.equal(islets.vein.value, 1, "the home page keeps its islet glow");
  assert.equal(islets.lampMat.emissiveIntensity, 1.8, "the home page keeps its islet lamps");
  const lighting = createArenaLighting({ scene, lights, sky, lanterns, island, islets, torches }, 0, true);
  lighting.apply(0, 0, 0);
  assert.equal(island.userData.vein.value, 0, "dark hides the glowing veins");
  assert.equal(island.userData.ringMat.envMapIntensity, 0, "dark hides the ring's glow");
  assert.equal(islets.vein.value, 0, "dark hides the islet glow");
  assert.equal(islets.lampMat.emissiveIntensity, 0, "dark hides the islet lantern stones");
  assert.equal(lanterns.cone.uniforms.uA.value, 0, "dark hides the lantern cones");
  for (const flame of lanterns.flames)
    assert.equal(flame.mesh.material.emissiveIntensity, 0, "dark hides lantern flames");
  lighting.setLevel(4);
  lighting.apply(0, 0, 0);
  assert.equal(island.userData.vein.value, 1, "the sealed arena lights the veins");
  assert.equal(islets.vein.value, 1, "the sealed arena lights the islets");
  assert.equal(islets.lampMat.emissiveIntensity, 1.8, "the sealed arena lights the islet lantern stones");
});

test("avoidPanel leaves clear tags alone and shifts overlapping ones clear", () => {
  const panel = { left: 400, right: 800, top: 100, bottom: 500 };
  assert.deepEqual(avoidPanel(200, 220, 80, 30, 1200, 60, panel), { x: 200, y: 220, visible: true });
  // clamped into the stage and below the header
  assert.deepEqual(avoidPanel(-20, 20, 80, 30, 1200, 60, panel), { x: 40, y: 90, visible: true });
  // overlapping the left half shifts left, keeping an 8 px gap
  const left = avoidPanel(450, 250, 80, 30, 1200, 60, panel);
  assert.equal(left.visible, true);
  assert.equal(left.x, 400 - 8 - 40);
  assert.ok(400 - (left.x + 40) >= 8);
  // overlapping the right half shifts right, keeping an 8 px gap
  const right = avoidPanel(760, 250, 80, 30, 1200, 60, panel);
  assert.equal(right.visible, true);
  assert.equal(right.x, 800 + 8 + 40);
  assert.ok(right.x - 40 - 800 >= 8);
  // a full-width panel on a phone hides a tag that cannot clear it
  const phone = avoidPanel(200, 180, 80, 30, 400, 60, { left: 0, right: 400, top: 100, bottom: 500 });
  assert.equal(phone.visible, false);
  // an empty panel changes nothing
  assert.deepEqual(avoidPanel(200, 220, 80, 30, 1200, 60, { left: 0, right: 0, top: 0, bottom: 0 }), {
    x: 200,
    y: 220,
    visible: true,
  });
});
