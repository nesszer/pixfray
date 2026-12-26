// Fighter page state and shared helpers: the loadout being edited, what the fighter owns, preview, thumbnails.
import {
  h,
  $,
  addSprite,
  addStage,
  composeLook,
  onLooksReady,
  whenImage,
  CHANNEL_PICKED,
  DEFAULT_COLOR,
} from "../ui.ts";
import { upgradeRules, effectiveStats, STATS } from "../../server/upgrades.ts";
import type { Fighter3D, Look } from "../fighter3d.ts";
import type { voxThumb as voxThumbFn } from "../voxthumb.ts";
import type { Stats } from "../../server/upgrades.ts";
import type { CosmeticKind } from "../../server/cosmetics.ts";
import type { Build, LeaderRow, Owned, Profile, Session, Shop, ShopPet, StateConfig as Config } from "../parse.ts";

// The shapes this page reads from the API (docs/CONTRACTS.md section 2), with only the fields it uses.
/** A catalog character (ui.ts's sprite entry) plus the words and owner the picker shows. */
export type CatalogEntry = NonNullable<Parameters<typeof addSprite>[1]> & {
  label?: string;
  custom?: boolean;
  owner?: string;
};
/** The profile field each cosmetic kind wears. */
type LookField = "recolor" | "petColor" | "accessory" | "trail" | "winEffect" | "taunt" | "title";
export type KindKey = keyof typeof KINDS;
export type Kind = (typeof KINDS)[KindKey];
/** What a picker tile or a Buy button is for: a cosmetic kind, a hat or a pet (and a build slot for Buy). */
export type ItemKind = KindKey | "hat" | "pet";
export type BuyKind = ItemKind | "slot";
export type Loadout = {
  avatar: string;
  color: string;
  defaultAbility: string;
  stats: Stats;
  hat: string;
  pet: string;
} & Record<LookField, string>;
/** The viewer's base look on another channel; useOther still checks color and ability as the server stores them. */
export type Other = { channel: string; avatar: string; color: string; defaultAbility: string };
type SpriteOpts = NonNullable<Parameters<typeof addSprite>[2]>;

export const form = $<HTMLFormElement>("#profile-form"),
  saveBtn = $<HTMLButtonElement>("#save"),
  status = $<HTMLParagraphElement>("#save-status");
// Cosmetic kinds (server/cosmetics.ts): the profile field that wears each, how its tiles look, and its words.
export const KINDS = {
  recolor: { field: "recolor", look: "char", none: "Original colors", noun: "recolor" },
  petcolor: { field: "petColor", look: "pet", none: "Original colors", noun: "pet color" },
  accessory: { field: "accessory", look: "char", none: "No accessory", noun: "accessory" },
  trail: { field: "trail", look: "sample", none: "No trail", noun: "trail" },
  effect: { field: "winEffect", look: "sample", none: "No win effect", noun: "win effect" },
  taunt: { field: "taunt", look: "text", none: "No taunt", noun: "taunt" },
  title: { field: "title", look: "text", none: "No title", noun: "title" },
} satisfies Record<
  CosmeticKind,
  { field: LookField; look: "char" | "pet" | "sample" | "text"; none: string; noun: string }
>;
const LOOK_FIELDS = Object.values(KINDS).map((k) => k.field);
export const emptyOwned = () =>
  ({
    pets: [],
    hats: [],
    ...Object.fromEntries(Object.keys(KINDS).map((k) => [k, []])),
    slots: 1,
    rolls: {},
    rerolled: [],
  }) as unknown as Owned; // as: Object.fromEntries types its keys as string; they are the KINDS keys
export const state: {
  session: Session | null;
  catalog: CatalogEntry[];
  profile: Profile | null;
  leaderboard: LeaderRow[];
  config: Config | null;
  shop: Shop | null;
  owned: Owned;
  d: Loadout;
  slot: number;
  builds: (Build | null | undefined)[];
  drafts: (Loadout | null | undefined)[];
  filter: { q: string; group: string };
  others: Other[];
  loading: boolean;
  off?: string;
} = {
  session: null,
  catalog: [],
  profile: null,
  leaderboard: [],
  config: null,
  shop: null,
  owned: emptyOwned(),
  // null!: null until applyProfile runs; render3d can run first and checks `!d` itself, so keep that check
  d: null!,
  slot: 0, // the build slot being edited; the profile's own build is the one on stream
  builds: [], // saved loadouts per slot, null for a slot never saved
  drafts: [], // unsaved edits per slot, kept while switching between builds
  filter: { q: "", group: "all" },
  others: [], // the viewer's fighters on other channels, offered when they have none here
  loading: true, // until the first /api answers arrive
};

