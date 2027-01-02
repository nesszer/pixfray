// The loot drop on the overlay (server/room-bot.ts lootShow). While a drop's !loot window is open, a chest parachutes onto
// the arena floor with "!loot" over it and a bar that empties until the close. Each grab sends a coin from the chest to that
// viewer's fighter, with the prize over them; a roll that found nothing sends a moth instead. At the close the chest floats off under its parachute, leaving how many grabbed.
import { coin, drawChest } from "./cosmetics.ts";
import type { LootShow } from "./parse.ts";
import { ctx, findPlayer, FLOOR, height, overlayHidden, size, wake, width } from "./overlay-stage.ts";
import { floatText, outlined, playSound } from "./overlay-fx.ts";

const FALL_MS = 1600, // the parachute down to the floor
  FOLD_MS = 600, // the parachute folding away once it lands
  LEAVE_MS = 1800, // the chest floating off at the close
  TALLY_MS = 3200, // how long "N grabbed" stays
  FLIGHT_MS = 750, // a coin from the chest to the grabber
  LID_MS = 500, // the lid popping open for a grab
  MOTH_MS = 1500, // the moth's slower flutter from an empty chest
  NOTE_MS = 2400, // a prize over the chest, for a grabber not on screen
  FRESH_MS = 5000; // a drop seen this soon after it opened plays its fall and chime; a later one (a reload) is already down
const CANOPY = ["#ef4444", "#fef3c7"];
const NOTHING = "nothing"; // the prize the server sends for an empty roll (server/loot.ts lootPrize)
const wordColor = (empty: boolean) => (empty ? "#cbd5e1" : "#fde047");

// openedAt: the server's open, which names the drop; start: when its fall began here (a reload finds it already down).
type Drop = {
  openedAt: number;
  start: number;
  closesAt: number;
  closedAt: number;
  x: number;
  seen: Set<string>;
  empty: number; // how many of seen found nothing
  lidAt: number;
};
type Flight = { userId: string; prize: string; empty: boolean; start: number };
let drop: Drop | null = null;
const flights: Flight[] = [];
const notes: { text: string; empty: boolean; start: number }[] = [];
/** Drops the chest, coin flights and prize notes on screen (hidden overlay). */
export function clearLoot() {
  drop = null;
  flights.length = 0;
  notes.length = 0;
}

// "$7" reads "+$7"; "the Ocean recolor" reads "Ocean recolor".
/** A chest, a coin in flight or a prize note is still on screen. */
export const lootShowing = () => drop !== null || flights.length > 0 || notes.length > 0;

const shown = (prize: string) =>
  prize === NOTHING ? "Nothing!" : prize.startsWith("$") ? "+" + prize : prize.replace(/^the /, "");
const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** The server's word on the drop (local times). A window still open shows; anything else closes the shown one. */
export function acceptLoot(show: LootShow, now = Date.now(), silent = false) {
  if (overlayHidden()) {
    clearLoot();
    return;
  }
  wake();
  if (show.closesAt > now) {
    if (!drop || drop.openedAt !== show.openedAt) {
      const fresh = !silent && now - show.openedAt < FRESH_MS;
      const spot = (Math.abs(show.openedAt) * 0.618) % 1; // the same spot on every overlay of the channel
      drop = {
        openedAt: show.openedAt,
        start: fresh ? show.openedAt : now - FALL_MS - FOLD_MS,
        closesAt: show.closesAt,
        closedAt: 0,
        x: 0.3 + 0.4 * spot,
        seen: new Set(fresh ? [] : show.grabs.map((g) => g.userId)), // grabs from before a reload aren't replayed
        empty: 0,
        lidAt: 0,
      };
      flights.length = notes.length = 0;
      if (fresh) playSound("chime");
    }
    drop.closesAt = show.closesAt;
    if (!show.delta) drop.empty = show.grabs.filter((g) => g.prize === NOTHING).length;
    for (const g of show.grabs)
      if (!drop.seen.has(g.userId)) {
        drop.seen.add(g.userId);
        drop.lidAt = now;
        const empty = g.prize === NOTHING;
        if (show.delta && empty) drop.empty++;
        flights.push({ userId: g.userId, prize: shown(g.prize), empty, start: now });
        playSound(empty ? "miss" : "coin");
      }
  } else if (drop && !drop.closedAt) drop.closedAt = Math.min(now, drop.closesAt);
}

