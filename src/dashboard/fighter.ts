// Fighter tab: builds, upgrades, the character grid and colors, plus the on-stream preview and what it wears.
import { h, $, button } from "../ui.ts";
import {
  bonusHp,
  counterChance,
  emptyStats,
  levelCost,
  presetReady,
  presetStats,
  spentOn,
  statValue,
  PRESETS,
} from "../../server/upgrades.ts";
import type { Stat } from "../../server/upgrades.ts";
import { chatPanel } from "../chat-panel.ts";
import { chatLineFor, parseChatLine } from "./chat-line.ts";
import { initRail, renderRail } from "./rail.ts";
import {
  state,
  stage,
  render3d,
  vox,
  thumb,
  peekOn,
  rules,
  loadoutOf,
  copy,
  activeBuild,
  canShop,
  entryOf,
  petById,
  pickable,
  signedIn,
  form,
  packBoost,
  allPets,
  looks,
  owns,
  itemLabel,
  money,
} from "./state.ts";
import type { CatalogEntry, ItemKind, Loadout } from "./state.ts";
import { buyButton, lookSprites, lookVox } from "./shop.ts";
import { renderAll } from "../dashboard.ts";
import { renderSave } from "./save.ts";
import { FIRST, charGroups, firstTiles, groupsOf, matchesChar } from "./char-grid.ts";
import { clearPetSpotSelection } from "./pet-spots.ts";
import { PET_SPOT_LABELS, resolvePetSpots } from "../served/pet-spots.ts";

const colorInput = $<HTMLInputElement>("#color"),
  playBtn = $<HTMLButtonElement>("#play-win"),
  chatForm = $<HTMLFormElement>("#chat-form"),
  chatLine = $<HTMLInputElement>("#chat-line");
// Builds: one free slot, more for dollars. Each keeps its own loadout; saving one puts it on stream.
export function switchBuild(slot: number, start: Loadout | null = null) {
  clearPetSpotSelection();
  state.drafts[state.slot] = copy(state.d);
  state.slot = slot;
  state.d = state.drafts[slot] || start || (state.builds[slot] ? loadoutOf(state.builds[slot]) : copy(state.d));
  if (start) state.drafts[slot] = state.d;
}
export function renderBuilds() {
  const box = $<HTMLFieldSetElement>("#builds"),
    slots = state.owned.slots,
    max = state.shop?.slots?.max || 5;
  box.hidden = !canShop();
  if (box.hidden) return;
  const price = slots < max ? state.shop?.slots?.prices?.[slots - 1] : null,
    n = slots + 1,
    status = $<HTMLParagraphElement>("#status-slot");
  $<HTMLDivElement>("#build-list").replaceChildren(
    ...Array.from({ length: slots }, (_, i) => {
      const b = state.builds[i],
        // the pack that build would bring: the open draft, the saved build, or the build being edited now
        src = i === state.slot ? state.d : (state.drafts[i] ?? (b ? loadoutOf(b) : null)),
        pets = src ? allPets(src) : [];
      return h(
        "button",
        {
          type: "button",
          class: "build",
          "aria-pressed": String(i === state.slot),
          onclick: () => {
            if (i === state.slot) return;
            switchBuild(i);
            renderAll();
          },
        },
        h("strong", {}, "Build " + (i + 1)),
        h(
          "span",
          { class: "muted small" },
          i === activeBuild() ? "On stream" : b ? entryOf(b.avatar)?.label || b.avatar : "Not saved yet",
        ),
        pets.length
          ? h("span", { class: "build-pets muted small" }, pets.map((id) => itemLabel("pet", id)).join(", "))
          : null,
      );
    }),
    ...(price ? [buyButton("slot", "", `build slot ${n}`, price, status, `Add build ${n} for $${price}`)] : []),
  );
  $("#build-note").textContent = "(" + slots + " of " + max + ")";
}

