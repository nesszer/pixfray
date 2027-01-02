// The overlay's link options, its canvas and the roster: who stands on stage, and the duels they are in.
import { channelKey, effectiveSize, parseCap, parseSize, sanitizeColor } from "./text.ts";
import { parseCosmeticSettings, warnOnce } from "./parse.ts";
import type { ArenaChat, ArenaConfig, ArenaDuel, ArenaProfile, CosmeticField, CosmeticSettings } from "./parse.ts";
import { canWear, ids } from "./overlay-sprites.ts";
import { openSpot, stageFit } from "./crowd.ts";
import { pickAvatar } from "./lookalikes.ts";
import { switchMap, switchOn } from "./switches.ts";

const params = new URLSearchParams(location.search);
export const demo = params.get("demo") === "1";
export const arenaEnabled = params.get("arena") === "1";
export const arenaDemo = arenaEnabled && demo;
// overlay.html?preview=1 (the link the setup page's "Open live overlay" opens): a browser tab that connects as a viewer, not OBS.
export const preview = params.get("preview") === "1";
// overlay.html?...&key=<key> (the streamer's copied link): the per-channel overlay key for a protected OBS slot.
export const overlayKey = params.get("key") || "";
// The Control room tab embeds ?preview=1 in an iframe, where the streamer watches their own overlay, so it must stay
// silent. mute=1 silences any page, and a preview loaded inside a frame is silent on its own.
let inFrame = false;
try {
  inFrame = window.self !== window.top;
} catch {
  inFrame = true; // a cross-origin frame blocks the read, which means it is framed
}
export const mutedPreview = params.get("mute") === "1" || (preview && inFrame);
export const debug = params.get("debug") === "1";
export const urlSize = parseSize(params.get("size"));
export let size = effectiveSize(urlSize, undefined);
/** The link's value for each overlay switch (switches.ts), e.g. bubbles=0; null when the link doesn't say. */
export const switchParams = switchMap((s) => params.get(s.param));
/**
 * Each overlay switch as it stands now: settled by the link's value and the channel setting (switchOn). Seeded from
 * the link; acceptArenaSnapshot (overlay-sync.ts) updates it from every snapshot. overlayChatText (off unless the
 * link has chat=1 or the channel turned it on) shows chat messages, overlayBubbles off hides win taunts, overlayFx off stops drawing hit glow, sparks, shake and the knockout push-in, and
 * overlaySound (off unless the link has sound=1 or the channel turned it on) plays the duel blips.
 */
export const switches = switchMap((s) => switchOn(switchParams[s.key], undefined, s));
/** Chat messages show over fighters: the switch is on, and the link has no bubbles=0, which hides every bubble. */
export const chatTextShown = () => switches.overlayChatText && switchParams.overlayBubbles !== "0";
/** The first arena snapshot has settled the switches (always true without an arena or in the demo). */
export let arenaSettled = !arenaEnabled || arenaDemo;
export function setArenaSettled(v: boolean) {
  arenaSettled = v;
}
/** Hidden on stream: the Show overlay switch is off, show=0 is in the link, or the first snapshot hasn't settled yet. */
export const overlayHidden = () => !demo && (!switches.overlayShown || (arenaEnabled && !arenaSettled));
export const urlCap = parseCap(params.get("cap"));
export const urlBossSounds = params.get("bosssounds"); // a style of boss-sound-styles.ts, for that link alone
// includes() is handed the raw values (null or undefined when unset) and lets only these three strings through
export const ANNOUNCE: (string | null | undefined)[] = ["off", "top", "bottom"];
export const status = document.querySelector<HTMLElement>("#status");
export const stage = document.querySelector<HTMLCanvasElement>("#stage")?.getContext("2d") ?? null;
// !: the entry (overlay.ts) stops before anything draws when there is no stage
export const ctx = stage!;

export const OPEN = new Set(["pending", "active"]);
// Pets behind the lead, in slot order: matching MAX_MORE_PETS in server/pet-pack.ts.
export const MAX_MORE_PETS = 2;
export const KO_HOLD_MS = 2500; // how long the loser stays down after a replayed knockout
export const DUEL_GROW = 1.5; // fighters stand this much bigger while they duel
export const FLOOR = 46; // the one floor line everyone stands on; two rows of nameplates fit under the feet

