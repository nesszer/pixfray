// The first-run welcome: when an overlay connects to a channel with nobody on stage, it plays one scripted duel
// between two sample fighters, then clears them. Real chat or a real fight takes over at once.
import type { ArenaEvent, ArenaProfile, ArenaSnapshot } from "./parse.ts";
import { duelQueues, queueArenaEvent } from "./overlay-duels.ts";
import {
  arena,
  dropPlayer,
  KO_HOLD_MS,
  overlayHidden,
  players,
  profilesById,
  replays,
  setZoom,
  size,
  wake,
  zoom,
} from "./overlay-stage.ts";

type Accept = (snapshot: ArenaSnapshot) => void;

const PIX = "welcome-pix";
const FRAY = "welcome-fray";
const DUEL_ID = "welcome-duel";
const PLAY_AFTER_MS = 1500;
const GIVE_UP_MS = 60_000; // a stuck replay never holds the stage longer than this

export const isWelcomeId = (id: unknown) => typeof id === "string" && id.startsWith("welcome-");
const profiles = (): ArenaProfile[] => [
  {
    userId: PIX,
    username: PIX,
    displayName: "Pix",
    registered: true,
    avatar: "soldier",
    color: "#60a5fa",
    defaultAbility: "heavy",
    hp: 100,
    elo: 1000,
    wins: 0,
    losses: 0,
    lastSeen: Date.now(),
    respawnAt: 0,
  },
  {
    userId: FRAY,
    username: FRAY,
    displayName: "Fray",
    registered: true,
    avatar: "robot",
    color: "#c9a45c",
    defaultAbility: "strike",
    hp: 100,
    elo: 1000,
    wins: 0,
    losses: 0,
    lastSeen: Date.now(),
    respawnAt: 0,
  },
];

// Pix wins 100 to 68 HP against Fray's 100 to 0: 32 taken by Pix, 100 by Fray (34 + 30 + 36).
export function script(): ArenaEvent[] {
  const at = Date.now();
  const base = { duelId: DUEL_ID, at };
  return [
    { ...base, id: "welcome-1", type: "duel_started", a: PIX, b: FRAY, round: 1, hp: { [PIX]: 100, [FRAY]: 100 } },
    {
      ...base,
      id: "welcome-2",
      type: "duel_action",
      die: 5,
      userId: PIX,
      targetId: FRAY,
      ability: "heavy",
      amount: 34,
      hp: { [PIX]: 100, [FRAY]: 66 },
    },
    {
      ...base,
      id: "welcome-3",
      type: "duel_action",
      die: 5,
      userId: FRAY,
      targetId: PIX,
      ability: "strike",
      amount: 32,
      hp: { [PIX]: 68, [FRAY]: 66 },
    },
    {
      ...base,
      id: "welcome-4",
      type: "duel_action",
      die: 3,
      userId: PIX,
      targetId: FRAY,
      ability: "heavy",
      amount: 0,
      miss: true,
      hp: { [PIX]: 68, [FRAY]: 66 },
    },
    {
      ...base,
      id: "welcome-5",
      type: "duel_action",
      die: 2,
      userId: PIX,
      targetId: FRAY,
      ability: "heavy",
      amount: 30,
      counter: true,
      hp: { [PIX]: 68, [FRAY]: 36 },
    },
    {
      ...base,
      id: "welcome-6",
      type: "duel_action",
      die: 6,
      userId: PIX,
      targetId: FRAY,
      ability: "heavy",
      amount: 36,
      crit: true,
      finisher: true,
      hp: { [PIX]: 68, [FRAY]: 0 },
    },
    {
      ...base,
      id: "welcome-7",
      type: "duel_completed",
      winnerId: PIX,
      loserId: FRAY,
      round: 1,
      respawnAt: at + 5000,
      unrated: "bot",
      hp: { [PIX]: 68, [FRAY]: 0 },
    },
  ];
}

