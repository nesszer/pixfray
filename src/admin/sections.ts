// The mod page's section switcher: Players, Rules, Characters and Stream setup each show one section at a time, so a
// mod picks the thing to configure instead of scrolling through everything the tab holds. One nav of links per tab,
// built once at init from the panes the page HTML carries (admin/index.html). Redraws only toggle an item, its badge
// and its pane, so a live update never rebuilds a link under the keyboard or moves focus.
// The rail is a list of links (aria-current names the open one), never a second tablist inside the page's tabs.
import { $, h, tabKey } from "../ui.ts";

type Section = { key: string; label: string };
type Item = Section & {
  visible: boolean;
  li: HTMLLIElement;
  link: HTMLAnchorElement;
  badge: HTMLSpanElement;
  pane: HTMLElement;
};
type Layer = { nav: HTMLElement; items: Item[]; active: string; lastWidth: number };
export type BadgeKind = "" | "positive" | "warning" | "negative";
// focus: put the caret on the switcher link; remember: keep it as the section this tab returns to;
// updateHash: write the section into the address (src/admin/state.ts owns the address).
export type SectionOpts = { focus?: boolean; remember?: boolean; updateHash?: boolean };

// The layered tabs, with their sections in the order the switcher shows them (docs/PAGES.md).
const META: Record<string, { navLabel: string; sections: Section[] }> = {
  players: {
    navLabel: "Players sections",
    sections: [
      { key: "ranks", label: "Ranks" },
      { key: "gift", label: "Gift dollars" },
      { key: "pair", label: "Pair limit" },
      { key: "crown", label: "Crown race" },
    ],
  },
  rules: {
    navLabel: "Rules sections",
    sections: [
      { key: "duels", label: "Duels" },
      { key: "ranking", label: "Ranking" },
      { key: "checkins", label: "Check-ins" },
      { key: "dollars", label: "Dollars" },
      { key: "shop", label: "Shop" },
      { key: "history", label: "History" },
    ],
  },
  characters: {
    navLabel: "Characters sections",
    sections: [
      { key: "review", label: "Viewer sprites" },
      { key: "custom", label: "Custom characters" },
      { key: "pets", label: "Custom pets" },
    ],
  },
  chat: {
    navLabel: "Stream setup sections",
    sections: [
      { key: "steps", label: "Setup steps" },
      { key: "chat", label: "Chat connection" },
      { key: "commands", label: "Chat commands" },
      { key: "rewards", label: "Channel points" },
      { key: "help", label: "Help & power" },
    ],
  },
};

const LAYERS = new Map<string, Layer>();
// The section each tab returns to when nothing points at one; it only lasts for this visit to the page.
const LAST = new Map<string, string>();
const CHANGED = new Map<string, ((key: string) => void)[]>();
// The open tab's address is state.ts's business: this is how a section click reaches it.
let writeHash: (() => void) | null = null;

export function isLayeredTab(tab: string) {
  return Object.hasOwn(META, tab);
}

// Own names only: an address such as #constructor must read as unknown, not as something every object inherits.
const metaOf = (tab: string) => (isLayeredTab(tab) ? META[tab] : undefined);

const itemOf = (tab: string, key: string) => LAYERS.get(tab)?.items.find((i) => i.key === key);

// The section open in a tab, "" while it has no switcher.
export function currentSection(tab: string) {
  return LAYERS.get(tab)?.active ?? "";
}

// The section this tab was last left on, which is what a tab button opens again.
export function lastSection(tab: string) {
  return LAST.get(tab) ?? currentSection(tab);
}

// A section a channel or a mod's rights can't use is hidden from the switcher with its pane. An unmounted tab (the
// Control room, or a unit test's stub DOM) has nothing that hides anything.
export function isSectionVisible(tab: string, key: string) {
  const item = itemOf(tab, key);
  return item ? item.visible : !LAYERS.has(tab);
}

export function sectionLabel(tab: string, key: string) {
  return itemOf(tab, key)?.label ?? metaOf(tab)?.sections.find((s) => s.key === key)?.label ?? key;
}

