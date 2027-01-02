// The chat boss's painted pieces: the pixel tomato, the sign over the boss and its two ending lines. All take plain
// values so overlay-boss.ts keeps the state and timeline.
import { coin } from "./cosmetics.ts";
import { outlined } from "./overlay-fx.ts";
import { textWidth } from "./overlay-frame.ts";
import type { Box } from "./overlay-labels.ts";
import { FLASH_FILTER } from "./overlay-motion.ts";
import { recoloredFrame } from "./recolor-cache.ts";
import { sprites } from "./overlay-sprites.ts";
import type { Sprite } from "./overlay-sprites.ts";
import { ctx, findPlayer, height, size, switches, width } from "./overlay-stage.ts";
import type { Frame } from "./pixels.ts";
import { drawGrid, opaqueBox } from "./pixels.ts";
import {
  COIN_FLIGHT_MS,
  FLIGHT_MS,
  NAME_ROW_LIFE_MS,
  NUMBER_LIFE_MS,
  POP_MS,
  SHIFT_MS,
  SHIFT_PX,
  SILENT_MS,
  TINT_MS,
  TIMEOUT_LAUGH_MS,
  TIMEOUT_WALK_MS,
  WIN_FALL_MS,
  WIN_KO_MS,
  WIN_TEXT_MS,
  WIN_THUD_MS,
  WIN_TOTAL_MS,
  TOMATO_COLORS,
  TOMATO_ROWS,
  bossPlaceX,
  bossScale,
  clamp01,
  frac,
} from "./overlay-boss-rules.ts";
import {
  NUMBER_COLUMN_W,
  WIN_SUB_FONT,
  WIN_TITLE_FONT,
  compactStage,
  fontOf,
  signBar,
  signPk,
  sideLayout,
  timeoutLayout,
  winLayout,
} from "./overlay-boss-layout.ts";
import type { WinTextView, TimeoutTextView } from "./overlay-boss-layout.ts";
export type { WinTextView, TimeoutTextView } from "./overlay-boss-layout.ts";
import {
  BOSS_CAPS,
  FLOOR_Y,
  MAX_NAME_ROWS,
  boss,
  bossCoins,
  bossLabels,
  bossNameRows,
  bossSplats,
  bossThrows,
  bodyX,
  step,
} from "./overlay-boss.ts";
import type { Boss, RawMetrics } from "./overlay-boss.ts";
import {
  cellPx,
  drawDust,
  drawEntranceBack,
  drawEntranceMid,
  drawEntranceThrows,
  entranceBodyLayout,
} from "./overlay-boss-entrance.ts";
import { entranceFor } from "./overlay-boss-entrances.ts";
import { drawStrikeWarning, isRaging, strikePose } from "./overlay-boss-strike.ts";

// all the way to sepia first, so a blue boss turns as red as a brown one
const RAGE_FILTER = "sepia(1) saturate(4) hue-rotate(-42deg)";
function spriteOf(b: Boss): Sprite | undefined {
  return sprites.get(b.bossId);
}
function frameList(sprite: Sprite | undefined, name: string): Frame[] {
  const list = sprite?.animations[name];
  return list && list.length ? list : (sprite?.frames ?? []);
}
function rawMetricsOf(b: Boss): RawMetrics {
  const sprite = spriteOf(b);
  sprite?.load();
  const idle = frameList(sprite, "idle");
  const f0 = idle[0];
  if (sprite?.loaded && f0) {
    if (!b.raw) {
      const box = opaqueBox(sprite.image, f0);
      const left = box?.left ?? 0,
        right = box?.right ?? f0.w - 1,
        top = box?.top ?? 0,
        bottom = box?.bottom ?? f0.h - 1;
      b.raw = {
        h0: bottom - top + 1,
        rawW: right - left + 1,
        cellW: f0.w,
        cellH: f0.h,
        centerX: (left + right + 1) / 2,
        bottomY: bottom + 1,
      };
    }
    return b.raw;
  }
  const w = f0?.w ?? 126,
    h = f0?.h ?? 90;
  return { h0: h, rawW: w, cellW: w, cellH: h, centerX: w / 2, bottomY: h };
}
export type Metrics = RawMetrics & { scale: number; bodyW: number; bodyH: number; top: number };
export function layoutOf(b: Boss): Metrics {
  const raw = rawMetricsOf(b);
  const scale = bossScale(raw.h0, size, height);
  const bodyH = raw.h0 * scale;
  return { ...raw, scale, bodyW: raw.rawW * scale, bodyH, top: FLOOR_Y() - bodyH };
}

