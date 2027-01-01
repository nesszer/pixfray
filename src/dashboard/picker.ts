// /play/ (no ?channel=) asks which stream the viewer watches, so nobody saves a fighter on the wrong channel.
import { api, button, h, $, renderWho, signOut } from "../ui.ts";
import { parseAnswer, parseSession } from "../parse.ts";
import { CHARACTER_GROUPS } from "../character-groups.ts";
import site from "../../site.config.js";
import { channelDisplay, isKickChannel } from "../platform-ui.ts";
import { thumb } from "./thumb.ts";
import type { CatalogEntry } from "./thumb.ts";

/** A channel's top fighter on the /play/ picker (server/worker.ts PickerData). */
type TopRow = { username: string; displayName?: string; elo: number; avatar: string };
type PickerChannel = { login: string; top: TopRow[]; catalog?: CatalogEntry[] };

export async function pickChannel() {
  document.title = "PixFray: pick your stream";
  const [session, list] = await Promise.all([
    api("/api/session").then((r) => parseAnswer(r, parseSession, "the session")),
    api("/api/picker"),
  ]);
  // Signing in happens on a channel's page, so the picker shows only who is already signed in.
  if (session.ok && session.data.user) renderWho($<HTMLDivElement>("#who"), session.data, signOut);
  else $("#who").replaceChildren();
  // one request brings every channel's top fighters and the looks they wear (server/worker.ts picker())
  const picked: PickerChannel[] =
    list.ok && Array.isArray(list.data?.channels)
      ? list.data.channels
      : site.builtinChannels.map((login) => ({ login, top: [] }));
  const builtin: CatalogEntry[] = list.ok && Array.isArray(list.data?.catalog) ? list.data.catalog : [];
  const rows = picked.map(({ login: c, top, catalog = [] }) => {
    const crew = h("span", { class: "channel-crew", "aria-hidden": "true" }),
      meta = h("span", { class: "channel-meta" }),
      name = channelDisplay(c);
    const link = h(
      "a",
      { class: "channel", href: "/?channel=" + encodeURIComponent(c) },
      crew,
      h(
        "span",
        { class: "channel-text" },
        h(
          "span",
          { class: "channel-name" },
          name,
          isKickChannel(c) ? [" ", h("span", { class: "badge" }, "Kick")] : null,
        ),
        meta,
      ),
      h("span", { class: "channel-go" }, "Fight in " + name),
    );
    const byId = new Map([...builtin, ...catalog].map((e): [string, CatalogEntry] => [e.id, e]));
    channelRanks(c, link, crew, meta, top, byId);
    return h("li", { "data-login": c }, link);
  });
  $("#channel-list").replaceChildren(...rows);
  const input = $<HTMLInputElement>("#channel-q"),
    status = $("#channel-status"),
    full = list.ok && list.data?.full === true;
  const norm = (s: string) =>
    s
      .trim()
      .toLowerCase()
      .replace(/^@/, "")
      .replace(/^(https?:\/\/)?(www\.)?twitch\.tv\//, "")
      .replace(/^(https?:\/\/)?(www\.)?kick\.com\//, "")
      .replace(/[/?#].*$/, "");
  const filter = () => {
    const q = norm(input.value);
    let shown = 0;
    for (const li of rows) {
      const login = li.dataset.login || "";
      const hit = q ? login.includes(q) || channelDisplay(login).includes(q) : shown < SHOWN;
      li.hidden = !hit;
      shown += hit ? 1 : 0;
    }
    if (!q)
      status.replaceChildren(
        rows.length > SHOWN ? "Type a name to find the other " + (rows.length - SHOWN) + " channels." : "",
      );
    else if (shown) status.replaceChildren();
    else
      status.replaceChildren(
        ...(/^[a-z0-9_]{3,25}$/.test(q) ? notHere(q, full) : ["No channel with PixFray matches that name."]),
      );
  };
  input.addEventListener("input", filter);
  filter();
  // Enter opens the exact match, or the only one left.
  $("#channel-search").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = norm(input.value),
      visible = rows.filter((li) => !li.hidden);
    const go =
      visible.find((li) => {
        const login = li.dataset.login || "";
        return login === q || channelDisplay(login) === q;
      }) || (visible.length === 1 ? visible[0] : null);
    if (go) location.href = go.querySelector("a")!.href; // !: every row pickChannel builds holds its link
  });
}
// The search finds only channels with PixFray on; SHOWN rows show before typing, the rest are a search away.
const SHOWN = 8;
// A name not on this site gets this site's /start/ link, or, when the site is full, no invite.
function notHere(q: string, full: boolean) {
  const host = location.host,
    lead = h("strong", {}, q + " isn't on " + host + " yet.");
  if (full) return [lead, " This site is full right now; try again in a few days."];
  const link = location.origin + "/start/";
  const copy = button("Copy invite link", async (b) => {
    try {
      await navigator.clipboard.writeText(link);
      b.textContent = "Copied";
    } catch {
      b.textContent = "Copy the link by hand";
    }
  });
  return [lead, " Send them this link to set it up: ", h("a", { href: "/start/" }, host + "/start"), " ", copy];
}
// A row shows its top three fighters, walking while hovered or focused.
function channelRanks(
  channel: string,
  link: HTMLAnchorElement,
  crew: HTMLSpanElement,
  meta: HTMLSpanElement,
  rows: TopRow[],
  byId: Map<string, CatalogEntry>,
) {
  let lit = false;
  const hover = (fn: () => void, events = ["pointerenter", "focus"]) => {
    for (const ev of events) link.addEventListener(ev, fn);
  };
  hover(() => (lit = true));
  hover(() => (lit = false), ["pointerleave", "blur"]);
  const add = (entry: CatalogEntry, open = "") =>
    // not lazy: the island starting up holds back the observer, which left these blank for seconds
    crew.append(thumb(entry, 48, { anim: "walk", active: () => lit, lazy: false }, open));
  const top = rows[0];
  if (!top) {
    meta.textContent = "No ranked duels yet. The top spot is open.";
    // the open spot: a character picked from the channel name, so each empty channel brings a different one
    // as Iterable<string>: a Twitch login is ASCII, so spreading it by code point splits nothing
    const seed = [...(channel as Iterable<string>)].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 7);
    // [0]!: the first character group (people) is always there
    const people = new Set(CHARACTER_GROUPS[0]!.ids),
      all = [...byId.values()].filter((e) => people.has(e.id)),
      first = all[seed % Math.max(1, all.length)] || byId.values().next().value;
    if (!first) return;
    add(first, " is-open");
    return;
  }
  const name = top.displayName || top.username;
  meta.replaceChildren("Top fighter: " + name + " · ", h("span", { class: "nowrap" }, top.elo + " Elo"));
  for (const p of rows.slice(0, 3)) {
    const e = byId.get(p.avatar);
    if (e) add(e);
  }
}
