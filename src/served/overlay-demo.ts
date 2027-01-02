// The demo (?demo=1): made-up chat, and with arena=1 a local duel every few seconds. Nothing is saved.
import type { ArenaDuel, ArenaEvent, LootShow, Rating } from "./parse.ts";
import { arenaEnabled, channel, debug, findPlayer, meetPoints, replays } from "./overlay-stage.ts";
import { ids } from "./overlay-sprites.ts";
import { duelQueues, queueArenaEvent } from "./overlay-duels.ts";
import { acceptArenaSnapshot, onMessage } from "./overlay-sync.ts";
import { acceptLoot } from "./overlay-loot.ts";
import { acceptBoss } from "./overlay-boss.ts";
import { demoBossFor } from "./overlay-boss-rules.ts";

const DEMO_PRIZES = ["$4", "$7", "$12", "nothing", "$3", "the Ocean recolor", "$50", "the Sparkles trail", "$6"];

// The scripted duel the site's test chat asks for: Bean always crits and Mochi always misses, so Bean wins.
// "asked": it waits for the random duel on stage to stop. "playing": until its events have played. Random duels wait.
let beanDuel: "" | "asked" | "playing" = "";

// Stops the random duel on stage and plays one Bean vs Mochi duel, then posts { demoDuelDone } to the page that embeds
// the demo.
export function startBeanDuel() {
  if (beanDuel) return;
  beanDuel = "asked";
  for (const q of duelQueues.values()) q.items = []; // the queue ends itself after the blow it is showing
  for (const id of replays.keys()) meetPoints.delete(id);
  replays.clear();
}

