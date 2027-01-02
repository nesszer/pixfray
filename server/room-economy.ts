import { hiddenResults, pairRankedLeft, parseGameCommand, shownProfile } from "./game.ts";
import { hasOpenDuel } from "./duel-day.ts";
import { channelState, isOn } from "./channels.ts";
import { logRoomEvent } from "./developer.ts";
import { getChatAdapter } from "./chat-adapter.ts";
import { channelPlatform } from "./platforms.ts";
import { effectiveStats, HATS, hatUnlocked, pointsFor, spentOn } from "./upgrades.ts";
import type { Stat } from "./upgrades.ts";
import { hatPrice, MAX_PET_SLOTS, parseRoll, petCatalog, petSlotPrice, rollLegendary } from "./pets.ts";
import { cleanPetSpots, splitMorePets } from "./pet-ids.ts";
import { buildOf, COSMETIC_KINDS, cosmeticItem, cosmeticPrice, MAX_BUILDS, slotPrice } from "./cosmetics.ts";
import type { CosmeticKind } from "./cosmetics.ts";
import type { CheckinReply, GiveReply } from "./replies.ts";
import { crownCheckin, recordCrown } from "./crown.ts";
import type { Duel, GameState, LiveStream } from "./model.ts";
import { errorText, getProfile, getProfileByUsername, MAX_DOLLARS, safeJsonParse } from "./room-shared.ts";
import type { JsonObject, ProfileTable } from "./room-shared.ts";
import type { ActorRole } from "./parse.ts";
import type { ChannelRoom } from "./channel.ts";

type Owned = {
  pets: string[];
  hats: string[];
  slots: number;
  /** Pet slots this fighter has: the free one plus each bought "petslot" (max server/pet-ids.ts MAX_PET_SLOTS). */
  petSlots: number;
  rolls: { [pet: string]: Stat[] };
  rerolled: string[];
} & { [kind in CosmeticKind]: string[] };
type CheckinRow = Pick<
  ProfileTable,
  Stat | "wins" | "losses" | "bonus_points" | "streak" | "last_stream" | "last_stream_seq" | "free_miss_at"
>;
const LIVE_CACHE_MS = 60_000; // !checkin asks Twitch whether the channel is live at most once a minute
const LIVE_STALE_MS = 5 * 60_000; // how old a "live" answer a duel may use while a new one is fetched
const FREE_MISS_MS = 7 * 24 * 60 * 60_000; // a streak survives one missed stream per week
// Extra points when the streak reaches one of these streams (config.streakBonus).
const STREAK_MILESTONES = new Map([
  [3, 1],
  [7, 1],
  [14, 1],
  [30, 1],
  [60, 2],
  [100, 3],
  [200, 5],
  [365, 10],
]);
const MAX_BONUS = 1_000_000; // stored check-in points; a sanity bound, far past any real streak
const MAX_GIFT = 10_000; // the most a mod can add or take back in one gift
const MOD_GIFT_PER_DAY = 2_000; // the most one mod (not the broadcaster or the owner) adds on a channel per UTC day

