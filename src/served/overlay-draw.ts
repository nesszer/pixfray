// The frame loop: fighters with their cosmetics, health bars, nameplates, chat bubbles and the announcement lines.
import { createTrail, drawAccessory, drawWinEffect, recolorFilter, TITLES, WIN_EFFECT_MS } from "./cosmetics.ts";
import { drawHat, hatTopY, headFor } from "./hats.ts";
import { accessorySwing, resetPetMotion, stepPeriodMs, updatePetMotion } from "./pet-motion.ts";
import type { DrawnPet, PetMotionOutput } from "./pet-motion.ts";
import { steadyHead } from "./steady-head.ts";
import { recoloredFrame, sweepRecolored } from "./recolor-cache.ts";
import { shockHop, shockRise } from "./overlay-boss-shock.ts";
import { drawLootBack, drawLootFront, lootShowing } from "./overlay-loot.ts";
import {
  bossShowing,
  bossStageJolt,
  bossTextBox,
  drawBossBack,
  drawBossEndText,
  drawBossFront,
  drawBossThrows,
} from "./overlay-boss.ts";
import { createDrawLoop, sceneIdle, setFont, textWidth } from "./overlay-frame.ts";
import { FLASH_FILTER, ghostTrail, showWalk, singlePose, walkIndex } from "./overlay-motion.ts";
import { drawPet, petSpotLayout } from "./pets.ts";
import type { PetSpotLayout } from "./pets.ts";
import { dot } from "./pixels.ts";
import { parseDemoMessage, warnOnce } from "./parse.ts";
import { startBeanDuel } from "./overlay-demo.ts";
import { CHAMPION_NAME, CHAMPION_TITLE, crownTopY, drawCrown } from "./crown.ts";
import type { ArenaDuel } from "./parse.ts";
import { readableColor, truncateText } from "./text.ts";
import {
  arena,
  arenaEnabled,
  clearStage,
  ctx,
  demo,
  DUEL_GROW,
  FLOOR,
  height,
  onWake,
  openDuels,
  overlayHidden,
  players,
  replayRatings,
  size,
  switches,
  width,
} from "./overlay-stage.ts";
import type { Player, WinFx } from "./overlay-stage.ts";
import { frameFor, petArt, sprites } from "./overlay-sprites.ts";
import {
  drawBanners,
  drawEffects,
  drawFloatTexts,
  drawImpacts,
  drawParticles,
  effectCount,
  outlined,
  push,
  pushZoom,
  shakeOffset,
  unzoomBox,
} from "./overlay-fx.ts";
import type { FloatItem } from "./overlay-fx.ts";
import {
  fighterClearY,
  healthTop,
  NAME_FONT,
  overlaps,
  placeLabels,
  TITLE_FONT,
  winBannerBox,
} from "./overlay-labels.ts";
import type { Box, LabelItem } from "./overlay-labels.ts";
import { barRoom, barWidthOf, duelQueues, liveAnnouncements } from "./overlay-duels.ts";
import { duelZones, moveFighter } from "./overlay-move.ts";
import { FROST_FILTER, frozenFighterState, isFighterFrozen } from "./overlay-boss-entrance.ts";
import { updateStatus } from "./overlay-sync.ts";
import { floorGap, separate, stillWalking } from "./crowd.ts";

type Label = LabelItem & { w: number };
type Bubble = { text: string; x: number; top: number; w: number; until: number };

const BUBBLE_H = 25,
  IDLE_CHECK_MS = 250; // how often a stopped loop looks for anything that should start it again
// Big enough for a PC stream with chat open (12 px drew at about 7 there) and for a phone: Tahoma's tall
// letters (on Windows and macOS), a light shade of the chat color (NAME_CONTRAST) and a solid black outline.
const NAME_CONTRAST = 13,
  SMALL_FONT = "bold 14px system-ui, sans-serif",
  ANNOUNCE_FONT = "700 24px system-ui, sans-serif";
let nextTagOrder = 1; // the next tag order number handed to a newly drawn name tag
const reducedMotion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
let trail = createTrail(); // walking trails, in screen space
let lastFrame = performance.now(),
  lastCleanup = 0;

