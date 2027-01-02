// The cast of the home page's arena: its tables and the builders that make each fighter's cubes.
// src/start-scene.ts calls the builders after their pictures load; src/start-cast-loader.ts schedules them.
// Every `!` below reads an id whose picture loaded before its builder ran, or a cell ATTACKS holds.
import * as THREE from "three";
import { sampleSprite, spriteBox, VoxelFighter, type SpriteFrame } from "./intro/voxels.ts";
import { ATTACKS } from "./start-duel.ts";
import { between } from "./start-props.ts";
import { makeTag } from "./start-tags.ts";
import { castUnits, type CastUnit } from "./start-cast.ts";

const CROWD: [id: string, name: string, x: number, z: number][] = [
  ["goblin-knight", "moss", -3.05, -1.5],
  ["red-samurai", "pip", -2.2, -2.45],
  ["goblin-mage", "vee", -0.95, -3],
  ["twin-blade", "dax", 0.95, -3],
  ["blue-samurai", "otto", 2.2, -2.45],
  ["red-swordswoman", "suki", 3.05, -1.5],
];
export const HOST_CAST: [id: string, name: string, side: 1 | -1, height: number][] = [
  ["crimson-warlord", "juno", -1, 2.45],
  ["shuten-oni", "kai", 1, 2.6],
];
const GUEST_CAST: [id: string, name: string, side: 1 | -1, height: number][] = [
  ["twin-blade", "dax", -1, 2.2],
  ["red-swordswoman", "suki", 1, 2.2],
];
export const LOOTERS = [2, 5, 0, 3, 1, 4]; // the order the crowd types !loot
export const RAIDERS = 40,
  RAID_LOOKS =
    "knight pumpkin robot mushroom pirate-captain npp-frog space-soldier cat hero-knight santa ninja pixel-raptor".split(
      " ",
    );

