// Chat boss storage and chat flow (server/boss.ts holds the pure rules): the one open fight, each viewer's hits,
// the atomic payout and title on the killing blow, the ending line chat is owed with retries, and the alarm timers.
// No Date.now or Math.random here: callers pass now and rand (agent-rules wall-clock).
import {
  BOSS_AUTO_QUIET_RETRY_MS,
  BOSS_AUTO_VIEWERS,
  BOSS_HIT_COOLDOWN_MS,
  BOSS_HIT_MAX,
  BOSS_MAX_PER_DAY,
  BOSS_PAID_CAP,
  BOSS_TITLE_ID,
  bossAutoWait,
  bossEndText,
  bossMaxHp,
  bossOpenText,
  bossRuns,
  pickBoss,
  rollBossDamage,
  utcDay,
} from "./boss.ts";
import { LOOT_OPEN_STALE_MS, LOOT_SUMMARY_GIVE_UP_MS, LOOT_SUMMARY_RETRY_MS } from "./loot.ts";
import { logRoomEvent } from "./developer.ts";
import { channelPlatform } from "./platforms.ts";
import { botMayPost, currentStream, lootLive, ownsItem } from "./room-economy.ts";
import { MAX_DOLLARS, normalizeUsername, validUserId } from "./room-shared.ts";
import { botSender, lootPending, noteBotSent, sendAsBot, sendBotLines } from "./room-bot.ts";
import { NEW_ACCOUNT_MS } from "./game.ts";
import { timersParked } from "./room-parking.ts";
import type { BossHit, BossResult, BossShow, GameState } from "./model.ts";
import type { ChannelRoom } from "./channel.ts";

type BossFightRow = {
  opened_at: number;
  closes_at: number;
  boss_id: string;
  name: string;
  hp: number;
  max_hp: number;
  hit_seq: number;
  fake: number;
};
type BossHitRow = {
  user_id: string;
  login: string;
  display_name: string;
  hits: number;
  damage: number;
  last_hit_at: number;
  reached_at: number;
  reached_seq: number;
};
type FightStateRow = {
  closes_at: number;
  opening_at: number;
  summary: string | null;
  summary_next: number;
};

/** Creates the two boss tables (called from ChannelRoom's constructor). */
export function initBossTables(sql: SqlStorage): void {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS boss_fight (id INTEGER PRIMARY KEY CHECK (id = 1), opened_at INTEGER NOT NULL DEFAULT 0, closes_at INTEGER NOT NULL DEFAULT 0, opening_at INTEGER NOT NULL DEFAULT 0, boss_id TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', hp INTEGER NOT NULL DEFAULT 0, max_hp INTEGER NOT NULL DEFAULT 0, hit_seq INTEGER NOT NULL DEFAULT 0, last_hitters INTEGER NOT NULL DEFAULT 0, last_boss_id TEXT NOT NULL DEFAULT '', day_utc INTEGER NOT NULL DEFAULT 0, day_count INTEGER NOT NULL DEFAULT 0, fake INTEGER NOT NULL DEFAULT 0, summary TEXT, summary_since INTEGER NOT NULL DEFAULT 0, summary_next INTEGER NOT NULL DEFAULT 0)",
  );
  sql.exec(
    "CREATE TABLE IF NOT EXISTS boss_hit (user_id TEXT PRIMARY KEY, login TEXT NOT NULL DEFAULT '', display_name TEXT NOT NULL DEFAULT '', hits INTEGER NOT NULL DEFAULT 0, damage INTEGER NOT NULL DEFAULT 0, last_hit_at INTEGER NOT NULL DEFAULT 0, reached_at INTEGER NOT NULL DEFAULT 0, reached_seq INTEGER NOT NULL DEFAULT 0)",
  );
  sql.exec("INSERT OR IGNORE INTO boss_fight (id) VALUES (1)");
}