// The section a tab opens at when nothing points somewhere else: the first one this channel and role can use.
export function firstVisibleSection(tab: string) {
  const layer = LAYERS.get(tab);
  return (layer ? layer.items.find((i) => i.visible)?.key : metaOf(tab)?.sections[0]?.key) ?? "";
}

// The chip row says it scrolls while a chip sits past the right edge; a rail never does.
function fade(layer: Layer) {
  const nav = layer.nav;
  nav.classList.toggle("can-scroll-right", nav.scrollWidth - nav.clientWidth - nav.scrollLeft > 4);
}

export function refreshScrollFades(tab: string) {
  const layer = LAYERS.get(tab);
  if (layer) revealActive(layer);
}

// After the panel shows (init, or a tab switch back): a chip row measured while it hid needs revealing again.
export function refreshAllScrollFades() {
  for (const tab of LAYERS.keys()) refreshScrollFades(tab);
}

// One pane open, the rest hidden; a hidden section leaves the switcher and loses its selection.
function paint(layer: Layer) {
  if (!layer.items.some((i) => i.key === layer.active && i.visible))
    layer.active = layer.items.find((i) => i.visible)?.key ?? "";
  for (const item of layer.items) {
    item.li.hidden = !item.visible;
    const on = item.key === layer.active && item.visible;
    item.pane.hidden = !on;
    if (on) item.link.setAttribute("aria-current", "true");
    else item.link.removeAttribute("aria-current");
  }
  fade(layer);
}

// Bringing the open chip into view on a phone: sideways only, so the page never moves. The row ends in a 48 px fade,
// so a chip that is not the last one stops short of it; the last chip has nothing past it and sits at the end.
function revealActive(layer: Layer) {
  const nav = layer.nav;
  if (nav.scrollWidth <= nav.clientWidth) {
    fade(layer);
    return;
  }
  const item = layer.items.find((i) => i.key === layer.active && i.visible);
  if (!item) return;
  const navRect = nav.getBoundingClientRect();
  const linkRect = item.link.getBoundingClientRect();
  const linkLeft = linkRect.left - navRect.left + nav.scrollLeft;
  const linkRight = linkRect.right - navRect.left + nav.scrollLeft;
  const maxScroll = Math.max(0, nav.scrollWidth - nav.clientWidth);
  const isLast = !layer.items.slice(layer.items.indexOf(item) + 1).some((i) => i.visible);
  if (isLast) nav.scrollLeft = maxScroll;
  else {
    const padRight = 56;
    if (linkRight + padRight > nav.scrollLeft + nav.clientWidth)
      nav.scrollLeft = Math.max(0, Math.min(maxScroll, linkLeft, linkRight + padRight - nav.clientWidth));
    else if (linkLeft < nav.scrollLeft) nav.scrollLeft = Math.max(0, linkLeft - 8);
  }
  fade(layer);
}

export function selectSection(tab: string, key: string, opts: SectionOpts = {}) {
  const layer = LAYERS.get(tab);
  const item = layer?.items.find((i) => i.key === key && i.visible);
  if (!layer || !item) return false; // no switcher here, or the section is hidden: the caller picks another
  layer.active = item.key;
  if (opts.remember !== false) LAST.set(tab, item.key);
  paint(layer);
  if (opts.focus) item.link.focus({ preventScroll: true });
  revealActive(layer);
  if (opts.updateHash !== false) writeHash?.();
  for (const fn of CHANGED.get(tab) ?? []) fn(item.key);
  return true;
}

export function setSectionVisible(tab: string, key: string, visible: boolean) {
  const layer = LAYERS.get(tab);
  const item = layer && itemOf(tab, key);
  if (!layer || !item || item.visible === visible) return;
  item.visible = visible;
  if (layer.active === key) {
    const next = firstVisibleSection(tab);
    if (next && next !== key) {
      selectSection(tab, next);
      return;
    }
  }
  paint(layer);
  revealActive(layer);
}

