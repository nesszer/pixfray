// The fighter page's 3D preview: the viewer's fighter rebuilt as voxels, standing in the intro's night arena.
// Loaded lazily by dashboard.ts; if WebGL is missing or the page runs slowly, the card keeps the 2D stage only.
// set({ body, pets }) takes canvases already drawn by ui.ts (hat, recolor and accessory included) and re-assembles
// the voxels when the look changes. Drag turns the fighter; the cursor nudges its cubes aside.
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { sampleSprite, VoxelFighter, type VoxelOptions } from "./intro/voxels.ts";
import { PartCache } from "./part-cache.ts";
import {
  addNightLights,
  bakeNightEnv,
  buildEmbers,
  buildIsland,
  buildIslets,
  buildLanterns,
  buildSky,
} from "./intro/world.ts";
import { DUEL_END, duelAt, SWINGS, START_HP } from "./intro/duel.ts";

const HEIGHT = 2.1; // the fighter's height in world units (a floor cell is 0.34)
const AWAKE_MS = 8000; // the arena animates this long after the last input, then holds still and stops drawing
const RIVAL_HEIGHT = 2.15; // the rival is a touch taller than the viewer's fighter, as in the intro
const DUEL_X = 1.2; // the viewer's fighter stands at -DUEL_X and the rival at +DUEL_X, apart before Send too
const PAIR_SPAN = 4.6; // world width both fighters and their lunges need on screen: the camera pulls back on a narrow card to fit it
const TURN_TO_FACE = 0.4; // radians each fighter turns toward the other in the duel stance (the home page's pose)

// look: ui.ts composeLook() — the idle frame and the pets drawn flat, plus keys for the whole look and each part
export interface Look {
  key: string;
  bodyKey?: string; // names just the body look, so a pet or hat change can keep the body
  petKeys?: string[]; // names each pet slot's look
  body: HTMLCanvasElement;
  frameH: number;
  pet: HTMLCanvasElement | null; // the lead pet, for a caller that draws one (src/voxthumb.ts)
  petH: number;
  pets?: { canvas: HTMLCanvasElement; frameH: number; hover: boolean }[]; // the pack in slot order, lead first
}
// Where each pet slot stands on the turntable, in world units: behind and to the side of the fighter, small enough
// that three read as a pack and never hide it. Slots 2 and 3 keep clear of the practice rival at +DUEL_X.
const PET_PLACES = [
  { x: -1.0, z: -0.4, height: 0.42, rowsSmall: 16, rowsWide: 22, seed: 9 },
  { x: -1.45, z: -0.95, height: 0.38, rowsSmall: 14, rowsWide: 20, seed: 11 },
  { x: 0.85, z: -0.8, height: 0.38, rowsSmall: 14, rowsWide: 20, seed: 13 },
];
const PET_HOVER_Y = 0.22; // a hovering pet (a legendary) floats this high off the table
const PET_IN = [0.15, 0.22, 0.29]; // how much later each slot finishes gathering in
export type ScreenBox = { x0: number; y0: number; x1: number; y1: number }; // a fighter's box on the canvas, CSS pixels
export type Fighter3D = {
  set: (look: Look | null | undefined) => void;
  setRival: (look: Look | null) => void; // the opponent, mirrored; built now, it gathers out when the winner is called
  duel: (seconds: number | null) => void; // seconds into the duel, or null to stand alone
  memory: () => { geometries: number; textures: number; leaving: number; rivalsLeaving: number; slow: boolean }; // renderer counts and exits still running, for the disposal test
  screen: () => { kai: ScreenBox | null; rival: ScreenBox | null }; // where each fighter's box lands on the canvas, for the overlap test
  dispose: () => void; // stops drawing and frees every buffer, including cached and walking-off fighters
};