type BodyFrame = {
  frame: Frame;
  mirror: number;
  tinted: boolean;
  alpha: number;
  tilt: number;
  x: number;
  draw: boolean;
};

function bodyFrame(b: Boss, clock: number): BodyFrame | null {
  const sprite = spriteOf(b);
  if (!sprite?.loaded) return null;
  const idle = frameList(sprite, "idle");
  const walk = frameList(sprite, "walk");
  const attack = frameList(sprite, "attack");
  const ko = sprite.animations.ko ?? [];
  if (!idle.length) return null;
  const fps = sprite.fps || 8;
  const bx = bodyX(b, clock);
  let frame = idle[Math.floor((clock / 1000) * fps) % idle.length]!; // idle.length > 0 above
  let mirror = -1;
  let tinted = false;
  let alpha = 1;
  let tilt = 0;
  let draw = true;
  let lean = 0;
  if (b.phase === "active") {
    tinted = clock - b.tintStart < TINT_MS;
    const pose = strikePose(clock);
    if (pose.attack !== null)
      frame = attack[Math.min(attack.length - 1, Math.floor(pose.attack * attack.length))] ?? frame;
    lean = pose.lean;
  } else if (b.phase === "win") {
    const age = clock - b.endAt;
    if (age >= WIN_TOTAL_MS) draw = false;
    else if (ko.length) {
      if (age < WIN_FALL_MS) {
        frame = ko[0]!; // ko.length > 0
        tinted = true;
      } else if (age < WIN_THUD_MS) {
        const p = clamp01((age - WIN_FALL_MS) / WIN_KO_MS);
        frame = ko[Math.min(ko.length - 1, Math.floor(p * ko.length))]!; // ko non-empty
      } else frame = ko[ko.length - 1]!; // ko non-empty
    } else {
      tilt = clamp01(age / 400) * (Math.PI / 2);
      alpha = 0.55;
      tinted = age < WIN_FALL_MS;
    }
    if (age > WIN_TEXT_MS) alpha *= clamp01((WIN_TOTAL_MS - age) / (WIN_TOTAL_MS - WIN_TEXT_MS));
  } else if (b.phase === "timeout") {
    const age = clock - b.endAt;
    const walkStart = b.timedOut ? TIMEOUT_LAUGH_MS : 0;
    if (b.timedOut && age < walkStart) {
      const p = clamp01(age / TIMEOUT_LAUGH_MS);
      frame = attack[Math.min(attack.length - 1, Math.floor(p * attack.length))]!; // attack non-empty
    } else {
      const t = clamp01((age - walkStart) / TIMEOUT_WALK_MS);
      if (t >= 1) draw = false;
      frame = walk[Math.floor((clock / 1000) * fps) % walk.length]!; // walk non-empty
      mirror = 1;
    }
  } else {
    const t = clamp01((clock - b.endAt) / SILENT_MS);
    if (t >= 1) draw = false;
    frame = walk[Math.floor((clock / 1000) * fps) % walk.length]!; // walk non-empty
    mirror = 1;
  }
  return { frame, mirror, tinted, alpha, tilt, x: bx + lean * (size / 60), draw };
}

