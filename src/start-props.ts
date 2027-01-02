// The loose parts of the 3D arena on /start: flying cubes, the slash, the shockwave, the loot chest and the raid's trails.
// src/start-scene.ts moves them. Every `!` below reads an index inside a list this file filled.
import * as THREE from "three";
import { glow } from "./intro/world.ts";

export const clamp = (x: number) => Math.min(1, Math.max(0, x));
export const ease = (t: number) => t * t * (3 - 2 * t);
export const easeOut = (t: number) => 1 - (1 - t) ** 3;
/** How far x is from a to b, 0 to 1. */
export const range = (x: number, a: number, b: number) => clamp((x - a) / (b - a));
export const between = (a: number, b: number) => a + Math.random() * (b - a);

const CUBE = new THREE.BoxGeometry(1, 1, 1),
  m4 = new THREE.Matrix4(),
  q4 = new THREE.Quaternion(),
  e3 = new THREE.Euler(),
  s3 = new THREE.Vector3(),
  color = new THREE.Color();

type Bit = {
  p: THREE.Vector3;
  v: THREE.Vector3;
  turn: THREE.Vector3;
  size: number;
  left: number; // seconds to live
  path: { from: THREE.Vector3; to: THREE.Vector3; t: number; span: number } | null; // loot flies to a chatter instead of falling
};
export type Cubes = ReturnType<typeof buildCubes>;
/** A pool of loose cubes for hits, knockouts, landings and loot. The oldest is reused when all are in the air. */
export function buildCubes(max: number, shadows: boolean) {
  const mesh = new THREE.InstancedMesh(CUBE, new THREE.MeshStandardMaterial({ roughness: 0.5 }), max);
  mesh.frustumCulled = false;
  mesh.castShadow = shadows;
  const pool: Bit[] = Array.from({ length: max }, () => ({
    p: new THREE.Vector3(),
    v: new THREE.Vector3(),
    turn: new THREE.Vector3(),
    size: 0,
    left: 0,
    path: null,
  }));
  for (let i = 0; i < max; i++) {
    mesh.setMatrixAt(i, m4.makeScale(0, 0, 0));
    mesh.setColorAt(i, color.set(0xffffff));
  }
  let next = 0;
  function add(x: number, y: number, z: number, size: number, left: number, tint: THREE.Color): Bit {
    const i = next++ % max,
      b = pool[i]!; // in range
    b.p.set(x, y, z);
    b.v.set(0, 0, 0);
    b.turn.set(between(0, 6), between(0, 6), between(0, 6));
    b.size = size;
    b.left = left;
    b.path = null;
    mesh.setColorAt(i, tint);
    mesh.instanceColor!.needsUpdate = true; // setColorAt above created it
    return b;
  }
  /** One cube thrown at a speed. */
  function toss(at: THREE.Vector3, speed: [number, number, number], size: number, left: number, tint: THREE.Color) {
    add(at.x, at.y, at.z, size, left, tint).v.set(...speed);
  }
  /** Cubes thrown up and out of one point, with push along x. */
  function burst(x: number, y: number, z: number, n: number, power: number, tints: number[], size = 0.06, push = 0) {
    for (let i = 0; i < n; i++) {
      const a = between(0, 6.28),
        k = between(0.2, 1) * power;
      const b = add(x, y, z, size * between(0.6, 1.5), between(0.8, 2.2), color.set(tints[i % tints.length]!)); // in range
      b.v.set(Math.cos(a) * k + push, between(0.2, 1.2) * power, Math.sin(a) * k);
    }
  }
  /** One cube that arcs from a point to another in span seconds. */
  function send(from: THREE.Vector3, to: THREE.Vector3, span: number, size: number, tint: number) {
    add(from.x, from.y, from.z, size, 3, color.set(tint)).path = { from, to, t: 0, span };
  }
  function move(dt: number) {
    let lo = max,
      hi = -1;
    for (let i = 0; i < max; i++) {
      const b = pool[i]!; // in range
      if (b.left <= 0) continue;
      b.left -= dt;
      let spin: number;
      if (b.path) {
        b.path.t += dt;
        const k = clamp(b.path.t / b.path.span);
        b.p.lerpVectors(b.path.from, b.path.to, ease(k));
        b.p.y += Math.sin(k * Math.PI) * 1.9;
        if (k === 1) b.left = 0;
        spin = b.path.t * 6;
      } else {
        b.v.y -= 9.5 * dt;
        b.p.addScaledVector(b.v, dt);
        // it bounces on the ring's floor and falls past its edge
        if (b.p.y < b.size / 2 && b.p.y > -0.6 && Math.hypot(b.p.x, b.p.z) < 3.6) {
          b.p.y = b.size / 2;
          b.v.set(b.v.x * 0.7, b.v.y * -0.42, b.v.z * 0.7);
        }
        spin = b.v.length() * 0.6 * b.left;
      }
      q4.setFromEuler(e3.set(b.turn.x + spin, b.turn.y + spin, b.turn.z));
      mesh.setMatrixAt(i, m4.compose(b.p, q4, s3.setScalar(b.left <= 0 ? 0 : b.size * Math.min(1, b.left * 3))));
      if (i < lo) lo = i;
      hi = i;
    }
    if (hi >= 0) {
      const attr = mesh.instanceMatrix;
      // ranges add up until three uploads and clears them, so two moves before one draw both go out
      attr.addUpdateRange(lo * 16, (hi - lo + 1) * 16);
      attr.needsUpdate = true;
    }
  }
  return { mesh, toss, burst, send, move };
}

