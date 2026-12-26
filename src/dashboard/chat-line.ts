// The fighter page's chat as its save path: "I fight as <name>" picks a fighter by label or id.
// Pure: the page decides what each result does.

export interface ChatFighter {
  id: string;
  label?: string | undefined;
}
export type ChatPick =
  | { kind: "empty" }
  | { kind: "other" }
  | { kind: "pick"; id: string }
  | { kind: "missing"; name: string };

const FIGHT_AS = /^i fight as\s+(.+)$/i;

export function parseChatLine(raw: string, fighters: ChatFighter[]): ChatPick {
  const said = raw.replace(/\s+/g, " ").trim();
  if (!said) return { kind: "empty" };
  const match = FIGHT_AS.exec(said);
  const name = match?.[1];
  if (name === undefined) return { kind: "other" };
  const wanted = name.toLowerCase();
  const names = fighters.map((f) => ({ id: f.id, keys: [f.id.toLowerCase(), (f.label || f.id).toLowerCase()] }));
  // the name on the tile wins over an id: "Robot" is toon-robot's label and also another fighter's id
  for (const key of [1, 0]) {
    const exact = names.filter((f) => f.keys[key] === wanted);
    if (exact.length === 1) return { kind: "pick", id: exact[0]?.id ?? "" };
  }
  const starts = names.filter((f) => f.keys.some((k) => k.startsWith(wanted)));
  return starts.length === 1 ? { kind: "pick", id: starts[0]?.id ?? "" } : { kind: "missing", name };
}

// The line that picks this fighter: its label, or its id when another fighter has the same label.
export function chatLineFor(fighter: ChatFighter, fighters: ChatFighter[]): string {
  const line = "I fight as " + (fighter.label || fighter.id),
    pick = parseChatLine(line, fighters);
  return pick.kind === "pick" && pick.id === fighter.id ? line : "I fight as " + fighter.id;
}
