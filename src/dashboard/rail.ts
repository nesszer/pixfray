// The rail under the stage: previous and next arrows, and a window of whole character tiles around the picked one.
// Every pick goes through the callback initRail() gets (fighter.ts passes pickCharacter).
import { h, $ } from "../ui.ts";
import { state, thumb, pickable } from "./state.ts";

const TILE = 72,
  GAP = 8;
const prev = $<HTMLButtonElement>("#rail-prev"),
  next = $<HTMLButtonElement>("#rail-next"),
  tiles = $<HTMLDivElement>("#rail-tiles"),
  seeAll = $<HTMLButtonElement>("#see-all");
let pickTo: (id: string) => void = () => {};
let shown = 1;

export function initRail(onPick: (id: string) => void) {
  pickTo = onPick;
}

// How many whole tiles fit the rail's width.
const fitCount = () => Math.max(1, Math.floor((tiles.clientWidth + GAP) / (TILE + GAP)));

export function renderRail() {
  const list = pickable(),
    count = fitCount(),
    picked = list.findIndex((e) => e.id === state.d.avatar),
    from = Math.min(Math.max(0, picked - Math.floor(count / 2)), Math.max(0, list.length - count)),
    focused = document.activeElement,
    focusedId = focused instanceof HTMLElement && tiles.contains(focused) ? focused.dataset.id : undefined;
  shown = count;
  prev.disabled = next.disabled = list.length < 2;
  seeAll.textContent = "See all " + list.length;
  tiles.replaceChildren(
    ...list.slice(from, from + count).map((entry) =>
      h(
        "button",
        {
          type: "button",
          class: "rail-tile",
          "aria-pressed": String(entry.id === state.d.avatar),
          "aria-label": entry.label || entry.id,
          "data-id": entry.id,
          onclick: () => pickTo(entry.id),
        },
        thumb(entry, TILE, { anim: "walk", active: () => entry.id === state.d.avatar }),
        h("span", { class: "rail-name" }, entry.label || entry.id),
      ),
    ),
  );
  // A pick rebuilds the tiles; a keyboard user's focus moves to the rebuilt copy of the same tile.
  if (focusedId)
    for (const el of tiles.children) if (el instanceof HTMLElement && el.dataset.id === focusedId) el.focus();
}

// Arrows step through every pickable character, wrapping at the ends.
function step(dir: 1 | -1) {
  const list = pickable(),
    n = list.length;
  if (!n) return;
  const at = list.findIndex((e) => e.id === state.d.avatar),
    base = at < 0 ? (dir > 0 ? -1 : n) : at;
  const target = list[(((base + dir) % n) + n) % n];
  if (target) pickTo(target.id);
}
prev.addEventListener("click", () => step(-1));
next.addEventListener("click", () => step(1));
// The window size follows the rail's width; a resize that changes the count redraws it.
new ResizeObserver(() => {
  if (fitCount() !== shown) renderRail();
}).observe(tiles);
