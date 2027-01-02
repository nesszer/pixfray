// The Rules tab: the channel config editor (docs/CONTRACTS.md section 7) and its version history. One form shown a
// section at a time (src/admin/sections.ts): edits in several sections are kept while switching and save as one version.
import {
  api,
  errorText,
  h,
  $,
  setStatus,
  seconds,
  dateTime,
  onSubmit,
  on,
  button,
  row,
  emptyRow,
  CHANNEL,
} from "../ui.ts";
import { parseAnswer, parseAdminHistory } from "../parse.ts";
import type { Admin, AdminConfig as Config } from "../parse.ts";
import { S, admin, liveChat, nameOf, act, post, load, fillTable, openTabSection, tabShown } from "./state.ts";
import { currentSection, sectionLabel, setSectionBadge, onSectionChange } from "./sections.ts";
import { OVERLAY_SWITCHES, settingOn } from "../served/switches.ts";
import { BOSS_SOUND_STYLES } from "../served/boss-sound-styles.ts";

type NumberField = {
  key: string;
  label: string;
  unit: string;
  min: number;
  max: number;
  ms?: true;
  bool?: never;
  choices?: never;
};
/** One of a few named values; the first is the default. */
type ChoiceField = {
  key: string;
  label: string;
  choices: readonly (readonly [string, string])[];
  hint: string;
  bool?: never;
  ms?: never;
  unit?: never;
};
type BoolField = {
  key: string;
  label: string;
  bool: true;
  hint: string;
  /** The setting an absent saved value reads as (src/served/switches.ts `settingOn`); off when unset. */
  defaultOn?: boolean | undefined;
  ms?: never;
  unit?: never;
  choices?: never;
};
type Field = NumberField | BoolField | ChoiceField;
type Label = {
  key?: string;
  label: string;
  unit?: string;
  min?: number;
  max?: number;
  ms?: true;
  bool?: true;
  defaultOn?: boolean | undefined;
  choices?: readonly (readonly [string, string])[] | undefined;
};
// The Rules section each group's fieldsets sit in (admin/index.html, src/admin/sections.ts). "history", the version
// list, is not part of this form.
type RuleSection = "duels" | "ranking" | "checkins" | "dollars" | "shop";
const EDITABLE: RuleSection[] = ["duels", "ranking", "checkins", "dollars", "shop"];
// Editable config fields. `ms` fields are edited in seconds and sent as integer ms.
const GROUPS: {
  title: string;
  section: RuleSection;
  visible?: (config: Config, admin: Admin) => boolean;
  fields: Field[];
}[] = [
  {
    title: "Health and duels",
    section: "duels",
    fields: [
      { key: "maxHp", label: "Max health", unit: "HP", min: 1, max: 1000 },
      { key: "maxDuels", label: "Duels at the same time", unit: "duels", min: 1, max: 5 },
      { key: "challengeTimeoutMs", label: "Challenge expires after", unit: "s", ms: true, min: 5000, max: 300000 },
      { key: "inactivityMs", label: "Idle duel cancelled after", unit: "s", ms: true, min: 10000, max: 600000 },
      { key: "respawnMs", label: "Respawn after knockout", unit: "s", ms: true, min: 0, max: 60000 },
      { key: "rematchDelayMs", label: "Rematch wait", unit: "s", ms: true, min: 0, max: 600000 },
      { key: "streamDelayMs", label: "Stream delay", unit: "s", ms: true, min: 0, max: 60000 },
    ],
  },
  {
    title: "Ranking",
    section: "ranking",
    fields: [
      { key: "initialElo", label: "Starting Elo", unit: "Elo", min: 0, max: 10000 },
      { key: "eloK", label: "Elo K-factor", unit: "K", min: 1, max: 100 },
      {
        key: "pairRankedPerStream",
        label: "Ranked duels per pair each stream (0: no limit)",
        unit: "duels",
        min: 0,
        max: 50,
      },
    ],
  },
  // !checkin (server/room-economy.ts checkin) and how far upgrade levels count here (server/upgrades.ts effectiveStats).
  {
    title: "Check-ins",
    section: "checkins",
    fields: [
      { key: "checkinPoints", label: "Upgrade points per check-in", unit: "points", min: 0, max: 3 },
      {
        key: "streakBonus",
        label: "Streak bonus",
        bool: true,
        hint: "+1 point at a streak of 3, 7, 14 and 30 streams, +2 at 60, +3 at 100, +5 at 200, +10 at 365",
      },
      { key: "maxStatLevel", label: "Highest stat level that counts", unit: "levels", min: 1, max: 200 },
    ],
  },
  // PixFray dollars (server/room-economy.ts payDuels and give). Mods gift dollars from the Players tab.
  {
    title: "Dollars",
    section: "dollars",
    fields: [
      { key: "winDollars", label: "Dollars for a win", unit: "$", min: 0, max: 100 },
      { key: "lossDollars", label: "Dollars for a loss", unit: "$", min: 0, max: 100 },
      {
        key: "giveEnabled",
        label: "Viewers can give dollars",
        bool: true,
        hint: "!give @name amount (or all), only while the stream is live",
      },
      { key: "giveMinDuels", label: "Finished duels before giving", unit: "duels", min: 0, max: 1000 },
    ],
  },
  // The PixFray bot as a whole (server/room-bot.ts botCommand) and its timed !fray line (server/channel.ts postReminder). Only channels the bot reads chat for.
  {
    title: "Chat bot",
    section: "duels",
    visible: (_, a) => Boolean(a.chatBot) && liveChat(a).connected === true,
    fields: [
      {
        key: "botEnabled",
        label: "Bot answers commands",
        bool: true,
        hint: "Off: the bot ignores every command and posts nothing. The broadcaster or a mod can also type !fray off or !fray on in chat",
      },
      { key: "reminderMin", label: "!fray reminder every (0 = off)", unit: "min", min: 0, max: 240 },
      {
        key: "botCompact",
        label: "Compact bot replies",
        bool: true,
        hint: "Short chat lines with just the result. Off: full lines with tips",
      },
    ],
  },
  // The loot drops (server/loot.ts): shown only in the channels that run them (the admin snapshot's lootOn).
  {
    title: "Loot drops",
    section: "dollars",
    visible: (_, a) => Boolean(a.chatBot) && liveChat(a).connected === true && a.lootOn === true,
    fields: [
      { key: "lootEveryMin", label: "Loot drop every (0 = off)", unit: "min", min: 0, max: 240 },
      { key: "lootWindowSec", label: "Loot window", unit: "s", min: 10, max: 300 },
      { key: "lootNothingPct", label: "Chance of getting nothing", unit: "%", min: 0, max: 100 },
      { key: "lootStreamerLuck", label: "Streamer's better loot odds (0 = none)", unit: "%", min: 0, max: 100 },
      { key: "lootOwnedCommon", label: "Common win, all owned", unit: "$", min: 1, max: 500 },
      { key: "lootOwnedRare", label: "Rare win, all owned", unit: "$", min: 1, max: 500 },
      {
        key: "lootOverlay",
        label: "Show loot drops on the overlay",
        bool: true,
        hint: "A chest parachutes onto the arena while a drop is open, and each grab flies to that viewer's fighter",
      },
    ],
  },
  // The chat boss (server/boss.ts): shown only in the channels that run bosses (the admin snapshot's bossOn).
  {
    title: "Chat boss",
    section: "dollars",
    visible: (_, a) => Boolean(a.chatBot) && liveChat(a).connected === true && a.bossOn === true,
    fields: [
      {
        key: "bossAuto",
        label: "Bosses come by themselves",
        bool: true,
        defaultOn: true,
        hint: "While you're live, one comes every 45 to 60 minutes if at least 3 people are watching. !boss works either way, and both share the limit of 5 a day",
      },
      {
        key: "bossSounds",
        label: "Boss sounds",
        choices: BOSS_SOUND_STYLES,
        hint: "You hear them only while Duel sounds is on, in the Control room",
      },
      { key: "bossSec", label: "Boss fight lasts", unit: "s", min: 30, max: 300 },
      { key: "bossWinDollars", label: "Each hitter gets when chat wins", unit: "$", min: 0, max: 500 },
      { key: "bossLossDollars", label: "Each hitter gets when it gets away", unit: "$", min: 0, max: 500 },
    ],
  },
  // The shop (server/pets.ts): pet prices by tier, and locked hats cost this much per win they need (0 = not for sale).
  {
    title: "Shop",
    section: "shop",
    fields: [
      { key: "petPriceCommon", label: "Common pet", unit: "$", min: 1, max: 100000 },
      { key: "petPriceUncommon", label: "Uncommon pet", unit: "$", min: 1, max: 100000 },
      { key: "petPriceRare", label: "Rare pet", unit: "$", min: 1, max: 100000 },
      { key: "petPriceEpic", label: "Epic pet", unit: "$", min: 1, max: 100000 },
      { key: "petPriceLegendary", label: "Legendary pet", unit: "$", min: 1, max: 100000 },
      { key: "hatPricePerWin", label: "Hat price per win it needs", unit: "$", min: 0, max: 1000 },
      { key: "recolorPrice", label: "Character recolor", unit: "$", min: 1, max: 100000 },
      { key: "petColorPrice", label: "Pet color", unit: "$", min: 1, max: 100000 },
      { key: "accessoryPrice", label: "Accessory", unit: "$", min: 1, max: 100000 },
      { key: "trailPrice", label: "Walking trail", unit: "$", min: 1, max: 100000 },
      { key: "effectPrice", label: "Win effect", unit: "$", min: 1, max: 100000 },
      { key: "tauntPrice", label: "Win taunt", unit: "$", min: 1, max: 100000 },
      { key: "titlePrice", label: "Title", unit: "$", min: 1, max: 100000 },
      { key: "buildSlotPrice", label: "2nd build slot", unit: "$", min: 1, max: 100000 },
      { key: "buildSlotPriceMore", label: "Each build slot after that", unit: "$", min: 1, max: 100000 },
      // Pets add stats, so these take duel dollars only, like a pet (server/room-economy.ts buy).
      { key: "petSlotPrice", label: "2nd pet slot", unit: "$", min: 1, max: 100000 },
      { key: "petSlotPriceMore", label: "3rd pet slot", unit: "$", min: 1, max: 100000 },
    ],
  },
  // Only used when config.quickDuel is false, and no screen turns that off, so the group stays hidden (but in the form, so saving keeps its values).
  {
    title: "HP fight abilities",
    section: "duels",
    visible: (c) => c.quickDuel === false,
    fields: [
      { key: "abilities.strike.damage", label: "Strike damage", unit: "HP", min: 1, max: 1000 },
      { key: "abilities.strike.cooldownMs", label: "Strike cooldown", unit: "s", ms: true, min: 250, max: 600000 },
      { key: "abilities.heavy.damage", label: "Heavy strike damage", unit: "HP", min: 1, max: 1000 },
      { key: "abilities.heavy.cooldownMs", label: "Heavy strike cooldown", unit: "s", ms: true, min: 250, max: 600000 },
      { key: "abilities.heal.amount", label: "Heal amount", unit: "HP", min: 1, max: 1000 },
      { key: "abilities.heal.cooldownMs", label: "Heal cooldown", unit: "s", ms: true, min: 250, max: 600000 },
      { key: "sharedCooldownMs", label: "Delay between any two actions", unit: "s", ms: true, min: 250, max: 60000 },
    ],
  },
];
// The overlay switches (src/served/switches.ts) are edited on the Control room tab (src/admin/arena.ts), not in this
// form, but their saves still land in Version history: listed here so a diff reads "Win taunts over fighters: on → off".
const SWITCH_FIELDS = OVERLAY_SWITCHES.map((s): BoolField => ({
  key: s.key,
  label: s.label,
  bool: true,
  hint: s.hint,
  defaultOn: s.defaultOn,
}));
const FIELDS = [...GROUPS.flatMap((g) => g.fields), ...SWITCH_FIELDS];
const LABELS = Object.fromEntries<Label>([
  ...FIELDS.map((f): [string, Label] => [f.key, f]),
  ["enabled", { label: "Duels enabled" }],
]);
const get = (obj: unknown, key: string) =>
  // each step reads one property of an object (or of anything else, which yields undefined)
  key.split(".").reduce<unknown>((o, k) => (o == null ? undefined : (o as Record<string, unknown>)[k]), obj);