/** The arena as the snapshots and connections report it; overlay-sync.ts writes it. */
export const arena: {
  chat: ArenaChat | null;
  transport: string;
  /** This overlay's own chat connection. */
  connection: string;
  config: ArenaConfig;
  revision: number | null;
  duels: ArenaDuel[];
  paused: boolean;
  /** Most characters on screen: the lower of ?cap= and the channel setting. */
  cap: number;
  /** The duel banner (off, top or bottom): the channel setting wins; ?announce= covers the demo and the first moment. */
  announce: string | null | undefined;
  /** The weekly crown holder's user id; "" for none. overlay-sync.ts writes it from the snapshot's crown field. */
  championId: string;
} = {
  chat: null,
  transport: arenaDemo ? "demo" : "connecting",
  connection: demo ? "demo" : "connecting",
  config: { maxHp: 100 },
  revision: null,
  duels: [],
  paused: false,
  cap: urlCap,
  announce: ANNOUNCE.includes(params.get("announce")) ? params.get("announce") : "off",
  championId: "",
};

export type Span = { start: number; until: number };
type Anim = Span & { kind: string; heavy?: boolean };
export type WinFx = { id: string; start: number; seed: number };
/** A character on stage. spawn builds it; applyArenaProfile fills the profile fields right after; the rest start unset. */
export type Player = Record<CosmeticField, string> & {
  key: string;
  userId: string;
  label: string;
  chatLabel: string;
  x: number;
  speed: number;
  direction: number;
  y: number;
  vy: number;
  avatar: string;
  color: string;
  chatColor: string | null;
  lastJump: number;
  phase: number;
  lastSeen: number;
  anim: Anim | null;
  fromArena?: boolean;
  arenaProfile?: ArenaProfile | null;
  renderAvatar: string;
  defaultAbility: string;
  hat: string;
  pet: string;
  petTier: string;
  /** The pets behind the lead, in slot order (max MAX_MORE_PETS), each with its tier at the same index ("" when unknown). */
  morePets: string[];
  morePetTiers: string[];
  /** The chosen spot of each brought pet, in place order (lead, then followers); empty means nobody chose. */
  petSpots: string[];
  // Timers: unset (undefined) until first set, which every comparison reads as not running.
  koUntil: number;
  koHoldUntil: number;
  bigUntil: number;
  holdUntil: number;
  stopStart: number;
  stopUntil?: number;
  bubbleUntil: number;
  koStart?: number;
  turnedAt?: number;
  goal?: number | undefined; // the spot it strolls to next (crowd.ts walkStep)
  restUntil?: number;
  pace?: number; // real speed after the push-apart, smoothed (crowd.ts stillWalking)
  lastReaction?: number;
  die?: Span & { value: number };
  fx?: Span & { look: string };
  parry?: Span;
  whoosh?: Span;
  shake?: Span & { mag: number };
  floatText?: {
    text: string;
    color: string;
    life: number;
    until: number;
    extraLift?: number;
    side?: 1 | -1;
    slot?: { x: number; y: number };
  };
  tagOrder?: number;
  tagLower?: boolean;
  winFx?: WinFx | null;
  grow?: number;
  labelWidth?: number;
  text?: string | undefined;
  messageId?: string;
  shortFor?: string;
  /** The bubble text cut to fit, set from `text` before it is read. */
  short: string;
};
export type Meet = { x: number; gap: number; aLeft: boolean; speed?: number; walkMs?: number };