/** The boss body, behind the fighters. Also advances its timeline (entrance, landings, ending). */
export function drawBossBack(clock: number) {
  step(clock);
  const b = boss;
  if (!b) return;
  const m = layoutOf(b);
  const place = bossPlaceX(m.cellW, m.scale, width);
  if (b.phase === "active" && b.fresh) drawEntranceBack(b, m, place, FLOOR_Y(), clock);
  const sprite = spriteOf(b);
  if (!sprite?.loaded) return;
  const drawBody = (frame: Frame, x: number, feetY: number, alpha: number, tintedFlag: boolean) => {
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.imageSmoothingEnabled = false;
    ctx.translate(Math.round(x), Math.round(feetY));
    ctx.scale(-m.scale, m.scale);
    const img = sprite.imageFor ? sprite.imageFor(frame) : sprite.image;
    const tintedImg = tintedFlag ? recoloredFrame(img, frame, "", FLASH_FILTER.hit) : null;
    if (tintedImg)
      ctx.drawImage(tintedImg, 0, 0, tintedImg.width, tintedImg.height, -m.centerX, -m.bottomY, frame.w, frame.h);
    else ctx.drawImage(img, frame.x, frame.y, frame.w, frame.h, -m.centerX, -m.bottomY, frame.w, frame.h);
    ctx.restore();
  };
  const entranceSpec = entranceFor(b.bossId);
  if (b.phase === "active" && b.fresh && clock - b.enteredAt < entranceSpec.times.endAt) {
    const lay = entranceBodyLayout(b, m, place, FLOOR_Y(), clock);
    if (!lay.draw || !lay.frame) return;
    for (const g of lay.ghosts) drawBody(lay.frame, g.x, g.feetY, g.alpha, false);
    const tinted = (switches.overlayFx && lay.tinted) || clock - b.tintStart < TINT_MS;
    if (lay.clipLens) {
      ctx.save();
      ctx.beginPath();
      for (const col of lay.clipLens.columns) ctx.rect(col.x, col.top, col.w, col.h);
      ctx.clip();
      drawBody(lay.frame, lay.x, lay.feetY, lay.alpha, tinted);
      ctx.restore();
    } else if (lay.clipFloor !== null) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, width, lay.clipFloor);
      ctx.clip();
      drawBody(lay.frame, lay.x, lay.feetY, lay.alpha, tinted);
      ctx.restore();
    } else drawBody(lay.frame, lay.x, lay.feetY, lay.alpha, tinted);
    drawEntranceMid(b, m, place, FLOOR_Y(), clock);
    return;
  }
  const bf = bodyFrame(b, clock);
  if (!bf || !bf.draw) return;
  drawStrikeWarning(clock);
  let shift = 0;
  if (switches.overlayFx && b.phase === "active" && clock - b.shiftStart < SHIFT_MS) {
    const t = (clock - b.shiftStart) / SHIFT_MS;
    shift = b.shiftDir * SHIFT_PX * m.scale * (1 - t);
  }
  ctx.save();
  ctx.globalAlpha *= bf.alpha;
  ctx.imageSmoothingEnabled = false;
  ctx.translate(Math.round(bf.x + shift), Math.round(FLOOR_Y()));
  if (bf.tilt) ctx.rotate(bf.tilt);
  ctx.scale(bf.mirror * m.scale, m.scale);
  const filter = bf.tinted ? FLASH_FILTER.hit : switches.overlayFx && isRaging(b) ? RAGE_FILTER : "";
  const img = sprite.imageFor ? sprite.imageFor(bf.frame) : sprite.image;
  const tinted = filter ? recoloredFrame(img, bf.frame, "", filter) : null;
  if (tinted) ctx.drawImage(tinted, 0, 0, tinted.width, tinted.height, -m.centerX, -m.bottomY, bf.frame.w, bf.frame.h);
  else
    ctx.drawImage(img, bf.frame.x, bf.frame.y, bf.frame.w, bf.frame.h, -m.centerX, -m.bottomY, bf.frame.w, bf.frame.h);
  ctx.restore();
}

/** A 9x9 pixel tomato centered at (x, y), turned in quarter turns. */
export function drawTomato(x: number, y: number, turn: number, cell: number) {
  ctx.save();
  ctx.translate(Math.round(x), Math.round(y));
  ctx.rotate(turn * (Math.PI / 2));
  const half = (TOMATO_ROWS.length * cell) / 2;
  drawGrid(ctx, TOMATO_ROWS, TOMATO_COLORS, Math.round(-half), Math.round(-half), cell);
  ctx.restore();
}

