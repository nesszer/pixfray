// Fighter page, Pets tab: the visual spot chooser (src/dashboard/shop.ts renders the place cards).
// Tap a pet (its card or its spot button), then tap a spot to move it there or swap with the pet on it;
// drag-and-drop and pointer drag do the same. Every change lands in state.d.petSpots at once, so the
// on-stream preview and the normal save carry it.
import { h, $, addPet, drawMiniFighter, onLooksReady, whenImage } from "../ui.ts";
import { PET_SPOT_IDS, PET_SPOT_LABELS, DEFAULT_PET_SPOTS, resolvePetSpots } from "../served/pet-spots.ts";
import type { PetSpotId } from "../served/pet-spots.ts";
import { state, allPets, petById, entryOf, looks } from "./state.ts";
import { renderAll } from "../dashboard.ts";

const ROLES = ["Lead", "2nd", "3rd"];
const STAGE_H = 236;
const FLOOR_Y = 188;
const FIGHTER_X = 0.54; // fighter centre at 54% of the stage width, feet on the floor line

let selected: number | null = null; // pack place of the pet being moved, or null when none is picked
let lastPack = -1; // pack size at the last render, so a lone pet is auto-picked once it arrives
let wired = false; // the reset button and Escape listener are attached once
let pointerDrag: { slot: number; spot: PetSpotId; x: number; y: number } | null = null;

/** The pack place picked for moving, or null; the place cards (#pet-slots) mark it. */
export const selectedPetSpot = () => selected;

/** Forget the picked pet (build switch, sign-out); the next render decides a fresh pick. */
export function clearPetSpotSelection() {
  selected = null;
  pointerDrag = null;
  lastPack = -1;
}

/** Pick (or unpick) the pet in pack place `slot`, from its card or its spot button. */
export function pickPetForSpot(slot: number) {
  const pack = allPets(state.d);
  if (slot < 0 || slot >= pack.length) return;
  selected = selected === slot && pack.length > 1 ? null : slot;
  renderAll();
  document.getElementById("pet-pick-" + (slot + 1))?.focus(); // the card was redrawn under the keyboard
}

const spotsOf = () => resolvePetSpots(allPets(state.d).length, state.d.petSpots);
const petLabel = (slot: number) => {
  const id = allPets(state.d)[slot];
  return petById(id || "")?.label || id || "";
};

// Move the picked pet onto `spot`, swapping with the pet already there; the pick clears (a lone pet stays picked).
function moveToSpot(spot: PetSpotId) {
  const pack = allPets(state.d),
    spots = spotsOf();
  if (selected === null || selected >= pack.length) return;
  const from = spots.indexOf(spot),
    mine = spots[selected]!; // selected < pack.length, and spots holds one spot per pet
  if (mine === spot) {
    if (pack.length > 1) selected = null;
  } else {
    if (from >= 0) spots[from] = mine;
    spots[selected] = spot;
    state.d.petSpots = spots;
    if (pack.length > 1) selected = null;
    else selected = 0;
  }
  renderAll();
  // after the rebuild, put keyboard focus back on the button for the spot just used
  document.querySelector<HTMLButtonElement>(`.pet-spot-btn[data-spot="${spot}"]`)?.focus();
}

// The chooser canvas: the shared floor line and the viewer's own idle fighter, facing right.
function paintStage() {
  const canvas = $<HTMLCanvasElement>("#pet-spot-canvas");
  if (!canvas || canvas.hidden || canvas.clientWidth === 0) return;
  const w = canvas.clientWidth;
  if (canvas.width !== w || canvas.height !== STAGE_H) {
    canvas.width = w;
    canvas.height = STAGE_H;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, w, STAGE_H);
  ctx.fillStyle = "rgba(201,164,92,.35)";
  ctx.fillRect(0, FLOOR_Y, w, 1);
  for (let x = 0; x < w; x += 46) ctx.fillRect(x, FLOOR_Y + 3, 10, 1);
  const entry = entryOf(state.d.avatar);
  drawMiniFighter(canvas, entry, state.d.hat, looks(state.d), { height: 76, cx: w * FIGHTER_X, baseY: FLOOR_Y }, false);
  if (entry?.url) whenImage(entry.url, paintStage);
}

function ariaFor(spot: PetSpotId, occupant: number, moving: boolean): string {
  const label = PET_SPOT_LABELS[spot];
  if (occupant < 0) return moving ? `Move ${petLabel(selected ?? 0)} to ${label}` : `${label}, empty`;
  const pet = petLabel(occupant),
    role = ROLES[occupant];
  if (selected === occupant) return `${label}: ${pet} (${role}), selected`;
  if (moving && selected !== null) return `${label}: ${pet}. Swap with ${petLabel(selected)}`;
  return `${label}: ${pet} (${role}). Select to move`;
}

function hintFor(pack: string[]): string {
  if (selected !== null && pack.length > 1) return `Moving ${petLabel(selected)}: tap a spot or another pet to swap.`;
  return pack.length === 1 ? "Tap a spot to move your pet." : "Tap a pet, then tap a spot.";
}