/** The bright arc of a crit. uP plays it from 0 to 1. */
export function buildSlash() {
  const mesh = new THREE.Mesh(
    new THREE.RingGeometry(0.75, 1.55, 64, 1, -1.35, 2.7),
    glow(
      { uP: { value: 0 } },
      "varying vec2 p; void main(){ p = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }",
      `uniform float uP; varying vec2 p;
      void main(){
        vec2 q = (floor(p / .05) + .5) * .05;
        float a = (atan(q.y, q.x) + 1.35) / 2.7, r = (length(q) - .75) / .8, w = sin(clamp(a,0.,1.) * 3.1416), head = uP * 1.7;
        float on = step(1. - w, r) * smoothstep(head - .8, head - .1, 1. - a) * step(1. - a, head);
        gl_FragColor = vec4(vec3(1.,.87,.63) * on * .75 * (1. - uP * .4), 1.);
      }`,
      THREE.DoubleSide,
    ),
  );
  mesh.visible = false;
  return mesh;
}

/** The ring of light that runs over the floor from a blow or a landing. uP plays it from 0 to 1. */
export function buildWave() {
  return new THREE.Mesh(
    new THREE.PlaneGeometry(9, 9).rotateX(-Math.PI / 2),
    glow(
      { uP: { value: 1 } },
      "varying vec2 p; void main(){ p = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }",
      `uniform float uP; varying vec2 p;
      void main(){
        vec2 q = (floor(p / .07) + .5) * .07; float r = length(q), R = uP * 4.2;
        float a = smoothstep(R - .8, R, r) * step(r, R) * (1. - uP);
        gl_FragColor = vec4(vec3(1.,.25,.042) * a * 1.6, 1.);
      }`,
    ),
  );
}

/** The light trails of the raiders falling in, one each. */
export function buildStreaks(count: number) {
  const geometry = new THREE.BoxGeometry(0.16, 3.4, 0.16),
    material = glow(
      {},
      "varying float y; void main(){ y = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }",
      "varying float y; void main(){ gl_FragColor = vec4(vec3(1.,.62,.25) * pow(1.-y, 2.), 1.); }",
      THREE.DoubleSide,
    );
  return Array.from({ length: count }, () => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.visible = false;
    return mesh;
  });
}

