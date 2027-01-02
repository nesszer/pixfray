// Accessories drawn on the fighter (overlay.ts, ui.ts). Ids match server/cosmetics.ts.
import { headFor } from "./hats.ts";
import type { Head } from "./hats.ts";
import { dot } from "./pixels.ts";
import type { Frame } from "./pixels.ts";
type Ctx = CanvasRenderingContext2D;

// ---------- accessories ----------
// Drawn in the sprite's own box, facing right; callers mirror for left. The cape and wings are behind the body (layer
// "back", BACK), the rest in front. Placement follows the head found by hats.ts: x0 and hw are its left edge and width.
type Wear = { x0: number; hw: number; cx: number; eyeY: number; neckY: number; line: number; bottom: number };
type Sway = { t: number; moving: boolean; swing?: number | undefined };
type Wearing = { headHint?: Head | null | undefined; layer?: string } & Partial<Sway>;
function specs(ctx: Ctx, { x0, hw, cx, eyeY, line }: Wear, shades: boolean) {
  const r = hw * 0.13,
    a = cx + hw * 0.02,
    b = cx + hw * 0.32;
  ctx.strokeStyle = "#111318";
  ctx.lineWidth = line;
  ctx.beginPath();
  ctx.moveTo(a - r, eyeY);
  ctx.lineTo(x0 + hw * 0.05, eyeY - r * 0.3);
  ctx.stroke(); // the arm to the ear
  ctx.beginPath();
  ctx.moveTo(a + r, eyeY);
  ctx.lineTo(b - r, eyeY);
  ctx.stroke(); // the bridge
  for (const ex of [a, b]) {
    if (shades) {
      ctx.fillStyle = "#0b0c10";
      ctx.beginPath();
      ctx.roundRect(ex - r * 1.15, eyeY - r * 0.8, r * 2.3, r * 1.6, r * 0.5);
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,.55)";
      ctx.lineWidth = line * 0.6;
      ctx.beginPath();
      ctx.moveTo(ex - r * 0.6, eyeY - r * 0.35);
      ctx.lineTo(ex - r * 0.1, eyeY - r * 0.35);
      ctx.stroke();
      ctx.strokeStyle = "#111318";
      ctx.lineWidth = line;
    } else {
      ctx.fillStyle = "rgba(190,225,255,.35)";
      dot(ctx, ex, eyeY, r);
      ctx.stroke();
    }
  }
}
const ACCESSORIES: Record<string, (ctx: Ctx, w: Wear, s: Sway) => void> = {
  glasses: (ctx, w) => specs(ctx, w, false),
  shades: (ctx, w) => specs(ctx, w, true),
  monocle(ctx, { hw, cx, eyeY, line }) {
    const r = hw * 0.15,
      ex = cx + hw * 0.28;
    ctx.strokeStyle = "#d4a017";
    ctx.lineWidth = line;
    ctx.fillStyle = "rgba(190,225,255,.3)";
    dot(ctx, ex, eyeY, r);
    ctx.stroke();
    ctx.lineWidth = line * 0.6;
    ctx.beginPath();
    ctx.moveTo(ex, eyeY + r);
    ctx.quadraticCurveTo(ex - r * 0.4, eyeY + hw * 0.4, ex - r * 1.6, eyeY + hw * 0.5);
    ctx.stroke();
  },
  bowtie(ctx, { hw, cx, neckY, line }) {
    const w = hw * 0.2,
      hgt = hw * 0.15,
      bx = cx + hw * 0.08;
    ctx.fillStyle = "#d62839";
    ctx.strokeStyle = "#7f1020";
    ctx.lineWidth = line * 0.6;
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(bx, neckY);
      ctx.lineTo(bx + s * w, neckY - hgt);
      ctx.lineTo(bx + s * w, neckY + hgt);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.fillStyle = "#7f1020";
    ctx.fillRect(bx - hw * 0.045, neckY - hw * 0.05, hw * 0.09, hw * 0.1);
  },
  scarf(ctx, { hw, cx, neckY }, { t, moving, swing }) {
    const sway = swing !== undefined ? -swing * hw : Math.sin(t / 180) * hw * (moving ? 0.12 : 0.04),
      bandH = hw * 0.15;
    ctx.fillStyle = "#2f6fd6";
    ctx.beginPath();
    ctx.roundRect(cx - hw * 0.4, neckY - bandH / 2, hw * 0.8, bandH, bandH / 2);
    ctx.fill();
    // the tail blows backwards
    ctx.beginPath();
    ctx.moveTo(cx - hw * 0.3, neckY);
    ctx.lineTo(cx - hw * 0.62 + sway, neckY + hw * 0.32);
    ctx.lineTo(cx - hw * 0.44 + sway, neckY + hw * 0.36);
    ctx.lineTo(cx - hw * 0.14, neckY + bandH / 2);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#f5f7fb";
    for (const k of [-0.22, 0.02, 0.26]) ctx.fillRect(cx + hw * k, neckY - bandH / 2, hw * 0.06, bandH);
  },
  cape(ctx, { hw, cx, neckY, bottom }, { t, moving, swing }) {
    const sway = swing !== undefined ? swing * hw : Math.sin(t / 200) * hw * (moving ? 0.16 : 0.05);
    const grad = ctx.createLinearGradient(0, neckY, 0, bottom);
    grad.addColorStop(0, "#9b1c22");
    grad.addColorStop(1, "#c62a32");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(cx - hw * 0.28, neckY);
    ctx.lineTo(cx + hw * 0.12, neckY);
    ctx.quadraticCurveTo(cx + hw * 0.05, (neckY + bottom) / 2, cx - hw * 0.05 - sway * 0.4, bottom);
    ctx.lineTo(cx - hw * 0.72 - sway, bottom - hw * 0.08);
    ctx.quadraticCurveTo(cx - hw * 0.5, (neckY + bottom) / 2, cx - hw * 0.28, neckY);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#f2c94c";
    dot(ctx, cx - hw * 0.08, neckY, hw * 0.06); // the clasp
  },
  eyepatch(ctx, { x0, hw, eyeY, line }) {
    const ex = x0 + hw * 0.82,
      r = hw * 0.13;
    ctx.strokeStyle = "#111318";
    ctx.lineWidth = line * 0.8;
    ctx.beginPath();
    ctx.moveTo(x0 + hw * 0.04, eyeY - hw * 0.3);
    ctx.lineTo(ex + r * 0.9, eyeY - r * 0.9);
    ctx.stroke(); // the strap, across the forehead
    ctx.fillStyle = "#111318";
    ctx.beginPath();
    ctx.ellipse(ex, eyeY, r * 1.05, r * 0.95, 0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,.18)";
    dot(ctx, ex - r * 0.35, eyeY - r * 0.35, r * 0.25);
  },
  mustache(ctx, { hw, cx, eyeY }) {
    const mx = cx + hw * 0.18,
      my = eyeY + hw * 0.33,
      w = hw * 0.2,
      t = hw * 0.07;
    ctx.fillStyle = "#3b2414";
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(mx, my - t * 0.6);
      ctx.quadraticCurveTo(mx + s * w * 0.6, my - t * 1.3, mx + s * w, my - t * 0.2);
      ctx.quadraticCurveTo(mx + s * w * 1.25, my - t * 1.1, mx + s * w * 1.1, my - t * 1.6); // the curl
      ctx.quadraticCurveTo(mx + s * w * 1.45, my - t * 0.4, mx + s * w * 0.95, my + t * 0.45);
      ctx.quadraticCurveTo(mx + s * w * 0.45, my + t * 0.7, mx, my + t * 0.2);
      ctx.closePath();
      ctx.fill();
    }
  },
  chain(ctx, { hw, cx, neckY }) {
    const ax = cx - hw * 0.3,
      bx = cx + hw * 0.36,
      sag = hw * 0.46,
      at = (k: number) => [
        (1 - k) * (1 - k) * ax + 2 * k * (1 - k) * (cx + hw * 0.03) + k * k * bx,
        neckY + 2 * k * (1 - k) * sag,
      ];
    const n = 11;
    for (let i = 0; i <= n; i++) {
      const [px = 0, py = 0] = at(i / n);
      ctx.fillStyle = i % 2 ? "#b7791f" : "#f6c945";
      dot(ctx, px, py, hw * 0.045);
    }
    const [mx = 0, my = 0] = at(0.5),
      r = hw * 0.1;
    ctx.fillStyle = "#b7791f";
    dot(ctx, mx, my + r * 0.9, r * 1.15);
    ctx.fillStyle = "#f6c945";
    dot(ctx, mx, my + r * 0.9, r * 0.85);
    ctx.fillStyle = "#fff7d6";
    dot(ctx, mx - r * 0.3, my + r * 0.6, r * 0.25);
  },
  // Behind the body like the cape: two wings at the shoulders, beating faster while walking.
  wings(ctx, { hw, cx, neckY }, { t, moving, swing }) {
    const sx = cx - hw * 0.1,
      sy = neckY + hw * 0.2,
      span = hw * 1.2,
      beat = swing !== undefined ? swing : Math.sin(t / (moving ? 90 : 220)) * (moving ? 0.3 : 0.1);
    // the far wing first, darker, a little higher and further up
    for (const [dx, dy, tilt, fill] of [
      [hw * 0.22, -hw * 0.1, 0.3, "#d8d2bd"],
      [0, 0, 0, "#fdfcf5"],
    ] satisfies [number, number, number, string][]) {
      ctx.save();
      ctx.translate(sx + dx, sy + dy);
      ctx.rotate(beat + tilt);
      ctx.fillStyle = fill;
      ctx.strokeStyle = "#c99a2e";
      ctx.lineWidth = Math.max(1, hw * 0.03);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(-span * 0.2, -span * 0.95, -span, -span * 0.95); // the top edge, out to the tip
      ctx.quadraticCurveTo(-span * 0.95, -span * 0.6, -span * 0.82, -span * 0.52); // feather scallops back in
      ctx.quadraticCurveTo(-span * 0.85, -span * 0.25, -span * 0.62, -span * 0.25);
      ctx.quadraticCurveTo(-span * 0.62, 0, -span * 0.4, -span * 0.04);
      ctx.quadraticCurveTo(-span * 0.3, span * 0.15, 0, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath(); // the feather lines
      for (const [ex, ey] of [
        [-0.82, -0.52],
        [-0.62, -0.25],
        [-0.4, -0.04],
      ] satisfies [number, number][]) {
        ctx.moveTo(span * ex, span * ey);
        ctx.lineTo(-span * 0.12, -span * 0.3);
      }
      ctx.stroke();
      ctx.restore();
    }
  },
  headphones(ctx, { x0, hw, cx, eyeY, line }) {
    ctx.strokeStyle = "#1f2937";
    ctx.lineWidth = line * 1.5;
    ctx.beginPath();
    ctx.arc(cx, eyeY - hw * 0.05, hw * 0.5, Math.PI * 1.05, Math.PI * 1.95);
    ctx.stroke();
    ctx.fillStyle = "#111827";
    for (const ex of [x0 + hw * 0.02, x0 + hw * 0.98]) {
      ctx.beginPath();
      ctx.roundRect(ex - hw * 0.07, eyeY - hw * 0.1, hw * 0.14, hw * 0.34, hw * 0.06);
      ctx.fill();
    }
    ctx.fillStyle = "#38bdf8";
    for (const ex of [x0 + hw * 0.02, x0 + hw * 0.98])
      ctx.fillRect(ex - hw * 0.025, eyeY - hw * 0.04, hw * 0.05, hw * 0.22);
  },
  flower(ctx, { hw, cx, eyeY }) {
    const fx = cx + hw * 0.28,
      fy = eyeY - hw * 0.48;
    ctx.fillStyle = "#f9a8d4";
    for (let i = 0; i < 5; i++) {
      const a = (i * Math.PI * 2) / 5 - Math.PI / 2;
      dot(ctx, fx + Math.cos(a) * hw * 0.1, fy + Math.sin(a) * hw * 0.1, hw * 0.075);
    }
    ctx.fillStyle = "#fde047";
    dot(ctx, fx, fy, hw * 0.06);
  },
  mask(ctx, { x0, hw, cx, eyeY, line }) {
    const x = cx - hw * 0.02,
      w = hw * 0.62,
      y = eyeY + hw * 0.12,
      hgt = hw * 0.36;
    ctx.fillStyle = "#e2e8f0";
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = line * 0.6;
    ctx.beginPath();
    ctx.roundRect(x, y, w, hgt, hw * 0.1);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x, y + hgt * 0.3);
    ctx.lineTo(x0 + hw * 0.02, eyeY + hw * 0.04);
    ctx.moveTo(x, y + hgt * 0.7);
    ctx.lineTo(x0 + hw * 0.02, eyeY + hw * 0.3);
    ctx.stroke();
    ctx.fillStyle = "#cbd5e1";
    for (const k of [0.3, 0.5, 0.7]) ctx.fillRect(x + w * k, y + hgt * 0.25, Math.max(1, hw * 0.02), hgt * 0.5);
  },
  backpack(ctx, { hw, cx, neckY, bottom }) {
    const w = hw * 0.5,
      x = cx - hw * 0.82,
      y = neckY + hw * 0.08,
      hgt = Math.min(bottom - y, hw * 0.85);
    ctx.fillStyle = "#8a5a2b";
    ctx.strokeStyle = "#5c3a18";
    ctx.lineWidth = Math.max(1, hw * 0.03);
    ctx.beginPath();
    ctx.roundRect(x, y, w, hgt, hw * 0.12);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#a9713a";
    ctx.beginPath();
    ctx.roundRect(x + w * 0.08, y + hgt * 0.1, w * 0.84, hgt * 0.3, hw * 0.08);
    ctx.fill();
    ctx.fillStyle = "#f6c945";
    ctx.fillRect(x + w * 0.38, y + hgt * 0.42, w * 0.24, hgt * 0.12);
  },
  earrings(ctx, { x0, hw, eyeY }) {
    const ex = x0 + hw * 0.05,
      ey = eyeY + hw * 0.26;
    ctx.strokeStyle = "#f6c945";
    ctx.lineWidth = Math.max(1, hw * 0.045);
    ctx.beginPath();
    ctx.arc(ex, ey, hw * 0.075, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#38bdf8";
    dot(ctx, ex, ey + hw * 0.11, hw * 0.04);
  },
  jetpack(ctx, { hw, cx, neckY, bottom }, { t, moving, swing }) {
    const w = hw * 0.36,
      x = cx - hw * 0.78,
      y = neckY + hw * 0.12,
      hgt = Math.min(bottom - y - hw * 0.1, hw * 0.62);
    ctx.fillStyle = "#64748b";
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = Math.max(1, hw * 0.03);
    ctx.beginPath();
    ctx.roundRect(x, y, w, hgt, hw * 0.1);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#94a3b8";
    ctx.fillRect(x + w * 0.2, y + hgt * 0.12, w * 0.6, hgt * 0.14);
    ctx.fillStyle = "#334155";
    for (const k of [0.25, 0.75]) ctx.fillRect(x + w * k - w * 0.12, y + hgt, w * 0.24, hw * 0.12);
    if (moving || swing !== undefined) {
      const len = hw * (0.35 + 0.12 * Math.sin(t / 60));
      for (const [fill, scale] of [
        ["#fb923c", 1],
        ["#fde047", 0.55],
      ] satisfies [string, number][]) {
        ctx.fillStyle = fill;
        for (const k of [0.25, 0.75]) {
          const fx = x + w * k,
            fy = y + hgt + hw * 0.12;
          ctx.beginPath();
          ctx.moveTo(fx - w * 0.12 * scale, fy);
          ctx.lineTo(fx, fy + len * scale);
          ctx.lineTo(fx + w * 0.12 * scale, fy);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
// The accessories drawn behind the body (layer "back"); the rest are drawn in front.
const BACK = new Set(["cape", "wings", "backpack", "jetpack"]);
export function drawAccessory(
  ctx: Ctx,
  id: string,
  image: CanvasImageSource | null | undefined,
  frame: Frame | null | undefined,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  { headHint = null, layer = "front", t = 0, moving = false, swing }: Wearing = {},
) {
  const draw = ACCESSORIES[id];
  if (!draw || !image || !frame || BACK.has(id) !== (layer === "back")) return;
  const head = headFor(image, frame, headHint);
  const x0 = dx + head.left * dw,
    hw = Math.max(4, (head.right - head.left) * dw),
    top = dy + head.top * dh;
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  const wear = { x0, hw, cx: x0 + hw / 2, eyeY: top + hw * 0.46, line: Math.max(1.5, hw * 0.055) };
  draw(
    ctx,
    { ...wear, neckY: Math.min(dy + dh * 0.72, top + hw * 0.95), bottom: dy + dh * 0.93 },
    { t, moving, swing },
  );
  ctx.restore();
}

export const ACCESSORY_IDS = Object.keys(ACCESSORIES);