// !checkin: once per live stream. A streak counts this channel's streams with check-ins in a row (one missed stream a
// week is forgiven); points are kept apart from wins (bonus_points), so a rank reset keeps them.
export async function checkin(
  room: ChannelRoom,
  channel: string,
  { userId }: { userId: string },
  now = Date.now(),
): Promise<CheckinReply> {
  if (!userId || !getProfile(room, userId, room.readState(channel).config)) return { reason: "no_fighter" };
  const stream = await liveOrError(room, channel, now);
  if (stream === "error") return { reason: "twitch_error" };
  // Test mode while offline: the check-in a next stream would give, worked out the same way but never saved.
  if (!stream && !checkinTest(room, now)) return { reason: "not_live" };
  return room.transaction((): CheckinReply => {
    const sql = room.ctx.storage.sql,
      state = room.readState(channel),
      config = state.config;
    const row = sql
      .exec<CheckinRow>(
        "SELECT wins, losses, bonus_points, streak, last_stream, last_stream_seq, free_miss_at, power, guard, luck, crit, dodge, counter, vitality FROM profiles WHERE user_id = ?",
        userId,
      )
      .toArray()[0];
    if (!row) return { reason: "no_fighter" };
    if (stream?.id === row.last_stream) return { reason: "already_checked_in", streak: row.streak };
    if (stream)
      sql.exec(
        "INSERT OR IGNORE INTO streams (stream_id, started_at) VALUES (?, ?)",
        stream.id,
        stream.startedAt || now,
      );
    const seq = stream
      ? // its row was inserted just above
        sql.exec<{ seq: number }>("SELECT seq FROM streams WHERE stream_id = ?", stream.id).toArray()[0]!.seq
      : (sql.exec<{ seq: number | null }>("SELECT MAX(seq) AS seq FROM streams").toArray()[0]?.seq || 0) + 1;
    const missed = row.last_stream_seq > 0 ? seq - row.last_stream_seq - 1 : -1;
    const freeMiss = missed === 1 && now - row.free_miss_at >= FREE_MISS_MS;
    const streak = missed === 0 || freeMiss ? row.streak + 1 : 1;
    const extra = config.streakBonus ? STREAK_MILESTONES.get(streak) || 0 : 0;
    const milestone = extra > 0;
    const points = config.checkinPoints + extra;
    const bonus = Math.min(MAX_BONUS, row.bonus_points + points);
    // The total counts only wins the stream has shown, like !wallet: a quick duel still playing doesn't give it away.
    const hidden = hiddenResults(state, now).get(userId);
    const earned = { wins: row.wins - (hidden?.wins || 0), bonus, losses: row.losses - (hidden?.losses || 0) };
    const total = pointsFor(earned),
      unspent = Math.max(0, total - spentOn(effectiveStats(row, earned)));
    if (!stream) return { reason: "checked_in", test: true, streak, points, milestone, freeMiss, total, unspent };
    sql.exec(
      "UPDATE profiles SET bonus_points = ?, checkins = checkins + 1, streak = ?, last_stream = ?, last_stream_seq = ?, free_miss_at = ? WHERE user_id = ?",
      bonus,
      streak,
      stream.id,
      seq,
      freeMiss ? now : row.free_miss_at,
      userId,
    );
    const active = state.players.find((p) => p.userId === userId);
    if (active) {
      active.bonus = bonus;
      room.writeState(state);
    } // the next duel counts the new points
    return {
      reason: "checked_in",
      streak,
      points,
      milestone,
      freeMiss,
      total,
      unspent,
      crown: crownCheckin(room, userId, now),
    };
  });
}

// !wallet: dollars, upgrade points and streak as the stream has shown them (a quick duel's payout stays hidden too).
export function wallet(room: ChannelRoom, channel: string, userId: string) {
  const state = room.readState(channel);
  const saved = userId ? getProfile(room, userId, state.config) : null;
  const profile = saved && shownProfile(saved, hiddenResults(state, Date.now()));
  if (!profile) return null;
  // Rank by stored dollars among the channel's saved fighters (others' hidden payouts count, a few dollars at most).
  const richer =
    room.ctx.storage.sql
      .exec<{ n: number }>(
        "SELECT COUNT(*) AS n FROM profiles WHERE dollars > ? AND user_id <> ?",
        profile.dollars,
        userId,
      )
      .toArray()[0]?.n ?? 0;
  return {
    dollars: profile.dollars,
    style: profile.styleDollars,
    points: pointsFor(profile),
    streak: profile.streak,
    rank: richer + 1,
  };
}

