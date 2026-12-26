// The example duel on the home page and the practice duel on the fighter page: one timeline the chat panel and the 3D
// scene both read. Pure: no DOM, no clock. "kai" is always the left side and the winner; pages may show other names.
// Every blow sits inside the ranges in docs/DUELS.md (a hit 27 to 41, a crit 40 to 60).

export type Fighter = "kai" | "rin";
export interface Swing {
  by: Fighter;
  roll: 1 | 2 | 3 | 4 | 5 | 6;
  spin: number; // seconds into the duel when the die starts to turn
  lands: number; // when the roll is read out
  blow: number; // when the blow lands and the defender's HP drops
  damage: number; // 0 for a miss
  crit: boolean;
}

export const SWINGS: readonly Swing[] = [
  { by: "kai", roll: 5, spin: 1.2, lands: 1.9, blow: 2.4, damage: 40, crit: false },
  { by: "rin", roll: 3, spin: 3.1, lands: 3.8, blow: 4.1, damage: 0, crit: false },
  { by: "kai", roll: 6, spin: 4.8, lands: 5.5, blow: 6.0, damage: 60, crit: true },
];
export const DUEL_END = 6.9;
export const HIT_SHOWN = 0.7; // seconds the hit number stays up after a blow
export const START_HP = 100;

export interface DuelFrame {
  roll: string; // the roll plate's line
  hpKai: number;
  hpRin: number;
  hit: { text: string; crit: boolean; defender: Fighter } | null;
  done: boolean;
}

export interface DuelNames {
  kai: string;
  rin: string;
  winner: string; // the line at the end
  you?: Fighter; // the side the viewer plays: its roll and blow lines say "You" instead of its name
}
const HOME: DuelNames = { kai: "kai", rin: "rin", winner: "kai wins. Elo 1000 to 1015, +$5" };

const sideName = (names: DuelNames, who: Fighter) => (names.you === who ? "You" : names[who]);
const rolls = (names: DuelNames, who: Fighter) => (names.you === who ? "You roll" : `${names[who]} rolls`);
const loses = (names: DuelNames, who: Fighter) => (names.you === who ? "You lose" : `${names[who]} loses`);

// What a timeline event says; the last event at or before t is the roll plate's text.
export const duelLines = (names: DuelNames = HOME) =>
  [
    ...SWINGS.flatMap((s) => {
      const defender: Fighter = s.by === "kai" ? "rin" : "kai";
      return [
        { at: s.lands, text: `${rolls(names, s.by)} a ${s.roll}` },
        {
          at: s.blow,
          text:
            s.damage === 0
              ? `${sideName(names, s.by)}: ${s.roll}. Miss.`
              : `${sideName(names, s.by)}: ${s.roll}. ${s.crit ? "Crit" : "Hit"}. ${loses(names, defender)} ${s.damage} HP.`,
        },
      ];
    }),
    { at: DUEL_END, text: names.winner },
  ].sort((a, b) => a.at - b.at);

const homeLines = duelLines();
export function duelAt(t: number, lines = homeLines): DuelFrame {
  let hpKai = START_HP;
  let hpRin = START_HP;
  let hit: DuelFrame["hit"] = null;
  for (const s of SWINGS) {
    if (t < s.blow) continue;
    const defender: Fighter = s.by === "kai" ? "rin" : "kai";
    if (defender === "rin") hpRin = Math.max(0, hpRin - s.damage);
    else hpKai = Math.max(0, hpKai - s.damage);
    if (s.damage > 0 && t < s.blow + HIT_SHOWN) hit = { text: `-${s.damage}`, crit: s.crit, defender };
  }
  let roll = "Rolling";
  for (const line of lines) if (t >= line.at) roll = line.text;
  return { roll, hpKai, hpRin, hit, done: t >= DUEL_END };
}

// What a chat line means: "!fight @rin" (any case, spaces at the ends ignored) starts the duel.
export function readCommand(line: string): "fight" | "empty" | "other" {
  const text = line.trim();
  if (text === "") return "empty";
  return /^!fight\s+@rin$/i.test(text) ? "fight" : "other";
}