// A stat's effect at a level as a percentage, to one decimal above level 8 where the steps shrink.
const pct = (k: Stat, n: number) => Math.round(statValue(k, n) * 1000) / 10 + "%";
const STAT_TEXT = {
  power: { label: "Power", effect: (n: number) => "+" + pct("power", n) + " damage dealt" },
  guard: { label: "Guard", effect: (n: number) => "−" + pct("guard", n) + " damage taken" },
  luck: { label: "Luck", effect: (n: number) => pct("luck", n) + " of misses still hit" },
  crit: { label: "Crit", effect: (n: number) => pct("crit", n) + " of hits become crits" },
  dodge: { label: "Dodge", effect: (n: number) => pct("dodge", n) + " of hits on you miss" },
  counter: {
    label: "Counter",
    effect: (n: number) =>
      `+${pct("counter", n)} counter damage, ${Math.round(counterChance(n) * 1000) / 10}% of foe misses countered`,
  },
  vitality: { label: "Vitality", effect: (n: number) => "+" + bonusHp(n) + " max HP in duels" },
};
const points = (n: number) => n + (n === 1 ? " point" : " points");
export function renderUpgrades() {
  const r = rules(),
    canEdit = canShop();
  const left = r.points - spentOn(state.d.stats);
  $("#points-note").textContent = canEdit ? "(" + left + " of " + r.points + " points free)" : "";
  const parts = [
    r.fromWins + " from wins",
    r.fromCheckins ? r.fromCheckins + " from check-ins" : "",
    r.fromLosses ? r.fromLosses + " from losses" : "",
  ].filter(Boolean);
  const from = parts.length > 1 ? " You have " + parts.slice(0, -1).join(", ") + " and " + parts.at(-1) + "." : "";
  $("#upgrades-help").textContent = canEdit
    ? `Each win, each stream check-in (!daily in chat) and every ${r.lossesPerPoint} losses give a point. ` +
      `Levels 1 to 8 cost 1 point each, and the cost doubles every 8 levels after that. Levels above ${r.maxLevel} ` +
      `don't count on this channel.${from} Move points between stats whenever you're not in a duel.`
    : `Save your fighter, then each win, each stream check-in (!daily in chat) and every ${r.lossesPerPoint} ` +
      "losses give an upgrade point.";
  const shown = canEdit ? state.d.stats : emptyStats();
  // The pet bonus is the summed boost of every pet the pack brings (up to 3).
  const bring = allPets(state.d),
    petBonus = packBoost(bring),
    petWord = bring.length >= 2 ? "pets" : "pet";
  const link = $<HTMLAnchorElement>("#points-link");
  link.hidden = !canEdit || left <= 0;
  link.textContent = left + (left === 1 ? " upgrade point" : " upgrade points") + " to spend";
  const restat = (stats: typeof shown) => {
    state.d.stats = stats;
    renderUpgrades();
    renderSave();
  };
  $<HTMLDivElement>("#upgrade-list").replaceChildren(
    ...r.stats.map((k) => {
      const t = STAT_TEXT[k],
        n = shown[k],
        counted = Math.min(n, r.maxLevel),
        extra = petBonus[k] || 0,
        total = counted + extra,
        cost = levelCost(n + 1),
        atCap = n >= r.maxLevel;
      const step = (d: number) => () => restat({ ...state.d.stats, [k]: state.d.stats[k] + d });
      // The plain effect of everything the fighter has in this stat, its pets' summed bonus included.
      const effect = total
        ? t.effect(total) + (extra ? ` (${extra} from your ${petWord})` : "")
        : t.effect(1) + " per level";
      // Why "+" is off, or what it costs, in quiet text next to the stat.
      const next = !canEdit
        ? ""
        : atCap
          ? n > r.maxLevel
            ? "Levels above " + r.maxLevel + " don't count here"
            : "Highest level on this channel"
          : "Next level costs " + points(cost);
      return h(
        "div",
        { class: "upgrade" },
        h(
          "div",
          { class: "upgrade-name" },
          h("strong", {}, t.label),
          h("span", { class: "muted small" }, effect),
          next ? h("span", { class: "muted small" }, next) : null,
          // one cell per level up to the channel's cap, the pet's bonus in a lighter tone after them
          h(
            "span",
            { class: "meter", "aria-hidden": "true" },
            ...Array.from({ length: Math.min(Math.max(r.maxLevel, total), 24) }, (_, i) =>
              h("i", { class: i < counted ? "on" : i < total ? "pet" : "" }),
            ),
          ),
        ),
        button("−", step(-1), {
          "aria-label": "Take a level out of " + t.label + ", refunds " + points(levelCost(n)),
          disabled: !canEdit || n <= 0,
        }),
        h(
          "span",
          { class: "upgrade-value num", title: extra ? "+" + extra + " from your " + petWord : null },
          n + " / " + r.maxLevel + (extra ? " +" + extra : ""),
        ),
        button("+", step(1), {
          "aria-label": "Put a level into " + t.label + " for " + points(cost),
          disabled: !canEdit || cost > left || atCap,
        }),
      );
    }),
  );
  // Suggested builds: each spreads all the points by its weights; the viewer still presses Save profile.
  const presets = $<HTMLDivElement>("#upgrade-presets");
  presets.hidden = !canEdit;
  presets.replaceChildren(
    ...PRESETS.filter(presetReady).map((preset) =>
      button(preset.label, () => restat(presetStats(preset, r.points, r.maxLevel))),
    ),
  );
}

