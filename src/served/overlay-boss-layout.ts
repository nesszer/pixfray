// The chat boss overlay's text layout: where the sign, damage numbers, off-stage hit rows and ending banners sit at
// any OBS source size. Full-size stages keep the original columns; short or narrow stages reflow to stay on screen.
import { ctx } from "./overlay-stage.ts";
import { textWidth } from "./overlay-frame.ts";
import { NAME_ROW_H, NAME_ROW_LIFE_MS, NUMBER_LIFE_MS, numberBaseY } from "./overlay-boss-rules.ts";

export const BOSS_NUMBER_FONT = "800 30px system-ui, sans-serif";
export const NUMBER_ROW_H = 34;
export const NUMBER_COLUMN_W = 190; // the widest batch, such as "20 hits -400"
export const NAME_ROW_FONT = "800 20px system-ui, sans-serif";
const COMPACT_MAX_H = 700;
const COMPACT_MAX_W = 900;
export const compactStage = (stageW: number, stageH: number) => stageH < COMPACT_MAX_H || stageW < COMPACT_MAX_W;
export const signPk = (stageSize: number) => {
  const k = Math.max(0.8, Math.min(1.3, stageSize / 60));
  return (n: number) => Math.round(n * k);
};
const pxStr = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
export const fontOf = (weight: number, px: number) => `${weight} ${pxStr(px)}px system-ui, sans-serif`;

export type SignBar = {
  left: number;
  barW: number;
  barH: number;
  top: number;
  bottom: number;
  cx: number;
  nameBaseline: number;
  namePx: number;
  hitBelow: boolean;
};
/** The boss's health bar over its head: drawSign, the damage numbers and the fighters' text all place by it. */
export function signBar(bx: number, bossTop: number, stageW: number, stageSize: number): SignBar {
  const pk = signPk(stageSize);
  // Narrow stages leave a gutter left of the bar for damage numbers and off-stage hit names.
  const sideReserve = stageW < 600 ? Math.max(120, Math.round(stageW * 0.47)) : 0;
  const barW = Math.max(120, Math.min(pk(320), stageW - 32 - sideReserve));
  const barH = pk(20);
  const cx = Math.max(16 + barW / 2, Math.min(stageW - 16 - barW / 2, bx));
  const left = Math.round(cx - barW / 2);
  const namePx = pk(22);
  const nameBaseline0 = Math.round(bossTop - pk(48));
  const minBaseline = Math.ceil(namePx * 0.75) + 10;
  const shift = Math.max(0, minBaseline - nameBaseline0);
  const nameBaseline = nameBaseline0 + shift;
  const bottom = Math.round(bossTop - pk(18) + shift);
  const top = bottom - barH;
  const hitBase = Math.round(bossTop - pk(84));
  const hitAscent = Math.ceil(pk(48) * 0.75);
  const hitBelow = hitBase - hitAscent < 2;
  return { left, barW, barH, top, bottom, cx, nameBaseline, namePx, hitBelow };
}

export type SideLayout = {
  numberFont: string;
  numberPx: number;
  numberRowH: number;
  numberX: (slot: number) => number;
  numberY: (slot: number) => number;
  nameFont: string;
  namePx: number;
  nameRowH: number;
  nameX: (slot: number) => number;
  nameY: (slot: number) => number;
  bottom: number;
};
type SideInput = {
  stageW: number;
  stageH: number;
  stageSize: number;
  bar: SignBar;
  bx: number;
  bodyW: number;
  floorY: number;
  clock: number;
  labels: readonly { text: string; start: number }[];
  rows: readonly { text: string; start: number }[];
  overflow: { count: number; start: number } | null;
  maxLabels: number;
};
/** Where damage numbers and off-stage hit rows sit: the original side columns at full size, a packed top-left
 * grid on short or narrow stages so every line stays on screen and clear of the sign. */