/** Render the spot chooser into #pets (called from renderPets in shop.ts); hidden with no pet brought. */
export function renderPetSpots() {
  const section = $<HTMLElement>("#pet-spots"),
    stageBox = $<HTMLDivElement>("#pet-spot-stage"),
    pack = allPets(state.d);
  section.hidden = pack.length === 0;
  if (!pack.length) {
    selected = null;
    lastPack = 0;
    return;
  }
  // a lone pet is picked as soon as it arrives, so one tap on a spot moves it; a shrink drops a stale pick
  if (pack.length === 1 && lastPack !== 1) selected = 0;
  if (pack.length > 1 && lastPack === 1) selected = null;
  if (selected !== null && selected >= pack.length) selected = pack.length === 1 ? 0 : null;
  lastPack = pack.length;
  const spots = spotsOf(),
    moving = selected !== null;
  section.classList.toggle("is-moving", moving);
  $("#pet-spots-hint").textContent = hintFor(pack);
  const reset = $<HTMLButtonElement>("#pet-spots-reset");
  reset.disabled = spots.join(",") === [...DEFAULT_PET_SPOTS].slice(0, pack.length).join(",");
  if (!wired) {
    wired = true;
    reset.addEventListener("click", () => {
      state.d.petSpots = [...DEFAULT_PET_SPOTS].slice(0, allPets(state.d).length);
      if (allPets(state.d).length > 1) selected = null;
      renderAll();
      $<HTMLButtonElement>("#pet-spots-reset").focus();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || selected === null || section.hidden) return;
      const was = selected;
      selected = null;
      renderAll();
      document.querySelector<HTMLButtonElement>(`.pet-spot-btn[data-spot="${spotsOf()[was]}"]`)?.focus();
    });
    onLooksReady($<HTMLCanvasElement>("#pet-spot-canvas"), paintStage);
    new ResizeObserver(() => paintStage()).observe(stageBox);
    window.addEventListener("pointercancel", () => {
      pointerDrag = null;
    });
    window.addEventListener("pointerup", (e) => {
      const drag = pointerDrag;
      pointerDrag = null;
      if (!drag || drag.slot >= allPets(state.d).length || Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 8)
        return;
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLButtonElement>(".pet-spot-btn");
      if (over?.dataset.spot && over.dataset.spot !== drag.spot) {
        selected = drag.slot;
        dropOnSpot(over.dataset.spot as PetSpotId); // as PetSpotId: dataset.spot is set on every spot button
      }
    });
  }
  // buttons stay put across renders in the same order; rebuild their contents and states in place
  const existing = new Map<string, HTMLButtonElement>();
  for (const b of stageBox.querySelectorAll<HTMLButtonElement>(".pet-spot-btn")) existing.set(b.dataset.spot || "", b);
  for (const spot of PET_SPOT_IDS) {
    const occupant = spots.indexOf(spot),
      isMine = moving && occupant === selected;
    let btn = existing.get(spot);
    if (!btn) {
      btn = h("button", { type: "button", class: "pet-spot-btn", "data-spot": spot, draggable: "true" });
      const attrs = btn;
      btn.addEventListener("click", () => clickSpot(spot));
      btn.addEventListener("dragstart", (e) => {
        const at = spotsOf().indexOf(spot);
        if (at < 0) {
          e.preventDefault();
          return;
        }
        selected = at;
        e.dataTransfer?.setData("text/plain", spot);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
        // only flag the stage as moving here: rebuilding the dragged button would cancel the drag
        section.classList.add("is-moving");
        $("#pet-spots-hint").textContent = hintFor(allPets(state.d));
      });
      btn.addEventListener("dragend", () => {
        for (const b of stageBox.querySelectorAll(".pet-spot-btn")) b.classList.remove("is-drop");
      });
      btn.addEventListener("dragover", (e) => {
        e.preventDefault();
        attrs.classList.add("is-drop");
      });
      btn.addEventListener("dragleave", () => attrs.classList.remove("is-drop"));
      btn.addEventListener("drop", (e) => {
        e.preventDefault();
        attrs.classList.remove("is-drop");
        dropOnSpot(spot);
      });
      // pointer drag fallback: press an occupied spot and release over another spot to move or swap
      btn.addEventListener("pointerdown", (e) => {
        if (e.pointerType === "mouse") return;
        const at = spotsOf().indexOf(spot);
        if (at >= 0) pointerDrag = { slot: at, spot, x: e.clientX, y: e.clientY };
      });
      stageBox.append(btn);
    }
    btn.classList.toggle("is-empty", occupant < 0);
    btn.classList.toggle("is-occupied", occupant >= 0);
    btn.setAttribute("aria-pressed", String(isMine));
    btn.setAttribute("aria-label", ariaFor(spot, occupant, moving));
    btn.draggable = occupant >= 0;
    btn.replaceChildren();
    if (occupant >= 0) {
      const pet = petById(pack[occupant] || "");
      if (pet) {
        const c = h("canvas", { class: "pet-spot-pet", width: 36, height: 36, "aria-hidden": "true" });
        addPet(c, pet, { color: state.d.petColor });
        btn.append(c);
      }
      if (pack.length > 1)
        btn.append(
          h(
            "span",
            { class: "pet-spot-pip" + (occupant === 0 ? " is-lead" : ""), "aria-hidden": "true" },
            String(occupant + 1),
          ),
        );
    }
    btn.append(h("span", { class: "pet-spot-label", "aria-hidden": "true" }, PET_SPOT_LABELS[spot]));
  }
  paintStage();
}

function clickSpot(spot: PetSpotId) {
  const occupant = spotsOf().indexOf(spot);
  if (occupant >= 0 && selected !== occupant && selected === null) {
    selected = occupant;
    renderAll();
    document.querySelector<HTMLButtonElement>(`.pet-spot-btn[data-spot="${spot}"]`)?.focus();
    return;
  }
  if (selected === null && allPets(state.d).length === 1 && occupant < 0) selected = 0;
  if (selected === null) return;
  moveToSpot(spot);
}

function dropOnSpot(spot: PetSpotId) {
  if (selected === null) return;
  if (spotsOf().indexOf(spot) === selected) return;
  moveToSpot(spot);
}