/** The box fighter text stays out of: the win banner, or the sign and its side texts while the boss fights. */
export function bossTextBox(clock: number): Box | null {
  const b = boss;
  if (!b || b.phase !== "active") return bossResultBox(clock);
  if (b.fresh && clock < b.enteredAt + entranceFor(b.bossId).times.mainAt) return null; // from the landing, so "OOF!" keeps one place
  const m = layoutOf(b);
  const pk = signPk(size);
  const bx = bossPlaceX(m.cellW, m.scale, width);
  const bar = signBar(bx, FLOOR_Y() - m.bodyH, width, size);
  if (compactStage(width, height)) {
    const side = sideLayout({
      stageW: width,
      stageH: height,
      stageSize: size,
      bar,
      bx,
      bodyW: m.bodyW,
      floorY: FLOOR_Y(),
      clock,
      labels: bossLabels,
      rows: bossNameRows,
      overflow: b.overflow,
      maxLabels: BOSS_CAPS.MAX_FLOAT_LABELS,
    });
    return { lo: 4, hi: bar.left + bar.barW + pk(8), top: 2, bottom: Math.max(side.bottom, bar.bottom) };
  }
  return {
    lo: bar.left - 14 - NUMBER_COLUMN_W,
    hi: bar.left + bar.barW + pk(8),
    top: bar.top - pk(120),
    bottom: bar.bottom + pk(6),
  };
}

/** The boss's real text boxes (sign and side texts separately on compact stages) for floating-text avoidance. */
export function bossTextBoxes(clock: number): Box[] {
  const b = boss;
  if (!b) return [];
  if (b.phase !== "active") {
    const box = bossResultBox(clock);
    return box ? [box] : [];
  }
  if (b.fresh && clock < b.enteredAt + entranceFor(b.bossId).times.mainAt) return [];
  const m = layoutOf(b);
  const pk = signPk(size);
  const bx = bossPlaceX(m.cellW, m.scale, width);
  const bar = signBar(bx, FLOOR_Y() - m.bodyH, width, size);
  if (!compactStage(width, height)) {
    const box = bossTextBox(clock);
    return box ? [box] : [];
  }
  const side = sideLayout({
    stageW: width,
    stageH: height,
    stageSize: size,
    bar,
    bx,
    bodyW: m.bodyW,
    floorY: FLOOR_Y(),
    clock,
    labels: bossLabels,
    rows: bossNameRows,
    overflow: b.overflow,
    maxLabels: BOSS_CAPS.MAX_FLOAT_LABELS,
  });
  const outer = { lo: 4, hi: bar.left + bar.barW + pk(8), top: 2, bottom: Math.max(side.bottom, bar.bottom) };
  const sideBox: Box = { lo: 4, hi: bar.left - 14 + 4, top: 2, bottom: side.bottom };
  const room = 2 * Math.min(bar.cx - 8, width - 8 - bar.cx);
  const hitAscent = Math.ceil(pk(48) * 0.75);
  const signBottom = bar.hitBelow
    ? Math.ceil(bar.bottom + 8 + hitAscent * 1.35 + 2 + pk(48) * 0.25 * 1.35) + pk(4)
    : bar.bottom + pk(6);
  const rawSign: Box = {
    lo: Math.min(bar.left - pk(4), bar.cx - room / 2),
    hi: Math.max(bar.left + bar.barW + pk(8), bar.cx + room / 2),
    top: 2,
    bottom: signBottom,
  };
  const signBox: Box = {
    lo: Math.max(outer.lo, rawSign.lo),
    hi: Math.min(outer.hi, rawSign.hi),
    top: outer.top,
    bottom: Math.min(outer.bottom, rawSign.bottom),
  };
  return [sideBox, signBox];
}

/** The boss ending banner's box (both lines) while it shows: win or timeout. */
export function bossResultBox(clock: number): Box | null {
  const b = boss;
  if (!b) return null;
  const m = layoutOf(b);
  const bossTop = FLOOR_Y() - m.bodyH;
  const centerX = bossPlaceX(m.cellW, m.scale, width);
  if (b.phase === "win") {
    const top = b.result?.top;
    if (!top) return null;
    const lay = winLayout(
      {
        clock,
        age: clock - b.endAt,
        bossTop,
        centerX,
        name: b.name,
        topName: top.name,
        topDamage: top.damage,
      },
      width,
    );
    return {
      lo: lay.cx - lay.half - 8,
      hi: lay.cx + lay.half + 8,
      top: Math.max(0, lay.top - 4),
      bottom: Math.min(height, lay.bottom + 4),
    };
  }
  if (b.phase === "timeout") {
    const top = b.result?.top;
    const lay = timeoutLayout(
      {
        clock,
        age: clock - b.endAt,
        bossTop,
        centerX,
        name: b.name,
        timedOut: b.timedOut,
        topName: top?.name ?? "",
        topDamage: top?.damage ?? 0,
      },
      width,
    );
    return {
      lo: lay.cx - lay.half - 8,
      hi: lay.cx + lay.half + 8,
      top: Math.max(0, lay.top - 4),
      bottom: Math.min(height, lay.bottom + 4),
    };
  }
  return null;
}

