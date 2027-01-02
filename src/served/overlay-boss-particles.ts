// Entrance particles for the chat boss: floor dust, grit, chunks, flying boulders and one shared capped list of
// square and puff particles (snow, embers, shards, sparks, water drops, leaves). No arcs, filters or shadowBlur.
import { ctx, FLOOR, height, width } from "./overlay-stage.ts";
import { drawGrid } from "./pixels.ts";
import {
  CHUNK_COLORS,
  CHUNK_ROWS,
  DUST_COUNT,
  DUST_LIFE_MS,
  MAX_CHUNKS,
  MAX_ENTRANCE_DUST,
  MAX_GRIT,
} from "./overlay-boss-rules.ts";
import { BOULDER_COLORS, BOULDER_ROWS, CHUNK_PALETTES, cellPx } from "./overlay-boss-props.ts";

// ---------- dust ----------
type Dust = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  born: number;
  life: number;
  size: number;
  moveAt: number;
  drag: number;
  alpha0: number;
  entrance: boolean;
  color: string;
};
export type DustOpts = {
  count?: number;
  minSpeed?: number;
  maxSpeed?: number;
  sizes?: number[];
  spread?: number;
  life?: number;
  moveAt?: number;
  drag?: number;
  riseMax?: number;
  alpha0?: number;
  atFloor?: boolean;
  entrance?: boolean;
  color?: string;
};
const dust: Dust[] = [];
export function dustCount() {
  return dust.length;
}
export function clearDust() {
  dust.length = 0;
}
export function spawnDust(bx: number, bodyW: number, clock: number, opts: DustOpts = {}) {
  const count = opts.count ?? DUST_COUNT;
  const minSpeed = opts.minSpeed ?? 70;
  const maxSpeed = opts.maxSpeed ?? 210;
  const sizes = opts.sizes ?? [8];
  const spread = opts.spread ?? 0.25;
  const life = opts.life ?? DUST_LIFE_MS;
  const moveAt = opts.moveAt ?? clock;
  const drag = opts.drag ?? 0;
  const riseMax = opts.riseMax ?? 30;
  const alpha0 = opts.alpha0 ?? 1;
  const atFloor = opts.atFloor ?? false;
  const entrance = opts.entrance ?? false;
  const color = opts.color ?? "#e2e8f0";
  for (let i = 0; i < count; i++) {
    if (entrance && dust.filter((d) => d.entrance).length >= MAX_ENTRANCE_DUST) break;
    const dir = i % 2 ? 1 : -1;
    const size = sizes[i % sizes.length] ?? 8;
    dust.push({
      x: bx + (Math.random() - 0.5) * bodyW * 2 * spread,
      y: atFloor ? height - FLOOR : height - FLOOR - 4,
      vx: dir * (minSpeed + Math.random() * (maxSpeed - minSpeed)),
      vy: -(Math.random() * riseMax),
      born: clock,
      life,
      size,
      moveAt,
      drag,
      alpha0,
      entrance,
      color,
    });
  }
}
/** The slam dust shared by the drop and the golem and dragon landings. */
export function spawnSlamDust(
  place: number,
  bodyW: number,
  clock: number,
  moveAt: number,
  count: number,
  color?: string,
) {
  const c = cellPx();
  spawnDust(place, bodyW, clock, {
    count,
    minSpeed: 300,
    maxSpeed: 1500,
    sizes: [2 * c, 3 * c, 4 * c],
    spread: 0.4,
    life: 700,
    moveAt,
    drag: 3,
    riseMax: 40,
    alpha0: 0.9,
    atFloor: true,
    entrance: true,
    ...(color ? { color } : {}),
  });
}
export function stepDust(clock: number) {
  for (let i = dust.length - 1; i >= 0; i--) {
    const d = dust[i];
    if (!d) continue;
    if (clock - d.born >= d.life) dust.splice(i, 1);
  }
}
export function drawDust(clock: number) {
  for (const d of dust) {
    const age = clock - d.born;
    if (age >= d.life) continue;
    const t = Math.max(0, clock - d.moveAt) / 1000;
    const x = d.drag > 0 ? d.x + (d.vx * (1 - Math.exp(-d.drag * t))) / d.drag : d.x + d.vx * t;
    const y = d.y + d.vy * t;
    const s = d.size;
    ctx.save();
    ctx.globalAlpha *= d.alpha0 * (1 - age / d.life);
    ctx.fillStyle = d.color;
    ctx.fillRect(Math.round(x - s / 2), Math.round(y - s / 2), s, s);
    ctx.restore();
  }
}