export let width = 1;
export let height = 1;
// Stage units per screen pixel: 2 draws the stage twice as large, which the welcome duel uses to zoom in.
export let zoom = 1;
export function setZoom(next: number) {
  zoom = next;
  resize();
}
export function resize() {
  if (!stage) return;
  width = Math.max(1, innerWidth / zoom);
  height = Math.max(1, innerHeight / zoom);
  const ratio = Math.min(devicePixelRatio || 1, 2);
  ctx.canvas.width = Math.round(Math.max(1, innerWidth) * ratio);
  ctx.canvas.height = Math.round(Math.max(1, innerHeight) * ratio);
  ctx.canvas.style.width = `${Math.max(1, innerWidth)}px`;
  ctx.canvas.style.height = `${Math.max(1, innerHeight)}px`;
  ctx.setTransform(ratio * zoom, 0, 0, ratio * zoom, 0, 0);
  ctx.imageSmoothingEnabled = false;
  clampPlayersX();
  trimToCap(); // a narrower window holds fewer fighters
  wake(); // the resized canvas is blank until the next frame
}
function clampPlayersX() {
  const left = Math.min(size / 2, width / 2);
  const right = Math.max(left, width - size / 2);
  for (const p of players.values()) p.x = Math.max(left, Math.min(right, p.x));
}
// The channel's character size (overlaySize) settles against the link's ?size=: a link with a size keeps it.
// Returns true when the size changed so the caller can refit duels and the welcome zoom.
export function setSize(serverSize: unknown): boolean {
  const next = effectiveSize(urlSize, serverSize);
  if (next === size) return false;
  size = next;
  clampPlayersX();
  trimToCap();
  wake();
  return true;
}

/** Clears the whole stage canvas to transparent pixels (hidden overlay). */
export function clearStage() {
  if (!stage) return;
  stage.save();
  stage.setTransform(1, 0, 0, 1, 0, 0);
  stage.clearRect(0, 0, stage.canvas.width, stage.canvas.height);
  stage.restore();
}
/** Puts every fighter back to a plain standing pose, dropping animations, effects and bubbles. */
export function resetPlayerPoses() {
  for (const p of players.values()) {
    p.anim = null;
    p.y = 0;
    p.vy = 0;
    p.grow = 1;
    p.bigUntil = 0;
    p.holdUntil = 0;
    p.koHoldUntil = 0;
    p.stopStart = 0;
    p.stopUntil = 0;
    delete p.die;
    delete p.fx;
    delete p.parry;
    delete p.whoosh;
    delete p.shake;
    delete p.floatText;
    p.winFx = null;
    p.text = "";
    p.bubbleUntil = 0;
    p.tagOrder = 0;
    p.tagLower = false;
  }
}

export let channel = "";
let storageKey = "";
// as: Object.create(null) has no prototype, so a login like "__proto__" is a plain key
export let settings = Object.create(null) as CosmeticSettings;
// Without ?channel= (OBS links always have it) the overlay shows the site's default channel, which /api/channels
// names. The demo makes no API calls.
export async function configure() {
  channel =
    channelKey(params.get("channel")) ||
    (demo
      ? ""
      : await fetch("/api/channels")
          .then((r) => r.json())
          .then((j) => String(j.defaultChannel || ""))
          .catch(() => "")) ||
    "demo";
  storageKey = `mini-chat:cosmetics:${channel}`;
  try {
    const saved = parseCosmeticSettings(localStorage.getItem(storageKey));
    if (saved.ok) settings = saved.value;
    else warnOnce("the saved chat looks", saved.error);
  } catch {} // OBS may disable local storage
}
export function persist() {
  // Bound storage so chat activity cannot grow an unlimited local profile file.
  const keys = Object.keys(settings);
  for (const key of keys.slice(0, Math.max(0, keys.length - 1000))) delete settings[key];
  try {
    localStorage.setItem(storageKey, JSON.stringify(settings));
  } catch {} // storage is optional
}

// The draw loop (overlay-draw.ts) stops while the stage is empty and still; whatever puts something on it calls wake().
let waker = () => {};
export const onWake = (fn: () => void) => {
  waker = fn;
};
export const wake = () => waker();

export const players = new Map<string, Player>();
export const profilesById = new Map<string, ArenaProfile>();
export const meetPoints = new Map<string, Meet>();
// A quick duel is over on the server before the overlay sees it, so the overlay replays it from its events:
// duel id -> an active duel whose hp follows the duel_action events until duel_completed.
export const replays = new Map<string, ArenaDuel>();
export const openDuels = () => [
  ...replays.values(),
  ...arena.duels.filter((duel) => OPEN.has(duel?.status) && !replays.has(duel.id)),
];
export const inReplay = (p: Player) =>
  [...replays.values()].some((d) => String(d.a) === p.userId || String(d.b) === p.userId);
