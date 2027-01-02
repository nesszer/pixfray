// What the overlay hears: arena snapshots and saved looks from the server, chat messages, and new overlay code.
import { connectChat } from "./chat.ts";
import type { ChatMessage, ModerationEvent } from "./chat.ts";
import { createArenaClient } from "./arena-client.ts";
import type { FirstState } from "./arena-client.ts";
import { CHAT_BOTS } from "./chat-bots.ts";
import {
  clipName,
  effectiveCap,
  overlayVersionFromHtml,
  overlayVersionFromUrl,
  parseCommand,
  sanitizeColor,
  truncateText,
} from "./text.ts";
import { COSMETIC_FIELDS } from "./parse.ts";
import type { ArenaProfile, ArenaSnapshot, LooksMessage } from "./parse.ts";
import { createLookQueue, loginOf, lookOf, socketChange } from "./look-queue.ts";
import { OVERLAY_SWITCHES, switchOn } from "./switches.ts";
import { clearBubble, hideBubbles } from "./overlay-bubbles.ts";
import { endWelcome, isWelcomeId, refreshWelcomeZoom, startWelcome, welcomeMerge } from "./overlay-welcome.ts";
import {
  ANNOUNCE,
  MAX_MORE_PETS,
  arena,
  arenaDemo,
  arenaEnabled,
  arenaSettled,
  channel,
  chatTextShown,
  debug,
  demo,
  droppedAt,
  duelFor,
  findPlayer,
  inReplay,
  meetPoints,
  openDuels,
  overlayHidden,
  overlayKey,
  persist,
  preview,
  players,
  profilesById,
  replays,
  resetPlayerPoses,
  setArenaSettled,
  setSize,
  setZoom,
  settings,
  spawn,
  stageCap,
  status,
  switches,
  switchParams,
  trimToCap,
  urlCap,
  wake,
  zoom,
} from "./overlay-stage.ts";
import type { Player } from "./overlay-stage.ts";
import { canWear, lastCatalogFetch, loadArenaCatalog, missingAvatars, sprites } from "./overlay-sprites.ts";
import { clearDuels, queueArenaEvent, refitMeets } from "./overlay-duels.ts";
import { clearEffects } from "./overlay-fx.ts";
import { acceptLoot, clearLoot } from "./overlay-loot.ts";
import { acceptBoss, bossShowing, clearBoss } from "./overlay-boss.ts";
import { demoChat, setupDemoArena } from "./overlay-demo.ts";
import { stopHiddenDraw } from "./overlay-draw.ts";

export function updateStatus(detail = "") {
  if (!status) return;
  if (!debug || overlayHidden()) {
    // nothing on stream; the admin page shows whether chat is connected
    status.textContent = "";
    status.hidden = true;
    return;
  }
  const chatStatus = `${channel} · ${arena.connection} · ${players.size}/${stageCap()} characters`;
  const chatOnline = arenaDemo || (arena.chat?.connected === true && ["connected", "live"].includes(arena.transport));
  const chatAge =
    Number(arena.chat?.lastSeen) > 0
      ? // a lastSeen above 0 means arena.chat is set
        Math.max(0, Math.floor((Date.now() - Number(arena.chat!.lastSeen)) / 1000))
      : null;
  const age =
    chatAge === null ? "" : ` · chat seen ${chatAge < 60 ? `${chatAge}s` : `${Math.floor(chatAge / 60)}m`} ago`;
  const rev = arena.revision !== null ? ` r${arena.revision}` : "";
  const arenaStatus = arenaEnabled
    ? ` · arena ${chatOnline ? "chat live" : arena.transport}${age}${rev} · ${profilesById.size} profiles · ${openDuels().length} duels`
    : "";
  status.textContent = chatStatus + arenaStatus + (detail ? ` · ${detail}` : "");
  status.hidden = false;
}

