// Shop and Pets tabs: picker tiles that try items on, Buy buttons that confirm first, and the free legendary reroll.
import {
  api,
  errorText,
  h,
  $,
  button,
  setStatus,
  addSprite,
  addPet,
  addCosmeticSample,
  composeLook,
  CHANNEL,
} from "../ui.ts";
import { MAX_PET_SLOTS } from "../../server/pet-ids.ts";
import { acceptedUnreadable, parseAnswer, parseBought, parseShop } from "../parse.ts";
import type { Profile, ShopItem, ShopPet } from "../parse.ts";
import type { Look } from "../fighter3d.ts";
import {
  state,
  KINDS,
  REASONS,
  emptyOwned,
  copy,
  owns,
  itemLabel,
  canShop,
  signedIn,
  money,
  rules,
  petById,
  entryOf,
  petTag,
  boostText,
  petBoost,
  allPets,
  packBoost,
  petSlotCount,
  setPack,
  tryOnPack,
  vox,
  voxCanvas,
  peekOn,
} from "./state.ts";
import type { BuyKind, CatalogEntry, ItemKind, Kind, KindKey } from "./state.ts";
import { renderAll } from "../dashboard.ts";
import { renderNow, readyKeys } from "./shop-lazy.ts";
import type { ShopKey } from "./shop-lazy.ts";
import { renderSave, expired } from "./save.ts";
import { switchBuild, renderPreview, playWin } from "./fighter.ts";
import { renderPetSpots, selectedPetSpot, pickPetForSpot, clearPetSpotSelection } from "./pet-spots.ts";
import { PET_SPOT_LABELS, resolvePetSpots } from "../served/pet-spots.ts";