function healthOf(p: Player, duel: ArenaDuel | null) {
  if (!duel || duel.status !== "active") return null;
  const current = Number(duel.hp?.[p.userId]);
  if (!Number.isFinite(current)) return null;
  const max = Number(duel.maxHp?.[p.userId] ?? duel.rules?.maxHp ?? arena.config?.maxHp ?? 100);
  return { current: Math.max(0, current), max: Math.max(1, Number.isFinite(max) ? max : 100) };
}
function drawFallback(p: Player, x: number, y: number, time: number) {
  const step = Math.sin(time * 0.012 + p.phase) * 3;
  ctx.fillStyle = p.color;
  ctx.fillRect(x - 11, y - 31, 22, 22);
  ctx.fillRect(x - 8, y - 12, 6, 12 + step);
  ctx.fillRect(x + 2, y - 12, 6, 12 - step);
  dot(ctx, x, y - 39, 13);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(x + p.direction * 3 - 5, y - 42, 3, 4);
  ctx.fillRect(x + p.direction * 3 + 2, y - 42, 3, 4);
}
function drawHealthBar(
  x: number,
  y: number,
  health: { current: number; max: number },
  s: number,
  barWidth: number,
  lift = 0,
) {
  const left = x - barWidth / 2;
  const top = healthTop(y, s, lift);
  const ratio = Math.max(0, Math.min(1, health.current / health.max));
  ctx.fillStyle = "rgba(9,12,18,.86)";
  ctx.fillRect(left - 2, top - 2, barWidth + 4, 12);
  ctx.fillStyle = ratio > 0.55 ? "#4ade80" : ratio > 0.25 ? "#fbbf24" : "#fb7185";
  ctx.fillRect(left, top, barWidth * ratio, 8);
  ctx.strokeStyle = "rgba(255,255,255,.72)";
  ctx.lineWidth = 1;
  ctx.strokeRect(left, top, barWidth, 8);
  ctx.font = "bold 16px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(0,0,0,.9)";
  ctx.fillStyle = "#e2e8f0";
  outlined(`${Math.round(health.current)}/${Math.round(health.max)}`, x, top - 5);
}
function drawAnnouncement() {
  const lines = liveAnnouncements();
  if (!lines.length || arena.announce === "off") return;
  const above = height - FLOOR - size * DUEL_GROW - 150 - 64; // clear of the win effects and the fighters
  ctx.save();
  setFont(ctx, ANNOUNCE_FONT);
  ctx.textAlign = "center";
  lines.forEach((line, i) => {
    const top = arena.announce === "bottom" ? Math.max(8, above - (lines.length - 1 - i) * 56) : 26 + i * 56;
    const boxWidth = Math.min(width - 24, Math.max(260, textWidth(ctx, ANNOUNCE_FONT, line.text) + 40));
    const left = (width - boxWidth) / 2;
    ctx.fillStyle = "rgba(12,16,25,.82)";
    ctx.fillRect(left, top, boxWidth, 48);
    ctx.strokeStyle = "rgba(255,255,255,.2)";
    ctx.strokeRect(left, top, boxWidth, 48);
    ctx.fillStyle = line.color;
    ctx.fillText(line.text, width / 2, top + 33, boxWidth - 24);
  });
  ctx.restore();
}
// Hit stop: a fighter's animation clock pauses while a blow lands, then the animation carries on where it stopped.
function animClock(p: Player, clock: number) {
  if (!p.stopUntil || clock < p.stopStart) return clock;
  if (clock < p.stopUntil) return p.stopStart;
  if (p.anim && p.anim.until > p.stopStart) {
    const d = p.stopUntil - p.stopStart;
    p.anim = { ...p.anim, start: p.anim.start + d, until: p.anim.until + d };
  }
  p.stopUntil = 0;
  return clock;
}

