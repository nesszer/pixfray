// The quick picks: the bot picks under "Add the overlay to OBS" and the Fighter size picks in the Control room's
// Overlay box. Each pick saves a config patch, and every box reports to its own status line.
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
  "pick-loot": {
    chill: { done: "Bot posts: loot every 30 min", patch: LOOT.chill, note: "setup pick: bot posts chill" },
    lively: { done: "Bot posts: loot every 15 min", patch: LOOT.lively, note: "setup pick: bot posts lively" },
  },
  "pick-reply": {
    full: { done: "Bot replies: full lines", patch: { botCompact: false }, note: "setup pick: bot replies detailed" },
    short: { done: "Bot replies: compact", patch: { botCompact: true }, note: "setup pick: bot replies compact" },
  },
};

// One box of picks with the status line its saves report to.
type Bucket = { box: HTMLElement; status: HTMLParagraphElement; queued: number; failure: string };
const botPicks: Bucket = {
  box: $<HTMLElement>("#picks"),
  status: $<HTMLParagraphElement>("#picks-status"),
  queued: 0,
  failure: "",
};
const sizePicks: Bucket = {
  box: $<HTMLElement>("#cr-size-picks"),
  status: $<HTMLParagraphElement>("#cr-size-status"),
  queued: 0,
  failure: "",
};
const BUCKETS = [botPicks, sizePicks];

// Which bucket saves each pick group.
const GROUPS: { name: string; bucket: Bucket }[] = [
  { name: "pick-size", bucket: sizePicks },
  { name: "pick-loot", bucket: botPicks },
  { name: "pick-reply", bucket: botPicks },
];

const size = $<HTMLInputElement>("#size");
const radios = (box: Element, name: string) => [
  ...box.querySelectorAll<HTMLInputElement>('input[name="' + name + '"]'),
];

// The saved value of each pick group; undefined when the config matches neither Chill nor Lively.
function saved(name: string): string | undefined {
  const c = admin().config;
  if (name === "pick-reply") return c.botCompact ? "short" : "full";
  if (name === "pick-size") return String(c.overlaySize ?? 60);
  return Object.entries(LOOT).find(
    ([, want]) => c.lootEveryMin === want.lootEveryMin && c.reminderMin === want.reminderMin,
  )?.[0];
}

// Saves run one at a time across both boxes. They send no baseVersion: a pick sets only its own fields, so another
// mod's save can't conflict.
let queue: Promise<void> = Promise.resolve();
let restoreSize = false;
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
export const sizePickSaving = () => sizePicks.queued > 0;
export function setSliderSaving(saving: boolean) {
  sliderSaving = saving;
}
// Keeps the slider on the saved config unless the user is editing it or a size save is running.
export function syncSizeControl(next: string) {
  if (document.activeElement === size || sizeDragging || sliderSaving || sizePicks.queued > 0) return;
  if (size.value !== next) {
    size.value = next;
    size.dispatchEvent(new Event("input"));
  }
}

function save(choice: Choice, line: string | undefined, bucket: Bucket) {
  if (!bucket.queued) bucket.failure = "";
  bucket.queued += 1;
  setStatus(bucket.status, "Saving…");
  const run = async () => {
    const r = await post({ action: "config", payload: { patch: choice.patch, note: choice.note } });
    if (r.ok && line) say(line);
    if (bucket === sizePicks) restoreSize = !r.ok;
    // Right even when the reload below fails. A new object: the Rules form compares its fields with the one it was built from.
    if (r.ok) S.admin = { ...admin(), config: { ...admin().config, ...choice.patch } };
    else bucket.failure = "Couldn't save: " + errorText(r).replace(/\.$/, "") + ".";
    await load();
    bucket.queued -= 1;
    renderPicks();
    // A burst of picks in one box stays on "Saving…" until every queued write finishes, then reports the first failure.
    if (bucket.queued) return;
    setStatus(bucket.status, bucket.failure || "Saved. " + choice.done + ".", bucket.failure ? "error" : "ok");
  };
  queue = queue.then(run, run);
}

// Keeps the radios on the saved config. Skipped while that box has a save queued, so a pick the user just made
// stays on screen until it is saved.
export function renderPicks() {
  if (!S.admin) return;
  // without the PixFray bot the bot picks have nothing to change; stream.ts hides the box again once OBS is connected
  if (!admin().chatBot) botPicks.box.hidden = true;
  for (const { name, bucket } of GROUPS) {
    if (bucket.queued > 0) continue;
    if (name === "pick-size") {
      if (restoreSize) {
        restoreSize = false;
        syncSizeControl(String(admin().config.overlaySize ?? 60));
      }
      if (document.activeElement === size || sizeDragging || sliderSaving || size.disabled) continue;
    }
    for (const input of radios(bucket.box, name)) input.checked = input.value === saved(name);
  }
}

for (const bucket of BUCKETS)
  bucket.box.addEventListener("change", (e) => {
    // a radio group's change event always names the radio the user picked
    if (!(e.target instanceof HTMLInputElement)) return;
    const { name, value } = e.target;
    if (name === "pick-size") {
      size.value = value;
      size.dispatchEvent(new Event("input"));
    }
    const choice = CHOICES[name]?.[value];
    if (choice) save(choice, pickLine(name, value), bucket);
  });

// The slider in "More overlay options" is the size's exact value: moving it onto a pick checks that pick, and any
// other value checks none.
size.addEventListener("input", () => {
  for (const input of radios(sizePicks.box, "pick-size")) input.checked = input.value === size.value;
});