// The first click asks to confirm; after 6 s unconfirmed the button says `text` again.
function confirmFirst(btn: HTMLButtonElement, ask: string, text: string) {
  if (btn.dataset.confirm === "1") return false;
  btn.dataset.confirm = "1";
  btn.textContent = ask;
  setTimeout(() => {
    if (btn.isConnected && btn.dataset.confirm === "1") unconfirm(btn, text);
  }, 6000);
  return true;
}
function unconfirm(btn: HTMLButtonElement, text: string) {
  btn.dataset.confirm = "";
  btn.textContent = text;
}
function retry(btn: HTMLButtonElement, text: string) {
  btn.disabled = false;
  unconfirm(btn, text);
}
const REROLL = "Reroll stats (free, once)";
// A legendary pet's one free reroll: the server rolls 4 different stats.
async function reroll(pet: ShopPet, btn: HTMLButtonElement, out: Element) {
  if (confirmFirst(btn, "Confirm: reroll stats", REROLL)) return;
  btn.disabled = true;
  setStatus(out, "Rerolling…");
  const r = parseAnswer(
    await api("/api/shop/" + CHANNEL, { method: "POST", body: { kind: "reroll", id: pet.id } }),
    parseBought,
    "a reroll",
  );
  if (!r.ok) {
    retry(btn, REROLL);
    if (r.status === 401) expired();
    const why = r.status === 401 ? "your session expired. Sign in again." : REASONS[r.data?.error] || errorText(r);
    setStatus(out, "Not rerolled: " + why, "error");
    return;
  }
  state.owned = { ...emptyOwned(), ...(r.data.owned || state.owned) };
  renderAll();
  setStatus(out, "Rerolled " + pet.label + ": " + boostText(petBoost(pet)) + ".", "ok");
}
// A pet slot has no id of its own, so a second request would buy the next one: one at a time, whatever is redrawn.
let slotBuying = false;
export const buyButton = (
  kind: BuyKind,
  item: string,
  label: string,
  price: number,
  out: Element,
  text = "Buy for $" + price,
) => {
  // A pet or a pet slot takes duel dollars only; anything else spends style dollars (channel point rewards) first.
  const duelOnly = kind === "pet" || kind === "petslot",
    have = (state.profile?.dollars || 0) + (duelOnly ? 0 : state.profile?.styleDollars || 0),
    short = canShop() && have < price;
  // A bought item is worn right away; Save brings it on stream. A bought build slot opens as a copy of this build.
  const buy = async (btn: HTMLButtonElement) => {
    if (confirmFirst(btn, "Confirm: spend $" + price, text)) return;
    if (kind === "petslot") {
      if (slotBuying) return;
      slotBuying = true;
    }
    btn.disabled = true;
    setStatus(out, "Buying…");
    const r = parseAnswer(
      await api("/api/shop/" + CHANNEL, { method: "POST", body: { kind, id: item, price } }),
      parseBought,
      "a purchase",
    );
    // an unreadable answer may have spent the dollars: the slot stays off until a reload
    if (kind === "petslot" && !acceptedUnreadable(r)) {
      slotBuying = false;
      if (!r.ok) renderAll(); // the strip may have been redrawn with its button off
    }
    if (r.data?.error === "price_changed") {
      // A mod changed the price after this page loaded: show the new prices and let the viewer decide again.
      const shop = parseAnswer(await api("/api/shop/" + CHANNEL), parseShop, "the shop");
      if (shop.ok) state.shop = shop.data;
      renderAll();
      setStatus(out, "Not bought: the price changed to $" + r.data.price + ". Check it and buy again.", "error");
      return;
    }
    if (r.status === 401) {
      retry(btn, text);
      expired();
      setStatus(out, "Not bought: your session expired. Sign in again to buy.", "error");
      return;
    }
    if (acceptedUnreadable(r)) {
      // The dollars may be spent already, so the button stays off: a second click could buy it twice.
      setStatus(
        out,
        "Your purchase may have gone through, but this page couldn't read the answer. Reload the page to check.",
        "error",
      );
      return;
    }
    if (!r.ok) {
      retry(btn, text);
      const why =
        duelOnly && r.data?.error === "not_enough"
          ? "you don't have enough duel dollars."
          : REASONS[r.data?.error] || errorText(r);
      setStatus(out, "Not bought: " + why, "error");
      return;
    }
    // as Profile: only a fighter with a profile can buy (canShop), so the spread copies one
    state.profile = {
      ...state.profile,
      dollars: r.data.dollars,
      styleDollars: r.data.styleDollars ?? state.profile?.styleDollars,
    } as Profile;
    state.owned = { ...emptyOwned(), ...(r.data.owned || state.owned) };
    // Whether a bought pet went into the pack: kept in place if tried on, else appended, else the lead swap at 1 slot.
    let worn = true;
    if (kind === "slot") switchBuild(state.owned.slots - 1, copy(state.d));
    else if (kind === "petslot") {
      // The slot is kept for good; the purchase wears nothing (the strip shows the new open place).
    } else if (kind === "pet") {
      const pack = allPets(state.d),
        slots = petSlotCount();
      if (!pack.includes(item)) {
        if (pack.length < slots) setPack([...pack, item]);
        else if (slots === 1) setPack([item]);
        else worn = false; // a full pack keeps its pets: say so instead of dropping one
      }
    } else if (kind === "hat") state.d.hat = item;
    else state.d[KINDS[kind].field] = item;
    renderAll();
    setStatus(
      out,
      kind === "slot"
        ? `Bought build ${state.owned.slots} for $${price}. ` +
            "It starts as a copy; change it and save to put it on stream."
        : kind === "petslot"
          ? // petSlots is 2 right after the 2nd slot's purchase and 3 after the 3rd's
            `Unlocked your ${state.owned.petSlots === 2 ? "2nd" : "3rd"} pet slot for $${price}. ` +
            "Pick another pet below to bring it."
          : kind === "pet" && !worn
            ? `Bought ${label} for $${price}. Remove a pet above to make room, then save.`
            : `Bought ${label} for $${price}. Save your fighter to bring it on stream.`,
      "ok",
    );
  };
  // Out of reach: say how far, so the affordable items are the only gold buttons
  return h(
    "button",
    {
      type: "button",
      class: "btn btn-small buy" + (short ? " short" : ""),
      disabled: !canShop() || short || (kind === "petslot" && slotBuying),
      title: short
        ? `Costs $${price}; you have $${have}` + (duelOnly && state.profile?.styleDollars ? " duel dollars" : "")
        : null,
      "aria-label": "Buy " + label + " for $" + price + (short ? ", you need $" + (price - have) + " more" : ""),
      // as: the handler sits on this button
      onclick: (e: MouseEvent) => buy(e.currentTarget as HTMLButtonElement),
    },
    short
      ? (kind === "slot" ? "Build " + label.split(" ").pop() + ": need $" : "Need $") + (price - have) + " more"
      : text,
  );
};
// One picker tile: a radio (name = kind) with its picture and words, plus a Buy button while it isn't owned.
// Anything can be picked to try it on in the preview; Save asks for the unowned ones to be bought first. A loot-only
// or boss-only item can't be bought, so it can't be picked until a loot drop or a beaten boss gives it.
function tile({
  kind,
  id,
  label,
  visual,
  tag,
  tier,
  price,
  buyLabel,
  out,
  onPick,
  loot,
  boss,
}: {
  kind: ItemKind;
  id: string;
  label: string;
  visual: Node | null;
  tag?: string | null;
  tier?: string | undefined;
  price?: number | null | undefined; // null: not for sale (server/cosmetics.ts cosmeticPrice)
  loot?: boolean | undefined; // only a loot drop gives it: never sold, and can't be tried on until won
  boss?: boolean | undefined; // only a beaten boss's top hitter gets it: never sold, and can't be tried on until won
  buyLabel?: string;
  out: Element;
  onPick: (id: string) => void;
}) {
  const inputId = kind + "-" + (id || "none"),
    have = owns(kind, id);
  const input = h("input", { type: "radio", name: kind, id: inputId, value: id });
  input.disabled = Boolean((loot || boss) && !have);
  input.addEventListener("change", () => {
    onPick(id);
    const how = canShop()
      ? "Buy it to wear it on stream."
      : signedIn()
        ? "Save your fighter, then buy it to wear it."
        : "Sign in to buy it.";
    setStatus(out, owns(kind, id) ? "" : `Trying on ${itemLabel(kind, id)} in the preview. ${how}`);
    renderPreview();
    renderSave();
  });
  // as number: a free item has no price, and undefined > 0 is false
  const forSale = !have && !boss && (price as number) > 0;
  // Signed out, nothing can be bought yet, so the price is a quiet line instead of a row of disabled Buy buttons.
  const quiet = forSale && !signedIn(),
    shown = quiet ? h("b", { class: "price" }, (tag && kind === "hat" ? "or " : "") + money(price)) : "",
    lockedTag = !have ? (boss ? "Won from a boss" : loot ? "Loot drop only" : null) : null,
    note = tag || quiet || lockedTag ? [tag, lockedTag, shown].filter(Boolean) : null;
  const option = h(
    "div",
    { class: "char-option" + (have ? "" : " locked") + (tier ? " tier-" + tier : "") },
    input,
    h(
      "label",
      { for: inputId },
      visual,
      h("span", {}, label),
      note
        ? h("span", { class: "tag" }, ...note)
        : id && have
          ? h("span", { class: "tag" }, signedIn() && (loot || boss || (price as number) > 0) ? "Owned" : "Free") // as: undefined > 0 is false
          : null,
    ),
    // as number: forSale checked the price is above 0
    forSale && !quiet ? buyButton(kind, id, buyLabel || label, price as number, out) : null,
  );
  if (kind === "hat" || kind === "pet") peekOn(option, kind, id);
  else if (KINDS[kind].look === "char" || KINDS[kind].look === "pet") peekOn(option, KINDS[kind].field, id);
  return option;
}
export const checkPicked = (box: Element, value: string) => {
  const r = box.querySelector<HTMLInputElement>("input[value='" + CSS.escape(value) + "']");
  if (r) r.checked = true;
  else for (const x of box.querySelectorAll("input")) x.checked = false;
};

