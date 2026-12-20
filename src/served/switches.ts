// Overlay switches: overlay link options that are also channel settings, flipped on the mod page's Stream setup tab
// and Rules tab, so the OBS link stays short. The overlay (overlay-stage.ts, overlay-sync.ts), both mod-page tabs
// (src/admin/arena.ts, src/admin/rules.ts) and the page parsers (src/parse.ts, src/served/parse.ts) read this one
// list, so a new key needs no type or field check written anywhere. A new switch is one entry here plus its
// DEFAULT_CONFIG line (server/model.ts) and its CONFIG_CHECKS line (server/game.ts, `flag`); typecheck fails when
// either is missing or extra. Then the code that acts on it, its row in docs/CONTRACTS.md §7 and its line in the
// config stub of tests/ui.ts. No DOM here.

export type OverlaySwitch = {
  /** The channel config key (boolean, default true). */
  key: string;
  /** The overlay URL option that turns it off from the link. */
  param: string;
  /** The URL value that turns it off. */
  off: string;
  label: string;
  hint: string;
  /** What the config history note says, before "on" or "off". */
  note: string;
};

/** Every overlay switch; its keys are the only SwitchKey values, so a page type and its check follow this list. */
export const OVERLAY_SWITCHES = [
  {
    key: "overlayBubbles",
    param: "bubbles",
    off: "0",
    label: "Chat bubbles over fighters",
    hint: "Chat messages and win taunts show above the chatter's fighter for a few seconds",
    note: "chat bubbles",
  },
] as const satisfies readonly OverlaySwitch[];

/** One list entry, with its key kept literal so a reader can index a switchMap result with it. */
export type SwitchEntry = (typeof OVERLAY_SWITCHES)[number];
/** A switch's channel config key; the list above holds every one. */
export type SwitchKey = SwitchEntry["key"];
/** One optional boolean per switch: absent is the default, on. */
export type SwitchFlags = { [K in SwitchKey]?: boolean | undefined };

/** One value per switch, keyed by its config key. */
export function switchMap<T>(each: (entry: SwitchEntry) => T): Record<SwitchKey, T> {
  // as: OVERLAY_SWITCHES has one entry for each SwitchKey, so every key gets a value
  return Object.fromEntries(OVERLAY_SWITCHES.map((entry) => [entry.key, each(entry)])) as Record<SwitchKey, T>;
}

/**
 * Whether a switch is on: the link doesn't turn it off and the channel setting isn't false. Either one off wins, so
 * an old OBS link with bubbles=0 keeps bubbles hidden. An unknown setting (no snapshot yet, the demo, no arena=1)
 * leaves the link alone in charge.
 */
export function switchOn(urlValue: string | null, setting: unknown, entry: Pick<OverlaySwitch, "off">): boolean {
  return urlValue !== entry.off && setting !== false;
}