// Characters: search by name, filter by group; unfiltered, the list starts with 12 (plus the picked one).
// The rest are built on "Show all", a group change or the first search, in short slices so a big list never freezes.
const SLICE_MS = 8;
const grid = $<HTMLDivElement>("#characters"),
  more = $<HTMLButtonElement>("#more-chars");
let charList: CatalogEntry[] = [],
  charTiles: (HTMLElement | null)[] = [],
  charIndex: number[] = [],
  charKey = "",
  charToken = 0,
  charAllBuilt = false,
  charAllRequested = false,
  charTimer: ReturnType<typeof setTimeout> | null = null;
// The grid's radios and the chat both pick through here.
export function pickCharacter(id: string) {
  state.d.avatar = id;
  let radio = document.getElementById("char-" + id);
  if (!(radio instanceof HTMLInputElement)) {
    const i = charList.findIndex((e) => e.id === id);
    if (i >= 0) {
      addCharTile(i);
      radio = document.getElementById("char-" + id);
    }
  }
  if (radio instanceof HTMLInputElement) radio.checked = true;
  renderPreview();
  renderSave();
}
initRail(pickCharacter);
// A build switch can change the picked character without re-rendering the grid; make sure its tile exists.
export function syncPickedCharacter() {
  const id = state.d?.avatar;
  if (!id || !charList.length) return;
  const i = charList.findIndex((e) => e.id === id);
  if (i >= 0 && !charTiles[i]) addCharTile(i);
}
export function renderCharacters() {
  const list = pickable(),
    key = list.map((e) => [e.id, e.label || "", e.url, e.custom ? 1 : 0, e.owner || ""].join("\0")).join("\n");
  // The early static catalog and the channel catalog usually hold the same fighters; keep the tiles instead of
  // rebuilding them (and detaching one the viewer may already be pointing at).
  if (key && key === charKey && grid.querySelector(".char-option")) {
    filterCharacters();
    renderRail();
    if (Boolean(state.filter.q.trim()) || state.filter.group !== "all" || more.getAttribute("aria-expanded") === "true")
      requestAllChars();
    return;
  }
  charKey = key;
  charToken++;
  if (charTimer !== null) {
    clearTimeout(charTimer);
    charTimer = null;
  }
  charList = list;
  charTiles = [];
  charIndex = [];
  charAllBuilt = false;
  charAllRequested = false;
  if (!list.length)
    return grid.replaceChildren(
      h("p", { class: "muted small" }, "No characters are available right now. Reload to try again."),
    );
  $("#char-count").textContent = "(" + list.length + " available)";
  const groups = charGroups(list);
  $<HTMLDivElement>("#char-groups").replaceChildren(
    ...groups.map((g) =>
      button(
        g.label,
        () => {
          const changed = state.filter.group !== g.id;
          state.filter.group = g.id;
          if (changed) requestAllChars();
          filterCharacters();
        },
        { "data-group": g.id, "aria-pressed": String(g.id === state.filter.group) },
      ),
    ),
  );
  grid.replaceChildren();
  const initial = new Set(firstTiles(list, state.d?.avatar).map((e) => e.id));
  list.forEach((entry, i) => {
    if (initial.has(entry.id)) addCharTile(i);
  });
  filterCharacters();
  renderRail();
  if (Boolean(state.filter.q.trim()) || state.filter.group !== "all" || more.getAttribute("aria-expanded") === "true")
    requestAllChars();
}
function charTile(entry: CatalogEntry, i: number) {
  const id = "char-" + entry.id;
  const input = h("input", { type: "radio", name: "character", id, value: entry.id });
  input.addEventListener("change", () => pickCharacter(entry.id));
  let hover = false;
  const option = h(
    "div",
    {
      class: "char-option",
      "data-groups": groupsOf(entry).join(" "),
      "data-name": (entry.label || entry.id).toLowerCase() + " " + entry.id,
      onpointerenter: () => (hover = true),
      onpointerleave: () => (hover = false),
    },
    input,
    h(
      "label",
      { for: id },
      thumb(entry, 64, {
        anim: "walk",
        active: () => hover || input.checked || document.activeElement === input,
        lazy: i >= FIRST, // the first tiles always show, so they don't wait for the observer
      }),
      h("span", {}, entry.label || entry.id),
      entry.owner || entry.custom
        ? h("span", { class: "tag" }, entry.owner ? "Your sprite" : "Channel original")
        : null,
    ),
  );
  option.hidden = !matchesChar(entry, state.filter.q, state.filter.group);
  peekOn(option, "avatar", entry.id);
  return option;
}
function addCharTile(i: number) {
  const entry = charList[i];
  if (!entry || charTiles[i]) return;
  const option = charTile(entry, i);
  // Keep tiles in catalog order so the collapsed :nth-child rule and arrow keys act as before.
  let lo = 0,
    hi = charIndex.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const at = charIndex[mid];
    if (at !== undefined && at <= i) lo = mid + 1;
    else hi = mid;
  }
  const nextIndex = charIndex[lo],
    nextEl = nextIndex === undefined ? null : (charTiles[nextIndex] ?? null);
  grid.insertBefore(option, nextEl);
  charTiles[i] = option;
  charIndex.splice(lo, 0, i);
}
function requestAllChars() {
  if (charAllBuilt || charAllRequested) return;
  charAllRequested = true;
  buildCharSlice(charToken);
}
function buildCharSlice(token: number) {
  if (token !== charToken) return;
  const start = performance.now(),
    q = state.filter.q,
    g = state.filter.group,
    filtered = Boolean(q.trim()) || g !== "all";
  // While filtered, build the matches first so search and group results appear on this step.
  if (filtered) {
    for (let i = 0; i < charList.length; i++) {
      const entry = charList[i];
      if (!entry || charTiles[i] || !matchesChar(entry, q, g)) continue;
      addCharTile(i);
      if (performance.now() - start >= SLICE_MS) return scheduleCharSlice(token);
    }
  }
  for (let i = 0; i < charList.length; i++) {
    if (!charList[i] || charTiles[i]) continue;
    addCharTile(i);
    if (performance.now() - start >= SLICE_MS) return scheduleCharSlice(token);
  }
  charAllBuilt = true;
  charAllRequested = false;
}
function scheduleCharSlice(token: number) {
  charTimer = setTimeout(() => {
    charTimer = null;
    buildCharSlice(token);
  }, 0);
}
function filterCharacters() {
  const q = state.filter.q,
    g = state.filter.group,
    filtered = Boolean(q.trim()) || g !== "all";
  let shown = 0;
  for (let i = 0; i < charList.length; i++) {
    const entry = charList[i];
    if (!entry) continue;
    const match = matchesChar(entry, q, g);
    if (match) shown++;
    const tile = charTiles[i];
    if (tile) tile.hidden = !match;
  }
  // as: the group row holds only buttons
  for (const b of $("#char-groups").children as HTMLCollectionOf<HTMLButtonElement>)
    b.setAttribute("aria-pressed", String(b.dataset.group === g));
  $("#char-empty").hidden = shown > 0;
  more.hidden = filtered || charList.length <= FIRST;
  if (filtered) grid.classList.remove("collapsed");
  else showAllChars(more.getAttribute("aria-expanded") === "true");
}
$<HTMLInputElement>("#char-search").addEventListener("input", (e) => {
  // as: the input event's target is that input
  state.filter.q = (e.target as HTMLInputElement).value;
  if (state.filter.q.trim()) requestAllChars();
  filterCharacters();
});
function showAllChars(all: boolean) {
  grid.classList.toggle("collapsed", !all);
  more.setAttribute("aria-expanded", String(all));
  more.textContent = all ? "Show fewer characters" : "Show all " + charList.length + " characters";
}
more.addEventListener("click", () => {
  const all = grid.classList.contains("collapsed");
  if (all) requestAllChars();
  showAllChars(all);
});

