// Mod page state shared by every tab: the session, access, arena and leaderboard, loading them, and the actions
// that change them (POST /api/admin/:channel, docs/CONTRACTS.md section 2).
import { api, errorText, h, $, setStatus, tabKey, emptyRow, CHANNEL, CHANNEL_PICKED } from "../ui.ts";
import { parseAdmin, parseAdminSnapshot, parseAnswer, parseLeaderboard } from "../parse.ts";
import type { Access, Admin, ChatStatus, LeaderRow, Session } from "../parse.ts";
import { isObject, warnOnce } from "../served/parse.ts";
import { ROOM_FULL_CODE, ROOM_FULL_RESET_MS, roomFullWaitMs } from "../served/room-full.ts";
import {
  mountAllSections,
  isLayeredTab,
  lastSection,
  firstVisibleSection,
  isSectionVisible,
  currentSection,
  selectSection,
  refreshScrollFades,
} from "./sections.ts";
import site from "../../site.config.js";

export const S: {
  session: Session | null;
  access: Access | null;
  admin: Admin | null;
  leaderboard: LeaderRow[];
  names: Map<string, string>;
  socket: WebSocket | null;
  retry: number;
} = { session: null, access: null, admin: null, leaderboard: [], names: new Map(), socket: null, retry: 0 };
// Every control reads these: init() keeps the gate up until access is confirmed and load() fills S.admin, and a
// failed reload keeps the old value.
export const admin = () => S.admin as Admin; // as: see above
export const access = () => S.access as Access; // as: see above
// The chat source: chatStatus, else chat (the admin read and the live snapshot both set them).
export const liveChat = (a: Admin): ChatStatus => a.chatStatus || a.chat || {};
export const OPEN = new Set(["pending", "active"]);
export const mayBroadcast = () => !!(S.access?.broadcaster || S.access?.owner);
export const broadcasterHere = () => !!S.access?.broadcaster || (!!S.access?.owner && CHANNEL === site.defaultChannel);
// The bare /admin/ (no ?channel) is for anyone: it names no channel until sign-in shows whose controls these are.
export const BARE = !CHANNEL_PICKED;
const actionStatus = $<HTMLParagraphElement>("#action-status");

// ---------- tabs and sections ----------
// One panel at a time, and inside Players, Rules, Characters and Stream setup one section at a time
// (src/admin/sections.ts). The address keeps both: #rules/shop opens Rules at Shop; the Control room stays bare.
const TABS = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
let onScreen = "live"; // which tab is open, so picking a section writes the address of the tab it belongs to

function writeAddress(tab: string, section: string) {
  // The Control room is the page's default, so it keeps the bare address instead of carrying #live.
  const hash = tab === "live" ? "" : section && isLayeredTab(tab) ? "#" + tab + "/" + section : "#" + tab;
  if (location.hash === hash) return;
  history.replaceState(null, "", hash || location.pathname + location.search);
}

// The section a layered tab opens on: the one asked for, else the one this visit left it on, else its first.
function targetSection(tab: string, section: string | undefined) {
  const wanted = section ?? lastSection(tab);
  return wanted && isSectionVisible(tab, wanted) ? wanted : firstVisibleSection(tab);
}

export function selectTab(tab: HTMLElement, focus = false, section?: string) {
  const name = tab.id.slice(4);
  for (const t of TABS) {
    const on = t === tab;
    t.setAttribute("aria-selected", String(on));
    t.tabIndex = on ? 0 : -1;
    $("#panel-" + t.id.slice(4)).hidden = !on;
  }
  if (focus) tab.focus();
  onScreen = name;
  if (isLayeredTab(name)) selectSection(name, targetSection(name, section), { updateHash: false });
  writeAddress(name, currentSection(name));
  // A hidden tab skipped its tables; draw only those, since a full render would clear the tab's save and error lines.
  if (S.admin) for (const draw of RENDER.tables) draw();
  refreshScrollFades(name); // the chip row was measured while the panel hid it
}

// #players/ranks opens Players at Ranks; an old bare address (#players, #rules, #characters, #chat, #live) or a
// section this channel can't use opens the tab at its first section, not a section from earlier in the visit.
function openFromHash() {
  const [rawTab, rawSection] = location.hash.slice(1).split("/");
  const tab = rawTab || "live";
  const button = document.getElementById("tab-" + tab) || $<HTMLElement>("#tab-live");
  selectTab(button, false, rawSection === undefined ? firstVisibleSection(tab) : rawSection);
}