const chestW = () => size * 1.2,
  chestH = () => size * 0.75,
  groundY = () => height - FLOOR;
// Where the chest stands (its bottom center) at clock, and its parachute's opening (0 folded, 1 full).
function place(d: Drop, clock: number) {
  const closeAt = d.closedAt || d.closesAt,
    fall = clamp((clock - d.start) / FALL_MS),
    leave = clock >= closeAt ? clamp((clock - closeAt) / LEAVE_MS) : 0,
    top = groundY() + chestH() + size * 1.6; // from just above the top edge
  const x = d.x * width + Math.sin(clock / 320) * size * 0.12 * (fall < 1 ? 1 - fall : leave);
  const y = groundY() - (1 - fall) * top - leave * leave * top;
  const chute = fall < 1 ? 1 : leave > 0 ? clamp(leave * 4) : 1 - clamp((clock - d.start - FALL_MS) / FOLD_MS);
  return { x, y, chute, closeAt, leave };
}

function drawChute(x: number, chestTop: number, w: number, open: number) {
  if (open <= 0) return;
  const r = w * 0.85,
    cy = chestTop - size * 1.05;
  ctx.save();
  ctx.globalAlpha *= open;
  ctx.strokeStyle = "rgba(255,255,255,.85)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (const side of [-1, 1]) {
    ctx.moveTo(x + side * r, cy);
    ctx.lineTo(x + side * w * 0.45, chestTop);
    ctx.moveTo(x + side * r * 0.35, cy);
    ctx.lineTo(x + side * w * 0.2, chestTop);
  }
  ctx.stroke();
  ctx.translate(x, cy);
  ctx.scale(1, 0.35 + 0.65 * open);
  const panels = 5;
  for (let i = 0; i < panels; i++) {
    ctx.fillStyle = CANOPY[i % 2]!; // two colors
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, r, Math.PI + (i * Math.PI) / panels, Math.PI + ((i + 1) * Math.PI) / panels);
    ctx.closePath();
    ctx.fill();
  }
  ctx.strokeStyle = "rgba(0,0,0,.45)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, r, Math.PI, 0);
  ctx.stroke();
  ctx.restore();
}

