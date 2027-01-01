// One entrance description per chat boss (plus the 'drop' fallback): times, body poses, props, beats, jolts,
// accent and sounds. overlay-boss-entrance.ts plays these; a boss adds only what is its own.
import { height, switches, width, players } from "./overlay-stage.ts";
import type { Player } from "./overlay-stage.ts";
import type { Frame } from "./pixels.ts";
import { playSound } from "./overlay-fx.ts";
import { sprites } from "./overlay-sprites.ts";
import {
  BEAT_GRIT_COUNTS,
  BEAT_GRIT_SPEEDS,
  BEAT_HOP_VY,
  FREEZE_END,
  NAME_AT,
  ROAR_ARCS,
  ROAR_END,
  ROAR_HOLD_AT,
  ROAR_LUNGE_AT,
  ROAR_START,
  SLAM_AT,
  clamp01,
} from "./overlay-boss-rules.ts";
import type { BossMetrics, BodyLayout } from "./overlay-boss-props.ts";
import { cellPx, scaleK } from "./overlay-boss-props.ts";
import {
  drawDragonFlyover,
  drawDragonFrost,
  drawDragonJet,
  drawDropShadow,
  drawGolemProps,
  drawShoutArcs,
  golemHeap,
} from "./overlay-boss-props.ts";
import { spawnChunks, spawnDust, spawnFlyingBoulder, spawnGritCount, spawnParticle } from "./overlay-boss-particles.ts";
import { frac } from "./overlay-boss-rules.ts";

export type EntranceBossLike = {
  openedAt: number;
  enteredAt: number;
  fresh: boolean;
  phase: string;
  beatenEarly: boolean;
  bossId: string;
  name: string;
};

export type EntranceTimes = {
  holdAt: number;
  mainAt: number;
  freezeEnd: number | null;
  standsAt: number;
  nameAt: number;
  earlyLaunchAt: number;
  earlyLandAt: number;
  releaseAt: number;
  nameHoldEnd: number;
  signAt: number;
  barFillEnd: number;
  popStart: number;
  endAt: number;
};

export type JoltSpec = { at: number; px: number; big: boolean; upMs?: number };

export type BodyInput = {
  b: EntranceBossLike;
  m: BossMetrics;
  place: number;
  floorY: number;
  elapsed: number;
  clock: number;
  idle: Frame[];
  walk: Frame[];
  attack: Frame[];
  jump: Frame[];
};

export type StepCtx = {
  b: EntranceBossLike;
  m: BossMetrics;
  place: number;
  floorY: number;
  elapsed: number;
  clock: number;
  times: EntranceTimes;
  once: (name: string, at: number, run: () => void) => void;
  hold: () => void;
  slamKnockback: () => void;
  pushFighter: (p: Player, opts: { vy: number; vx: number; anim?: string; animMs?: number }) => void;
  freeze: (p: Player, until: number) => void;
  isFrozen: (p: Player) => boolean;
  movable: (p: Player) => boolean;
};

export type EntranceSpec = {
  id: string;
  accent: string;
  accentOffset: number;
  times: EntranceTimes;
  jolts: JoltSpec[];
  hush: [number, number];
  drawProps: (m: BossMetrics, place: number, floorY: number, elapsed: number) => void;
  drawFrontProps?: (m: BossMetrics, place: number, floorY: number, elapsed: number) => void;
  body: (input: BodyInput) => BodyLayout;
  step: (ctx: StepCtx) => void;
};

export function makeTimes(
  holdAt: number,
  mainAt: number,
  freezeEnd: number | null,
  standsAt: number,
  nameAt: number,
): EntranceTimes {
  return {
    holdAt,
    mainAt,
    freezeEnd,
    standsAt,
    nameAt,
    earlyLaunchAt: nameAt - 600,
    earlyLandAt: nameAt - 50,
    releaseAt: nameAt + 200,
    nameHoldEnd: nameAt + 500,
    signAt: nameAt + 700,
    barFillEnd: nameAt + 1100,
    popStart: nameAt + 1100,
    endAt: nameAt + 1320,
  };
}

const HIDDEN: BodyLayout = {
  draw: false,
  x: 0,
  feetY: 0,
  clipFloor: null,
  clipLens: null,
  frame: null,
  tinted: false,
  alpha: 1,
  ghosts: [],
};

