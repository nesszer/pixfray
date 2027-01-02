// PixFray's own sprites rebuilt as voxels: every opaque pixel cell of a sprite frame becomes a small cube, two layers deep.
// A VoxelFighter flies its cubes in from scattered start points (assemble 0..1), and the cursor can push them aside.
// Every `!` below reads an index inside its typed array, pixel buffer or cell list.
import * as THREE from "three";
import { bevel } from "./bevel.ts";

export type SpriteFrame = { x: number; y: number; w: number; h: number };
// Grid column q and row r, and the cell's place with the feet on y = 0.
type SpriteCell = { q: number; r: number; color: THREE.Color; x: number; y: number };
type SampledSprite = { cells: SpriteCell[]; cols: number; rows: number };
// size: cube edge in world units; layers: depth in cubes.
export type VoxelOptions = {
  size?: number;
  layers?: number;
  scatter?: "rain" | "burst";
  seed?: number;
  shadows?: boolean;
};
// A point in the fighter's local x/y plane (a THREE.Vector3 fits).
type LocalPoint = { x: number; y: number };

export async function loadImage(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.decoding = "async";
  img.src = url;
  await img.decode();
  return img;
}

/** The part of a frame its sprite fills, with the one-pixel margin sampleSprite's cells reach. Null for an empty frame. */
export function spriteBox(img: CanvasImageSource, frame: SpriteFrame): SpriteFrame | null {
  const d = pixels(img, frame);
  let left = frame.w,
    right = -1,
    top = frame.h,
    bottom = -1;
  for (let y = 0, i = 3; y < frame.h; y++)
    for (let x = 0; x < frame.w; x++, i += 4) {
      if (d[i]! < SOLID) continue; // in range: x and y stay inside the frame
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      bottom = y;
    }
  if (right < 0) return null;
  left = Math.max(0, left - 1);
  top = Math.max(0, top - 1);
  return {
    x: frame.x + left,
    y: frame.y + top,
    w: Math.min(frame.w - 1, right + 1) - left + 1,
    h: Math.min(frame.h - 1, bottom + 1) - top + 1,
  };
}

const SOLID = 150; // alpha from which a pixel becomes a cube
function pixels(img: CanvasImageSource, frame: SpriteFrame): Uint8ClampedArray {
  const c = document.createElement("canvas");
  c.width = frame.w;
  c.height = frame.h;
  const g = c.getContext("2d", { willReadFrequently: true })!; // a fresh canvas always has a 2d context
  g.drawImage(img, frame.x, frame.y, frame.w, frame.h, 0, 0, frame.w, frame.h);
  return g.getImageData(0, 0, frame.w, frame.h).data;
}

// Samples one sprite frame on a grid of `step` pixels. Returns cells { x, y, color } with the feet on y = 0, centred on x = 0.
export function sampleSprite(img: CanvasImageSource, frame: SpriteFrame, step: number): SampledSprite {
  const d = pixels(img, frame),
    cols = Math.floor(frame.w / step),
    rows = Math.floor(frame.h / step),
    cells: SpriteCell[] = [];
  for (let r = 0; r < rows; r++)
    for (let q = 0; q < cols; q++) {
      // the most opaque of the cell's centre pixel and its four neighbours, so thin outlines survive
      const x = Math.floor(q * step + step / 2),
        y = Math.floor(r * step + step / 2),
        mid = (y * frame.w + x) * 4;
      let best = d[mid + 3]!, // in range: a cell's middle is inside the frame
        bi = mid;
      const more = (i: number) => {
        if (d[i + 3]! <= best) return; // in range: only asked for neighbours inside the frame
        best = d[i + 3]!; // as above
        bi = i;
      };
      if (x + 1 < frame.w) more(mid + 4);
      if (x > 0) more(mid - 4);
      if (y + 1 < frame.h) more(mid + frame.w * 4);
      if (y > 0) more(mid - frame.w * 4);
      if (best < SOLID) continue;
      const color = new THREE.Color().setRGB(d[bi]! / 255, d[bi + 1]! / 255, d[bi + 2]! / 255, THREE.SRGBColorSpace); // in range: found above
      cells.push({ q, r, color, x: 0, y: 0 }); // x and y follow once the sprite's bounds are known
    }
  if (!cells.length) return { cells, cols, rows: 0 };
  const qs = cells.map((c) => c.q),
    rs = cells.map((c) => c.r);
  const minQ = Math.min(...qs),
    maxQ = Math.max(...qs),
    maxR = Math.max(...rs);
  for (const c of cells) {
    c.x = c.q - (minQ + maxQ) / 2;
    c.y = maxR - c.r;
  }
  return { cells, cols: maxQ - minQ + 1, rows: maxR - Math.min(...rs) + 1 };
}