/** The loot chest: a hinged lid, a parachute that folds away and a beam of light when it opens. */
export function buildChest(shadows: boolean) {
  const chest = new THREE.Group(),
    lid = new THREE.Group(),
    chute = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color: 0x7a4620, roughness: 0.75 }),
    dark = new THREE.MeshStandardMaterial({ color: 0x52301a, roughness: 0.8 }),
    brass = new THREE.MeshStandardMaterial({ color: 0xe0b45a, roughness: 0.3, metalness: 0.85 }),
    gold = new THREE.MeshStandardMaterial({ color: 0xffd070, emissive: 0xffa030, emissiveIntensity: 1.6 });
  type Three = [number, number, number];
  const block = (group: THREE.Group, material: THREE.Material, size: Three, at: Three) => {
    const b = new THREE.Mesh(CUBE, material);
    b.scale.set(...size);
    b.position.set(...at);
    b.castShadow = shadows;
    group.add(b);
  };
  for (let i = 0; i < 4; i++) block(chest, i % 2 ? dark : wood, [1.3, 0.155, 0.86], [0, 0.08 + i * 0.16, 0]);
  block(chest, gold, [1.14, 0.06, 0.7], [0, 0.62, 0]);
  for (const x of [-0.52, 0.52]) {
    block(chest, brass, [0.13, 0.66, 0.92], [x, 0.33, 0]);
    block(lid, brass, [0.13, 0.4, 0.92], [x, 0.19, 0.43]);
  }
  lid.position.set(0, 0.65, -0.43);
  block(lid, wood, [1.3, 0.18, 0.86], [0, 0.09, 0.43]);
  block(lid, dark, [1.18, 0.16, 0.7], [0, 0.26, 0.43]);
  block(lid, brass, [0.24, 0.3, 0.08], [0, -0.02, 0.9]);
  chest.add(lid);

  // the canopy: a thin half ball of cubes in ten red and cream wedges
  const cells: { at: Three; red: boolean }[] = [];
  for (let x = -7; x <= 7; x++)
    for (let y = 0; y <= 7; y++)
      for (let z = -7; z <= 7; z++) {
        const r = Math.hypot(x, y * 1.15, z);
        if (r > 6.3 && r < 7.4)
          cells.push({ at: [x, y, z], red: Math.floor((Math.atan2(z, x) / 6.283 + 0.5) * 10) % 2 === 1 });
      }
  const canopy = new THREE.InstancedMesh(
    CUBE,
    new THREE.MeshStandardMaterial({ roughness: 0.8, emissive: 0x2a1408 }),
    cells.length,
  );
  cells.forEach(({ at: [x, y, z], red }, i) => {
    canopy.setMatrixAt(i, m4.makeScale(0.17, 0.17, 0.17).setPosition(x * 0.175, y * 0.175, z * 0.175));
    canopy.setColorAt(i, color.set(red ? 0xd8493a : 0xf2e2c0));
  });
  canopy.castShadow = shadows;
  canopy.position.y = 2.1;
  chute.add(canopy);
  for (const x of [-1, 1])
    for (const z of [-1, 1]) {
      const low = new THREE.Vector3(x * 0.6, 0.7, z * 0.4),
        high = new THREE.Vector3(x * 0.85, 2.15, z * 0.85),
        rope = new THREE.Mesh(CUBE, dark);
      rope.scale.set(0.025, low.distanceTo(high), 0.025);
      rope.position.lerpVectors(low, high, 0.5);
      rope.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), high.clone().sub(low).normalize());
      chute.add(rope);
    }
  chest.add(chute);

  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(1.5, 0.5, 5, 32, 1, true),
    glow(
      { uA: { value: 0 } },
      `varying float y; varying vec3 n, w;
      void main(){ y = uv.y; vec4 mv = modelViewMatrix * vec4(position,1.); n = normalMatrix * normal; w = -mv.xyz; gl_Position = projectionMatrix * mv; }`,
      `uniform float uA; varying float y; varying vec3 n, w;
      void main(){ float f = abs(dot(normalize(n), normalize(w))); gl_FragColor = vec4(vec3(1.,.72,.3) * f * f * pow(1. - y, 1.6) * uA, 1.); }`,
      THREE.DoubleSide,
    ),
  );
  beam.position.y = 3.1;
  chest.add(beam);
  chest.visible = false;
  return { chest, lid, chute, beam };
}
