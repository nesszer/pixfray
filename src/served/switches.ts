// Overlay switches: overlay link options that are also channel settings, flipped on the mod page's Control room tab,
// noted in the Rules version history, so the OBS link stays short. The overlay (overlay-stage.ts, overlay-sync.ts),
// the Control room tab (src/admin/arena.ts) and the page parsers (src/parse.ts, src/served/parse.ts) read
// this one list, so a new key needs no type or field check written anywhere. A new switch is one entry here plus its
// DEFAULT_CONFIG line (server/model.ts) and its CONFIG_CHECKS line (server/game.ts, `flag`); typecheck fails when
// either is missing. Then the code that acts on it, its row in docs/CONTRACTS.md §7 and its line in the
// config stub of tests/ui.ts. No DOM here.

export type OverlaySwitch = {
  /** The channel config key (boolean, defaulting to `defaultOn`). */
  key: string;
  /** The overlay URL option that can settle this switch from the link. */
  param: string;
  /** The URL value of that option that settles it against the channel setting: it turns a default-on switch
   * off, and an opt-in one on. */
  force: string;
  /**
   * Whether the feature shows with nothing saying so. True: the link's `force` value or a saved false turns it off.
   * False: it is opt-in, and the link's `force` value or a saved true turns it on.
   */
  defaultOn: boolean;
  label: string;
  hint: string;
  /** What the config history note says, before "on" or "off". */
  note: string;
};

/** Every overlay switch; its keys are the only SwitchKey values, so a page type and its check follow this list. */
export const OVERLAY_SWITCHES = [
  {
    key: "overlayShown",
    param: "show",
    force: "0",
    defaultOn: true,
    label: "Show overlay",
    hint: "Turn off to hide fighters, effects and sound on stream; duels, chat commands, loot and ranks still work",
    note: "overlay",
  },
  {
    key: "overlayChatText",
    param: "chat",
    force: "1",
    defaultOn: false,
    label: "Chat messages over fighters",
    hint: "What a viewer types in chat shows above their fighter for a few seconds",
    note: "chat messages",
  },
  {
    key: "overlayBubbles",
    param: "bubbles",
    force: "0",
    defaultOn: true,
    label: "Win taunts over fighters",
    hint: "A duel winner's taunt shows above their fighter for a few seconds",
    note: "win taunts",
  },
  {
    key: "overlayFx",
    param: "fx",
    force: "off",
    defaultOn: true,
    label: "Hit effects",
    hint: "Glow and sparks on a landed blow, the shake and the push-in on a knockout",
    note: "hit effects",
  },
  {
    key: "overlaySound",
    param: "sound",
    force: "1",
    defaultOn: false,
    label: "Duel sounds",
    hint: "Short synthesized blips on hits, parries and knockouts, quiet enough to stream",
    note: "duel sounds",
  },
] as const satisfies readonly OverlaySwitch[];

/** One list entry, with its key kept literal so a reader can index a switchMap result with it. */
export type SwitchEntry = (typeof OVERLAY_SWITCHES)[number];
/** A switch's channel config key; the list above holds every one. */
export type SwitchKey = SwitchEntry["key"];
/** One optional boolean per switch: absent is that switch's own default. */
export type SwitchFlags = { [K in SwitchKey]?: boolean | undefined };

/** One value per switch, keyed by its config key. */
export function switchMap<T>(each: (entry: SwitchEntry) => T): Record<SwitchKey, T> {
  // as: OVERLAY_SWITCHES has one entry for each SwitchKey, so every key gets a value
  return Object.fromEntries(OVERLAY_SWITCHES.map((entry) => [entry.key, each(entry)])) as Record<SwitchKey, T>;
}

/**
 * What the channel setting alone says, for a mod page that has no link to read: an unset value is the switch's own
 * default, so a switch the server hasn't sent yet shows the way the overlay will render it.
 */
export function settingOn(setting: unknown, entry: { defaultOn?: boolean | undefined }): boolean {
  return entry.defaultOn ? setting !== false : setting === true;
}

/**
 * Whether a switch is on: the link's `force` value always settles it against the channel setting, so an old OBS link
 * with bubbles=0 keeps bubbles hidden and one with sound=1 keeps its sounds, whichever way the switch goes later.
 * An unknown setting (no snapshot yet, the demo, no arena=1) leaves the link alone in charge.
 */
export function switchOn(
  urlValue: string | null,
  setting: unknown,
  entry: Pick<OverlaySwitch, "defaultOn" | "force">,
): boolean {
  const on = settingOn(setting, entry);
  // defaultOn: the link can only turn it off; opt-in: the link can only turn it on
  return entry.defaultOn ? urlValue !== entry.force && on : urlValue === entry.force || on;
}