// Thumbnails of the picked character wearing an item; they follow the character as it changes.
export const lookSprites: ReturnType<typeof addSprite>[] & { entry?: CatalogEntry | null } = [];
export const lookVox: [HTMLCanvasElement, () => Look | null][] = [];
const spriteCanvas = () => h("canvas", { class: "sprite", width: 48, height: 48, "aria-hidden": "true" });
// a pet on its own, as voxels, beside its flat sprite
const petThumb = (pet: ShopPet, color: string) => {
  const canvas = spriteCanvas(),
    v = voxCanvas();
  addPet(canvas, pet, { color });
  vox(v, () => {
    const l = composeLook(entryOf(state.d.avatar), { pet, looks: { petColor: color } });
    // as Look: voxThumb draws only key, body and frameH, so the pet picture needs no pet of its own
    return l?.pet ? ({ key: "pet:" + l.key, body: l.pet, frameH: l.petH } as Look) : null;
  });
  return h("span", { class: "thumb" }, v, canvas);
};
const charThumb = (opts: { hat?: string; looks?: Record<string, string> }) => {
  const canvas = spriteCanvas(),
    v = voxCanvas();
  lookSprites.push(addSprite(canvas, entryOf(state.d.avatar), { active: () => false, ...opts }));
  const make = () => composeLook(entryOf(state.d.avatar), opts);
  lookVox.push([v, make]);
  vox(v, make);
  return h("span", { class: "thumb" }, v, canvas);
};
const loadingNote = (box: Element, loading: string, failed: string) =>
  box.replaceChildren(h("p", { class: "muted small" }, state.loading ? loading : failed));