// ---------- grit ----------
type Grit = { x: number; y0: number; vy: number; born: number; color: string };
const grit: Grit[] = [];
const GRIT_COLORS = ["#e2e8f0", "#94a3b8", "#64748b"];
export function gritCount() {
  return grit.length;
}
export function spawnGritCount(count: number, clock: number, floorY: number, speedMul = 1, color?: string) {
  for (let j = 0; j < count; j++) {
    if (grit.length >= MAX_GRIT) grit.shift();
    const x = Math.random() * Math.max(1, width);
    const vy = -(90 + Math.random() * 60) * speedMul;
    const c = color ?? GRIT_COLORS[j % GRIT_COLORS.length] ?? "#e2e8f0";
    grit.push({ x, y0: floorY, vy, born: clock, color: c });
  }
}
/** Spread grit evenly across the stage width, the drop's four warning beats. */
export function spawnGrit(
  beat: number,
  clock: number,
  floorY: number,
  count: number,
  speedMul: number,
  widthPx: number,
) {
  for (let j = 0; j < count; j++) {
    if (grit.length >= MAX_GRIT) grit.shift();
    const spread = widthPx / Math.max(1, count);
    const x = Math.max(0, Math.min(widthPx, ((j + 0.5) / count) * widthPx + (Math.random() - 0.5) * spread * 0.5));
    const vy = -(90 + Math.random() * 60) * speedMul;
    const color = GRIT_COLORS[j % GRIT_COLORS.length] ?? "#e2e8f0";
    grit.push({ x, y0: floorY, vy, born: clock, color });
  }
}
function stepGrit(clock: number) {
  for (let i = grit.length - 1; i >= 0; i--) {
    const g = grit[i];
    if (!g) continue;
    const tau = (clock - g.born) / 1000;
    if (tau > 0 && g.vy * tau + 450 * tau * tau >= 0) grit.splice(i, 1);
  }
}
function drawGrit(clock: number) {
  const c = cellPx();
  for (const g of grit) {
    const age = clock - g.born;
    const tau = age / 1000;
    if (tau < 0) continue;
    const y = g.y0 + g.vy * tau + 0.5 * 900 * tau * tau;
    if (tau > 0 && y >= g.y0) continue;
    ctx.save();
    ctx.fillStyle = g.color;
    ctx.fillRect(Math.round(g.x - c / 2), Math.round(y - c / 2), c, c);
    ctx.restore();
  }
}