export function createFighter3D(canvas: HTMLCanvasElement, { zoom = 1 }: { zoom?: number } = {}): Fighter3D {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "low-power" });
  if (!renderer.capabilities.isWebGL2) {
    renderer.dispose();
    throw new Error("webgl2");
  }
  let dpr = Math.min(devicePixelRatio || 1, 1.75);
  renderer.setPixelRatio(dpr);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x0d0906, 0.03);
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 200);
  const camHome = new THREE.Vector3();
  let camLookY = 1.3;
  let fitZ = 0; // camera distance at which PAIR_SPAN fits the card's width
  let camZ = 0; // eased camera distance: the card pulls back when a rival joins
  const sky = buildSky();
  scene.add(sky);
  const envTarget = bakeNightEnv(renderer, scene);
  const lights = addNightLights(scene, {
    hemi: 0.55,
    cool: 0.55,
    key: 1.6,
    rim: 1.1,
    shadowMap: 1024,
    shadowBox: { left: -2.5, right: 2.5, top: 3.5, bottom: -1 },
  });
  lights.key.castShadow = true;
  const island = buildIsland({ shadows: true });
  scene.add(island);
  const lanterns = buildLanterns();
  scene.add(lanterns.group);
  const embers = buildEmbers(260);
  scene.add(embers);
  const islets = buildIslets();
  scene.add(islets.group);

  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }),
    composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.6, 0.55, 0.8);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  // the fighter and its pets turn together on a turntable
  const table = new THREE.Group();
  scene.add(table);
  let fighter: VoxelFighter | null = null,
    pets: VoxelFighter[] = [],
    lookKey = "",
    fighterKey = "",
    petKeys: string[] = [],
    builtAt = 0,
    buildMs = 1100;
  let wokeAt = performance.now(),
    drawn = 0,
    yaw = -0.32,
    yawTarget = -0.32,
    drag: { x: number; yaw: number } | null = null,
    hover: PointerEvent | null = null,
    visible = true,
    slow = false,
    disposed = false,
    dirty = true,
    raf = 0,
    last = 0;
  const frames: number[] = [];

  // src: a canvas; refH: the height in its pixels that stands for `height` world units; rows: cubes across refH
  function voxels(src: HTMLCanvasElement, refH: number, height: number, rows: number, opts: VoxelOptions) {
    const step = Math.max(1, Math.round(refH / rows));
    const s = sampleSprite(src, { x: 0, y: 0, w: src.width, h: src.height }, step);
    if (!s.cells.length) return null;
    return new VoxelFighter(s, { size: (step * height) / refH, scatter: "burst", shadows: true, ...opts });
  }
  // a swapped-out look bursts apart while the new one gathers in through it, so the stage is never empty
  const OUT = 460,
    leaving: { f: VoxelFighter; at: number; key?: string; rival?: boolean }[] = [];
  // Built parts kept to bring back on the next look; the oldest is disposed past this many, so memory stays capped.
  const cache = new PartCache<VoxelFighter>(4);
  // Keys include the role, pet slot and small-screen size because the cubes built depend on each.
  const partKey = (role: string, key: string, small: boolean) => role + ":" + key + (small ? ":s" : ":l");
  // A reused part starts over: gather in from scattered cubes as a freshly built one does, with no old cursor or damage.
  function restart(f: VoxelFighter) {
    f.pointer = null;
    f.settling = false;
    f.hurt = 0;
    f.hurtDone = 0;
    f.hurtAt.x = 0;
    f.hurtAt.y = 0;
    f.group.position.set(0, 0, 0);
    f.group.rotation.z = 0;
    f.update(0, true);
  }
  function take(key: string): VoxelFighter | null {
    const f = cache.get(key);
    if (f) {
      restart(f);
      return f;
    }
    const i = leaving.findIndex((l) => !l.rival && l.key === key);
    if (i >= 0) {
      const f = leaving.splice(i, 1)[0]!.f; // in range: findIndex returned an index inside leaving
      restart(f);
      return f;
    }
    return null;
  }
  function keep(f: VoxelFighter, key: string) {
    f.group.removeFromParent();
    cache.put(key, f);
  }

  function set(look: Look | null | undefined) {
    if (!look || look.key === lookKey) return;
    const first = !lookKey;
    lookKey = look.key;
    // a rival still walking off keeps its exit: a look swapped in mid-exit must not make it vanish
    for (const l of leaving.splice(0))
      if (l.rival) leaving.push(l);
      else if (l.key) keep(l.f, l.key);
      else l.f.dispose();
    const small = innerWidth < 700;
    const bodyKey = partKey("b", look.bodyKey ?? look.key + ":b", small);
    if (fighter && fighterKey === bodyKey) {
      restart(fighter);
    } else {
      const old = fighter;
      if (old) {
        if (first) old.dispose();
        else if (reduced) keep(old, fighterKey);
        else leaving.push({ f: old, at: performance.now(), key: fighterKey });
      }
      fighter = take(bodyKey) ?? voxels(look.body, look.frameH, HEIGHT, small ? 40 : 52, { layers: 14, seed: 3 });
      fighterKey = bodyKey;
      if (fighter && !fighter.group.parent) table.add(fighter.group);
    }
    // the pack in slot order; a pet that fails to build leaves its own slot empty rather than shifting the line
    const pack = look.pets ?? (look.pet ? [{ canvas: look.pet, frameH: look.petH, hover: false }] : []);
    const oldPets = pets,
      oldKeys = petKeys,
      used = new Set<VoxelFighter>();
    pets = [];
    petKeys = [];
    pack.slice(0, PET_PLACES.length).forEach((p, i) => {
      const place = PET_PLACES[i]!; // i is inside the slice above
      const key = partKey("p" + i, look.petKeys?.[i] ?? look.key + ":p" + i, small);
      let v = oldPets.find((o, oi) => oldKeys[oi] === key && !used.has(o)) ?? null;
      if (v) {
        used.add(v);
        restart(v);
      } else v = take(key);
      if (!v)
        v = voxels(p.canvas, p.frameH, HEIGHT * place.height, small ? place.rowsSmall : place.rowsWide, {
          layers: 6,
          seed: place.seed,
        });
      if (!v) return;
      v.group.position.set(place.x, p.hover ? PET_HOVER_Y : 0, place.z);
      if (!v.group.parent) table.add(v.group);
      pets.push(v);
      petKeys.push(key);
    });
    for (let oi = 0; oi < oldPets.length; oi++) {
      const o = oldPets[oi]!; // oi is inside oldPets
      if (used.has(o)) continue;
      const key = oldKeys[oi] ?? "";
      if (reduced) keep(o, key);
      else leaving.push({ f: o, at: performance.now(), key });
    }
    builtAt = reduced ? -1e9 : performance.now();
    buildMs = leaving.some((l) => !l.rival) ? 750 : 1100;
    dirty = true;
    wake();
  }

  // the rival, built ahead of any duel (the page sets it before the command), so a duel starts without a build stall
  let rival: VoxelFighter | null = null,
    rivalKey = "",
    duelStart: number | null = null, // performance.now() when the duel's clock started; null when no duel is on
    mood = 0, // 0 alone, 1 in the duel stance
    side = 0; // 0 alone, 1 with a rival standing at its side
  function setRival(look: Look | null) {
    const key = look?.key ?? "";
    if (key === rivalKey) return;
    rivalKey = key;
    if (rival) {
      // off screen nothing draws, so the exit would never finish: free it now
      if (reduced || !onScreen()) rival.dispose();
      else leaving.push({ f: rival, at: performance.now(), rival: true });
    }
    rival = look
      ? voxels(look.body, look.frameH, RIVAL_HEIGHT, innerWidth < 700 ? 40 : 52, { layers: 8, seed: 7 })
      : null;
    if (rival) {
      rival.group.scale.x = -1; // faces the viewer's fighter
      scene.add(rival.group);
    }
    wake();
  }
  function duel(seconds: number | null) {
    duelStart = seconds === null ? null : performance.now() - seconds * 1000;
    wake();
  }

  function resize() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return false;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      renderer.setSize(w, h, false);
      composer.setSize(w, h);
      camera.aspect = w / h;
      // wider cards pull back so the arena shows; a short, wide card (the phone's sticky stage) steps in instead
      const strip = camera.aspect > 1.5 && h < 320,
        dist = strip ? 4.5 : (6.0 + Math.max(0, camera.aspect - 0.8) * 0.4) / zoom;
      camHome.set(0, strip ? 1.45 : 1.85, dist);
      camLookY = strip ? 1.0 : 1.3;
      fitZ = PAIR_SPAN / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * camera.aspect);
      camZ = camHome.z;
      camera.position.copy(camHome);
      camera.lookAt(0, camLookY, 0);
      camera.updateProjectionMatrix();
      embers.material.uniforms.uPx.value = (dpr * h) / 900;
      dirty = true;
    }
    return true;
  }

  // sprites have depth but no back: turning stops short of side-on, with a little give past the limit that springs back on release
  const TURN = 0.7;
  const range = (x: number, a: number, b: number) => Math.max(0, Math.min(1, (x - a) / (b - a)));
  const soft = (y: number) =>
    Math.abs(y) <= TURN ? y : Math.sign(y) * (TURN + Math.tanh((Math.abs(y) - TURN) * 2) * 0.2);

  // the cursor's point on the fighter's own plane, in its local space
  const ray = new THREE.Raycaster(),
    plane = new THREE.Plane(),
    hit = new THREE.Vector3(),
    nrm = new THREE.Vector3(),
    ndc = new THREE.Vector2();
  function pointerOn(f: VoxelFighter | null, e: PointerEvent) {
    if (!f) return null;
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    f.group.updateWorldMatrix(true, false);
    nrm.set(0, 0, 1).transformDirection(f.group.matrixWorld);
    plane.setFromNormalAndCoplanarPoint(nrm, hit.setFromMatrixPosition(f.group.matrixWorld));
    if (!ray.ray.intersectPlane(plane, hit)) return null;
    return f.group.worldToLocal(hit);
  }
  canvas.addEventListener("pointerdown", (e) => {
    wake();
    drag = { x: e.clientX, yaw: yawTarget };
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add("is-dragging");
  });
  canvas.addEventListener("pointermove", (e) => {
    if (drag) {
      yawTarget = soft(drag.yaw + ((e.clientX - drag.x) / canvas.clientWidth) * Math.PI * 1.6);
      hover = null;
    } else if (e.pointerType === "mouse") hover = e;
    wake();
  });
  const release = () => {
    if (drag) canvas.closest(".showcase")?.classList.add("turned");
    drag = null;
    yawTarget = Math.max(-TURN, Math.min(TURN, yawTarget));
    canvas.classList.remove("is-dragging");
    kick();
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("pointerleave", () => {
    hover = null;
    kick();
  });
  // keyboard: arrows turn the fighter when the canvas has focus
  canvas.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    yawTarget = Math.max(-TURN, Math.min(TURN, yawTarget + (e.key === "ArrowLeft" ? -0.35 : 0.35)));
    e.preventDefault();
    wake();
  });

  new IntersectionObserver(([en]) => {
    visible = en!.isIntersecting; // one observed canvas, so every callback has one entry
    if (visible) wake();
  }).observe(canvas);
  new ResizeObserver(() => {
    dirty = true;
    kick();
  }).observe(canvas);
  document.addEventListener("visibilitychange", wake);

  const onScreen = () => visible && !document.hidden;
  function wake() {
    wokeAt = performance.now();
    kick();
  }
  function kick() {
    if (!disposed && !raf && visible && !document.hidden) raf = requestAnimationFrame(frame);
  }
  function frame(now: number) {
    raf = 0;
    if (disposed || !canvas.isConnected || !resize()) return;
    // phones keep the card in view the whole time (sticky bar): idle at 30 fps there to save battery
    // with a rival on stage it plays at full frame rate, from its entrance to the end of the duel
    const at = duelStart === null ? -1 : reduced ? DUEL_END : Math.min(DUEL_END, (now - duelStart) / 1000),
      dueling = duelStart !== null && at < DUEL_END;
    if (innerWidth < 900 && !drag && !dirty && !rival && now - drawn < 30) return kick();
    drawn = now;
    const dt = Math.min(0.05, last ? (now - last) / 1000 : 0.016);
    last = now;
    const t = now / 1000,
      live = !reduced && !slow;
    // the sway and breath ease out before the arena stops, so it comes to rest instead of freezing mid-turn
    const calm = Math.max(0, Math.min(1, (AWAKE_MS - (now - wokeAt)) / 2000)),
      awake = now - wokeAt < AWAKE_MS;
    const assembling = now - builtAt < 1400 || leaving.length > 0;
    const a = reduced ? 1 : Math.max(0, Math.min(1, (now - builtAt) / buildMs));
    // idle sway when nobody is dragging, so the voxels read as solid
    const sway = live && !drag ? Math.sin(t * 0.45) * 0.22 * calm : 0;
    yaw += (yawTarget + sway - yaw) * (1 - Math.exp(-dt * 6));
    // the viewer's fighter steps forward to its side and turns to face the rival; the camera pulls back as the duel starts
    const wantMood = duelStart === null ? 0 : 1;
    mood = reduced ? wantMood : mood + (wantMood - mood) * (1 - Math.exp(-dt * 4));
    // with a rival on stage the pair stands apart at their sides, before the duel too, so they never overlap
    const wantSide = rival ? 1 : 0;
    side = reduced ? wantSide : side + (wantSide - side) * (1 - Math.exp(-dt * 4));
    // in the duel stance the viewer's fighter turns toward the rival at +x, the rival turns back toward it
    table.rotation.y = yaw * (1 - mood) + TURN_TO_FACE * mood;
    const camTarget = rival ? Math.max(camHome.z, fitZ) : camHome.z;
    camZ = reduced ? camTarget : camZ + (camTarget - camZ) * (1 - Math.exp(-dt * 4));
    const swing = duelStart === null || reduced ? undefined : SWINGS.findLast((w) => at >= w.blow - 0.1),
      since = swing ? at - swing.blow : 0,
      hitK = swing?.damage && since >= 0 && since < 0.6 ? (1 - since / 0.6) * (swing.crit ? 1 : 0.45) : 0,
      lunge = swing && since < 0.25 ? Math.sin(((since + 0.1) / 0.35) * Math.PI) * 0.35 : 0,
      shake = hitK > 0 ? Math.sin(t * 70) * 0.05 * hitK : 0;
    table.position.x = -DUEL_X * side + (swing?.by === "kai" ? lunge : 0);
    camera.position.set(
      camHome.x + Math.sin(t * 61) * 0.06 * hitK,
      camHome.y + Math.sin(t * 47) * 0.05 * hitK,
      camZ * (1 + 0.2 * mood),
    );
    camera.lookAt(0, camLookY, 0);
    for (let i = leaving.length - 1; i >= 0; i--) {
      const l = leaving[i]!, // in range: i counts down from leaving.length - 1
        k = (now - l.at) / OUT;
      if (k >= 1) {
        leaving.splice(i, 1);
        if (l.key) keep(l.f, l.key);
        else l.f.dispose();
      } else {
        l.f.pointer = null;
        l.f.update(1 - k);
      }
    }
    if (fighter) {
      fighter.pointer = hover && !drag && !dueling ? pointerOn(fighter, hover) : null;
      fighter.update(a);
      fighter.group.rotation.z = -(0.07 * mood + (swing?.by === "kai" ? lunge : 0) * 0.25);
    }
    pets.forEach((pet, i) => {
      pet.pointer = null;
      const late = PET_IN[i] ?? 0.29; // each slot gathers in later than the one before it, and all of them finish
      pet.update(Math.max(0, (a * 1.15 - late) / (1.15 - late)));
    });
    if (rival) {
      const step = swing?.by === "rin" ? lunge : 0,
        // stands apart and facing the viewer's fighter before the command, built through the duel; gone when the winner is called
        built = 1 - range(at, 6.05, DUEL_END);
      rival.group.visible = built > 0;
      rival.group.position.set(DUEL_X - step + shake, 0, 0.15);
      rival.group.rotation.y = -TURN_TO_FACE * mood; // turns back toward the viewer's fighter
      rival.group.rotation.z = 0.05 * built - shake * 0.8 + step * 0.25;
      // cubes break off with each hit; it never thins past this, so the last blow still has a body to break
      const hurt = at < 0 ? 0 : Math.min(0.84, (START_HP - duelAt(at).hpRin) / START_HP);
      rival.hurt = reduced || hurt === 0 ? hurt : rival.hurt + (hurt - rival.hurt) * (1 - Math.exp(-dt * 6));
      rival.hurtAt.x = rival.width * 0.3;
      rival.hurtAt.y = rival.height * 0.55;
      rival.update(built);
    }
    for (const { mesh, seed } of lanterns.flames)
      mesh.material.emissiveIntensity = live
        ? 2.8 + Math.sin(t * 9 + seed) * 0.35 + Math.sin(t * 23 + seed * 3) * 0.2
        : 2.8;
    if (live) {
      sky.material.uniforms.uTime.value = t;
      embers.material.uniforms.uTime.value = t;
      island.userData.rune.uTime.value = t;
      if (fighter) fighter.group.position.y = Math.max(0, Math.sin(t * 2.2)) * 0.015 * calm; // a breath
    }
    composer.render(dt);
    dirty = false;
    // a slow machine (software rendering) gets a still arena: render only when something changes
    if (!slow && live) {
      frames.push(dt);
      if (frames.length === 50) {
        const avg = frames.reduce((x, y) => x + y, 0) / frames.length;
        if (avg > 0.045) {
          slow = true;
          dpr = 1;
          renderer.setPixelRatio(1);
          composer.setPixelRatio(1);
          bloom.enabled = false;
          dirty = true;
          canvas.width = 0;
        }
        frames.length = 0;
      }
    }
    const moving =
      Math.abs(yawTarget + sway - yaw) > 0.002 ||
      drag ||
      fighter?.settling ||
      assembling ||
      Math.abs(wantMood - mood) > 0.002 ||
      Math.abs(wantSide - side) > 0.002 ||
      Math.abs(camTarget - camZ) > 0.002;
    if ((live && awake) || moving || dirty || dueling) kick();
    else {
      last = 0;
      frames.length = 0;
    } // at rest: the next wake starts a fresh clock and a fresh speed sample
  }
  kick();
  const memory = () => ({
    geometries: renderer.info.memory.geometries,
    textures: renderer.info.memory.textures,
    slow,
    leaving: leaving.length,
    rivalsLeaving: leaving.filter((l) => l.rival).length,
  });
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(raf);
    raf = 0;
    for (const f of new Set([fighter, ...pets, rival, ...leaving.map((l) => l.f), ...cache.drain()])) f?.dispose();
    leaving.length = 0;
    const textures = new Set<THREE.Texture>();
    const materials = new Set<THREE.Material>();
    scene.traverse((o) => {
      const drawable = o as THREE.Mesh; // a traverse hits non-meshes too; only those with geometry/material are read
      if (!drawable.geometry || !drawable.material) return;
      drawable.geometry.dispose();
      if ((drawable as THREE.InstancedMesh).isInstancedMesh) (drawable as THREE.InstancedMesh).dispose();
      const mats = Array.isArray(drawable.material) ? drawable.material : [drawable.material];
      for (const m of mats) materials.add(m);
    });
    for (const m of materials) {
      for (const v of Object.values(m)) {
        if (v instanceof THREE.Texture) textures.add(v);
        // shader uniforms hold their textures one level down
        if (v && typeof v === "object" && "value" in v && (v as { value?: unknown }).value instanceof THREE.Texture)
          textures.add((v as { value: THREE.Texture }).value);
      }
      m.dispose();
    }
    for (const t of textures) t.dispose();
    scene.environment?.dispose();
    envTarget.dispose();
    const shadowMap = lights.key.shadow.map;
    if (shadowMap) {
      shadowMap.depthTexture?.dispose();
      shadowMap.texture.dispose();
      shadowMap.dispose();
    }
    for (const pass of composer.passes) pass.dispose();
    target.dispose();
    composer.dispose();
    renderer.dispose();
  };
  const screen = () => {
    camera.updateMatrixWorld();
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    const box = (object: THREE.Object3D): ScreenBox => {
      const b = new THREE.Box3().setFromObject(object);
      const out = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      const corner = new THREE.Vector3();
      for (const x of [b.min.x, b.max.x])
        for (const y of [b.min.y, b.max.y])
          for (const z of [b.min.z, b.max.z]) {
            corner.set(x, y, z).project(camera);
            const sx = ((corner.x + 1) / 2) * w,
              sy = ((1 - corner.y) / 2) * h;
            out.x0 = Math.min(out.x0, sx);
            out.y0 = Math.min(out.y0, sy);
            out.x1 = Math.max(out.x1, sx);
            out.y1 = Math.max(out.y1, sy);
          }
      return out;
    };
    return {
      kai: fighter ? box(fighter.group) : null,
      rival: rival && rival.group.visible ? box(rival.group) : null,
    };
  };
  return { set, setRival, duel, memory, screen, dispose };
}