// What a cube's matrix says now, so a cube that isn't moving is not written again.
const MOVING = 0,
  HOME = 1,
  HIDDEN = 2;
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/**
 * Marks floats start..end of a buffer to be sent. Three sends and clears the ranges only when the mesh is drawn, so a
 * hidden mesh keeps one range that grows, not a list that does.
 */
export function growRange(attr: THREE.BufferAttribute, start: number, end: number): void {
  for (const r of attr.updateRanges) {
    start = Math.min(start, r.start);
    end = Math.max(end, r.start + r.count);
  }
  attr.clearUpdateRanges();
  attr.addUpdateRange(start, end - start);
}

export class VoxelFighter {
  declare size: number;
  declare height: number;
  declare width: number;
  declare count: number;
  declare mesh: THREE.InstancedMesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
  declare group: THREE.Group;
  declare home: Float32Array;
  declare from: Float32Array;
  declare spin: Float32Array;
  declare delay: Float32Array;
  declare push: Float32Array;
  declare rnd: Float32Array;
  declare placed: Uint8Array; // MOVING, HOME or HIDDEN per cube
  hurt = 0; // damage 0..1 knocks cubes loose around hurtAt, a local impact point
  hurtAt: LocalPoint = { x: 0, y: 0 };
  hurtDone = 0;
  assemble = -1;
  pointer: LocalPoint | null = null; // local-space cursor point
  settling = false;