/** The chest and its parachute: drawn before the fighters, so they walk in front of it. */
export function drawLootBack(clock: number) {
  const d = drop;
  if (!d) return;
  const { x, y, chute, closeAt, leave } = place(d, clock);
  if (clock > closeAt + Math.max(LEAVE_MS, TALLY_MS) && !flights.length && !notes.length) {
    drop = null;
    return;
  }
  if (leave >= 1) return;
  const w = chestW(),
    h = chestH();
  ctx.save();
  ctx.globalAlpha = leave > 0.7 ? (1 - leave) / 0.3 : 1;
  if (clock < closeAt && clock - d.start > FALL_MS) {
    const pulse = 0.35 + 0.15 * Math.sin(clock / 260);
    const glow = ctx.createRadialGradient(x, y - h / 2, 0, x, y - h / 2, size * 0.9);
    glow.addColorStop(0, `rgba(255,220,120,${pulse})`);
    glow.addColorStop(1, "rgba(255,220,120,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(x - size, y - h / 2 - size, size * 2, size * 2);
  }
  drawChute(x, y - h * 1.45, w, chute);
  const lid = d.lidAt && clock - d.lidAt < LID_MS ? Math.sin((Math.PI * (clock - d.lidAt)) / LID_MS) * 0.9 : 0;
  drawChest(ctx, x, y, w, h, lid);
  ctx.restore();
}

/** A moth, wings beating: what flies out of an empty chest. */
function drawMoth(r: number, clock: number) {
  const beat = 0.3 + 0.7 * Math.abs(Math.sin(clock / 70));
  ctx.strokeStyle = "rgba(0,0,0,.7)";
  ctx.lineWidth = 1.5;
  for (const side of [-1, 1]) {
    ctx.fillStyle = "#d6c7a8";
    ctx.beginPath();
    ctx.ellipse(side * r * 0.65 * beat, -r * 0.25, r * 0.7 * beat, r * 0.6, side * 0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#a8957a";
    ctx.beginPath();
    ctx.ellipse(side * r * 0.45 * beat, r * 0.4, r * 0.45 * beat, r * 0.4, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.fillStyle = "#57493a";
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 0.16, r * 0.6, 0, 0, Math.PI * 2);
  ctx.fill();
}

/** "!loot" with the time bar, the coins and moths in flight, prizes and the tally: drawn over the fighters. */
export function drawLootFront(clock: number) {
  const d = drop;
  if (!d) return;
  const { x, y, closeAt } = place(d, clock),
    h = chestH(),
    landX = d.x * width;
  ctx.save();
  ctx.textAlign = "center";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(0,0,0,.85)";
  if (clock < closeAt) {
    const top = y - h * 1.45,
      barW = size * 1.3,
      left = (closeAt - clock) / Math.max(1, closeAt - d.openedAt);
    ctx.font = "900 26px system-ui, sans-serif";
    ctx.lineWidth = 5;
    ctx.fillStyle = "#fde047";
    outlined("!loot", x, top - 26 + Math.sin(clock / 220) * 2);
    ctx.fillStyle = "rgba(0,0,0,.65)";
    ctx.beginPath();
    ctx.roundRect(x - barW / 2 - 2, top - 18, barW + 4, 9, 4);
    ctx.fill();
    ctx.fillStyle = left > 0.25 ? "#fde047" : "#fb923c";
    ctx.beginPath();
    ctx.roundRect(x - barW / 2, top - 16, barW * clamp(left), 5, 3);
    ctx.fill();
  } else if (clock - closeAt < TALLY_MS) {
    const n = d.seen.size - d.empty,
      k = (clock - closeAt) / TALLY_MS;
    ctx.globalAlpha = k > 0.8 ? (1 - k) / 0.2 : 1;
    ctx.font = "bold 20px system-ui, sans-serif";
    ctx.lineWidth = 4;
    ctx.fillStyle = n ? "#fde047" : "#e2e8f0";
    const tally = n ? `${n} grabbed` : d.empty ? "Nothing inside!" : "Nobody grabbed it";
    outlined(tally, landX, groundY() - size * 1.3 - k * 14);
  }
  ctx.restore();
  const from = { x, y: y - h };
  for (let i = flights.length - 1; i >= 0; i--) {
    const f = flights[i]!, // i counts down over the list
      p = findPlayer(f.userId),
      t = (clock - f.start) / (f.empty ? MOTH_MS : FLIGHT_MS);
    if (!p) {
      notes.push({ text: f.prize, empty: f.empty, start: clock });
      flights.splice(i, 1);
      continue;
    }
    const to = { x: p.x, y: height - FLOOR + p.y - size * (p.grow || 1) };
    if (t >= 1) {
      floatText(p, f.prize, wordColor(f.empty), 2600);
      flights.splice(i, 1);
      continue;
    }
    ctx.save();
    ctx.translate(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t - Math.sin(Math.PI * t) * size * 1.4);
    if (f.empty) {
      ctx.translate(Math.sin(t * 17) * size * 0.18, Math.sin(t * 23) * size * 0.1); // it wanders
      drawMoth(size * 0.24, clock);
    } else coin(ctx, size * 0.16, Math.cos(clock / 60));
    ctx.restore();
  }
  for (let i = notes.length - 1; i >= 0; i--) {
    const n = notes[i]!, // i counts down over the list
      k = (clock - n.start) / NOTE_MS;
    if (k >= 1) {
      notes.splice(i, 1);
      continue;
    }
    ctx.save();
    ctx.globalAlpha = k > 0.75 ? (1 - k) / 0.25 : 1;
    ctx.textAlign = "center";
    ctx.lineJoin = "round";
    ctx.font = "bold 18px system-ui, sans-serif";
    ctx.lineWidth = 4;
    ctx.strokeStyle = "rgba(0,0,0,.85)";
    ctx.fillStyle = wordColor(n.empty);
    outlined(n.text, landX, groundY() - h * 2.4 - k * 30);
    ctx.restore();
  }
}

/** For tests (__arenaDebug): whether a chest is shown, open or leaving, where, and the grabs it has seen. */
export function lootDebug() {
  if (!drop) return { shown: false, open: false, x: 0, grabs: 0, empty: 0, flying: 0 };
  return {
    shown: true,
    open: Date.now() < (drop.closedAt || drop.closesAt),
    x: Math.round(drop.x * width),
    grabs: drop.seen.size,
    empty: drop.empty,
    flying: flights.length,
  };
}
