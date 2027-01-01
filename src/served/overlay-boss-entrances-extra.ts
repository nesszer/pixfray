// The other four chat boss entrance descriptions (Ancient Treant, Shuten Oni, Eight Head Serpent, Bronze Giant).
import { players, switches, width } from "./overlay-stage.ts";
import type { Player } from "./overlay-stage.ts";
import type { Frame } from "./pixels.ts";
import { playSound } from "./overlay-fx.ts";
import { clamp01, frac } from "./overlay-boss-rules.ts";
import type { EntranceSpec, EntranceTimes } from "./overlay-boss-entrances.ts";
import type { BodyLayout } from "./overlay-boss-props.ts";
import { cellPx, scaleK } from "./overlay-boss-props.ts";
import {
  drawBronzeSteam,
  drawOniProps,
  drawSerpentFoam,
  drawSerpentProps,
  drawShoutArcs,
  drawTreantCracks,
  drawTreantLeaves,
  drawTreantLeavesFront,
  drawTreantMound,
  drawTreantRoots,
  drawTreantSplinters,
  oniLensHalfWidth,
  serpentBulgeX,
  spawnTreantRoot,
  treantStripAt,
  treantStripMid,
} from "./overlay-boss-props.ts";
import { spawnChunks, spawnDust, spawnGritCount, spawnParticle } from "./overlay-boss-particles.ts";

