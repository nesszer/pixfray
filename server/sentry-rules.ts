// Sentry rule checks (pure). Features come from Twitch's raw channel.chat.message event; the rules decide which
// of them trip. Text is read here and never returned, so the only output is booleans, counts, a hash and a badge.

import { MOD_BADGES } from "./badges.ts";

export type SentryBadge = "mod" | "vip" | "sub" | "";

export type SentryFeatures = {
  link: boolean;
  /** Letters (\p{L}), capped at 500. */
  letters: number;
  /** Uppercase letters among them, capped at 500; never more than letters. */
  upper: number;
  emotes: number;
  mentions: number;
  hash: string;
  badge: SentryBadge;
};

export type SentryRuleName = "new_account" | "early_link" | "repeat_spam" | "caps_wall" | "emote_wall" | "mass_mention";

export type SentryLevel = 1 | 2 | 3 | 4 | 5;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null;

type BehaviourRule = "repeat_spam" | "caps_wall" | "emote_wall" | "mass_mention";
const BEHAVIOUR_RULES: BehaviourRule[] = ["repeat_spam", "caps_wall", "emote_wall", "mass_mention"];

type LevelRow = {
  /** A link trips early_link within the chatter's first this many lines. */
  linkLines: number;
  /** While the record is cold, only from an account younger than this many days. */
  linkDays: number;
  /** Account younger than this many days trips new_account. */
  newAccountDays: number;
  /** Behaviour rules that run at this level. */
  rules: BehaviourRule[];
  /** Subs are exempt from the behaviour rules. */
  skipSubs: boolean;
  /** Behaviour rules stop at this many counted lines; null means no limit. */
  maxLines: number | null;
  /** While the record is cold, only accounts younger than this many days; null means no limit (unknown age ok). */
  coldDays: number | null;
  capsLetters: number;
  /** Minimum uppercase percentage. */
  capsPercent: number;
  emotes: number;
  mentions: number;
  repeats: number;
};

// The default level table; the SENTRY_CONFIG secret can replace any number in it (sentryLevels), so a site's real limits
// need not be public. Values for rules a level does not run are unused.
export const SENTRY_LEVELS: SentryLevels = {
  1: {
    linkLines: 3,
    linkDays: 30,
    newAccountDays: 7,
    rules: [],
    skipSubs: true,
    maxLines: null,
    coldDays: null,
    capsLetters: 0,
    capsPercent: 0,
    emotes: 0,
    mentions: 0,
    repeats: 0,
  },
  2: {
    linkLines: 3,
    linkDays: 30,
    newAccountDays: 7,
    rules: ["repeat_spam", "mass_mention"],
    skipSubs: true,
    maxLines: 20,
    coldDays: 90,
    capsLetters: 0,
    capsPercent: 0,
    emotes: 0,
    mentions: 4,
    repeats: 3,
  },
  3: {
    linkLines: 3,
    linkDays: 30,
    newAccountDays: 7,
    rules: BEHAVIOUR_RULES,
    skipSubs: true,
    maxLines: 20,
    coldDays: 90,
    capsLetters: 20,
    capsPercent: 80,
    emotes: 10,
    mentions: 4,
    repeats: 3,
  },
  4: {
    linkLines: 3,
    linkDays: 30,
    newAccountDays: 14,
    rules: BEHAVIOUR_RULES,
    skipSubs: true,
    maxLines: 50,
    coldDays: 180,
    capsLetters: 15,
    capsPercent: 70,
    emotes: 8,
    mentions: 3,
    repeats: 3,
  },
  5: {
    linkLines: 3,
    linkDays: 30,
    newAccountDays: 30,
    rules: BEHAVIOUR_RULES,
    skipSubs: false,
    maxLines: null,
    coldDays: null,
    capsLetters: 12,
    capsPercent: 70,
    emotes: 6,
    mentions: 3,
    repeats: 2,
  },
};

export type SentryLevels = Record<SentryLevel, LevelRow>;

/** Lines of one chatter a room keeps to count repeats (server/sentry.ts), so a higher `repeats` could never trip. */
export const REPEAT_KEEP = 10;

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isRule = (v: unknown): v is BehaviourRule => BEHAVIOUR_RULES.some((rule) => rule === v);

