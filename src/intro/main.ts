// PixFray home picture: one WebGL stage in #picture, a night arena with two voxel fighters. The chat panel (chat.ts)
// owns the duel clock; each frame this file reads it and moves the fighters, the hit light and the rival's damage.
// Without WebGL2 the page keeps its text and the chat panel.
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import {
  $,
  reduced,
  small,
  clamp01,
  ease,
  easeOut,
  range,
  setProgress,
  finishLoading,
  sound,
  setSound,
} from "./page.ts";
import { duelSeconds, seek } from "./chat.ts";
import { DUEL_END, START_HP, SWINGS, duelAt } from "./duel.ts";
import { filmPass } from "./film.ts";
import { loadImage, sampleSprite, VoxelFighter } from "./voxels.ts";
import type { SpriteFrame, VoxelOptions } from "./voxels.ts";
import {
  buildSky,
  buildIsland,
  buildLanterns,
  buildEmbers,
  buildIslets,
  buildDie,
  FACE_UP,
  buildClouds,
  bakeNightEnv,
  addNightLights,
} from "./world.ts";

type Character = { id: string; url: string; frames: SpriteFrame[]; animations?: { idle?: SpriteFrame[] } };

type Vec3 = [number, number, number];

const DUEL_X = 1; // each fighter's distance from the middle in a duel; alone, the knight stands in the middle
const MAX_DT = 0.05; // a frame after a pause moves things no further than this
const picture = $("#picture"),
  canvas = $<HTMLCanvasElement>("#stage");

let renderer: THREE.WebGLRenderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
  if (!renderer.capabilities.isWebGL2) throw new Error("webgl2");
} catch {
  document.body.classList.add("no-webgl", "no-motion");
  finishLoading(() => {});
  throw new Error("PixFray home: WebGL2 is not available; showing the text only.");
}

// quality steps down when frames run slow (see govern)
const DPR = Math.min(devicePixelRatio || 1, small ? 1.5 : 2),
  PIXEL_BUDGET = 2560 * 1440,
  QUALITY = [1, 1, 0.8, 0.65, 0.5];
let quality = 0;
const pixelRatio = () =>
  Math.min(DPR, Math.sqrt(PIXEL_BUDGET / Math.max(1, picture.clientWidth * picture.clientHeight))) * QUALITY[quality]!;
renderer.setPixelRatio(pixelRatio());
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = !small;
renderer.shadowMap.type = THREE.PCFShadowMap;

const scene = new THREE.Scene();
const fog = new THREE.FogExp2(0x0d0906, small ? 0.022 : 0.027);
scene.fog = fog;
const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 200);

const sky = buildSky();
scene.add(sky);
bakeNightEnv(renderer, scene);
const { hemi, cool, key, rim, warm } = addNightLights(scene, {
  hemi: 0.5,
  cool: 0.5,
  key: 1.5,
  rim: 0.9,
  shadowMap: 2048,
  shadowBox: { left: -5, right: 5, top: 5, bottom: -5 },
});
key.castShadow = !small;
const clash = new THREE.PointLight(0xffc070, 0, 4, 2);
scene.add(clash);

const island = buildIsland({ shadows: !small });
const lanterns = buildLanterns();
const embers = buildEmbers(small ? 380 : 900);
const islets = buildIslets();
const clouds = buildClouds();
const die = buildDie();
die.visible = false;
scene.add(island, lanterns.group, embers, islets.group, clouds.group, die);

const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: small ? 0 : 4 });
const composer = new EffectComposer(renderer, rt);
composer.addPass(new RenderPass(scene, camera));
const gtao = small ? null : new GTAOPass(scene, camera, 512, 512);
if (gtao) {
  gtao.updateGtaoMaterial({ radius: 0.35, distanceExponent: 1.4, thickness: 1, scale: 1.1, samples: 16 });
  gtao.blendIntensity = 0.85;
  composer.addPass(gtao);
}
const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.62, 0.55, 0.78);
composer.addPass(bloom);
composer.addPass(new OutputPass());
const film = filmPass();
composer.addPass(film);

