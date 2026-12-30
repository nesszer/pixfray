// 3D arena helpers for the onboarding page: dark-to-bright lighting, three pact torches, and name tags that keep
// clear of the centered card. The pure data and math here can be tested without WebGL.
import * as THREE from "three";
import { bevel } from "./intro/bevel.ts";
import { glow } from "./intro/world.ts";

export type LightLevel = 0 | 1 | 2 | 3 | 4;

export type LightPreset = {
  hemi: number;
  cool: number;
  key: number;
  rim: number;
  env: number;
  skyMul: number;
  moon: number;
  rune: number;
  lanternFlame: number;
  lanternCone: number;
  torchLight: number;
  litTorches: number;
  vein: number;
};

// 0 is the dark start; each torch lights the arena a little more; 4 is the sealed, fully lit arena.
export const ONBOARD_LEVELS: readonly LightPreset[] = [
  {
    hemi: 0.08,
    cool: 0.14,
    key: 0.12,
    rim: 0.25,
    env: 0.1,
    skyMul: 0.22,
    moon: 0.35,
    rune: 0,
    lanternFlame: 0,
    lanternCone: 0,
    torchLight: 0,
    litTorches: 0,
    vein: 0,
  },
  {
    hemi: 0.24,
    cool: 0.28,
    key: 0.5,
    rim: 0.55,
    env: 0.22,
    skyMul: 0.42,
    moon: 0.55,
    rune: 0.25,
    lanternFlame: 0,
    lanternCone: 0,
    torchLight: 22,
    litTorches: 1,
    vein: 0.18,
  },
  {
    hemi: 0.62,
    cool: 0.68,
    key: 1.45,
    rim: 1.25,
    env: 0.4,
    skyMul: 0.68,
    moon: 0.74,
    rune: 0.55,
    lanternFlame: 0,
    lanternCone: 0,
    torchLight: 22,
    litTorches: 2,
    vein: 0.45,
  },
  {
    hemi: 1.05,
    cool: 1.1,
    key: 2.35,
    rim: 1.9,
    env: 0.58,
    skyMul: 0.92,
    moon: 0.9,
    rune: 0.95,
    lanternFlame: 0,
    lanternCone: 0,
    torchLight: 24,
    litTorches: 3,
    vein: 0.72,
  },
  {
    hemi: 1.45,
    cool: 1.5,
    key: 3.15,
    rim: 2.45,
    env: 0.78,
    skyMul: 1.15,
    moon: 1,
    rune: 1.45,
    lanternFlame: 2.8,
    lanternCone: 0.16,
    torchLight: 28,
    litTorches: 3,
    vein: 1,
  },
];

export type TorchSpot = {
  x: number;
  z: number;
  shaftH: number;
  flameY: number;
  lightY: number;
  distance: number;
};

// One row of tall torches behind the fighters on desktop: all three flames sit in the free sky above the card.
export const TORCH_SPOTS_DESKTOP: readonly TorchSpot[] = [
  { x: -3.6, z: -2, shaftH: 3.4, flameY: 3.7, lightY: 3.8, distance: 16 },
  { x: 0, z: -2, shaftH: 3.4, flameY: 3.7, lightY: 3.8, distance: 16 },
  { x: 3.6, z: -2, shaftH: 3.4, flameY: 3.7, lightY: 3.8, distance: 16 },
];

// On phones the same row sits lower, between the card above and the fighters below, all inside the narrow screen.
export const TORCH_SPOTS_PHONE: readonly TorchSpot[] = [
  { x: -3.25, z: -2, shaftH: 2.3, flameY: 2.6, lightY: 2.7, distance: 14 },
  { x: 0, z: -2, shaftH: 2.3, flameY: 2.6, lightY: 2.7, distance: 14 },
  { x: 3.25, z: -2, shaftH: 2.3, flameY: 2.6, lightY: 2.7, distance: 14 },
];

/** Picks the desktop or phone torch row with the same portrait test the camera uses. */
export const torchSpots = (tall: boolean): readonly TorchSpot[] => (tall ? TORCH_SPOTS_PHONE : TORCH_SPOTS_DESKTOP);