export const stage = addStage($<HTMLCanvasElement>("#preview"));
// The 3D fighter loads after the page works; without WebGL or under reduced motion the card keeps the 2D stage.
let fighter3d: Fighter3D | null = null;
if (CHANNEL_PICKED && !navigator.connection?.saveData && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
  import("../fighter3d.ts")
    .then(({ createFighter3D }) => {
      try {
        fighter3d = createFighter3D($<HTMLCanvasElement>("#preview3d"), { zoom: 1.2 });
      } catch {
        return;
      }
      // a channel that was never set up has no fighter to show (showOff in save.ts)
      $("#showcase").hidden = Boolean(state.off) && state.off !== "paused";
      $("#showcase").classList.add("has-3d");
      render3d();
      if (rival3d) fighter3d.setRival(rival3d);
      if (duelAt !== null) fighter3d.duel((performance.now() - duelAt) / 1000);
    })
    .catch(() => {});
}
// The practice rival and duel clock (src/dashboard/practice-view.ts); both wait for the 3D fighter to load.
let rival3d: Look | null = null;
let duelAt: number | null = null; // performance.now() when the practice duel began; null when none is on
export function setRival3d(look: Look | null) {
  rival3d = look;
  fighter3d?.setRival(look);
}
export function duel3d(seconds: number | null) {
  duelAt = seconds === null ? null : performance.now() - seconds * 1000;
  fighter3d?.duel(seconds);
}
// The loadout the stage should show; a picture that arrives late redraws this one, not the picked look.
let wanted: Loadout = state.d;
let onStage = false; // the 3D stage has drawn a fighter
export function render3d(d: Loadout = state.d) {
  if (!fighter3d || !d) return;
  wanted = d;
  // practice keeps the fighter it opened with; leave() in practice-view.ts redraws the picked look afterwards
  if (onStage && $("#showcase").classList.contains("practicing")) return;
  const entry = entryOf(d.avatar),
    pet = petById(d.pet);
  const look = composeLook(entry, { hat: d.hat, pet, looks: looks(d) });
  if (look) {
    fighter3d.set(look);
    onStage = true;
    // the intro's lock-on readout; entry!: composeLook returns a look only for an entry
    const i = pickable().indexOf(entry!);
    $("#readout-name").textContent = entry!.label || entry!.id; // entry!: as above
    $("#readout-sub").textContent = i >= 0 ? "Character " + (i + 1) + " of " + pickable().length : "";
  } else if (entry) whenImage(entry.url, () => render3d(wanted));
  if (pet?.url) whenImage(pet.url, () => render3d(wanted));
}
onLooksReady($<HTMLCanvasElement>("#preview3d"), () => render3d(wanted || state.d));
// Uploaded characters' tiles get voxel thumbnails (src/voxthumb.ts); until it loads, or without WebGL, they show flat
// sprites. Built-in characters use ready pictures instead, see thumb().
const voxJobs = new Map<HTMLCanvasElement, () => Look | null>();
let voxThumb: typeof voxThumbFn | null = null;
export function vox(canvas: HTMLCanvasElement, make: () => Look | null) {
  if (voxJobs.size > 400) for (const c of voxJobs.keys()) if (!c.isConnected) voxJobs.delete(c);
  voxJobs.set(canvas, make);
  voxThumb?.(canvas, make);
}
const redraw = () => voxJobs.forEach((make, c) => c.isConnected && voxThumb?.(c, make));
// a hat, pet or accessory drawing module arriving changes how the tiles' looks draw
onLooksReady($<HTMLCanvasElement>("#preview3d"), redraw);
if (!navigator.connection?.saveData) {
  import("../voxthumb.ts")
    .then((m) => {
      voxThumb = m.voxThumb;
      redraw();
    })
    .catch(() => {});
}
export const voxCanvas = () => h("canvas", { class: "vox", width: 128, height: 128, "aria-hidden": "true" });
// The vox canvas and the flat sprite canvas for a live picture.
function liveCanvases(entry: CatalogEntry | null, size: number, opts: SpriteOpts, open: string): HTMLCanvasElement[] {
  const canvas = h("canvas", { class: "sprite" + open, width: size, height: size, "aria-hidden": "true" }),
    v = voxCanvas();
  if (entry) {
    addSprite(canvas, entry, { lazy: true, ...opts });
    vox(v, () => composeLook(entry));
  }
  return [v, canvas];
}
// A character's picture: its voxels over the flat sprite, loaded near the screen unless opts say lazy: false.
// `open` marks the open spot on the picker. If a ready picture fails to load, the live canvases take its place.
// Built-in characters (url /assets/<id>.png) have a ready picture, scripts/build-thumbs.ts writes it to
// /assets/thumb/<id>.webp, so a tile loads one image and draws nothing. Owner and uploaded characters keep the live draw.
export function thumb(entry: CatalogEntry | null, size: number, opts: SpriteOpts = { active: () => false }, open = "") {
  if (entry && entry.url === `/assets/${entry.id}.png`) {
    const img = h("img", {
      class: "vox",
      width: 128,
      height: 128,
      alt: "",
      "aria-hidden": "true",
      loading: opts.lazy === false ? "eager" : "lazy",
      decoding: "async",
    });
    const span = h("span", { class: "thumb has-vox" + open }, img);
    img.addEventListener(
      "error",
      () => {
        span.classList.remove("has-vox");
        span.replaceChildren(...liveCanvases(entry, size, opts, open));
      },
      { once: true },
    );
    img.src = `/assets/thumb/${entry.id}.webp`;
    return span;
  }
  return h("span", { class: "thumb" + open }, ...liveCanvases(entry, size, opts, open));
}
// Hovering a tile tries it on the 3D fighter for a moment; leaving puts the picked look back.
let peekTimer = 0;
export function peekOn(el: HTMLElement, field: keyof Loadout, value: string) {
  const peek = (type: "pointerenter" | "pointerleave", ms: number, d: () => Loadout) =>
    el.addEventListener(type, (e) => {
      if (e.pointerType !== "mouse") return;
      clearTimeout(peekTimer);
      peekTimer = setTimeout(() => render3d(d()), ms);
    });
  peek("pointerenter", 140, () => ({ ...state.d, [field]: value }));
  peek("pointerleave", 80, () => state.d);
}