/** Tomatoes in flight, bossSplats, damage numbers, off-stage name rows and win bossCoins: over the fighters, under nameplates. */
export function drawBossThrows(clock: number) {
  step(clock);
  const b = boss;
  if (!b) return;
  const m = layoutOf(b);
  const bx = bodyX(b, clock);
  const cell = cellPx();
  for (const t of bossThrows) {
    if (clock < t.launchAt || t.melee) continue;
    const progress = (clock - t.launchAt) / FLIGHT_MS;
    if (progress >= 1) continue;
    if (t.startX === null || t.startY === null) {
      const p = t.onStage ? findPlayer(t.userId) : null;
      if (p) {
        t.startX = p.x;
        t.startY = FLOOR_Y() + p.y - size * (p.grow || 1);
      } else {
        t.startX = bx - (220 + frac(t.n, 3) * 200);
        t.startY = height + 40;
      }
    }
    const x = t.startX + (t.targetX - t.startX) * progress;
    const y = t.startY + (t.targetY - t.startY) * progress - Math.sin(Math.PI * progress) * size * 1.4;
    const turn = Math.floor((clock - t.launchAt) / 90) % 4;
    drawTomato(x, y, turn, cell);
  }
  if (switches.overlayFx) {
    for (const s of bossSplats) {
      const age = clock - s.born,
        t = age / 1000;
      if (age >= s.life) continue;
      ctx.save();
      ctx.globalAlpha *= 1 - age / s.life;
      ctx.fillStyle = s.color;
      ctx.fillRect(Math.round(s.x + s.vx * t) - 3, Math.round(s.y + s.vy * t + 0.5 * 900 * t * t) - 3, 6, 6);
      ctx.restore();
    }
    drawDust(clock);
  }
  if (b.phase === "active" || b.phase === "win") {
    drawEntranceThrows(b, m, bossPlaceX(m.cellW, m.scale, width), clock);
  }
  ctx.save();
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(0,0,0,.85)";
  const bar = signBar(bossPlaceX(m.cellW, m.scale, width), FLOOR_Y() - m.bodyH, width, size);
  const side = sideLayout({
    stageW: width,
    stageH: height,
    stageSize: size,
    bar,
    bx,
    bodyW: m.bodyW,
    floorY: FLOOR_Y(),
    clock,
    labels: bossLabels,
    rows: bossNameRows,
    overflow: b.overflow,
    maxLabels: BOSS_CAPS.MAX_FLOAT_LABELS,
  });
  const hideSide = compactStage(width, height)
    ? b.phase !== "active"
    : b.phase === "win" && clock - b.endAt >= WIN_THUD_MS;
  for (const l of bossLabels) {
    if (hideSide) break;
    const age = clock - l.start;
    if (age < 0 || age >= NUMBER_LIFE_MS) continue;
    const alpha = age > NUMBER_LIFE_MS - 300 ? (NUMBER_LIFE_MS - age) / 300 : 1;
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.font = side.numberFont;
    ctx.lineWidth = Math.max(3, Math.round(5 * (side.numberPx / 30)));
    ctx.textAlign = "right";
    ctx.fillStyle = l.color;
    outlined(l.text, side.numberX(l.slot), side.numberY(l.slot) - Math.round(6 * clamp01(age / 200)));
    ctx.restore();
  }
  ctx.font = side.nameFont;
  ctx.lineWidth = Math.max(3, Math.round(4 * (side.namePx / 20)));
  ctx.textAlign = "right";
  ctx.fillStyle = "#ffffff";
  for (const r of bossNameRows) {
    if (hideSide) break;
    if (clock - r.start >= NAME_ROW_LIFE_MS) continue;
    outlined(r.text, side.nameX(r.slot), side.nameY(r.slot));
  }
  if (!hideSide && b.overflow && clock - b.overflow.start < NAME_ROW_LIFE_MS) {
    outlined(`+${b.overflow.count} more`, side.nameX(MAX_NAME_ROWS), side.nameY(MAX_NAME_ROWS));
  }
  ctx.restore();
  for (const c of bossCoins) {
    const p = findPlayer(c.userId);
    if (!p) continue;
    const t = clamp01((clock - c.start) / COIN_FLIGHT_MS);
    const toX = p.x,
      toY = FLOOR_Y() + p.y - size * (p.grow || 1);
    const x = c.fromX + (toX - c.fromX) * t;
    const y = c.fromY + (toY - c.fromY) * t - Math.sin(Math.PI * t) * size * 1.4;
    ctx.save();
    ctx.translate(Math.round(x), Math.round(y));
    coin(ctx, size * 0.16, Math.cos(clock / 60));
    ctx.restore();
  }
}