/** Whether a !hit from this event would count right now (zero writes: checked before admitCommand). */
export function bossHitCounts(
  room: ChannelRoom,
  channel: string,
  ev: { chatter_user_id?: unknown } | undefined,
  now: number,
): boolean {
  if (room.readState(channel).config.botEnabled === false) return false;
  const userId = validUserId(ev?.chatter_user_id);
  if (!userId) return false;
  const sql = room.ctx.storage.sql;
  const fight = sql
    .exec<{ closes_at: number; hp: number }>("SELECT closes_at, hp FROM boss_fight WHERE id = 1")
    .toArray()[0];
  if (!fight || fight.closes_at <= now || fight.hp <= 0) return false;
  const hit = sql
    .exec<{ hits: number; last_hit_at: number }>("SELECT hits, last_hit_at FROM boss_hit WHERE user_id = ?", userId)
    .toArray()[0];
  if (hit && (hit.hits >= BOSS_HIT_MAX || now - hit.last_hit_at < BOSS_HIT_COOLDOWN_MS)) return false;
  return true;
}

/** A fight is open, closed but not yet summed, or its open line is in flight (not stale). */
export function bossPending(room: ChannelRoom, now: number): boolean {
  const row = room.ctx.storage.sql
    .exec<FightStateRow>("SELECT closes_at, opening_at, summary, summary_next FROM boss_fight WHERE id = 1")
    .toArray()[0];
  return Boolean(
    row &&
    (row.closes_at !== 0 ||
      row.summary !== null ||
      (row.opening_at !== 0 && now - row.opening_at < LOOT_OPEN_STALE_MS)),
  );
}

/** When a running fight will end (its closes_at), or now when none is running (an owed summary or in-flight open). */
export function bossEndsAt(room: ChannelRoom, now: number): number {
  const row = room.ctx.storage.sql
    .exec<{ closes_at: number }>("SELECT closes_at FROM boss_fight WHERE id = 1")
    .toArray()[0];
  return row && row.closes_at > 0 ? row.closes_at : now;
}

/** The open fight as overlays see it (snapshot and open/hit pushes): empty while none is open, never hits or result. */
export function bossShow(room: ChannelRoom): BossShow {
  const row = room.ctx.storage.sql
    .exec<{ opened_at: number; closes_at: number; boss_id: string; name: string; hp: number; max_hp: number }>(
      "SELECT opened_at, closes_at, boss_id, name, hp, max_hp FROM boss_fight WHERE id = 1",
    )
    .toArray()[0];
  if (!row || row.closes_at === 0) return { openedAt: 0, closesAt: 0, bossId: "", name: "", hp: 0, maxHp: 0 };
  return {
    openedAt: row.opened_at,
    closesAt: row.closes_at,
    bossId: row.boss_id,
    name: row.name,
    hp: row.hp,
    maxHp: row.max_hp,
  };
}

/** A saved custom !boss or !hit row: it answers instead, so a boss stays shut (like customLoot). */
function customBoss(room: ChannelRoom): boolean {
  return room.ctx.storage.sql.exec("SELECT 1 FROM bot_commands WHERE name IN ('!boss', '!hit')").toArray().length > 0;
}

/** Whether this open still holds its reservation (stamp), rather than one a later open took over after it went stale. */
function ownsBossOpen(room: ChannelRoom, stamp: number): boolean {
  return (
    room.ctx.storage.sql.exec<{ opening_at: number }>("SELECT opening_at FROM boss_fight WHERE id = 1").toArray()[0]
      ?.opening_at === stamp
  );
}

// Reserves the open before its line goes out, checked and set in one transaction (like reserveLootOpen).
function reserveBossOpen(room: ChannelRoom, now: number, stamp: number): string {
  return room.transaction((): string => {
    const sql = room.ctx.storage.sql;
    const row = sql
      .exec<{
        closes_at: number;
        hp: number;
        day_utc: number;
        day_count: number;
      }>("SELECT closes_at, hp, day_utc, day_count FROM boss_fight WHERE id = 1")
      .toArray()[0];
    if (row && row.closes_at > now && row.hp > 0) return "already_open";
    if (lootPending(room, now)) return "loot_open";
    if (bossPending(room, now)) return "leaving";
    if (row && row.day_utc === utcDay(now) && row.day_count >= BOSS_MAX_PER_DAY) return "daily_cap";
    sql.exec("UPDATE boss_fight SET opening_at = ? WHERE id = 1", stamp);
    return "";
  });
}