const layout = (patch: Partial<BodyLayout>): BodyLayout => ({ ...HIDDEN, ...patch });
const at = (list: Frame[], idx: number, fallback: Frame | null): Frame | null =>
  list[Math.max(0, Math.min(list.length - 1, idx))] ?? fallback;

// ---------- drop (fallback) ----------
const dropSpec: EntranceSpec = {
  id: "drop",
  accent: "#fb7185",
  accentOffset: 5,
  times: makeTimes(600, SLAM_AT, FREEZE_END, FREEZE_END, NAME_AT),
  jolts: [{ at: SLAM_AT, px: 12, big: true }],
  hush: [1450, 1700],
  drawProps: (m, place, floorY, elapsed) => {
    drawDropShadow(m, place, floorY, elapsed);
    if (!switches.overlayFx) return;
    drawShoutProper(ROAR_ARCS, "#f8fafc", place - 0.35 * m.bodyW, m.top + 0.3 * m.bodyH, elapsed);
  },
  body: ({ m, place, floorY, elapsed, idle, attack }) => {
    const attack0 = attack[0] ?? null;
    if (!attack0) return HIDDEN;
    if (elapsed < 1700) return HIDDEN;
    const dArt = Math.round(0.08 * m.h0);
    if (elapsed < SLAM_AT) {
      const t = clamp01((elapsed - 1700) / (SLAM_AT - 1700));
      const feetY = Math.round(-8 + (floorY + 8) * t * t);
      const ghosts: BodyLayout["ghosts"] = [];
      if (switches.overlayFx) {
        for (const [back, alpha] of [
          [40, 0.35],
          [80, 0.18],
        ] as const) {
          const e = elapsed - back;
          if (e >= 1700 && e < SLAM_AT) {
            const te = clamp01((e - 1700) / (SLAM_AT - 1700));
            ghosts.push({ x: Math.round(place), feetY: Math.round(-8 + (floorY + 8) * te * te), alpha });
          }
        }
      }
      return layout({ draw: true, x: Math.round(place), feetY, frame: attack0, ghosts });
    }
    if (elapsed < FREEZE_END) {
      return layout({
        draw: true,
        x: Math.round(place),
        feetY: floorY + dArt * m.scale,
        clipFloor: floorY,
        frame: attack0,
        tinted: elapsed >= SLAM_AT && elapsed < SLAM_AT + 60,
      });
    }
    if (elapsed < 2350) {
      const t = clamp01((elapsed - FREEZE_END) / (2350 - FREEZE_END));
      const easeOut = 1 - (1 - t) * (1 - t);
      const remaining = Math.round(dArt * (1 - easeOut));
      const idle0 = idle[0] ?? attack0;
      return layout({
        draw: true,
        x: Math.round(place),
        feetY: floorY + remaining * m.scale,
        clipFloor: remaining > 0 ? floorY : null,
        frame: idle0,
      });
    }
    if (elapsed < ROAR_END) {
      const p = clamp01((elapsed - ROAR_START) / (ROAR_END - ROAR_START));
      const frame = at(attack, Math.floor(p * attack.length), attack0);
      let art = 0;
      if (elapsed >= ROAR_START && elapsed < ROAR_LUNGE_AT) {
        art = Math.round(4 * ((elapsed - ROAR_START) / (ROAR_LUNGE_AT - ROAR_START)));
      } else if (elapsed >= ROAR_LUNGE_AT && elapsed < ROAR_HOLD_AT) {
        art = Math.round(4 - 10 * ((elapsed - ROAR_LUNGE_AT) / (ROAR_HOLD_AT - ROAR_LUNGE_AT)));
      } else if (elapsed >= ROAR_HOLD_AT && elapsed < NAME_AT) {
        art = -6;
      } else if (elapsed >= NAME_AT) {
        const t = clamp01((elapsed - NAME_AT) / (ROAR_END - NAME_AT));
        const easeOut = 1 - (1 - t) * (1 - t);
        art = Math.round(-6 * (1 - easeOut));
      }
      return layout({
        draw: true,
        x: Math.round(place + art * m.scale),
        feetY: floorY,
        frame,
      });
    }
    return layout({ draw: true, x: Math.round(place), feetY: floorY, frame: idle[0] ?? attack0 });
  },
  step: (ctx) => {
    const { b, m, place, floorY, clock, once, times } = ctx;
    once("rumble", 0, () => playSound("rumble"));
    for (let beat = 0; beat < 4; beat++) {
      const atMs = [150, 600, 1000, 1350][beat] ?? 0;
      once("beat" + beat, atMs, () => {
        if (!switches.overlayFx) return;
        spawnGritCount(BEAT_GRIT_COUNTS[beat] ?? 0, clock, floorY, BEAT_GRIT_SPEEDS[beat] ?? 1);
        const hop = BEAT_HOP_VY[beat] ?? 0;
        for (const p of players.values()) if (ctx.movable(p)) p.vy = hop;
      });
    }
    once("slam", SLAM_AT, () => {
      playSound("slam");
      if (!switches.overlayFx) return;
      const c = cellPx();
      const moveAt = b.enteredAt + FREEZE_END;
      spawnChunks(place, floorY, m.bodyW, clock, moveAt);
      spawnDust(place, m.bodyW, clock, {
        count: 40,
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
      });
    });
    once("knock", times.freezeEnd ?? FREEZE_END, () => ctx.slamKnockback());
    once("roar", ROAR_LUNGE_AT, () => playSound("roar"));
  },
};
function heightPx() {
  return height;
}
function drawShoutProper(
  starts: readonly number[],
  color: string,
  cx: number,
  cy: number | readonly number[],
  elapsed: number,
  lifeMs = 500,
) {
  drawShoutArcs({ starts, color, cx, cy, elapsed, k: scaleK(), c: cellPx(), lifeMs });
}

