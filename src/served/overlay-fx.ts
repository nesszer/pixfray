// Duel effects: hit sparks and glows, the knockout push-in, shakes, floating text, dice, banners and sounds.
import {
  ctx,
  DUEL_GROW,
  FLOOR,
  height,
  mutedPreview,
  overlayHidden,
  players,
  size,
  switches,
  width,
  arena,
  urlBossSounds,
} from "./overlay-stage.ts";
import type { Player, Span } from "./overlay-stage.ts";
import { dot } from "./pixels.ts";
import { setFont, textWidth } from "./overlay-frame.ts";
import { clampLabelX } from "./crown.ts";
import { findFloatSlot, overlaps } from "./overlay-labels.ts";
import type { Box } from "./overlay-labels.ts";
import { bossLayers, bossSoundStyle } from "./boss-sound-styles.ts";
import type { BossSoundKind } from "./overlay-boss-sounds.ts";

// A particle, a spark or a glow; x and y are relative to the owner's feet on the floor.
type Fx = { owner: Player; color: string; y: number; born: number; life: number };
type Particle = Fx & { x: number; vx: number; vy: number };
type Glow = Fx & { r: number };
type Banner = Span & { x: number; text: string; title: string; color: string; sub?: string };

const particles: Particle[] = [];
export const glows: Glow[] = []; // light flashes where blows land
export const sparks: Particle[] = []; // bright streaks thrown off by blows; they hold still during hit stop
export const banners: Banner[] = []; // the "Sudden death!" banner above a duel that goes to sudden death
export let push: { x: number; y: number; start: number } | null = null; // knockout push-in: the view zooms toward it
/** Effects still on screen; the draw loop keeps running while any are (overlay-frame.ts sceneIdle). */
export const effectCount = () => particles.length + glows.length + sparks.length + banners.length;
/** Drops every effect on screen: particles, glows, sparks, banners and the knockout push-in. */
export function clearEffects() {
  particles.length = 0;
  glows.length = 0;
  sparks.length = 0;
  banners.length = 0;
  push = null;
}
const PUSH = 0.18,
  PUSH_IN = 250,
  PUSH_HOLD = 1600,
  PUSH_OUT = 700;

// Drops the finished items, counting down so splice leaves the indexes still to visit alone.
function prune<T>(list: T[], done: (item: T) => boolean) {
  for (let i = list.length - 1; i >= 0; i--) if (done(list[i]!)) list.splice(i, 1); // i counts down over the list
}