// Opens the fight at `at` with the picked boss and its fixed health; empties the last fight's hits.
function openBossWindow(
  room: ChannelRoom,
  channel: string,
  at: number,
  fake: boolean,
  bossId: string,
  name: string,
): void {
  const config = room.readState(channel).config;
  const sql = room.ctx.storage.sql;
  room.transaction(() => {
    const row = sql
      .exec<{ last_hitters: number; day_utc: number; day_count: number }>(
        "SELECT last_hitters, day_utc, day_count FROM boss_fight WHERE id = 1",
      )
      .toArray()[0];
    const maxHp = bossMaxHp(row?.last_hitters ?? 0);
    const day = utcDay(at);
    const count = row && row.day_utc === day ? row.day_count + 1 : 1;
    sql.exec(
      "UPDATE boss_fight SET opened_at = ?, closes_at = ?, opening_at = 0, boss_id = ?, name = ?, hp = ?, max_hp = ?, hit_seq = 0, last_boss_id = ?, day_utc = ?, day_count = ?, fake = ?, auto_at = 0 WHERE id = 1",
      at,
      at + config.bossSec * 1000,
      bossId,
      name,
      maxHp,
      maxHp,
      bossId,
      day,
      count,
      fake ? 1 : 0,
    );
    sql.exec("DELETE FROM boss_hit");
  });
}

/** !boss: opens a fight with its line, once Twitch takes the line (like openLootDrop). Returns "" when it opened,
 * else "offline", "unavailable", "already_open", "loot_open", "leaving", "daily_cap" or "not_sent". */
export async function openBoss(
  room: ChannelRoom,
  channel: string,
  now: number,
  fake: string[] | null = null,
  rand: () => number = Math.random,
  clock: () => number = Date.now,
): Promise<string> {
  const sender = fake ? null : botSender(room);
  if (!fake && !sender) return "unavailable";
  if (!(await lootLive(room, channel, now))) return "offline";
  if (!fake && !(await botMayPost(room, channel))) return "unavailable";
  const botOn = fake || (botSender(room) && room.readState(channel).config.botEnabled !== false);
  if (!botOn || customBoss(room)) return "unavailable";
  const stamp = clock();
  const refused = reserveBossOpen(room, now, stamp);
  if (refused) return refused;
  let why = "not_sent";
  try {
    const config = room.readState(channel).config;
    const sql = room.ctx.storage.sql;
    const last = sql.exec<{ last_boss_id: string }>("SELECT last_boss_id FROM boss_fight WHERE id = 1").toArray()[0];
    const picked = pickBoss(rand, last?.last_boss_id || "");
    const { replies } = sendBotLines(room, [bossOpenText(picked.name, config.bossSec, config.botCompact)], channel, 1);
    const line = replies[0];
    if (line && sender) {
      const { out, failed } = await sendAsBot(room, sender, line, channel);
      noteBotSent(room, channel, [out], "boss");
      if (!failed && out.sent) why = "";
    } else if (line && fake) {
      fake.push(line);
      why = "";
    }
    if (!why) {
      if (ownsBossOpen(room, stamp)) {
        openBossWindow(room, channel, clock(), Boolean(fake), picked.id, picked.name);
        room.sendLive({ type: "boss", ...bossShow(room) });
      } else why = "unavailable";
    }
  } finally {
    if (why) room.ctx.storage.sql.exec("UPDATE boss_fight SET opening_at = 0 WHERE id = 1 AND opening_at = ?", stamp);
  }
  if (why) return why;
  await room.scheduleAlarm(room.readState(channel));
  return "";
}

