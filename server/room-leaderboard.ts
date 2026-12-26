import { hiddenResults, shownProfile } from "./game.ts";
import type { HiddenResult } from "./game.ts";
import { boardOrder, normalizeProfileRow, PROFILE_COLUMNS, unstreaked } from "./room-shared.ts";
import type { ProfileRow } from "./room-shared.ts";
import type { ChannelRoom } from "./channel.ts";
import { keptRows } from "./room-kept.ts";
import type { GameState } from "./model.ts";

// The live hp of a fighter on stage, unless a hidden result would show (a knocked-out fighter's hp 0 and respawnAt).
export function onStage<P extends { userId: string }>(state: GameState, hidden: Map<string, HiddenResult>, profile: P) {
  const active = !hidden.has(profile.userId) && state.players.find((item) => item.userId === profile.userId);
  return active ? { ...profile, hp: active.hp, lastSeen: active.lastSeen, respawnAt: active.respawnAt } : profile;
}

// The board as the room shows it: the top 100 by rank, or with `top` only the first `top` rows (ranked: only fighters
// with a ranked duel). Always the same rows as the full board, then the filter, then the slice. The short read is used
// only when it proves that answer: no hidden result (those re-sort the 100 on the shown numbers), and no unranked
// fighter among the first `top` rows unless they are the whole board.
export function leaderboard(
  room: ChannelRoom,
  channel: string,
  now: number,
  { top, ranked = false }: { top?: number; ranked?: boolean } = {},
) {
  const state = room.readState(channel);
  const hidden = hiddenResults(state, now);
  const read = (limit: number) =>
    keptRows(room.ctx, limit === 100 ? "board" : "top", String(limit), () =>
      room.ctx.storage.sql
        .exec<ProfileRow>(
          `SELECT ${PROFILE_COLUMNS} FROM profiles ORDER BY elo DESC, wins DESC, username COLLATE NOCASE ASC LIMIT ?`,
          limit,
        )
        .toArray(),
    ).map((row) => unstreaked(onStage(state, hidden, shownProfile(normalizeProfileRow(row, state.config), hidden))));
  const keep = (p: { wins: number; losses: number }) => !ranked || p.wins + p.losses > 0;
  if (top !== undefined && !hidden.size) {
    const first = read(top);
    if (first.length < top || first.every(keep)) return first.filter(keep);
  }
  const out = read(100);
  if (hidden.size) out.sort(boardOrder); // same order as the SQL, on the numbers shown
  const board = out.filter(keep);
  return top === undefined ? board : board.slice(0, top);
}
