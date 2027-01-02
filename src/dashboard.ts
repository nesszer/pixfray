// Viewer dashboard for a channel page (/?channel=) with its tabs (routes: docs/CONTRACTS.md §2).
// Each part lives in src/dashboard/; this entry wires the tabs and loads the page.
import { api, $, tabKey, CHANNEL, CHANNEL_PICKED, applyChannel } from "./ui.ts";
import { skyBackdrop } from "./scrub.ts";
import { parseAnswer, parseProfileOrNone, parseSession, parseShop, parseStateConfig, parseAccess } from "./parse.ts";
import type { Profile } from "./parse.ts";
import { state, KINDS, emptyOwned, loadoutOf, entryOf, signedIn } from "./dashboard/state.ts";
import type { KindKey } from "./dashboard/state.ts";
import { renderHats, renderItems, renderPets, checkPicked, lookSprites, lookVox } from "./dashboard/shop.ts";
import {
  renderBuilds,
  renderUpgrades,
  renderCharacters,
  renderSwatches,
  renderPreview,
  syncPickedCharacter,
} from "./dashboard/fighter.ts";
import {
  renderSave,
  renderSignedIn,
  welcome,
  restoreDraft,
  loadOthers,
  showOff,
  phoneQuery,
  tuckChat,
  watchChat,
  KNOWN_KEY,
} from "./dashboard/save.ts";
import { renderCommands, loadCrown, loadLeaderboard } from "./dashboard/ranks.ts";
import { clearPetSpotSelection } from "./dashboard/pet-spots.ts";
import { startSignedInLoads, sameCatalog, applyAccessLater } from "./dashboard/load.ts";
import "./dashboard/practice-view.ts";
skyBackdrop();
applyChannel();

const TABS = ["fighter", "shop", "pets", "ranks", "rules"];
const tabs = $(".fight-pick .tabs"),
  card = $(".fight-chat");
// A tab's name, or a section id (#upgrades, #duels, …) inside its panel, opens that tab.
const tabOf = (hash: string) =>
  TABS.includes(hash)
    ? hash
    : document.getElementById(hash)?.closest("[role=tabpanel]")?.id.replace("panel-", "") || null;
function showTab(
  name: string,
  // hash may be undefined: the default then applies
  { focus = false, hash = name, scroll = true }: { focus?: boolean; hash?: string | undefined; scroll?: boolean } = {},
) {
  document.documentElement.dataset.tab = name;
  tuckChat();
  for (const t of TABS) {
    const tab = $("#tab-" + t),
      on = t === name;
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
    $("#panel-" + t).hidden = !on;
  }
  if (focus) $("#tab-" + name).focus();
  const part = name === "shop" && showShopPart(hash);
  if (location.hash.slice(1) !== hash) history.replaceState(null, "", location.pathname + location.search + "#" + hash);
  if (!scroll) return;
  syncStuck(); // the tab change may have shown or hidden the stage, and the observer only reports it next frame
  // A section link scrolls to its section; a plain tab switch keeps the tabs in view (under the sticky stage on phones).
  const target = hash !== name && !part && document.getElementById(hash);
  const el = target && target.closest("[role=tabpanel]") ? target : tabs;
  if (el.getBoundingClientRect().top < stickyHeight() || target) el.scrollIntoView({ block: "start" });
}
const stickyHeight = () =>
  document.documentElement.classList.contains("compact") && matchMedia("(max-width: 900px)").matches
    ? $(".fight-stage").offsetHeight
    : 0;