const SWATCHES = ["#a78bfa", "#60a5fa", "#34d399", "#fbbf24", "#f87171", "#f472b6", "#e5e7eb", "#22d3ee"];
const recolor = (color: string) => {
  state.d.color = color;
  renderPreview();
  renderSave();
};
export function renderSwatches() {
  const box = $<HTMLDivElement>("#swatches");
  box.querySelectorAll(".swatch").forEach((n) => n.remove());
  for (const color of SWATCHES)
    box.insertBefore(
      h("button", {
        type: "button",
        class: "swatch",
        style: { background: color },
        "aria-label": "Nameplate color " + color,
        "aria-pressed": "false",
        "data-color": color,
        onclick: () => recolor(color),
      }),
      box.querySelector(".custom-color"),
    );
}
colorInput.addEventListener("input", () => recolor(colorInput.value.toLowerCase()));

// Desktop: what the fighter wears, under the preview. Items only tried on show their price; the total is what
// buying the look costs.
const priceOf = (kind: ItemKind, id: string) =>
  kind === "hat"
    ? (state.shop?.hatPricePerWin || 0) * (rules().hats.find((x) => x.id === id)?.wins || 0)
    : kind === "pet"
      ? petById(id)?.price || 0
      : state.shop?.items?.[kind]?.find((x) => x.id === id)?.price || 0;
