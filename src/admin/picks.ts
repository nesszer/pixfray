// The four quick picks under "Add the overlay to OBS": each one saves a config patch, one save at a time.
import { errorText, $, setStatus } from "../ui.ts";
import { S, admin, load, post } from "./state.ts";
import { say } from "./setup-side.ts";
import { pickLine } from "./chat-lines.ts";

type Choice = { done: string; patch: Record<string, unknown>; note: string };

const LOOT = {
  chill: { lootEveryMin: 30, reminderMin: 0 },
  lively: { lootEveryMin: 15, reminderMin: 30 },
};
const CHOICES: Record<string, Record<string, Choice>> = {
  "pick-size": {
    "48": {
      done: "Character size: small (48px)",
      patch: { overlaySize: 48 },
      note: "setup pick: character size small",
    },
    "60": {
      done: "Character size: medium (60px)",
      patch: { overlaySize: 60 },
      note: "setup pick: character size medium",
    },
    "96": {
      done: "Character size: large (96px)",
      patch: { overlaySize: 96 },
      note: "setup pick: character size large",
    },
  },
  "pick-sound": {
    off: { done: "Duel sounds: silent fights", patch: { overlaySound: false }, note: "setup pick: duel sounds off" },
    on: { done: "Duel sounds: hits play in OBS", patch: { overlaySound: true }, note: "setup pick: duel sounds on" },
  },
  "pick-loot": {
    chill: { done: "Bot posts: loot every 30 min", patch: LOOT.chill, note: "setup pick: bot posts chill" },
    lively: { done: "Bot posts: loot every 15 min", patch: LOOT.lively, note: "setup pick: bot posts lively" },
  },
  "pick-reply": {
    full: { done: "Bot replies: full lines", patch: { botCompact: false }, note: "setup pick: bot replies detailed" },
    short: { done: "Bot replies: compact", patch: { botCompact: true }, note: "setup pick: bot replies compact" },
  },
};

const picks = $<HTMLElement>("#picks");
const status = $<HTMLParagraphElement>("#picks-status");
const size = $<HTMLInputElement>("#size");
const radios = (name: string) => [...picks.querySelectorAll<HTMLInputElement>('input[name="' + name + '"]')];

// The saved value of each pick group; undefined when the config matches neither Chill nor Lively.
function saved(name: string): string | undefined {
  const c = admin().config;
  if (name === "pick-sound") return c.overlaySound ? "on" : "off";
  if (name === "pick-reply") return c.botCompact ? "short" : "full";
  if (name === "pick-size") return String(c.overlaySize ?? 60);
  return Object.entries(LOOT).find(
    ([, want]) => c.lootEveryMin === want.lootEveryMin && c.reminderMin === want.reminderMin,
  )?.[0];
}

// Saves run one at a time. They send no baseVersion: a pick sets only its own fields, so another mod's save can't conflict.
let queue: Promise<void> = Promise.resolve();
let queued = 0;
let sizeQueued = 0;
let restoreSize = false;
let failure = ""; // why a save in this run failed; it stays on screen when a later one works
let sliderSaving = false;
let sizeDragging = false;
size.addEventListener("pointerdown", () => {
  sizeDragging = true;
});
const sizeReleased = () => {
  sizeDragging = false;
};
globalThis.addEventListener("pointerup", sizeReleased);
globalThis.addEventListener("pointercancel", sizeReleased);
export const isSizeDragging = () => sizeDragging;
export const sizePickSaving = () => sizeQueued > 0;
export function setSliderSaving(saving: boolean) {
  sliderSaving = saving;
}
// Keeps the slider on the saved config unless the user is editing it or a save is running.
export function syncSizeControl(next: string) {
  if (document.activeElement === size || sizeDragging || sliderSaving || sizeQueued > 0) return;
  if (size.value !== next) {
    size.value = next;
    size.dispatchEvent(new Event("input"));
  }
}

function save(choice: Choice, line: string | undefined, isSize = false) {
  if (!queued) failure = "";
  queued += 1;
  if (isSize) sizeQueued += 1;
  setStatus(status, "Saving…");
  const run = async () => {
    const r = await post({ action: "config", payload: { patch: choice.patch, note: choice.note } });
    if (r.ok && line) say(line);
    if (isSize) restoreSize = !r.ok;
    // Right even when the reload below fails. A new object: the Rules form compares its fields with the one it was built from.
    if (r.ok) S.admin = { ...admin(), config: { ...admin().config, ...choice.patch } };
    else failure = "Couldn't save: " + errorText(r).replace(/\.$/, "") + ".";
    await load();
    if (isSize) sizeQueued -= 1;
    queued -= 1;
    if (queued) return;
    if (failure) setStatus(status, failure, "error");
    else setStatus(status, "Saved. " + choice.done + ".", "ok");
    renderPicks();
  };
  queue = queue.then(run, run);
}

// Keeps the radios on the saved config. Skipped while saves are queued, so a pick the user just made stays until it saves.
export function renderPicks() {
  if (!S.admin) return;
  const a = admin();
  for (const bot of picks.querySelectorAll<HTMLElement>(".bot")) bot.hidden = !a.chatBot;
  if (queued > 0) return;
  if (restoreSize) {
    restoreSize = false;
    syncSizeControl(String(admin().config.overlaySize ?? 60));
  }
  for (const name of Object.keys(CHOICES)) {
    if (name === "pick-size" && (document.activeElement === size || sizeDragging || sliderSaving || size.disabled))
      continue;
    for (const input of radios(name)) input.checked = input.value === saved(name);
  }
}

picks.addEventListener("change", (e) => {
  if (!(e.target instanceof HTMLInputElement)) return;
  const { name, value } = e.target;
  if (name === "pick-size") {
    size.value = value;
    size.dispatchEvent(new Event("input"));
  }
  const choice = CHOICES[name]?.[value];
  if (choice) save(choice, pickLine(name, value), name === "pick-size");
});

// The slider is the size's only home: moving it to a pick checks that pick, and any other value checks none.
size.addEventListener("input", () => {
  for (const input of radios("pick-size")) input.checked = input.value === size.value;
});