export type PactTorch = {
  holder: THREE.Group;
  shaft: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
  brass: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
  brassLow: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
  flame: THREE.Group;
  outer: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
  inner: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
  cone: THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>;
  uA: THREE.IUniform<number>;
};

const CONE_VERT = `varying float vY; varying vec3 vN, vV;
  void main(){ vY = position.y / 1.8 + 0.5; vec4 mv = modelViewMatrix * vec4(position, 1.); vN = normalMatrix * normal; vV = -mv.xyz; gl_Position = projectionMatrix * mv; }`;
const CONE_FRAG = `uniform vec3 uColor; uniform float uA; varying float vY; varying vec3 vN, vV;
  void main(){ float f = abs(dot(normalize(vN), normalize(vV))); float a = f * f * smoothstep(0.0, 0.3, vY) * (0.35 + 0.65 * vY); gl_FragColor = vec4(uColor * a * uA, 1.0); }`;

/** Moves the three torches to the desktop or phone row; their meshes keep their geometry and only re-fit. */
export function placePactTorches(torches: readonly PactTorch[], tall: boolean) {
  const spots = torchSpots(tall);
  for (const [i, torch] of torches.entries()) {
    const spot = spots[i];
    if (!spot) continue;
    torch.holder.position.set(spot.x, 0, spot.z);
    torch.shaft.scale.y = spot.shaftH;
    torch.shaft.position.y = spot.shaftH / 2;
    torch.brass.position.y = spot.shaftH + 0.07;
    torch.brassLow.position.y = spot.shaftH - 0.06;
    torch.flame.position.y = spot.flameY;
    torch.cone.position.y = spot.flameY - 0.9;
  }
}

/** Builds the three big voxel braziers: no shadows and no new lights. */
export function buildPactTorches() {
  const group = new THREE.Group(),
    torches: PactTorch[] = [];
  const coneGeo = new THREE.CylinderGeometry(0.18, 0.95, 1.8, 20, 1, true);
  const part = <M extends THREE.Material>(
    parent: THREE.Object3D,
    mat: M,
    size: [number, number, number],
    pos: [number, number, number],
  ): THREE.Mesh<THREE.BoxGeometry, M> => {
    const [w, h, d] = size,
      mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(...pos);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    parent.add(mesh);
    return mesh;
  };
  for (let i = 0; i < TORCH_SPOTS_DESKTOP.length; i++) {
    const holder = new THREE.Group();
    group.add(holder);
    const stone = bevel(new THREE.MeshStandardMaterial({ color: 0x2a2520, roughness: 0.92 }), [0.34, 0.16, 0.34]);
    part(holder, stone, [0.68, 0.32, 0.68], [0, 0.16, 0]);
    const shaftMat = bevel(new THREE.MeshStandardMaterial({ color: 0x3a3028, roughness: 0.88 }), [0.14, 0.5, 0.14]);
    const shaft = part(holder, shaftMat, [0.28, 1, 0.28], [0, 0.5, 0]);
    const brass = bevel(
      new THREE.MeshStandardMaterial({ color: 0xb98d4a, roughness: 0.35, metalness: 0.9 }),
      [0.36, 0.13, 0.36],
    );
    const brassMesh = part(holder, brass, [0.72, 0.26, 0.72], [0, 1, 0]);
    const brassLow = bevel(
      new THREE.MeshStandardMaterial({ color: 0xb98d4a, roughness: 0.35, metalness: 0.9 }),
      [0.28, 0.07, 0.28],
    );
    const brassLowMesh = part(holder, brassLow, [0.56, 0.14, 0.56], [0, 1, 0]);
    const flame = new THREE.Group();
    holder.add(flame);
    const outerMat = bevel(
      new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xff7a20, emissiveIntensity: 2.4 }),
      [0.17, 0.31, 0.17],
    );
    const outer = part(flame, outerMat, [0.34, 0.62, 0.34], [0, 0, 0]);
    const innerMat = bevel(
      new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffe49c, emissiveIntensity: 3.2 }),
      [0.1, 0.21, 0.1],
    );
    const inner = part(flame, innerMat, [0.2, 0.42, 0.2], [0, -0.02, 0]);
    const uA = { value: 0 };
    const coneMat = glow({ uColor: { value: new THREE.Color(0xff9a40) }, uA }, CONE_VERT, CONE_FRAG, THREE.DoubleSide);
    const cone = new THREE.Mesh(coneGeo, coneMat);
    cone.renderOrder = 2;
    cone.castShadow = false;
    holder.add(cone);
    torches.push({
      holder,
      shaft,
      brass: brassMesh,
      brassLow: brassLowMesh,
      flame,
      outer,
      inner,
      cone,
      uA,
    });
  }
  placePactTorches(torches, false);
  return { group, torches };
}