// Pays the saved, old-enough hitters, gives the title on a win, and stores the ending line chat is owed. Runs inside the
// caller's transaction so the killing hit and its payout commit together (and exactly once).
function settleBossInTx(
  room: ChannelRoom,
  channel: string,
  origin: string,
  now: number,
  won: boolean,
  hitSeq: number,
): { result: BossResult; show: BossShow; summary: string | null } {
  const sql = room.ctx.storage.sql;
  const fight = sql
    .exec<BossFightRow>(
      "SELECT opened_at, closes_at, boss_id, name, hp, max_hp, hit_seq, fake FROM boss_fight WHERE id = 1",
    )
    .toArray()[0];
  const rows = sql
    .exec<BossHitRow>(
      "SELECT user_id, login, display_name, hits, damage, last_hit_at, reached_at, reached_seq FROM boss_hit ORDER BY damage DESC, reached_at ASC, reached_seq ASC, rowid ASC",
    )
    .toArray();
  const config = room.readState(channel).config;
  const hitters = rows.length;
  const topRow = rows[0];
  const top = topRow
    ? { userId: topRow.user_id, name: topRow.display_name || topRow.login, damage: topRow.damage }
    : null;
  const saved = new Set(
    sql
      .exec<{ user_id: string }>("SELECT user_id FROM profiles WHERE user_id IN (SELECT user_id FROM boss_hit)")
      .toArray()
      .map((r) => r.user_id),
  );
  const young = new Set(
    sql
      .exec<{ user_id: string }>(
        "SELECT user_id FROM profiles WHERE account_created_at > ? AND user_id IN (SELECT user_id FROM boss_hit)",
        now - NEW_ACCOUNT_MS,
      )
      .toArray()
      .map((r) => r.user_id),
  );
  const pay = hitters > 0 ? (won ? config.bossWinDollars : config.bossLossDollars) : 0;
  const paid: string[] = [];
  if (pay > 0) {
    for (const r of rows) {
      if (!saved.has(r.user_id) || young.has(r.user_id)) continue;
      const before =
        sql.exec<{ dollars: number }>("SELECT dollars FROM profiles WHERE user_id = ?", r.user_id).toArray()[0]
          ?.dollars ?? 0;
      sql.exec("UPDATE profiles SET dollars = MIN(?, dollars + ?) WHERE user_id = ?", MAX_DOLLARS, pay, r.user_id);
      const after =
        sql.exec<{ dollars: number }>("SELECT dollars FROM profiles WHERE user_id = ?", r.user_id).toArray()[0]
          ?.dollars ?? before;
      if (after > before) paid.push(r.user_id);
    }
  }
  let titleLogin = "";
  if (won) {
    for (const r of rows) {
      if (!saved.has(r.user_id) || young.has(r.user_id)) continue;
      if (ownsItem(room, r.user_id, "title", BOSS_TITLE_ID)) break;
      sql.exec(
        "INSERT OR IGNORE INTO owned_items (user_id, kind, item_id, price, bought_at, roll) VALUES (?, 'title', ?, 0, ?, '')",
        r.user_id,
        BOSS_TITLE_ID,
        now,
      );
      titleLogin = r.login;
      break;
    }
  }
  const noFighter = rows.some((r) => !saved.has(r.user_id));
  const summary =
    config.botEnabled === false
      ? null
      : bossEndText({
          name: fight?.name || "",
          won,
          hitters,
          top: topRow ? { login: topRow.login, damage: topRow.damage } : null,
          pay,
          paidCount: paid.length,
          hp: fight?.hp ?? 0,
          maxHp: fight?.max_hp ?? 1,
          titleLogin,
          compact: config.botCompact,
          invite: noFighter,
          origin,
          channel,
        });
  const fake = fight?.fake === 1;
  const storeSummary = summary !== null && !fake && config.botEnabled !== false;
  if (summary && fake)
    logRoomEvent(room, "command", "fake chat boss summary (not posted): " + summary, { channel, via: "boss" });
  if (storeSummary)
    sql.exec(
      "UPDATE boss_fight SET closes_at = 0, hp = ?, hit_seq = ?, last_hitters = ?, summary = ?, summary_since = ?, summary_next = ? WHERE id = 1",
      won ? 0 : (fight?.hp ?? 0),
      hitSeq,
      hitters,
      summary,
      now,
      now,
    );
  else
    sql.exec(
      "UPDATE boss_fight SET closes_at = 0, hp = ?, hit_seq = ?, last_hitters = ?, summary = NULL, summary_since = 0, summary_next = 0 WHERE id = 1",
      won ? 0 : (fight?.hp ?? 0),
      hitSeq,
      hitters,
    );
  const result: BossResult = { won, hitters, top, pay, paid: paid.slice(0, BOSS_PAID_CAP) };
  const show: BossShow = {
    openedAt: fight?.opened_at ?? 0,
    closesAt: 0,
    bossId: fight?.boss_id || "",
    name: fight?.name || "",
    hp: won ? 0 : (fight?.hp ?? 0),
    maxHp: fight?.max_hp ?? 0,
  };
  return { result, show, summary };
}

