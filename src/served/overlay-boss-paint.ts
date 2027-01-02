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
  NAME_ROW_H,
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
  numberBaseY,
} from "./overlay-boss-rules.ts";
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

const BOSS_NUMBER_FONT = "800 30px system-ui, sans-serif";
const NUMBER_ROW_H = 34;
const NUMBER_COLUMN_W = 190; // the widest batch, such as "20 hits -400"
const signPk = () => {
  const k = Math.max(0.8, Math.min(1.3, size / 60));
  return (n: number) => Math.round(n * k);
};
/** The boss's health bar over its head: drawSign, the damage numbers and the fighters' text all place by it. */
function signBar(bx: number, bossTop: number) {
  const pk = signPk();
  const barW = pk(320);
  const barH = pk(20);
  const cx = Math.max(16 + barW / 2, Math.min(width - 16 - barW / 2, bx));
  const left = Math.round(cx - barW / 2);
  const bottom = bossTop - pk(18);
  return { left, barW, barH, top: bottom - barH, bottom };
}
/** Where a damage number sits: its own column left of the boss's health bar, one row per number, never on a fighter. */
function numberSpot(slot: number) {
  const m = layoutOf(boss!); // !: only called while a boss is up
  const bar = signBar(bossPlaceX(m.cellW, m.scale, width), FLOOR_Y() - m.bodyH);
  const base = numberBaseY(bar.bottom, FLOOR_Y(), size);
  const rows = Math.max(1, Math.min(BOSS_CAPS.MAX_FLOAT_LABELS, Math.floor(base / NUMBER_ROW_H)));
  return { right: bar.left - 14, y: base - (slot % rows) * NUMBER_ROW_H };
}
/** The box fighter text stays out of: the win banner, or the sign and its number column while the boss fights. */
export function bossTextBox(clock: number): Box | null {
  const b = boss;
  if (!b || b.phase !== "active") return bossResultBox(clock);
  if (b.fresh && clock < b.enteredAt + entranceFor(b.bossId).times.mainAt) return null; // from the landing, so "OOF!" keeps one place
  const m = layoutOf(b);
  const pk = signPk();
  const bar = signBar(bossPlaceX(m.cellW, m.scale, width), FLOOR_Y() - m.bodyH);
  return {
    lo: bar.left - 14 - NUMBER_COLUMN_W,
    hi: bar.left + bar.barW + pk(8),
    top: bar.top - pk(120),
    bottom: bar.bottom + pk(6),
  };
}