// !give @name amount: dollars from one saved fighter to another, only while the channel is live, after giveMinDuels
// finished duels (config, with giveEnabled). No limit per stream; "all" gives every dollar the giver can spend.
export async function give(
  room: ChannelRoom,
  channel: string,
  { userId, target, amount: asked }: { userId: string; target: string; amount: number | "all" | null },
  now = Date.now(),
): Promise<GiveReply> {
  const config = room.readState(channel).config;
  if (!config.giveEnabled) return { reason: "give_off" };
  const giver = userId && getProfile(room, userId, config);
  if (!giver) return { reason: "no_fighter" };
  if (!target || (asked !== "all" && (!Number.isInteger(asked) || asked < 1))) return { reason: "give_usage" };
  const to = getProfileByUsername(room, target, config, channelPlatform(channel) ?? "twitch");
  if (!to) return { reason: "target_not_found" };
  if (to.userId === giver.userId) return { reason: "self_give" };
  const stream = await liveOrError(room, channel, now);
  if (stream === "error") return { reason: "twitch_error" };
  if (!stream) return { reason: "not_live" };
  return room.transaction((): GiveReply => {
    const sql = room.ctx.storage.sql,
      state = room.readState(channel),
      cfg = state.config;
    // Re-checked here: a mod may have turned gifts off while the live check above was awaiting Helix.
    if (!cfg.giveEnabled) return { reason: "give_off" };
    const row = sql
      .exec<Pick<ProfileTable, "wins" | "losses" | "dollars">>(
        "SELECT wins, losses, dollars FROM profiles WHERE user_id = ?",
        giver.userId,
      )
      .toArray()[0];
    if (!row) return { reason: "no_fighter" };
    // Spend only what the stream has shown: a quick duel's payout or result still hidden doesn't count yet.
    const h = hiddenResults(state, now).get(giver.userId) || { wins: 0, losses: 0, dollars: 0 };
    const duels = row.wins + row.losses - h.wins - h.losses,
      dollars = Math.max(0, row.dollars - h.dollars);
    if (duels < cfg.giveMinDuels) return { reason: "too_few_duels", duels, need: cfg.giveMinDuels };
    const amount = asked === "all" ? dollars : (asked as number); // a number: checked above
    if (amount < 1 || amount > dollars) return { reason: "not_enough", dollars };
    // A wallet holds at most MAX_DOLLARS; a gift that wouldn't fit is refused rather than losing the rest.
    // The receiver is read here, inside the transaction: the live check above awaits Helix, and their fighter may be gone by now.
    const receiver = sql
      .exec<Pick<ProfileTable, "dollars">>("SELECT dollars FROM profiles WHERE user_id = ?", to.userId)
      .toArray()[0];
    if (!receiver) return { reason: "target_not_found" };
    const space = MAX_DOLLARS - receiver.dollars;
    if (amount > space) return { reason: "target_full", to: to.displayName || to.username, room: Math.max(0, space) };
    sql.exec("UPDATE profiles SET dollars = dollars - ? WHERE user_id = ?", amount, giver.userId);
    sql.exec("UPDATE profiles SET dollars = dollars + ? WHERE user_id = ?", amount, to.userId);
    return {
      reason: "given",
      amount,
      to: to.displayName || to.username,
      dollars: dollars - amount,
    };
  });
}

export function owned(room: ChannelRoom, userId: string): Owned {
  const out: Owned = {
    pets: [],
    hats: [],
    // one empty list per cosmetic kind
    ...(Object.fromEntries(COSMETIC_KINDS.map((k): [CosmeticKind, string[]] => [k, []])) as {
      [kind in CosmeticKind]: string[];
    }),
    slots: 1,
    petSlots: 1,
    rolls: {},
    rerolled: [],
  };
  for (const r of room.ctx.storage.sql
    .exec<{ kind: string; item_id: string; roll: string; rerolled: number }>(
      "SELECT kind, item_id, roll, rerolled FROM owned_items WHERE user_id = ? ORDER BY bought_at, rowid",
      userId,
    )
    .toArray()) {
    if (r.kind === "pet") {
      out.pets.push(r.item_id);
      if (r.roll) out.rolls[r.item_id] = parseRoll(r.roll);
      if (r.rerolled) out.rerolled.push(r.item_id);
    } else if (r.kind === "hat") out.hats.push(r.item_id);
    else if (r.kind === "slot") out.slots += 1;
    else if (r.kind === "petslot") out.petSlots += 1;
    // a cosmetic kind; any other reads undefined and is skipped
    else if (out[r.kind as CosmeticKind]) out[r.kind as CosmeticKind].push(r.item_id);
  }
  return out;
}

export function ownsItem(room: ChannelRoom, userId: string, kind: unknown, id: unknown): boolean {
  return (
    room.ctx.storage.sql
      .exec("SELECT 1 FROM owned_items WHERE user_id = ? AND kind = ? AND item_id = ?", userId, kind, id)
      .toArray().length > 0
  );
}

