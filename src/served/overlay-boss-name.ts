// The chat boss's big name: one hold, one slide into the sign, and per-boss arrival, accent edge and small touch.
import { ctx, switches, width } from "./overlay-stage.ts";
import { drawGrid } from "./pixels.ts";
import { clamp01, frac } from "./overlay-boss-rules.ts";
import { LEAF_COLORS, LEAF_ROWS, PUFF_COLORS, PUFF_ROWS, cellPx, scaleK } from "./overlay-boss-props.ts";
import type { BossMetrics } from "./overlay-boss-props.ts";

export type BigNameInput = {
  name: string;
  bossId: string;
  accent: string;
  accentOffset: number;
  m: BossMetrics;
  place: number;
  elapsed: number;
  nameAt: number;
  nameHoldEnd: number;
  signAt: number;
};

const fontOf = (weight: number, px: number) => `${weight} ${px}px system-ui, sans-serif`;

function drawTouch(
  bossId: string,
  elapsed: number,
  cx: number,
  baseline: number,
  textW: number,
  pk: (n: number) => number,
) {
  if (!switches.overlayFx) return;
  const c = cellPx();
  const p = clamp01(elapsed / 500);
  if (bossId === "golem") {
    for (let i = 0; i < 6; i++) {
      const x = cx - textW / 2 + ((i + 0.5) / 6) * textW;
      const y = baseline + pk(8) + p * pk(40) + frac(i, 1) * pk(18) + p * p * pk(20);
      ctx.fillStyle = i % 2 ? "#78716c" : "#f59e0b";
      ctx.fillRect(Math.round(x), Math.round(y), c, c);
    }
  } else if (bossId === "frost-dragon") {
    for (let i = 0; i < 8; i++) {
      const x = cx - textW / 2 + ((i + 0.5) / 8) * textW;
      const len = Math.round((2 + (i % 4)) * c * Math.min(1, p * 1.5));
      if (len <= 0) continue;
      ctx.fillStyle = "#e0f2fe";
      ctx.fillRect(Math.round(x - c / 2), Math.round(baseline + c), c, len);
      ctx.fillStyle = "#7dd3fc";
      ctx.fillRect(Math.round(x - c / 2), Math.round(baseline + c + len - c), c, c);
    }
  } else if (bossId === "ancient-treant") {
    const y = Math.round(baseline + c);
    for (let x = Math.round(cx - textW / 2); x < cx + textW / 2; x += c) {
      ctx.fillStyle = "#4d7c0f";
      ctx.fillRect(x, y, c, c);
    }
    for (let i = 0; i < 5; i++) {
      const x = cx - textW / 2 + ((i + 0.5) / 5) * textW;
      drawGrid(ctx, LEAF_ROWS_SAFE, LEAF_COLORS, Math.round(x), y - c, c);
    }
  } else if (bossId === "shuten-oni") {
    const midY = Math.round(baseline - pk(96) * 0.32);
    const halfW = textW / 2 + pk(20);
    ctx.fillStyle = "#ef4444";
    ctx.fillRect(Math.round(cx - halfW), midY, Math.round(halfW * 2), c);
  } else if (bossId === "eight-head-serpent") {
    for (let i = 0; i < 8; i++) {
      const x = cx - textW / 2 + ((i + 0.5) / 8) * textW;
      const y = baseline + c + p * pk(50) + frac(i, 2) * pk(20);
      ctx.fillStyle = "#2dd4bf";
      ctx.fillRect(Math.round(x), Math.round(y), c, c);
    }
  } else if (bossId === "bronze-giant") {
    for (let i = 0; i < 12; i++) {
      const dir = i % 2 === 0 ? -1 : 1;
      const x = cx + dir * (textW / 2 + pk(10) + p * pk(60) * (0.4 + frac(i, 3)));
      const y = baseline - pk(20) + (frac(i, 4) - 0.5) * pk(30) + p * p * pk(20);
      ctx.fillStyle = i % 3 === 0 ? "#fde047" : i % 3 === 1 ? "#fb923c" : "#ffffff";
      ctx.fillRect(Math.round(x), Math.round(y), c, c);
    }
    const cell = c;
    drawGrid(ctx, PUFF_ROWS, PUFF_COLORS, Math.round(cx - textW / 2 - pk(24)), Math.round(baseline - pk(18)), cell);
    drawGrid(ctx, PUFF_ROWS, PUFF_COLORS, Math.round(cx + textW / 2 + pk(18)), Math.round(baseline - pk(18)), cell);
  }
}
const LEAF_ROWS_SAFE = LEAF_ROWS;