// Last week's crown race winner: wears the crown in place of a hat, and the nameplate says so.
const isChampion = (p: Player) => arena.championId !== "" && p.userId === arena.championId;
const nameColors = new Map<string, string>(); // chat color -> readable nameplate color, computed once per color
export const nameColor = (color: string) => {
  let out = nameColors.get(color);
  if (out === undefined) {
    if (nameColors.size > 500) nameColors.clear();
    out = readableColor(color, NAME_CONTRAST);
    nameColors.set(color, out);
  }
  return out;
};
// Nameplates and bubbles are laid out after every fighter has moved, so none overlap or leave the screen.
// Name tags go through placeLabels (two rows, sideways nudge, stable order); all black outlines are drawn first and
// then every coloured letter, so no outline covers another name. Bubbles: the oldest keeps its spot, newer ones
// stack up to three high above it, clear of duel health bars. Returns the boxes of the placed bubbles.
export function drawLabels(labels: Label[], bubbles: Bubble[], bars: Box[]): Box[] {
  const result = placeLabels({
    items: labels,
    width,
    size,
    floorY: height - FLOOR,
    measure: (font, text) => textWidth(ctx, font, text),
    nextTagOrder,
  });
  nextTagOrder = result.nextTagOrder;
  for (const l of labels) {
    const p = players.get(l.id);
    if (!p) continue;
    p.tagOrder = result.tagOrder[l.id] ?? 0;
    p.tagLower = result.tagLower[l.id] ?? false;
  }
  ctx.save();
  ctx.textAlign = "center";
  ctx.lineJoin = "round"; // no spikes off a W or an M
  ctx.lineWidth = 4;
  ctx.strokeStyle = "#000";
  for (const pl of result.placed) {
    setFont(ctx, NAME_FONT);
    ctx.lineWidth = 4;
    ctx.strokeText(pl.text, pl.x, pl.y);
  }
  for (const pl of result.placed) {
    if (!pl.titleShown) continue;
    setFont(ctx, TITLE_FONT);
    ctx.lineWidth = 4;
    ctx.strokeText(pl.title, pl.titleX, pl.titleY);
  }
  for (const pl of result.placed) {
    setFont(ctx, NAME_FONT);
    ctx.fillStyle = pl.color;
    ctx.fillText(pl.text, pl.x, pl.y);
  }
  for (const pl of result.placed) {
    if (!pl.titleShown) continue;
    setFont(ctx, TITLE_FONT);
    ctx.fillStyle = pl.titleColor;
    ctx.fillText(pl.title, pl.titleX, pl.titleY);
  }
  setFont(ctx, SMALL_FONT);
  const stacked = [...bars];
  const placedBubbles: Box[] = [];
  for (const b of bubbles.sort((a, c) => a.until - c.until)) {
    const x = Math.max(b.w / 2, Math.min(width - b.w / 2, b.x));
    for (let level = 0; level < 3; level++) {
      const top = b.top - level * (BUBBLE_H + 4),
        box = { lo: x - b.w / 2 - 2, hi: x + b.w / 2 + 2, top, bottom: top + BUBBLE_H };
      if (stacked.some((o) => overlaps(box, o))) continue;
      stacked.push(box);
      placedBubbles.push(box);
      ctx.fillStyle = "rgba(18,18,26,.88)";
      ctx.fillRect(x - b.w / 2, top, b.w, BUBBLE_H);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(b.text, x, top + 18, Math.max(1, b.w - 8));
      break;
    }
  }
  ctx.restore();
  return placedBubbles;
}

