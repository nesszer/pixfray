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
  arrMs: number,
) {
  if (!switches.overlayFx) return;
  const c = cellPx();
  const p = clamp01((elapsed - arrMs) / (500 - arrMs));
  if (bossId === "golem") {
    for (let i = 0; i < 6; i++) {
      const x = cx - textW / 2 + ((i + 0.5) / 6) * textW;
      const y = baseline + pk(8) + p * pk(40) + frac(i, 1) * pk(18) + p * p * pk(20);
      ctx.fillStyle = i % 2 ? "#78716c" : "#f59e0b";
      ctx.fillRect(Math.round(x), Math.round(y), 2 * c, 2 * c);
    }
  } else if (bossId === "frost-dragon") {
    for (let i = 0; i < 8; i++) {
      const x = cx - textW / 2 + ((i + 0.5) / 8) * textW;
      const len = Math.round((3 + (i % 5)) * c * Math.min(1, p * 1.5));
      if (len <= 0) continue;
      const y = Math.round(baseline + pk(8));
      const x0 = Math.round(x - c);
      const iceLen = Math.min(2 * c, len);
      if (len > iceLen) {
        ctx.fillStyle = "#e0f2fe";
        ctx.fillRect(x0, y, 2 * c, len - iceLen);
      }
      ctx.fillStyle = "#7dd3fc";
      ctx.fillRect(x0, y + len - iceLen, 2 * c, iceLen);
    }
  } else if (bossId === "ancient-treant") {
    const y = Math.round(baseline + pk(12));
    for (let x = Math.round(cx - textW / 2); x < cx + textW / 2; x += c) {
      ctx.fillStyle = "#4d7c0f";
      ctx.fillRect(x, y, c, 2 * c);
    }
    for (let i = 0; i < 5; i++) {
      const x = cx - textW / 2 + ((i + 0.5) / 5) * textW;
      drawGrid(ctx, LEAF_ROWS, LEAF_COLORS, Math.round(x), y + 2 * c, 2 * c);
    }
  } else if (bossId === "eight-head-serpent") {
    for (let i = 0; i < 8; i++) {
      const x = cx - textW / 2 + ((i + 0.5) / 8) * textW;
      const y = baseline + pk(12) + p * pk(50) + frac(i, 2) * pk(20);
      ctx.fillStyle = "#2dd4bf";
      ctx.fillRect(Math.round(x), Math.round(y), 2 * c, 2 * c);
    }
  } else if (bossId === "bronze-giant") {
    for (let i = 0; i < 12; i++) {
      const dir = i % 2 === 0 ? -1 : 1;
      const x = cx + dir * (textW / 2 + pk(10) + p * pk(60) * (0.4 + frac(i, 3)));
      const y = baseline - pk(20) + (frac(i, 4) - 0.5) * pk(30) + p * p * pk(20);
      const size = i % 2 === 0 ? 2 * c : c;
      ctx.fillStyle = i % 3 === 0 ? "#fde047" : i % 3 === 1 ? "#fb923c" : "#ffffff";
      ctx.fillRect(Math.round(x), Math.round(y), size, size);
    }
    const cell = 2 * c;
    const puffW = 6 * cell;
    const left = Math.round(cx - textW / 2 - pk(16) - p * pk(24) - puffW);
    const right = Math.round(cx + textW / 2 + pk(16) + p * pk(24));
    const py = Math.round(baseline - pk(18));
    ctx.globalAlpha = 1 - p;
    drawGrid(ctx, PUFF_ROWS, PUFF_COLORS, left, py, cell);
    drawGrid(ctx, PUFF_ROWS, PUFF_COLORS, right, py, cell);
    ctx.globalAlpha = 1;
  }
}

export function drawBigName(input: BigNameInput) {
  const { name, bossId, accent, accentOffset, m, place, elapsed, nameAt, nameHoldEnd, signAt } = input;
  if (elapsed < nameAt || elapsed >= signAt) return;
  const k = scaleK();
  const c = cellPx();
  const pk = (n: number) => Math.round(n * k);
  const stageW = width;
  const barW = pk(320);
  const half = barW / 2;
  const barCx = Math.max(16 + half, Math.min(stageW - 16 - half, place));
  const signLeft = Math.round(barCx - half);
  const signBaseline = Math.round(m.top - pk(48));
  const signFont = pk(22);
  const maxScale = bossId === "frost-dragon" || bossId === "drop" ? 1.6 : bossId === "bronze-giant" ? 2 : 1;
  const desiredGap = pk(40);
  const baseGap = Math.max(pk(8), Math.min(desiredGap, m.top - 2 - pk(96) * 0.78 * maxScale));
  const baseY = Math.round(m.top - baseGap);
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
  const fitHeight = Math.max(8, Math.floor((baseY - 2) / (0.78 * maxScale)));
  if (bigFont > fitHeight) {
    bigFont = fitHeight;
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
      if (age < 120) {
        clip = {
          top: 0,
          bottom: Math.round(baseY) + Math.round(0.3 * bigFont),
        };
      }
      offY = (1 - t) * 1.3 * bigFont;
    } else if (bossId === "bronze-giant") {
      const s = 2 - t;
      scaleX = s;
      scaleY = s;
    }
    const drawW = textW * scaleX;
    const centerX = Math.max(16 + drawW / 2, Math.min(stageW - 16 - drawW / 2, place));
    const baseline = Math.round(baseY + offY);
    const drawHalf = (clipHalf: "upper" | "lower" | null, xOff = 0) => {
      ctx.save();
      if (clipHalf) {
        const mid = Math.round(baseY - bigFont * 0.32);
        ctx.beginPath();
        if (clipHalf === "upper") ctx.rect(0, 0, stageW, mid);
        else ctx.rect(0, mid, stageW, Math.max(1, baseline + bigFont));
        ctx.clip();
      }
      ctx.textAlign = "center";
      ctx.translate(Math.round(centerX + xOff), baseline);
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
    // The oni's red cut is drawn under the letters from the first frame of the name, so only the gaps and ends show it.
    if (bossId === "shuten-oni" && switches.overlayFx) {
      const midY = Math.round(baseY - bigFont * 0.32);
      const halfW = textW / 2 + pk(20);
      ctx.fillStyle = "#ef4444";
      ctx.fillRect(Math.round(centerX - halfW), midY, Math.round(halfW * 2), 2 * c);
    }
    if (bossId === "shuten-oni" && oniSlide !== null) {
      drawHalf("upper", oniSlide);
      drawHalf("lower", -oniSlide);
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
    // Small per-boss touch starts after the arrival and lives only from name to name+500.
    if (age >= arrMs) {
      ctx.save();
      drawTouch(bossId, age, centerX, baseline, textW, pk, arrMs);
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
  const baseline = Math.round(baseY + (signBaseline - baseY) * ease);
  const weight = ease < 0.5 ? 900 : 800;
  const lineW = Math.max(1, Math.round(pk(12) + (pk(5) - pk(12)) * ease));
  ctx.textAlign = "left";
  ctx.font = fontOf(weight, curFont);
  ctx.lineWidth = lineW;
  ctx.strokeText(name, x, baseline);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(name, x, baseline);
  ctx.restore();
}