// The state already holds the new Elo; during a replay the nameplate shows the Elo from before the duel.
export const replayRatings = (id: string) => {
  for (const d of replays.values()) if (!d.ratings) d.ratings = arena.duels.find((x) => x.id === d.id)?.ratings || null;
  for (const d of replays.values()) if (d.ratings?.[id]) return d.ratings[id];
  return null;
};
export function findPlayer(userId: unknown) {
  if (userId === null || userId === undefined || userId === "") return null;
  for (const p of players.values()) if (p.userId === String(userId)) return p;
  return null;
}
export function duelFor(p: Player) {
  if (!arenaEnabled || !p.userId) return null;
  return openDuels().find((duel) => String(duel.a) === p.userId || String(duel.b) === p.userId) || null;
}
// Over the cap the stage keeps the most recent chatters and never touches a fighter (open duel or replay). A profile
// sent off stage is remembered with its server lastSeen, so the next snapshot doesn't bring it straight back.
const isFighter = (p: Player) => inReplay(p) || duelFor(p) !== null;
export const droppedAt = new Map<string, number>(); // userId -> the profile's server lastSeen when it left the stage
// remember=false (the stage cap shrank, nobody took the place) lets a later snapshot bring it back as room frees.
export function dropPlayer(p: Player, remember = true) {
  players.delete(p.key);
  if (remember && p.userId) droppedAt.set(p.userId, Number(profilesById.get(p.userId)?.lastSeen) || 0);
  if (droppedAt.size > 2000) droppedAt.delete(droppedAt.keys().next().value!); // over 2000 entries, so a first one exists
}
// Most fighters on stage now: the link and channel limit (arena.cap), or fewer when the stage is too narrow to hold
// them side by side at this size (crowd.ts). The rest wait off stage and come back by recency as room frees.
export const stageCap = () => Math.min(arena.cap, stageFit(width, size));
// Over the stage cap (a lower limit or a narrower window) the longest-quiet chatters go off first; fighters stay.
// They aren't remembered in droppedAt: the snapshot fill stops at the cap, so they come back only once the stage
// holds more again (a wider window or a higher limit).
export function trimToCap() {
  const cap = stageCap();
  if (players.size <= cap) return;
  const quiet = [...players.values()].filter((p) => !isFighter(p)).sort((a, b) => a.lastSeen - b.lastSeen);
  for (const p of quiet) {
    if (players.size <= cap) break;
    dropPlayer(p, false);
  }
}
// A real chat join sends off the least recently active non-fighter; false if everyone on stage is fighting.
function makeRoom() {
  if (players.size < stageCap()) return true;
  let oldest: Player | null = null;
  for (const q of players.values()) if (!isFighter(q) && (!oldest || q.lastSeen < oldest.lastSeen)) oldest = q;
  if (!oldest) return false;
  dropPlayer(oldest);
  return true;
}
export function spawn(key: string, init: Partial<Player>) {
  if (!makeRoom()) return null;
  const saved = settings[key] && typeof settings[key] === "object" ? settings[key] : {};
  // as: applyArenaProfile fills the profile fields right after every spawn; the timers stay undefined until set
  const p = {
    key,
    userId: "",
    label: key,
    chatLabel: key,
    // the most open spot, so a new fighter doesn't walk on inside someone else
    x: openSpot(
      [...players.values()].map((q) => q.x),
      size / 2,
      Math.max(size / 2, width - size / 2),
      Math.random,
    ),
    speed: 14 + Math.random() * 20,
    direction: Math.random() < 0.5 ? -1 : 1,
    y: 0,
    vy: 0,
    avatar:
      saved.avatar && canWear(saved.avatar)
        ? saved.avatar
        : pickAvatar(
            ids,
            [...players.values()].map((q) => q.renderAvatar || q.avatar),
            Math.random,
          ),
    color: sanitizeColor(saved.color) || "#a78bfa",
    chatColor: null,
    lastJump: 0,
    phase: Math.random() * 1000,
    lastSeen: Date.now(),
    anim: null,
    // Always a list, even before a profile arrives: the draw loop walks them for every fighter.
    morePets: [],
    morePetTiers: [],
    petSpots: [],
    ...init,
  } as Player;
  players.set(key, p);
  wake();
  return p;
}