// ---------- floor chunks ----------
type Chunk = {
  x0: number;
  y0: number;
  vx: number;
  vy0: number;
  born: number;
  moveAt: number;
  turn0: number;
  palette: Record<string, string>;
};
const chunks: Chunk[] = [];
export function chunkCount() {
  return chunks.length;
}
export function spawnChunks(
  place: number,
  floorY: number,
  bodyW: number,
  clock: number,
  moveAt: number,
  paletteId?: string,
) {
  const use = (paletteId && CHUNK_PALETTES[paletteId]) || CHUNK_COLORS;
  for (let i = 0; i < MAX_CHUNKS; i++) {
    if (chunks.length >= MAX_CHUNKS) chunks.shift();
    const dir = i % 2 === 0 ? -1 : 1;
    chunks.push({
      x0: place + (Math.random() - 0.5) * bodyW * 0.3,
      y0: floorY,
      vx: dir * (180 + Math.random() * 440),
      vy0: -(260 + Math.random() * 300),
      born: clock,
      moveAt,
      turn0: 0,
      palette: use,
    });
  }
}
function chunkFlight(c: Chunk, clock: number) {
  const tau = Math.max(0, clock - c.moveAt) / 1000;
  const g = 1100;
  const t1 = (-2 * c.vy0) / g;
  const tLand = t1 * 1.35;
  let y: number;
  let x: number;
  if (tau <= t1) {
    y = c.y0 + c.vy0 * tau + 0.5 * g * tau * tau;
    x = c.x0 + c.vx * tau;
  } else if (tau <= tLand) {
    const dt = tau - t1;
    const vb = 0.35 * c.vy0;
    y = c.y0 + vb * dt + 0.5 * g * dt * dt;
    x = c.x0 + c.vx * t1 + 0.35 * c.vx * dt;
  } else {
    y = c.y0;
    x = c.x0 + c.vx * t1 + 0.35 * c.vx * (tLand - t1);
  }
  const turn = (c.turn0 + Math.floor((Math.min(tau, tLand) * 1000) / 90)) % 4;
  return { x, y, turn, tLand, tau };
}
function stepChunks(clock: number) {
  for (let i = chunks.length - 1; i >= 0; i--) {
    const c = chunks[i];
    if (!c) continue;
    const f = chunkFlight(c, clock);
    if (f.tau > f.tLand + 0.25) chunks.splice(i, 1);
  }
}
function drawChunks(clock: number) {
  const c = cellPx();
  for (const ch of chunks) {
    const f = chunkFlight(ch, clock);
    if (f.tau > f.tLand + 0.25) continue;
    const fade = f.tau > f.tLand ? 1 - (f.tau - f.tLand) / 0.25 : 1;
    if (fade <= 0) continue;
    ctx.save();
    ctx.globalAlpha *= fade;
    ctx.translate(Math.round(f.x), Math.round(f.y - 2 * c));
    ctx.rotate(f.turn * (Math.PI / 2));
    drawGrid(ctx, CHUNK_ROWS, ch.palette, Math.round(-2.5 * c), Math.round(-2 * c), c);
    ctx.restore();
  }
}

// ---------- flying boulders ----------
type FlyingBoulder = { x0: number; y0: number; vx: number; vy0: number; born: number; cell: number };
const flying: FlyingBoulder[] = [];
export function flyingBoulderCount() {
  return flying.length;
}
export function spawnFlyingBoulder(x: number, y: number, vx: number, vy: number, clock: number, cell: number) {
  if (flying.length >= 5) flying.shift();
  flying.push({ x0: x, y0: y, vx, vy0: vy, born: clock, cell });
}
function boulderPos(b: FlyingBoulder, clock: number) {
  const tau = (clock - b.born) / 1000;
  return {
    x: b.x0 + b.vx * tau,
    y: b.y0 + b.vy0 * tau + 0.5 * 1100 * tau * tau,
    tau,
    turn: Math.floor((tau * 1000) / 90) % 4,
  };
}
function stepFlying(clock: number) {
  for (let i = flying.length - 1; i >= 0; i--) {
    const b = flying[i];
    if (!b) continue;
    if (clock - b.born >= 900) flying.splice(i, 1);
  }
}
function drawFlying(clock: number) {
  for (const b of flying) {
    const p = boulderPos(b, clock);
    if (p.tau < 0 || p.tau >= 0.9) continue;
    const fade = p.tau > 0.65 ? 1 - (p.tau - 0.65) / 0.25 : 1;
    if (fade <= 0) continue;
    const rows = BOULDER_ROWS;
    const w = (rows[0]?.length ?? 12) * b.cell;
    const h = rows.length * b.cell;
    ctx.save();
    ctx.globalAlpha *= fade;
    ctx.translate(Math.round(p.x), Math.round(p.y));
    ctx.rotate(p.turn * (Math.PI / 2));
    drawGrid(ctx, BOULDER_ROWS, BOULDER_COLORS, Math.round(-w / 2), Math.round(-h / 2), b.cell);
    ctx.restore();
  }
}