export type SignView = {
  clock: number;
  bx: number;
  bossTop: number;
  hp: number;
  trailHp: number;
  maxHp: number;
  name: string;
  closesAt: number;
  fillProgress?: number;
  showTrail?: boolean;
  hitPopAge?: number | null;
};

/** The boss's name, health bar, time left and "Type !hit", as outlined game text over it. */
export function drawSign(v: SignView) {
  const pk = signPk(size);
  const bar = signBar(v.bx, v.bossTop, width, size);
  const { left, barW, barH, top: barTop, cx, nameBaseline: baseline, namePx } = bar;
  const ratio = v.maxHp > 0 ? Math.min(1, Math.max(0, v.hp / v.maxHp)) : 0;
  const snap = (r: number) => Math.min(barW, Math.round((barW * r) / 4) * 4);
  const fillProgress = clamp01(v.fillProgress ?? 1);
  const showTrail = v.showTrail ?? true;
  const hitPopAge = v.hitPopAge ?? null;
  const fillW = snap(ratio * fillProgress);
  const trailW = showTrail ? snap(Math.min(1, Math.max(0, v.trailHp / Math.max(1, v.maxHp)))) : 0;
  ctx.save();
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(0,0,0,.85)";
  ctx.fillStyle = "rgba(9,12,18,.86)";
  ctx.fillRect(left - pk(4), barTop - pk(4), barW + pk(8), barH + pk(8));
  if (showTrail && trailW > fillW) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(left + fillW, barTop, trailW - fillW, barH);
  }
  if (fillW > 0) {
    ctx.fillStyle = "#fb7185";
    ctx.fillRect(left, barTop, fillW, barH);
    ctx.fillStyle = "#fda4af";
    ctx.fillRect(left, barTop, fillW, pk(4));
  }
  ctx.fillStyle = "rgba(0,0,0,.55)";
  for (const f of [0.25, 0.5, 0.75]) {
    const markW = pk(2);
    ctx.fillRect(Math.round(left + barW * f - markW / 2), barTop, markW, barH);
  }
  ctx.strokeStyle = "rgba(255,255,255,.72)";
  ctx.lineWidth = 1;
  ctx.strokeRect(left + 0.5, barTop + 0.5, Math.max(0, barW - 1), Math.max(0, barH - 1));
  ctx.strokeStyle = "rgba(0,0,0,.85)";
  const secs = Math.max(0, Math.ceil((v.closesAt - v.clock) / 1000));
  const timeText = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  const lastTen = v.closesAt - v.clock <= 10_000;
  const timeFont = lastTen ? fontOf(800, pk(28)) : fontOf(800, namePx);
  const timeW = textWidth(ctx, timeFont, timeText);
  const maxNameW = Math.max(1, Math.min(barW - pk(64), barW - timeW - pk(8)));
  let drawNamePx = namePx;
  const nameW = textWidth(ctx, fontOf(800, drawNamePx), v.name);
  if (nameW > maxNameW) drawNamePx = Math.max(8, (drawNamePx * maxNameW) / nameW);
  ctx.font = fontOf(800, drawNamePx);
  ctx.lineWidth = pk(5);
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "left";
  outlined(v.name, left, baseline, maxNameW);
  ctx.font = timeFont;
  ctx.fillStyle = lastTen ? "#fb923c" : "#ffffff";
  ctx.textAlign = "right";
  ctx.lineWidth = pk(5);
  outlined(timeText, left + barW, baseline);
  const hitAscent = Math.ceil(pk(48) * 0.75);
  const yHit = bar.hitBelow
    ? Math.round(bar.bottom + 8 + hitAscent * 1.35 + Math.sin(v.clock / 220))
    : Math.round(v.bossTop - pk(84) + Math.sin(v.clock / 220) * 2);
  const fontType = fontOf(800, pk(26));
  const fontHit = fontOf(900, pk(48));
  ctx.textAlign = "left";
  ctx.font = fontType;
  const wType = ctx.measureText("Type ").width;
  ctx.font = fontHit;
  const wHit = ctx.measureText("!hit").width;
  const startX = Math.round(cx - (wType + wHit) / 2);
  if (hitPopAge !== null) {
    const age = Math.max(0, hitPopAge);
    const t = Math.min(1, age / POP_MS);
    const total = wType + wHit;
    const rawPop = 1 + 0.35 * (1 - t) * (1 - t) - 0.06 * Math.sin(Math.PI * t);
    const room = Math.max(1, 2 * Math.min(cx - 8, width - 8 - cx));
    const pop = Math.min(rawPop, Math.max(1, room / Math.max(1, total)));
    const alpha = Math.min(1, age / 80);
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.translate(startX + total / 2, yHit);
    ctx.scale(pop, pop);
    ctx.textAlign = "left";
    ctx.font = fontType;
    ctx.lineWidth = pk(5);
    ctx.fillStyle = "#ffffff";
    outlined("Type ", -total / 2, 0);
    ctx.font = fontHit;
    ctx.lineWidth = pk(7);
    ctx.fillStyle = "#fde047";
    outlined("!hit", -total / 2 + wType, 0);
    ctx.restore();
  } else if (fillProgress >= 1) {
    ctx.font = fontType;
    ctx.lineWidth = pk(5);
    ctx.fillStyle = "#ffffff";
    outlined("Type ", startX, yHit);
    ctx.font = fontHit;
    ctx.lineWidth = pk(7);
    ctx.fillStyle = "#fde047";
    outlined("!hit", startX + wType, yHit);
  }
  ctx.restore();
}