/** The boss win banner's box (both lines) for the whole win phase, or null when it is not showing. */
export function bossResultBox(clock: number): Box | null {
  void clock;
  const b = boss;
  const top = b?.result?.top;
  if (!b || b.phase !== "win" || !top) return null;
  const title = `${b.name} is down`;
  const sub = `Top hitter: ${top.name}, ${Math.round(top.damage)} damage`;
  const titleW = textWidth(ctx, "900 44px system-ui, sans-serif", title);
  const subW = textWidth(ctx, "800 26px system-ui, sans-serif", sub);
  const maxW = Math.max(titleW, subW);
  const m = layoutOf(b);
  const centerX = bossPlaceX(m.cellW, m.scale, width);
  const cx = Math.max(16 + maxW / 2, Math.min(width - 16 - maxW / 2, centerX));
  const bossTop = FLOOR_Y() - m.bodyH;
  return {
    lo: cx - (maxW / 2 + 8),
    hi: cx + (maxW / 2 + 8),
    top: bossTop + 8 - 42,
    bottom: bossTop + 8 + 36 + 10,
  };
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
  for (const l of bossLabels) {
    const age = clock - l.start;
    if (age < 0 || age >= NUMBER_LIFE_MS) continue;
    const alpha = age > NUMBER_LIFE_MS - 300 ? (NUMBER_LIFE_MS - age) / 300 : 1;
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.font = BOSS_NUMBER_FONT;
    ctx.lineWidth = 5;
    ctx.textAlign = "right";
    ctx.fillStyle = l.color;
    const spot = numberSpot(l.slot);
    outlined(l.text, spot.right, spot.y - Math.round(6 * clamp01(age / 200)));
    ctx.restore();
  }
  const rightX = Math.round(bx - m.bodyW / 2 - 16);
  const baseY = Math.round(FLOOR_Y() - size - 60);
  ctx.font = "800 20px system-ui, sans-serif";
  ctx.lineWidth = 4;
  ctx.textAlign = "right";
  ctx.fillStyle = "#ffffff";
  for (const r of bossNameRows) {
    if (clock - r.start >= NAME_ROW_LIFE_MS) continue;
    outlined(r.text, rightX, baseY - r.slot * NAME_ROW_H);
  }
  if (b.overflow && clock - b.overflow.start < NAME_ROW_LIFE_MS) {
    outlined(`+${b.overflow.count} more`, rightX, baseY - MAX_NAME_ROWS * NAME_ROW_H);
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
  const pk = signPk();
  const { left, barW, barH, top: barTop } = signBar(v.bx, v.bossTop);
  const cx = left + barW / 2;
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
  const baseline = Math.round(v.bossTop - pk(48));
  ctx.strokeStyle = "rgba(0,0,0,.85)";
  const nameFont = `800 ${pk(22)}px system-ui, sans-serif`;
  ctx.font = nameFont;
  ctx.lineWidth = pk(5);
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "left";
  outlined(v.name, left, baseline, Math.max(1, barW - pk(64)));
  const secs = Math.max(0, Math.ceil((v.closesAt - v.clock) / 1000));
  const timeText = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  const lastTen = v.closesAt - v.clock <= 10_000;
  ctx.font = lastTen ? `800 ${pk(28)}px system-ui, sans-serif` : nameFont;
  ctx.fillStyle = lastTen ? "#fb923c" : "#ffffff";
  ctx.textAlign = "right";
  ctx.lineWidth = pk(5);
  outlined(timeText, left + barW, baseline);
  const yHit = Math.round(v.bossTop - pk(84) + Math.sin(v.clock / 220) * 2);
  const fontType = `800 ${pk(26)}px system-ui, sans-serif`;
  const fontHit = `900 ${pk(48)}px system-ui, sans-serif`;
  ctx.textAlign = "left";
  ctx.font = fontType;
  const wType = ctx.measureText("Type ").width;
  ctx.font = fontHit;
  const wHit = ctx.measureText("!hit").width;
  const startX = Math.round(cx - (wType + wHit) / 2);
  if (hitPopAge !== null) {
    const age = Math.max(0, hitPopAge);
    const t = Math.min(1, age / POP_MS);
    const pop = 1 + 0.35 * (1 - t) * (1 - t) - 0.06 * Math.sin(Math.PI * t);
    const alpha = Math.min(1, age / 80);
    const total = wType + wHit;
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

export type WinTextView = {
  clock: number;
  age: number;
  bossTop: number;
  centerX: number;
  name: string;
  topName: string;
  topDamage: number;
};

/** The win banner: "<name> is down" and the top hitter line, popping in and fading out. */
export function drawWinText(v: WinTextView) {
  const title = `${v.name} is down`;
  const sub = `Top hitter: ${v.topName}, ${Math.round(v.topDamage)} damage`;
  ctx.save();
  const titleFont = "900 44px system-ui, sans-serif";
  const subFont = "800 26px system-ui, sans-serif";
  ctx.font = titleFont;
  const titleW = ctx.measureText(title).width;
  ctx.font = subFont;
  const subW = ctx.measureText(sub).width;
  const maxW = Math.max(titleW, subW);
  const cx = Math.max(16 + maxW / 2, Math.min(width - 16 - maxW / 2, v.centerX));
  const textAge = v.age - 1160;
  const popT = Math.min(1, textAge / 220);
  const pop = 1 + 0.35 * (1 - popT) * (1 - popT) - 0.06 * Math.sin(Math.PI * popT);
  const fade = v.age > 4700 ? clamp01((5500 - v.age) / (5500 - 4700)) : 1;
  ctx.globalAlpha *= Math.min(1, textAge / 80) * fade;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(0,0,0,.85)";
  ctx.translate(Math.round(cx), Math.round(v.bossTop + 8));
  ctx.scale(pop, pop);
  ctx.font = titleFont;
  ctx.lineWidth = 7;
  ctx.fillStyle = "#fde047";
  outlined(title, 0, 0, Math.max(1, width - 32));
  ctx.font = subFont;
  ctx.lineWidth = 5;
  ctx.fillStyle = "#ffffff";
  outlined(sub, 0, 36, Math.max(1, width - 32));
  ctx.restore();
}

export type TimeoutTextView = {
  clock: number;
  age: number;
  bossTop: number;
  centerX: number;
  name: string;
  timedOut: boolean;
  topName: string;
  topDamage: number;
};

/** The timeout banner: "<name> got away" (or "got bored") and the top hitter line when someone hit. */
export function drawTimeoutText(v: TimeoutTextView) {
  const title = v.timedOut ? `${v.name} got away` : `${v.name} got bored`;
  const sub = v.timedOut ? `Top hitter: ${v.topName}, ${Math.round(v.topDamage)} damage` : "";
  ctx.save();
  const titleFont = "900 40px system-ui, sans-serif";
  const subFont = "800 24px system-ui, sans-serif";
  ctx.font = titleFont;
  const titleW = ctx.measureText(title).width;
  ctx.font = subFont;
  const subW = sub ? ctx.measureText(sub).width : 0;
  const maxW = Math.max(titleW, subW);
  const cx = Math.max(16 + maxW / 2, Math.min(width - 16 - maxW / 2, v.centerX));
  const fade = v.age > 3400 ? clamp01((4000 - v.age) / (4000 - 3400)) : 1;
  ctx.globalAlpha *= Math.min(1, v.age / 80) * fade;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(0,0,0,.85)";
  ctx.font = titleFont;
  ctx.lineWidth = 7;
  ctx.fillStyle = "#e2e8f0";
  outlined(title, Math.round(cx), Math.round(v.bossTop + (sub ? -116 : -40)), Math.max(1, width - 32));
  if (sub) {
    ctx.font = subFont;
    ctx.lineWidth = 5;
    ctx.fillStyle = "#ffffff";
    outlined(sub, Math.round(cx), Math.round(v.bossTop - 80), Math.max(1, width - 32));
  }
  ctx.restore();
}