export function burst(p: Player | null, color: string, count: number, rise: boolean) {
  if (!p) return;
  for (let i = 0; i < count; i++) {
    particles.push({
      x: p.x + (Math.random() - 0.5) * size * 0.5,
      y: -size * (p.grow || 1) * (0.3 + Math.random() * 0.5),
      owner: p,
      color,
      vx: (Math.random() - 0.5) * 120,
      vy: rise ? -40 - Math.random() * 60 : -120 - Math.random() * 120,
      born: Date.now(),
      life: 700,
    });
  }
  if (particles.length > 300) particles.splice(0, particles.length - 300);
}
// A landed blow: a flash of light on the target and a spray of sparks away from the attacker.
// power: 1 a normal blow, 2 heavy or crit, 3 the finishing blow.
export function landBlow(target: Player | null, dealer: Player | null, color: string, power: number) {
  if (!switches.overlayFx || !target) return;
  const now = Date.now(),
    s = size * (target.grow || 1);
  const dir = dealer ? Math.sign(target.x - dealer.x) || 1 : 0;
  glows.push({ owner: target, color, y: -s * 0.55, r: s * (0.6 + 0.25 * power), born: now, life: 200 + 90 * power });
  for (let i = 0, n = 6 + power * 7; i < n; i++) {
    const a = (Math.random() - 0.5) * 2.2 - 0.4,
      speed = (220 + Math.random() * 320) * (0.7 + power * 0.2);
    const side = dir || (Math.random() < 0.5 ? -1 : 1);
    sparks.push({
      owner: target,
      color,
      x: target.x,
      y: -s * (0.4 + Math.random() * 0.3),
      vx: Math.cos(a) * speed * side,
      vy: Math.sin(a) * speed,
      born: now,
      life: 320 + Math.random() * 260,
    });
  }
  if (sparks.length > 240) sparks.splice(0, sparks.length - 240);
  if (power >= 2 && !(target.shake && now < target.shake.until))
    target.shake = { start: now, until: now + 220, mag: 4 };
}
// The knockout: the fallen fighter shakes hard, and the view pushes in on it, holds, and eases back. No push-in while a
// chat boss is up (zoom false): its sign stands near the stage edge and the push would crop it.
export function knockout(p: Player | null, at: number, zoom = true) {
  if (!switches.overlayFx || !p) return;
  p.shake = { start: at, until: at + 450, mag: 9 };
  if (zoom) push = { x: p.x, y: height - FLOOR, start: at };
}
// A push-in on a point of the floor (the chat boss falling), unless fx is off or one is already running.
export function pushFocus(x: number, at: number) {
  if (!switches.overlayFx || push) return;
  push = { x, y: height - FLOOR, start: at };
}
// Only the struck fighter shakes, side to side on a smooth curve that dies out. Shaking the whole stage by a random
// offset each frame moved every nameplate and bubble over a still game, and on stream that read as the overlay lagging.
export function shakeOffset(p: Player, clock: number) {
  const k = p.shake;
  if (!k || clock >= k.until) return 0;
  const t = clock - k.start;
  return t < 0 ? 0 : k.mag * (1 - t / (k.until - k.start)) * Math.sin((t / 70) * Math.PI * 2);
}
export function pushZoom(clock: number) {
  if (!push) return 1;
  const t = clock - push.start,
    ease = (u: number) => u * u * (3 - 2 * u);
  if (t < 0) return 1;
  if (t < PUSH_IN) return 1 + PUSH * (1 - (1 - t / PUSH_IN) ** 3);
  if (t < PUSH_IN + PUSH_HOLD) return 1 + PUSH;
  if (t < PUSH_IN + PUSH_HOLD + PUSH_OUT) return 1 + PUSH * (1 - ease((t - PUSH_IN - PUSH_HOLD) / PUSH_OUT));
  push = null;
  return 1;
}
/** Converts a screen-space box into the pre-zoom coordinates drawFloatTexts works in while a push-in is active. */
export function unzoomBox(box: Box, at: { x: number; y: number }, zoom: number): Box {
  if (zoom === 1) return box;
  return {
    lo: at.x + (box.lo - at.x) / zoom,
    hi: at.x + (box.hi - at.x) / zoom,
    top: at.y + (box.top - at.y) / zoom,
    bottom: at.y + (box.bottom - at.y) / zoom,
  };
}
export function floatText(p: Player | null, text: string, color: string, life = 1200, now = Date.now()) {
  if (p) p.floatText = { text, color, life, until: now + life };
}
// Outlined game text: the current stroke under the current fill.
export function outlined(text: string, x: number, y: number, maxWidth?: number) {
  ctx.strokeText(text, x, y, maxWidth);
  ctx.fillText(text, x, y, maxWidth);
}
// The Duel sounds switch, or &sound=1 in the link (src/served/switches.ts): short synthesized blips, no audio
// files. Browsers and OBS allow this without a click. The Control room's embedded preview stays silent (mutedPreview)
// so it never plays the blips a second time over what OBS is already playing.
let audio: AudioContext | null = null;
/** A duel sound played by the boss fight: silent when the boss's sounds are off. */
export function playBossSound(kind: "hit" | "ko" | "miss" | "chime" | "coin") {
  if (bossSoundStyle(urlBossSounds, arena.config.bossSounds) !== "off") playSound(kind);
}
export function playSound(
  kind: "hit" | "parry" | "ko" | "miss" | "chime" | "coin" | "rumble" | "slam" | "roar" | BossSoundKind,
  step = 0,
) {
  if (mutedPreview || !switches.overlaySound || overlayHidden()) return;
  try {
    audio ||= new AudioContext();
    const ac = audio,
      t = ac.currentTime,
      gain = ac.createGain();
    gain.connect(ac.destination);
    const noiseBuffer = (seconds: number) => {
      const len = Math.floor(ac.sampleRate * seconds),
        buffer = ac.createBuffer(1, len, ac.sampleRate),
        data = buffer.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      return buffer;
    };
    const layers = bossLayers(kind, bossSoundStyle(urlBossSounds, arena.config.bossSounds));
    if (layers) {
      const pitchMul = Math.pow(0.92, step);
      const volOf = (v: number) => Math.min(0.12, v * Math.pow(1.1, step));
      for (const layer of layers) {
        const dur = layer.ms / 1000;
        if (layer.kind === "osc") {
          const osc = ac.createOscillator(),
            oscGain = ac.createGain();
          osc.type = layer.wave;
          osc.frequency.setValueAtTime(layer.from * pitchMul, t);
          osc.frequency.exponentialRampToValueAtTime(layer.to * pitchMul, t + dur);
          oscGain.gain.setValueAtTime(volOf(layer.vol), t);
          oscGain.gain.exponentialRampToValueAtTime(0.001, t + dur);
          osc.connect(oscGain);
          oscGain.connect(ac.destination);
          osc.start(t);
          osc.stop(t + dur + 0.02);
        } else {
          const src = ac.createBufferSource(),
            filter = ac.createBiquadFilter(),
            noiseGain = ac.createGain();
          filter.type = layer.filter;
          filter.frequency.setValueAtTime(layer.from * pitchMul, t);
          filter.frequency.exponentialRampToValueAtTime(layer.to * pitchMul, t + dur);
          src.buffer = noiseBuffer(dur);
          noiseGain.gain.setValueAtTime(volOf(layer.vol), t);
          noiseGain.gain.exponentialRampToValueAtTime(0.001, t + dur);
          src.connect(filter);
          filter.connect(noiseGain);
          noiseGain.connect(ac.destination);
          src.start(t);
          src.stop(t + dur);
        }
      }
      return;
    }
    if (kind === "rumble") {
      const src = ac.createBufferSource(),
        low = ac.createBiquadFilter();
      low.type = "lowpass";
      low.frequency.setValueAtTime(120, t);
      low.frequency.linearRampToValueAtTime(320, t + 1.4);
      src.buffer = noiseBuffer(1.45);
      src.connect(low);
      low.connect(gain);
      gain.gain.setValueAtTime(0.02, t);
      gain.gain.linearRampToValueAtTime(0.1, t + 1.4);
      gain.gain.linearRampToValueAtTime(0.0001, t + 1.45);
      src.start(t);
      src.stop(t + 1.45);
      return;
    }
    if (kind === "slam") {
      const osc = ac.createOscillator(),
        oscGain = ac.createGain();
      osc.type = "square";
      osc.frequency.setValueAtTime(120, t);
      osc.frequency.exponentialRampToValueAtTime(28, t + 0.45);
      oscGain.gain.setValueAtTime(0.08, t);
      oscGain.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
      osc.connect(oscGain);
      oscGain.connect(ac.destination);
      osc.start(t);
      osc.stop(t + 0.47);
      const src = ac.createBufferSource(),
        low = ac.createBiquadFilter(),
        noiseGain = ac.createGain();
      low.type = "lowpass";
      low.frequency.setValueAtTime(900, t);
      low.frequency.exponentialRampToValueAtTime(80, t + 0.35);
      src.buffer = noiseBuffer(0.35);
      src.connect(low);
      low.connect(noiseGain);
      noiseGain.connect(ac.destination);
      noiseGain.gain.setValueAtTime(0.12, t);
      noiseGain.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
      src.start(t);
      src.stop(t + 0.35);
      return;
    }
    if (kind === "roar") {
      const osc = ac.createOscillator(),
        oscGain = ac.createGain(),
        lfo = ac.createOscillator(),
        lfoGain = ac.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(150, t);
      osc.frequency.exponentialRampToValueAtTime(60, t + 0.65);
      lfo.type = "sine";
      lfo.frequency.setValueAtTime(27, t);
      lfoGain.gain.setValueAtTime(25, t);
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);
      oscGain.gain.setValueAtTime(0.08, t);
      oscGain.gain.exponentialRampToValueAtTime(0.001, t + 0.65);
      osc.connect(oscGain);
      oscGain.connect(ac.destination);
      lfo.start(t);
      lfo.stop(t + 0.65);
      osc.start(t);
      osc.stop(t + 0.67);
      const src = ac.createBufferSource(),
        band = ac.createBiquadFilter(),
        noiseGain = ac.createGain();
      band.type = "bandpass";
      band.frequency.setValueAtTime(500, t);
      band.frequency.exponentialRampToValueAtTime(250, t + 0.65);
      src.buffer = noiseBuffer(0.65);
      src.connect(band);
      band.connect(noiseGain);
      noiseGain.connect(ac.destination);
      noiseGain.gain.setValueAtTime(0.07, t);
      noiseGain.gain.exponentialRampToValueAtTime(0.001, t + 0.65);
      src.start(t);
      src.stop(t + 0.65);
      return;
    }
    if (kind === "miss") {
      const len = Math.floor(ac.sampleRate * 0.22),
        buffer = ac.createBuffer(1, len, ac.sampleRate),
        data = buffer.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.sin((Math.PI * i) / len);
      const src = ac.createBufferSource(),
        band = ac.createBiquadFilter();
      band.type = "bandpass";
      band.frequency.setValueAtTime(700, t);
      band.frequency.exponentialRampToValueAtTime(2600, t + 0.22);
      src.buffer = buffer;
      src.connect(band);
      band.connect(gain);
      gain.gain.value = 0.12;
      src.start(t);
      return;
    }
    const basic = {
      hit: ["square", 190, 55, 0.13, 0.07],
      parry: ["triangle", 1100, 1500, 0.09, 0.08],
      ko: ["sawtooth", 240, 50, 0.6, 0.06],
      chime: ["triangle", 880, 1320, 0.35, 0.07], // a loot drop opens (overlay-loot.ts)
      coin: ["square", 1300, 1900, 0.08, 0.04], // someone grabbed it
    } satisfies Record<string, [OscillatorType, number, number, number, number]>;
    // as: every remaining kind here is one of the basic rows above
    const [type, from, to, dur, vol] = basic[kind as keyof typeof basic];
    const osc = ac.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(to, t + dur);
    gain.gain.setValueAtTime(vol, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(gain);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  } catch {
    /* No audio is fine. */
  }
}