// ---------- one shared moving-particle list ----------
export type ParticleOpts = {
  x: number;
  y: number;
  vx?: number;
  vy?: number;
  gravity?: number;
  drag?: number;
  size?: number;
  color?: string;
  grid?: readonly string[];
  colors?: Record<string, string>;
  growTo?: number;
  swayAmp?: number;
  swayPeriod?: number;
  phase?: number;
  alpha0?: number;
  hold?: number;
  life: number;
  born: number;
  tag?: string;
};
type MovingParticle = Required<Pick<ParticleOpts, "x" | "y" | "life" | "born">> & {
  vx: number;
  vy: number;
  gravity: number;
  drag: number;
  size: number;
  color: string;
  grid: readonly string[] | null;
  colors: Record<string, string> | null;
  growTo: number;
  swayAmp: number;
  swayPeriod: number;
  phase: number;
  alpha0: number;
  hold: number;
  tag: string;
};
export const MAX_MOVING_PARTICLES = 110;
const moving: MovingParticle[] = [];
export function movingParticleCount() {
  return moving.length;
}
export function clearMovingParticles() {
  moving.length = 0;
}
export function spawnParticle(opts: ParticleOpts) {
  if (opts.tag) {
    let same = 0;
    for (const p of moving) if (p.tag === opts.tag) same++;
    if (opts.tag === "shock" && same >= 60) return;
  }
  if (moving.length >= MAX_MOVING_PARTICLES) moving.shift();
  moving.push({
    x: opts.x,
    y: opts.y,
    vx: opts.vx ?? 0,
    vy: opts.vy ?? 0,
    gravity: opts.gravity ?? 0,
    drag: opts.drag ?? 0,
    size: opts.size ?? cellPx(),
    color: opts.color ?? "#ffffff",
    grid: opts.grid ?? null,
    colors: opts.colors ?? null,
    growTo: opts.growTo ?? 0,
    swayAmp: opts.swayAmp ?? 0,
    swayPeriod: opts.swayPeriod ?? 1,
    phase: opts.phase ?? 0,
    alpha0: opts.alpha0 ?? 1,
    hold: opts.hold ?? 0,
    life: opts.life,
    born: opts.born,
    tag: opts.tag ?? "",
  });
}
function stepMoving(clock: number) {
  for (let i = moving.length - 1; i >= 0; i--) {
    const p = moving[i];
    if (!p) continue;
    if (clock - p.born >= p.life) moving.splice(i, 1);
  }
}
function drawMoving(clock: number) {
  for (const p of moving) {
    const age = clock - p.born;
    if (age < 0 || age >= p.life) continue;
    const t = age / 1000;
    const travel = p.drag > 0 ? (1 - Math.exp(-p.drag * t)) / p.drag : t;
    const sway = p.swayAmp ? Math.sin((age / p.swayPeriod) * Math.PI * 2 + p.phase) * p.swayAmp : 0;
    const x = p.x + p.vx * travel + sway;
    const y = p.y + p.vy * t + 0.5 * p.gravity * t * t;
    const prog = age / p.life;
    ctx.save();
    const fade = prog < p.hold ? 1 : (1 - prog) / (1 - p.hold);
    if (p.grid && p.colors) {
      const cell = p.growTo > 0 ? p.size + (p.growTo - p.size) * prog : p.size;
      ctx.globalAlpha *= p.alpha0 * fade;
      drawGrid(ctx, p.grid, p.colors, Math.round(x), Math.round(y), Math.max(1, Math.round(cell)));
    } else {
      ctx.globalAlpha *= p.alpha0 * fade;
      ctx.fillStyle = p.color;
      ctx.fillRect(Math.round(x), Math.round(y), Math.round(p.size), Math.round(p.size));
    }
    ctx.restore();
  }
}

export function stepBossParticles(clock: number) {
  stepGrit(clock);
  stepChunks(clock);
  stepFlying(clock);
  stepMoving(clock);
  stepDust(clock);
}
export function drawBossParticles(clock: number) {
  drawGrit(clock);
  drawChunks(clock);
  drawFlying(clock);
  drawMoving(clock);
}
export function clearBossParticles() {
  dust.length = 0;
  grit.length = 0;
  chunks.length = 0;
  flying.length = 0;
  moving.length = 0;
}
export function bossParticlesShowing() {
  return dust.length > 0 || grit.length > 0 || chunks.length > 0 || flying.length > 0 || moving.length > 0;
}
export function bossParticleCounts() {
  return { dust: dust.length, grit: grit.length, chunks: chunks.length, flying: flying.length, moving: moving.length };
}