// A container inside [hidden] is not drawn until its panel or section shows.
const shown = (el: Element | null) => el !== null && el.closest("[hidden]") === null;

// Draw the shop containers a rebuild skipped while their panel or section was hidden.
export function renderVisibleShop() {
  const boxOf = (key: ShopKey) =>
    key === "hats" ? $("#hats") : key === "pets" ? $("#pet-list") : $("#items-" + key.slice(5));
  for (const key of readyKeys((k) => shown(boxOf(k)))) {
    if (key === "hats") renderHats();
    else if (key === "pets") renderPets();
    else renderItems(key.slice(5) as KindKey); // as: item keys are built as "item:" + a KindKey
  }
}

export function renderHats() {
  const box = $<HTMLDivElement>("#hats");
  if (!renderNow("hats", shown(box))) return;
  const r = rules(),
    out = $<HTMLParagraphElement>("#hat-status");
  box.replaceChildren(
    ...r.hats.map((hat) =>
      tile({
        kind: "hat",
        id: hat.id,
        label: hat.label,
        visual: charThumb({ hat: hat.id }),
        price: (state.shop?.hatPricePerWin || 0) * hat.wins,
        buyLabel: hat.label + " hat",
        out,
        tag: owns("hat", hat.id) ? null : "Free at " + hat.wins + (hat.wins === 1 ? " win" : " wins"),
        onPick: (id) => {
          state.d.hat = id;
        },
      }),
    ),
  );
  checkPicked(box, state.d.hat);
  const locked = r.hats.filter((x) => !owns("hat", x.id)).length;
  $("#hat-note").textContent = locked
    ? "(" + locked + (state.shop?.hatPricePerWin ? " unlock with wins or dollars)" : " unlock with wins)")
    : "";
}