// On phones the stage sticks to the top, so focused fields and section jumps scroll clear of it; when the preview
// is compact the tabs stick under it, so the padding covers both.
function syncStuck() {
  const root = document.documentElement,
    stuck = stickyHeight(),
    under = root.classList.contains("compact") && stuck ? tabs.offsetHeight : 0;
  root.style.setProperty("--stuck-h", stuck + "px");
  root.style.scrollPaddingTop = stuck + under + 16 + "px";
}
// The "On stream" preview sits in the chat panel on desktop and under the Fighter tab's intro line on phones.
function placePreview() {
  // found by class: after a move it sits under the Fighter tab, not in the chat panel
  const preview = $<HTMLElement>(".preview");
  if (phoneQuery.matches) $(".fight-how").after(preview);
  else card.prepend(preview);
}
// Phones: "See all" opens the whole character grid and scrolls to it.
function seeAll() {
  const more = $<HTMLButtonElement>("#more-chars");
  showTab("fighter", { scroll: false });
  if (!more.hidden && more.getAttribute("aria-expanded") !== "true") more.click();
  $("#characters").scrollIntoView({ block: "start" });
}
tabs.addEventListener("click", (e) => {
  const t = (e.target as Element).closest("[role=tab]"); // as Element: a click's target is an element
  if (t) showTab(t.id.replace("tab-", ""));
});
tabs.addEventListener("keydown", (e) => {
  // as string: indexOf finds no undefined
  const i = TABS.indexOf(document.activeElement?.id?.replace("tab-", "") as string),
    next = i < 0 ? undefined : tabKey(TABS, i, e.key);
  if (!next) return;
  e.preventDefault();
  showTab(next, { focus: true });
});
// In-page links (#duels, #upgrades, …) open their tab first.
document.addEventListener("click", (e) => {
  const a = (e.target as Element).closest("a[href^='#']"); // as Element: a click's target is an element
  const hash = a?.getAttribute("href")!.slice(1), // !: the selector matched a[href^='#'], so it has an href
    tab = hash && tabOf(hash);
  if (!tab || $("#fighter").hidden) return;
  e.preventDefault();
  showTab(tab, { hash });
});
addEventListener("hashchange", () => {
  const hash = location.hash.slice(1),
    tab = tabOf(hash);
  if (tab) showTab(tab, { hash });
});
// the stage changes height when it goes compact; the chat panel is fixed on phones and does not
new ResizeObserver(syncStuck).observe($(".fight-stage"));

// The shop shows one section at a time: its section links act as sub-tabs, so the panel stays one screen long.
const shopLinks = [...document.querySelectorAll<HTMLAnchorElement>(".jump a")],
  // !: every .jump link in the page HTML has an href
  shopParts = shopLinks.map((a) => document.getElementById(a.getAttribute("href")!.slice(1)));
function showShopPart(id: string | null) {
  const target = id && document.getElementById(id),
    i = shopParts.findIndex((el) => el && target && el.contains(target));
  if (i < 0 && id) return false; // a plain tab switch keeps the section picked earlier
  // el!: each .jump link names a section in the page HTML (a missing one throws)
  for (const [j, el] of shopParts.entries()) el!.hidden = j !== Math.max(0, i);
  shopLinks.forEach((a, j) => a.toggleAttribute("aria-current", j === Math.max(0, i)));
  return i >= 0;
}
showShopPart(null);

export function renderAll() {
  lookSprites.length = 0;
  lookVox.length = 0;
  lookSprites.entry = entryOf(state.d.avatar);
  syncPickedCharacter();
  checkPicked($("#characters"), state.d.avatar);
  renderBuilds();
  renderUpgrades();
  renderHats();
  renderPets();
  for (const kind of Object.keys(KINDS) as KindKey[]) renderItems(kind); // as: Object.keys types its keys as string
  renderSignedIn();
  renderPreview();
  renderSave();
}

export function applyProfile(p: Profile | null) {
  clearPetSpotSelection();
  state.owned = { ...emptyOwned(), ...p?.owned };
  state.builds = Array.isArray(p?.builds) ? [...p.builds] : [];
  if (p && !state.builds[p.build || 0]) state.builds[p.build || 0] = p; // the active build is always the profile itself
  state.slot = p?.build || 0;
  state.drafts = [];
  state.d = loadoutOf(p);
}