// the ringside: catalog fighters, never a real channel's players
const CROWD = [
  { avatar: "adventurer", x: -3.9, z: -2.2 },
  { avatar: "pixel-bot", x: -2.5, z: -3.7 },
  { avatar: "cowgirl", x: 2.5, z: -3.7 },
  { avatar: "bunny-brown", x: 3.9, z: -2.2 },
];

setProgress(0.1);
const catalog: Character[] = await fetch("/assets/characters.json")
  .then((r): Promise<Character[]> => r.json())
  .catch(() => []);
setProgress(0.3);
await document.fonts?.load("650 40px Fraunces");
setProgress(0.5);
const byId = new Map<string, Character>(catalog.map((c) => [c.id, c]));
const images = new Map<string, HTMLImageElement>();
await Promise.all(
  ["knight", "toon-ranger", ...CROWD.map((c) => c.avatar)]
    .filter((id) => byId.has(id))
    .map((id) =>
      loadImage(byId.get(id)!.url) // filtered to ids in byId
        .then((img) => images.set(id, img))
        .catch(() => {}),
    ),
);
setProgress(0.9);

function fighter(id: string, height: number, opts: VoxelOptions, density: number) {
  const c = byId.get(id),
    img = images.get(id);
  if (!c || !img) return null;
  const frame = c.animations?.idle?.[0] || c.frames[0]!; // every catalog character has a frame
  const targetRows = Math.round(height * (small ? density * 0.75 : density));
  const step = Math.max(2, Math.round(frame.h / targetRows));
  const sprite = sampleSprite(img, frame, step);
  const f = new VoxelFighter(sprite, {
    size: height / sprite.rows,
    shadows: !small,
    ...opts,
  });
  scene.add(f.group);
  return f;
}
const hero = fighter("knight", 2.3, { scatter: "burst", seed: 3, layers: 8 }, 23);
const rival = fighter("toon-ranger", 2.15, { scatter: "burst", seed: 7, layers: 8 }, 23);
if (rival) rival.group.scale.x = -1;
const crowd = CROWD.flatMap(({ avatar, x, z }, i) => {
  const f = fighter(avatar, 1.35, { scatter: "rain", seed: 11 + i, layers: 6 }, 15);
  f?.group.position.set(x, 0, z);
  return f ? [f] : [];
});

// two looks, blended by k: 0 the quiet arena with the knight alone, 1 the red duel
const pair = (a: number, b: number) => [new THREE.Color(a), new THREE.Color(b)] as const;
const tint = (a: Vec3, b: Vec3) => [new THREE.Color().fromArray(a), new THREE.Color().fromArray(b)] as const;
const vec = (a: Vec3, b: Vec3) => [new THREE.Vector3(...a), new THREE.Vector3(...b)] as const;
const MOOD = {
  fog: pair(0x0d0906, 0x120506),
  cloud: pair(0x4a3020, 0x4a1a16),
  hemi: pair(0x8a6a4a, 0x7a4038),
  key: pair(0xffcf96, 0xffa27a),
  cool: pair(0x5d7cff, 0x7c66ff),
  warm: pair(0xff9a40, 0xff6a34),
  ring: pair(0xff7a26, 0xff3020),
  floor: tint([1, 1, 1], [1.08, 0.78, 0.74]),
  sky: vec([1, 1, 1], [1.45, 0.6, 0.55]),
  lift: vec([0, 0, 0], [0.014, 0, 0.004]),
  gain: vec([1, 1, 1], [1.03, 0.97, 0.95]),
  camera: vec([0.9, 1.5, 6.3], [0.05, 1.5, 8]),
  look: vec([0, 1.15, 0], [0, 1.5, 0]),
};
const mix = THREE.MathUtils.lerp;
const camLook = new THREE.Vector3();
function applyMood(k: number, t: number) {
  fog.color.lerpColors(...MOOD.fog, k);
  for (const m of clouds.mats) {
    m.uniforms.uDeep.value.copy(fog.color);
    m.uniforms.uLit.value.lerpColors(...MOOD.cloud, k);
  }
  hemi.color.lerpColors(...MOOD.hemi, k);
  key.color.lerpColors(...MOOD.key, k);
  key.intensity = mix(1.8, 1.95, k);
  cool.color.lerpColors(...MOOD.cool, k);
  cool.intensity = mix(0.8, 0.6, k);
  rim.intensity = mix(1.5, 0.25, k);
  warm.forEach((l, i) => {
    l.color.lerpColors(...MOOD.warm, k);
    l.intensity = mix(16, 16.8, k) + (reduced ? 0 : Math.sin(t * 7 + i * 2) * 1.5 + Math.sin(t * 17 + i) * 0.8);
  });
  lanterns.cone.uniforms.uColor.value.lerpColors(...MOOD.warm, k);
  island.userData.floor.value.lerpColors(...MOOD.floor, k);
  island.userData.rune.uColor.value.lerpColors(...MOOD.ring, k);
  sky.material.uniforms.uMoon.value = 1 - k;
  sky.material.uniforms.uMul.value.lerpVectors(...MOOD.sky, k);
  film.uniforms.uLift.value.lerpVectors(...MOOD.lift, k);
  film.uniforms.uGain.value.lerpVectors(...MOOD.gain, k);
  camera.position.lerpVectors(...MOOD.camera, k);
  camLook.lerpVectors(...MOOD.look, k);
}