export type Lead = {
  side: 1 | -1;
  idle: VoxelFighter;
  attack: VoxelFighter | null; // the attack pose is built after the first frame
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
export type Crowd = {
  f: VoxelFighter;
  x: number;
  z: number;
  i: number;
  label: HTMLElement;
  hopAt: number;
  from: number; // when it starts to rain in: a late one still assembles instead of popping up
};
export type Raider = { group: THREE.Group; delay: number; landed: boolean; face: number; seed: number };

type CastBuildOptions = {
  scene: THREE.Scene;
  tags: HTMLElement;
  idle: Map<string, HTMLImageElement>;
  sheets: Map<string, HTMLImageElement>;
  shadows: boolean;
  onboarding: boolean;
  now: () => number;
};

/** Lets the page answer a scroll or a tap between two heavy steps of the build. */
const breathe = () => new Promise<void>((go) => setTimeout(go));

/** Builds the two hosts (the caller adds them to the scene) and the builders for everyone else, who wait until the loader runs theirs. */
export async function createCastBuild(o: CastBuildOptions) {
  const { scene, tags, idle, sheets, shadows, onboarding, now } = o;
  const units: CastUnit[] = castUnits(
    HOST_CAST.map(([id]) => id),
    // onboarding never shows guests or raiders: enter() keeps the hosts as leads, and the raid scene never runs
    onboarding ? [] : GUEST_CAST.map(([id]) => id),
    CROWD.map(([id]) => id),
    onboarding ? [] : RAID_LOOKS,
  );
  /** A sprite as cubes: rows is about how many cubes tall, size overrides the cube's edge. */
  function body(
    id: string,
    height: number,
    rows: number,
    layers: number,
    opt: { attack?: boolean; size?: number } = {},
  ) {
    const image = (opt.attack ? sheets : idle).get(id)!, // built only after its picture has loaded
      cell: SpriteFrame = opt.attack
        ? ATTACKS[id]!.cell // ATTACKS holds every attack id
        : { x: 0, y: 0, w: image.naturalWidth, h: image.naturalHeight };
    // the sheets leave empty space around a character: measure it without that
    const tight = spriteBox(image, cell) ?? cell,
      step = opt.size ? 1 : Math.max(1, Math.round(tight.h / rows)),
      sprite = sampleSprite(image, tight, step);
    return new VoxelFighter(sprite, {
      size: opt.size ?? height / sprite.rows,
      layers,
      scatter: layers === 5 ? "rain" : "burst", // the crowd rains in, the duelists fly together
      seed: id.length,
      shadows,
    });
  }
  const leadById = new Map<string, Lead>();
  function makeLead(id: string, name: string, side: 1 | -1, height: number): Lead {
    const standing = body(id, height, 90, 7),
      root = new THREE.Group();
    root.add(standing.group);
    root.scale.x = -side;
    root.position.x = side * 1.45;
    root.visible = onboarding;
    const label = makeTag(tags, name, true);
    const made: Lead = {
      side,
      idle: standing,
      attack: null,
      root,
      label,
      x: root.position.x,
      z: 0,
      hp: 100,
      shown: 100,
      built: onboarding ? 1 : 0,
      down: false,
      hopAt: -9,
    };
    leadById.set(id, made);
    return made;
  }
  function addAttack(id: string, lead: Lead) {
    const attack = body(id, 0, 90, 7, { attack: true, size: lead.idle.size });
    attack.update(1);
    attack.group.visible = false;
    lead.root.add(attack.group);
    lead.attack = attack;
  }
  const hostList: Lead[] = [];
  for (const [id, name, side, height] of HOST_CAST) {
    await breathe();
    hostList.push(makeLead(id, name, side, height));
  }
  await breathe();
  const [host0, host1] = hostList;
  if (!host0 || !host1) throw new Error("the start scene needs two hosts");
  const hosts: [Lead, Lead] = [host0, host1],
    guestList: Lead[] = [],
    everyone: Lead[] = [...hosts];
  let guests: [Lead, Lead] | null = null;
  const crowd: Crowd[] = [],
    raiders: Raider[] = [],
    looks: THREE.InstancedMesh[] = [];
  let builtLooks = 0;
  const builders = new Map<string, () => void>();
  for (const [id] of HOST_CAST)
    builders.set("attack:" + id, () => {
      const lead = leadById.get(id);
      if (lead) addAttack(id, lead);
    });
  if (!onboarding) {
    for (const [id, name, side, height] of GUEST_CAST) {
      builders.set("guest:" + id, () => {
        const lead = makeLead(id, name, side, height);
        scene.add(lead.root);
        guestList.push(lead);
        guestList.sort((a, b) => a.side - b.side); // pictures arrive in any order; the left fighter comes first
        everyone.push(lead);
        const [first, second] = guestList;
        if (guestList.length === GUEST_CAST.length && first && second) guests = [first, second];
      });
      builders.set("attack:" + id, () => {
        const lead = leadById.get(id);
        if (lead) addAttack(id, lead);
      });
    }
  }
  for (const [i, [id, name, x, z]] of CROWD.entries())
    builders.set("crowd:" + id, () => {
      const f = body(id, 1.45, 48, 5);
      f.group.position.set(x, 0, z);
      f.group.rotation.y = -x * 0.13;
      if (x > 0) f.group.scale.x = -1;
      scene.add(f.group);
      crowd.push({ f, x, z, i, label: makeTag(tags, name), hopAt: -9, from: Math.max(1 + i * 0.12, now()) });
      crowd.sort((a, b) => a.i - b.i); // LOOTERS counts them in this order, whichever picture came first
    });
  if (!onboarding)
    for (const [lookIndex, id] of RAID_LOOKS.entries())
      builders.set("raid:" + id, () => {
        const f = body(id, 1.05, 30, 4);
        f.update(1);
        looks[lookIndex] = f.mesh;
        if (++builtLooks < RAID_LOOKS.length) return;
        // raiders share one set of cubes per look, so 40 of them stay cheap; built in index order so streaks line up
        for (let i = 0; i < RAIDERS; i++) {
          const look = looks[i % RAID_LOOKS.length];
          if (!look) continue;
          const mesh = new THREE.InstancedMesh(look.geometry, look.material, 1);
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
          raiders[i] = { group, delay, landed: false, face: i % 2 ? -1 : 1, seed: between(0, 6) };
        }
      });
  return { units, builders, hosts, everyone, crowd, raiders, guests: () => guests };
}
