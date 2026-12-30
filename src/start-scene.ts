// The 3D arena behind the top of /start: one duel or event per scroll scene, drawn live with the home page's arena.
// Everything in it is made up on the page: a typed name is only written over a fighter, never looked up or sent.
// src/start.ts owns the scroll and the page; this file only draws, and says so through onFail when it can't.
// Every `!` below reads an index inside a fixed list of this file (four shots plus one, two duelists, six chatters).
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { filmPass } from "./intro/film.ts";
import { loadImage, sampleSprite, spriteBox, VoxelFighter, type SpriteFrame } from "./intro/voxels.ts";
import {
  addNightLights,
  bakeNightEnv,
  buildClouds,
  buildEmbers,
  buildIsland,
  buildIslets,
  buildLanterns,
  buildSky,
} from "./intro/world.ts";
import { ATTACKS, planDuel, type Blow } from "./start-duel.ts";
import { pacer, PLAIN, QUALITY } from "./start-pace.ts";
import {
  between,
  buildChest,
  buildCubes,
  buildSlash,
  buildStreaks,
  buildWave,
  clamp,
  ease,
  easeOut,
  range,
} from "./start-props.ts";
import { h } from "./ui.ts";

type Parts = {
  canvas: HTMLCanvasElement; // fills the stage
  tags: HTMLElement; // the names and numbers over the fighters
  progress: () => number; // where the scroll is, 0 to 4: whole numbers are the scenes
  copyEnd: () => number; // px from the stage's top that the page's copy covers across its whole width
  copyLeft: () => number; // px from the stage's left where copy on the right starts, or Infinity
  calm: boolean; // reduced motion: each scene is one finished still
  onFail: () => void; // the arena stopped for good: a lost context, an error or a machine too slow for it
};
export type Scene = {
  duel: (name: string) => void; // the opening fight again, with this name over the streamer's fighter
  call: (name: string) => void; // only the name
  again: () => void; // the scene on screen, from its start
  clash: (name?: string) => void; // the seal's stamp: a flash, a shockwave and a fresh exchange
  stop: () => void;
};

// the scenes by number, in scroll order; 0 and 4 are the streamer's own duel
const GUESTS = 1,
  LOOT = 2,
  RAID = 3;
type Shot = { p: [number, number, number]; l: [number, number, number]; side: number };
// where the camera stands, what it looks at, and which side of the picture the copy leaves free
const SHOTS: Shot[] = [
  { p: [-1.1, 1.75, 8.3], l: [0, 1.65, 0], side: 1 },
  { p: [1.7, 0.95, 6.9], l: [0, 1.35, 0], side: 1 },
  { p: [-1.6, 2.4, 9.4], l: [0, 1.6, 0], side: -1 },
  { p: [1.2, 5.9, 9.6], l: [0, 0.75, 0], side: 1 },
  { p: [0, 1.7, 9.6], l: [0, 1.9, 0], side: 0 },
];
const SETTLE = [3.2, 1.8, 4.2, 5.5, 1.5]; // reduced motion: the second of each scene that makes its still
const CROWD: [id: string, name: string, x: number, z: number][] = [
  ["goblin-knight", "moss", -3.05, -1.5],
  ["red-samurai", "pip", -2.2, -2.45],
  ["goblin-mage", "vee", -0.95, -3],
  ["twin-blade", "dax", 0.95, -3],
  ["blue-samurai", "otto", 2.2, -2.45],
  ["red-swordswoman", "suki", 3.05, -1.5],
];
const LOOTERS = [2, 5, 0, 3, 1, 4]; // the order the crowd types !loot
const RAIDERS = 40,
  RAID_LOOKS =
    "knight pumpkin robot mushroom pirate-captain npp-frog space-soldier cat hero-knight santa ninja pixel-raptor".split(
      " ",
    );
const HEADER = 60; // px the page's header takes at the top of the stage
const BLOW = 1.5, // seconds one blow takes, and when in it the hit lands
  HIT = 0.62;

/** Lets the page answer a scroll or a tap between two heavy steps of the build. */
const breathe = () => new Promise<void>((go) => setTimeout(go));