export function sideLayout(input: SideInput): SideLayout {
  const { stageW, stageH, stageSize, bar, bx, bodyW, floorY, clock, labels, rows, overflow, maxLabels } = input;
  const rightEdge = bar.left - 14;
  if (!compactStage(stageW, stageH)) {
    const base = numberBaseY(bar.bottom, floorY, stageSize);
    const count = Math.max(1, Math.min(maxLabels, Math.floor(base / NUMBER_ROW_H)));
    const rightX = Math.round(bx - bodyW / 2 - 16);
    const baseY = Math.round(floorY - stageSize - 60);
    return {
      numberFont: BOSS_NUMBER_FONT,
      numberPx: 30,
      numberRowH: NUMBER_ROW_H,
      numberX: () => rightEdge,
      numberY: (slot) => base - (slot % count) * NUMBER_ROW_H,
      nameFont: NAME_ROW_FONT,
      namePx: 20,
      nameRowH: NAME_ROW_H,
      nameX: () => rightX,
      nameY: (slot) => baseY - slot * NAME_ROW_H,
      bottom: bar.bottom,
    };
  }
  const activeLabels = labels.filter((l) => {
    const age = clock - l.start;
    return age >= 0 && age < NUMBER_LIFE_MS;
  });
  const activeRows = rows.filter((r) => clock - r.start < NAME_ROW_LIFE_MS);
  ctx.font = BOSS_NUMBER_FONT;
  let maxNumW = 133;
  for (const l of activeLabels) maxNumW = Math.max(maxNumW, ctx.measureText(l.text).width);
  ctx.font = NAME_ROW_FONT;
  let maxNameW = 150;
  for (const r of activeRows) maxNameW = Math.max(maxNameW, ctx.measureText(r.text).width);
  if (overflow && clock - overflow.start < NAME_ROW_LIFE_MS)
    maxNameW = Math.max(maxNameW, ctx.measureText(`+${overflow.count} more`).width);
  const TOP = 16;
  const BOTTOM_RESERVE = 34;
  const gw = Math.max(20, rightEdge - 4);
  const gap = 8;
  const availH = Math.max(40, stageH - TOP - BOTTOM_RESERVE);
  const numH = 200;
  const nameH = 164;
  const twoH = Math.min(availH / numH, availH / nameH);
  const twoW = (gw - gap) / Math.max(1, maxNumW + maxNameW);
  const twoS = Math.min(1, twoH, twoW);
  const oneH = availH / (numH + nameH);
  const oneW = gw / Math.max(1, maxNumW, maxNameW);
  const oneS = Math.min(1, oneH, oneW);
  const two = twoS > oneS;
  const s = Math.max(0.2, two ? twoS : oneS);
  const numberPx = 30 * s;
  const numberRowH = 34 * s;
  const namePx = 20 * s;
  const nameRowH = 24 * s;
  const numberFont = fontOf(800, numberPx);
  const nameFont = fontOf(800, namePx);
  const numTop = TOP + numberPx * 0.75;
  if (two) {
    const nameRight = rightEdge - maxNumW * s - gap;
    const nameTop = TOP + namePx * 0.75;
    return {
      numberFont,
      numberPx,
      numberRowH,
      numberX: () => rightEdge,
      numberY: (slot) => numTop + slot * numberRowH,
      nameFont,
      namePx,
      nameRowH,
      nameX: () => nameRight,
      nameY: (slot) => nameTop + slot * nameRowH,
      bottom: TOP + Math.max(numH, nameH) * s,
    };
  }
  const nameTop = TOP + numH * s + namePx * 0.75;
  return {
    numberFont,
    numberPx,
    numberRowH,
    numberX: () => rightEdge,
    numberY: (slot) => numTop + slot * numberRowH,
    nameFont,
    namePx,
    nameRowH,
    nameX: () => rightEdge,
    nameY: (slot) => nameTop + slot * nameRowH,
    bottom: TOP + (numH + nameH) * s,
  };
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
export const WIN_TITLE_FONT = "900 44px system-ui, sans-serif";
export const WIN_SUB_FONT = "800 26px system-ui, sans-serif";
export const TIMEOUT_TITLE_FONT = "900 40px system-ui, sans-serif";
export const TIMEOUT_SUB_FONT = "800 24px system-ui, sans-serif";
export type WinLayout = {
  title: string;
  sub: string;
  fit: number;
  cx: number;
  half: number;
  y: number;
  top: number;
  bottom: number;
};
export function winLayout(v: WinTextView, stageW: number): WinLayout {
  const title = `${v.name} is down`;
  const sub = `Top hitter: ${v.topName}, ${Math.round(v.topDamage)} damage`;
  const titleW = textWidth(ctx, WIN_TITLE_FONT, title);
  const subW = textWidth(ctx, WIN_SUB_FONT, sub);
  const maxW = Math.max(titleW, subW, 1);
  const avail = Math.max(1, stageW - 32);
  const fit = Math.min(1, avail / (maxW * 1.35));
  const half = (maxW * fit * 1.35) / 2;
  const cx = Math.max(16 + half, Math.min(stageW - 16 - half, v.centerX));
  const y = Math.round(v.bossTop + 8);
  return {
    title,
    sub,
    fit,
    cx,
    half,
    y,
    top: y - 44 * fit * 1.35 * 0.78,
    bottom: y + (36 + 26 * 0.25) * fit * 1.35,
  };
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
export type TimeoutLayout = {
  title: string;
  sub: string;
  fit: number;
  cx: number;
  half: number;
  titleY: number;
  subY: number;
  top: number;
  bottom: number;
};
export function timeoutLayout(v: TimeoutTextView, stageW: number): TimeoutLayout {
  const title = v.timedOut ? `${v.name} got away` : `${v.name} got bored`;
  const sub = v.timedOut ? `Top hitter: ${v.topName}, ${Math.round(v.topDamage)} damage` : "";
  const titleW = textWidth(ctx, TIMEOUT_TITLE_FONT, title);
  const subW = sub ? textWidth(ctx, TIMEOUT_SUB_FONT, sub) : 0;
  const maxW = Math.max(titleW, subW, 1);
  const avail = Math.max(1, stageW - 32);
  const fit = Math.min(1, avail / maxW);
  const half = (maxW * fit) / 2;
  const cx = Math.max(16 + half, Math.min(stageW - 16 - half, v.centerX));
  const titleBase = v.bossTop - (sub ? 116 : 40);
  const minBase = 4 + 40 * fit * 0.78;
  const titleY = Math.max(minBase, titleBase);
  const subY = titleY + 36 * fit;
  return {
    title,
    sub,
    fit,
    cx,
    half,
    titleY,
    subY,
    top: titleY - 40 * fit * 0.78,
    bottom: sub ? subY + 24 * fit * 0.25 : titleY + 40 * fit * 0.25,
  };
}