const flatten = (config: Config) =>
  Object.fromEntries([...FIELDS.map((f) => [f.key, get(config, f.key)]), ["enabled", config.enabled]]);
function show(key: string, v: unknown) {
  const f = LABELS[key];
  if (v === undefined) return "—";
  if (key === "enabled" || f?.bool) return v ? "on" : "off";
  if (f?.choices) return (f.choices.find(([id]) => id === v)?.[1] ?? String(v)).split(":")[0] ?? "";
  // ms fields hold numbers
  if (f?.ms) return seconds(v as number);
  // a number, or text for a value the server sent as text
  return (v as number) + (f?.unit && f.unit !== "s" ? " " + f.unit : "");
}
const configStatus = $<HTMLParagraphElement>("#config-status"),
  fields = $<HTMLDivElement>("#config-fields");

// The form remembers the version it was built from. Unsaved edits survive live updates and section switches; if
// someone else saves in the meantime, the save is sent with the old baseVersion and the server answers 409 (below).
let editedBase = 0,
  editedConfig: Config | null = null,
  rendered = false,
  saving = false; // a save is on its way: Save stays locked and says so, whatever is typed or opened meanwhile
// Which section a field's group sits in, so a badge or an error can name it.
const SECTION_OF = Object.fromEntries<RuleSection>(
  GROUPS.flatMap((g): [string, RuleSection][] => g.fields.map((f) => [f.key, g.section])),
);
// The pane one section's fieldsets go in; a form without panes keeps them in #config-fields.
const paneOf = (section: RuleSection) => fields.querySelector<HTMLElement>('[data-rules-pane="' + section + '"]');
// A conditional group's box appears or vanishes between redraws without rebuilding inputs someone is typing in.
function syncGroupVisibility(config: Config, a: Admin) {
  // also marks each changed field .changed
  const { errors } = buildPatch();
  for (const fs of fields.querySelectorAll<HTMLFieldSetElement>("fieldset.config-group[data-rules-group]")) {
    // the attribute is the GROUPS index this fieldset was built from
    const g = GROUPS[Number(fs.dataset.rulesGroup)];
    // a group stays while it holds an edit or a wrong value, so Save never writes what the mod cannot see
    if (g)
      fs.hidden =
        !!(g.visible && !g.visible(config, a)) &&
        !fs.querySelector(".changed") &&
        !errors.some((e) => fs.contains(e.input));
  }
}
// Empties the section panes of their groups and keeps the .sec-pane wrappers the switcher points at, so a discard, a
// save or a 409 never unmounts a section out from under the address.
function clearRuleFields() {
  let panned = false;
  for (const section of EDITABLE) {
    const pane = paneOf(section);
    if (!pane) continue;
    pane.replaceChildren();
    panned = true;
  }
  if (!panned) fields.replaceChildren();
  rendered = false;
}
export function renderConfig() {
  const a = admin(),
    config = a.config;
  if (rendered) {
    syncGroupVisibility(config, a);
    if (hasEdits()) {
      if (editedBase !== a.configVersion) syncConfigButtons(); // says so, beside any wrong value
      return;
    }
    // Clean on the same version: the inputs already hold these values, so a live update leaves them, and the caret,
    // exactly where they are.
    if (editedBase === a.configVersion) return syncConfigButtons();
  }
  // A rebuild replaces every input, so the caret goes back to the field it was in.
  const focused = document.activeElement;
  const focusId =
    (focused instanceof HTMLInputElement || focused instanceof HTMLSelectElement) && fields.contains(focused)
      ? focused.id
      : "";
  editedBase = a.configVersion;
  editedConfig = config;
  const panes = new Map<HTMLElement, HTMLElement[]>();
  const put = (pane: HTMLElement, fs: HTMLElement) => panes.set(pane, [...(panes.get(pane) ?? []), fs]);
  GROUPS.forEach((g, i) =>
    put(
      paneOf(g.section) ?? fields,
      h(
        "fieldset",
        { class: "config-group", "data-rules-group": i, hidden: g.visible && !g.visible(config, a) },
        h("legend", {}, g.title),
        h(
          "div",
          { class: "config-grid" },
          g.fields.map((f) => {
            const id = "cfg-" + f.key.replace(/\./g, "-"),
              value = get(config, f.key);
            if (f.bool)
              return h(
                "div",
                {},
                h(
                  "label",
                  { class: "check", for: id },
                  h("input", {
                    id,
                    type: "checkbox",
                    "data-key": f.key,
                    // an unset switch reads as its own default, like the Control room tab (src/admin/arena.ts)
                    checked: settingOn(value, f),
                  }),
                  " " + f.label,
                ),
                h("p", { class: "hint" }, f.hint),
              );
            if (f.choices)
              return h(
                "div",
                {},
                h("label", { for: id }, f.label),
                h(
                  "select",
                  { id, "data-key": f.key },
                  f.choices.map(([v, text]) =>
                    h("option", { value: v, selected: v === (value ?? f.choices[0]?.[0]) }, text),
                  ),
                ),
                h("p", { class: "hint" }, f.hint),
              );
            const k = f.ms ? 1000 : 1;
            return h(
              "div",
              {},
              h("label", { for: id }, f.label + " (" + f.unit + ")"),
              h("input", {
                id,
                type: "number",
                inputmode: "decimal",
                required: true,
                "data-key": f.key,
                min: f.min / k,
                max: f.max / k,
                step: f.ms ? 0.25 : 1,
                // ms fields hold numbers
                value: String(f.ms ? (value as number) / 1000 : value),
              }),
              h("p", { class: "hint" }, f.ms ? seconds(f.min) + " to " + seconds(f.max) : f.min + " to " + f.max),
            );
          }),
        ),
      ),
    ),
  );
  for (const [pane, list] of panes) pane.replaceChildren(...list);
  rendered = true;
  syncConfigButtons();
  if (focusId) $<HTMLInputElement | null>("#" + CSS.escape(focusId))?.focus({ preventScroll: true });
}
type RuleInput = HTMLInputElement | HTMLSelectElement;
function readField(input: RuleInput): { value?: unknown; error?: string } {
  // the inputs carry a FIELDS key in data-key (renderConfig), so the entry is a Field
  const f = LABELS[input.dataset.key!] as Field,
    raw = input.value.trim(),
    n = Number(raw);
  if (input instanceof HTMLSelectElement || f.choices) return { value: input.value };
  if (f.bool) return { value: input.checked };
  if (raw === "" || !Number.isFinite(n)) return { error: f.label + " needs a number." };
  const value = f.ms ? Math.round(n * 1000) : n;
  if (!Number.isInteger(value)) return { error: f.label + " must be a whole number." };
  if (value < f.min || value > f.max)
    return { error: f.label + " must be between " + show(f.key, f.min) + " and " + show(f.key, f.max) + "." };
  return { value };
}
// A wrong value, the input holding it, and the Rules section a reader has to open to fix it.
type RuleError = { message: string; input: RuleInput; section: string };
type SectionTally = { changed: number; errors: number };
function buildPatch(): {
  patch: Record<string, unknown>;
  errors: RuleError[];
  bySection: Record<string, SectionTally>;
} {
  const patch: Record<string, unknown> = {},
    errors: RuleError[] = [],
    bySection: Record<string, SectionTally> = {};
  const tally = (section: string): SectionTally => (bySection[section] ??= { changed: 0, errors: 0 });
  for (const input of fields.querySelectorAll<RuleInput>("[data-key]")) {
    // the selector asks for a data-key
    const key = input.dataset.key!,
      // every data-key here was rendered from GROUPS, so it has a section
      section = SECTION_OF[key] ?? "",
      counts = tally(section),
      r = readField(input),
      f = LABELS[key],
      saved = f?.bool ? settingOn(get(editedConfig, key), f) : (get(editedConfig, key) ?? f?.choices?.[0]?.[0]);
    input.setCustomValidity(r.error || "");
    if (r.error) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
    // each input sits in its field's div
    input.parentElement!.classList.toggle("changed", !r.error && r.value !== saved);
    if (r.error) {
      counts.errors++;
      errors.push({ message: r.error, input, section });
      continue;
    }
    if (r.value === saved) continue;
    counts.changed++;
    const path = key.split(".");
    let node = patch;
    // each level is an object this loop made
    for (const part of path.slice(0, -1)) node = (node[part] ||= {}) as Record<string, unknown>;
    // split() returns at least one part
    node[path.at(-1)!] = r.value;
  }
  return { patch, errors, bySection };
}
const hasEdits = () => {
  const { patch, errors } = buildPatch();
  return Object.keys(patch).length > 0 || errors.length > 0;
};
addEventListener("beforeunload", (e) => {
  if (S.admin && hasEdits()) e.preventDefault();
}); // unsaved rule edits
// One Save bar and one set of word badges for the whole form: an edit made in Duels is still marked, and still
// saves, while the mod reads Shop, and a wrong value in a closed section names its field and leads there.
function syncConfigButtons() {
  const { patch, errors, bySection } = buildPatch(),
    changed = Object.keys(patch).length > 0,
    dirty = changed || errors.length > 0,
    version = admin().configVersion,
    open = currentSection("rules");
  const save = $<HTMLButtonElement>("#config-save");
  save.disabled = saving || !changed || errors.length > 0;
  save.className = "btn" + (changed && !errors.length ? " btn-primary" : "");
  $<HTMLButtonElement>("#config-discard").disabled = !dirty;
  const bar = $("#config-bar");
  bar.classList.toggle("dirty", dirty);
  // the bar rides along in every section; the history list needs it only while something is unsaved
  bar.hidden = !dirty && open === "history";
  for (const section of EDITABLE) {
    const s: SectionTally = bySection[section] ?? { changed: 0, errors: 0 };
    setSectionBadge(
      "rules",
      section,
      s.errors > 0 ? "Error" : s.changed > 0 ? "Edited" : "",
      s.errors > 0 ? "negative" : s.changed > 0 ? "warning" : "",
    );
  }
  const first = errors[0];
  const conflict =
    dirty && editedBase !== version
      ? `Version ${version} was saved by someone else while you were editing. Discard your changes to load it.`
      : "";
  if (saving) {
    // the status line keeps "Saving…" until the answer is in
  } else if (first && first.section && first.section !== open) {
    // the badge on that section says Error in a word; this says which field and how to reach it
    setStatus(configStatus, null);
    configStatus.append(
      first.message + " ",
      h(
        "button",
        { class: "text-link sec-jump", type: "button", onclick: () => jumpTo(first) },
        "Go to " + sectionLabel("rules", first.section),
      ),
      conflict && " " + conflict,
    );
    configStatus.className = "status error";
  } else if (first) setStatus(configStatus, first.message + (conflict && " " + conflict), "error");
  else if (conflict) setStatus(configStatus, conflict, "error");
  else if (editedBase === version)
    setStatus(configStatus, changed ? "Unsaved changes. Saving creates version " + (version + 1) + "." : "");
  // The bar appears with the first edit; if it lands on the field being typed in, scroll that field above it.
  const field = document.activeElement;
  if (dirty && !bar.hidden && field && fields.contains(field)) {
    const overlap = field.getBoundingClientRect().bottom + 12 - bar.getBoundingClientRect().top;
    if (overlap > 0) scrollBy(0, overlap);
  }
}
// Opens the section a wrong value sits in, then shows the field and puts the caret in it.
function jumpTo(err: RuleError) {
  openTabSection("rules", err.section);
  err.input.scrollIntoView({ block: "center" });
  err.input.focus({ preventScroll: true });
}
onSectionChange("rules", () => {
  if (!S.admin || !rendered) return;
  const said = configStatus.textContent ?? "",
    look = configStatus.className,
    clean = !hasEdits();
  syncConfigButtons();
  // a save's answer stays while the mod moves between sections
  if (clean || said.startsWith("Not saved")) {
    configStatus.textContent = said;
    configStatus.className = look;
  }
}); // moving to or from History, or to an errored section, updates the bar and the note at once
onSectionChange("rules", (key) => {
  if (key === "history") renderHistory();
}); // History fetches its config blobs the first time the section is actually shown
on<HTMLFormElement>("#config-form", syncConfigButtons, "input");
on("#config-discard", () => {
  clearRuleFields();
  renderConfig();
});
const mergeConfig = (base: Config, patch: Partial<Config>) => ({
  ...base,
  ...patch,
  abilities: Object.fromEntries(
    Object.entries(base.abilities || {}).map(([k, v]) => [k, { ...v, ...patch.abilities?.[k] }]),
  ),
});
onSubmit("#config-form", async () => {
  const { patch, errors } = buildPatch();
  if (errors.length || !Object.keys(patch).length) return;
  const save = $<HTMLButtonElement>("#config-save");
  saving = save.disabled = true;
  setStatus(configStatus, "Saving…");
  const note = $<HTMLInputElement>("#config-note");
  const r = await post({ action: "config", payload: { patch, baseVersion: editedBase, note: note.value.trim() } });
  saving = false;
  if (r.status === 409) {
    // editedConfig!: the form was built from it; buildPatch nests dotted keys, so patch has Config's shape
    const mine = diff(editedConfig, mergeConfig(editedConfig!, patch as Partial<Config>));
    clearRuleFields();
    await load();
    const now = `Not saved: someone else saved version ${admin().configVersion} first.`;
    setStatus(configStatus, `${now} The form now shows the current values. Your change was: ${mine}.`, "error");
    return;
  }
  if (!r.ok) {
    syncConfigButtons();
    setStatus(configStatus, "Not saved: " + errorText(r), "error");
    return;
  }
  note.value = "";
  clearRuleFields();
  await load();
  setStatus(configStatus, "Saved as version " + admin().configVersion + ".", "ok");
});
function diff(prev: Config | null | undefined, next: Config | null | undefined) {
  if (!prev || !next) return "Starting values";
  const a = flatten(prev),
    b = flatten(next);
  const changes = Object.keys(b)
    .filter((k) => a[k] !== b[k])
    .map((k) => (LABELS[k]?.label || k) + " " + show(k, a[k]) + " → " + show(k, b[k]));
  return changes.length ? changes.join("; ") : "No value changes";
}
// The saved config blobs for History, fetched only once Rules > History is shown and kept until the version list changes.
let historyCache: { key: string; configs: Map<number, Config> } | null = null;
let historyLoadingKey: string | null = null;
let historyError: { key: string; message: string } | null = null;
const historyKey = (a: Admin, rows: NonNullable<Admin["history"]>) =>
  a.configVersion + "|" + rows.map((v) => v.version).join(",");