// Opens a tab on one of its sections, for the links and scripts that land inside a tab: a setup step, the chat box,
// version history. Returns false when the page has no such tab.
export function openTabSection(tab: string, section?: string, opts: { focusTab?: boolean; focusLink?: boolean } = {}) {
  const button = document.getElementById("tab-" + tab);
  if (!button) return false;
  selectTab(button, !!opts.focusTab, section);
  if (opts.focusLink) focusSectionLink(tab, currentSection(tab));
  return true;
}

function focusSectionLink(tab: string, key: string) {
  if (!key) return;
  const panel = $<HTMLElement | null>("#panel-" + tab);
  const link = panel && $<HTMLElement | null>('[data-section-link="' + CSS.escape(key) + '"]', panel);
  link?.focus({ preventScroll: true });
}

for (const t of TABS) {
  t.addEventListener("click", () => selectTab(t));
  t.addEventListener("keydown", (e) => {
    const next = tabKey(TABS, TABS.indexOf(t), e.key);
    if (!next) return;
    e.preventDefault();
    selectTab(next, true);
  });
}
mountAllSections(() => writeAddress(onScreen, currentSection(onScreen)));
addEventListener("hashchange", openFromHash);
openFromHash();

// ---------- rendering ----------
// The entry lists every renderer in page order; the `ranks` ones also redraw when the leaderboard loads.
// `tables` wait while their tab is hidden (tabShown below); selectTab draws them when it opens.
export const RENDER: Record<"all" | "ranks" | "tables", (() => void)[]> = { all: [], ranks: [], tables: [] };
export const tabShown = (tab: string) => !$("#panel-" + tab).hidden;
export function renderAll() {
  for (const p of S.admin?.history || []) if (p.actorName) S.names.set(p.actorId, p.actorName);
  for (const p of [...S.leaderboard, ...(S.admin?.players || [])]) S.names.set(p.userId, p.displayName || p.username);
  for (const draw of RENDER.all) draw();
}
// Snapshots rebuild the tables; put keyboard focus back on the same row's button afterwards, and show `none` when
// there are no rows.
export function fillTable(id: string, rows: HTMLElement[], cols: number, none: string) {
  const tbody = $("#" + id + " tbody"),
    focused = document.activeElement;
  const key = focused instanceof HTMLElement && tbody.contains(focused) ? focused.dataset.key : undefined;
  tbody.replaceChildren(...(rows.length ? rows : [emptyRow(cols, none)]));
  if (key) $<HTMLButtonElement | null>('[data-key="' + CSS.escape(key) + '"]', tbody)?.focus();
}
export function nameOf(id: string | undefined) {
  if (!id) return "—";
  if (id === "system") return "System";
  if (S.session?.user?.id === id) return (S.session.user.displayName || S.session.user.login) + " (you)";
  return S.names.get(id) || "Twitch user " + id;
}

// ---------- loading ----------
export function gate(text: string, actions: Node[] = []) {
  $("#gate").hidden = false;
  $("#app").hidden = true;
  $("#gate-text").textContent = text;
  $("#gate-actions").replaceChildren(...actions);
  gateProof();
}
// the gate shows the arena these controls run, live: whether duels are on and who leads (public data only)
let proofLoaded = false;
async function gateProof() {
  if (proofLoaded || BARE) return;
  proofLoaded = true;
  const [st, lb] = await Promise.all([
    api("/api/state/" + CHANNEL),
    api("/api/leaderboard/" + CHANNEL + "?private=1").then((r) => parseAnswer(r, parseLeaderboard, "the leaderboard")),
  ]);
  if (!st.ok && !lb.ok) return;
  const ranked = lb.ok ? lb.data.filter((p) => p.wins + p.losses > 0).sort((a, b) => b.elo - a.elo) : [];
  const parts = [];
  if (st.ok) parts.push(st.data.paused || st.data.config?.enabled === false ? "duels are paused" : "duels are running");
  const top = ranked[0],
    n = ranked.length;
  if (lb.ok)
    parts.push(
      top
        ? `${n} ranked fighter${n === 1 ? "" : "s"}, ${top.displayName || top.username} leads at ${top.elo} Elo`
        : "no ranked duels yet",
    );
  const p = $("#gate-proof");
  p.textContent = `Right now in ${CHANNEL}'s arena: ${parts.join("; ")}.`;
  p.hidden = false;
}
let asked = 0,
  drawn = 0;
