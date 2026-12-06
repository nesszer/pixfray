// Cosmetics drawn on stream (overlay.ts) and in the website preview (src/ui.ts). Looks only, no stat changes.
// The lists, prices and ownership live in server/cosmetics.ts; the ids here must match (tests/cosmetics.test.ts).
import { headFor } from "./hats.ts";
import type { Head } from "./hats.ts";
import { dot, filtered, frameKey, perSource } from "./pixels.ts";
import type { Frame } from "./pixels.ts";
type Ctx = CanvasRenderingContext2D;

// Preset lines only: nothing a viewer types reaches the stream.
export const TAUNTS: Record<string, string> = {
  gg: "GG!",
  next: "Who's next?",
  easy: "Too easy.",
  rematch: "Rematch? Any time.",
  bow: "Take a bow.",
  nap: "That was my warm-up.",
  luck: "Better luck next time!",
  chat: "Chat, did you see that?",
  box: "Found this in a box.",
  finders: "Finders keepers!",
  lootskill: "Loot beats skill.",
};
export const TITLES: Record<string, string> = {
  rookie: "Rookie",
  brawler: "Brawler",
  lucky: "Lucky Star",
  wall: "Iron Wall",
  cannon: "Glass Cannon",
  owl: "Night Owl",
  menace: "Chat Menace",
  champion: "Champion",
  legend: "Legend",
  goblin: "Loot Goblin",
  hunter: "Treasure Hunter",
  chaser: "Drop Chaser",
  grab: "Lucky Grab",
};

// Recolors are canvas filters on the body only (hats and accessories keep their colors). Sepia first evens out
// the source colors, so every character ends up in the same tint. Pet colors use the same list.
const RECOLORS: Record<string, string> = {
  crimson: "sepia(1) saturate(4) hue-rotate(-45deg) brightness(.92)",
  ocean: "sepia(1) saturate(3.2) hue-rotate(165deg) brightness(.95)",
  forest: "sepia(1) saturate(3) hue-rotate(55deg) brightness(.88)",
  violet: "sepia(1) saturate(3) hue-rotate(225deg) brightness(.95)",
  gold: "sepia(1) saturate(5) brightness(1.12)",
  ghost: "grayscale(1) brightness(1.7) opacity(.72)",
  shadow: "grayscale(.6) brightness(.38)",
  negative: "invert(1) hue-rotate(180deg)",
  ice: "sepia(1) saturate(1.6) hue-rotate(160deg) brightness(1.3)",
  toxic: "sepia(1) saturate(8) hue-rotate(45deg) brightness(1.15)",
  rose: "sepia(1) saturate(2.6) hue-rotate(295deg) brightness(1.12)",
  rainbow: "sepia(1) saturate(4) brightness(1.05)", // the hue turns with the clock (recolorFilter)
};
// Rainbow steps through RAINBOW_STEPS hues, one every RAINBOW_STEP_MS, so recoloredFrame caches a few frames, not one per tick.
const RAINBOW_STEPS = 12,
  RAINBOW_STEP_MS = 140;
export const recolorFilter = (id: string, now = Date.now()) =>
  id === "rainbow"
    ? `${RECOLORS.rainbow} hue-rotate(${(Math.floor(now / RAINBOW_STEP_MS) % RAINBOW_STEPS) * (360 / RAINBOW_STEPS)}deg)`
    : RECOLORS[id] || "";
// One sprite frame with a recolor (and the overlay's hit flash, if any) baked in, cached (pixels.ts filtered says why).
const recolored = perSource<HTMLCanvasElement | OffscreenCanvas | null>();
export function recoloredFrame(image: CanvasImageSource, frame: Frame, id: string, extra = "") {
  const filter = [recolorFilter(id), extra].filter(Boolean).join(" ");
  if (!filter) return null;
  const px = (n: number) => Math.max(1, Math.round(n));
  return recolored(image, `${filter}|${frameKey(frame)}`, () =>
    filtered(image, frame, filter, px(frame.w), px(frame.h)),
  );
}

// ---------- accessories ----------
// Drawn in the sprite's own box, facing right; callers mirror for left. The cape and wings are behind the body (layer
// "back", BACK), the rest in front. Placement follows the head found by hats.ts: x0 and hw are its left edge and width.
type Wear = { x0: number; hw: number; cx: number; eyeY: number; neckY: number; line: number; bottom: number };
type Sway = { t: number; moving: boolean };
type Wearing = { headHint?: Head | null | undefined; layer?: string; t?: number; moving?: boolean };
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
  scarf(ctx, { hw, cx, neckY }, { t, moving }) {
    const sway = Math.sin(t / 180) * hw * (moving ? 0.12 : 0.04),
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
  cape(ctx, { hw, cx, neckY, bottom }, { t, moving }) {
    const sway = Math.sin(t / 200) * hw * (moving ? 0.16 : 0.05);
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
  wings(ctx, { hw, cx, neckY }, { t, moving }) {
    const sx = cx - hw * 0.1,
      sy = neckY + hw * 0.2,
      span = hw * 1.2,
      beat = Math.sin(t / (moving ? 90 : 220)) * (moving ? 0.3 : 0.1);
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
};
// The accessories drawn behind the body (layer "back"); the rest are drawn in front.
const BACK = new Set(["cape", "wings"]);
export function drawAccessory(
  ctx: Ctx,
  id: string,
  image: CanvasImageSource | null | undefined,
  frame: Frame | null | undefined,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  { headHint = null, layer = "front", t = 0, moving = false }: Wearing = {},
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
  draw(ctx, { ...wear, neckY: Math.min(dy + dh * 0.72, top + hw * 0.95), bottom: dy + dh * 0.93 }, { t, moving });
  ctx.restore();
}

// ---------- walking trails ----------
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
function star(ctx: Ctx, n: number, r: number, inner: number, color: string, a0 = 0) {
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

// ---------- win effects ----------
// Played over the winner for WIN_EFFECT_MS after a duel: a pure function of the time (k = 0..1) and a seed, so the
// overlay and the preview match and a test frame repeats.
export const WIN_EFFECT_MS = 3000;
const rnd = (seed: number, i: number) => {
  const v = Math.sin(seed * 12.9898 + i * 78.233) * 43758.5453;
  return v - Math.floor(v);
};
const CONFETTI = ["#f87171", "#fbbf24", "#34d399", "#60a5fa", "#c084fc", "#f472b6"];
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

// The ids of each kind, in the server's order (server/cosmetics.ts; tests/cosmetics.test.ts).
export const COSMETIC_IDS = {
  recolor: Object.keys(RECOLORS),
  petcolor: Object.keys(RECOLORS).filter((id) => id !== "rainbow"), // Rainbow is for fighters only
  accessory: Object.keys(ACCESSORIES),
  trail: Object.keys(TRAILS),
  effect: Object.keys(WIN_EFFECTS),
  taunt: Object.keys(TAUNTS),
  title: Object.keys(TITLES),
};