// Die face above the fighter who rolled: it tumbles for a moment, then settles on the rolled value.
// The pips of each face as cells of a 3x3 grid, read left to right and top to bottom.
const PIPS = ["", "4", "08", "048", "0268", "02468", "023568"];
function drawDie(p: Player, x: number, clearY: number, now: number) {
  const d = p.die;
  if (!d || now >= d.until) return;
  const age = now - d.start,
    rolling = age < 350;
  const value = rolling ? 1 + (Math.floor(age / 60 + p.phase) % 6) : d.value;
  const side =
    34 * (rolling ? 0.85 + 0.15 * Math.sin(age / 35) : Math.min(1.15, 1 + Math.max(0, (420 - age) / 400) * 0.15));
  ctx.save();
  ctx.globalAlpha = Math.min(1, (d.until - now) / 250);
  ctx.translate(x, clearY - 26);
  if (rolling) ctx.rotate(Math.sin(age / 40) * 0.5);
  ctx.fillStyle = d.value === 6 && !rolling ? "#fde047" : "#ffffff";
  ctx.strokeStyle = "rgba(0,0,0,.85)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(-side / 2, -side / 2, side, side, 6);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#111827";
  // value is a whole number from 1 to 6, and PIPS has all six
  for (const cell of PIPS[value]!) {
    const n = Number(cell);
    dot(ctx, ((n % 3) - 1) * side * 0.27, (Math.floor(n / 3) - 1) * side * 0.27, side * 0.09);
  }
  ctx.restore();
}
// The look of a blow (the fighter's default ability): stroke color, line width and path, at progress t from 0 to 1.
type Strike = [string, number, (x: number, y: number, s: number, t: number) => void];
const STRIKES: Partial<Record<string, Strike>> = {
  slash: [
    "#ffffff",
    5,
    (x, y, s, t) =>
      ctx.arc(
        x - s * 0.35,
        y - s * 0.35,
        s * 0.55,
        -Math.PI * 0.55,
        -Math.PI * 0.55 + Math.PI * 0.7 * Math.min(1, t * 2.5),
      ),
  ],
  smash: [
    "#f97316",
    5,
    (x, y, s, t) => ctx.ellipse(x, y - 2, s * (0.3 + t * 0.7), s * 0.1 * (1 + t), 0, 0, Math.PI * 2),
  ],
};
const GLOW: Strike = ["#4ade80", 4, (x, y, s, t) => ctx.arc(x, y - s * 0.5, s * (0.35 + t * 0.35), 0, Math.PI * 2)];
// A blow's look, a parry flash and a miss whoosh.
function drawStrikeFx(p: Player, x: number, y: number, s: number, now: number) {
  const fade = (fx: Span) => Math.max(0, Math.min(1, (now - fx.start) / (fx.until - fx.start)));
  ctx.save();
  ctx.lineCap = "round";
  if (p.fx && now >= p.fx.start && now < p.fx.until) {
    const t = fade(p.fx),
      [color, lineWidth, path] = STRIKES[p.fx.look] || GLOW;
    ctx.globalAlpha = 1 - t;
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    path(x, y, s, t);
    ctx.stroke();
  }
  if (p.parry && now >= p.parry.start && now < p.parry.until) {
    const t = fade(p.parry),
      cx = x + p.direction * s * 0.35,
      cy = y - s * 0.6;
    ctx.globalAlpha = 1 - t;
    ctx.strokeStyle = "#fde68a";
    ctx.lineWidth = 4;
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4,
        r0 = s * 0.08,
        r1 = s * (0.2 + t * 0.25);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      ctx.stroke();
    }
  }
  if (p.whoosh && now >= p.whoosh.start && now < p.whoosh.until) {
    const t = fade(p.whoosh);
    ctx.globalAlpha = 0.8 * (1 - t);
    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 3;
    for (let i = 0; i < 3; i++) {
      const cx = x + p.direction * s * (0.45 + t * 0.5),
        cy = y - s * (0.35 + i * 0.18);
      ctx.beginPath();
      ctx.moveTo(cx - p.direction * s * (0.5 - i * 0.08), cy);
      ctx.lineTo(cx, cy);
      ctx.stroke();
    }
  }
  ctx.restore();
}
export function drawBanners(now: number) {
  prune(banners, (b) => now >= b.until);
  for (const b of banners) {
    // Outlined game text like the hit numbers, no box: it pops in a little large, settles, and fades out rising.
    const age = now - b.start,
      t = Math.min(1, age / 220),
      out = Math.max(0, 1 - (b.until - now) / 300);
    const pop = 1 + 0.35 * (1 - t) * (1 - t) - 0.06 * Math.sin(Math.PI * t);
    ctx.save();
    ctx.globalAlpha = Math.min(1, age / 80) * (1 - out);
    const font = "800 34px system-ui, sans-serif";
    ctx.font = font;
    const w = Math.min(width - 16, textWidth(ctx, font, b.title) + 16),
      x = Math.max(w / 2 + 8, Math.min(width - w / 2 - 8, b.x));
    const top = height - FLOOR - size * DUEL_GROW - 150 - out * 8;
    ctx.translate(x, top + 24);
    ctx.scale(pop, pop);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineWidth = 7;
    ctx.strokeStyle = "rgba(10,12,20,.92)";
    ctx.fillStyle = b.color;
    outlined(b.title, 0, 0, w);
    if (b.sub) {
      ctx.font = "800 17px system-ui, sans-serif";
      ctx.lineWidth = 5;
      ctx.fillStyle = "#fbbf24";
      outlined(b.sub, 0, 28, w);
    }
    ctx.restore();
  }
}
// The ring color an animation flashes around its fighter.
const RING: Partial<Record<string, string>> = { heal: "#4ade80", hit: "#fb7185", respawn: "#bfdbfe" };
export function drawEffects(
  p: Player,
  x: number,
  y: number,
  now: number,
  s: number,
  animNow: number,
  clearY = y - s - 40,
) {
  const anim = p.anim && animNow < p.anim.until ? p.anim : null;
  const ring = anim && RING[anim.kind];
  if (anim && ring) {
    const t = Math.max(0, Math.min(1, (animNow - anim.start) / (anim.until - anim.start)));
    ctx.save();
    ctx.globalAlpha = 1 - t;
    ctx.strokeStyle = ring;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y - s * 0.55, s * (0.4 + t * 0.25), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  drawStrikeFx(p, x, y, s, now);
  drawDie(p, x, clearY, now);
}
const FLOAT_FONT = "bold 28px system-ui, sans-serif";
export type FloatItem = {
  ft: NonNullable<Player["floatText"]>;
  x: number;
  clearY: number;
  healthTopY: number | null;
  barHalfW: number;
  rise?: number; // px the fighter is still about to hop up
};
/** Floating hit text: starts clear above bars, bubbles, pets and hats, rises 30 px and fades, never bobs down. */
export function drawFloatTexts(
  items: FloatItem[],
  bars: Box[],
  bubbles: Box[],
  now: number,
  resultBox: Box | null = null,
  avoid: { names?: Box[]; bossParts?: Box[] } = {},
) {
  const placed: Box[] = [];
  const touches = (a: Box, b: Box) => a.lo <= b.hi && a.hi >= b.lo && a.top <= b.bottom && a.bottom >= b.top;
  const ordered = items.some((it) => it.ft.slot)
    ? [...items].sort((a, b) => Number(Boolean(b.ft.slot)) - Number(Boolean(a.ft.slot)))
    : items;
  ctx.save();
  ctx.textAlign = "center";
  ctx.lineWidth = 4;
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(0,0,0,.85)";
  for (const item of ordered) {
    const ft = item.ft;
    const w = textWidth(ctx, FLOAT_FONT, ft.text);
    const t = 1 - (ft.until - now) / ft.life;
    const baseStart = item.clearY - 6;
    const healthTopY = item.healthTopY;
    let x = clampLabelX(item.x, w, width);
    const halfW = w / 2 + 4;
    const wholeBox = (x0: number, start: number): Box => ({
      lo: x0 - halfW,
      hi: x0 + halfW,
      top: start - 54,
      bottom: start + 4,
    });
    let drawY: number;
    let placedBox: Box;
    if (baseStart < 28 && healthTopY !== null) {
      // Short stage: text sits beside the health bar, facing the middle of the stage.
      const dir = item.x <= width / 2 ? 1 : -1;
      x = clampLabelX(item.x + dir * (item.barHalfW + 8 + w / 2), w, width);
      drawY = Math.max(28, healthTopY + 8 - t * 30);
      if (resultBox) drawY = Math.max(drawY, resultBox.bottom + 24);
      placedBox = { lo: x - halfW, hi: x + halfW, top: drawY - 22, bottom: drawY + 4 };
    } else {
      let start = baseStart - (ft.extraLift ?? 0);
      for (let i = 0; i < 6; i++) {
        const box = wholeBox(x, start);
        const hits = [...bars, ...bubbles, ...placed].filter((o) => overlaps(box, o));
        if (!hits.length) break;
        start = Math.min(...hits.map((h) => h.top)) - 6;
      }
      const lift = Math.max(ft.extraLift ?? 0, baseStart - start);
      ft.extraLift = lift;
      const finalStart = baseStart - lift;
      const normalBox = wholeBox(x, finalStart);
      const reach = { ...normalBox, top: normalBox.top - (item.rise ?? 0) };
      if (healthTopY !== null && (ft.side !== undefined || Boolean(resultBox && overlaps(reach, resultBox)))) {
        const startBase = Math.max(28, healthTopY + 8, resultBox ? resultBox.bottom + 24 : Number.NEGATIVE_INFINITY);
        if (ft.side === undefined) {
          const preferred: 1 | -1 = item.x <= width / 2 ? 1 : -1;
          const trySide = (dir: 1 | -1) => {
            const sx = clampLabelX(item.x + dir * (item.barHalfW + 8 + w / 2), w, width);
            const blocked = [...bars, ...bubbles, ...placed].some((o) => overlaps(wholeBox(sx, startBase), o));
            return { sx, blocked };
          };
          const first = trySide(preferred);
          if (first.blocked) {
            const otherDir: 1 | -1 = preferred === 1 ? -1 : 1;
            const other = trySide(otherDir);
            ft.side = other.blocked ? preferred : otherDir;
          } else ft.side = preferred;
        }
        x = clampLabelX(item.x + ft.side * (item.barHalfW + 8 + w / 2), w, width);
        let by = Math.max(28, healthTopY + 8 - t * 30);
        if (resultBox) by = Math.max(by, resultBox.bottom + 24);
        drawY = by;
        placedBox = { lo: x - halfW, hi: x + halfW, top: drawY - 22, bottom: drawY + 4 };
      } else {
        let y = finalStart - t * 30;
        const overBoss = Boolean(resultBox && x + halfW > resultBox.lo && x - halfW < resultBox.hi);
        if (resultBox && overBoss) {
          const boxTop = Math.max(28, y) - 22;
          if (boxTop < resultBox.bottom && boxTop + 26 > resultBox.top) y = Math.max(y, resultBox.bottom + 24);
        }
        drawY = Math.max(28, y);
        placedBox =
          overBoss && resultBox ? { lo: x - halfW, hi: x + halfW, top: drawY - 22, bottom: drawY + 4 } : normalBox;
      }
    }
    const special = Boolean(resultBox && healthTopY === null);
    if (special && resultBox) {
      const bossParts = avoid.bossParts ?? [resultBox];
      const obstacles: Box[] = [...placed, ...bars, ...bubbles, ...(avoid.names ?? []), ...bossParts];
      const boxAt = (sx: number, sy: number): Box => ({ lo: sx - halfW, hi: sx + halfW, top: sy - 22, bottom: sy + 4 });
      const free = (box: Box) =>
        box.lo >= 0 &&
        box.hi <= width &&
        box.top >= 0 &&
        box.bottom <= height &&
        !obstacles.some((o) => touches(box, o));
      if (ft.slot && free(boxAt(ft.slot.x, ft.slot.y))) {
        x = ft.slot.x;
        drawY = ft.slot.y;
        placedBox = boxAt(x, drawY);
      } else {
        delete ft.slot;
        if (free(placedBox)) {
          ft.slot = { x, y: drawY };
        } else {
          const anchor = { x: clampLabelX(item.x, w, width), y: item.clearY - 6 };
          const slot = findFloatSlot(anchor, halfW, obstacles, width, height, 2);
          if (!slot) continue;
          x = slot.x;
          drawY = slot.y;
          placedBox = boxAt(x, drawY);
          ft.slot = slot;
        }
      }
    }
    placed.push(placedBox);
    ctx.globalAlpha = Math.min(1, 2 - t * 2);
    setFont(ctx, FLOAT_FONT);
    ctx.fillStyle = ft.color;
    outlined(ft.text, x, drawY);
  }
  ctx.restore();
}
export function drawParticles(now: number, dt: number) {
  prune(particles, (s) => now - s.born > s.life || !players.has(s.owner.key));
  for (const s of particles) {
    s.vy += 380 * dt;
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    ctx.globalAlpha = 1 - (now - s.born) / s.life;
    ctx.fillStyle = s.color;
    ctx.fillRect(s.x - 3, height - FLOOR + s.y - 3, 6, 6);
  }
  ctx.globalAlpha = 1;
}
// Glows and sparks add light (on a transparent overlay that brightens whatever is behind it), so their order is free.
export function drawImpacts(now: number, dt: number) {
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  prune(glows, (g) => now - g.born >= g.life || !players.has(g.owner.key));
  for (const g of glows) {
    const t = (now - g.born) / g.life,
      x = g.owner.x,
      y = height - FLOOR + g.y,
      r = g.r * (0.7 + 0.3 * t);
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, "#ffffff");
    grad.addColorStop(0.2, g.color);
    grad.addColorStop(1, g.color + "00");
    ctx.globalAlpha = 0.75 * (1 - t) ** 2;
    ctx.fillStyle = grad;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  ctx.lineCap = "square";
  prune(sparks, (k) => now - k.born > k.life || !players.has(k.owner.key));
  for (const k of sparks) {
    const o = k.owner,
      age = now - k.born;
    if (o.stopUntil && now >= o.stopStart && now < o.stopUntil) k.born += dt * 1000; // hit stop: hold still, don't age
    else {
      k.vy += 900 * dt;
      k.vx *= 1 - 3 * dt;
      k.vy *= 1 - 3 * dt;
      k.x += k.vx * dt;
      k.y += k.vy * dt;
    }
    const x = k.x,
      y = height - FLOOR + k.y,
      f = 1 - age / k.life;
    ctx.globalAlpha = f;
    ctx.strokeStyle = k.color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - k.vx * 0.035, y - k.vy * 0.035);
    ctx.stroke();
    if (f > 0.5) {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x - k.vx * 0.015, y - k.vy * 0.015);
      ctx.stroke();
    }
  }
  ctx.restore();
}