/** A counted !hit: one atomic transaction rolls damage, saves the hit and (at 0 health) settles the fight exactly once.
 * Never replies in chat. */
export async function bossHitCommand(
  room: ChannelRoom,
  channel: string,
  ev: { chatter_user_id?: unknown; chatter_user_login?: unknown; chatter_user_name?: unknown },
  origin: string,
  now: number,
  rand: () => number,
  fake: boolean,
): Promise<void> {
  const platform = channelPlatform(channel) ?? "twitch";
  const userId = validUserId(ev.chatter_user_id);
  const login = normalizeUsername(ev.chatter_user_login, platform);
  const displayName = String(ev.chatter_user_name || login)
    .trim()
    .slice(0, 48);
  if (!userId || !login) return;
  const sql = room.ctx.storage.sql;
  const out = room.transaction((): { hit: BossHit; result?: BossResult; show: BossShow } | null => {
    const fight = sql
      .exec<BossFightRow>(
        "SELECT opened_at, closes_at, boss_id, name, hp, max_hp, hit_seq, fake FROM boss_fight WHERE id = 1",
      )
      .toArray()[0];
    if (!fight || fight.closes_at <= now || fight.hp <= 0) return null;
    const prev = sql
      .exec<{ hits: number; last_hit_at: number }>("SELECT hits, last_hit_at FROM boss_hit WHERE user_id = ?", userId)
      .toArray()[0];
    if (prev && (prev.hits >= BOSS_HIT_MAX || now - prev.last_hit_at < BOSS_HIT_COOLDOWN_MS)) return null;
    const damage = rollBossDamage(rand);
    const n = fight.hit_seq + 1;
    const newHp = Math.max(0, fight.hp - damage);
    if (prev)
      sql.exec(
        "UPDATE boss_hit SET login = ?, display_name = ?, hits = hits + 1, damage = damage + ?, last_hit_at = ?, reached_at = ?, reached_seq = ? WHERE user_id = ?",
        login,
        displayName || login,
        damage,
        now,
        now,
        n,
        userId,
      );
    else
      sql.exec(
        "INSERT INTO boss_hit (user_id, login, display_name, hits, damage, last_hit_at, reached_at, reached_seq) VALUES (?, ?, ?, 1, ?, ?, ?, ?)",
        userId,
        login,
        displayName || login,
        damage,
        now,
        now,
        n,
      );
    const hit: BossHit = { n, userId, name: displayName || login, damage };
    if (newHp > 0) {
      sql.exec("UPDATE boss_fight SET hp = ?, hit_seq = ? WHERE id = 1", newHp, n);
      return {
        hit,
        show: {
          openedAt: fight.opened_at,
          closesAt: fight.closes_at,
          bossId: fight.boss_id,
          name: fight.name,
          hp: newHp,
          maxHp: fight.max_hp,
        },
      };
    }
    const settled = settleBossInTx(room, channel, origin, now, true, n);
    return { hit, result: settled.result, show: settled.show };
  });
  if (!out) return;
  if (out.result) {
    room.sendLive({ type: "boss", ...out.show, hit: out.hit, result: out.result });
    if (!fake) {
      await postBossSummary(room, channel, now);
      await room.scheduleAlarm(room.readState(channel));
    }
  } else room.sendLive({ type: "boss", ...out.show, hit: out.hit });
}