export function buildSlots(room: ChannelRoom, userId: string): number {
  return (
    1 +
    room.ctx.storage.sql
      .exec<{ n: number }>("SELECT COUNT(*) AS n FROM owned_items WHERE user_id = ? AND kind = 'slot'", userId)
      .toArray()[0]!.n // COUNT(*) always returns one row
  );
}

/** How many pets this fighter may bring: the free slot plus each bought one (shop kind "petslot"). */
export function petSlots(room: ChannelRoom, userId: string): number {
  return (
    1 +
    room.ctx.storage.sql
      .exec<{ n: number }>("SELECT COUNT(*) AS n FROM owned_items WHERE user_id = ? AND kind = 'petslot'", userId)
      .toArray()[0]!.n // COUNT(*) always returns one row
  );
}

// Every build slot's loadout, in slot order; null for a bought slot that was never saved. The active slot is
// always the profile itself (a fighter saved before builds has no row yet).
export function builds(
  room: ChannelRoom,
  profile: { readonly [field: string]: unknown; userId: string; build?: number | undefined },
) {
  const out = Array.from({ length: buildSlots(room, profile.userId) }, (): JsonObject | null => null);
  const pets = new Set(owned(room, profile.userId).pets);
  for (const r of room.ctx.storage.sql
    .exec<{ slot: number; data: string }>("SELECT slot, data FROM builds WHERE user_id = ?", profile.userId)
    .toArray()) {
    if (r.slot >= out.length) continue;
    const build = safeJsonParse<{ pet?: unknown; morePets?: unknown; [field: string]: unknown }, null>(r.data, null);
    // A pet an owner no longer has (an upload a mod deleted, say) comes out of the pack, which closes its gap: the
    // first kept follower leads once its lead went. (The ids are strings but for a hand-edited row, which owns nothing.)
    if (build) {
      // Spots align to the raw pack first, so a pet that goes takes its spot with it and each survivor keeps its own.
      const rawIds = [
        ...(typeof build.pet === "string" && build.pet ? [build.pet] : []),
        ...splitMorePets(build.morePets),
      ];
      const rawSpots = cleanPetSpots(build.petSpots, rawIds.length);
      const kept = rawIds
        .map((id, at) => ({ id, spot: rawSpots[at] ?? "" }))
        .filter((entry, at, all) => pets.has(entry.id) && all.findIndex((other) => other.id === entry.id) === at);
      const lead = kept[0]?.id ?? "";
      build.pet = lead;
      build.morePets = lead ? kept.slice(1).map((entry) => entry.id) : [];
      build.petSpots = lead
        ? cleanPetSpots(
            kept.map((entry) => entry.spot),
            kept.length,
          )
        : [];
    }
    out[r.slot] = build;
  }
  if ((profile.build || 0) < out.length) out[profile.build || 0] = buildOf(profile);
  return out;
}