function makeTimes(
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
const passedByBoss = new WeakMap<object, Set<string>>();
const tossedByBoss = new WeakMap<object, Set<string>>();
const serpentOrderByBoss = new WeakMap<object, Player[]>();
const setFor = (map: WeakMap<object, Set<string>>, key: object) => {
  let set = map.get(key);
  if (!set) map.set(key, (set = new Set()));
  return set;
};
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

// ---------- ancient treant ----------
function treantRise(elapsed: number) {
  if (elapsed < 2300) return 0;
  if (elapsed < 2650) {
    const t = clamp01((elapsed - 2300) / 350);
    return 0.35 * (1 - (1 - t) * (1 - t));
  }
  if (elapsed < 2800) return 0.35;
  if (elapsed < 3150) {
    const t = clamp01((elapsed - 2800) / 350);
    return 0.35 + 0.3 * (1 - (1 - t) * (1 - t));
  }
  if (elapsed < 3300) return 0.65;
  if (elapsed < 3650) {
    const t = clamp01((elapsed - 3300) / 350);
    return 0.65 + 0.35 * (1 - (1 - t) * (1 - t));
  }
  return 1;
}
const treantSpec: EntranceSpec = {
  id: "ancient-treant",
  accent: "#84cc16",
  accentOffset: 8,
  times: makeTimes(500, 4230, 4360, 3650, 4650),
  jolts: [
    { at: 2300, px: 3, big: false },
    { at: 2800, px: 4, big: false },
    { at: 3300, px: 5, big: false },
    { at: 4230, px: 14, big: true },
  ],
  hush: [1900, 2300],
  drawProps: (m, place, floorY, elapsed) => {
    drawTreantCracks(place, floorY, elapsed);
    drawTreantRoots(floorY, elapsed);
    drawTreantMound(m, place, floorY, elapsed);
    drawTreantLeaves(m, place, floorY, elapsed);
    drawTreantSplinters(place, floorY, elapsed);
    if (switches.overlayFx)
      drawShoutProper([3850, 3980, 4110], "#bef264", place - 0.35 * m.bodyW, m.top + 0.3 * m.bodyH, elapsed);
  },
  drawFrontProps: (m, place, floorY, elapsed) => {
    drawTreantLeavesFront(m, place, floorY, elapsed);
  },
  body: ({ m, place, floorY, elapsed, idle, attack }) => {
    const attack0 = attack[0] ?? null;
    if (!attack0) return HIDDEN;
    if (elapsed < 2300) return HIDDEN;
    const fracRise = treantRise(elapsed);
    const idle0 = idle[0] ?? attack0;
    if (elapsed < 3650) {
      const feetY = Math.round(floorY + (1 - fracRise) * m.bodyH);
      return layout({
        draw: true,
        x: Math.round(place),
        feetY,
        clipFloor: floorY,
        frame: idle0,
      });
    }
    if (elapsed < 4650) {
      let frame: Frame | null = attack0;
      if (elapsed < 3750) frame = at(attack, 1, attack0);
      else if (elapsed < 3850) frame = at(attack, 2, attack0);
      else if (elapsed < 4150) frame = at(attack, 3, attack0);
      else if (elapsed < 4230) frame = at(attack, 4, attack0);
      else if (elapsed < 4360) frame = at(attack, 5, attack0);
      else {
        const t = clamp01((elapsed - 4360) / (4650 - 4360));
        frame = at(attack, 6 + Math.floor(t * 4), at(attack, 6, attack0));
      }
      return layout({ draw: true, x: Math.round(place), feetY: floorY, frame });
    }
    return layout({ draw: true, x: Math.round(place), feetY: floorY, frame: idle0 });
  },
  step: (ctx) => {
    const { b, m, place, floorY, clock, elapsed, once } = ctx;
    for (let order = 0; order < 6; order++) {
      const atMs = 700 + order * 180;
      once("strip" + order, atMs, () => {
        playSound("crack");
        if (!switches.overlayFx) return;
        const idx = treantStripAt(place, order);
        const stripW = width / 6;
        const lo = idx * stripW;
        const hi = lo + stripW;
        const mirror = idx % 2;
        let any = false;
        for (const p of players.values()) {
          if (!ctx.movable(p)) continue;
          if (p.x < lo || p.x >= hi) continue;
          spawnTreantRoot(p.x, idx, mirror, order);
          p.vy = -300;
          any = true;
        }
        if (!any) spawnTreantRoot(treantStripMid(idx), idx, mirror, order);
        for (let i = 0; i < 4; i++) {
          spawnParticle({
            x: treantStripMid(idx) + (frac(i + order, 61) - 0.5) * stripW * 0.5,
            y: floorY - 4,
            vx: (frac(i, 62) - 0.5) * 160,
            vy: -180 - frac(i, 63) * 120,
            gravity: 900,
            size: 2,
            color: i % 2 ? "#5c4332" : "#3d2b20",
            life: 500,
            born: clock,
          });
        }
      });
    }
    const heaves = [2300, 2800, 3300];
    for (let i = 0; i < heaves.length; i++) {
      const atMs = heaves[i] ?? 0;
      once("heave" + i, atMs, () => {
        playSound("groan", i);
        if (!switches.overlayFx) return;
        spawnGritCount(8, clock, floorY, 1);
      });
    }
    once("roar", 3850, () => playSound("roar"));
    once("main", 4230, () => {
      playSound("smash");
      if (!switches.overlayFx) return;
      spawnChunks(place, floorY, m.bodyW, clock, clock, "ancient-treant");
      for (const p of players.values()) {
        if (!ctx.movable(p)) continue;
        if (p.x < place) {
          const f = Math.max(0, 1 - Math.abs(p.x - place) / (900 * scaleK()));
          ctx.pushFighter(p, { vy: -(200 + 320 * f), vx: -320 * f, anim: "dodge", animMs: 500 });
        } else {
          ctx.pushFighter(p, { vy: -180, vx: 0, anim: "dodge", animMs: 400 });
        }
      }
    });
    void b;
    void elapsed;
  },
};

// ---------- shuten oni ----------
const oniSpec: EntranceSpec = {
  id: "shuten-oni",
  accent: "#ef4444",
  accentOffset: 8,
  times: makeTimes(100, 2500, 2620, 3000, 3600),
  jolts: [{ at: 2500, px: 12, big: true }],
  hush: [1560, 1900],
  drawProps: (m, place, floorY, elapsed) => {
    drawOniProps(m, place, floorY, elapsed);
    if (switches.overlayFx)
      drawShoutProper([3150, 3280, 3410], "#fca5a5", place - 0.35 * m.bodyW, m.top + 0.3 * m.bodyH, elapsed);
  },
  body: ({ m, place, floorY, elapsed, idle, attack }) => {
    const attack0 = attack[0] ?? null;
    if (!attack0) return HIDDEN;
    if (elapsed < 2500) return HIDDEN;
    if (elapsed < 2620) {
      const half = Math.max(3, oniLensHalfWidth(m, elapsed));
      return layout({
        draw: true,
        x: Math.round(place),
        feetY: floorY,
        clipLens: {
          cx: Math.round(place),
          halfW: Math.round(half),
          top: Math.round(m.top),
          bottom: Math.round(floorY),
        },
        frame: at(attack, 1, attack0),
      });
    }
    if (elapsed < 3000) {
      const t = clamp01((elapsed - 2620) / 380);
      const x = Math.round(place + 0.25 * m.bodyW * (1 - t));
      return layout({ draw: true, x, feetY: floorY, frame: at(attack, 2, attack0) });
    }
    if (elapsed < 3800) {
      let frame: Frame | null = at(attack, 0, attack0);
      if (elapsed >= 3150 && elapsed < 3350) frame = at(attack, 1, attack0);
      else if (elapsed >= 3350) frame = at(attack, 2, attack0);
      let art = 0;
      const start = 3000;
      if (elapsed >= start && elapsed < start + 150) {
        art = Math.round(4 * ((elapsed - start) / 150));
      } else if (elapsed >= start + 150 && elapsed < start + 230) {
        art = Math.round(4 - 10 * ((elapsed - start - 150) / 80));
      } else if (elapsed >= start + 230 && elapsed < 3600) {
        art = -6;
      } else if (elapsed >= 3600) {
        const t = clamp01((elapsed - 3600) / (3800 - 3600));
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
    const { b, m, place, floorY, elapsed, once, times } = ctx;
    const lanternAt = [300, 600, 900, 1200, 1500];
    for (let i = 0; i < lanternAt.length; i++) {
      const atMs = lanternAt[i] ?? 0;
      once("lantern" + i, atMs, () => playSound("lantern"));
    }
    once("slash", 1900, () => playSound("slash"));
    once("main", 2500, () => {
      playSound("split");
    });
    once("knock", times.freezeEnd ?? 2620, () => {
      if (!switches.overlayFx) return;
      const k = scaleK();
      for (const p of players.values()) {
        if (!ctx.movable(p)) continue;
        const f = Math.max(0, 1 - Math.abs(p.x - place) / (900 * k));
        const dir = p.x > place ? 1 : -1;
        ctx.pushFighter(p, { vy: -160, vx: dir * 460 * k * Math.max(0.45, f), anim: "dodge", animMs: 500 });
      }
    });
    once("roar", 3150, () => playSound("roar"));
    void b;
    void m;
    void floorY;
    void elapsed;
  },
};

// ---------- eight head serpent ----------
const serpentSpec: EntranceSpec = {
  id: "eight-head-serpent",
  accent: "#2dd4bf",
  accentOffset: 8,
  times: makeTimes(200, 2500, null, 3000, 4050),
  jolts: [{ at: 2500, px: 14, big: true }],
  hush: [2000, 2500],
  drawProps: (m, place, floorY, elapsed) => {
    drawSerpentProps(m, place, floorY, elapsed);
    if (switches.overlayFx) {
      const cyList = [0.35, 0.6, 0.8, 0.95].map((f) => floorY - f * m.bodyH);
      drawShoutProper([3050, 3290, 3530, 3770], "#99f6e4", place - 0.3 * m.bodyW, cyList, elapsed, 220);
    }
  },
  drawFrontProps: (m, place, floorY, elapsed) => {
    drawSerpentFoam(m, place, floorY, elapsed);
  },
  body: ({ m, place, floorY, elapsed, idle, attack }) => {
    const idle0 = idle[0] ?? null;
    if (!idle0) return HIDDEN;
    if (elapsed < 2580) return HIDDEN;
    if (elapsed < 3000) {
      const t = clamp01((elapsed - 2580) / 420);
      const easeOut = 1 - (1 - t) * (1 - t);
      const feetY = Math.round(floorY + (1 - easeOut) * m.bodyH);
      return layout({
        draw: true,
        x: Math.round(place),
        feetY,
        clipFloor: floorY,
        frame: idle0,
      });
    }
    if (elapsed < 3050) return layout({ draw: true, x: Math.round(place), feetY: floorY, frame: idle0 });
    if (elapsed < 4010) {
      const strikes = [3050, 3290, 3530, 3770];
      let idx = 3;
      for (let i = 0; i < strikes.length; i++) {
        if (elapsed >= (strikes[i] ?? 0)) idx = i;
      }
      const local = elapsed - (strikes[idx] ?? 3050);
      let frameIdx = 2;
      let shift = 0;
      if (local < 80) frameIdx = 0;
      else if (local < 190) {
        frameIdx = 1;
        shift = 0.03 * (idx + 1);
      } else frameIdx = 2;
      const frame =
        frameIdx === 0 ? at(attack, 0, idle0) : frameIdx === 1 ? at(attack, 1, idle0) : at(attack, 2, idle0);
      return layout({
        draw: true,
        x: Math.round(place - shift * m.bodyW),
        feetY: floorY,
        frame,
      });
    }
    return layout({ draw: true, x: Math.round(place), feetY: floorY, frame: idle0 });
  },
  step: (ctx) => {
    const { b, m, place, floorY, clock, elapsed, once, times } = ctx;
    once("bulge", 200, () => playSound("bulge"));
    // water drops at the bulge front, 2 per 100 ms while it runs
    for (let k = 0; k < 18; k++) {
      const atMs = 200 + k * 100;
      once("drop" + k, atMs, () => {
        if (!switches.overlayFx) return;
        const bx = serpentBulgeX(place, elapsed) ?? width;
        for (let j = 0; j < 2; j++) {
          spawnParticle({
            x: bx + (frac(k * 2 + j, 71) - 0.5) * 20,
            y: floorY - 2 * frac(k * 2 + j, 72) * 6,
            vx: (frac(k * 2 + j, 73) - 0.5) * 120,
            vy: -80 - frac(k * 2 + j, 74) * 120,
            gravity: 700,
            size: 2,
            color: "#ccfbf1",
            life: 450,
            born: clock,
          });
        }
      });
    }
    if (switches.overlayFx && elapsed >= 200 && elapsed < 2000) {
      const bx = serpentBulgeX(place, elapsed);
      if (bx !== null) {
        const passed = setFor(passedByBoss, b);
        const run = elapsed < 1300 ? 1 : 2;
        for (const p of players.values()) {
          if (!ctx.movable(p)) continue;
          const key = run + ":" + p.key;
          if (passed.has(key)) continue;
          if (run === 1) {
            if (bx <= p.x) {
              passed.add(key);
              p.vy = -320;
            }
          } else if (bx >= p.x && p.x < place && p.y === 0) {
            passed.add(key);
            p.vy = -380;
          }
        }
      }
    }
    once("main", 2500, () => {
      playSound("erupt");
      if (!switches.overlayFx) return;
      ctx.slamKnockback();
      const c = cellPx();
      for (let i = 0; i < 40; i++) {
        spawnParticle({
          x: place + (frac(i, 81) - 0.5) * 0.8 * m.bodyW,
          y: floorY - frac(i, 82) * 1.2 * m.bodyH,
          vx: (frac(i, 83) - 0.5) * 360,
          vy: -140 - frac(i, 84) * 260,
          gravity: 800,
          size: i % 2 === 0 ? c : 2 * c,
          color: i % 2 === 0 ? "#2dd4bf" : "#ccfbf1",
          life: 700,
          born: clock,
        });
      }
    });
    const strikes = [3050, 3290, 3530, 3770];
    for (let i = 0; i < strikes.length; i++) {
      const atMs = strikes[i] ?? 0;
      once("hiss" + i, atMs, () => playSound("hiss", i));
      once("strike" + i, atMs, () => {
        if (!switches.overlayFx) return;
        let order = serpentOrderByBoss.get(b);
        if (!order) {
          order = [...players.values()]
            .filter((p) => ctx.movable(p))
            .sort((a, c) => Math.abs(a.x - place) - Math.abs(c.x - place));
          serpentOrderByBoss.set(b, order);
        }
        const n = order.length;
        const lo = Math.floor((n * i) / 4);
        const hi = Math.floor((n * (i + 1)) / 4);
        const tossed = setFor(tossedByBoss, b);
        for (let j = lo; j < hi; j++) {
          const p = order[j];
          if (!p || tossed.has(p.key) || !ctx.movable(p)) continue;
          tossed.add(p.key);
          const dir = p.x > place ? 1 : p.x < place ? -1 : 1;
          ctx.pushFighter(p, { vy: -280, vx: dir * 160 * scaleK(), anim: "dodge", animMs: 500 });
        }
      });
    }
    void times;
    void floorY;
    void elapsed;
  },
};

// ---------- bronze giant ----------
function bronzeLeapY(elapsed: number, floorY: number, bodyH: number) {
  const apex = floorY - 1.6 * bodyH;
  if (elapsed <= 2600) return floorY;
  if (elapsed < 2790) {
    const t = clamp01((elapsed - 2600) / 190);
    return floorY - (floorY - apex) * (1 - (1 - t) * (1 - t));
  }
  if (elapsed <= 2890) return apex;
  if (elapsed < 3050) {
    const t = clamp01((elapsed - 2890) / 160);
    return apex + (floorY - apex) * t * t;
  }
  return floorY;
}
const bronzeSpec: EntranceSpec = {
  id: "bronze-giant",
  accent: "#fb923c",
  accentOffset: 8,
  times: makeTimes(200, 3050, 3230, 3230, 4050),
  jolts: [
    { at: 200, px: 2, big: false },
    { at: 750, px: 3, big: false },
    { at: 1250, px: 4, big: false },
    { at: 1700, px: 5, big: false },
    { at: 2100, px: 6, big: false },
    { at: 3050, px: 20, big: true, upMs: 100 },
  ],
  hush: [2150, 2600],
  drawProps: (m, place, floorY, elapsed) => {
    drawBronzeSteam(m, place, floorY, elapsed);
    if (switches.overlayFx)
      drawShoutProper([3600, 3730, 3860], "#fdba74", place - 0.35 * m.bodyW, m.top + 0.3 * m.bodyH, elapsed);
  },
  body: ({ m, place, floorY, elapsed, idle, attack, jump }) => {
    const attack0 = attack[0] ?? null;
    if (!attack0) return HIDDEN;
    if (elapsed < 2600) return HIDDEN;
    if (elapsed < 3050) {
      const x = Math.round(width + m.bodyW + (place - (width + m.bodyW)) * clamp01((elapsed - 2600) / 450));
      const feetY = Math.round(bronzeLeapY(elapsed, floorY, m.bodyH));
      const frame = elapsed < 2780 ? (jump[0] ?? attack0) : attack0;
      const ghosts: BodyLayout["ghosts"] = [];
      if (switches.overlayFx && elapsed >= 2890) {
        for (const [back, alpha] of [
          [40, 0.35],
          [80, 0.18],
        ] as const) {
          const e = elapsed - back;
          if (e >= 2890 && e < 3050) {
            const ex = Math.round(width + m.bodyW + (place - (width + m.bodyW)) * clamp01((e - 2600) / 450));
            ghosts.push({ x: ex, feetY: Math.round(bronzeLeapY(e, floorY, m.bodyH)), alpha });
          }
        }
      }
      return layout({ draw: true, x, feetY, frame, ghosts });
    }
    if (elapsed < 3230) {
      return layout({
        draw: true,
        x: Math.round(place),
        feetY: floorY + 14 * m.scale,
        clipFloor: floorY,
        frame: at(attack, 3, attack0),
        tinted: elapsed >= 3050 && elapsed < 3130,
      });
    }
    if (elapsed < 3450) {
      const t = clamp01((elapsed - 3230) / 220);
      const easeOut = 1 - (1 - t) * (1 - t);
      const remaining = Math.round(14 * m.scale * (1 - easeOut));
      return layout({
        draw: true,
        x: Math.round(place),
        feetY: floorY + remaining,
        clipFloor: remaining > 0 ? floorY : null,
        frame: at(attack, 3, attack0),
      });
    }
    if (elapsed < 4250) {
      let frame: Frame | null = at(attack, 0, attack0);
      if (elapsed >= 3600 && elapsed < 3750) frame = at(attack, 1, attack0);
      else if (elapsed >= 3750) frame = at(attack, 2, attack0);
      let art = 0;
      if (elapsed >= 3450 && elapsed < 3600) art = Math.round(4 * ((elapsed - 3450) / 150));
      else if (elapsed >= 3600 && elapsed < 3680) art = Math.round(4 - 10 * ((elapsed - 3600) / 80));
      else if (elapsed >= 3680 && elapsed < 4050) art = -6;
      else if (elapsed >= 4050) {
        const t = clamp01((elapsed - 4050) / 200);
        const easeOut = 1 - (1 - t) * (1 - t);
        art = Math.round(-6 * (1 - easeOut));
      }
      return layout({ draw: true, x: Math.round(place + art * m.scale), feetY: floorY, frame });
    }
    return layout({ draw: true, x: Math.round(place), feetY: floorY, frame: idle[0] ?? attack0 });
  },
  step: (ctx) => {
    const { b, m, place, floorY, clock, elapsed, once, times } = ctx;
    const stepTimes = [200, 750, 1250, 1700, 2100];
    const stepSparks = [6, 8, 10, 12, 14];
    const stepHops = [-80, -100, -125, -150, -185];
    for (let i = 0; i < stepTimes.length; i++) {
      const atMs = stepTimes[i] ?? 0;
      once("clank" + i, atMs, () => {
        playSound("clank", i);
        if (!switches.overlayFx) return;
        const c = cellPx();
        const baseX = width - 60 * scaleK() * i;
        for (let j = 0; j < (stepSparks[i] ?? 0); j++) {
          spawnParticle({
            x: baseX - frac(j + i, 91) * 20,
            y: floorY - c - frac(j + i, 92) * 6 * c,
            vx: -60 - frac(j + i, 93) * 180,
            vy: -120 - frac(j + i, 94) * 160,
            gravity: 700,
            size: c,
            color: j % 3 === 0 ? "#fde047" : j % 3 === 1 ? "#fb923c" : "#ffffff",
            life: 500,
            born: clock,
          });
        }
        const hop = stepHops[i] ?? 0;
        for (const p of players.values()) if (ctx.movable(p)) p.vy = hop;
      });
    }
    once("main", 3050, () => {
      playSound("hammer");
      if (!switches.overlayFx) return;
      spawnChunks(place, floorY, m.bodyW, clock, clock, "bronze-giant");
      spawnDust(place, m.bodyW, clock, {
        count: 36,
        sizes: [4, 6],
        spread: 0.4,
        life: 650,
        entrance: true,
        atFloor: true,
      });
    });
    once("steam", 3300, () => playSound("steam"));
    once("roar", 3600, () => playSound("roar"));
    if (switches.overlayFx && elapsed >= 3230 && elapsed < 3730) {
      const c = cellPx();
      const k = scaleK();
      const hammerX = place - 0.7 * m.bodyW;
      const p = clamp01((elapsed - 3230) / 500);
      const leftFront = hammerX * (1 - p);
      const rightFront = hammerX + (width - hammerX) * p;
      const thrown = setFor(tossedByBoss, b);
      for (const f of players.values()) {
        if (!ctx.movable(f) || thrown.has(f.key)) continue;
        const reached = f.x < hammerX ? leftFront <= f.x : rightFront >= f.x;
        if (!reached) continue;
        thrown.add(f.key);
        const distF = Math.max(0, 1 - Math.abs(f.x - hammerX) / (900 * k));
        const dir = f.x >= hammerX ? 1 : -1;
        ctx.pushFighter(f, {
          vy: -(260 + 260 * distF),
          vx: dir * 300 * k * distF,
          anim: "dodge",
          animMs: 500,
        });
      }
      for (let i = 0; i < 3; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const fx0 = side < 0 ? leftFront : rightFront;
        const cx = fx0 + side * frac(i + Math.floor(elapsed / 40), 101) * 6 * c;
        spawnParticle({
          x: cx,
          y: floorY - (3 + frac(i + Math.floor(elapsed / 40), 102) * 5) * c,
          vx: side * (60 + frac(i, 103) * 160),
          vy: -120 - frac(i, 104) * 120,
          gravity: 700,
          size: c,
          color: i % 3 === 0 ? "#fde047" : i % 3 === 1 ? "#fb923c" : "#ffffff",
          life: 300,
          born: clock,
          tag: "shock",
        });
      }
    }
    void times;
  },
};

export const extraSpecs: Readonly<Record<string, EntranceSpec>> = {
  "ancient-treant": treantSpec,
  "shuten-oni": oniSpec,
  "eight-head-serpent": serpentSpec,
  "bronze-giant": bronzeSpec,
};