// the first frame compiles every material while the lights and shadows are visible; hidden and culled objects are restored after
{
  const hidden: THREE.Object3D[] = [],
    culled: THREE.Object3D[] = [],
    empty: THREE.InstancedMesh[] = [];
  scene.traverse((o) => {
    if (!o.visible) {
      hidden.push(o);
      o.visible = true;
    }
    if (o.frustumCulled) {
      culled.push(o);
      o.frustumCulled = false;
    }
    if (o instanceof THREE.InstancedMesh && o.count === 0) {
      empty.push(o);
      o.count = 1;
    }
  });
  renderer.setRenderTarget(rt);
  renderer.render(scene, camera);
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  for (const o of hidden) o.visible = false;
  for (const o of culled) o.frustumCulled = true;
  for (const o of empty) o.count = 0;
}

function resize() {
  const w = picture.clientWidth,
    h = picture.clientHeight,
    pr = pixelRatio();
  renderer.setPixelRatio(pr);
  composer.setPixelRatio(pr);
  renderer.setSize(w, h, false);
  composer.setSize(w, h);
  bloom.resolution.set(w / 2, h / 2);
  camera.aspect = w / h;
  camera.fov = w / h < 0.8 ? 50 : w / h < 1.2 ? 44 : 36;
  camera.updateProjectionMatrix();
  film.uniforms.uAspect.value = w / h;
  film.uniforms.uRes.value.set(w * pr, h * pr);
  embers.material.uniforms.uPx.value = (pr * h) / 900;
}
new ResizeObserver(resize).observe(picture);
resize();

// cursor: a push on the hero when the pointer is over it, and a parallax on the camera
const pointer = new THREE.Vector2(0, 0),
  pointerSmooth = new THREE.Vector2(0, 0),
  ray = new THREE.Raycaster(),
  ground = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0),
  hit = new THREE.Vector3();
let pointerIn = false,
  overHero = false;
picture.addEventListener("pointermove", (e) => {
  const r = picture.getBoundingClientRect();
  pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  pointerIn = e.pointerType === "mouse";
});
picture.addEventListener("pointerleave", () => (pointerIn = false));

let now = 0,
  jumpAt = -10;
picture.addEventListener("click", () => {
  if (!overHero) return;
  jumpAt = now;
  sound.jump();
});

const Y_AXIS = new THREE.Vector3(0, 1, 0),
  STILL = new THREE.Vector2(0, 0),
  DIE_TILT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 1.15),
  euler = new THREE.Euler();
let lastS = -1,
  bornAt = Infinity, // the fighters assemble once the arena shows
  mood = 0;