/** One level's row with the patch applied, or null when a key or value is wrong. */
function patchRow(row: LevelRow, patch: Obj): LevelRow | null {
  const out = { ...row };
  for (const [key, v] of Object.entries(patch)) {
    switch (key) {
      case "rules":
        if (!Array.isArray(v) || !v.every(isRule)) return null;
        out.rules = v;
        break;
      case "skipSubs":
        if (typeof v !== "boolean") return null;
        out.skipSubs = v;
        break;
      case "maxLines":
      case "coldDays":
        if (v !== null && !isCount(v)) return null;
        out[key] = v;
        break;
      case "linkLines":
      case "linkDays":
      case "newAccountDays":
      case "capsLetters":
      case "capsPercent":
      case "emotes":
      case "mentions":
      case "repeats":
        if (!isCount(v)) return null;
        out[key] = v;
        break;
      default:
        return null;
    }
  }
  if (out.repeats > REPEAT_KEEP || out.capsPercent > 100) return null; // the rule could never trip
  // a rule that runs with a limit of 0 would trip on every line
  const limits: Record<BehaviourRule, number> = {
    repeat_spam: out.repeats,
    caps_wall: Math.min(out.capsLetters, out.capsPercent),
    emote_wall: out.emotes,
    mass_mention: out.mentions,
  };
  return out.rules.every((rule) => limits[rule] > 0) ? out : null;
}

/** SENTRY_LEVELS with the changes in `raw` (`{"3": {"emotes": 12}}`), or null when there are none or any is wrong. */
export function sentryLevels(raw: unknown): SentryLevels | null {
  if (!isObj(raw) || Object.keys(raw).length === 0) return null;
  const out = { ...SENTRY_LEVELS };
  for (const [key, patch] of Object.entries(raw)) {
    const level = ([1, 2, 3, 4, 5] as const).find((n) => String(n) === key);
    const row = level && isObj(patch) && !Array.isArray(patch) ? patchRow(SENTRY_LEVELS[level], patch) : null;
    if (!level || !row) return null;
    out[level] = row;
  }
  return out;
}

export type SentryRuleInput = SentryFeatures & {
  /** Lines this chatter had recorded before the current one. */
  linesEver: number;
  accountAgeDays: number | null;
  /** The channel has at least 3 recorded streams. */
  warm: boolean;
  /** Same-hash lines in the last 60 s, including this one. */
  repeats: number;
};

// http(s)://, www., or word.tld with a common TLD. Deliberately short; a miss is cheaper than a false ping.
const LINK = /\bhttps?:\/\/\S|\bwww\.\S|\b[a-z0-9-]+\.(?:com|net|org|gg|tv|io|xyz|me|co|app|dev|ly|gl|be|info|cc)\b/i;

function badgeOf(raw: unknown): SentryBadge {
  if (!Array.isArray(raw)) return "";
  let best: SentryBadge = "";
  for (const b of raw) {
    const set = isObj(b) && typeof b.set_id === "string" ? b.set_id : "";
    if (MOD_BADGES.has(set)) return "mod";
    if (set === "vip") best = "vip";
    else if ((set === "subscriber" || set === "founder") && best === "") best = "sub";
  }
  return best;
}

const COUNT_MAX = 500;

/** Letter and uppercase counts; both capped at 500 (Twitch caps a message at 500 characters). */
function lettersOf(text: string): { letters: number; upper: number } {
  const letters = text.match(/\p{L}/gu) ?? [];
  const upper = letters.filter((c) => c !== c.toLowerCase()).length;
  return { letters: Math.min(letters.length, COUNT_MAX), upper: Math.min(upper, COUNT_MAX) };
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
    ...lettersOf(text),
    emotes: countType("emote"),
    mentions: countType("mention"),
    hash: hashOf(text),
    badge: badgeOf(isObj(ev) ? ev.badges : undefined),
  };
}

/** The rules that a line trips, in fixed order. Mods and VIPs are exempt. */
export function sentryRules(
  input: SentryRuleInput,
  level: SentryLevel = 3,
  levels: SentryLevels = SENTRY_LEVELS,
): SentryRuleName[] {
  if (input.badge === "mod" || input.badge === "vip") return [];
  const row = levels[level];
  const out: SentryRuleName[] = [];
  const age = input.accountAgeDays;
  if (age !== null && age < row.newAccountDays) out.push("new_account");
  // Cold channels have no record yet, so an early line alone is not enough: wait until warm, or use a young account.
  if (input.link && input.linesEver < row.linkLines && (input.warm || (age !== null && age < row.linkDays)))
    out.push("early_link");
  // Hype in chat (W W W, caps, emote walls) is normal for regulars, so the behaviour rules are for chatters sentry hardly
  // knows: under the level's line limit, and while the record is cold only accounts under its day limit.
  const lowLines = row.maxLines === null || input.linesEver < row.maxLines;
  const known = row.coldDays === null || (age !== null && age < row.coldDays);
  const unknown = (!row.skipSubs || input.badge !== "sub") && lowLines && (input.warm || known);
  if (!unknown || row.rules.length === 0) return out;
  const caps = input.letters >= row.capsLetters && input.upper * 100 >= input.letters * row.capsPercent;
  const trips: Record<BehaviourRule, boolean> = {
    repeat_spam: input.repeats >= row.repeats,
    caps_wall: caps,
    emote_wall: input.emotes >= row.emotes,
    mass_mention: input.mentions >= row.mentions,
  };
  for (const rule of BEHAVIOUR_RULES) if (row.rules.includes(rule) && trips[rule]) out.push(rule);
  return out;
}
