// Sentry rule checks (pure). Features come from Twitch's raw channel.chat.message event; the rules decide which
// of them trip. Text is read here and never returned, so the only output is booleans, counts, a hash and a badge.

export type SentryBadge = "mod" | "vip" | "sub" | "";

export type SentryFeatures = {
  link: boolean;
  caps: boolean;
  emotes: number;
  mentions: number;
  hash: string;
  badge: SentryBadge;
};

export type SentryRuleName = "new_account" | "early_link" | "repeat_spam" | "caps_wall" | "emote_wall" | "mass_mention";

export type SentryRuleInput = SentryFeatures & {
  /** Lines this chatter had recorded before the current one. */
  linesEver: number;
  accountAgeDays: number | null;
  /** The channel has at least 3 recorded streams. */
  warm: boolean;
  /** Same-hash lines in the last 60 s, including this one. */
  repeats: number;
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null;

// http(s)://, www., or word.tld with a common TLD. Deliberately short; a miss is cheaper than a false ping.
const LINK = /\bhttps?:\/\/\S|\bwww\.\S|\b[a-z0-9-]+\.(?:com|net|org|gg|tv|io|xyz|me|co|app|dev|ly|gl|be|info|cc)\b/i;

function badgeOf(raw: unknown): SentryBadge {
  if (!Array.isArray(raw)) return "";
  let best: SentryBadge = "";
  for (const b of raw) {
    const set = isObj(b) && typeof b.set_id === "string" ? b.set_id : "";
    if (set === "broadcaster" || set === "moderator" || set === "lead_moderator") return "mod";
    if (set === "vip") best = "vip";
    else if ((set === "subscriber" || set === "founder") && best === "") best = "sub";
  }
  return best;
}

function capsOf(text: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  // 20 letters keeps short shouts ("LOL GG") out; 80% is checked in integers to avoid float rounding.
  if (letters.length < 20) return false;
  const upper = letters.filter((c) => c !== c.toLowerCase()).length;
  return upper * 5 >= letters.length * 4;
}

/** FNV-1a (32-bit) over the lowercased, whitespace-collapsed text. Repeat detection only; never stored. */
function hashOf(text: string): string {
  const norm = text.toLowerCase().replace(/\s+/g, " ").trim();
  let h = 0x811c9dc5;
  for (let i = 0; i < norm.length; i++) {
    h ^= norm.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Features of one raw channel.chat.message event. Missing or odd fields count as absent, never throw. */
export function sentryFeatures(ev: unknown): SentryFeatures {
  const msg = isObj(ev) && isObj(ev.message) ? ev.message : {};
  const text = typeof msg.text === "string" ? msg.text : "";
  const frags = Array.isArray(msg.fragments) ? msg.fragments : [];
  const countType = (type: string) => frags.filter((f) => isObj(f) && f.type === type).length;
  return {
    link: LINK.test(text),
    caps: capsOf(text),
    emotes: countType("emote"),
    mentions: countType("mention"),
    hash: hashOf(text),
    badge: badgeOf(isObj(ev) ? ev.badges : undefined),
  };
}

/** The rules that a line trips, in fixed order. Mods and VIPs are exempt. */
export function sentryRules(input: SentryRuleInput): SentryRuleName[] {
  if (input.badge === "mod" || input.badge === "vip") return [];
  const out: SentryRuleName[] = [];
  const age = input.accountAgeDays;
  if (age !== null && age < 7) out.push("new_account");
  // Cold channels have no record yet, so an early line alone is not enough: wait until warm, or use a young account.
  if (input.link && input.linesEver < 3 && (input.warm || (age !== null && age < 30))) out.push("early_link");
  // Hype in chat (W W W, caps, emote walls) is normal for regulars, so the behaviour rules are for chatters sentry hardly
  // knows: not a sub, under 20 counted lines, and while the record is cold only accounts younger than 90 days.
  const unknown = input.badge !== "sub" && input.linesEver < 20 && (input.warm || (age !== null && age < 90));
  if (!unknown) return out;
  if (input.repeats >= 3) out.push("repeat_spam");
  if (input.caps) out.push("caps_wall");
  if (input.emotes >= 10) out.push("emote_wall");
  if (input.mentions >= 4) out.push("mass_mention");
  return out;
}