// the die over the ring: it turns between a swing's spin and lands, then shows that roll until the next one
function placeDie(s: number, t: number) {
  const shown = easeOut(range(s, 0.5, 1)) * (1 - range(s, DUEL_END - 0.5, DUEL_END - 0.1));
  die.visible = shown > 0;
  if (!die.visible) return;
  const swing = SWINGS.findLast((w) => s >= w.spin),
    turn = swing ? range(s, swing.spin, swing.lands) : 1,
    left = 1 - easeOut(turn),
    face = FACE_UP[swing?.roll ?? 1];
  die.position.set(0, 2.45 + Math.sin(turn * Math.PI) * 0.55 + (reduced ? 0 : Math.sin(t * 1.6) * 0.05), 0.2);
  euler.set(face[0] + left * Math.PI * 4, face[1] + left * Math.PI * 3, face[2] + left * Math.PI * 2);
  die.quaternion.setFromEuler(euler).premultiply(DIE_TILT);
  if (!reduced) die.rotateOnWorldAxis(Y_AXIS, Math.sin(t * 0.9) * 0.18);
  die.scale.setScalar(Math.max(0.001, shown));
}

function frame(t: number, dt: number) {
  now = t;
  const s = duelSeconds(), // null until the visitor sends a duel
    at = s ?? -1;
  mood = reduced ? Number(s !== null) : clamp01(mood + (s === null ? -dt : dt));
  const k = ease(mood);
  applyMood(k, t);

  // the swing in play: a hit flashes and shakes, a miss only lunges
  const swing = s === null || reduced ? undefined : SWINGS.findLast((w) => at >= w.blow - 0.1),
    since = swing ? at - swing.blow : 0,
    hitK = swing?.damage && since >= 0 && since < 0.6 ? (1 - since / 0.6) * (swing.crit ? 1 : 0.45) : 0,
    lunge = swing && since < 0.25 ? Math.sin(((since + 0.1) / 0.35) * Math.PI) * 0.35 : 0,
    shake = hitK > 0 ? Math.sin(t * 70) * 0.05 * hitK : 0;

  if (!reduced) {
    pointerSmooth.lerp(pointerIn ? pointer : STILL, 1 - Math.exp(-dt * 4));
    camera.position.x += pointerSmooth.x * 0.28 + Math.sin(t * 61) * 0.06 * hitK;
    camera.position.y += pointerSmooth.y * 0.16 + Math.sin(t * 47) * 0.05 * hitK;
  }
  camera.lookAt(camLook);

  if (hero) {
    const step = swing?.by === "kai" ? lunge : 0,
      jumpT = t - jumpAt;
    hero.group.position.set(-DUEL_X * k + step, jumpT < 0.6 ? Math.sin((jumpT / 0.6) * Math.PI) * 0.8 : 0, 0.15 * k);
    hero.group.rotation.z = -(0.07 * k + step * 0.25);
    if (!reduced) hero.group.scale.y = 1 + Math.sin(t * 2.1) * 0.008;
    overHero = false;
    hero.pointer = null;
    if (pointerIn) {
      ray.setFromCamera(pointer, camera);
      ground.constant = -hero.group.position.z;
      if (ray.ray.intersectPlane(ground, hit)) {
        const x = hit.x - hero.group.position.x,
          y = hit.y - hero.group.position.y;
        overHero = Math.abs(x) < hero.width * 0.6 && y > -0.2 && y < hero.height * 1.08;
        if (overHero && !reduced) hero.pointer = { x, y };
      }
    }
    picture.style.cursor = overHero ? "pointer" : "";
    hero.update(reduced ? 1 : range(t - bornAt, 0.15, 2.3));
  }

  if (rival) {
    const step = swing?.by === "rin" ? lunge : 0,
      built = range(at, -0.5, 0.6) * (1 - range(at, 6.05, DUEL_END)); // gone when the winner is called
    rival.group.position.set(DUEL_X - step + shake, 0, 0.15);
    rival.group.rotation.z = 0.05 * built - shake * 0.8 + step * 0.25;
    // cubes break off with each hit; it never thins past this, so the last blow still has a body to break
    const hurt = Math.min(0.84, (START_HP - duelAt(at).hpRin) / START_HP);
    rival.hurt = reduced || hurt === 0 ? hurt : rival.hurt + (hurt - rival.hurt) * (1 - Math.exp(-dt * 6));
    rival.hurtAt.x = rival.width * 0.3;
    rival.hurtAt.y = rival.height * 0.55;
    rival.update(built);
  }
  crowd.forEach((f, i) => f.update(range(mood, 0.1 + i * 0.1, 0.6 + i * 0.1)));
  placeDie(at, t);
  clash.position.set(0, 1.25, 0.6);
  clash.intensity = hitK * 2.5; // enough to light both fighters without washing them out

  // sounds follow the duel's clock; one that came due while the page was hidden is skipped, not played late
  const due = (s: number) => lastS < s && at >= s && at - s < 0.3;
  for (const w of SWINGS) {
    if (due(w.spin)) sound.roll();
    if (due(w.blow)) {
      if (w.damage > 0) sound.hit(w.crit);
      else sound.miss();
    }
  }
  lastS = at;

  sky.material.uniforms.uTime.value = t;
  embers.material.uniforms.uTime.value = reduced ? t * 0.25 : t;
  embers.material.uniforms.uBurst.value = swing?.crit ? hitK * 2 : 0;
  lanterns.flames.forEach((fl, i) => {
    fl.mesh.material.emissiveIntensity =
      2.8 + (reduced ? 0 : Math.sin(t * 9 + fl.seed) * 0.35 + Math.sin(t * 23 + i) * 0.2);
  });
  islets.list.forEach((it, i) => {
    it.g.position.y = it.y + (reduced ? 0 : Math.sin(t * 0.4 + it.seed) * 0.25);
    it.g.rotation.y = reduced ? 0 : t * 0.03 * (i % 2 ? 1 : -1);
  });
  film.uniforms.uTime.value = t;
  film.uniforms.uHit.value = hitK;
  island.userData.rune.uI.value = 1.1 + hitK * 1.2 + (reduced ? 0 : Math.sin(t * 1.3) * 0.12);
  island.userData.rune.uTime.value = t;
  for (const m of clouds.mats) m.uniforms.uTime.value = t;
  composer.render(dt);
}