// The History pane's own section is open (an unmounted switcher in tests has no section: draw it).
const historyShown = () => {
  const section = currentSection("rules");
  return !section || section === "history";
};
async function fetchHistory(key: string) {
  historyLoadingKey = key;
  historyError = null;
  const r = parseAnswer(await api("/api/admin/" + CHANNEL + "?history=1"), parseAdminHistory, "the version history");
  if (historyLoadingKey !== key) return;
  historyLoadingKey = null;
  if (!r.ok) historyError = { key, message: errorText(r) };
  else historyCache = { key, configs: new Map(r.data.history.map((v) => [v.version, v.config])) };
  if (S.admin && historyKey(S.admin, S.admin.history || []) === key) renderHistory();
}
export function renderHistory() {
  if (!tabShown("rules") || !historyShown()) return;
  const a = admin(),
    rows = a.history || [];
  $("#history-title").textContent = `Version history (${rows.length} version${rows.length === 1 ? "" : "s"})`;
  // An older Worker may still send configs inline; otherwise use the cache or fetch them for this version list.
  const inline = rows.every((v) => v.config);
  const key = historyKey(a, rows);
  let configs: Map<number, Config> | null = inline
    ? // as: inline checked that every row carries a config
      new Map(rows.map((v) => [v.version, v.config as Config]))
    : historyCache?.key === key
      ? historyCache.configs
      : null;
  if (!configs) {
    if (historyError?.key === key) {
      const message = historyError.message;
      fillTable(
        "history",
        [
          h(
            "tr",
            {},
            h(
              "td",
              { colspan: 6, class: "muted" },
              "Couldn't load version history: " + message + " ",
              button("Try again", () => {
                if (historyError?.key === key) historyError = null;
                renderHistory();
              }),
            ),
          ),
        ],
        6,
        "No saved versions yet. The first save is recorded here.",
      );
    } else {
      fillTable(
        "history",
        [emptyRow(6, "Loading version history…")],
        6,
        "No saved versions yet. The first save is recorded here.",
      );
      if (historyLoadingKey !== key) void fetchHistory(key);
    }
    return;
  }
  const list = rows.map((v, i) =>
    row(
      [
        "v" + v.version,
        dateTime(v.at),
        nameOf(v.actorId),
        diff(configs.get(rows[i + 1]?.version ?? -1), configs.get(v.version)),
        v.note || "",
        v.version === a.configVersion
          ? h("span", { class: "badge positive" }, "Current")
          : button("Revert to v" + v.version, (b) =>
              act(
                "rollbackConfig",
                { version: v.version },
                { button: b, done: `Restored v${v.version} as a new version.` },
              ),
            ),
      ],
      [0],
    ),
  );
  fillTable("history", list, 6, "No saved versions yet. The first save is recorded here.");
}