// Shop: paid with the dollars the stream has shown. A pet or a pet slot takes duel dollars only; anything else spends
// style dollars first. Buying doesn't equip; the dashboard selects it and the viewer saves.
export function buy(
  room: ChannelRoom,
  channel: string,
  userId: string,
  { kind, id, price: expected }: { kind?: unknown; id?: unknown; price?: unknown },
) {
  return room.transaction(() => {
    const sql = room.ctx.storage.sql,
      state = room.readState(channel),
      config = state.config,
      now = Date.now();
    const row = sql
      .exec<Pick<ProfileTable, "wins" | "dollars" | "style_dollars">>(
        "SELECT wins, dollars, style_dollars FROM profiles WHERE user_id = ?",
        userId,
      )
      .toArray()[0];
    if (!row) return { ok: false, reason: "no_fighter" };
    const h = hiddenResults(state, now).get(userId) || { wins: 0, dollars: 0 };
    let price: number | null = null;
    const pet = kind === "pet" ? petCatalog(sql, channel, config).find((p) => p.id === id) : undefined;
    if (kind === "pet") price = pet?.price ?? null;
    else if (kind === "hat") {
      const hat = HATS.find((x) => x.id && x.id === id);
      if (hat && hatUnlocked(hat.id, row.wins - h.wins)) return { ok: false, reason: "already_unlocked" };
      if (hat && hatPrice(hat, config) === null) return { ok: false, reason: "hats_not_for_sale" };
      price = hat ? hatPrice(hat, config) : null;
    } else if (kind === "slot") {
      const slots = buildSlots(room, userId);
      if (slots >= MAX_BUILDS) return { ok: false, reason: "max_slots" };
      price = slotPrice(slots, config);
      id = String(slots + 1); // the slot number it adds, so each bought slot is its own owned_items row
    } else if (kind === "petslot") {
      // The next pet slot only: a pet slot has no id of its own, and the 1st one is free.
      if (id !== "") return { ok: false, reason: "unknown_item" };
      const slots = petSlots(room, userId);
      if (slots >= MAX_PET_SLOTS) return { ok: false, reason: "max_pet_slots" };
      price = petSlotPrice(slots, config);
      id = String(slots + 1); // so each bought pet slot is its own owned_items row
      // includes() is true only for a cosmetic kind; cosmeticItem finds no item for an id that isn't a string
    } else if (COSMETIC_KINDS.includes(kind as CosmeticKind)) {
      const item = cosmeticItem(kind as CosmeticKind, id as string);
      if (item?.loot) return { ok: false, reason: "loot_only" };
      if (item?.boss) return { ok: false, reason: "boss_only" };
      price = item ? cosmeticPrice(kind as CosmeticKind, config) : null;
    }
    if (price === null) return { ok: false, reason: "unknown_item" };
    if (ownsItem(room, userId, kind, id)) return { ok: false, reason: "owned" };
    // The page sends the price it showed; a mod may have changed it since, and the viewer should see the new one first.
    if (expected !== undefined && expected !== price) return { ok: false, reason: "price_changed", price };
    const dollars = Math.max(0, row.dollars - h.dollars),
      // A pet and a pet slot both add to the fighter's stats, so only duel dollars pay for them.
      fromStyle = kind === "pet" || kind === "petslot" ? 0 : Math.min(row.style_dollars, price),
      fromDollars = price - fromStyle;
    if (fromDollars > dollars)
      return { ok: false, reason: "not_enough", price, dollars, styleDollars: row.style_dollars };
    sql.exec(
      "UPDATE profiles SET dollars = dollars - ?, style_dollars = style_dollars - ? WHERE user_id = ?",
      fromDollars,
      fromStyle,
      userId,
    );
    sql.exec(
      "INSERT INTO owned_items (user_id, kind, item_id, price, bought_at, roll) VALUES (?, ?, ?, ?, ?, ?)",
      userId,
      kind,
      id,
      price,
      now,
      pet?.tier === "legendary" ? rollLegendary().join(",") : "",
    );
    logRoomEvent(room, "command", userId + " bought " + kind + " " + id + " for " + price, {
      channel,
      action: "buy",
      userId,
      kind,
      id,
      price,
      fromStyle,
    });
    return {
      ok: true,
      reason: "bought",
      kind,
      id,
      price,
      dollars: dollars - fromDollars,
      styleDollars: row.style_dollars - fromStyle,
      owned: owned(room, userId),
    };
  });
}

