// Win effects drawn over the winner (overlay.ts, ui.ts). Ids match server/cosmetics.ts.
import { dot } from "./pixels.ts";
import { coin, CONFETTI, rnd, star } from "./cosmetics-trails.ts";
type Ctx = CanvasRenderingContext2D;

// ---------- win effects ----------
// Played over the winner for WIN_EFFECT_MS after a duel: a pure function of the time (k = 0..1) and a seed, so the
// overlay and the preview match and a test frame repeats.
export const WIN_EFFECT_MS = 3000;
// sec: seconds since the win; fade: 1, falling to 0 over the last fifth.
type Win = { x: number; groundY: number; size: number; k: number; seed: number; sec: number; fade: number };
const WIN_EFFECTS: Record<string, (ctx: Ctx, w: Win) => void> = {
  confetti(ctx, { x, groundY, size, seed, sec, fade }) {
    const oy = groundY - size * 1.05,
      g = size * 2.2;
    for (let i = 0; i < 46; i++) {
      const vx = (rnd(seed, i) - 0.5) * size * 2.6,
        vy = -(size * 1.3 + rnd(seed, i + 50) * size * 1.6);
      const t = Math.min(sec, 2.6),
        drag = 1 - Math.min(0.6, t * 0.25);
      const px = x + vx * t * drag + Math.sin(sec * 5 + i) * size * 0.05;
      const py = oy + vy * t * drag + ((g * t * t) / 2) * 0.55;
      if (py > groundY + size * 0.05) continue;
      ctx.globalAlpha = fade;
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(sec * (3 + rnd(seed, i + 9) * 6) + i);
      ctx.scale(1, Math.cos(sec * 8 + i));
      ctx.fillStyle = CONFETTI[i % CONFETTI.length]!; // the index wraps inside the list
      ctx.fillRect(-size * 0.035, -size * 0.02, size * 0.07, size * 0.04);
      ctx.restore();
    }
  },
  fireworks(ctx, { x, groundY, size, k, seed, fade }) {
    const colors = ["#fde047", "#f472b6", "#60a5fa"];
    for (let b = 0; b < 3; b++) {
      const local = (k - b * 0.22) / 0.6;
      if (local < 0 || local > 1) continue;
      const bx = x + (b - 1) * size * 0.85,
        by = groundY - size * (1.75 + (b % 2) * 0.35);
      if (local < 0.2) {
        // the rocket going up
        ctx.fillStyle = "#fff7d6";
        ctx.globalAlpha = 1;
        ctx.fillRect(bx - 1.5, groundY - size * 0.6 + (by - groundY + size * 0.6) * (local / 0.2), 3, size * 0.12);
        continue;
      }
      const q = (local - 0.2) / 0.8,
        radius = size * 0.7 * (1 - Math.pow(1 - q, 3));
      ctx.globalAlpha = Math.max(0, 1 - q) * fade;
      ctx.fillStyle = colors[b]!; // b < 3, the length of colors
      for (let i = 0; i < 22; i++) {
        const a = (i / 22) * Math.PI * 2 + rnd(seed, b * 30 + i) * 0.2,
          d = radius * (0.85 + rnd(seed, b * 60 + i) * 0.15);
        const r = Math.max(1.5, size * 0.03 * (1 - q * 0.5));
        dot(ctx, bx + Math.cos(a) * d, by + Math.sin(a) * d + q * q * size * 0.25, r);
      }
    }
  },
  banner(ctx, { x, groundY, size, k, sec, fade }) {
    const unroll = Math.min(1, k / 0.15),
      w = size * 1.8 * unroll,
      hgt = size * 0.34,
      cy = groundY - size * 1.5,
      tail = hgt * 0.7;
    ctx.globalAlpha = fade;
    ctx.fillStyle = "#b45309";
    for (const s of [-1, 1]) {
      // the notched ends behind
      const ex = x + s * (w / 2 + tail * 0.2);
      ctx.beginPath();
      ctx.moveTo(ex - s * tail, cy - hgt * 0.3);
      ctx.lineTo(ex + s * tail * 0.6, cy - hgt * 0.3);
      ctx.lineTo(ex + s * tail * 0.15, cy + hgt * 0.15);
      ctx.lineTo(ex + s * tail * 0.6, cy + hgt * 0.6);
      ctx.lineTo(ex - s * tail, cy + hgt * 0.6);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = "#f59e0b";
    ctx.fillRect(x - w / 2, cy - hgt / 2, w, hgt);
    ctx.fillStyle = "#fcd34d";
    ctx.fillRect(x - w / 2, cy - hgt / 2, w, hgt * 0.14);
    if (unroll < 1) return;
    ctx.fillStyle = "#3b1d04";
    ctx.font = `800 ${Math.round(hgt * 0.62)}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("VICTORY", x, cy + hgt * 0.04, w * 0.9);
    for (let i = 0; i < 6; i++) {
      // glints around it
      const a = sec * 2 + i * 1.05;
      ctx.save();
      ctx.translate(x + Math.cos(a) * w * 0.62, cy + Math.sin(a) * hgt * 1.4);
      ctx.globalAlpha = fade * (0.5 + 0.5 * Math.sin(sec * 9 + i));
      star(ctx, 4, size * 0.05, 0.3, "#fff7d6");
      ctx.restore();
    }
  },
  balloons(ctx, { x, groundY, size, seed, sec, fade }) {
    for (let i = 0; i < 8; i++) {
      const t = sec - i * 0.1;
      if (t <= 0) continue;
      const r = size * (0.1 + rnd(seed, i + 20) * 0.03),
        bx = x + (rnd(seed, i) - 0.5) * size * 1.7 + Math.sin(sec * 2.2 + i) * size * 0.05,
        by = groundY - size * 0.45 - t * size * (0.55 + rnd(seed, i + 40) * 0.35);
      ctx.globalAlpha = fade;
      ctx.strokeStyle = "rgba(230,230,235,.8)";
      ctx.lineWidth = Math.max(1, size * 0.008);
      ctx.beginPath();
      ctx.moveTo(bx, by + r * 1.2);
      ctx.quadraticCurveTo(bx + Math.sin(sec * 4 + i) * r * 0.6, by + r * 2, bx, by + r * 2.9);
      ctx.stroke(); // the string
      ctx.fillStyle = CONFETTI[i % CONFETTI.length]!; // the index wraps inside the list
      ctx.beginPath();
      ctx.ellipse(bx, by, r, r * 1.2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(bx - r * 0.2, by + r * 1.3);
      ctx.lineTo(bx + r * 0.2, by + r * 1.3);
      ctx.lineTo(bx, by + r * 1.1);
      ctx.fill(); // the knot
      ctx.fillStyle = "rgba(255,255,255,.45)";
      ctx.beginPath();
      ctx.ellipse(bx - r * 0.38, by - r * 0.45, r * 0.18, r * 0.32, 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
  },
  // Two strikes beside the winner, each a jagged bolt with a glow, then sparks where it hit.
  lightning(ctx, { x, groundY, size, k, seed, fade }) {
    for (const [s, at] of [
      [0, 0.06],
      [1, 0.3],
    ] satisfies [number, number][]) {
      const local = (k - at) / 0.12;
      if (local < 0) continue;
      const bx = x + (s ? -1 : 1) * size * 0.55,
        top = groundY - size * 2.3;
      if (local <= 1) {
        const flicker = local < 0.5 || Math.sin(local * 40) > 0 ? 1 : 0.35;
        const glow = ctx.createRadialGradient(bx, groundY - size * 0.4, 0, bx, groundY - size * 0.4, size * 1.1);
        glow.addColorStop(0, `rgba(255,250,200,${0.45 * (1 - local) * fade})`);
        glow.addColorStop(1, "rgba(255,250,200,0)");
        ctx.globalAlpha = 1;
        ctx.fillStyle = glow;
        ctx.fillRect(bx - size * 1.1, groundY - size * 1.5, size * 2.2, size * 1.6);
        const pts: [number, number][] = [];
        for (let i = 0; i <= 7; i++)
          pts.push([
            bx + (i && i < 7 ? (rnd(seed, s * 20 + i) - 0.5) * size * 0.4 : 0),
            top + ((groundY - top) * i) / 7,
          ]);
        for (const [color, width] of [
          ["rgba(253,224,71,.55)", size * 0.07],
          ["#fffbe6", size * 0.025],
        ] satisfies [string, number][]) {
          ctx.globalAlpha = flicker * fade;
          ctx.strokeStyle = color;
          ctx.lineWidth = Math.max(1.5, width);
          ctx.beginPath();
          for (const [px, py] of pts) ctx.lineTo(px, py);
          ctx.stroke();
        }
      }
      // sparks fly out from where it hit
      const q = Math.min(1, (k - at) / 0.35);
      if (q >= 1) continue;
      ctx.globalAlpha = (1 - q) * fade;
      ctx.fillStyle = "#fde047";
      for (let i = 0; i < 10; i++) {
        const a = Math.PI + (i / 9) * Math.PI,
          d = size * 0.45 * q;
        dot(
          ctx,
          bx + Math.cos(a) * d,
          groundY + Math.sin(a) * d * 0.7 + q * q * size * 0.3,
          Math.max(1.2, size * 0.02),
        );
      }
    }
  },
  // Coins rain down around the winner, bounce once and settle.
  coinshower(ctx, { x, groundY, size, seed, sec, fade }) {
    const g = size * 6;
    for (let i = 0; i < 34; i++) {
      const t = sec - rnd(seed, i + 70) * 1.1;
      if (t <= 0) continue;
      const cx = x + (rnd(seed, i) - 0.5) * size * 2.2,
        y0 = groundY - size * (1.6 + rnd(seed, i + 35) * 0.9),
        rest = groundY - size * 0.05,
        hit = Math.sqrt((2 * (rest - y0)) / g); // when it reaches the ground
      let y = y0 + (g * t * t) / 2;
      if (t > hit) {
        const b = t - hit,
          up = g * hit * 0.3; // a third of the speed on the bounce
        y = Math.min(rest, rest - up * b + (g * b * b) / 2);
      }
      ctx.globalAlpha = fade;
      ctx.save();
      ctx.translate(cx, y);
      coin(ctx, size * 0.055, y >= rest ? 1 : Math.cos(sec * 9 + i));
      ctx.restore();
    }
  },
  // A chest pops up beside the winner, its lid flies open and gold and gems spill out.
  chest(ctx, { x, groundY, size, k, seed, sec, fade }) {
    const pop = Math.min(1, k / 0.07),
      w = size * 0.5 * pop,
      hgt = size * 0.3 * pop,
      cx = x + size * 0.7,
      lid = Math.min(1, Math.max(0, (k - 0.1) / 0.06)) * 1.25;
    if (pop <= 0) return;
    ctx.globalAlpha = fade;
    if (lid > 0) {
      const glow = ctx.createRadialGradient(cx, groundY - hgt, 0, cx, groundY - hgt, size * 0.8);
      glow.addColorStop(0, `rgba(255,220,120,${0.55 * fade})`);
      glow.addColorStop(1, "rgba(255,220,120,0)");
      ctx.fillStyle = glow;
      ctx.fillRect(cx - size * 0.8, groundY - hgt - size * 0.8, size * 1.6, size * 1.1);
    }
    drawChest(ctx, cx, groundY, w, hgt, lid); // the lid hinges on the side away from the winner
    if (lid <= 0) return;
    const out = sec - 0.48; // seconds since the lid opened
    for (let i = 0; i < 16; i++) {
      const t = out - (i % 5) * 0.12;
      if (t <= 0) continue;
      const vx = (rnd(seed, i) - 0.5) * size * 1.4,
        vy = -size * (1.6 + rnd(seed, i + 30) * 0.8),
        px = cx + vx * t,
        py = groundY - hgt + vy * t + size * 2.4 * t * t;
      if (py > groundY) continue;
      ctx.save();
      ctx.translate(px, py);
      if (i % 3) coin(ctx, size * 0.05, Math.cos(sec * 8 + i));
      else {
        ctx.rotate(sec * 3 + i);
        star(ctx, 4, size * 0.06, 0.55, GEMS[i % GEMS.length]!); // the index wraps inside the list
      }
      ctx.restore();
    }
  },
  trophy(ctx, { x, groundY, size, k, sec, fade }) {
    const pop = Math.min(1, k / 0.12),
      rise = (1 - pop) * size * 0.4;
    if (pop <= 0) return;
    const cx = x,
      cy = groundY - size * 1.25 - rise,
      s = size * 0.34 * pop;
    ctx.globalAlpha = fade;
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, s * 1.8);
    glow.addColorStop(0, "rgba(253,224,71,.45)");
    glow.addColorStop(1, "rgba(253,224,71,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(cx - s * 2, cy - s * 2, s * 4, s * 4);
    ctx.fillStyle = "#f6c945";
    ctx.strokeStyle = "#b7791f";
    ctx.lineWidth = Math.max(1, s * 0.08);
    for (const dir of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(
        cx + dir * s * 0.62,
        cy - s * 0.25,
        s * 0.28,
        dir > 0 ? -Math.PI / 2 : Math.PI / 2,
        dir > 0 ? Math.PI / 2 : (Math.PI * 3) / 2,
      );
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(cx - s * 0.55, cy - s * 0.6);
    ctx.lineTo(cx + s * 0.55, cy - s * 0.6);
    ctx.quadraticCurveTo(cx + s * 0.5, cy + s * 0.15, cx, cy + s * 0.25);
    ctx.quadraticCurveTo(cx - s * 0.5, cy + s * 0.15, cx - s * 0.55, cy - s * 0.6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillRect(cx - s * 0.08, cy + s * 0.2, s * 0.16, s * 0.35);
    ctx.fillStyle = "#b7791f";
    ctx.beginPath();
    ctx.roundRect(cx - s * 0.35, cy + s * 0.55, s * 0.7, s * 0.16, s * 0.05);
    ctx.fill();
    ctx.fillStyle = "#fff7d6";
    star(ctx, 4, s * 0.16, 0.3, "#fff7d6");
    for (let i = 0; i < 6; i++) {
      const a = sec * 1.8 + i * 1.05;
      ctx.save();
      ctx.translate(cx + Math.cos(a) * s * 1.1, cy + Math.sin(a) * s * 0.8);
      ctx.globalAlpha = fade * (0.5 + 0.5 * Math.sin(sec * 7 + i));
      star(ctx, 4, s * 0.09, 0.3, "#fde047");
      ctx.restore();
    }
  },
  crowndrop(ctx, { x, groundY, size, k, sec, fade }) {
    const drop = Math.min(1, k / 0.25);
    const restY = groundY - size * 1.55;
    const bounce =
      k > 0.25 ? Math.max(0, Math.sin((k - 0.25) * Math.PI * 3) * size * 0.12 * (1 - Math.min(1, (k - 0.25) * 2))) : 0;
    const cy = restY - (1 - drop) * size * 1.2 - bounce;
    const s = size * 0.3;
    ctx.globalAlpha = fade;
    ctx.fillStyle = "#f6c945";
    ctx.strokeStyle = "#b7791f";
    ctx.lineWidth = Math.max(1, s * 0.08);
    ctx.beginPath();
    ctx.moveTo(x - s * 0.7, cy + s * 0.25);
    ctx.lineTo(x - s * 0.8, cy - s * 0.35);
    ctx.lineTo(x - s * 0.35, cy - s * 0.05);
    ctx.lineTo(x, cy - s * 0.5);
    ctx.lineTo(x + s * 0.35, cy - s * 0.05);
    ctx.lineTo(x + s * 0.8, cy - s * 0.35);
    ctx.lineTo(x + s * 0.7, cy + s * 0.25);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#ef4444";
    dot(ctx, x, cy + s * 0.05, s * 0.1);
    ctx.fillStyle = "#60a5fa";
    dot(ctx, x - s * 0.42, cy + s * 0.08, s * 0.07);
    dot(ctx, x + s * 0.42, cy + s * 0.08, s * 0.07);
    for (let i = 0; i < 5; i++) {
      const a = sec * 2 + i * 1.25;
      ctx.save();
      ctx.translate(x + Math.cos(a) * s * (1.1 + 0.2 * Math.sin(sec * 3 + i)), cy + Math.sin(a) * s * 0.7);
      ctx.globalAlpha = fade * (0.5 + 0.5 * Math.sin(sec * 7 + i));
      star(ctx, 4, s * 0.12, 0.3, "#fff7d6");
      ctx.restore();
    }
  },
  starburst(ctx, { x, groundY, size, k, fade }) {
    const cy = groundY - size * 1.15;
    const grow = 1 - Math.pow(1 - Math.min(1, k / 0.5), 3);
    ctx.globalAlpha = fade;
    for (let ring = 0; ring < 2; ring++) {
      const r = size * (0.4 + ring * 0.45) * grow;
      const n = 12 - ring * 4;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + ring * 0.4 + k * 0.6;
        ctx.save();
        ctx.translate(x + Math.cos(a) * r, cy + Math.sin(a) * r * 0.8);
        ctx.rotate(a);
        star(ctx, 4, size * (0.13 - ring * 0.03), 0.3, ring ? "#fde047" : "#fff7d6");
        ctx.restore();
      }
    }
    ctx.globalAlpha = fade * Math.max(0, 1 - k * 2);
    star(ctx, 8, size * 0.5 * grow, 0.35, "#fef08a");
  },
  spotlight(ctx, { x, groundY, size, k, sec, fade }) {
    const open = Math.min(1, k / 0.15);
    const topY = groundY - size * 2.4;
    const spread = size * (0.35 + 0.25 * open);
    ctx.globalAlpha = fade * 0.55;
    const grad = ctx.createLinearGradient(0, topY, 0, groundY);
    grad.addColorStop(0, "rgba(255,247,214,.15)");
    grad.addColorStop(1, "rgba(255,247,214,.75)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(x - size * 0.12, topY);
    ctx.lineTo(x + size * 0.12, topY);
    ctx.lineTo(x + spread, groundY);
    ctx.lineTo(x - spread, groundY);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = fade * 0.5;
    ctx.fillStyle = "#fff7d6";
    ctx.beginPath();
    ctx.ellipse(x, groundY, spread, size * 0.12, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = fade;
    for (let i = 0; i < 7; i++) {
      const p = (sec * 0.45 + i / 7) % 1;
      const py = topY + (groundY - topY) * p;
      const px = x + Math.sin(sec * 2 + i * 2.1) * spread * p * 0.7;
      ctx.save();
      ctx.translate(px, py);
      star(ctx, 4, size * 0.05 * (1 - p * 0.4), 0.3, "#fffbe6");
      ctx.restore();
    }
  },
};
const GEMS = ["#60a5fa", "#f472b6", "#34d399"];
// A treasure chest standing on groundY, centered on cx, w wide and hgt tall; its lid hinges on the right edge and is open
// lid radians (0 shut). The chest win effect and the overlay's loot drop (overlay-loot.ts) draw it.
export function drawChest(ctx: Ctx, cx: number, groundY: number, w: number, hgt: number, lid: number) {
  ctx.fillStyle = "#7c3f12";
  ctx.fillRect(cx - w / 2, groundY - hgt, w, hgt); // the body
  ctx.fillStyle = "#f6c945";
  for (const f of [0.18, 0.82]) ctx.fillRect(cx - w / 2 + w * f - w * 0.04, groundY - hgt, w * 0.08, hgt);
  ctx.fillRect(cx - w * 0.06, groundY - hgt * 0.8, w * 0.12, hgt * 0.3); // the lock
  ctx.save();
  ctx.translate(cx + w / 2, groundY - hgt);
  ctx.rotate(lid);
  ctx.fillStyle = "#93501c";
  ctx.beginPath();
  ctx.roundRect(-w, -hgt * 0.45, w, hgt * 0.45, [hgt * 0.3, hgt * 0.3, 0, 0]);
  ctx.fill();
  ctx.fillStyle = "#f6c945";
  for (const f of [0.18, 0.82]) ctx.fillRect(-w + w * f - w * 0.04, -hgt * 0.45, w * 0.08, hgt * 0.45);
  ctx.restore();
}
export function drawWinEffect(ctx: Ctx, id: string, x: number, groundY: number, size: number, k: number, seed = 1) {
  const draw = WIN_EFFECTS[id];
  if (!draw || !(k >= 0 && k <= 1)) return;
  ctx.save();
  draw(ctx, { x, groundY, size, k, seed, sec: (k * WIN_EFFECT_MS) / 1000, fade: k > 0.8 ? (1 - k) / 0.2 : 1 });
  ctx.restore();
}

export const WIN_EFFECT_IDS = Object.keys(WIN_EFFECTS);