// Worn on the face. A drawn knockout frame turns the face where no measure finds it, so these come off until it stands.
const FACE_WEAR = new Set(["glasses", "shades", "monocle", "eyepatch", "mustache", "mask"]);
// Lunge for attacks, knockback for hits and dodges, as a share of the size [normal, heavy]; on top of drawn frames too.
const SWAY: Partial<Record<string, [number, number]>> = {
  attack: [0.3, 0.45],
  hit: [-0.16, -0.3],
  dodge: [-0.4, -0.4],
};
// How far the nearest fighter stands behind this one, in the direction it came from (undefined when none does).
function neighbourBehind(row: number[], x: number, direction: number) {
  let gap: number | undefined;
  for (const other of row) {
    const dist = direction > 0 ? x - other : other - x;
    if (dist > 0 && (gap === undefined || dist < gap)) gap = dist;
  }
  return gap;
}
// Draws one fighter (pets, trail, body, hat, accessory) at its feet position; the canvas state is restored after.
// `behind` is how far the nearest fighter stands behind this one, so a trailing pet knows how much room it has.
// Returns how far the overhead UI must lift (a pet on the head or above) and the top of a worn hat or crown.
function drawFighter(
  p: Player,
  y: number,
  s: number,
  clock: number,
  now: number,
  ac: number,
  moving: boolean,
  behind: number | undefined,
  inDuel = false,
): { overheadLift: number; hatTop: number | null } {
  const ko = p.koUntil > clock;
  const sprite = sprites.get(p.renderAvatar) || sprites.get(p.avatar);
  sprite?.load();
  const anim = p.anim && ac < p.anim.until ? p.anim : null;
  const progress = anim ? (ac - anim.start) / (anim.until - anim.start) : 0;
  const sway = anim && progress > 0 ? SWAY[anim.kind] : undefined;
  const lunge = sway ? Math.sin(progress * Math.PI) * s * sway[anim?.heavy ? 1 : 0] * p.direction : 0;
  const offset = lunge + shakeOffset(p, clock);
  // Each pet keeps the tier written at its own index; the pet color is baked into a cached copy (pets.ts),
  // never run on ctx. Each pet stands on the spot its viewer chose (pet-spots.ts), not in a line.
  const pets: string[] = [],
    tiers: string[] = [];
  if (p.pet) {
    pets.push(p.pet);
    tiers.push(p.petTier);
  }
  for (const [slot, id] of p.morePets.entries()) {
    if (id) {
      pets.push(id);
      tiers.push(p.morePetTiers[slot] ?? ""); // a profile that lists fewer tiers than pets leaves the rest plain
    }
  }
  // The frame this fighter draws, worked out before its pets: a pet on the shoulder, head or above must sit on the
  // drawn head, clearing the hat or weekly crown on it. A single-frame sprite has no drawn walk, idle or strike, so
  // overlay-motion.ts poses it. Every fighter's box lands on whole pixels: between two, unsmoothed pixel art drops
  // and doubles other columns on each frame, and a slow walk shimmers.
  const frozen = switches.overlayFx && isFighterFrozen(p, clock);
  const picked = sprite?.loaded ? frameFor(sprite, p, ac, moving) : null;
  const drawn = picked?.drawn;
  const single = sprite ? sprite.mode === "single" || sprite.frames.length === 1 : false;
  const walking =
    sprite && picked
      ? showWalk({ ready: Boolean(sprite.walk?.ready), moving, ko, striking: Boolean(anim && progress > 0), y: p.y })
      : false;
  const image = sprite && picked ? (walking && sprite.walk ? sprite.walk.image : sprite.image) : undefined;
  const frame =
    sprite && picked
      ? walking && sprite.walk
        ? sprite.walk.frames[walkIndex(ac + p.phase)]! // !: walk has 4 frames
        : picked.frame
      : undefined;
  const pose =
    sprite && picked && single && !drawn
      ? singlePose({
          t: ac,
          phase: p.phase,
          moving,
          anim,
          progress,
          direction: p.direction,
          s,
          ko,
          walkFrames: walking,
        })
      : null;
  const h0 = sprite && frame ? s * (sprite.fit || 1) : 0,
    w0 = frame ? (h0 * frame.w) / frame.h : 0;
  const h = Math.round(h0 * (pose?.scaleY ?? 1)),
    w = Math.round(w0 * (pose?.scaleX ?? 1)),
    left = -Math.round(w / 2);
  const champion = isChampion(p);
  const hasLook = Boolean(pets.length || p.hat || p.accessory || champion);
  const steady = hasLook && sprite?.loaded && image && frame ? steadyHead(sprite, image, frame) : undefined;
  const still = Boolean(reducedMotion?.matches);
  const stepMs = stepPeriodMs({
    walkSheet: walking && Boolean(sprite?.walk),
    walkFrames: sprite?.animations.walk?.length || (!single ? (sprite?.frames.length ?? 0) : 0),
    fps: sprite?.fps ?? 8,
  });
  const groundY = y - p.y;
  const feetX = Math.round(p.x + offset + (pose?.dx ?? 0));
  const feetY = Math.round(y + (pose?.dy ?? 0));
  const koTheta =
    ko && !drawn ? (-p.direction * Math.min(1, (clock - (p.koStart || clock - 400)) / 400) * Math.PI) / 2 : 0;
  const theta = koTheta + (pose?.tilt ?? 0);
  let head: { cx: number; w: number; neckY: number } | undefined;
  let topClearY: number | undefined;
  if (pets.length && sprite && image && frame) {
    const measured = headFor(image, frame, steady ?? sprite.head);
    const bareTopY = feetY - h + measured.top * h,
      headW = (measured.right - measured.left) * w;
    head = {
      cx: feetX + p.direction * (left + ((measured.left + measured.right) / 2) * w),
      w: headW,
      neckY: Math.min(feetY - h + h * 0.72, bareTopY + headW * 0.95),
    };
    topClearY = champion
      ? feetY +
        crownTopY(
          image,
          frame,
          left,
          -h,
          w,
          h,
          steady ?? sprite.head,
          steady ? { image, frame } : { image: sprite.image, frame: sprite.frames[0] ?? frame },
        )
      : p.hat
        ? feetY + hatTopY(p.hat, measured, left, -h, w, h)
        : bareTopY;
  }
  let hatTop: number | null = null;
  const activeFloat = Boolean(p.floatText && clock < p.floatText.until) || Boolean(p.die && clock < p.die.until);
  if ((champion || p.hat) && activeFloat && sprite && image && frame) {
    const measured = headFor(image, frame, steady ?? sprite.head);
    hatTop = champion
      ? feetY +
        crownTopY(
          image,
          frame,
          left,
          -h,
          w,
          h,
          steady ?? sprite.head,
          steady ? { image, frame } : { image: sprite.image, frame: sprite.frames[0] ?? frame },
        )
      : feetY + hatTopY(p.hat, measured, left, -h, w, h);
  }
  const tint = recolorFilter(p.petColor) || "none";
  const drawMotionPet = (drawnPet: DrawnPet) => {
    const pet = pets[drawnPet.slot];
    if (!pet) return;
    drawPet(ctx, petArt(pet), drawnPet.x, drawnPet.baseY, drawnPet.height, {
      facing: drawnPet.facing,
      t: clock + p.phase + drawnPet.clock,
      moving: drawnPet.moving,
      tier: tiers[drawnPet.slot] || "",
      tint,
      spot: drawnPet.spot,
      fighterSize: s,
      still: still || drawnPet.grounded,
      hop: drawnPet.hop,
      lift: drawnPet.lift,
    });
    // A pet draws from one cached frame; this zero-area fill marks its top edge for the layout boxes without ink.
    ctx.fillRect(Math.round(drawnPet.x), Math.round(drawnPet.baseY - drawnPet.height), 0, 0);
  };
  let layout: PetSpotLayout | null = null;
  let motion: PetMotionOutput | null = null;
  if (pets.length) {
    layout = petSpotLayout(pets.length, {
      x: p.x,
      y,
      direction: p.direction,
      size: s,
      width,
      spots: p.petSpots,
      head,
      topClearY,
      behindGap: behind,
      inDuel,
      // Flying pets (the flying built-ins, or a legendary tier) hover in place of hopping; drawPet lifts them by spot.
      flying: pets.map((pet, slot) => tiers[slot] === "legendary" || pet === "dragon" || pet === "phoenix"),
    });
    motion = updatePetMotion({
      key: p,
      layout,
      petIds: pets,
      x: p.x,
      groundY,
      jumpY: p.y,
      feetX,
      feetY,
      theta,
      direction: p.direction,
      size: s,
      width,
      topClearY: topClearY ?? y - s,
      clock,
      ac,
      phase: p.phase,
      moving,
      stepMs,
      anim,
      ko,
      koStart: p.koStart ?? clock,
      still,
    });
    for (const drawnPet of motion.back) drawMotionPet(drawnPet); // far, then behind: before the fighter
  }
  if (p.trail && moving && !ko) trail.spawn(p.key, p.trail, p.x, y, s, p.direction, clock);
  ctx.save();
  if (sprite?.loaded && image && frame) {
    ctx.translate(Math.round(p.x + offset + (pose?.dx ?? 0)), Math.round(y + (pose?.dy ?? 0)));
    if (ko && !drawn) {
      const fall = Math.min(1, (clock - (p.koStart || clock - 400)) / 400);
      ctx.globalAlpha = 0.55;
      ctx.rotate((-p.direction * fall * Math.PI) / 2);
    }
    const flash = pose
      ? pose.flash && FLASH_FILTER[pose.flash]
      : anim?.kind === "hit" && progress > 0 && progress < 0.6
        ? FLASH_FILTER.hit
        : anim?.kind === "attack" && !drawn && progress > 0
          ? "brightness(1.35)"
          : "";
    // The recolor and the hit flash tint the body only, from a cached tinted frame: ctx.filter on the stage costs a
    // filter pass over the whole 1920x1080 canvas, felt on stream as a hitch on every hit. A cape hangs behind the body.
    const body = frozen
      ? recoloredFrame(image, frame, "", FROST_FILTER)
      : recoloredFrame(image, frame, p.recolor, flash);
    const drawBody = (x: number) => {
      if (body) ctx.drawImage(body, 0, 0, body.width, body.height, x, -h, w, h);
      else ctx.drawImage(image, frame.x, frame.y, frame.w, frame.h, x, -h, w, h);
    };
    // Heavy-strike afterimages trail behind the body (fx=off or the Hit effects switch off hides them); they reuse
    // the cached body canvas and add no particles, so effectCount() and the idle loop don't change. Drawn before the
    // lean, so they stay upright on the floor line instead of rising along the tilted body's axis.
    if (switches.overlayFx && pose?.ghosts) {
      const alpha = ctx.globalAlpha;
      for (const ghost of ghostTrail(pose.ghosts, lunge, p.direction)) {
        ctx.save();
        ctx.globalAlpha = alpha * ghost.alpha;
        ctx.translate(ghost.dx, 0);
        ctx.scale(p.direction, 1);
        drawBody(left);
        ctx.restore();
      }
    }
    if (pose?.tilt) ctx.rotate(pose.tilt); // around the feet, in screen space: positive leans right
    ctx.scale(p.direction, 1); // sources face right; mirror left walking
    const swing = p.accessory
      ? accessorySwing(p.accessory, { ac, clock, phase: p.phase, stepMs, moving, anim, progress, ko, still })
      : undefined;
    const look = { headHint: steady ?? sprite.head, t: clock + p.phase, moving, swing };
    const place = [image, frame, left, -h, w, h] as const; // as const: a fixed tuple spread into the draw calls
    const standing = steady ? { image, frame } : { image: sprite.image, frame: sprite.frames[0] ?? frame };
    if (champion) drawCrown(ctx, "glow", ...place, steady ?? sprite.head, standing, clock);
    if (p.accessory) drawAccessory(ctx, p.accessory, ...place, { ...look, layer: "back" });
    drawBody(left);
    if (champion) drawCrown(ctx, "crown", ...place, steady ?? sprite.head, standing, clock);
    else if (p.hat) drawHat(ctx, p.hat, ...place, steady ?? sprite.head);
    if (p.accessory && !(ko && drawn && FACE_WEAR.has(p.accessory))) drawAccessory(ctx, p.accessory, ...place, look);
  } else if (!sprite || sprite.failed) {
    if (ko) ctx.globalAlpha = 0.5;
    ctx.translate(p.x + offset, y);
    ctx.scale(p.grow ?? 1, p.grow ?? 1); // draw() sets grow before it draws the fighter
    drawFallback(p, 0, 0, now);
  }
  ctx.restore();
  if (motion) for (const drawnPet of motion.front) drawMotionPet(drawnPet); // shoulder, head, above, front: after the fighter
  return { overheadLift: motion ? motion.overheadLift : 0, hatTop };
}

