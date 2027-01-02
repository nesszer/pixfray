// Walking trails drawn on the fighter (overlay.ts, ui.ts). Ids match server/cosmetics.ts.
import { dot } from "./pixels.ts";
type Ctx = CanvasRenderingContext2D;

// ---------- walking trails ----------
export const rnd = (seed: number, i: number) => {
  const v = Math.sin(seed * 12.9898 + i * 78.233) * 43758.5453;
  return v - Math.floor(v);
};
export const CONFETTI = ["#f87171", "#fbbf24", "#34d399", "#60a5fa", "#c084fc", "#f472b6"];

// A trail leaves particles where the fighter walked. Each call site keeps one createTrail() list and spawns
// while its fighter moves; vx lets the website preview scroll them backwards as if walking.
const TRAIL_EVERY_MS = 90,
  TRAIL_LIFE_MS = 950;
type TrailPart = { id: string; x: number; y: number; born: number; size: number; seed: number; vx: number; vy: number };
// draw paints one particle at the origin: r is its radius, k its age (0..1). vy: its speed in sizes per second (a
// random rise when unset); sway: it wobbles sideways.
type TrailKind = {
  draw: (ctx: Ctx, r: number, k: number, seed: number, age: number) => void;
  vy?: number;
  sway?: true;
};
const TRAILS: Record<string, TrailKind> = {
  sparkles: {
    draw: (ctx, r, _k, seed, age) => star(ctx, 4, r * 1.3 * (0.6 + 0.4 * Math.sin(age / 70 + seed)), 0.3, "#fff3b0"),
  },
  hearts: { draw: (ctx, r, k) => heart(ctx, r * (1 - k * 0.3), "#f472b6") },
  flames: {
    vy: -0.35,
    draw(ctx, r, k) {
      ctx.fillStyle = k < 0.3 ? "#fde047" : k < 0.6 ? "#fb923c" : "#dc2626";
      dot(ctx, 0, 0, r * (1.2 - k * 0.9));
    },
  },
  bubbles: {
    sway: true,
    draw(ctx, r, k) {
      ctx.strokeStyle = "#8fd8ff";
      ctx.lineWidth = Math.max(1, r * 0.25);
      ctx.beginPath();
      ctx.arc(0, 0, r * (0.7 + k * 0.5), 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "rgba(255,255,255,.7)";
      ctx.fillRect(-r * 0.35, -r * 0.45, r * 0.25, r * 0.25);
    },
  },
  stars: {
    vy: 0.25,
    draw(ctx, r, _k, seed, age) {
      ctx.rotate(age / 300 + seed);
      star(ctx, 5, r * 1.1, 0.45, "#facc15", -Math.PI / 2);
    },
  },
  notes: {
    sway: true,
    draw(ctx, r) {
      ctx.fillStyle = ctx.strokeStyle = "#c4b5fd";
      ctx.lineWidth = Math.max(1, r * 0.28);
      ctx.beginPath();
      ctx.ellipse(0, 0, r * 0.7, r * 0.5, -0.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(r * 0.6, 0);
      ctx.lineTo(r * 0.6, -r * 2);
      ctx.quadraticCurveTo(r * 1.4, -r * 1.6, r * 1.3, -r * 0.9);
      ctx.stroke();
    },
  },
  snow: {
    vy: 0.18,
    sway: true,
    draw(ctx, r, _k, seed) {
      ctx.strokeStyle = "#e0f2fe";
      ctx.lineWidth = Math.max(1, r * 0.22);
      ctx.rotate(seed);
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3,
          c = Math.cos(a),
          s = Math.sin(a);
        ctx.moveTo(0, 0);
        ctx.lineTo(c * r * 1.15, s * r * 1.15);
        // a small V near each tip
        ctx.moveTo(c * r * 0.7 + s * r * 0.3, s * r * 0.7 - c * r * 0.3);
        ctx.lineTo(c * r * 0.85, s * r * 0.85);
        ctx.lineTo(c * r * 0.7 - s * r * 0.3, s * r * 0.7 + c * r * 0.3);
      }
      ctx.stroke();
    },
  },
  leaves: {
    vy: 0.22,
    sway: true,
    draw(ctx, r, _k, seed, age) {
      ctx.rotate(seed + age / 260);
      ctx.fillStyle = LEAF_COLORS[seed % LEAF_COLORS.length]!; // the index wraps inside the list
      ctx.beginPath();
      ctx.moveTo(-r * 1.5, 0);
      ctx.quadraticCurveTo(0, -r * 1.2, r * 1.5, 0);
      ctx.quadraticCurveTo(0, r * 1.2, -r * 1.5, 0);
      ctx.fill();
      ctx.strokeStyle = "rgba(60,30,5,.55)";
      ctx.lineWidth = Math.max(1, r * 0.14);
      ctx.beginPath();
      ctx.moveTo(-r * 1.7, 0);
      ctx.lineTo(r * 1.2, 0);
      ctx.stroke();
    },
  },
  pixels: {
    draw(ctx, r, k, seed) {
      const s = Math.max(3, Math.round(r * 1.8 * (1 - k * 0.4)));
      ctx.fillStyle = CONFETTI[seed % CONFETTI.length]!; // the index wraps inside the list
      ctx.fillRect(-s / 2, -s / 2, s, s);
    },
  },
  coins: {
    vy: 0.3,
    draw(ctx, r, _k, seed, age) {
      coin(ctx, r * 1.3, Math.cos(age / 80 + seed));
    },
  },
  petals: {
    vy: 0.12,
    sway: true,
    draw(ctx, r, _k, seed, age) {
      ctx.rotate(seed + age / 300);
      ctx.fillStyle = seed % 2 ? "#f9a8d4" : "#fbcfe8";
      ctx.beginPath();
      ctx.moveTo(-r * 1.4, 0);
      ctx.quadraticCurveTo(-r * 0.2, -r * 1.1, r * 1.3, 0);
      ctx.quadraticCurveTo(r * 0.2, r * 0.8, -r * 1.4, 0);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,.55)";
      dot(ctx, -r * 0.2, -r * 0.15, r * 0.22);
    },
  },
  fireflies: {
    vy: -0.12,
    sway: true,
    draw(ctx, r, _k, seed, age) {
      const pulse = 0.65 + 0.35 * Math.sin(age / 90 + seed);
      ctx.fillStyle = "rgba(190,242,100,.25)";
      dot(ctx, 0, 0, r * 2.2 * pulse);
      ctx.fillStyle = "#bef264";
      dot(ctx, 0, 0, r * 0.85 * pulse);
      ctx.fillStyle = "#fef9c3";
      dot(ctx, 0, 0, r * 0.35);
    },
  },
  rain: {
    vy: 0.65,
    draw(ctx, r) {
      ctx.strokeStyle = "#93c5fd";
      ctx.lineWidth = Math.max(1, r * 0.35);
      ctx.beginPath();
      ctx.moveTo(0, -r * 1.7);
      ctx.lineTo(0, r * 1.7);
      ctx.stroke();
    },
  },
  embers: {
    vy: -0.5,
    sway: true,
    draw(ctx, r, k, seed, age) {
      ctx.rotate(seed + age / 150);
      const s = r * (1.4 - k * 0.8);
      ctx.fillStyle = "rgba(253,224,71,.35)";
      dot(ctx, 0, 0, s * 1.1);
      ctx.fillStyle = k < 0.4 ? "#fde047" : k < 0.75 ? "#fb923c" : "#dc2626";
      ctx.fillRect(-s * 0.5, -s * 0.5, s, s);
    },
  },
};
const LEAF_COLORS = ["#f59e0b", "#ea580c", "#ef4444", "#eab308"];
// A gold coin at the origin, turned: spin is its width as a cosine (1 face on, 0 edge on).
export function coin(ctx: Ctx, r: number, spin: number) {
  ctx.save();
  ctx.scale(Math.max(0.12, Math.abs(spin)), 1);
  ctx.fillStyle = "#b7791f";
  dot(ctx, 0, 0, r);
  ctx.fillStyle = "#f6c945";
  dot(ctx, 0, 0, r * 0.78);
  ctx.fillStyle = "#fff3b0";
  ctx.fillRect(-r * 0.4, -r * 0.5, r * 0.22, r * 0.5);
  ctx.restore();
}
export function createTrail(limit = 400) {
  const parts: TrailPart[] = [];
  const last = new Map<string, number>();
  return {
    // key: one per fighter, so the spawn rate holds per fighter. x, y: the feet. size: the fighter's height.
    spawn(key: string, id: string, x: number, y: number, size: number, dir: number, now: number, vx = 0) {
      const kind = TRAILS[id];
      if (!kind || now - (last.get(key) || 0) < TRAIL_EVERY_MS) return;
      last.set(key, now);
      if (last.size > 200) for (const [k, t] of last) if (now - t > TRAIL_LIFE_MS) last.delete(k); // fighters who left
      const seed = (now % 997) + parts.length;
      parts.push({
        id,
        x: x - dir * size * 0.18 + (rnd(seed, 1) - 0.5) * size * 0.2,
        y: y - size * (0.08 + rnd(seed, 2) * 0.45),
        born: now,
        size,
        seed,
        vx,
        vy: size * (kind.vy ?? -(0.3 + rnd(seed, 3) * 0.3)),
      });
      if (parts.length > limit) parts.splice(0, parts.length - limit);
    },
    draw(ctx: Ctx, now: number) {
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i]!, // 0 <= i < parts.length
          age = now - p.born;
        if (age > TRAIL_LIFE_MS || age < 0) {
          parts.splice(i, 1);
          continue;
        }
        const s = age / 1000,
          wobble = TRAILS[p.id]!.sway ? Math.sin(p.seed + age / 160) * p.size * 0.04 : 0; // spawn takes only known ids
        drawTrailPart(ctx, p.id, p.x + p.vx * s + wobble, p.y + p.vy * s, p.size, age / TRAIL_LIFE_MS, p.seed, age);
      }
    },
    clear() {
      parts.length = 0;
      last.clear();
    },
    get size() {
      return parts.length;
    },
  };
}
// One still particle for list thumbnails: k is its age (0..1).
export function drawTrailSample(ctx: Ctx, id: string, x: number, y: number, size: number) {
  (
    [
      [0, 0.2, 0.15],
      [-0.32, 0.45, 0.4],
      [-0.62, 0.15, 0.65],
      [-0.9, 0.38, 0.85],
    ] satisfies [number, number, number][]
  ).forEach(([ox, oy, k], i) => drawTrailPart(ctx, id, x + ox * size, y - oy * size, size, k, i * 7 + 3, k * 900));
}
function drawTrailPart(ctx: Ctx, id: string, x: number, y: number, size: number, k: number, seed: number, age: number) {
  const kind = TRAILS[id];
  if (!kind) return;
  ctx.save();
  ctx.globalAlpha = Math.max(0, 1 - k * k);
  ctx.translate(x, y);
  kind.draw(ctx, size * 0.065, k, seed, age);
  ctx.restore();
}
// A star of n points at the origin; inner is the inner radius as a fraction of r, a0 the first point's angle.
export function star(ctx: Ctx, n: number, r: number, inner: number, color: string, a0 = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < n * 2; i++) {
    const a = a0 + (i * Math.PI) / n,
      d = i % 2 ? r * inner : r;
    ctx.lineTo(Math.cos(a) * d, Math.sin(a) * d);
  }
  ctx.closePath();
  ctx.fill();
}
function heart(ctx: Ctx, r: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, r * 0.9);
  ctx.bezierCurveTo(-r * 1.6, -r * 0.2, -r * 0.6, -r * 1.3, 0, -r * 0.45);
  ctx.bezierCurveTo(r * 0.6, -r * 1.3, r * 1.6, -r * 0.2, 0, r * 0.9);
  ctx.fill();
}

export const TRAIL_IDS = Object.keys(TRAILS);