// Shop and save error codes, as the end of "Not bought: ..." and "Not saved: ...".
export const REASONS: Record<string, string> = {
  in_duel: "finish your open challenge or duel first.",
  rerolled: "you already used this pet's free reroll.",
  invalid_upgrades: "those upgrades need more wins.",
  hat_locked: "that hat needs more wins.",
  pet_locked: "buy that pet first.",
  not_enough: "you don't have enough dollars.",
  owned: "you already own it.",
  no_fighter: "save your fighter first.",
  already_unlocked: "your wins already unlock it.",
  hats_not_for_sale: "hats aren't for sale on this channel.",
  loot_only: "only a loot drop in chat gives that one.",
  unknown_item: "that item isn't in the shop anymore.",
  item_locked: "buy that item first.",
  invalid_build: "that build slot isn't yours yet.",
  max_slots: "you already have the most builds (5).",
};

const str = (v: unknown) => (typeof v === "string" ? v : "");
export const rules = () => upgradeRules(state.profile ?? {}, state.config?.maxStatLevel);
// A saved build (or profile) as an editable loadout, with only ids this page knows.
export function loadoutOf(b: Build | null | undefined): Loadout {
  const p = state.profile;
  return {
    // b!.avatar!: some() matched a catalog id to b?.avatar, so b and its avatar are set
    avatar: state.catalog.some((x) => x.id === b?.avatar) ? b!.avatar! : state.catalog[0]?.id || "",
    // b!.color!: the test matched b?.color, so b and its color are set
    color: /^#[0-9a-f]{6}$/i.test(b?.color || "") ? b!.color!.toLowerCase() : DEFAULT_COLOR,
    defaultAbility: str(b?.defaultAbility) || p?.defaultAbility || "strike", // only used by the HP fight
    stats: effectiveStats(b?.stats, p ?? {}),
    hat: str(b?.hat),
    pet: str(b?.pet),
    // as: Object.fromEntries types its keys as string; they are LOOK_FIELDS
    ...(Object.fromEntries(LOOK_FIELDS.map((f) => [f, str(b?.[f])])) as Record<LookField, string>),
  };
}
export const copy = (d: Loadout) => ({ ...d, stats: { ...d.stats } });
export const same = (a: Loadout | null, b: Loadout | null) =>
  Boolean(a && b) &&
  (["avatar", "color", "hat", "pet", ...LOOK_FIELDS] satisfies (keyof Loadout)[]).every((f) => a![f] === b![f]) && // a!, b!: Boolean(a && b) above
  STATS.every((k) => (a!.stats?.[k] || 0) === (b!.stats?.[k] || 0)); // a!, b!: Boolean(a && b) above