function draw(now: number) {
  if (demoPaused) return loop.stop();
  if (overlayHidden()) {
    clearStage();
    return loop.stop();
  }
  if (demo && now - lastFrame < 30) {
    scheduleFrame(draw);
    return;
  }
  const dt = Math.min(0.05, Math.max(0, (now - lastFrame) / 1000));
  lastFrame = now;
  const clock = Date.now();
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  const jolt = bossStageJolt(clock);
  if (jolt) ctx.translate(0, jolt);
  const zoom = pushZoom(clock);
  if (push && zoom !== 1) {
    ctx.translate(push.x, push.y);
    ctx.scale(zoom, zoom);
    ctx.translate(-push.x, -push.y);
  }
  if (clock - lastCleanup > 1000) {
    for (const [key, p] of players) if (!p.fromArena && clock - p.lastSeen > 600000) players.delete(key);
    lastCleanup = clock;
    updateStatus();
  }
  const labels: Label[] = [],
    bubbles: Bubble[] = [],
    bars: Box[] = [],
    dice: Box[] = [],
    healthBars: {
      x: number;
      y: number;
      health: { current: number; max: number };
      s: number;
      barWidth: number;
      overheadLift: number;
    }[] = [],
    floats: FloatItem[] = [],
    floatBanners: Box[] = [],
    bubbleBanners: Box[] = [],
    wins: { fx: WinFx; x: number; y: number; s: number }[] = [];
  trail.draw(ctx, clock); // behind every fighter
  drawLootBack(clock);
  drawBossBack(clock);
  // One look-up of the open duels for the whole frame: scanning them per fighter grew with fighters times duels.
  const open = openDuels();
  const everyone = [...players.values()];
  const byId = new Map<string, Player>();
  const duelOf = new Map<string, ArenaDuel>();
  if (open.length) {
    for (const p of everyone) if (p.userId && !byId.has(p.userId)) byId.set(p.userId, p);
    for (const d of open) for (const id of [String(d.a), String(d.b)]) if (!duelOf.has(id)) duelOf.set(id, d); // the first match, as duelFor
  }
  const zones = duelZones(open, byId);
  // Everyone moves first; then fighters standing inside a neighbour drift apart. Duelists sit out the push entirely
  // (their duel zone already walks bystanders clear); knocked-out and held fighters stay put but still push their neighbours. A free fighter
  // draws walking only while it really moves once pushed (stillWalking), so one the crowd holds in place stands.
  type Entry = {
    p: Player;
    duel: ArenaDuel | null;
    moving: boolean;
    from: number;
    x: number;
    fixed: boolean;
  };
  const crowd: Entry[] = [];
  const free: Entry[] = [];
  for (const p of everyone) {
    const duel = (arenaEnabled && p.userId && duelOf.get(p.userId)) || null;
    const from = p.x;
    const moving = moveFighter(p, duel, clock, dt, { zones, everyone, byId });
    const entry = {
      p,
      duel,
      moving,
      from,
      x: p.x,
      fixed: p.koUntil > clock || p.holdUntil > clock || isFighterFrozen(p, clock),
    };
    crowd.push(entry);
    if (!duel) free.push(entry);
  }
  const room = barRoom(); // the meeting points stand still from here on
  const left = Math.min(size / 2, width / 2);
  const right = Math.max(left, width - size / 2);
  separate(free, { minGap: floorGap(width, size, players.size), step: Math.min(1, dt * 6), left, right });
  for (const e of free) e.moving = stillWalking(e.p, e.x - e.from, dt) && e.moving;
  // Where everyone stands once pushed, sorted once for the frame: a pet pack shortens rather than walk through the
  // fighter standing behind its own.
  const row = crowd.map((e) => e.x).sort((a, b) => a - b);
  for (const { p, duel, moving, x } of crowd) {
    p.x = x;
    const y = height - FLOOR + p.y - shockHop(p, clock);
    const grow = duel?.status === "active" || p.bigUntil > clock ? DUEL_GROW : 1;
    p.grow = (p.grow || 1) + (grow - (p.grow || 1)) * Math.min(1, dt * 6);
    const s = size * p.grow;
    const fz = frozenFighterState(p);
    const ac = fz && clock < fz.until ? fz.start : animClock(p, clock);
    const drawn = drawFighter(
      p,
      y,
      s,
      clock,
      now,
      ac,
      moving,
      neighbourBehind(row, x, p.direction),
      duel?.status === "active",
    );
    const overheadLift = drawn.overheadLift;
    const champion = isChampion(p);
    const health = healthOf(p, duel);
    const clearY = fighterClearY(y, s, overheadLift, Boolean(health), drawn.hatTop);
    drawEffects(p, p.x, y, clock, s, ac, clearY);
    if (p.die && clock < p.die.until) {
      dice.push({ lo: p.x - 24, hi: p.x + 24, top: clearY - 50, bottom: clearY - 2 });
    }
    if (p.floatText && clock < p.floatText.until) {
      floats.push({
        ft: p.floatText,
        x: p.x,
        clearY,
        healthTopY: health ? healthTop(y, s, overheadLift) : null,
        barHalfW: health ? barWidthOf(s, room) / 2 : 0,
        rise: shockRise(p, clock),
      });
    }
    if (health) {
      const barWidth = barWidthOf(s, room);
      healthBars.push({ x: p.x, y, health, s, barWidth, overheadLift });
      const half = barWidth / 2 + 4; // the bar and its "hp/max" text: bubbles stay clear
      const barTop = healthTop(y, s, overheadLift) - 20;
      bars.push({ lo: p.x - half, hi: p.x + half, top: barTop, bottom: barTop + 32 });
    }
    const shownElo = replayRatings(p.userId)?.before ?? p.arenaProfile?.elo;
    const ranked = p.arenaProfile?.registered;
    const text = ranked && Number.isFinite(Number(shownElo)) ? `${p.label} · ${Math.round(Number(shownElo))}` : p.label;
    p.labelWidth = textWidth(ctx, NAME_FONT, text); // measured once per text, not every frame
    const title = champion ? CHAMPION_TITLE : ranked ? TITLES[p.title] || "" : "";
    labels.push({
      id: p.key,
      text,
      shortName: p.label,
      color: champion ? CHAMPION_NAME : nameColor(p.color),
      x: p.x,
      w: p.labelWidth,
      duelist: Boolean(duel),
      lastSeen: p.lastSeen,
      tagOrder: p.tagOrder ?? 0,
      tagLower: Boolean(p.tagLower),
      title,
      titleColor: champion ? CHAMPION_NAME : "#fde68a",
    });
    let ribbonK: number | null = null;
    if (p.winFx && clock - p.winFx.start < WIN_EFFECT_MS) {
      wins.push({ fx: p.winFx, x: p.x, y, s });
      if (p.winFx.id === "banner") {
        ribbonK = (clock - p.winFx.start) / WIN_EFFECT_MS;
        const banner = winBannerBox(p.x, y, s);
        floatBanners.push(banner);
        if (ribbonK <= 0.8) bubbleBanners.push(banner);
      }
    } else p.winFx = null;
    if (p.text && clock < p.bubbleUntil && !health) {
      if (p.shortFor !== p.text) {
        p.shortFor = p.text;
        p.short = truncateText(p.text, 38, "…"); // cut once per message, by whole characters
      }
      const w = Math.min(width, textWidth(ctx, SMALL_FONT, p.short) + 16);
      let bubbleTop = overheadLift > 0 ? Math.max(4, y - s - 33 - overheadLift) : y - s - 33;
      if (ribbonK !== null) {
        const lifted = y - 1.67 * s - 4 - BUBBLE_H;
        const share = ribbonK <= 0.8 ? 1 : (1 - ribbonK) / 0.2;
        bubbleTop = Math.max(4, bubbleTop + (Math.min(bubbleTop, lifted) - bubbleTop) * share);
      }
      bubbles.push({ text: p.short, x: p.x, top: bubbleTop, w, until: p.bubbleUntil });
    }
  }
  drawBossThrows(clock);
  drawParticles(clock, dt);
  drawImpacts(clock, dt);
  for (const w of wins) drawWinEffect(ctx, w.fx.id, w.x, w.y, w.s, (clock - w.fx.start) / WIN_EFFECT_MS, w.fx.seed);
  for (const hb of healthBars) drawHealthBar(hb.x, hb.y, hb.health, hb.s, hb.barWidth, hb.overheadLift);
  const placedBubbles = drawLabels(labels, bubbles, [...bars, ...bubbleBanners]);
  const bossBox = bossTextBox(clock);
  const avoidBox = bossBox && push && zoom !== 1 ? unzoomBox(bossBox, push, zoom) : bossBox;
  drawFloatTexts(floats, [...bars, ...dice, ...floatBanners], placedBubbles, clock, avoidBox);
  drawLootFront(clock);
  drawBossFront(clock, false);
  drawBanners(clock);
  ctx.restore();
  drawBossEndText(clock);
  drawAnnouncement();
  sweepRecolored(clock); // after drawing, so nothing on stage goes when a hidden tab comes back
  // An empty, still stage stops asking for frames (the canvas stays as cleared); wake() or the idle check restarts it.
  loop.next();
}