// Big enough to read from the back of a room: a fighter is about a fifth of the window height.
// At least 400 stage px stay in view across, so both fighters and their words fit a narrow source.
const wantedZoom = () => (active ? Math.max(1, Math.min(4, (0.18 * innerHeight) / size, innerWidth / 400)) : 1);
// A live character size change refits the welcome zoom at once (overlay-sync calls this after setSize).
export function refreshWelcomeZoom() {
  if (!active) return;
  const target = wantedZoom();
  if (target !== zoom) setZoom(target);
}

let active = false;
let played = false;
let accept: Accept | null = null;
let startedAt = 0;
let queuedAt = 0; // 0 until the duel is queued
let doneAt = 0; // when the queue and replay are empty, the stage waits KO_HOLD_MS + 500 before clearing
let ticker: ReturnType<typeof setInterval> | undefined;
let playTimer: ReturnType<typeof setTimeout> | undefined;

// Called from overlay-sync's onWelcome: once per page load, and never on a channel that is turned off or over a chatter
// already on stage. A chat that isn't connected yet doesn't stop it: a streamer may add the overlay before the bot, and the
// server sends the welcome only once.
export function startWelcome(acceptSnapshot: Accept) {
  if (active || played || players.size > 0 || arena.config.enabled === false || overlayHidden()) return;
  active = true;
  played = true;
  accept = acceptSnapshot;
  startedAt = Date.now();
  setZoom(wantedZoom());
  acceptSnapshot({ chat: arena.chat ?? undefined, config: arena.config, players: profiles(), duels: [], events: [] });
  playTimer = setTimeout(playDuel, PLAY_AFTER_MS);
  ticker = setInterval(tick, 250);
  wake();
}

function playDuel() {
  if (!active || !accept) return;
  const fighters = profiles();
  const completed = {
    id: DUEL_ID,
    a: PIX,
    b: FRAY,
    status: "completed" as const,
    round: 1,
    winnerId: PIX,
    hp: { [PIX]: 68, [FRAY]: 0 },
    rules: { maxHp: 100 },
  };
  accept({ chat: arena.chat ?? undefined, config: arena.config, players: fighters, duels: [completed], events: [] });
  queuedAt = Date.now();
  script().forEach(queueArenaEvent);
}

function tick() {
  if (!active) return;
  refreshWelcomeZoom(); // also follows a window resize
  if (!queuedAt) return;
  if (Date.now() - startedAt > GIVE_UP_MS) return endWelcome();
  if (duelQueues.has(DUEL_ID) || replays.has(DUEL_ID)) return;
  if (!doneAt) doneAt = Date.now() + KO_HOLD_MS + 500;
  if (Date.now() >= doneAt) endWelcome();
}

// The welcome's sample fighters are only kept for a snapshot that also carries them (see welcomeMerge).
export function welcomeMerge(snapshot: ArenaSnapshot): ArenaSnapshot {
  if (!active || snapshot.players?.some((p) => isWelcomeId(p.userId))) return snapshot;
  const real =
    snapshot.players?.some((p) => !isWelcomeId(p.userId)) ||
    snapshot.duels?.some((d) => d.status === "pending" || d.status === "active");
  if (real) {
    endWelcome();
    return snapshot;
  }
  return { ...snapshot, players: [...(snapshot.players ?? []), ...profiles()] };
}

// Real chat, a real fight, or the end of the sample duel: clear the sample fighters and return to the normal stage.
export function endWelcome() {
  if (!active) return;
  active = false;
  clearInterval(ticker);
  clearTimeout(playTimer);
  accept = null;
  duelQueues.get(DUEL_ID)?.items.splice(0);
  replays.delete(DUEL_ID);
  for (const p of players.values()) if (isWelcomeId(p.userId)) dropPlayer(p, false);
  profilesById.delete(PIX);
  profilesById.delete(FRAY);
  arena.duels = arena.duels.filter((d) => !isWelcomeId(d.id));
  if (zoom !== 1) setZoom(1);
  wake();
}
