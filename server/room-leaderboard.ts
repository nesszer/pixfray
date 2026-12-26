import { hiddenResults, shownProfile } from "./game.ts";
import type { HiddenResult } from "./game.ts";
import { boardOrder, normalizeProfileRow, PROFILE_COLUMNS, unstreaked } from "./room-shared.ts";
import type { ProfileRow } from "./room-shared.ts";
import type { ChannelRoom } from "./channel.ts";
import { currentRows, keptRows, queryTag } from "./room-kept.ts";
import type { GameState } from "./model.ts";

// A top list up to this size may be read on its own, without the full board (the short read is kept in memory only).
const SHORT_TOP_MAX = 10;
const BOARD_LIMIT = 100;

const BOARD_SQL = `SELECT ${PROFILE_COLUMNS} FROM profiles ORDER BY elo DESC, wins DESC, username COLLATE NOCASE ASC LIMIT ?`;

// The live hp of a fighter on stage, unless a hidden result would show (a knocked-out fighter's hp 0 and respawnAt).
export function onStage<P extends { userId: string }>(state: GameState, hidden: Map<string, HiddenResult>, profile: P) {
  const active = !hidden.has(profile.userId) && state.players.find((item) => item.userId === profile.userId);
  return active ? { ...profile, hp: active.hp, lastSeen: active.lastSeen, respawnAt: active.respawnAt } : profile;
}

// The board as the room shows it: the top 100 by rank, or with `top` only the first `top` rows (ranked: only fighters
// with a ranked duel). Always the same rows as the full board, then the filter, then the slice. A short read (top up to
// SHORT_TOP_MAX, kept in memory only) is used only when it proves that answer: no hidden result (those re-sort the 100 on
// the shown numbers), no current full board to slice, and no unranked fighter among the first `top` rows unless they are
// the whole board.
export function leaderboard(
  room: ChannelRoom,
  channel: string,
  now: number,
  { top, ranked = false }: { top?: number; ranked?: boolean } = {},
) {
  const state = room.readState(channel);
  const hidden = hiddenResults(state, now);
  const shown = (rows: readonly ProfileRow[]) =>
    rows.map((row) => unstreaked(onStage(state, hidden, shownProfile(normalizeProfileRow(row, state.config), hidden))));
  const keep = (p: { wins: number; losses: number }) => !ranked || p.wins + p.losses > 0;
  const boardTag = queryTag(BOARD_SQL, [BOARD_LIMIT]);
  const topRows = (limit: number) => () => room.ctx.storage.sql.exec<ProfileRow>(BOARD_SQL, limit).toArray();
  if (
    top !== undefined &&
    top <= SHORT_TOP_MAX &&
    !hidden.size &&
    currentRows(room.ctx, "board", boardTag) === undefined
  ) {
    const first = shown(keptRows(room.ctx, "top", queryTag(BOARD_SQL, [top]), topRows(top), { saved: false, now }));
    if (first.length < top || first.every(keep)) return first.filter(keep);
  }
  const out = shown(keptRows(room.ctx, "board", boardTag, topRows(BOARD_LIMIT), { now }));
  if (hidden.size) out.sort(boardOrder); // same order as the SQL, on the numbers shown
  const board = out.filter(keep);
  return top === undefined ? board : board.slice(0, top);
}