// A legendary pet's one free reroll (shop kind "reroll"): new rolled stats, never the same set. Refused while that pet
// is in an open duel, like a build change. state is the stage to broadcast when the pet is out.
export function reroll(room: ChannelRoom, channel: string, userId: string, id: string) {
  return room.transaction(() => {
    const sql = room.ctx.storage.sql,
      state = room.readState(channel);
    const fighter = sql
      .exec<Pick<ProfileTable, "dollars" | "style_dollars">>(
        "SELECT dollars, style_dollars FROM profiles WHERE user_id = ?",
        userId,
      )
      .toArray()[0];
    if (!fighter) return { ok: false, reason: "no_fighter" };
    const pet = petCatalog(sql, channel, state.config).find((p) => p.id === id);
    const row =
      pet?.tier === "legendary"
        ? sql
            .exec<{ roll: string; rerolled: number }>(
              "SELECT roll, rerolled FROM owned_items WHERE user_id = ? AND kind = 'pet' AND item_id = ?",
              userId,
              id,
            )
            .toArray()[0]
        : undefined;
    if (!row) return { ok: false, reason: "unknown_item" };
    if (row.rerolled) return { ok: false, reason: "rerolled" };
    // Brought in any of the three places counts as worn on stage (the reroll would change the summed boost).
    const out = state.players.some((p) => p.userId === userId && (p.pet === id || Boolean(p.morePets?.includes(id))));
    if (out && hasOpenDuel(state, userId)) return { ok: false, reason: "in_duel" };
    const roll = rollLegendary(Math.random, parseRoll(row.roll));
    sql.exec(
      "UPDATE owned_items SET roll = ?, rerolled = 1 WHERE user_id = ? AND kind = 'pet' AND item_id = ?",
      roll.join(","),
      userId,
      id,
    );
    logRoomEvent(room, "command", userId + " rerolled pet " + id + " to " + roll.join(","), {
      channel,
      action: "reroll",
      userId,
      id,
    });
    const changed = out && syncPetBoosts(room, state, [userId]);
    if (changed) {
      state.revision += 1;
      room.writeState(state);
    }
    const dollars = Math.max(0, fighter.dollars - (hiddenResults(state, Date.now()).get(userId)?.dollars || 0));
    return {
      ok: true,
      reason: "rerolled",
      kind: "reroll",
      id,
      dollars,
      styleDollars: fighter.style_dollars,
      owned: owned(room, userId),
      state: changed ? state : null,
    };
  });
}

// Fighters on stage whose pets' stored rolls differ from the boost they carry take the stored sum; true when any did.
export function syncPetBoosts(room: ChannelRoom, state: GameState, userIds: readonly string[]): boolean {
  let changed = false;
  for (const p of state.players) {
    if (!p.pet || !userIds.includes(p.userId)) continue;
    const saved = getProfile(room, p.userId, state.config);
    // only a fighter still bringing the same pack, so a save mid-flight never borrows another's boost
    if (!saved || saved.pet !== p.pet || (saved.morePets || []).join() !== (p.morePets || []).join()) continue;
    if (JSON.stringify(saved.petBoost) === JSON.stringify(p.petBoost)) continue;
    p.petBoost = saved.petBoost;
    changed = true;
  }
  return changed;
}

/** giftDollars' answer: error and left only on a mod's limits. */
type GiftOutcome =
  | { ok: false; reason: string; error?: string; left?: number }
  | { ok: true; reason: "dollars_gifted"; username: string; displayName: string; amount: number; dollars: number };
// Mod gift from the admin page: adds dollars to a saved fighter, or takes them back with a negative amount (never below 0).
// A mod (role "mod") can't gift themselves, and adds at most MOD_GIFT_PER_DAY a UTC day on this channel, counted in
// mod_gifts; taking dollars back isn't counted. The broadcaster and the owner have neither limit.
export function giftDollars(
  room: ChannelRoom,
  channel: string,
  payload: JsonObject,
  actorId: string,
  actorName: string,
  actorRole: ActorRole = "mod",
  now: number = Date.now(),
): GiftOutcome {
  const amount = Number(payload.amount);
  if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > MAX_GIFT)
    return { ok: false, reason: "invalid_amount" };
  const row = getProfileByUsername(
    room,
    payload.username,
    room.readState(channel).config,
    channelPlatform(channel) ?? "twitch",
  );
  if (!row) return { ok: false, reason: "profile_not_found" };
  const sql = room.ctx.storage.sql,
    mod = actorRole === "mod",
    day = new Date(now).toISOString().slice(0, 10);
  if (mod && row.userId === actorId)
    return { ok: false, reason: "self_gift", error: "Mods can't gift dollars to themselves" };
  const dollars = Math.max(0, Math.min(MAX_DOLLARS, row.dollars + amount));
  const credited = Math.max(0, dollars - row.dollars); // what the receiver can take counts against the mod's day
  if (mod && amount > 0) {
    const given = Number(
      sql
        .exec<{ amount: number }>("SELECT amount FROM mod_gifts WHERE actor_id = ? AND day = ?", actorId, day)
        .toArray()[0]?.amount || 0,
    );
    if (given + amount > MOD_GIFT_PER_DAY) {
      const left = Math.max(0, MOD_GIFT_PER_DAY - given);
      const error = `A mod can add at most $${MOD_GIFT_PER_DAY.toLocaleString("en-US")} a day here; you have $${left.toLocaleString("en-US")} left today`;
      return { ok: false, reason: "gift_daily_limit", error, left };
    }
    sql.exec("DELETE FROM mod_gifts WHERE day <> ?", day); // only today's totals matter
    sql.exec(
      "INSERT INTO mod_gifts (actor_id, day, amount) VALUES (?, ?, ?) ON CONFLICT(actor_id, day) DO UPDATE SET amount = amount + excluded.amount",
      actorId,
      day,
      credited,
    );
  }
  sql.exec("UPDATE profiles SET dollars = ? WHERE user_id = ?", dollars, row.userId);
  logRoomEvent(room, "command", `${actorName || actorId} gift ${amount} -> ${row.username}`, {
    channel,
    action: "giftDollars",
    actorId,
    actorName,
    userId: row.userId,
    user: row.username,
    amount,
    dollars,
  });
  return {
    ok: true,
    reason: "dollars_gifted",
    username: row.username,
    displayName: row.displayName,
    amount,
    dollars,
  };
}