export async function load(prefetched?: ReturnType<typeof api>) {
  const ask = ++asked;
  const r = parseAnswer(await (prefetched ?? api("/api/admin/" + CHANNEL)), parseAdmin, "the arena state");
  if (ask < drawn) return true; // a newer answer is already on screen
  if (r.status === 401 || r.status === 403)
    return gate("Your access changed: " + errorText(r) + ". Reload to check again.", [
      h("button", { class: "btn", type: "button", onclick: () => location.reload() }, "Reload"),
    ]);
  if (!r.ok) {
    setStatus(actionStatus, "Couldn't load the arena: " + errorText(r), "error");
    return false;
  }
  drawn = ask;
  S.admin = r.data;
  renderAll();
  return true;
}
export async function loadLeaderboard() {
  const r = parseAnswer(await api("/api/leaderboard/" + CHANNEL + "?private=1"), parseLeaderboard, "the leaderboard");
  if (r.ok) S.leaderboard = r.data;
  if (S.admin) for (const draw of RENDER.ranks) draw();
}

// ---------- actions ----------
export const post = (body: Record<string, unknown>) => api("/api/admin/" + CHANNEL, { method: "POST", body });
export async function act(
  action: string,
  payload?: unknown,
  { confirmText, button, done }: { confirmText?: string | undefined; button?: HTMLButtonElement; done?: string } = {},
) {
  if (confirmText && !confirm(confirmText)) return null;
  if (button) button.disabled = true;
  setStatus(actionStatus, "Working…");
  const r = await post(payload === undefined ? { action } : { action, payload });
  if (button) button.disabled = false;
  if (!r.ok) {
    setStatus(actionStatus, "That didn't work: " + errorText(r), "error");
    return r;
  }
  setStatus(actionStatus, done || "Done.", "ok");
  await load();
  await loadLeaderboard();
  return r;
}

// ---------- live updates ----------
let roomFullCount = 0; // room-full closes in a row, see room-full.ts
let openedAt = 0; // when the live socket last opened, 0 while closed
let retryTimer: ReturnType<typeof setTimeout> | undefined; // the pending reconnect

export function connectLive() {
  clearTimeout(retryTimer); // turning PixFray back on may connect during a wait: one socket at a time
  let ws;
  try {
    ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/api/live/" + CHANNEL);
  } catch {
    return;
  }
  S.socket = ws;
  ws.onopen = () => {
    S.retry = 0;
    openedAt = Date.now();
  };
  ws.onmessage = (event) => {
    let frame: unknown;
    try {
      frame = JSON.parse(event.data);
    } catch {
      return warnOnce("an arena frame", "not JSON");
    }
    // events and looks pushes also arrive here; this page reads only snapshots
    if (!isObject(frame) || frame.type !== "snapshot") return;
    const parsed = parseAdminSnapshot(frame);
    if (!parsed.ok) return warnOnce("an arena snapshot", parsed.error);
    const snap = parsed.value;
    if (!S.admin || snap.revision <= S.admin.revision) return;
    const versionChanged = snap.configVersion !== S.admin.configVersion;
    const chatChanged = Boolean(snap.chat?.connected) !== Boolean(S.admin.chatStatus?.connected);
    Object.assign(S.admin, {
      revision: snap.revision,
      paused: snap.paused,
      chat: snap.chat,
      chatStatus: {
        ...S.admin.chatStatus,
        connected: snap.chat?.connected,
        status: snap.chat?.status,
        lastNotificationAt: snap.chat?.lastSeen || S.admin.chatStatus?.lastNotificationAt,
      },
      config: snap.config,
      configVersion: snap.configVersion,
      round: snap.round,
      players: snap.players,
      duels: snap.duels,
      events: snap.events,
    });
    if (versionChanged || chatChanged) load();
    else renderAll();
  };
  ws.onclose = ({ code }) => {
    S.socket = null;
    if (openedAt && Date.now() - openedAt >= ROOM_FULL_RESET_MS) roomFullCount = 0;
    openedAt = 0;
    if (code === ROOM_FULL_CODE) {
      retryTimer = setTimeout(connectLive, roomFullWaitMs(roomFullCount++));
      return;
    }
    const wait = Math.min(30000, 1000 * 2 ** S.retry++);
    retryTimer = setTimeout(connectLive, wait);
  };
}