// What needs attention, shown without opening the section: "3 waiting", "Edited", "Error" (src/admin/characters.ts,
// rules.ts, stream.ts). Words, never colour alone; empty text hides the badge.
export function setSectionBadge(tab: string, key: string, text: string, kind: BadgeKind = "") {
  const item = itemOf(tab, key);
  if (!item) return;
  const cls = "sec-badge badge" + (kind ? " " + kind : "");
  if (item.badge.textContent === text && item.badge.className === cls) return;
  item.badge.textContent = text;
  item.badge.className = cls;
  item.badge.hidden = !text;
  const layer = LAYERS.get(tab);
  if (layer) revealActive(layer);
}

// Runs fn whenever the tab's open section changes, for a redraw that follows it (the Rules save bar).
export function onSectionChange(tab: string, fn: (key: string) => void) {
  CHANGED.set(tab, [...(CHANGED.get(tab) ?? []), fn]);
}

// Builds one tab's switcher from the panes in its panel. onSelect commits a pick made by mouse, touch or keyboard.
function mountSections(tab: string, onSelect: (key: string, focus: boolean) => void) {
  const meta = META[tab];
  const layout = $<HTMLElement | null>(`.sec-layout[data-sections="${tab}"]`);
  if (!meta || !layout || LAYERS.has(tab)) return;
  const items: Item[] = [];
  for (const pane of layout.querySelectorAll<HTMLElement>(".sec-pane[data-section]")) {
    const key = pane.dataset.section;
    const want = meta.sections.find((s) => s.key === key);
    if (!want || items.some((i) => i.key === want.key)) continue;
    const badge = h("span", { class: "sec-badge badge", hidden: true });
    const link = h(
      "a",
      { class: "sec-link", href: "#" + tab + "/" + want.key, "data-section-link": want.key },
      h("span", { class: "sec-label" }, want.label),
      badge,
    );
    items.push({ ...want, visible: true, li: h("li", {}, link), link, badge, pane });
  }
  // No panes: the tab is still one flat page (or this is a test's stub DOM) — leave it untouched.
  if (!items.length) return;
  const nav = h(
    "nav",
    { class: "sec-nav", "aria-label": meta.navLabel },
    h(
      "ul",
      {},
      items.map((i) => i.li),
    ),
  );
  layout.insertBefore(nav, layout.firstChild);
  const layer: Layer = { nav, items, active: "", lastWidth: 0 };
  LAYERS.set(tab, layer);
  nav.addEventListener("scroll", () => fade(layer), { passive: true });
  new ResizeObserver(() => {
    // The first real width is when a hidden panel gets laid out (init, or a tab switch back): reveal then.
    if (layer.lastWidth === 0 && nav.clientWidth > 0) revealActive(layer);
    layer.lastWidth = nav.clientWidth;
    fade(layer);
  }).observe(nav);
  for (const item of items) {
    item.link.addEventListener("click", (e) => {
      e.preventDefault(); // the href keeps the address readable; the section changes without a page jump
      onSelect(item.key, false);
    });
    item.link.addEventListener("keydown", (e) => {
      // The rail is a column on wide screens and a row on phones, so either arrow pair walks it.
      const down = e.key === "ArrowDown" ? "ArrowRight" : e.key === "ArrowUp" ? "ArrowLeft" : e.key;
      const links = items.filter((i) => !i.li.hidden).map((i) => i.link);
      const next = tabKey(links, links.indexOf(item.link), down);
      const go = next?.dataset.sectionLink;
      if (!go) return;
      e.preventDefault();
      onSelect(go, true);
    });
  }
  layer.active = firstVisibleSection(tab);
  LAST.set(tab, layer.active);
  paint(layer);
}

// Layers every tab that has panes, once, before the page reads the address. onHashUpdate writes the open section.
export function mountAllSections(onHashUpdate?: () => void) {
  writeHash = onHashUpdate ?? null;
  for (const tab of Object.keys(META)) mountSections(tab, (key, focus) => void selectSection(tab, key, { focus }));
  addEventListener("resize", refreshAllScrollFades);
}