// Mods start one pair's ranked count for this stream over (game.ts resetPair), by Twitch login, from the mod page or
// !resetpair @a @b in chat.
export function resetPair(
  room: ChannelRoom,
  channel: string,
  a: unknown,
  b: unknown,
  actorId: string,
  actorName: string,
) {
  const platform = channelPlatform(channel) ?? "twitch";
  const config = room.readState(channel).config,
    find = (name: unknown) => getProfileByUsername(room, name, config, platform);
  const one = find(a),
    two = find(b);
  if (!one || !two) return { ok: false, reason: "profile_not_found", missing: one ? String(b || "") : String(a || "") };
  const out = room.advance(
    channel,
    { type: "admin", actorId, actorName, action: "resetPair", payload: { a: one.userId, b: two.userId } },
    Date.now(),
  );
  if (!out.result.ok) return { ok: false, reason: out.result.reason || "invalid_pair" };
  logRoomEvent(room, "command", `${actorName || actorId} reset pair ${one.username} ${two.username}`, {
    channel,
    action: "resetPair",
    actorId,
    actorName,
    a: one.username,
    b: two.username,
    amount: out.result.amount,
  });
  return {
    ok: true,
    reason: "pair_reset",
    a: one.displayName || one.username,
    b: two.displayName || two.username,
    left: pairRankedLeft(out.state, one.userId, two.userId),
  };
}

// What a finished duel is worth to its fighters: dollars, then points in the weekly crown race. Both always run.
export function settleDuels(room: ChannelRoom, state: GameState, now: number): boolean {
  const paid = payDuels(room, state);
  return recordCrown(room, state, now) || paid;
}

// Dollars for finished duels: game.ts finishDuel sets duel.payout, and this adds it to the saved profiles once
// (duel.paid). Called inside the transaction that wrote the result; returns true when the state needs writing.
function payDuels(room: ChannelRoom, state: GameState): boolean {
  let paid = false;
  // paid is the room's own mark, kept on the duel but not part of the game's Duel type
  for (const duel of state.duels as (Duel & { paid?: boolean })[]) {
    if (!duel.payout || duel.paid) continue;
    for (const [id, amount] of Object.entries(duel.payout))
      room.ctx.storage.sql.exec(
        "UPDATE profiles SET dollars = MIN(?, dollars + ?) WHERE user_id = ?",
        MAX_DOLLARS,
        amount,
        id,
      );
    duel.paid = true;
    paid = true;
  }
  return paid;
}

// Check-in test mode: {until, by} while on, else null. An expired row reads as off.
export function checkinTest(room: ChannelRoom, now = Date.now()) {
  const row = room.ctx.storage.sql
    .exec<{ until: number; by_name: string }>("SELECT until, by_name FROM checkin_test WHERE id = 1")
    .toArray()[0];
  return row && row.until > now ? { until: row.until, by: row.by_name } : null;
}