// ---------- golem ----------
const GOLEM_BOULDER_COUNTS = [6, 8, 10, 12, 14];
const GOLEM_HOPS = [-60, -80, -100, -120, -150];
const golemSpec: EntranceSpec = {
  id: "golem",
  accent: "#f59e0b",
  accentOffset: 8,
  times: makeTimes(300, 2600, 2740, 2740, 3700),
  jolts: [
    { at: 300, px: 2, big: false },
    { at: 800, px: 3, big: false },
    { at: 1250, px: 4, big: false },
    { at: 1650, px: 5, big: false },
    { at: 2000, px: 6, big: false },
    { at: 2600, px: 16, big: true },
    { at: 3440, px: 10, big: true },
  ],
  hush: [2060, 2600],
  drawProps: (m, place, floorY, elapsed) => {
    drawGolemProps(m, place, floorY, elapsed);
    if (switches.overlayFx)
      drawShoutProper([2900, 3030, 3160], "#fdba74", place - 0.35 * m.bodyW, m.top + 0.3 * m.bodyH, elapsed);
  },
  body: ({ m, place, floorY, elapsed, idle, attack }) => {
    const attack0 = attack[0] ?? null;
    if (elapsed < 2600) return HIDDEN;
    if (!attack0) return HIDDEN;
    if (elapsed < 3240) {
      const frame = at(attack, 11, attack0);
      return layout({
        draw: true,
        x: Math.round(place),
        feetY: floorY,
        frame,
        tinted: elapsed >= 2600 && elapsed < 2660,
      });
    }
    if (elapsed < 3440) {
      const t = clamp01((elapsed - 3240) / 200);
      const idx = Math.round(11 * (1 - t));
      return layout({ draw: true, x: Math.round(place), feetY: floorY, frame: at(attack, idx, attack0) });
    }
    if (elapsed < 3700) {
      const sink = elapsed < 3540 ? Math.round(0.08 * m.bodyH) : 0;
      return layout({
        draw: true,
        x: Math.round(place),
        feetY: floorY + sink,
        clipFloor: sink > 0 ? floorY : null,
        frame: attack0,
      });
    }
    return layout({ draw: true, x: Math.round(place), feetY: floorY, frame: idle[0] ?? attack0 });
  },
  step: (ctx) => {
    const { b, m, place, floorY, clock, elapsed, once, times } = ctx;
    const k = scaleK();
    for (let i = 0; i < 5; i++) {
      const atMs = [300, 800, 1250, 1650, 2000][i] ?? 0;
      once("boulder" + i, atMs, () => {
        playSound("boulder", i);
        if (!switches.overlayFx) return;
        spawnGritCount(GOLEM_BOULDER_COUNTS[i] ?? 0, clock, floorY, 1);
        const hop = GOLEM_HOPS[i] ?? 0;
        for (const p of players.values()) if (ctx.movable(p)) p.vy = hop;
      });
    }
    once("main", 2600, () => {
      playSound("burst");
      if (!switches.overlayFx) return;
      const heap = golemHeap(m, place, floorY);
      const vxs = [-520, -300, 120, 340, 560];
      const vys = [-420, -470, -520, -570, -620];
      for (let i = 0; i < heap.length; i++) {
        const hp = heap[i];
        if (!hp) continue;
        spawnFlyingBoulder(hp.cx, hp.underside - 5 * hp.cell, (vxs[i] ?? 0) * k, vys[i] ?? -420, clock, hp.cell);
      }
      spawnChunks(place, floorY, m.bodyW, clock, clock, "golem");
      spawnDust(place, m.bodyW, clock, { count: 24, sizes: [4, 6], spread: 0.35, life: 600, entrance: true });
      for (let i = 0; i < 16; i++) {
        spawnParticle({
          x: place + (frac(i, 31) - 0.5) * m.bodyW,
          y: floorY - 0.4 * m.bodyH * frac(i, 32),
          vx: (frac(i, 33) - 0.5) * 220,
          vy: -120 - frac(i, 34) * 180,
          gravity: 300,
          size: 2,
          color: i % 2 ? "#f97316" : "#fde047",
          life: 600,
          born: clock,
        });
      }
    });
    once("knock", times.freezeEnd ?? 2740, () => ctx.slamKnockback());
    once("roar", 2900, () => playSound("golemRoar"));
    once("slam", 3440, () => {
      playSound("boulder", 4);
      if (!switches.overlayFx) return;
      spawnDust(place, m.bodyW, clock, {
        count: 16,
        sizes: [4, 6],
        spread: 0.45,
        life: 600,
        entrance: true,
        atFloor: true,
      });
      for (const p of players.values()) if (ctx.movable(p)) p.vy = -260;
    });
    void b;
    void elapsed;
  },
};