// Saved looks for chatters the arena doesn't list yet: the queue, caches and batching live in look-queue.ts.
const lookQueue = createLookQueue({
  now: () => Date.now(),
  later: (run, ms) => setTimeout(run, ms),
  canAsk: () => arenaEnabled && !arenaDemo,
  fetchLooks: requestLooks,
  onLook(logins) {
    const names = new Set(logins);
    for (const p of players.values()) if (names.has(p.key)) wearLook(p);
  },
});
async function requestLooks(batch: string[]): Promise<unknown> {
  const response = await fetch(`/api/looks/${encodeURIComponent(channel)}?u=${batch.join(",")}`, {
    cache: "no-store",
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new Error(`Looks HTTP ${response.status}`);
  return response.json();
}
// A viewer whose saved fighter was deleted goes back to their chat name and color.
function wearLook(p: Player) {
  const had = p.arenaProfile?.registered;
  applyArenaProfile(p);
  if (had && !p.arenaProfile?.registered) {
    p.label = p.chatLabel || p.label;
    p.color = sanitizeColor(settings[p.key]?.color) || p.chatColor || p.color;
  }
}
// {type:"looks"}: saved fighters changed for viewers the server doesn't list (null means deleted; reset: all stale).
function acceptLooks(message: LooksMessage) {
  const listed = new Set(
    [...profilesById.values()].filter((pr) => pr.registered).map((pr) => String(pr.username || "").toLowerCase()),
  );
  lookQueue.accept(message, listed);
  if (message.reset) refreshLooks(true);
}
// On-stage viewers the server doesn't list (their saved looks come from /api/looks).
function unlistedStage(): string[] {
  return [...players.values()].filter((p) => !profilesById.get(p.userId)?.registered).map((p) => p.key);
}
// Once a minute, in case a push was missed: the on-stage unlisted viewers are asked for as look-queue.ts decides (full on a reset).
function refreshLooks(full = false) {
  lookQueue.refresh(unlistedStage(), full);
}
function applyArenaProfile(p: Player) {
  const listed = arenaEnabled && p.userId ? profilesById.get(p.userId) : null;
  const profile = listed?.registered ? listed : (arenaEnabled && lookQueue.look(p.key)) || listed || null;
  p.arenaProfile = profile || null;
  p.renderAvatar = p.avatar;
  p.defaultAbility = p.hat = p.pet = p.petTier = "";
  p.morePets = [];
  p.morePetTiers = [];
  p.petSpots = [];
  for (const field of COSMETIC_FIELDS) p[field] = "";
  if (!profile) return;
  if (profile.displayName || profile.username) p.label = clipName(profile.displayName || profile.username);
  if (!profile.registered) return;
  p.color = sanitizeColor(profile.color) || p.chatColor || p.color;
  const avatar = typeof profile.avatar === "string" ? profile.avatar.toLowerCase() : "";
  if (sprites.has(avatar)) p.renderAvatar = avatar;
  // A newly seen id (fresh upload) refetches at once, and once more after 1.1 s if it is still missing, because the
  // server may answer from a copy up to 1 s old. Ids that stay unknown retry at most every 30 s.
  else if (avatar && !arenaDemo) {
    const isNew = !missingAvatars.has(avatar);
    if (isNew || Date.now() - lastCatalogFetch > 30_000) {
      missingAvatars.add(avatar);
      void loadArenaCatalog(true).then(async () => {
        if (isNew && !sprites.has(avatar)) {
          await new Promise((r) => setTimeout(r, 1100));
          await loadArenaCatalog(true);
        }
        for (const q of players.values()) applyArenaProfile(q);
      });
    }
  }
  p.defaultAbility = String(profile.defaultAbility || "").slice(0, 20);
  for (const field of ["hat", "pet", "petTier"] as const)
    p[field] = typeof profile[field] === "string" ? profile[field] : "";
  // The pets behind the lead, in slot order. Each id keeps the tier written at the same index ("" when the profile
  // lists fewer tiers than pets), so a short tier list never shifts a follower onto another pet's tier.
  const followers = profile.morePets ?? [];
  const tiers = profile.morePetTiers ?? [];
  const brought = followers
    .map((id, at) => ({ id, tier: typeof tiers[at] === "string" ? tiers[at] : "" }))
    .filter((pet) => pet.id)
    .slice(0, MAX_MORE_PETS);
  p.morePets = brought.map((pet) => pet.id);
  p.morePetTiers = brought.map((pet) => pet.tier);
  // Each brought pet's chosen spot, in the same place order; absent on older profiles, so the layout takes the defaults.
  p.petSpots = Array.isArray(profile.petSpots) ? [...profile.petSpots] : [];
  // Cosmetics (cosmetics.ts): ids only; unknown ones draw nothing.
  for (const field of COSMETIC_FIELDS) p[field] = typeof profile[field] === "string" ? profile[field].slice(0, 32) : "";
}

// A new build id only triggers a cheap check of the overlay page's ?v= code hash; only changed overlay code reloads
// the page (between duels), so OBS never needs a manual refresh.
export const ownVersion = overlayVersionFromUrl(import.meta.url); // empty on the dev server, which never reloads
export const build = { first: "", last: "", stale: false, changed: false, checkAt: 0, checking: false };

// Events and loot that arrive with the snapshot which brings a hidden overlay back are backlog from the hidden
// window: skip them for this tick only, so later live events still play.
let suppressSnapshotEvents: Set<string> | null = null;
let suppressFreshLoot = false;
let suppressFreshBoss = false;
let firstBossWord = true;

function applyLiveKo(now: number) {
  for (const p of players.values()) {
    const respawnAt = Number(p.arenaProfile?.respawnAt) || 0;
    if (respawnAt > now) {
      p.koStart = now;
      p.koUntil = respawnAt;
    } else p.koUntil = 0;
  }
}

export function acceptArenaSnapshot(incoming: ArenaSnapshot, metadata: { revision?: number | null } = {}) {
  const wasSettled = arenaSettled;
  const wasHiddenBySwitch = !demo && !switches.overlayShown;
  if (incoming.config) arena.config = incoming.config;
  if (ANNOUNCE.includes(arena.config.announce)) arena.announce = arena.config.announce;
  // Overlay switches: each link value settles against the channel setting, so a snapshot never fights the link (switches.ts).
  for (const s of OVERLAY_SWITCHES) switches[s.key] = switchOn(switchParams[s.key], arena.config[s.key], s);
  const hiddenNow = !demo && !switches.overlayShown;
  if (hiddenNow) endWelcome();
  const snapshot = welcomeMerge(incoming);
  arena.chat = snapshot.chat || null;
  if (snapshot.crown) arena.championId = snapshot.crown.championId;
  hideBubbles({ chat: chatTextShown(), taunts: switches.overlayBubbles }, players.values()); // gone now, not after its 4 s
  arena.duels = snapshot.duels ?? [];
  for (const id of meetPoints.keys())
    if (!replays.has(id) && !arena.duels.some((duel) => duel.id === id && duel.status === "active"))
      meetPoints.delete(id);
  const wanted = effectiveCap(urlCap, arena.config.maxOnStream); // the lower of the link's ?cap= and the channel setting
  if (wanted !== arena.cap) {
    arena.cap = wanted;
    trimToCap(); // a lower limit sends the longest-quiet chatters off first; fighters (open duel or replay) stay
  }
  if (setSize(arena.config.overlaySize) && !hiddenNow) {
    refreshWelcomeZoom(); // update width first so refitMeets sees the new stage width
    refitMeets();
  }
  if (snapshot.build) {
    if (!build.first) build.first = build.last = snapshot.build;
    else if (snapshot.build !== build.last) {
      build.last = snapshot.build;
      if (ownVersion) build.changed = true;
    }
  }
  arena.paused = snapshot.paused === true;
  arena.revision =
    [metadata.revision, snapshot.revision]
      .filter((value) => value != null)
      .map(Number)
      .find(Number.isFinite) ?? arena.revision;
  const delta = snapshot.delta === true;
  if (!delta) profilesById.clear();
  const changed: ArenaProfile[] = [];
  for (const profile of snapshot.players ?? [])
    if (profile.userId != null) {
      profilesById.set(String(profile.userId), profile);
      changed.push(profile);
    }
  for (const id of snapshot.removed ?? []) profilesById.delete(id);
  // A listed profile is also the newest saved look, the fallback once the server drops its viewer after 10 quiet min.
  const lookAt = Date.now();
  for (const profile of changed) {
    const login = loginOf(profile.username);
    if (profile.registered && login && !isWelcomeId(profile.userId))
      lookQueue.record(login, lookAt, lookOf(profile, login));
  }
  if (arena.chat?.connected === true) arena.transport = "live";
  // Every overlay shows the server's player list, even with its own chat down; players it dropped leave the stage.
  for (const [key, p] of players) if (p.fromArena && !profilesById.has(p.userId)) players.delete(key);
  // The stage fills with the most recently active profiles while there is room; a snapshot never sends anyone off, so
  // nothing churns. lastSeen becomes "ms ago" relative to the newest profile, so it orders against local chat times.
  let newest = 0;
  for (const profile of profilesById.values()) newest = Math.max(newest, Number(profile.lastSeen) || 0);
  const activity = (profile: ArenaProfile) => Date.now() - Math.max(0, newest - (Number(profile.lastSeen) || 0));
  const candidates: { userId: string; profile: ArenaProfile; key: string; seen: number }[] = [];
  for (const [userId, profile] of profilesById) {
    const here = findPlayer(userId);
    if (here) {
      here.lastSeen = Math.max(here.lastSeen, activity(profile));
      continue;
    }
    const key = loginOf(profile.username || `id:${userId}`);
    const existing = players.get(key);
    if (existing) {
      existing.userId = userId;
      continue;
    }
    const seen = Number(profile.lastSeen) || 0;
    // !: has() was checked first
    if (droppedAt.has(userId) && seen <= droppedAt.get(userId)!) continue; // sent off earlier and no more active since
    candidates.push({ userId, profile, key, seen });
  }
  candidates.sort((a, b) => b.seen - a.seen);
  for (const { userId, profile, key } of candidates) {
    if (players.size >= stageCap()) break;
    droppedAt.delete(userId);
    const label = clipName(profile.displayName || key);
    const p = spawn(key, { userId, fromArena: true, label, chatLabel: label, lastSeen: activity(profile) });
    // the chosen character now, so the next random pick in this batch sees it instead of the placeholder
    if (p) applyArenaProfile(p);
  }
  const now = Date.now();
  for (const p of players.values()) {
    applyArenaProfile(p);
    const respawnAt = Number(p.arenaProfile?.respawnAt) || 0;
    if (inReplay(p) || p.koHoldUntil > now) continue;
    if (respawnAt > now && !(p.koUntil > now)) p.koStart = now;
    p.koUntil = respawnAt > now ? respawnAt : 0;
  }
  setArenaSettled(true);
  if (overlayHidden()) {
    endWelcome();
    clearDuels();
    clearEffects();
    clearLoot();
    clearBoss();
    resetPlayerPoses();
    if (zoom !== 1) setZoom(1);
    stopHiddenDraw();
  } else if (wasHiddenBySwitch) {
    resetPlayerPoses();
    if (zoom !== 1) setZoom(1);
    applyLiveKo(now);
    const ids = (snapshot.events ?? [])
      .map((e) => e.id)
      .filter((id): id is string => typeof id === "string" && id !== "");
    suppressSnapshotEvents = new Set(ids);
    suppressFreshLoot = true;
    suppressFreshBoss = true;
    queueMicrotask(() => {
      suppressSnapshotEvents = null;
      suppressFreshLoot = false;
      suppressFreshBoss = false;
    });
    wake();
  } else if (!wasSettled) {
    if (!snapshot.boss) firstBossWord = false;
    wake();
  }
  updateStatus();
}
// The served overlay page names the current code hash; at most one check every 30 s, a failed fetch retries.
async function checkOverlayVersion() {
  build.checking = true;
  build.checkAt = Date.now();
  try {
    const response = await fetch(location.href, { cache: "no-store", headers: { accept: "text/html" } }); // no #hash is sent
    if (!response.ok) throw new Error(`Overlay page HTTP ${response.status}`);
    const latest = overlayVersionFromHtml(await response.text());
    build.changed = false;
    if (latest && latest !== ownVersion) build.stale = true;
  } catch {} // keep build.changed: the next tick asks again
  build.checking = false;
}
export function watchBuild() {
  setInterval(() => {
    if (build.changed && !build.checking && Date.now() - build.checkAt >= 30_000) void checkOverlayVersion();
    if (!build.stale || replays.size) return;
    // At most one reload a minute, in case a rollout serves two versions side by side.
    try {
      const last = Number(sessionStorage.getItem("mini-chat-reload")) || 0;
      if (Date.now() - last < 60_000) return;
      sessionStorage.setItem("mini-chat-reload", String(Date.now()));
    } catch {
      return;
    } // without storage there's no loop guard, so keep running the old code
    location.reload();
  }, 5000);
}

export function onMessage(message: { [K in keyof ChatMessage]?: ChatMessage[K] | undefined }) {
  const username = loginOf(message.username || message.userId);
  if (!username || CHAT_BOTS.has(username)) return;
  const now = Date.now();
  let p = players.get(username) || (message.userId ? findPlayer(message.userId) : null);
  if (!p) {
    // a real join: over the cap this sends the least recently active non-fighter off; no room if all are fighting
    const label = clipName(message.displayName || username);
    p = spawn(username, { label, chatLabel: label });
    if (p && message.userId) droppedAt.delete(String(message.userId));
    if (p) endWelcome(); // a real chatter takes the stage over the sample fighters
  }
  if (!p) return;
  if (message.userId !== undefined && message.userId !== null) p.userId = String(message.userId);
  if (message.displayName) p.chatLabel = clipName(message.displayName);
  if (sanitizeColor(message.color)) p.chatColor = sanitizeColor(message.color);
  if (!p.arenaProfile) {
    p.label = p.chatLabel || p.label;
    p.color = sanitizeColor(settings[username]?.color) || p.chatColor || p.color;
  }
  applyArenaProfile(p);
  // With the socket up, a chatter with no saved look or a stale one is asked for; a held look waits for the shared 15 min refresh.
  if (!profilesById.get(p.userId)?.registered) lookQueue.queue(username);
  const ranked = Boolean(p.arenaProfile?.registered);
  const hidden = overlayHidden();
  const bossHitLine = bossShowing() && (message.text || "").trim().toLowerCase() === "!hit";
  p.lastSeen = now;
  const command = parseCommand(message.text || "");
  if (hidden) clearBubble(p);
  else if (chatTextShown()) {
    p.messageId = message.id || "";
    p.text = command || bossHitLine ? "" : truncateText(message.text || "", 72);
    p.bubbleUntil = bossHitLine ? 0 : now + 4000;
  } // chat messages off: a win taunt already showing keeps its own time
  if (command?.type === "jump") {
    if (!hidden && now - p.lastJump >= 3000) {
      p.vy = -300;
      p.lastJump = now;
    }
  } else if (command) {
    // !avatar and !color: chat looks are kept in this browser, for unranked viewers only
    if (!ranked && (command.type === "color" || canWear(command.value))) {
      p[command.type] = command.value;
      settings[username] = { avatar: p.avatar, color: p.color };
      persist();
      if (command.type === "avatar") applyArenaProfile(p);
    }
  } else if (!bossHitLine && !hidden && now - (p.lastReaction || 0) > 1500 && !duelFor(p)) {
    p.vy = -140;
    p.lastReaction = now;
  }
  updateStatus();
}
function onModeration(event: ModerationEvent) {
  if (event.type === "clear") {
    for (const [key, p] of players) if (!p.fromArena) players.delete(key);
  } else if (event.type === "delete") {
    for (const p of players.values()) if (p.messageId === event.messageId) clearBubble(p);
  } else {
    for (const [key, p] of players)
      if (
        (event.userId && p.userId === String(event.userId)) ||
        (event.username && key === String(event.username).toLowerCase())
      )
        players.delete(key);
  }
  updateStatus();
}

// Starts the arena feed (or the local demo duel) and this overlay's own chat connection.
export function connect(first?: FirstState) {
  const demoTimer = arenaDemo ? setupDemoArena() : undefined;
  const client =
    arenaEnabled && !arenaDemo
      ? createArenaClient({
          channel,
          first,
          role: preview ? "" : "overlay",
          key: overlayKey,
          onSnapshot: acceptArenaSnapshot,
          onEvent: (event) => {
            if (event.id && suppressSnapshotEvents?.has(event.id)) return;
            queueArenaEvent(event);
          },
          onLooks: acceptLooks,
          onLoot: (loot) => acceptLoot(loot, Date.now(), suppressFreshLoot),
          onBoss: (boss) => {
            const silent = suppressFreshBoss || firstBossWord;
            firstBossWord = false;
            const now = Date.now();
            acceptBoss(boss, now, silent);
          },
          onWelcome: () => startWelcome(acceptArenaSnapshot),
          // the new build id sits inside the frames this client can't read, so ask the page for its version instead
          onDrop() {
            if (ownVersion) build.changed = true;
          },
          onStatus(event) {
            arena.transport = event.state || "offline";
            const change = socketChange(event);
            if (change) lookQueue.socket(change, change === "open" ? unlistedStage() : []);
            if (event.chat) arena.chat = event.chat;
            updateStatus(event.message || "");
          },
        })
      : null;
  if (client) setInterval(refreshLooks, 60_000);
  const chat = demo
    ? demoChat()
    : !channel.includes(":")
      ? connectChat(channel, {
          onMessage,
          onModeration,
          onStatus(event) {
            arena.connection = event.state;
            updateStatus(event.message || "");
          },
        })
      : { disconnect() {} };
  addEventListener(
    "pagehide",
    () => {
      chat.disconnect();
      client?.disconnect();
      clearInterval(demoTimer);
    },
    { once: true },
  );
}