/** Eases one light level toward another; reduced motion snaps straight there. */
export function stepLight(current: number, target: number, dt: number, calm: boolean): number {
  if (calm) return target;
  return current + (target - current) * (1 - Math.exp(-dt * 5.5));
}

/** Places the onboarding camera: centered behind the card on desktop, high on phones, with no intro fly-in. */
export function frameOnboarding(
  camera: THREE.PerspectiveCamera,
  pos: THREE.Vector3,
  look: THREE.Vector3,
  W: number,
  H: number,
  dt: number,
  now: number,
  calm: boolean,
  pointer: { x: number; y: number; sx: number; sy: number },
  shake: number,
): number {
  const tall = W / H < 0.8;
  if (!calm) {
    pointer.sx += (pointer.x - pointer.sx) * (1 - Math.exp(-dt * 4));
    pointer.sy += (pointer.y - pointer.sy) * (1 - Math.exp(-dt * 4));
    shake *= Math.exp(-dt * 5);
  } else shake = 0;
  const baseY = tall ? 5.0 : 4.4,
    baseZ = tall ? 13.8 : 10.2,
    lookY = tall ? 1.2 : 1.35,
    px = calm ? 0 : pointer.sx * 0.35 + Math.sin(now * 71) * 0.09 * shake,
    py = calm ? baseY : baseY - pointer.sy * 0.2 + Math.sin(now * 57) * 0.08 * shake;
  pos.set(px, Math.max(0.4, py), baseZ);
  look.set(0, lookY, 0);
  camera.position.copy(pos);
  camera.lookAt(look);
  camera.setViewOffset(W, H, 0, tall ? -H * 0.22 : 0, W, H);
  camera.updateMatrixWorld(); // the name tags of this very frame are placed through it, before the drawing would update it
  return shake;
}

export type PanelBox = { left: number; right: number; top: number; bottom: number };

/** Keeps a name tag inside the stage and, when the card is up, at least 8 px clear of it. */
export function avoidPanel(
  x: number,
  y: number,
  w: number,
  h: number,
  stageW: number,
  header: number,
  panel: PanelBox | null,
): { x: number; y: number; visible: boolean } {
  const minX = w / 2,
    maxX = stageW - w / 2,
    clampX = (value: number) => Math.min(maxX, Math.max(minX, value));
  let nx = clampX(x),
    ny = Math.max(header + h, y),
    visible = true;
  if (panel && panel.right > panel.left && panel.bottom > panel.top) {
    const left = panel.left - 8,
      right = panel.right + 8,
      top = panel.top - 8,
      bottom = panel.bottom + 8,
      overlaps = (cx: number) => cx + w / 2 > left && cx - w / 2 < right && ny > top && ny - h < bottom;
    if (overlaps(nx)) {
      if (nx < (panel.left + panel.right) / 2) nx = clampX(Math.min(nx, left - w / 2));
      else nx = clampX(Math.max(nx, right + w / 2));
      if (overlaps(nx)) visible = false;
    }
  }
  return { x: nx, y: ny, visible };
}

