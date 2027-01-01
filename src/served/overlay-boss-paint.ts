// The chat boss's painted pieces: the pixel tomato, the sign over the boss and its two ending lines. All take plain
// values so overlay-boss.ts keeps the state and timeline.
import { outlined } from "./overlay-fx.ts";
import { FLASH_FILTER } from "./overlay-motion.ts";
import { recoloredFrame } from "./recolor-cache.ts";
import { sprites } from "./overlay-sprites.ts";
import type { Sprite } from "./overlay-sprites.ts";
import { ctx, size, switches, width } from "./overlay-stage.ts";
import type { Frame } from "./pixels.ts";
import { drawGrid } from "./pixels.ts";
import { TOMATO_COLORS, TOMATO_ROWS, clamp01 } from "./overlay-boss-rules.ts";
import {
  ENTRANCE_MS,
  SHIFT_MS,
  SHIFT_PX,
  SILENT_MS,
  TINT_MS,
  TIMEOUT_LAUGH_MS,
  TIMEOUT_WALK_MS,
  WALK_MS,
  ROAR_MS,
  WIN_FALL_MS,
  WIN_KO_MS,
  WIN_TEXT_MS,
  WIN_THUD_MS,
  WIN_TOTAL_MS,
} from "./overlay-boss-rules.ts";
import { FLOOR_Y, bodyX, boss, layoutOf, step } from "./overlay-boss.ts";
import type { Boss } from "./overlay-boss.ts";

function spriteOf(b: Boss): Sprite | undefined {
  return sprites.get(b.bossId);
}
function frameList(sprite: Sprite | undefined, name: string): Frame[] {
  const list = sprite?.animations[name];
  return list && list.length ? list : (sprite?.frames ?? []);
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
  if (b.phase === "active") {
    const elapsed = clock - b.enteredAt;
    if (b.fresh && elapsed < WALK_MS) {
      frame = walk[Math.floor((clock / 1000) * fps) % walk.length]!; // walk falls back to idle, non-empty
    } else if (b.fresh && elapsed < ENTRANCE_MS) {
      const p = clamp01((elapsed - WALK_MS) / ROAR_MS);
      frame = attack[Math.min(attack.length - 1, Math.floor(p * attack.length))]!; // attack non-empty
    }
    tinted = clock - b.tintStart < TINT_MS;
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
  return { frame, mirror, tinted, alpha, tilt, x: bx, draw };
}

/** The boss body, behind the fighters. Also advances its timeline (entrance, landings, ending). */
export function drawBossBack(clock: number) {
  step(clock);
  const b = boss;
  if (!b) return;
  const bf = bodyFrame(b, clock);
  if (!bf || !bf.draw) return;
  const sprite = spriteOf(b);
  if (!sprite?.loaded) return;
  const m = layoutOf(b);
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
  const tinted = bf.tinted ? recoloredFrame(sprite.image, bf.frame, "", FLASH_FILTER.hit) : null;
  if (tinted) ctx.drawImage(tinted, 0, 0, tinted.width, tinted.height, -m.centerX, -m.bottomY, bf.frame.w, bf.frame.h);
  else
    ctx.drawImage(
      sprite.image,
      bf.frame.x,
      bf.frame.y,
      bf.frame.w,
      bf.frame.h,
      -m.centerX,
      -m.bottomY,
      bf.frame.w,
      bf.frame.h,
    );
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

export type SignView = {
  clock: number;
  bx: number;
  bossTop: number;
  hp: number;
  trailHp: number;
  maxHp: number;
  name: string;
  closesAt: number;
};

/** The boss's name, health bar, time left and "Type !hit", as outlined game text over it. */
export function drawSign(v: SignView) {
  const k = Math.max(0.8, Math.min(1.3, size / 60));
  const pk = (n: number) => Math.round(n * k);
  const barW = pk(320),
    barH = pk(20);
  const half = barW / 2;
  const cx = Math.max(16 + half, Math.min(width - 16 - half, v.bx));
  const left = Math.round(cx - half);
  const barBottom = v.bossTop - pk(18);
  const barTop = barBottom - barH;
  const ratio = v.maxHp > 0 ? Math.min(1, Math.max(0, v.hp / v.maxHp)) : 0;
  const snap = (r: number) => Math.min(barW, Math.round((barW * r) / 4) * 4);
  const fillW = snap(ratio);
  const trailW = snap(Math.min(1, Math.max(0, v.trailHp / Math.max(1, v.maxHp))));
  ctx.save();
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(0,0,0,.85)";
  ctx.fillStyle = "rgba(9,12,18,.86)";
  ctx.fillRect(left - pk(4), barTop - pk(4), barW + pk(8), barH + pk(8));
  if (trailW > fillW) {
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
  ctx.font = fontType;
  ctx.lineWidth = pk(5);
  ctx.fillStyle = "#ffffff";
  outlined("Type ", startX, yHit);
  ctx.font = fontHit;
  ctx.lineWidth = pk(7);
  ctx.fillStyle = "#fde047";
  outlined("!hit", startX + wType, yHit);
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
