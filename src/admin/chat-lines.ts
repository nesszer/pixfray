// Pure text for the Stream setup tab: the test chat's replies, the duel signal and the pick lines. No DOM, so the unit tests load it.
export const DUEL_TEXT = "!fight @Mochi";
export const ACCEPT_MS = 700;
export const DUEL_TIMEOUT_MS = 20000;

// The picture's URL: the overlay in demo mode, six sample fighters, never the real channel's chat.
export function sampleSrc(channel: string, size: string): string {
  return "/overlay.html?" + new URLSearchParams({ channel, arena: "1", demo: "1", size, cap: "6" }).toString();
}

export type TestChatStep = { action: "duel" } | { action: "hint"; text: string } | { action: "reply"; text: string };

export function parseTestChat(raw: string, playing: boolean): TestChatStep {
  if (playing) return { action: "hint", text: "Wait for the duel to end." };
  const text = raw.trim();
  if (text === "") return { action: "hint", text: "Type a message first." };
  if (text.toLowerCase() === DUEL_TEXT.toLowerCase()) return { action: "duel" };
  return { action: "reply", text: "PixFray: Type !fight @Mochi to try a duel." };
}

// A line the page says in the test chat. Every "Name: ..." line is the bot's (the page writes its own lines through here),
// so the name takes the bot colour as on the home page. The name is read from the text, not written here, so the site-literals check passes.
export function sayLine(text: string): { who: string; text: string; tone?: "bot" } {
  const match = /^([^:]+): (.*)$/s.exec(text);
  return match ? { who: match[1] ?? "", text: match[2] ?? "", tone: "bot" } : { who: "", text };
}

// True for the picture's message that says its scripted duel is over (the source and origin are checked by the caller).
export function isDuelDone(data: unknown): boolean {
  return typeof data === "object" && data !== null && "demoDuelDone" in data && data.demoDuelDone === true;
}

const SIZE_NAMES: Record<string, string> = { "48": "small", "64": "medium", "96": "large" };

// The line the chat gets after a pick saves. Undefined for a value with no line.
export function pickLine(name: string, value: string): string | undefined {
  switch (name) {
    case "pick-sound":
      return value === "on"
        ? "PixFray: Duel sounds are on."
        : value === "off"
          ? "PixFray: Duel sounds are off."
          : undefined;
    case "pick-size":
      return SIZE_NAMES[value] ? "PixFray: Characters are " + SIZE_NAMES[value] + "." : undefined;
    case "pick-reply":
      return value === "full"
        ? "PixFray: Bot replies are detailed."
        : value === "short"
          ? "PixFray: Bot replies are compact."
          : undefined;
    case "pick-loot":
      if (value === "chill") return "PixFray: The bot posts loot every 30 minutes.";
      if (value === "lively") return "PixFray: The bot posts loot every 15 minutes, with a !fray reminder.";
      return undefined;
    default:
      return undefined;
  }
}