export function renderItems(kind: KindKey) {
  const box = $<HTMLDivElement>("#items-" + kind);
  if (!renderNow(("item:" + kind) as ShopKey, shown(box))) return; // as: item keys are "item:" + a KindKey
  const k: Kind = KINDS[kind],
    out = $<HTMLParagraphElement>("#status-" + kind),
    list = state.shop?.items?.[kind];
  if (!list) return loadingNote(box, "Loading the shop…", "The shop couldn't load. Reload to try again.");
  const pet = petById(state.d.pet) || state.shop!.pets[0]; // state.shop!: list came from it
  const visual = (id: string) => {
    if (k.look === "char") return charThumb({ looks: { [k.field]: id } });
    if (k.look === "pet") return pet ? petThumb(pet, id) : spriteCanvas();
    if (k.look !== "sample") return null;
    const c = h("canvas", { class: "sprite sample", width: 64, height: 48, "aria-hidden": "true" });
    if (id) addCosmeticSample(c, kind, id);
    return c;
  };
  const text = (item: ShopItem) => (kind === "taunt" ? "“" + item.label + "”" : item.label);
  const onPick = (id: string) => {
    state.d[k.field] = id;
    if (kind === "petcolor") renderPets();
    if ((kind === "effect" || kind === "taunt") && id) playWin();
  };
  box.replaceChildren(
    tile({ kind, id: "", label: k.none, visual: visual(""), out, onPick }),
    ...list.map((item) =>
      tile({
        kind,
        id: item.id,
        label: text(item),
        visual: visual(item.id),
        price: item.price,
        loot: item.loot,
        boss: item.boss,
        buyLabel: item.label + (kind === "accessory" || kind === "trail" || kind === "effect" ? "" : " " + k.noun),
        out,
        onPick,
      }),
    ),
  );
  if (kind === "title")
    box.querySelectorAll(".char-option label > span:first-of-type").forEach((s) => s.classList.add("title-text"));
  checkPicked(box, state.d[k.field]);
  const have = state.owned[kind].length;
  $("#note-" + kind).textContent = list[0]?.price
    ? `(${money(list[0].price)} each${canShop() ? `, you own ${have}` : ""})`
    : "";
}