// quality: after 3 s, 40 frames with a median over 22 ms (under ~45 fps) drop one quality step
let lastTs = 0,
  frameMs: number[] = [];
function govern(ts: number) {
  const d = ts - lastTs;
  lastTs = ts;
  if (quality === QUALITY.length - 1 || now - bornAt < 3 || d > 250) return; // gaps from a hidden tab don't count
  frameMs.push(d);
  if (frameMs.length < 40) return;
  const median = frameMs.sort((a, b) => a - b)[20]!; // 40 samples
  frameMs = [];
  if (median > 22) {
    quality++;
    if (gtao) gtao.enabled = false;
    resize();
  }
}

const timer = new THREE.Timer();
let running = !document.hidden,
  onScreen = true;
document.addEventListener("visibilitychange", () => (running = !document.hidden && onScreen));
new IntersectionObserver(([entry]) => {
  onScreen = entry?.isIntersecting ?? true;
  running = !document.hidden && onScreen;
}).observe(picture);

// a lost WebGL context (a phone short on memory) leaves the arena blank: the still picture takes over until a reload
let lost = false;
renderer.domElement.addEventListener("webglcontextlost", () => {
  lost = true;
  picture.classList.remove("is-3d");
});

let started = false;
function loop(ts: number) {
  if (lost) return;
  timer.update(ts);
  if (running) {
    frame(timer.getElapsed(), Math.min(MAX_DT, timer.getDelta()));
    govern(ts);
    if (!started) {
      started = true;
      picture.classList.add("is-3d");
    }
  }
  requestAnimationFrame(loop);
}

// the first frame, then the loader goes; a sound choice from an earlier visit comes back on the first click
timer.update();
frame(0, 0);
finishLoading(() => {
  bornAt = now;
});
requestAnimationFrame(loop);
try {
  if (localStorage.getItem("pixfray-intro-sound") === "1")
    addEventListener("pointerdown", () => setSound(true), { once: true });
} catch {
  /* private mode */
}

window.__intro = {
  seconds: duelSeconds,
  seek,
  get quality() {
    return { step: quality, pixelRatio: renderer.getPixelRatio() };
  },
};