/** Clears a fight silently (no result, no payout, no ending line) and tells overlays to walk the boss off. */
export function cancelBoss(room: ChannelRoom, channel: string): void {
  void channel;
  const sql = room.ctx.storage.sql;
  const row = sql
    .exec<FightStateRow>("SELECT closes_at, opening_at, summary, summary_next FROM boss_fight WHERE id = 1")
    .toArray()[0];
  if (!row) return;
  if (row.closes_at === 0 && row.opening_at === 0 && row.summary === null) return;
  const hadOpen = row.closes_at !== 0;
  sql.exec(
    "UPDATE boss_fight SET closes_at = 0, opening_at = 0, summary = NULL, summary_since = 0, summary_next = 0 WHERE id = 1",
  );
  sql.exec("DELETE FROM boss_hit");
  if (hadOpen) room.sendLive({ type: "boss", openedAt: 0, closesAt: 0, bossId: "", name: "", hp: 0, maxHp: 0 });
}

/** Closes a fight whose time ran out: pays the timeout amount and sends the ending line, or cancels silently when the
 * bot, PixFray or the stream is off. Retries an owed ending line. Returns true when a line went out. */
export async function postBossClose(room: ChannelRoom, channel: string, now: number, origin: string): Promise<boolean> {
  const sql = room.ctx.storage.sql;
  const row = sql
    .exec<{ closes_at: number; fake: number }>("SELECT closes_at, fake FROM boss_fight WHERE id = 1")
    .toArray()[0];
  const closesAt = row?.closes_at ?? 0;
  if (closesAt && now >= closesAt) {
    const config = room.readState(channel).config;
    const fake = row?.fake === 1;
    const mayPost = fake || (await botMayPost(room, channel));
    const live = fake || (await lootLive(room, channel, now));
    if (config.botEnabled === false || !mayPost || !live) cancelBoss(room, channel);
    else {
      const out = room.transaction((): { result: BossResult; show: BossShow } | null => {
        const fight = sql
          .exec<{ closes_at: number; hit_seq: number }>("SELECT closes_at, hit_seq FROM boss_fight WHERE id = 1")
          .toArray()[0];
        if (!fight || fight.closes_at === 0 || now < fight.closes_at) return null;
        const s = settleBossInTx(room, channel, origin, now, false, fight.hit_seq);
        return { result: s.result, show: s.show };
      });
      if (out) room.sendLive({ type: "boss", ...out.show, result: out.result });
    }
  }
  return postBossSummary(room, channel, now);
}

/** Posts the owed ending line once due, retrying every LOOT_SUMMARY_RETRY_MS until LOOT_SUMMARY_GIVE_UP_MS. */
async function postBossSummary(room: ChannelRoom, channel: string, now: number): Promise<boolean> {
  const sql = room.ctx.storage.sql;
  const owed = sql
    .exec<{ summary: string | null; summary_since: number; summary_next: number }>(
      "SELECT summary, summary_since, summary_next FROM boss_fight WHERE id = 1",
    )
    .toArray()[0];
  if (!owed || owed.summary === null || now < owed.summary_next) return false;
  const clear = (): void => {
    sql.exec("UPDATE boss_fight SET summary = NULL, summary_since = 0, summary_next = 0 WHERE id = 1");
  };
  if (!(await botMayPost(room, channel)) || room.readState(channel).config.botEnabled === false) {
    clear();
    return false;
  }
  const sender = botSender(room);
  let sent = false;
  if (sender) {
    const { replies } = sendBotLines(room, [owed.summary], channel, 1);
    for (const message of replies) {
      const { out } = await sendAsBot(room, sender, message, channel);
      noteBotSent(room, channel, [out], "boss");
      if (out.sent) sent = true;
    }
  }
  if (sent) {
    clear();
    return true;
  }
  if (now - owed.summary_since >= LOOT_SUMMARY_GIVE_UP_MS) {
    clear();
    logRoomEvent(room, "warn", "boss summary dropped: not sent after 3 minutes", { channel, via: "boss" });
    return false;
  }
  sql.exec("UPDATE boss_fight SET summary_next = ? WHERE id = 1", now + LOOT_SUMMARY_RETRY_MS);
  return false;
}