// An empty slot links to where it's filled, instead of reading "None".
const EMPTY: Partial<Record<ItemKind, [string, string]>> = {
  hat: ["hats", "Add a hat"],
  pet: ["pets", "Add a pet"],
  accessory: ["shop-accessory", "Add an accessory"],
  trail: ["shop-trail", "Add a trail"],
  effect: ["win-effects", "Add a win effect"],
  title: ["shop-title", "Add a title"],
};
export function renderPreview() {
  const d = state.d,
    entry = entryOf(d.avatar),
    bring = allPets(d),
    pets = bring.map(petById),
    user = state.session?.user,
    name = user?.displayName || user?.login || "you",
    elo = state.profile?.elo ?? state.config?.initialElo ?? 1000;
  const spots = resolvePetSpots(bring.length, d.petSpots);
  const shown = pets.flatMap((pet, i) => (pet ? [{ pet, spot: spots[i] ?? "behind" }] : [])); // without a deleted upload
  stage.set({
    entry,
    hat: d.hat,
    pet: shown[0]?.pet ?? null,
    pets: shown.map((x) => x.pet),
    petSpots: shown.map((x) => x.spot),
    color: d.color,
    name,
    elo,
    looks: looks(d),
  });
  render3d();
  renderRail();
  if (document.activeElement !== chatLine) chatLine.value = entry ? chatLineFor(entry, pickable()) : "I fight as ";
  const plate = $("#showcase-plate");
  plate.textContent = name + " · " + elo;
  plate.style.setProperty("--plate", d.color);
  if (lookSprites.entry !== entry) {
    lookSprites.entry = entry;
    for (const s of lookSprites) s.set(entry);
    for (const [v, make] of lookVox) if (v.isConnected) vox(v, make);
  }
  for (const s of document.querySelectorAll<HTMLButtonElement>(".swatch"))
    s.setAttribute("aria-pressed", String(s.dataset.color === d.color));
  colorInput.value = d.color;
  const build = state.owned.slots > 1 ? ` · Build ${state.slot + 1}` : "";
  $("#preview-caption").textContent = (entry ? entry.label || entry.id : "") + build;
  const words = [
    entry?.label,
    d.hat && itemLabel("hat", d.hat),
    d.accessory && itemLabel("accessory", d.accessory),
    d.recolor && itemLabel("recolor", d.recolor) + " colors",
    bring.length &&
      "with " +
        bring
          .map((id, i) => itemLabel("pet", id) + (spots[i] ? " (" + PET_SPOT_LABELS[spots[i]] + ")" : ""))
          .join(", "),
    d.trail && itemLabel("trail", d.trail) + " trail",
    d.title && "title " + itemLabel("title", d.title),
  ].filter(Boolean);
  $("#preview").setAttribute(
    "aria-label",
    "Preview of your fighter on stream: " + (words.join(", ") || "no character yet"),
  );
  // nothing to preview yet: point to the Shop instead
  playBtn.disabled = !d.winEffect && !d.taunt;
  playBtn.hidden = playBtn.disabled;
  $("#win-link").hidden = !playBtn.disabled;
  const box = $<HTMLDListElement>("#loadout");
  const rows: [string, ItemKind | null, string][] = [
    ["Character", null, d.avatar],
    ["Colors", "recolor", d.recolor],
    ["Hat", "hat", d.hat],
    ["Accessory", "accessory", d.accessory],
    ["Pet", "pet", d.pet],
    ["Trail", "trail", d.trail],
    ["Win effect", "effect", d.winEffect],
    ["Title", "title", d.title],
  ];
  let total = 0;
  box.replaceChildren(
    ...rows.flatMap(([label, kind, id]) => {
      // The pet row names every pet the pack brings; a tried-on one carries its price into the total.
      if (kind === "pet") {
        if (!bring.length)
          return [h("dt", {}, "Pet"), h("dd", {}, h("a", { class: "slot-empty", href: "#pets" }, "Add a pet"))];
        const cells = bring.map((pid, i) => {
          const price = owns("pet", pid) ? 0 : priceOf("pet", pid);
          total += price;
          return h(
            "span",
            { class: "loadout-pet" },
            itemLabel("pet", pid),
            price ? [" ", h("span", { class: "badge" }, "Try-on " + money(price))] : null,
            i < bring.length - 1 ? ", " : null,
          );
        });
        return [h("dt", {}, bring.length >= 2 ? "Pets" : "Pet"), h("dd", { class: "loadout-pets" }, ...cells)];
      }
      const empty = kind && !id && EMPTY[kind];
      if (empty)
        return [h("dt", {}, label), h("dd", {}, h("a", { class: "slot-empty", href: "#" + empty[0] }, empty[1]))];
      const value = !kind
        ? entry?.label || entry?.id || "None"
        : id
          ? kind === "hat"
            ? itemLabel("hat", id).replace(/ hat$/, "")
            : itemLabel(kind, id)
          : "Original";
      const price = kind && id && !owns(kind, id) ? priceOf(kind, id) : 0;
      total += price;
      return [
        h("dt", {}, label),
        h(
          "dd",
          { class: id ? null : "muted" },
          value,
          price ? h("span", { class: "badge" }, "Try-on " + money(price)) : "",
        ),
      ];
    }),
  );
  const t = $("#loadout-total");
  t.hidden = !total;
  t.textContent = total ? "Buying this look costs " + money(total) + ". Duels earn PixFray dollars." : "";
}
// on phones the on-stream strip is tucked over the 3D stage and only shows while a win plays
let playing = 0;
export function playWin() {
  stage.play();
  // the figure moves under the Fighter tab on phones (dashboard.ts placePreview), so find it by its class alone
  const fig = $(".preview");
  fig.classList.add("is-playing");
  clearTimeout(playing);
  playing = setTimeout(() => fig.classList.remove("is-playing"), 4500);
}
playBtn.addEventListener("click", playWin);

// The chat is the save path: "I fight as <name>" picks, then Send (the profile form) saves.
const chat = chatPanel($<HTMLDivElement>("#chat-log"), $<HTMLParagraphElement>("#chat-hint"));
chatForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const said = chatLine.value.replace(/\s+/g, " ").trim();
  const result = parseChatLine(
    said,
    pickable().map((e) => ({ id: e.id, label: e.label })),
  );
  if (result.kind === "empty") {
    chat.flashHint();
    return;
  }
  chat.add({ who: "you", text: said, tone: "you" });
  if (result.kind === "other") {
    chat.bot("Type I fight as, then a fighter's name.");
    return;
  }
  if (result.kind === "missing") {
    chat.bot("No fighter is called " + result.name + ". Pick one from the row, or type I fight as, then its name.");
    return;
  }
  if (state.d.avatar !== result.id) pickCharacter(result.id);
  if (!signedIn()) {
    chat.bot((entryOf(result.id)?.label || result.id) + " is picked. Sign in with Twitch to save it.");
    return;
  }
  form.requestSubmit();
});