export const current = () => ({ ...copy(state.d), build: state.slot });
export const activeBuild = () => state.profile?.build || 0;
export const savedSlot = () => (state.builds[state.slot] ? loadoutOf(state.builds[state.slot]) : null);
export const dirty = () => Boolean(state.profile) && (state.slot !== activeBuild() || !same(state.d, savedSlot()));
// Edits that leaving the page would lose, in any build. Only looking at another saved build loses nothing.
const unsavedIn = (d: Loadout, slot: number) => !same(d, state.builds[slot] ? loadoutOf(state.builds[slot]) : null);
export const edited = () =>
  Boolean(state.profile) &&
  (unsavedIn(state.d, state.slot) || state.drafts.some((d, i) => d && i !== state.slot && unsavedIn(d, i)));
export const petById = (id: string) => state.shop?.pets.find((x) => x.id === id) || null;
export const entryOf = (id: string | undefined) => state.catalog.find((x) => x.id === id) || null;
// A viewer's approved sprite (server/sprites.ts) is only for them; state.catalog keeps everyone's for the ranks.
export const pickable = () => state.catalog.filter((e) => !e.owner || e.owner === state.session?.user?.id);
export const looks = (d = state.d) => Object.fromEntries(LOOK_FIELDS.map((f) => [f, d[f]]));
// "+2 power, +1 guard", or "+1 guard, crit, dodge and vitality" when 3+ stats share a number (as server/pets.ts).
export function boostText(b: Partial<Stats> | undefined) {
  const keys = STATS.filter((k) => b?.[k]);
  const first = keys[0];
  if (first && keys.length >= 3 && keys.every((k) => b![k] === b![first]))
    // b!: filter() kept only stats b has
    return "+" + b![first] + " " + keys.slice(0, -1).join(", ") + " and " + keys.at(-1); // b!: as above
  return keys.map((k) => "+" + b![k] + " " + k).join(", "); // b!: as above
}
// A pet's boost for this fighter: an owned legendary gives +1 to each stat it rolled, other pets their catalog boost.
export function petBoost(pet: ShopPet | null): Partial<Stats> | undefined {
  if (pet?.tier !== "legendary") return pet?.boost;
  const roll = state.owned.rolls?.[pet.id] || [];
  return Object.fromEntries(STATS.filter((k) => roll.includes(k)).map((k) => [k, 1]));
}
export const petTag = (pet: ShopPet) => {
  const unrolled = pet.tier === "legendary" && !state.owned.rolls?.[pet.id]?.length;
  const tier = pet.tier.charAt(0).toUpperCase() + pet.tier.slice(1);
  return tier + ", " + (unrolled ? "+1 to 4 random stats" : boostText(petBoost(pet)));
};
export const canShop = () => Boolean(state.session?.user && state.profile) && !state.off;
export const signedIn = () => Boolean(state.session?.user);
export const money = (n: number | null | undefined) => "$" + (n || 0);

// What the fighter owns: hats unlocked by wins count as owned, and "none" always is.
export function owns(kind: ItemKind, id: string) {
  if (!id) return true;
  if (kind === "hat") return rules().hats.some((x) => x.id === id && x.unlocked) || state.owned.hats.includes(id);
  if (kind === "pet") return state.owned.pets.includes(id);
  return (state.owned[kind] || []).includes(id);
}
export const itemLabel = (kind: ItemKind, id: string) =>
  kind === "hat"
    ? (rules().hats.find((x) => x.id === id)?.label || id) + " hat"
    : kind === "pet"
      ? petById(id)?.label || id
      : state.shop?.items?.[kind]?.find((x) => x.id === id)?.label || id;
// Worn items the fighter doesn't own yet (tried on): saving needs them bought first.
export function lockedWorn() {
  const out: [ItemKind, string][] = [];
  if (!owns("hat", state.d.hat)) out.push(["hat", state.d.hat]);
  if (!owns("pet", state.d.pet)) out.push(["pet", state.d.pet]);
  // as: Object.entries types its keys as string; they are the KINDS keys
  for (const [kind, k] of Object.entries(KINDS) as [KindKey, Kind][])
    if (!owns(kind, state.d[k.field])) out.push([kind, state.d[k.field]]);
  return out;
}
export const wornList = (locked: [ItemKind, string][]) => locked.map(([k, id]) => itemLabel(k, id)).join(", ");