const scene = () => ({
  demo,
  fighters: players.size,
  trail: trail.size,
  effects: effectCount(),
  announcements: arena.announce === "off" ? 0 : liveAnnouncements().length,
  queued: duelQueues.size,
  loot: lootShowing(),
  boss: bossShowing(),
  push: push !== null,
});

// The demo embedded on the site (?demo=1) draws at 30 fps and stops while its page scrolls it out of view (the page
// posts { demoPaused }); the overlay on stream keeps the full frame rate.
let demoPaused = false;
let frameToken = 0;
function scheduleFrame(next: (now: number) => void) {
  const token = ++frameToken;
  requestAnimationFrame((now) => {
    if (token === frameToken) next(now);
  });
}
// Stops on an idle stage (overlay-frame.ts). The idle check is the backstop: anything that came on stage without a
// wake() (a timer in a module, say) starts it within IDLE_CHECK_MS.
const loop = createDrawLoop({
  draw,
  idle: () => !demo && sceneIdle(scene()),
  paused: () => demoPaused || overlayHidden(),
  frame: scheduleFrame,
  later: (check, ms) => setTimeout(check, ms),
  cancel: (timer) => clearTimeout(timer),
  onWake: () => (lastFrame = performance.now()),
  onIdleCheck: () => {
    sweepRecolored(Date.now());
    if (Date.now() - lastCleanup <= 1000) return;
    lastCleanup = Date.now();
    updateStatus();
  },
  checkMs: IDLE_CHECK_MS,
});
const wake = loop.wake;
/** Stops the draw loop and clears the stage while the overlay is hidden. */
export function stopHiddenDraw() {
  resetPetMotion();
  frameToken++;
  trail = createTrail();
  clearStage();
  loop.stop();
}
export function startDrawing() {
  if (demo)
    addEventListener("message", (e) => {
      if (e.origin !== location.origin) return; // another site's message: not for the demo
      const message = parseDemoMessage(e.data);
      if (!message) return; // not the demo's message (an extension's, say)
      if (!message.ok) return warnOnce("a demo message", message.error);
      if ("demoDuel" in message.value) {
        // the test chat on the site asks for a duel; only the page that embeds the demo may ask
        if (e.source === window.parent) startBeanDuel();
        return wake();
      }
      demoPaused = message.value.demoPaused;
      if (!demoPaused) wake();
    });
  onWake(wake);
  if (overlayHidden()) {
    clearStage();
    loop.stop();
  } else scheduleFrame(draw);
}