/** The win banner: "<name> is down" and the top hitter line, popping in and fading out. */
export function drawWinText(v: WinTextView) {
  const lay = winLayout(v, width);
  const textAge = v.age - 1160;
  const popT = Math.min(1, textAge / 220);
  const pop = 1 + 0.35 * (1 - popT) * (1 - popT) - 0.06 * Math.sin(Math.PI * popT);
  const fade = v.age > 4700 ? clamp01((5500 - v.age) / (5500 - 4700)) : 1;
  const scale = pop * lay.fit;
  ctx.save();
  ctx.globalAlpha *= Math.min(1, textAge / 80) * fade;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(0,0,0,.85)";
  ctx.translate(Math.round(lay.cx), lay.y);
  ctx.scale(scale, scale);
  const maxW = Math.max(1, (width - 32) / Math.max(0.01, scale));
  ctx.font = WIN_TITLE_FONT;
  ctx.lineWidth = 7;
  ctx.fillStyle = "#fde047";
  outlined(lay.title, 0, 0, maxW);
  ctx.font = WIN_SUB_FONT;
  ctx.lineWidth = 5;
  ctx.fillStyle = "#ffffff";
  outlined(lay.sub, 0, 36, maxW);
  ctx.restore();
}

/** The timeout banner: "<name> got away" (or "got bored") and the top hitter line when someone hit. */
export function drawTimeoutText(v: TimeoutTextView) {
  const lay = timeoutLayout(v, width);
  const fade = v.age > 3400 ? clamp01((4000 - v.age) / (4000 - 3400)) : 1;
  ctx.save();
  ctx.globalAlpha *= Math.min(1, v.age / 80) * fade;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(0,0,0,.85)";
  ctx.font = fontOf(900, 40 * lay.fit);
  ctx.lineWidth = 7 * lay.fit;
  ctx.fillStyle = "#e2e8f0";
  outlined(lay.title, Math.round(lay.cx), Math.round(lay.titleY), Math.max(1, width - 32));
  if (lay.sub) {
    ctx.font = fontOf(800, 24 * lay.fit);
    ctx.lineWidth = 5 * lay.fit;
    ctx.fillStyle = "#ffffff";
    outlined(lay.sub, Math.round(lay.cx), Math.round(lay.subY), Math.max(1, width - 32));
  }
  ctx.restore();
}