export function drawBigName(input: BigNameInput) {
  const { name, bossId, accent, accentOffset, m, place, elapsed, nameAt, nameHoldEnd, signAt } = input;
  if (elapsed < nameAt || elapsed >= signAt) return;
  const k = scaleK();
  const pk = (n: number) => Math.round(n * k);
  const stageW = width;
  const barW = pk(320);
  const half = barW / 2;
  const barCx = Math.max(16 + half, Math.min(stageW - 16 - half, place));
  const signLeft = Math.round(barCx - half);
  const signBaseline = Math.round(m.top - pk(48));
  const signFont = pk(22);
  let bigFont = pk(96);
  ctx.save();
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(0,0,0,.85)";
  ctx.font = fontOf(900, bigFont);
  while (bigFont > 8 && ctx.measureText(name).width > stageW * 0.5) {
    bigFont--;
    ctx.font = fontOf(900, bigFont);
  }
  const textW = ctx.measureText(name).width;
  if (elapsed < nameHoldEnd) {
    const age = elapsed - nameAt;
    const arrMs = bossId === "bronze-giant" ? 90 : 120;
    const t = clamp01(age / arrMs);
    let scaleX = 1;
    let scaleY = 1;
    let offY = 0;
    let clip: { top: number; bottom: number } | null = null;
    let oniSlide: number | null = null;
    if (bossId === "golem") {
      if (age < 80) offY = -120 * k * (1 - (age / 80) * (age / 80));
      else offY = -8 * k * Math.sin(Math.PI * clamp01((age - 80) / 40));
    } else if (bossId === "frost-dragon" || bossId === "drop") {
      const s = 1.6 - 0.6 * t;
      scaleX = s;
      scaleY = s;
    } else if (bossId === "ancient-treant") {
      scaleY = Math.max(0.001, t);
    } else if (bossId === "shuten-oni") {
      oniSlide = (1 - t) * 60 * k;
    } else if (bossId === "eight-head-serpent") {
      clip = { top: 0, bottom: Math.round(m.top - pk(40)) };
      offY = (1 - t) * bigFont;
    } else if (bossId === "bronze-giant") {
      const s = 2 - t;
      scaleX = s;
      scaleY = s;
    }
    const drawW = textW * scaleX;
    const centerX = Math.max(16 + drawW / 2, Math.min(stageW - 16 - drawW / 2, place));
    const baseline = Math.round(m.top - pk(40) + offY);
    const drawHalf = (clipHalf: "upper" | "lower" | null) => {
      ctx.save();
      if (clipHalf) {
        const mid = Math.round(m.top - pk(40) - bigFont * 0.32);
        ctx.beginPath();
        if (clipHalf === "upper") ctx.rect(0, 0, stageW, mid);
        else ctx.rect(0, mid, stageW, Math.max(1, baseline + bigFont));
        ctx.clip();
      }
      ctx.textAlign = "center";
      ctx.translate(Math.round(centerX), baseline);
      if (scaleX !== 1 || scaleY !== 1) ctx.scale(scaleX, scaleY);
      ctx.font = fontOf(900, bigFont);
      ctx.lineWidth = Math.max(1, pk(12));
      ctx.strokeText(name, 0, 0);
      ctx.fillStyle = accent;
      ctx.fillText(name, 0, pk(accentOffset));
      ctx.fillStyle = "#ffffff";
      ctx.fillText(name, 0, 0);
      ctx.restore();
    };
    if (bossId === "shuten-oni" && oniSlide !== null) {
      ctx.save();
      const mid = Math.round(m.top - pk(40) - bigFont * 0.32);
      ctx.beginPath();
      ctx.rect(0, 0, stageW, mid);
      ctx.clip();
      ctx.textAlign = "center";
      ctx.translate(Math.round(centerX + oniSlide), baseline);
      ctx.font = fontOf(900, bigFont);
      ctx.lineWidth = Math.max(1, pk(12));
      ctx.strokeText(name, 0, 0);
      ctx.fillStyle = accent;
      ctx.fillText(name, 0, pk(accentOffset));
      ctx.fillStyle = "#ffffff";
      ctx.fillText(name, 0, 0);
      ctx.restore();
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, mid, stageW, Math.max(1, baseline + bigFont));
      ctx.clip();
      ctx.textAlign = "center";
      ctx.translate(Math.round(centerX - oniSlide), baseline);
      ctx.font = fontOf(900, bigFont);
      ctx.lineWidth = Math.max(1, pk(12));
      ctx.strokeText(name, 0, 0);
      ctx.fillStyle = accent;
      ctx.fillText(name, 0, pk(accentOffset));
      ctx.fillStyle = "#ffffff";
      ctx.fillText(name, 0, 0);
      ctx.restore();
    } else if (clip) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, clip.top, stageW, clip.bottom - clip.top);
      ctx.clip();
      drawHalf(null);
      ctx.restore();
    } else {
      drawHalf(null);
    }
    // Small per-boss touch lives only from name to name+500.
    if (elapsed < nameHoldEnd) {
      ctx.save();
      drawTouch(bossId, age, centerX, baseline, textW, pk);
      ctx.restore();
    }
    return;
  }
  const t = clamp01((elapsed - nameHoldEnd) / (signAt - nameHoldEnd));
  const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  const curFont = Math.max(8, Math.round(bigFont + (signFont - bigFont) * ease));
  const bigCenter = Math.max(16 + textW / 2, Math.min(stageW - 16 - textW / 2, place));
  const startLeft = bigCenter - textW / 2;
  const x = Math.round(startLeft + (signLeft - startLeft) * ease);
  const baseline = Math.round(m.top - pk(40) + (signBaseline - (m.top - pk(40))) * ease);
  const weight = ease < 0.5 ? 900 : 800;
  const lineW = Math.max(1, Math.round(pk(12) + (pk(5) - pk(12)) * ease));
  ctx.textAlign = "left";
  ctx.font = fontOf(weight, curFont);
  ctx.lineWidth = lineW;
  ctx.strokeText(name, x, baseline);
  ctx.fillStyle = accent;
  ctx.fillText(name, x, baseline + Math.round(pk(accentOffset) * (1 - ease) + pk(5) * ease));
  ctx.fillStyle = "#ffffff";
  ctx.fillText(name, x, baseline);
  ctx.restore();
}