// A local-only duel preview, shaped like real server snapshots and events; returns its timer.
export function setupDemoArena() {
  // The pets behind each fighter's lead, in slot order (index = the fighter below). Ness leads a full pack of 3 with a
  // gold tint, Mochi brings 2 in their natural colors, and the rest show a single pet or none, so the demo stage
  // reads as a crowd with every pack size rather than clutter.
  const petFollowers: string[][] = [["fox", "slime"], [], ["chick"], [], [], [], [], []];
  const petFollowerTiers: string[][] = [["rare", "common"], [], ["common"], [], [], [], [], []];
  // The spots the demo pets stand on, per place: Ness floats, fronts and trails behind; Sunny sits; Mochi trails and perches.
  const demoPetSpots: string[][] = [["above", "front", "behind"], ["shoulder"], ["far", "head"], [], [], [], [], []];
  const demoProfiles = (
    [
      ["Ness", "toon-ranger", "#fb923c", "heavy", 1220],
      ["Sunny", "female", "#60a5fa", "strike", 1184],
      ["Mochi", "toon-robot", "#f472b6", "heal", 1108],
      ["Cloud", "soldier", "#a78bfa", "strike", 1060],
      ["Pixel", "alien-green", "#4ade80", "heavy", 1012],
      ["Bean", "adventurer", "#facc15", "strike", 980],
      ["Luna", "toon-scout", "#e879f9", "heal", 940],
      ["Sprout", "player", "#34d399", "strike", 900],
    ] satisfies [string, string, string, string, number][]
  ).map(([displayName, avatar, color, defaultAbility, elo], index) => ({
    userId: "demo-" + index,
    username: String(displayName).toLowerCase(),
    displayName,
    registered: true,
    avatar,
    color,
    defaultAbility,
    hp: 100,
    elo,
    wins: index % 4,
    losses: index % 3,
    lastSeen: Date.now(),
    respawnAt: 0,
    hat: ["crown", "cap", "halo", "tophat", "horns", "wizard", "beanie", "bandana"][index],
    pet: ["dragon", "cat", "wolf", "", "", "", "", ""][index],
    petTier: ["legendary", "uncommon", "epic", "", "", "", "", ""][index],
    morePets: petFollowers[index],
    morePetTiers: petFollowerTiers[index],
    petSpots: demoPetSpots[index],
    recolor: ["", "", "violet", "", "", "gold", "", ""][index],
    petColor: ["gold", "ocean", "", "", "", "", "", "crimson"][index],
    accessory: ["cape", "glasses", "", "shades", "", "scarf", "monocle", "bowtie"][index],
    trail: ["flames", "", "hearts", "", "sparkles", "", "notes", ""][index],
    winEffect: ["fireworks", "confetti", "banner", "confetti", "fireworks", "banner", "confetti", "banner"][index],
    taunt: ["gg", "easy", "next", "bow", "rematch", "nap", "luck", "chat"][index],
    title: ["legend", "champion", "lucky", "wall", "", "menace", "owl", "rookie"][index],
  }));
  let revision = 1,
    round = 0,
    seq = 0,
    duel: ArenaDuel | null = null,
    lastPair = "",
    nextAt = Date.now() + 1500;
  // Mochi holds the demo crown
  const demoChampion = demoProfiles.find((p) => p.displayName === "Mochi")?.userId ?? "";
  const snapshot = () =>
    acceptArenaSnapshot(
      {
        channel,
        revision: ++revision,
        paused: false,
        chat: { connected: true, lastSeen: Date.now(), status: "enabled" },
        config: { maxHp: 100 },
        crown: { championId: demoChampion },
        players: demoProfiles,
        duels: duel ? [duel] : [],
        events: [],
      },
      { revision },
    );
  const event = (fields: ArenaEvent) => ({ id: "demo-" + revision + "-" + ++seq, at: Date.now(), ...fields });
  snapshot();
  if (debug) {
    // the demo label is for testing only; on stream the demo looks like the real overlay
    const badge = document.createElement("div");
    badge.id = "arena-mode";
    badge.textContent = "DEMO · local match · not saved";
    Object.assign(badge.style, {
      position: "fixed",
      top: "12px",
      right: "12px",
      zIndex: "2",
      padding: "7px 10px",
      borderRadius: "4px",
      color: "#fff",
      background: "rgba(12,16,25,.82)",
      font: "600 11px system-ui,sans-serif",
      pointerEvents: "none",
    });
    document.body.appendChild(badge);
  }
  // The same rules as the server's quick duel (settleQuickDuel in server/game.ts): one d6 per swing, 6 crits for 50,
  // 5 hits for 34, 3-4 misses, 1-2 is countered for 34, each blow up to 20% lighter or heavier. After 12 rolls more HP
  // wins, a tie goes to sudden death.
  // Like a real !accept, the whole duel arrives at once (settled snapshot plus events) and the overlay replays it.
  // scripted: Bean (a) vs Mochi (b), with fixed rolls; otherwise a random pair with random rolls
  function quickDuel(scripted: boolean) {
    round++;
    let a, b;
    if (scripted) {
      // the demo roster always has Bean and Mochi, so both finds exist
      a = demoProfiles.find((f) => f.username === "bean")!;
      // the demo roster always has Bean and Mochi, so both finds exist
      b = demoProfiles.find((f) => f.username === "mochi")!;
    } else {
      do {
        const pool = [...demoProfiles];
        // the pool holds 8 profiles, so both picks exist
        a = pool.splice(Math.floor(Math.random() * pool.length), 1)[0]!;
        b = pool[Math.floor(Math.random() * pool.length)]!;
      } while ([a.userId, b.userId].sort().join() === lastPair);
      lastPair = [a.userId, b.userId].sort().join();
    }
    const id = "demo-duel-" + round,
      hp = { [a.userId]: 100, [b.userId]: 100 };
    const events = [event({ type: "duel_started", duelId: id, a: a.userId, b: b.userId, round, hp: { ...hp } })];
    let attacker = a,
      defender = b,
      winner = null,
      loser = null,
      decision = "ko";
    for (let i = 0; !winner && i < 200; i++) {
      const suddenDeath = i >= 12;
      if (i === 12) {
        if (hp[a.userId] !== hp[b.userId]) {
          decision = "hp";
          // hp holds both fighters' ids
          [winner, loser] = hp[a.userId]! > hp[b.userId]! ? [a, b] : [b, a];
          break;
        }
        decision = "sudden_death";
      }
      const die = scripted ? (attacker === a ? 6 : 3) : 1 + Math.floor(Math.random() * 6);
      const base = { type: "duel_action", duelId: id, die };
      if (die === 3 || die === 4) {
        events.push(
          event({
            ...base,
            userId: attacker.userId,
            targetId: defender.userId,
            ability: attacker.defaultAbility,
            amount: 0,
            hp: { ...hp },
            miss: true,
          }),
        );
      } else {
        const counter = die <= 2,
          dealer = counter ? defender : attacker,
          target = counter ? attacker : defender;
        // hp holds both fighters' ids
        const amount = suddenDeath
          ? hp[target.userId]!
          : Math.min(hp[target.userId]!, Math.round((die === 6 ? 50 : 34) * (0.8 + 0.4 * Math.random())));
        hp[target.userId]! -= amount;
        const finisher = hp[target.userId]! <= 0;
        events.push(
          event({
            ...base,
            userId: dealer.userId,
            targetId: target.userId,
            ability: dealer.defaultAbility,
            amount,
            hp: { ...hp },
            ...(counter ? { counter: true } : {}),
            ...(die === 6 ? { crit: true } : {}),
            ...(finisher ? { finisher: true } : {}),
          }),
        );
        if (finisher) {
          winner = dealer;
          loser = target;
        }
      }
      [attacker, defender] = [defender, attacker];
    }
    // sudden death ends the duel on the first blow that lands, long before 200 rolls, so winner and loser are set
    const won = winner!,
      lost = loser!;
    const flawless = hp[won.userId] === 100,
      expectedWon = 1 / (1 + Math.pow(10, (lost.elo - won.elo) / 400)),
      gain = Math.round(24 * (1 - expectedWon)); // the winner's gain, rounded once, as in finishDuel: zero-sum
    const next = {
      [won.userId]: won.elo + gain,
      [lost.userId]: lost.elo - gain,
    };
    if (flawless) next[won.userId]! += 3; // next holds both fighters' ids
    const ratings: Record<string, Rating> = {};
    for (const f of [a, b]) {
      // next holds both fighters' ids
      ratings[f.userId] = { before: f.elo, after: next[f.userId]!, delta: next[f.userId]! - f.elo };
      f.elo = next[f.userId]!;
    }
    won.wins++;
    lost.losses++;
    for (const f of demoProfiles) f.respawnAt = 0;
    lost.respawnAt = Date.now() + 5000;
    const flags = { ...(flawless ? { flawless: true } : {}), ...(decision !== "ko" ? { decision } : {}) };
    duel = { id, a: a.userId, b: b.userId, status: "completed", round, winnerId: won.userId, hp, ratings, ...flags };
    duel.rules = { maxHp: 100 };
    events.push(
      event({
        type: "duel_completed",
        duelId: id,
        winnerId: won.userId,
        loserId: lost.userId,
        round,
        respawnAt: lost.respawnAt,
        hp: { ...hp },
        ratings,
        ...flags,
      }),
    );
    snapshot();
    events.forEach(queueArenaEvent);
  }
  function playBeanDuel() {
    beanDuel = "playing";
    for (const name of ["Bean", "Mochi"]) {
      const userId = "demo-" + demoProfiles.findIndex((f) => f.displayName === name);
      onMessage({ username: name, displayName: name, userId, text: "" }); // brings back one the stage limit sent off
      const p = findPlayer(userId);
      if (p) p.koUntil = p.koHoldUntil = 0; // the stopped duel may have knocked it out
    }
    quickDuel(true);
  }
  // With ?boss=1 or ?boss=<id> a full local boss fight plays first, in the server's own steps (server/room-boss.ts): the
  // boss opens at 2 s, all eight join from 8.4 s (after the longest sign, ancient-treant's at 7970 ms), then a round
  // comes every 4 s from 10.4 s. It strikes in rounds 1, 3 and (raging) 4, falls in round 5 at 26.4 s, and the clip ends by
  // 34 s. Without boss= none of this runs.
  const demoBoss = arenaEnabled ? demoBossFor(new URLSearchParams(location.search).get("boss")) : null;
  const withBoss = demoBoss !== null;
  if (demoBoss) {
    const damages = [12, 28, 17, 23, 20, 14, 26];
    const ids = demoProfiles.map((_, i) => i);
    let n = 0;
    const hitBy = (who: number) => {
      const f = demoProfiles[who]!; // who is one of the 8 demo profiles
      n++;
      return { n, userId: f.userId, name: f.displayName, damage: damages[n % damages.length]! }; // inside the 7 damages
    };
    const joins = ids.map(hitBy);
    // who each round knocks out; they miss the next one
    const strikes = [[2, 5], [], [1, 6], [3, 7], []];
    const rounds = strikes.map((down, r) => ({
      n: r + 1,
      hits: ids.filter((who) => !strikes[r - 1]?.includes(who)).map(hitBy),
      struck: down.map((who) => demoProfiles[who]!.userId), // who is one of the 8 demo profiles
      downMs: 7500,
    }));
    const maxHp = [...joins, ...rounds.flatMap((r) => r.hits)].reduce((sum, h) => sum + h.damage, 0);
    const start = Date.now();
    let openAt = 0,
      hp = maxHp;
    const show = () => ({
      bossId: demoBoss.bossId,
      name: demoBoss.name,
      maxHp,
      openedAt: openAt,
      closesAt: openAt + 90_000,
      hp,
    });
    setTimeout(() => {
      openAt = Date.now();
      acceptBoss(show(), openAt);
    }, 2000);
    for (const [i, hit] of joins.entries())
      setTimeout(
        () => {
          hp -= hit.damage;
          acceptBoss({ ...show(), hit }, Date.now());
        },
        start + 8400 + i * 120 - Date.now(),
      );
    for (const round of rounds)
      setTimeout(
        () => {
          for (const h of round.hits) hp -= h.damage;
          const result = {
            won: true,
            hitters: 8,
            top: { userId: "demo-1", name: "Sunny", damage: 128 },
            pay: 10,
            paid: demoProfiles.map((p) => p.userId),
          };
          acceptBoss(
            hp > 0 ? { ...show(), round } : { ...show(), openedAt: 0, closesAt: 0, round, result },
            Date.now(),
          );
        },
        start + 6400 + round.n * 4000 - Date.now(),
      );
  }
  // A loot drop now and then, shaped like the server's (server/room-bot.ts lootShow): three fighters grab one each.
  let lootAt = Date.now() + (withBoss ? 36_000 : 6000),
    loot: LootShow | null = null,
    grabAt: number[] = [];
  function demoLoot(now: number) {
    if (!loot && now >= lootAt) {
      loot = { openedAt: now, closesAt: now + 16_000, grabs: [] };
      grabAt = [3500, 6500, 9500].map((d) => now + d);
      acceptLoot(loot, now);
    }
    if (!loot) return;
    if (grabAt.length && now >= grabAt[0]!) {
      grabAt.shift();
      const open = loot,
        free = demoProfiles.filter((p) => !open.grabs.some((g) => g.userId === p.userId)),
        who = free[Math.floor(Math.random() * free.length)];
      const prize = DEMO_PRIZES[Math.floor(Math.random() * DEMO_PRIZES.length)]!; // the index is inside the list
      if (who) loot = { ...open, grabs: [...open.grabs, { userId: who.userId, login: who.username, prize }] };
      acceptLoot(loot, now);
    }
    if (now >= loot.closesAt) {
      acceptLoot({ openedAt: 0, closesAt: 0, grabs: [] }, now);
      loot = null;
      lootAt = now + 40_000;
    }
  }
  // The next duel starts a few seconds after the last replay ends, once the knockout and the result have played.
  const timer = setInterval(() => {
    demoLoot(Date.now());
    if (beanDuel === "asked") {
      if (!duelQueues.size) playBeanDuel();
      return;
    }
    if (duelQueues.size || replays.size) {
      nextAt = Date.now() + 3500;
      return;
    }
    if (beanDuel === "playing") {
      beanDuel = "";
      window.parent.postMessage({ demoDuelDone: true }, location.origin);
      nextAt = Date.now() + 3500;
      return;
    }
    if (Date.now() >= nextAt) quickDuel(false);
  }, 250);
  // from here a { demoDuel } or { demoPaused } message is heard, so the page may offer its Send
  window.parent.postMessage({ demoReady: true }, location.origin);
  return timer;
}

// Made-up chat: every demo fighter says hello, then one of them says something every 1.8 s.
export function demoChat() {
  const names = ["Ness", "Sunny", "Mochi", "Cloud", "Pixel", "Bean", "Luna", "Sprout"];
  names.forEach((name, i) =>
    onMessage({ username: name, displayName: name, userId: arenaEnabled ? "demo-" + i : String(i), text: "Hello!" }),
  );
  const timer = setInterval(() => {
    const name = names[Math.floor(Math.random() * names.length)];
    const texts = [
      "Hi chat!",
      "!jump",
      "That was amazing",
      "!color #f9a8d4",
      ids.length ? "!avatar " + ids[Math.floor(Math.random() * ids.length)] : "Let’s go!",
    ];
    onMessage({ username: name, displayName: name, text: texts[Math.floor(Math.random() * texts.length)] });
  }, 1800);
  return { disconnect: () => clearInterval(timer) };
}