// False once the channel is turned off (its room is never told). Asked before the bot posts on its own.
export const botMayPost = async (room: ChannelRoom, channel: string) => isOn(await channelState(room.env, channel));
// A mod's saved !loot command: it answers instead of PixFray's, so drops stay shut.
export const customLoot = (room: ChannelRoom) =>
  room.ctx.storage.sql.exec("SELECT 1 FROM bot_commands WHERE name = '!loot'").toArray().length > 0;

// Twitch's answer on whether the channel is live (currentStream keeps it a minute). A failed lookup counts as offline.
export async function lootLive(room: ChannelRoom, channel: string, now: number): Promise<boolean> {
  try {
    return Boolean(await currentStream(room, channel, now));
  } catch (error) {
    logRoomEvent(room, "warn", "twitch stream lookup failed", { channel, via: "loot", error: errorText(error, 200) });
    return false;
  }
}

// The channel's live stream {id, startedAt} or null. Twitch's answer is kept for a minute; a failed lookup throws.
// quick (duels only): a "live" answer up to LIVE_STALE_MS old is used at once while one refresh runs behind it. An
// "offline" answer past its minute never is: the first duel of a stream would be unrated.
export async function currentStream(
  room: ChannelRoom,
  channel: string,
  now: number,
  quick = false,
): Promise<LiveStream | null> {
  if (room.env?.DEV_TOOLS_TOKEN) {
    const dev = room.ctx.storage.sql
      .exec<{ stream_id: string; started_at: number }>("SELECT stream_id, started_at FROM dev_live WHERE id = 1")
      .toArray()[0];
    if (dev) return dev.stream_id ? { id: dev.stream_id, startedAt: dev.started_at } : null;
  }
  const cached = room.liveCache;
  if (cached && now - cached.at < LIVE_CACHE_MS) return cached.stream;
  const adapter = getChatAdapter(channelPlatform(channel) ?? "twitch");
  if (!adapter.caps.liveCheck || !adapter.liveStream) return null;
  if (quick && cached?.stream && now - cached.at < LIVE_STALE_MS) {
    if (!room.liveRefresh) {
      const refresh = adapter
        .liveStream(room.env, channel)
        .then((stream) => {
          if (room.liveCache === cached) room.liveCache = { at: now, stream };
        })
        .catch((error) => {
          logRoomEvent(room, "warn", `live check failed: ${errorText(error, 80)}`, { channel });
        })
        .finally(() => {
          if (room.liveRefresh === refresh) room.liveRefresh = undefined;
        });
      room.liveRefresh = refresh;
      room.ctx.waitUntil(refresh);
    }
    return cached.stream;
  }
  const stream = await adapter.liveStream(room.env, channel);
  room.liveCache = { at: now, stream };
  return stream;
}

// currentStream for a command that needs the channel live; a failed lookup is logged and answers "error".
async function liveOrError(room: ChannelRoom, channel: string, now: number) {
  try {
    return await currentStream(room, channel, now);
  } catch (error) {
    logRoomEvent(room, "warn", "twitch stream lookup failed", { channel, error: errorText(error, 200) });
    return "error";
  }
}

// The live check for a chat line that can start a duel (game.ts noteStream): {id, startedAt}, null offline, or
// undefined (another command, no Twitch app, or Twitch didn't answer) so the room keeps its last answer.
export async function streamNews(room: ChannelRoom, channel: string, text: unknown, now: number) {
  const platform = channelPlatform(channel) ?? "twitch";
  const action = parseGameCommand(text, platform)?.action;
  if (action !== "duel" && action !== "accept" && action !== "rematch") return undefined;
  const dev =
    Boolean(room.env?.DEV_TOOLS_TOKEN) &&
    room.ctx.storage.sql.exec("SELECT 1 FROM dev_live WHERE id = 1").toArray().length > 0;
  const adapter = getChatAdapter(platform);
  const canAsk = adapter.caps.liveCheck && Boolean(adapter.liveStream);
  if (!dev && (platform === "twitch" ? !room.env?.TWITCH_CLIENT_ID : !canAsk)) return undefined;
  try {
    return await currentStream(room, channel, now, true);
  } catch (error) {
    logRoomEvent(room, "warn", `live check failed: ${errorText(error, 80)}`, { channel });
    return undefined;
  }
}