/** Loads the art, builds the arena and starts it. Rejects without WebGL or when a picture can't load. */
export async function startScene({ canvas, tags, progress, copyEnd, copyLeft, calm, onFail }: Parts): Promise<Scene> {
  const small = matchMedia("(max-width: 760px)").matches,
    shadows = !small;
  // the art first: without it there is no arena to set up
  const ids = new Set([...Object.keys(ATTACKS), ...CROWD.map(([id]) => id), ...RAID_LOOKS]),
    idle = new Map<string, HTMLImageElement>(),
    sheets = new Map<string, HTMLImageElement>();
  await Promise.all([
    ...[...ids].map(async (id) => idle.set(id, await loadImage(`/assets/idle/${id}.png`))),
    ...Object.entries(ATTACKS).map(async ([id, { url }]) => sheets.set(id, await loadImage(url))),
  ]);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.2;
  renderer.shadowMap.enabled = shadows;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const scene = new THREE.Scene(),
    camera = new THREE.PerspectiveCamera(36, 1, 0.1, 200);
  scene.fog = new THREE.FogExp2(0x0d0906, 0.02);
  const sky = buildSky();
  scene.add(sky);
  bakeNightEnv(renderer, scene);
  const lights = addNightLights(scene, {
    hemi: 0.7,
    cool: 0.8,
    key: 2,
    rim: 1.6,
    shadowMap: 2048,
    shadowBox: { left: -5, right: 5, top: 5, bottom: -5 },
  });
  lights.key.castShadow = shadows;
  const island = buildIsland({ shadows }),
    lanterns = buildLanterns(),
    embers = buildEmbers(small ? 400 : 1100),
    islets = buildIslets(),
    clouds = buildClouds(),
    clash = new THREE.PointLight(0xffc070, 0, 9, 2);
  clash.position.set(0, 1.4, 1.4);
  const cubes = buildCubes(small ? 1400 : 2600, shadows),
    slash = buildSlash(),
    wave = buildWave(),
    streaks = buildStreaks(RAIDERS),
    { chest, lid, chute, beam } = buildChest(shadows);
  scene.add(island, lanterns.group, embers, islets.group, clouds.group, clash);
  scene.add(cubes.mesh, slash, wave, chest, ...streaks);

  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: small ? 0 : 4 }),
    composer = new EffectComposer(renderer, target),
    bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.6, 0.55, 0.8),
    film = filmPass();
  const drawn = composer.renderTarget2; // the scene lands here
  composer.renderTarget1.samples = 0; // only ever holds the finished flat picture, which has no edges to smooth
  for (const pass of [new RenderPass(scene, camera), bloom, new OutputPass(), film]) composer.addPass(pass);

  // ---- the cast
  /** A sprite as cubes: rows is about how many cubes tall, size overrides the cube's edge. */
  function body(id: string, height: number, rows: number, layers: number, o: { attack?: boolean; size?: number } = {}) {
    const image = (o.attack ? sheets : idle).get(id)!, // loaded above
      cell: SpriteFrame = o.attack ? ATTACKS[id]!.cell : { x: 0, y: 0, w: image.naturalWidth, h: image.naturalHeight };
    // the sheets leave empty space around a character: measure it without that
    const tight = spriteBox(image, cell) ?? cell,
      step = o.size ? 1 : Math.max(1, Math.round(tight.h / rows)),
      sprite = sampleSprite(image, tight, step);
    return new VoxelFighter(sprite, {
      size: o.size ?? height / sprite.rows,
      layers,
      scatter: layers === 5 ? "rain" : "burst", // the crowd rains in, the duelists fly together
      seed: id.length,
      shadows,
    });
  }
  function tag(name: string, lead = false) {
    const el = h("div", { class: lead ? "tag lead" : "tag" }, h("i", {}, h("b")), h("span", {}, name));
    tags.append(el);
    return el;
  }
  type Lead = {
    side: 1 | -1;
    idle: VoxelFighter;
    attack: VoxelFighter;
    root: THREE.Group;
    label: HTMLElement;
    x: number; // where it stands, before a blow pushes it
    z: number;
    hp: number;
    shown: number; // the health bar, easing toward hp
    built: number; // 0 to 1: its cubes flying together
    down: boolean;
    hopAt: number;
  };
  async function lead(id: string, name: string, side: 1 | -1, height: number): Promise<Lead> {
    const standing = body(id, height, 90, 7);
    await breathe();
    const attack = body(id, height, 90, 7, { attack: true, size: standing.size }),
      root = new THREE.Group();
    await breathe();
    attack.update(1);
    attack.group.visible = false;
    root.add(standing.group, attack.group);
    root.scale.x = -side;
    root.position.x = side * 1.45;
    root.visible = false;
    scene.add(root);
    const label = tag(name, true);
    const place = { x: root.position.x, z: 0 };
    return {
      side,
      idle: standing,
      attack,
      root,
      label,
      ...place,
      hp: 100,
      shown: 100,
      built: 0,
      down: false,
      hopAt: -9,
    };
  }
  const hosts: [Lead, Lead] = [
      await lead("crimson-warlord", "juno", -1, 2.45),
      await lead("shuten-oni", "kai", 1, 2.6),
    ],
    guests: [Lead, Lead] = [await lead("twin-blade", "dax", -1, 2.2), await lead("red-swordswoman", "suki", 1, 2.2)],
    everyone = [...hosts, ...guests];
  let leads = hosts;
  const crowd: { f: VoxelFighter; x: number; z: number; i: number; label: HTMLElement; hopAt: number }[] = [];
  for (const [i, [id, name, x, z]] of CROWD.entries()) {
    const f = body(id, 1.45, 48, 5);
    f.group.position.set(x, 0, z);
    f.group.rotation.y = -x * 0.13;
    if (x > 0) f.group.scale.x = -1;
    scene.add(f.group);
    crowd.push({ f, x, z, i, label: tag(name), hopAt: -9 });
    await breathe();
  }
  // raiders share one set of cubes per look, so 40 of them stay cheap
  const looks = RAID_LOOKS.map((id) => {
    const f = body(id, 1.05, 30, 4);
    f.update(1);
    return f.mesh;
  });
  const raiders = Array.from({ length: RAIDERS }, (_, i) => {
    const look = looks[i % looks.length]!, // in range
      mesh = new THREE.InstancedMesh(look.geometry, look.material, 1);
    mesh.instanceMatrix = look.instanceMatrix;
    mesh.instanceColor = look.instanceColor;
    mesh.count = look.count;
    mesh.frustumCulled = false;
    mesh.castShadow = shadows;
    // a sunflower spread fills the round floor evenly
    const angle = i * 2.39996,
      r = 0.55 + 2.55 * Math.sqrt((i + 0.5) / RAIDERS),
      group = new THREE.Group();
    group.add(mesh);
    group.position.set(Math.cos(angle) * r, 0, Math.sin(angle) * r * 0.95 + 0.1);
    group.rotation.y = between(-0.35, 0.35);
    group.visible = false;
    scene.add(group);
    const delay = 0.8 + i * 0.075 + between(0, 0.12);
    return { group, delay, landed: false, face: i % 2 ? -1 : 1, seed: between(0, 6) };
  });

  // ---- the story
  let now = 0, // the arena's clock: it slows down for a hard hit
    slow = 1,
    shake = 0,
    flash = 0,
    beat = -1,
    beatAt = 0,
    chestStep = 0, // how far the chest's story is: landed, open, then one per !loot
    blows: Blow[] = [],
    turn = 0,
    turnAt = 0,
    landed = false, // this blow's hit has happened
    overAt = -1,
    slashAt = -9,
    slashDir = 1,
    waveAt = -9;
  const floats: { el: HTMLElement; at: THREE.Vector3; since: number; life: number; rise: number }[] = [];
  function float(text: string, x: number, y: number, z: number, kind: "hit" | "crit" | "miss" | "say") {
    const el = h("div", { class: "float " + kind }, text),
      say = kind === "say";
    tags.append(el);
    floats.push({ el, at: new THREE.Vector3(x, y, z), since: now, life: say ? 1.9 : 1.15, rise: say ? 0.15 : 0.75 });
  }
  function shock(x: number, z: number) {
    wave.position.set(x, 0.075, z);
    waveAt = now;
  }
  function show(f: Lead, attacking: boolean) {
    f.idle.group.visible = !attacking;
    f.attack.group.visible = attacking;
  }
  function newDuel(delay: number) {
    blows = planDuel();
    // the streamer's side wins most of the time
    if (blows.at(-1)?.by === 1 && Math.random() < 0.65) blows = blows.map((b) => ({ ...b, by: b.by ? 0 : 1 }));
    turn = 0;
    turnAt = now + delay;
    landed = false;
    overAt = -1;
    for (const f of leads) {
      f.hp = f.shown = 100;
      if (f.down) f.built = 0;
      f.down = false;
      f.root.visible = true;
      show(f, false);
    }
  }
  function enter(next: number) {
    beat = next;
    beatAt = now;
    chestStep = 0;
    leads = beat === GUESTS ? guests : hosts;
    for (const f of everyone)
      if (!leads.includes(f)) {
        f.root.visible = false;
        f.built = 0;
      } else if (!f.root.visible) {
        f.built = 0;
        f.down = false;
      }
    newDuel(beat === LOOT || beat === RAID ? 1.6 : 2);
    if (beat === GUESTS) float("!fight @suki", -1.45, 3.3, 0, "say");
    for (const r of raiders) {
      const { x, z } = r.group.position;
      r.landed = false;
      if (beat !== RAID && r.group.visible) cubes.burst(x, 0.5, z, 5, 1.6, [0xe0b45a, 0x7a4620]);
      if (beat !== RAID) r.group.visible = false;
    }
  }
  const tint = new THREE.Color(),
    from = new THREE.Vector3();
  /** The knocked-out fighter falls apart into its own cubes. */
  function shatter(f: Lead, dir: number) {
    const { mesh, home, count, size } = f.idle,
      every = Math.max(1, Math.ceil(count / (small ? 500 : 1300)));
    for (let i = 0; i < count; i += every) {
      mesh.getColorAt(i, tint);
      from.set(
        f.root.position.x + home[i * 3]! * f.root.scale.x, // in range
        home[i * 3 + 1]!, // in range
        f.root.position.z + home[i * 3 + 2]!, // in range
      );
      const vx = dir * between(0.6, 2.8) * 1.7 + between(-1, 1);
      cubes.toss(from, [vx, between(0.4, 4.6), between(-1.6, 2.6)], size * between(1.1, 2.3), between(1.6, 3.4), tint);
    }
    f.down = true;
    f.root.visible = false;
  }
  function land(blow: Blow, dir: number, foe: Lead) {
    const x = foe.root.position.x,
      at = x - dir * 0.2;
    if (blow.crit) slashAt = now;
    slashDir = dir;
    slash.position.set(at - dir * 0.75, 1.25, 0.75);
    if (!blow.damage) return float("miss", x, 2.7, 0.4, "miss");
    foe.hp = blow.left;
    foe.hopAt = now;
    flash = blow.crit ? 1 : 0.55;
    if (!calm) {
      shake = blow.crit ? 1 : 0.45;
      slow = blow.crit || !blow.left ? 0.16 : 0.5;
    }
    float("-" + blow.damage, x, 2.8, 0.5, blow.crit ? "crit" : "hit");
    const sparks = [0xffd9a0, 0xff7a2a, 0xc23a28];
    cubes.burst(at, 1.3, 0.3, blow.crit ? 90 : 40, blow.crit ? 3.4 : 2.3, sparks, 0.055, dir * 2.2);
    shock(x, 0);
    if (blow.left) return;
    shatter(foe, dir);
    overAt = now;
    cubes.burst(x, 1.2, 0, 60, 4.5, [0xffe0a0, 0xff9a40], 0.07);
  }
  function duel(dt: number, draw: boolean) {
    const aside = beat === LOOT || beat === RAID; // the duelists make room and wait
    let actor: Lead | null = null,
      swing = 0; // -0.3 draws back, 1 is the full lunge
    const blow = blows[turn];
    if (!aside && overAt < 0 && now >= turnAt && blow) {
      const t = now - turnAt,
        foe = leads[blow.by ? 0 : 1];
      actor = leads[blow.by];
      swing =
        t < 0.4
          ? -0.3 * ease(t / 0.4)
          : t < HIT
            ? -0.3 + 1.3 * easeOut((t - 0.4) / (HIT - 0.4))
            : 1 - ease(range(t, 0.95, 1.4));
      show(actor, t > 0.44 && t < 1.05);
      if (!landed && t >= HIT) {
        landed = true;
        land(blow, -actor.side, foe);
      }
      if (t > BLOW && overAt < 0) {
        turn++;
        turnAt = now + 0.15;
        landed = false;
      }
    }
    if (overAt > 0 && now - overAt > 0.9)
      for (const f of leads)
        if (!f.down) {
          show(f, false);
          if (now - f.hopAt > 1.1) f.hopAt = now; // the winner hops
        }
    if (overAt > 0 && now - overAt > 3.6) newDuel(1.7);
    const spot = aside ? 4.6 : beat === GUESTS ? 1.25 : 1.45;
    for (const f of leads) {
      const acting = actor === f,
        lunge = acting ? -Math.max(0, swing) * 1.5 - Math.min(0, swing) * 1.2 : 0,
        hop = now - f.hopAt,
        won = overAt > 0;
      f.shown += (f.hp - f.shown) * (1 - Math.exp(-dt * 8));
      f.built = Math.min(1, f.built + dt * 0.55);
      f.x += (f.side * (spot + lunge) - f.x) * (1 - Math.exp(-dt * (acting ? 26 : 5)));
      f.z += ((aside ? -1.4 : 0) - f.z) * (1 - Math.exp(-dt * 4));
      const reel = f.hp < 100 && hop < 0.4 && !won ? Math.sin((hop / 0.4) * Math.PI) : 0,
        jump = hop < 0.5 ? Math.sin((hop / 0.5) * Math.PI) * (won ? 0.55 : 0.12) : 0;
      f.root.position.set(f.x + f.side * reel * 0.45, jump, f.z);
      f.root.rotation.set(0, f.side * -0.28, f.side * (acting ? swing * 0.1 : reel * -0.22));
      f.root.scale.y = 1 + Math.sin(now * 2.4 + f.side) * 0.012; // breathing
      f.idle.hurt = ((100 - f.shown) / 100) * 0.55;
      f.idle.hurtAt = { x: 0.35, y: 1.3 };
      if (draw) f.idle.update(f.built);
    }
  }
  function loot() {
    let t = now - beatAt;
    if (beat === LOOT && t > 11.5) {
      beatAt = now; // the next chest
      chestStep = t = 0;
    }
    chest.visible = beat === LOOT && t < 10.5;
    if (!chest.visible) return;
    const fall = range(t, 0.2, 2.7),
      down = t - 2.7, // seconds since it touched the floor
      fold = range(down, 0, 0.9),
      spread = 1 + range(down, 0, 0.6) * 0.5;
    chest.scale.setScalar(0.85 * (1 - range(t, 9.8, 10.4)) + 0.001);
    chest.position.set(Math.sin(t * 1.7) * 0.4 * (1 - fall), 5.5 * (1 - fall) ** 1.15, 0.7);
    chest.rotation.set(0, (1 - fall) * 2.4, Math.sin(t * 2.3) * 0.13 * (1 - fall));
    chute.visible = down < 0.9;
    chute.scale.set(spread, 1 - fold * 0.93, spread);
    chute.position.x = fold * 0.8;
    const open = easeOut(range(down, 0.7, 1.2));
    lid.rotation.x = -1.95 * open;
    beam.material.uniforms.uA.value = open * (0.36 + Math.sin(now * 5) * 0.1) * (1 - range(t, 9.2, 9.9));
    if (chestStep === 0 && down >= 0) {
      chestStep = 1;
      shock(0, 0.7);
      cubes.burst(0, 0.15, 0.7, 70, 3, [0x8a6a4a, 0x52301a, 0xe0b45a]);
      if (!calm) shake = 0.8;
    }
    if (chestStep === 1 && down >= 0.75) {
      chestStep = 2;
      flash = 0.8;
      cubes.burst(0, 0.9, 0.7, small ? 90 : 190, 4.4, [0xffd070, 0xffb040, 0xfff0c0], 0.075);
    }
    const looter = LOOTERS[chestStep - 2];
    if (looter === undefined || down < 1.5 + (chestStep - 2) * 0.62) return;
    chestStep++;
    const c = crowd[looter]!; // in range
    float("!loot", c.x, 2.15, c.z, "say");
    c.hopAt = now + 0.75;
    for (let n = 0; n < 16; n++) {
      const start = new THREE.Vector3(between(-0.3, 0.3), 0.9, 0.7),
        end = new THREE.Vector3(c.x + between(-0.2, 0.2), between(0.5, 1.1), c.z + 0.2);
      cubes.send(start, end, 0.62 + n * 0.028, 0.085, n % 3 ? 0xffc850 : 0xfff0c0);
    }
  }
  function raid() {
    const t = now - beatAt;
    raiders.forEach((r, i) => {
      const { group } = r,
        trail = streaks[i]!, // in range
        k = range(t, r.delay, r.delay + 0.65);
      trail.visible = beat === RAID && k > 0 && k < 1;
      if (beat !== RAID) return;
      const { x, z } = group.position,
        y = 11 * (1 - k * k),
        after = t - r.delay - 0.65;
      group.visible = t > r.delay;
      trail.position.set(x, y + 2.3, z);
      if (!r.landed && k === 1) {
        r.landed = true;
        cubes.burst(x, 0.1, z, 9, 1.9, [0xffb060, 0x8a6a4a], 0.05);
        flash = Math.max(flash, 0.22);
        if (!calm) shake = Math.max(shake, 0.22);
        if (i % 8 === 0) shock(x, z);
      }
      const squash = after >= 0 && after < 0.35 ? Math.sin((after / 0.35) * Math.PI) * 0.35 : 0,
        cheer = after > 0.5 ? Math.max(0, Math.sin(now * 5 + r.seed)) * 0.16 : 0;
      group.position.y = y + cheer;
      group.scale.set(r.face * (1 + squash * 0.5), 1 - squash, 1 + squash * 0.5);
    });
  }
  function watch(draw: boolean) {
    const cheering = overAt > 0 && now - overAt < 2.6;
    for (const c of crowd) {
      const hop = now - c.hopAt,
        fighting = beat === GUESTS && guests.some((g) => g.label.textContent === c.label.textContent);
      c.f.group.visible = !fighting; // dax and suki are in the ring
      if (draw) c.f.update(range(now, 1 + c.i * 0.12, 2.6 + c.i * 0.12));
      c.f.group.position.y =
        hop > 0 && hop < 0.5
          ? Math.sin((hop / 0.5) * Math.PI) * 0.55
          : cheering
            ? Math.max(0, Math.sin(now * 8 + c.i)) * 0.22
            : 0;
    }
  }

  // ---- the camera: one shot per scene, blended by the scroll
  const pos = new THREE.Vector3(),
    look = new THREE.Vector3(),
    spare = new THREE.Vector3(),
    UP = new THREE.Vector3(0, 1, 0),
    pointer = { x: 0, y: 0, sx: 0, sy: 0 };
  let W = 1,
    H = 1,
    quality = 0;
  function shoot(dt: number) {
    const at = clamp(progress() / 4) * 4,
      b = calm ? Math.round(at) : at,
      i = Math.min(3, Math.floor(b)),
      k = ease(range(b - i, 0.22, 0.78)),
      a = SHOTS[i]!, // in range
      z = SHOTS[i + 1]!, // in range
      on = Math.round(b),
      tall = W / H < 0.8;
    if (on !== beat) enter(on);
    pos.fromArray(a.p).lerp(spare.fromArray(z.p), k);
    look.fromArray(a.l).lerp(spare.fromArray(z.l), k);
    const lift = Math.sin(k * Math.PI); // it rises and backs off between two shots
    pos.y += lift * 1.6;
    pos.z += lift * 1.4;
    if (!calm) pos.applyAxisAngle(UP, Math.sin(now * 0.22) * 0.13);
    if (tall)
      pos
        .sub(look)
        .multiplyScalar(on === RAID ? 1.25 : 1.42)
        .add(look);
    if (!calm) {
      const intro = easeOut(range(now, 0, 3.2)); // it flies in from high up
      if (intro < 1) pos.lerp(spare.set(10, 15, 26), 1 - intro).applyAxisAngle(UP, (1 - intro) * 2.2);
      pointer.sx += (pointer.x - pointer.sx) * (1 - Math.exp(-dt * 4));
      pointer.sy += (pointer.y - pointer.sy) * (1 - Math.exp(-dt * 4));
      pos.x += pointer.sx * 0.9;
      pos.y -= pointer.sy * 0.5;
      if (overAt > 0) pos.lerp(look, 0.16 * Math.sin(range(now - overAt, 0, 2.4) * Math.PI));
    }
    shake *= Math.exp(-dt * 5);
    pos.x += Math.sin(now * 71) * 0.09 * shake;
    pos.y = Math.max(0.4, pos.y + Math.sin(now * 57) * 0.08 * shake);
    camera.position.copy(pos);
    camera.lookAt(look);
    // the fighters move over to the side the copy leaves free; on phones they sit under it
    const side = THREE.MathUtils.lerp(a.side, z.side, k);
    camera.setViewOffset(W, H, tall ? 0 : -side * W * 0.17, tall ? -H * 0.16 : side ? 0 : -H * 0.1, W, H);
  }
  function place(el: HTMLElement, at: THREE.Vector3, visible: boolean, opacity = 1) {
    spare.copy(at).project(camera);
    const y = Math.max(HEADER + el.offsetHeight, (0.5 - spare.y * 0.5) * H),
      // kept inside the stage and under the page's header, so a long name or a high number isn't cut off or on a link
      half = Math.min(el.offsetWidth / 2, W / 2),
      x = Math.min(W - half, Math.max(half, (spare.x * 0.5 + 0.5) * W)),
      on = visible && spare.z < 1 && y - el.offsetHeight >= covered && x + half + 8 <= edge;
    el.style.opacity = on ? String(opacity) : "0";
    if (!on) return;
    el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-100%)`;
  }
  const over = new THREE.Vector3();
  let covered = 0, // a label that would touch the copy is left out
    edge = Infinity;
  function labels() {
    covered = copyEnd();
    edge = copyLeft();
    for (const f of everyone) {
      over.copy(f.root.position).y += f.idle.height + 0.28;
      place(f.label, over, leads.includes(f) && !f.down && f.built > 0.9 && beat <= GUESTS);
      f.label.querySelector("b")!.style.width = f.shown.toFixed(0) + "%"; // tag() made it
    }
    for (const c of crowd) {
      over.set(c.x, 1.65 + c.f.group.position.y, c.z);
      place(c.label, over, beat === LOOT && !small && now - beatAt > 0.5);
    }
    for (let i = floats.length - 1; i >= 0; i--) {
      const f = floats[i]!, // in range
        t = (now - f.since) / f.life;
      if (t >= 1) {
        f.el.remove();
        floats.splice(i, 1);
        continue;
      }
      over.copy(f.at).y += easeOut(t) * f.rise;
      place(f.el, over, true, 1 - range(t, 0.7, 1));
    }
  }

  // ---- drawing
  let odd = false;
  /** Draws from now on at the step the pacer picked. */
  function setQuality(next: number) {
    quality = next;
    const plain = quality >= PLAIN,
      samples = small || plain ? 0 : 4;
    renderer.shadowMap.autoUpdate = !plain;
    if (drawn.samples !== samples) {
      drawn.samples = samples;
      drawn.dispose(); // three makes it again with the new setting
    }
    resize();
  }
  function resize() {
    if (!canvas.clientWidth || !canvas.clientHeight) return; // the page shows its pictures instead
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    const most = Math.min(devicePixelRatio || 1, small ? 1.5 : 2, Math.sqrt((2560 * 1440) / (W * H))),
      ratio = most * QUALITY[quality]!; // in range
    renderer.setPixelRatio(ratio);
    composer.setPixelRatio(ratio);
    renderer.setSize(W, H, false);
    composer.setSize(W, H);
    bloom.resolution.set(W / 2, H / 2);
    camera.aspect = W / H;
    camera.fov = W / H < 0.8 ? 52 : 36;
    camera.updateProjectionMatrix();
    film.uniforms.uAspect.value = W / H;
    film.uniforms.uRes.value.set(W * ratio, H * ratio);
    embers.material.uniforms.uPx.value = (ratio * H) / 900;
  }
  /** draw = false only moves the clock: placing every cube and label on each of the hundreds of steps to a still took seconds. */
  function step(seconds: number, draw = true) {
    slow += (1 - slow) * (1 - Math.exp(-seconds * 3.2));
    if (slow > 0.97) slow = 1;
    const dt = seconds * slow;
    now += dt;
    shoot(seconds);
    duel(dt, draw);
    loot();
    raid();
    watch(draw);
    cubes.move(dt);
    flash *= Math.exp(-dt * 6);
    const cut = range(now - slashAt, 0, 0.3);
    slash.visible = cut > 0 && cut < 1;
    slash.material.uniforms.uP.value = cut;
    slash.scale.set(slashDir * 1.15, 1.15, 1);
    slash.rotation.z = slashDir * -0.35;
    wave.material.uniforms.uP.value = range(now - waveAt, 0, 0.8);
    clash.intensity = flash * 11;
    film.uniforms.uHit.value = calm ? 0 : flash * 0.8;
    film.uniforms.uTime.value = now;
    sky.material.uniforms.uTime.value = now;
    embers.material.uniforms.uTime.value = now;
    embers.material.uniforms.uBurst.value = flash * 2;
    for (const m of clouds.mats) m.uniforms.uTime.value = now;
    lights.warm.forEach((l, i) => (l.intensity = 16 + Math.sin(now * 7 + i * 2) * 1.5));
    for (const f of lanterns.flames) f.mesh.material.emissiveIntensity = 2.8 + Math.sin(now * 9 + f.seed) * 0.4;
    islets.list.forEach((islet, i) => {
      islet.g.position.y = islet.y + Math.sin(now * 0.4 + islet.seed) * 0.25;
      islet.g.rotation.y = now * 0.03 * (i % 2 ? 1 : -1);
    });
    island.userData.rune.uI.value = 1.1 + flash * 1.6;
    island.userData.rune.uTime.value = now;
    if (!draw) return;
    labels();
    if (quality >= PLAIN) renderer.shadowMap.needsUpdate = odd = !odd; // every other frame

    composer.render(seconds);
  }
  // Reduced motion: each scene jumps to one settled still, and nothing moves until the visitor scrolls or presses a button.
  function still(knockout = false) {
    step(0.001, false); // enters the scene the scroll is at
    const steps = knockout ? 900 : Math.max(SETTLE[beat]!, 4 - now) * 30;
    for (let i = 0; i < steps && !(knockout && overAt > 0 && now - overAt > 0.6); i++) step(1 / 30, false);
    step(0.001);
  }

  // The graphics programs first, built while the page still answers: the first drawing would wait for all of them.
  // Best effort: what isn't ready in time is built when it is drawn.
  renderer.setRenderTarget(drawn); // a program depends on what it draws into
  await Promise.race([renderer.compileAsync(scene, camera).catch(() => {}), new Promise((go) => setTimeout(go, 3000))]);
  renderer.setRenderTarget(null);
  if (renderer.getContext().isContextLost()) throw new Error("the graphics card dropped the arena while it loaded");

  let stopped = false,
    seen = true,
    last = 0;
  const pace = pacer();
  const quit = new AbortController(),
    { signal } = quit;
  function stop() {
    if (stopped) return;
    stopped = true;
    quit.abort();
    sizes.disconnect();
    sight.disconnect();
    tags.replaceChildren();
    renderer.dispose();
    renderer.forceContextLoss(); // gives the graphics memory back at once
  }
  function fail() {
    if (stopped) return;
    stop();
    onFail();
  }
  /** Runs one drawing job; an error in it ends the arena, not the page. */
  function safely(job: () => void) {
    if (stopped) return;
    try {
      job();
    } catch (error) {
      reportError(error);
      fail();
    }
  }
  const sizes = new ResizeObserver(() =>
      safely(() => {
        resize();
        if (calm && canvas.clientWidth) step(0); // the same moment at the new size: a still never moves on
      }),
    ),
    sight = new IntersectionObserver((all) => {
      seen = all.at(-1)?.isIntersecting ?? true;
      last = 0;
    });
  canvas.addEventListener("webglcontextlost", fail, { signal });
  document.addEventListener("visibilitychange", () => (last = 0), { signal });
  if (calm)
    addEventListener("scroll", () => Math.round(progress()) !== beat && safely(still), { signal, passive: true });
  else
    addEventListener(
      "pointermove",
      (e) => {
        if (e.pointerType !== "mouse") return;
        pointer.x = e.clientX / innerWidth - 0.5;
        pointer.y = e.clientY / innerHeight - 0.5;
      },
      { signal },
    );
  function loop(time: number) {
    if (stopped) return;
    requestAnimationFrame(loop);
    if (!seen || document.hidden) return;
    const gap = last ? time - last : 16;
    const next = last ? pace(gap, now > 3.5) : quality;
    last = time;
    if (next === "still") return fail();
    safely(() => step(Math.min(0.05, gap / 1000)));
    if (next === quality) return;
    setQuality(next);
  }
  safely(() => {
    resize();
    if (calm) still();
    else step(0.001);
  });
  if (stopped) throw new Error("the arena could not draw");
  sizes.observe(canvas);
  sight.observe(canvas);
  if (!calm) requestAnimationFrame(loop);

  const call = (name: string) => {
    hosts[0].label.querySelector("span")!.textContent = name; // tag() made it
  };
  return {
    call: (name) => {
      call(name);
      if (calm) safely(() => step(0)); // the tag's new width moves it
    },
    duel: (name) => {
      call(name);
      safely(() => {
        newDuel(1.9);
        if (calm) still(true);
        else shake = 0.5;
      });
    },
    again: () =>
      safely(() => {
        enter(beat);
        if (calm) still(beat === GUESTS);
      }),
    clash: (name) => {
      if (name) call(name);
      safely(() => {
        flash = 0.95;
        shock(0, 0);
        cubes.burst(0, 1.35, 0.3, small ? 35 : 60, 3.2, [0xffd9a0, 0xff9a40, 0xe0b45a], 0.065);
        if (calm) {
          shake = 0;
          step(0);
        } else {
          shake = 0.6;
          newDuel(0.15);
        }
      });
    },
    stop,
  };
}