// Pets: the 3-slot strip (filled, open, locked-with-price), the total boost line, and the multi-select grid.
// A pet adds its boost on top of the upgrade limit; extra pets stack, and slots 2 and 3 cost duel dollars.
export function renderPets() {
  const box = $<HTMLDivElement>("#pet-list");
  if (!renderNow("pets", shown(box))) return;
  const slots = $<HTMLDivElement>("#pet-slots"),
    out = $<HTMLParagraphElement>("#pet-status");
  if (!state.shop) {
    slots.replaceChildren();
    $("#pet-total").textContent = "";
    renderPetSpots();
    return loadingNote(box, "Loading pets…", "Pets couldn't load. Reload to try again.");
  }
  const open = petSlotCount(),
    pack = allPets(state.d);
  // A pack change redraws the strip, badges, boosts, preview and Wearing list; keyboard place comes back after it.
  // `focus`: where the keyboard goes when the button used is redrawn as another pet's or gone.
  const bring = (next: string[], msg = "", tone = "", focus = "") => {
    const active = document.activeElement;
    const keep =
      active instanceof HTMLElement && active.id && (slots.contains(active) || box.contains(active)) ? active.id : "";
    clearPetSpotSelection();
    setPack(next);
    renderAll();
    if (focus) (document.getElementById(focus) ?? box.querySelector<HTMLElement>("input"))?.focus();
    else if (keep) document.getElementById(keep)?.focus();
    setStatus(out, msg, tone);
  };
  // The shop list prices the 2nd and 3rd slots (prices[0], prices[1]); the channel defaults cover a missing list.
  const slotPrice = (n: number): number | null => {
    const fromShop = state.shop?.petSlots?.prices?.[n - 2];
    if (fromShop !== undefined) return fromShop; // null: not for sale on this channel
    return n === 2 ? 100 : 250;
  };
  const slotCard = (n: number) => {
    const role = n === 1 ? "Lead" : n === 2 ? "2nd pet" : "3rd pet";
    if (n > open) {
      const next = n === open + 1,
        price = slotPrice(n);
      return h(
        "div",
        { class: "pet-slot is-locked" + (next ? " is-next" : "") },
        h("span", { class: "pet-slot-role" }, role),
        h("span", { class: "pet-slot-lock", "aria-hidden": "true" }),
        price ? h("strong", { class: "pet-slot-price num" }, money(price)) : null,
        // Only the next slot is buyable (pets buy in order); Buy confirms first like other purchases.
        next && canShop() && price
          ? buyButton("petslot", "", (n === 2 ? "2nd" : "3rd") + " pet slot", price, out, "Unlock for " + money(price))
          : next
            ? h("span", { class: "muted small pet-slot-meta" }, "Duel dollars only")
            : h("span", { class: "muted small pet-slot-meta" }, "Unlock 2nd slot first"),
      );
    }
    const id = pack[n - 1];
    if (!id)
      return h(
        "div",
        { class: "pet-slot" },
        h("span", { class: "pet-slot-role" }, role),
        h("span", { class: "thumb empty-slot", "aria-hidden": "true" }),
        h("strong", { class: "pet-slot-name" }, "Empty"),
        h("span", { class: "muted small pet-slot-meta" }, n === 1 ? "Pick a pet below" : "Open slot"),
      );
    const pet = petById(id),
      unowned = !owns("pet", id),
      boost = pet ? boostText(petBoost(pet)) : "",
      spot = resolvePetSpots(pack.length, state.d.petSpots)[n - 1],
      picked = selectedPetSpot() === n - 1;
    return h(
      "div",
      { class: "pet-slot" + (n === 1 ? " is-lead" : "") + (picked ? " is-picked" : "") },
      h("span", { class: "pet-slot-role" }, role),
      // the pet body picks the pet in the spot chooser; Make lead / Remove below keep each pet's own spot
      h(
        "button",
        {
          type: "button",
          class: "pet-slot-pick",
          id: "pet-pick-" + n,
          "aria-pressed": String(picked),
          onclick: () => pickPetForSpot(n - 1),
        },
        pet ? petThumb(pet, state.d.petColor) : h("span", { class: "thumb empty-slot", "aria-hidden": "true" }),
        // A pet id the shop list no longer has (a removed upload before this save round trip) shows its id alone.
        h("strong", { class: "pet-slot-name" }, pet ? pet.label : id),
        spot ? h("span", { class: "badge pet-slot-spot" }, PET_SPOT_LABELS[spot]) : null,
        h(
          "span",
          { class: "muted small pet-slot-meta" },
          unowned && pet?.price
            ? "Try-on · " + money(pet.price)
            : boost || (pet ? petTag(pet) : "Waiting for its stats"),
        ),
      ),
      h(
        "div",
        { class: "pet-slot-actions" },
        n > 1 ? button("Make lead", () => bring([id, ...pack.filter((x) => x !== id)], "", "", "pet-pick-1")) : null,
        // the pets behind it shift forward to close the gap; the keyboard goes to the pet now nearest that place
        button("Remove", () =>
          bring(
            pack.filter((x) => x !== id),
            "",
            "",
            "pet-pick-" + Math.max(1, Math.min(n, pack.length - 1)),
          ),
        ),
      ),
    );
  };
  slots.replaceChildren(...Array.from({ length: MAX_PET_SLOTS }, (_, i) => slotCard(i + 1)));
  const sum = boostText(packBoost(pack)),
    unrolled = pack.some((id) => {
      const p = petById(id);
      return p && !owns("pet", p.id) && p.tier === "legendary" && !state.owned.rolls[p.id]?.length;
    });
  const boostLine = [sum, unrolled ? "+1 to 4 random stats" : ""].filter(Boolean).join(", ");
  $("#pet-total").textContent = pack.length
    ? "Total pet boost: " + (boostLine || "no stats yet")
    : canShop()
      ? "No pets brought yet. Tap an owned pet below."
      : "Sign in and save to buy pets and extra slots.";
  // A checkbox per pet (several may be brought), not a radio: Space toggles it into the pack.
  const petTile = (pet: ShopPet) => {
    const have = owns("pet", pet.id),
      at = pack.indexOf(pet.id),
      inputId = "pet-" + pet.id,
      price = pet.price ?? 0,
      forSale = !have && price > 0,
      quiet = forSale && !signedIn(),
      input = h("input", { type: "checkbox", name: "pets", id: inputId, value: pet.id });
    input.checked = at >= 0;
    input.addEventListener("change", () => {
      if (at >= 0) return bring(pack.filter((x) => x !== pet.id)); // brought: take it out, later pets shift forward
      if (have) {
        if (open === 1) return bring([pet.id]); // one slot: tapping swaps the lead, as easy as before
        if (pack.length < open) return bring([...pack, pet.id]); // a free slot: append it
        input.checked = false; // every slot is full: say so and undo the tick
        const third = slotPrice(3);
        return setStatus(
          out,
          open === 2
            ? "All 2 pet slots are full. Tap a brought pet to remove it, or unlock the 3rd slot for " +
                money(third || 250) +
                "."
            : "All 3 pet slots are full. Tap a brought pet to remove it first.",
          "warning",
        );
      }
      const how = canShop()
        ? "Buy it to bring it on stream."
        : signedIn()
          ? "Save your fighter, then buy it to bring it on stream."
          : "Sign in to buy it.";
      return bring(tryOnPack(pack, open, pet.id), "Trying on " + pet.label + " in the preview. " + how);
    });
    const option = h(
      "div",
      { class: "char-option" + (have ? "" : " locked") + (pet.tier ? " tier-" + pet.tier : "") },
      input,
      h(
        "label",
        { for: inputId },
        at >= 0
          ? h(
              "span",
              { class: "pet-place-badge" + (at === 0 ? " is-lead" : "") },
              at === 0 ? "Lead" : at === 1 ? "2nd" : "3rd",
            )
          : null,
        petThumb(pet, state.d.petColor),
        h("span", {}, pet.label),
        h("span", { class: "tag" }, petTag(pet), quiet ? h("b", { class: "price" }, money(price)) : null),
      ),
      // forSale: the price came through as a number above 0
      forSale && !quiet ? buyButton("pet", pet.id, pet.label, price, out) : null,
    );
    // An owned legendary keeps its free reroll button until it's used, in any slot.
    if (pet.tier === "legendary" && canShop() && have && !state.owned.rerolled.includes(pet.id))
      option.append(
        h(
          "button",
          {
            type: "button",
            class: "btn btn-small reroll",
            "aria-label": "Reroll " + pet.label + "'s stats, free, once",
            // as: the handler sits on this button
            onclick: (e: MouseEvent) => reroll(pet, e.currentTarget as HTMLButtonElement, out),
          },
          REROLL,
        ),
      );
    peekOn(option, "pet", pet.id);
    return option;
  };
  box.replaceChildren(...state.shop.pets.map(petTile));
  // p: canShop() needs a profile; signed out or without one the note stays quiet, as before.
  const p = state.profile;
  $("#pet-note").textContent =
    canShop() && p
      ? `(${state.owned.pets.length} owned, ${open} of ${MAX_PET_SLOTS} slots, ${money(p.dollars)} duel dollars)`
      : "";
  $("#petcolor-help").textContent =
    pack.length >= 2
      ? "Tints all your pets on stream."
      : pack.length === 1
        ? "Tints your pet on stream."
        : "Tints your pets on stream. The samples show a " +
          (state.shop.pets[0]?.label || "pet") +
          " until you pick one.";
  renderPetSpots();
}