const remember = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {}
};
const loadProfile = () => api("/api/profile/" + CHANNEL).then((r) => parseAnswer(r, parseProfileOrNone, "the profile"));
async function init() {
  renderSwatches();
  const sessionCall = api("/api/session").then((r) => parseAnswer(r, parseSession, "the session"));
  const calls = Promise.all([
    sessionCall,
    api("/api/catalog/" + CHANNEL),
    api("/api/state/" + CHANNEL).then((r) => parseAnswer(r, parseStateConfig, "the channel config")),
    api("/api/shop/" + CHANNEL).then((r) => parseAnswer(r, parseShop, "the shop")),
  ]);
  // Start the signed-in reads as soon as the session answers, beside the channel reads; Save doesn't wait for access.
  const signedInCalls = startSignedInLoads(sessionCall, () => ({
    profile: loadProfile(),
    access: api("/api/access/" + CHANNEL).then((r) => parseAnswer(r, parseAccess, "the access check")),
  }));
  // The static character list isn't rate-limited like /api, so the fighter and the grid draw before the channel data arrives.
  const early = await api("/assets/characters.json");
  let earlyCatalog: unknown[] | null = null;
  if (early.ok && Array.isArray(early.data) && early.data.length) {
    state.catalog = early.data;
    earlyCatalog = early.data;
    applyProfile(null);
    renderCharacters();
    renderAll();
  }
  const [session, catalog, live, shop] = await calls;
  state.loading = false;
  // pets still work without the shop list
  const list = shop.ok ? shop : parseAnswer(await api("/api/pets/" + CHANNEL), parseShop, "the pet list");
  state.shop = list.ok ? list.data : null;
  state.session = session.ok ? session.data : null;
  const channelCatalog = catalog.ok && Array.isArray(catalog.data) && catalog.data.length ? catalog.data : null;
  const gridAlreadyDrawn = Boolean(earlyCatalog && channelCatalog && sameCatalog(earlyCatalog, channelCatalog));
  if (channelCatalog && !gridAlreadyDrawn) state.catalog = channelCatalog; // else the early/static list stays
  state.config = live.ok ? live.data : null;
  // the /play/ page's pick button offers this channel next time (src/intro/back.ts)
  if (live.ok) remember("pixfray:channel", CHANNEL);
  const hash = location.hash.slice(1),
    tab = tabOf(hash);
  showTab(tab || "fighter", { hash: tab ? hash : "fighter", scroll: Boolean(tab) && hash !== "fighter" });
  if (live.status === 403 && live.data?.off) {
    state.off = live.data.off;
    showOff(live.data.off);
  }
  if (!gridAlreadyDrawn) renderCharacters();
  renderCommands();
  const signedInLoaded = await signedInCalls;
  if (signedInLoaded) {
    void applyAccessLater(signedInLoaded.access, $<HTMLElement>("#admin-link"));
    const profile = await signedInLoaded.profile;
    state.profile = profile.ok ? profile.data : null;
  }
  applyProfile(state.profile);
  if (signedIn()) remember(KNOWN_KEY, "1");
  renderAll();
  welcome();
  if (!restoreDraft()) loadOthers();
  loadLeaderboard();
  loadCrown();
  // Loaded on sign-in so signed-out visits never fetch the sprite code; the worker starts on the first picture.
  if (signedIn() && !state.off)
    void import("./sprite-maker.ts").then(({ initSpriteMaker }) => initSpriteMaker({ onChange: reloadCharacters }));
}
// The viewer removed their approved sprite: the server put fighters wearing it back on the default character.
// ?fresh=1: the edge copy of the catalog may still list the removed sprite.
async function reloadCharacters() {
  const [catalog, profile] = await Promise.all([api("/api/catalog/" + CHANNEL + "?fresh=1"), loadProfile()]);
  if (catalog.ok && Array.isArray(catalog.data) && catalog.data.length) state.catalog = catalog.data;
  if (profile.ok) state.profile = profile.data;
  applyProfile(state.profile);
  renderCharacters();
  renderAll();
}
watchChat();
placePreview();
phoneQuery.addEventListener("change", placePreview);
$("#see-all").addEventListener("click", seeAll);
// Phones: once the tabs scroll under the stuck preview, it shrinks to a short strip so the choices get the screen.
// Shrinking moves the page, so it switches back only after scrolling clearly above the tabs.
const root = document.documentElement;
const update = () => {
  if (innerWidth > 900 || !$("#showcase").classList.contains("has-3d")) return root.classList.remove("compact");
  // where the tabs' bottom would be in the flow (they stick once compact, so measure from their section)
  // parentElement!: the tabs sit inside their section
  const y = tabs.parentElement!.getBoundingClientRect().top + tabs.offsetHeight,
    on = root.classList.contains("compact");
  if (!on && y < 0) root.classList.add("compact");
  else if (on && y > 120) root.classList.remove("compact");
};
addEventListener("scroll", update, { passive: true });
addEventListener("resize", update);
// A ?channel= that no channel can have goes to the picker, not to the default channel's fighter.
if (CHANNEL_PICKED) init();
else location.replace("/play/");