// ---------- frost dragon ----------
const dragonSpec: EntranceSpec = {
  id: "frost-dragon",
  accent: "#38bdf8",
  accentOffset: 8,
  times: makeTimes(900, 2650, 2770, 2770, 4050),
  jolts: [{ at: 2650, px: 14, big: true }],
  hush: [1900, 2400],
  drawProps: (m, place, floorY, elapsed) => {
    drawDragonFlyover(sprites.get("frost-dragon"), m, elapsed);
    drawDragonFrost(m, place, floorY, elapsed);
    drawDragonJet(m, place, floorY, elapsed);
  },
  body: ({ m, place, floorY, elapsed, idle, attack }) => {
    const attack0 = attack[0] ?? null;
    if (!attack0) return HIDDEN;
    const k = scaleK();
    if (elapsed < 2400) return HIDDEN;
    if (elapsed < 2650) {
      const t = clamp01((elapsed - 2400) / 250);
      const feetY = Math.round(-8 + (floorY + 8) * t * t);
      const x = Math.round(place + 300 * k * t * (1 - t * t));
      const ghosts: BodyLayout["ghosts"] = [];
      if (switches.overlayFx) {
        for (const [back, alpha] of [
          [40, 0.35],
          [80, 0.18],
        ] as const) {
          const e = elapsed - back;
          if (e >= 2400 && e < 2650) {
            const te = clamp01((e - 2400) / 250);
            ghosts.push({
              x: Math.round(place + 300 * k * te * (1 - te * te)),
              feetY: Math.round(-8 + (floorY + 8) * te * te),
              alpha,
            });
          }
        }
      }
      return layout({
        draw: true,
        x,
        feetY,
        frame: at(attack, 4, attack0),
        ghosts,
      });
    }
    const dSink = Math.round(0.08 * m.bodyH);
    if (elapsed < 2770) {
      return layout({
        draw: true,
        x: Math.round(place),
        feetY: floorY + dSink,
        clipFloor: floorY,
        frame: attack0,
        tinted: elapsed >= 2650 && elapsed < 2710,
      });
    }
    if (elapsed < 2950) {
      const t = clamp01((elapsed - 2770) / (2950 - 2770));
      const easeOut = 1 - (1 - t) * (1 - t);
      const remaining = Math.round(dSink * (1 - easeOut));
      return layout({
        draw: true,
        x: Math.round(place),
        feetY: floorY + remaining,
        clipFloor: remaining > 0 ? floorY : null,
        frame: attack0,
      });
    }
    let frame: Frame | null = attack0;
    if (elapsed < 3100) frame = attack0;
    else if (elapsed < 3250) frame = at(attack, 1, attack0);
    else if (elapsed < 3850) frame = at(attack, 2, attack0);
    else if (elapsed < 3950) frame = at(attack, 3, attack0);
    else if (elapsed < 4050) frame = at(attack, 4, attack0);
    else frame = idle[0] ?? attack0;
    return layout({ draw: true, x: Math.round(place), feetY: floorY, frame });
  },
  step: (ctx) => {
    const { b, m, place, floorY, clock, elapsed, once, times } = ctx;
    const c = cellPx();
    once("wings", 250, () => playSound("wings"));
    const snowAt = [300, 420, 540, 660, 780, 900];
    for (let i = 0; i < snowAt.length; i++) {
      const atMs = snowAt[i] ?? 0;
      once("snow" + i, atMs, () => {
        if (!switches.overlayFx) return;
        for (let j = 0; j < 5; j++) {
          const n = i * 5 + j;
          spawnParticle({
            x: frac(n, 41) * width,
            y: (0.35 + frac(n, 42) * 0.35) * heightPx(),
            vx: 0,
            vy: 180 + frac(n, 43) * 120,
            size: n % 3 === 0 ? 2 * c : c,
            color: n % 2 === 0 ? "#ffffff" : "#bae6fd",
            swayAmp: 12,
            swayPeriod: 800,
            phase: n,
            life: 900,
            born: clock,
          });
        }
      });
    }
    for (const atMs of [900, 1250, 1600]) once("frost" + atMs, atMs, () => playSound("frost"));
    once("main", 2650, () => {
      playSound("dragonLand");
      if (!switches.overlayFx) return;
      spawnChunks(place, floorY, m.bodyW, clock, clock, "frost-dragon");
      spawnDust(place, m.bodyW, clock, {
        count: 30,
        sizes: [4, 6],
        spread: 0.35,
        life: 650,
        entrance: true,
        atFloor: true,
        color: "#e0f2fe",
      });
    });
    once("knock", times.freezeEnd ?? 2770, () => ctx.slamKnockback());
    once("breath", 3250, () => {
      playSound("breath");
      if (!switches.overlayFx) return;
      for (let i = 0; i < 30; i++) {
        spawnParticle({
          x: place - 0.85 * m.bodyW + frac(i, 51) * 0.6 * m.bodyW,
          y: floorY - frac(i, 52) * 8 * c,
          vx: -140 - frac(i, 53) * 260,
          vy: -120 - frac(i, 54) * 200,
          gravity: 700,
          size: c,
          color: i % 3 === 0 ? "#ffffff" : i % 3 === 1 ? "#bae6fd" : "#38bdf8",
          life: 650,
          born: clock,
        });
      }
    });
    if (switches.overlayFx && elapsed >= 3250 && elapsed < 3700) {
      const floorX = place - 0.85 * m.bodyW;
      const frontP = clamp01((elapsed - 3250) / 450);
      const frontX = floorX * (1 - frontP);
      for (const p of players.values()) {
        if (p.x >= floorX || p.x < frontX) continue;
        if (ctx.isFrozen(p)) continue;
        if (p.koUntil > clock || p.koHoldUntil > clock) continue;
        if (!ctx.movable(p)) continue;
        ctx.freeze(p, clock + 900);
      }
    }
    void b;
  },
};

const SPECS: Readonly<Record<string, EntranceSpec>> = {
  drop: dropSpec,
  golem: golemSpec,
  "frost-dragon": dragonSpec,
  ...extraSpecs,
};

import { extraSpecs } from "./overlay-boss-entrances-extra.ts";

export function entranceFor(bossId: string): EntranceSpec {
  return SPECS[bossId] ?? dropSpec;
}