/** An automatic loot drop that fell due during a boss waits for the boss to end, then tries again shortly after. */
export function deferLootForBoss(room: ChannelRoom, now: number): void {
  room.ctx.storage.sql.exec(
    "UPDATE loot_drop SET next_at = MAX(?, ?) + ? WHERE id = 1",
    bossEndsAt(room, now),
    now,
    LOOT_SUMMARY_RETRY_MS,
  );
}

/** When the boss has work due: the open fight's close and an owed ending line's next try. */
export function bossDue(room: ChannelRoom): number[] {
  const row = room.ctx.storage.sql
    .exec<{ closes_at: number; summary: string | null; summary_next: number }>(
      "SELECT closes_at, summary, summary_next FROM boss_fight WHERE id = 1",
    )
    .toArray()[0];
  if (!row) return [];
  const due: number[] = [];
  if (row.closes_at > 0) due.push(row.closes_at);
  if (row.summary !== null) due.push(row.summary_next);
  return due;
}

const setAutoAt = (room: ChannelRoom, at: number): void => {
  room.ctx.storage.sql.exec("UPDATE boss_fight SET auto_at = ? WHERE id = 1", at);
};
const autoAt = (room: ChannelRoom): number =>
  room.ctx.storage.sql.exec<{ auto_at: number }>("SELECT auto_at FROM boss_fight WHERE id = 1").toArray()[0]?.auto_at ??
  0;

/** When the next automatic boss is due, or null. Set a random wait out the first time and after any boss opens (which
 * clears it), only while the channel runs bosses, bossAuto is on and the bot reads and answers chat. */
export function bossAutoDue(
  room: ChannelRoom,
  state: GameState,
  now: number,
  rand: () => number = Math.random,
): number | null {
  const at = autoAt(room);
  const { bossAuto, botEnabled } = state.config;
  if (!bossAuto || botEnabled === false || !bossRuns(room.env, state.channel) || !room.botSource(state)) {
    if (at) setAutoAt(room, 0);
    return null;
  }
  if (timersParked(room)) return null;
  if (at) return at;
  const next = now + bossAutoWait(rand);
  setAutoAt(room, next);
  return next;
}

/** Opens the automatic boss when it's due. Offline or refused, it waits a whole new interval; with under 3 viewers it
 * looks again in 5 minutes, and a loot drop in the way goes first. The timer moves before any await, so it can't run twice. */
export async function postBossAuto(
  room: ChannelRoom,
  channel: string,
  now: number,
  rand: () => number = Math.random,
): Promise<void> {
  const at = bossAutoDue(room, room.readState(channel), now, rand);
  if (at === null || now < at) return;
  const next = now + bossAutoWait(rand);
  setAutoAt(room, next);
  if (!(await lootLive(room, channel, now))) return;
  // Plain chat lines never reach the room, so the viewer count says whether anyone is there; unknown counts as yes.
  const viewers = (await currentStream(room, channel, now))?.viewers ?? BOSS_AUTO_VIEWERS; // the answer lootLive just got
  if (viewers < BOSS_AUTO_VIEWERS) {
    if (autoAt(room) === next) setAutoAt(room, now + BOSS_AUTO_QUIET_RETRY_MS); // not when a !boss came meanwhile
    return;
  }
  const why = await openBoss(room, channel, now, null, rand);
  if (why === "loot_open")
    room.ctx.storage.sql.exec(
      "UPDATE boss_fight SET auto_at = MAX(?, (SELECT closes_at FROM loot_drop WHERE id = 1)) + ? WHERE id = 1",
      now,
      LOOT_SUMMARY_RETRY_MS,
    );
}