  constructor(
    sprite: SampledSprite,
    { size = 0.07, layers = 2, scatter = "rain", seed = 1, shadows = false }: VoxelOptions = {},
  ) {
    const cells = sprite.cells;
    this.size = size;
    this.height = sprite.rows * size;
    this.width = sprite.cols * size;
    // depth swells toward the middle of the sprite, so a fighter reads as a rounded figure, not a cut-out: edge cells are 2 deep, inner ones up to `layers`
    const wide = cells.reduce((most, c) => Math.max(most, c.q), 0) + 3, // an empty column on both sides
      tall = cells.reduce((most, c) => Math.max(most, c.r), 0) + 3,
      ringOf = new Uint8Array(wide * tall).fill(255), // 255: no cell, 0: not reached yet
      SIDES = [1, -1, wide, -wide],
      at = (c: SpriteCell) => (c.r + 1) * wide + c.q + 1;
    for (const c of cells) ringOf[at(c)] = 0;
    let ring = cells.map(at).filter((i) => SIDES.some((by) => ringOf[i + by] === 255));
    for (const i of ring) ringOf[i] = 1;
    for (let d = 2; ring.length && d < layers; d++) {
      const next: number[] = [];
      for (const i of ring)
        for (const by of SIDES)
          if (ringOf[i + by] === 0) {
            ringOf[i + by] = d;
            next.push(i + by);
          }
      ring = next;
    }
    const depth = cells.map((c) => Math.min(layers, 2 * (ringOf[at(c)] || layers)));
    this.count = depth.reduce((a, b) => a + b, 0);
    const geo = new THREE.BoxGeometry(size * 0.94, size * 0.94, size * 0.94);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0.04 });
    // a little self-light so the sprite colours read at night
    mat.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        "#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * 0.16;",
      );
    };
    bevel(mat, [size * 0.47, size * 0.47, size * 0.47]);
    this.mesh = new THREE.InstancedMesh(geo, mat, this.count);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = shadows;
    this.mesh.receiveShadow = false;
    this.mesh.frustumCulled = false;
    this.group = new THREE.Group();
    this.group.add(this.mesh);
    this.home = new Float32Array(this.count * 3);
    this.from = new Float32Array(this.count * 3);
    this.spin = new Float32Array(this.count * 3);
    this.delay = new Float32Array(this.count);
    this.push = new Float32Array(this.count * 3); // cursor displacement, eased
    this.rnd = new Float32Array(this.count);
    this.placed = new Uint8Array(this.count);
    let rnd = seed * 9301 + 49297;
    const rand = () => (rnd = (rnd * 9301 + 49297) % 233280) / 233280;
    const { home, from, spin } = this,
      tint = new Float32Array(this.count * 3);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(tint, 3);
    let i = 0;
    cells.forEach((c, ci) => {
      const n = depth[ci]!; // in range: one depth per cell
      for (let l = 0; l < n; l++, i++) {
        const hx = c.x * size,
          hy = c.y * size + size / 2,
          hz = (l - (n - 1) / 2) * size;
        const k = i * 3;
        home[k] = hx;
        home[k + 1] = hy;
        home[k + 2] = hz;
        if (scatter === "rain") {
          from[k] = hx * 2.6 + (rand() - 0.5) * 3;
          from[k + 1] = hy + 5 + rand() * 6;
          from[k + 2] = hz + (rand() - 0.5) * 3;
        } else {
          from[k] = hx + (rand() - 0.5) * 5;
          from[k + 1] = hy + (rand() - 0.2) * 4;
          from[k + 2] = hz + (rand() - 0.5) * 5;
        }
        spin[k] = (rand() - 0.5) * 9;
        spin[k + 1] = (rand() - 0.5) * 9;
        spin[k + 2] = (rand() - 0.5) * 9;
        // feet first: lower cells land sooner, with some noise
        this.delay[i] = Math.min(1, (c.y / Math.max(1, sprite.rows)) * 0.7 + rand() * 0.3);
        this.rnd[i] = rand();
        // the front layer (+z, toward the camera) keeps the sprite colour, with a little per-cube grain; the back and sides go darker
        const shade = l === n - 1 ? 0.94 + 0.12 * this.rnd[i]! : 0.55 + 0.3 * (l / Math.max(1, n - 1));
        tint[k] = c.color.r * shade;
        tint[k + 1] = c.color.g * shade;
        tint[k + 2] = c.color.b * shade;
      }
    });
    this.update(0, true);
  }

  dispose(): void {
    this.group.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }

  // t: assembly 0..1. Writes instance matrices only when something moved.
  update(t: number, force = false): void {
    t = Math.min(1, Math.max(0, t));
    const pointer = this.pointer;
    // damage eases toward its value for ever: a step too small to see is not worth moving the cubes for
    const same = Math.abs(this.hurt - this.hurtDone) < 0.001;
    if (!force && t === this.assemble && !pointer && !this.settling && same) return;
    this.assemble = t;
    this.hurtDone = this.hurt;
    const R = this.height * 0.28,
      R2 = R * R;
    const hk = this.hurt,
      HR = this.height * (0.22 + 0.3 * hk),
      hx0 = this.hurtAt.x,
      hy0 = this.hurtAt.y;
    const { home, from, spin, push, rnd, delay, count, placed } = this,
      out = this.mesh.instanceMatrix.array,
      pushed = pointer !== null || this.settling;
    let moving = false,
      wrote = false,
      lo = count,
      hi = -1;
    for (let i = 0; i < count; i++) {
      const k = i * 3;
      const a = easeOut(Math.min(1, Math.max(0, (t - delay[i]! * 0.55) / 0.45))); // in range: k and i stay below count
      let px = 0,
        py = 0,
        pz = 0;
      if (pointer && a === 1) {
        const dx = home[k]! - pointer.x,
          dy = home[k + 1]! - pointer.y,
          d2 = dx * dx + dy * dy;
        if (d2 < R2) {
          const d = Math.sqrt(d2) || 1e-4,
            f = Math.pow(1 - d / R, 2) * this.height * 0.22;
          px = (dx / d) * f;
          py = (dy / d) * f;
          pz = f * 1.4 * (home[k + 2]! >= 0 ? 1 : 0.6);
        }
      }
      let ex = 0,
        ey = 0,
        ez = 0;
      if (pushed) {
        ex = push[k]! + (px - push[k]!) * 0.16; // in range: k and i stay below count
        ey = push[k + 1]! + (py - push[k + 1]!) * 0.16; // in range: k and i stay below count
        ez = push[k + 2]! + (pz - push[k + 2]!) * 0.16; // in range: k and i stay below count
        if (Math.abs(ex) + Math.abs(ey) + Math.abs(ez) > 1e-4) moving = true;
        else if (!pointer) ex = ey = ez = 0; // back home for good
        push[k] = ex;
        push[k + 1] = ey;
        push[k + 2] = ez;
      }
      const m = i * 16;
      if (a <= 0) {
        if (!force && placed[i] === HIDDEN) continue;
        placed[i] = HIDDEN;
        out.fill(0, m, m + 15);
        out[m + 15] = 1;
        wrote = true;
        if (i < lo) lo = i;
        hi = i;
        continue;
      }
      if (hk > 0 && a === 1) {
        // cubes near the impact break off and hang in the air, away from the blow
        const dx = home[k]! - hx0,
          dy = home[k + 1]! - hy0,
          d = Math.sqrt(dx * dx + dy * dy);
        if (d < HR && rnd[i]! < hk * 0.75 * (1 - d / HR)) {
          const knock = (0.5 + rnd[i]! * 2.2) * this.size * 12 * hk,
            n = d || 1e-4;
          ex += knock * (0.35 + 0.4 * rnd[(i * 3) % count]!);
          ey += (dy / n) * knock * 0.45 + knock * 0.1;
          ez += knock * (0.5 + rnd[(i * 7) % count]!);
        }
      }
      const atHome = a === 1 && ex === 0 && ey === 0 && ez === 0;
      if (atHome && !force && placed[i] === HOME) continue;
      placed[i] = atHome ? HOME : MOVING;
      wrote = true;
      if (i < lo) lo = i;
      hi = i;
      const r = 1 - a,
        sc = a < 1 ? 0.18 + 0.82 * a * a : 1;
      // the matrix by hand (what THREE.Matrix4.compose gives for this turn, size and place): this runs for tens of
      // thousands of cubes a frame
      if (r > 0 || ez > 0.002) {
        const rx = spin[k]! * r + ez * 6, // in range: k and i stay below count
          ry = spin[k + 1]! * r, // in range: k and i stay below count
          rz = spin[k + 2]! * r, // in range: k and i stay below count
          cx = Math.cos(rx),
          sx = Math.sin(rx),
          cy = Math.cos(ry),
          sy = Math.sin(ry),
          cz = Math.cos(rz),
          sz = Math.sin(rz);
        out[m] = cy * cz * sc;
        out[m + 1] = (cx * sz + sx * cz * sy) * sc;
        out[m + 2] = (sx * sz - cx * cz * sy) * sc;
        out[m + 4] = -cy * sz * sc;
        out[m + 5] = (cx * cz - sx * sz * sy) * sc;
        out[m + 6] = (sx * cz + cx * sz * sy) * sc;
        out[m + 8] = sy * sc;
        out[m + 9] = -sx * cy * sc;
        out[m + 10] = cx * cy * sc;
      } else {
        out[m] = out[m + 5] = out[m + 10] = sc;
        out[m + 1] = out[m + 2] = out[m + 4] = out[m + 6] = out[m + 8] = out[m + 9] = 0;
      }
      out[m + 3] = out[m + 7] = out[m + 11] = 0;
      out[m + 12] = from[k]! + (home[k]! - from[k]!) * a + ex; // in range: k and i stay below count
      out[m + 13] = from[k + 1]! + (home[k + 1]! - from[k + 1]!) * a + ey; // in range: k and i stay below count
      out[m + 14] = from[k + 2]! + (home[k + 2]! - from[k + 2]!) * a + ez; // in range: k and i stay below count
      out[m + 15] = 1;
    }
    this.settling = moving;
    if (wrote) {
      const attr = this.mesh.instanceMatrix;
      growRange(attr, lo * 16, (hi + 1) * 16);
      attr.needsUpdate = true;
    }
    this.mesh.visible = t > 0;
  }
}
