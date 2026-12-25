import { hiddenResults, shownProfile } from "./game.ts";
import type { HiddenResult } from "./game.ts";
import { boardOrder, normalizeProfileRow, PROFILE_COLUMNS, unstreaked } from "./room-shared.ts";
import type { ProfileRow } from "./room-shared.ts";
import type { ChannelRoom } from "./channel.ts";
import type { GameState } from "./model.ts";

// The live hp of a fighter on stage, unless a hidden result would show (a knocked-out fighter's hp 0 and respawnAt).
export function onStage<P extends { userId: string }>(state: GameState, hidden: Map<string, HiddenResult>, profile: P) {
  const active = !hidden.has(profile.userId) && state.players.find((item) => item.userId === profile.userId);
  return active ? { ...profile, hp: active.hp, lastSeen: active.lastSeen, respawnAt: active.respawnAt } : profile;
}

// The board as the room shows it: the top 100 by rank, or with `top` only the first `top` rows (ranked: only fighters
// with a ranked duel). Without hidden results the short board is read in SQL from the same 100 rows, so the answer is
// the full board, then the filter, then the slice; with hidden results the full 100 are read and sorted on the shown numbers.
export function leaderboard(
  room: ChannelRoom,
  channel: string,
  now: number,
  { top, ranked = false }: { top?: number; ranked?: boolean } = {},
) {
  const state = room.readState(channel);
  const hidden = hiddenResults(state, now);
  const show = (row: ProfileRow) =>
    unstreaked(onStage(state, hidden, shownProfile(normalizeProfileRow(row, state.config), hidden)));
  if (top !== undefined && !hidden.size) {
    return room.ctx.storage.sql
      .exec<ProfileRow>(
        `SELECT ${PROFILE_COLUMNS} FROM (SELECT * FROM profiles ORDER BY elo DESC, wins DESC, username COLLATE NOCASE ASC LIMIT 100) AS profiles${ranked ? " WHERE wins + losses > 0" : ""} ORDER BY elo DESC, wins DESC, username COLLATE NOCASE ASC LIMIT ?`,
        top,
      )
      .toArray()
      .map(show);
  }
  const rows = room.ctx.storage.sql
    .exec<ProfileRow>(
      `SELECT ${PROFILE_COLUMNS} FROM profiles ORDER BY elo DESC, wins DESC, username COLLATE NOCASE ASC LIMIT 100`,
    )
    .toArray();
  const out = rows.map(show);
  if (hidden.size) out.sort(boardOrder); // same order as the SQL, on the numbers shown
  const ranking = ranked ? out.filter((p) => p.wins + p.losses > 0) : out;
  return top === undefined ? ranking : ranking.slice(0, top);
}