type SkyPart = {
  material: { uniforms: { uMul: { value: THREE.Vector3 }; uMoon: { value: number } } };
};
type LanternPart = {
  flames: { mesh: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>; seed: number }[];
  cone: { uniforms: { uA: { value: number } } };
};
export type ArenaLightingParts = {
  scene: THREE.Scene;
  lights: {
    hemi: THREE.HemisphereLight;
    cool: THREE.DirectionalLight;
    key: THREE.DirectionalLight;
    rim: THREE.DirectionalLight;
    warm: THREE.PointLight[];
  };
  sky: SkyPart;
  lanterns: LanternPart;
  island: THREE.Group;
  islets?: { lampMat: THREE.MeshStandardMaterial; vein: { value: number } };
  torches: ReturnType<typeof buildPactTorches>;
};

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function presetAt(level: number): LightPreset {
  const lo = Math.max(0, Math.min(4, Math.floor(level))),
    hi = Math.min(4, lo + 1),
    t = level - lo,
    a = ONBOARD_LEVELS[lo]!, // in range: clamped above
    b = ONBOARD_LEVELS[hi]!; // in range
  return {
    hemi: mix(a.hemi, b.hemi, t),
    cool: mix(a.cool, b.cool, t),
    key: mix(a.key, b.key, t),
    rim: mix(a.rim, b.rim, t),
    env: mix(a.env, b.env, t),
    skyMul: mix(a.skyMul, b.skyMul, t),
    moon: mix(a.moon, b.moon, t),
    rune: mix(a.rune, b.rune, t),
    lanternFlame: mix(a.lanternFlame, b.lanternFlame, t),
    lanternCone: mix(a.lanternCone, b.lanternCone, t),
    torchLight: mix(a.torchLight, b.torchLight, t),
    litTorches: mix(a.litTorches, b.litTorches, t),
    vein: mix(a.vein, b.vein, t),
  };
}

/** Drives the existing arena lights, sky, lanterns, rune and torches from one light level. */
export function createArenaLighting(parts: ArenaLightingParts, initial: LightLevel, calm: boolean) {
  const { scene, lights, sky, lanterns, island, islets, torches } = parts;
  let target: LightLevel = initial,
    current: number = initial,
    spots = TORCH_SPOTS_DESKTOP;
  function layout(tall: boolean) {
    spots = torchSpots(tall);
    placePactTorches(torches.torches, tall);
    lights.warm.forEach((light, i) => {
      const spot = spots[i]; // warm has one light per torch
      if (spot) {
        light.position.set(spot.x, spot.lightY, spot.z);
        light.distance = spot.distance;
      }
    });
  }
  layout(false);
  function apply(dt: number, now: number, flash: number) {
    current = stepLight(current, target, dt, calm);
    const p = presetAt(current),
      flick = (seed: number, speed: number, amount: number) => (calm ? 1 : 1 + Math.sin(now * speed + seed) * amount);
    lights.hemi.intensity = p.hemi;
    lights.cool.intensity = p.cool;
    lights.key.intensity = p.key;
    lights.rim.intensity = p.rim;
    scene.environmentIntensity = p.env;
    sky.material.uniforms.uMul.value.setScalar(p.skyMul);
    sky.material.uniforms.uMoon.value = p.moon;
    lights.warm.forEach((light, i) => {
      const on = Math.max(0, Math.min(1, p.litTorches - i));
      light.intensity = p.torchLight * on * flick(i * 1.9, 11, 0.08);
    });
    torches.torches.forEach((torch, i) => {
      const on = Math.max(0, Math.min(1, p.litTorches - i)),
        flameFlick = flick(i * 2.3, 10, 0.12);
      torch.flame.visible = on > 0.01;
      torch.outer.material.emissiveIntensity = 2.4 * on * flameFlick;
      torch.inner.material.emissiveIntensity = 3.2 * on * flameFlick;
      torch.uA.value = 0.18 * on * (p.torchLight / 22) * flameFlick;
    });
    for (const f of lanterns.flames) f.mesh.material.emissiveIntensity = p.lanternFlame * flick(f.seed, 9, 0.14);
    lanterns.cone.uniforms.uA.value = p.lanternCone * flick(0, 7, 0.08);
    island.userData.rune.uI.value = p.rune + flash * 1.6;
    island.userData.vein.value = p.vein;
    island.userData.ringMat.envMapIntensity = p.vein;
    if (islets) {
      islets.vein.value = p.vein;
      islets.lampMat.emissiveIntensity = 1.8 * p.vein;
    }
  }
  return {
    setLevel(level: LightLevel) {
      target = level;
    },
    layout,
    apply,
  };
}
