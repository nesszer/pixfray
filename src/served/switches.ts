// Overlay switches: overlay link options that are also channel settings, flipped on the mod page's Stream setup tab
// and Rules tab, so the OBS link stays short. The overlay (overlay-stage.ts, overlay-sync.ts) and the mod page
// (src/admin/arena.ts, src/admin/rules.ts) read this one list. A new switch is one entry here plus its
// DEFAULT_CONFIG line (server/model.ts) and CONFIG_CHECKS line (server/game.ts, `flag`). No DOM here.

export type OverlaySwitch = {
  /** The channel config key (boolean, default true). */
  key: "overlayBubbles";
  /** The overlay URL option that turns it off from the link. */
  param: string;
  /** The URL value that turns it off. */
  off: string;
  label: string;
  hint: string;
  /** What the config history note says, before "on" or "off". */
  note: string;
};

export const OVERLAY_SWITCHES: readonly OverlaySwitch[] = [
  {
    key: "overlayBubbles",
    param: "bubbles",
    off: "0",
    label: "Chat bubbles over fighters",
    hint: "Chat messages and win taunts show above the chatter's fighter for a few seconds",
    note: "chat bubbles",
  },
];

export type SwitchKey = OverlaySwitch["key"];

/** One value per switch, keyed by its config key. */
export function switchMap<T>(each: (entry: OverlaySwitch) => T): Record<SwitchKey, T> {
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
