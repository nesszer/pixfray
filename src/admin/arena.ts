// The Live and Players tabs: the summary and stats, open duels, who is in the arena, ranks and the arena actions.
import { errorText, h, $, setStatus, seconds, timeAgo, on, onSubmit, busy, button, row, CHANNEL } from "../ui.ts";
import type { AdminPlayer, LeaderRow } from "../parse.ts";
import { duelInactivityMs } from "../../server/model.ts";
import { OVERLAY_SWITCHES, settingOn } from "../served/switches.ts";
import type { SwitchEntry } from "../served/switches.ts";
import {
  S,
  admin,
  access,
  liveChat,
  OPEN,
  mayBroadcast,
  broadcasterHere,
  nameOf,
  act,
  post,
  load,
  loadLeaderboard,
  openTabSection,
  fillTable,
  tabShown,
} from "./state.ts";
import { setSliderSaving, syncSizeControl } from "./picks.ts";
import { renderControlRoom } from "./control-room.ts";
import { currentSection, onSectionChange } from "./sections.ts";

export function renderSummary() {
  const a = admin(),
    c = a.config,
    open = a.duels.filter((d) => OPEN.has(d.status)),
    shownSwitch = OVERLAY_SWITCHES.find((s) => s.key === "overlayShown") ?? OVERLAY_SWITCHES[0],
    overlayShown = settingOn(c.overlayShown, shownSwitch);
  const chat = liveChat(a),
    health = chatHealth();
  // resetting all ranks and moving chat from another site are the broadcaster's (server/worker.ts)
  $("#reset-all-ranks").hidden = !mayBroadcast();
  const role = broadcasterHere() ? "the broadcaster" : access().owner ? "the site owner" : "a moderator";
  $("#meta").textContent = `Signed in as ${role}.`;
  const waiting = c.enabled && !health.ok;
  $("#summary-title").textContent = !c.enabled
    ? "Duels are paused by a moderator"
    : waiting
      ? health.title
      : "Duels are live";
  $("#summary-text").textContent = !c.enabled
    ? "Chat commands are ignored until duels are turned back on."
    : waiting
      ? health.text + (chat.lastRevocationReason ? " Twitch revoked access: " + chat.lastRevocationReason + "." : "")
      : `${open.length} of ${c.maxDuels} duel slots in use, ${a.players.length} viewers in the arena.`;
  const toggle = $("#toggle-duels");
  toggle.textContent = c.enabled ? "Pause duels" : "Turn duels on";
  // while chat is offline the fix is the main action: Connect chat right here where Twitch chat applies, else the Stream setup tab
  const connectHere = waiting && !chat.connected && !$("#chat-box").hidden;
  $("#summary-connect").hidden = !connectHere;
  $("#open-chat-setup").hidden = !waiting;
  $("#open-chat-setup").className = "btn" + (connectHere ? "" : " btn-primary");
  toggle.classList.toggle("btn-primary", !waiting);
  $("#stats").replaceChildren(
    stat(
      "Duels",
      !c.enabled ? "Paused" : waiting ? "Waiting" : "On",
      !c.enabled ? "down" : waiting ? "" : "up",
      !c.enabled ? "commands ignored" : waiting ? "for chat" : "accepting commands",
    ),
    stat(health.label, health.value, health.ok ? "up" : "down", health.note),
    stat("Open duels", open.length + " / " + c.maxDuels),
    stat("In the arena", a.players.length),
  );
  $("#overlay-hidden-note").hidden = overlayShown;
  if (overlayShown) setStatus($("#show-overlay-status"), "");
  const cap = $<HTMLInputElement>("#cap");
  if (document.activeElement !== cap) cap.value = String(c.maxOnStream || 50);
  syncAnnounce();
  // Keep the slider on the saved config unless the user is editing it or a size save is in flight.
  syncSizeControl(String(c.overlaySize ?? 60));
  // no focus guard here: a checkbox saves the moment it flips, so there is no half-made edit to keep. A switch
  // disabled for its own save keeps the flip the user made until the snapshot says whether it was saved.
  for (const s of OVERLAY_SWITCHES) {
    const input = $<HTMLInputElement>("#" + switchId(s.key));
    if (!input.disabled) input.checked = settingOn(c[s.key], s);
  }
}
// Where chat comes from and whether it works: the PixFray bot reads Twitch chat, so Twitch chat being connected is the signal.
function chatHealth():
  | { ok: false; label: string; value: string; note: string; title: string; text: string }
  | { ok: true; label: string; value: string; note: string } {
  const c = liveChat(admin());
  if (!c.connected)
    return {
      ok: false,
      label: "Chat",
      value: "Not connected",
      note: "no chat source",
      title: "Waiting for chat",
      text: "Duels start when chat is connected. Connect chat on the Stream setup tab.",
    };
  const last = c.lastNotificationAt ?? c.lastSeen;
  return {
    ok: true,
    label: "Twitch chat",
    value: "Connected",
    note: last ? "last message " + timeAgo(last) : "no messages yet",
  };
}
function stat(label: string, value: string | number, cls = "", delta?: string) {
  const word = typeof value === "string" && !/\d/.test(value); // "Not connected" reads smaller than a number, on one line
  return h(
    "div",
    { class: "stat" },
    h("div", { class: "label" }, label),
    h("div", { class: "value" + (word ? " word" : "") }, value),
    delta ? h("div", { class: "delta " + cls }, delta) : null,
  );
}
function hp(value: number, max: number, who?: string) {
  const pct = Math.max(0, Math.min(100, Math.round((value / max) * 100)));
  return h(
    "span",
    { class: "hp" },
    h("span", { class: "track", "aria-hidden": "true" }, h("i", { style: { "--v": pct + "%" } })),
    h("span", { class: "num" }, (who ? who + " " : "") + value + " / " + max),
  );
}
const who = (p: AdminPlayer | LeaderRow) => p.displayName || p.username;

export function renderDuels() {
  const now = Date.now(),
    a = admin();
  const rows = a.duels
    .filter((d) => OPEN.has(d.status))
    .map((d) => {
      const max = (id: string) => d.maxHp?.[id] || d.rules?.maxHp || a.config.maxHp;
      const fighting = d.status === "active",
        names = nameOf(d.a) + " vs " + nameOf(d.b);
      const left = fighting
        ? Math.max(0, (d.lastActionAt || d.startedAt || 0) + duelInactivityMs(a.config, d) - now)
        : Math.max(0, d.expiresAt - now);
      return row(
        [
          names,
          h("span", { class: "badge" + (fighting ? " positive" : "") }, fighting ? "Fighting" : "Waiting for accept"),
          fighting
            ? h(
                "div",
                {},
                h("div", {}, hp(d.hp?.[d.a] ?? max(d.a), max(d.a), nameOf(d.a))),
                h("div", {}, hp(d.hp?.[d.b] ?? max(d.b), max(d.b), nameOf(d.b))),
              )
            : "—",
          d.round || "—",
          (fighting ? "idle cancel in " : "expires in ") + seconds(Math.round(left / 1000) * 1000),
          button(
            "Cancel duel",
            (b) =>
              act(
                "cancelDuel",
                { duelId: d.id },
                {
                  button: b,
                  confirmText: "Cancel " + names + " without scoring?",
                  done: "Duel cancelled without scoring.",
                },
              ),
            { "data-key": "cancel:" + d.id, "aria-label": "Cancel duel " + names },
          ),
        ],
        [3],
      );
    });
  fillTable("duels", rows, 6, "No open duels. Viewers start one with !fight @viewer.");
}
export function renderPlayers() {
  if (!tabShown("players")) return;
  const now = Date.now(),
    a = admin(),
    // A fighter in a duel has its vitality max HP there.
    max = (userId: string) =>
      a.duels.find((d) => OPEN.has(d.status) && d.maxHp?.[userId])?.maxHp?.[userId] || a.config.maxHp;
  const rows = a.players.map((p) =>
    row(
      [
        [
          h("span", { style: { color: p.color }, "aria-hidden": "true" }, "■ "),
          who(p),
          p.registered ? null : h("span", { class: "muted" }, " (no profile)"),
        ],
        p.respawnAt > now ? h("span", { class: "badge negative" }, "Knocked out") : hp(p.hp, max(p.userId)),
        p.elo,
        p.wins,
        p.losses,
        timeAgo(p.lastSeen),
        removeButton(p, "remove:"),
      ],
      [2, 3, 4],
    ),
  );
  fillTable("players", rows, 7, "Nobody is in the arena. Characters appear after a viewer's first chat message.");
}
// Deleting a fighter's profile is the broadcaster's or the owner's (server/worker.ts), so a mod gets
// no button.
const removeButton = (p: AdminPlayer | LeaderRow, key: string) =>
  !mayBroadcast()
    ? ""
    : button(
        "Remove",
        (b) =>
          act(
            "removePlayer",
            { userId: p.userId },
            {
              button: b,
              confirmText:
                "Remove " +
                who(p) +
                " from the arena and delete their saved profile? Their open duels are cancelled without scoring.",
              done: "Viewer removed.",
            },
          ),
        { class: "btn btn-small btn-danger", "data-key": key + p.userId, "aria-label": "Remove " + who(p) },
      );
// The leaderboard and crown-out arrays keep their identity between snapshots, so only a new answer redraws them.
let lastRanks: LeaderRow[] | null = null,
  lastCrown: { userId: string; username: string; displayName: string }[] | null | undefined = null;
// An unmounted tab (a unit test's stub DOM) has no sections, so every section counts as shown.
const inSection = (tab: string, key: string) => {
  const open = currentSection(tab);
  return !open || open === key;
};
export function renderRanks() {
  if (!tabShown("players") || !inSection("players", "ranks")) return;
  const board = S.leaderboard;
  if (board === lastRanks) return;
  lastRanks = board;
  const rows = board.map((p, i) =>
    row(
      [
        i + 1,
        who(p),
        p.elo,
        p.wins,
        p.losses,
        p.dollars ?? 0,
        h(
          "div",
          { class: "toolbar" },
          button(
            "Reset rank",
            (b) =>
              act(
                "resetRank",
                { userId: p.userId },
                { button: b, confirmText: "Reset " + who(p) + "'s Elo, wins and losses?", done: "Rank reset." },
              ),
            { "data-key": "rank:" + p.userId, "aria-label": "Reset rank for " + who(p) },
          ),
          removeButton(p, "rank-remove:"),
        ),
      ],
      [0, 2, 3, 4, 5],
    ),
  );
  fillTable("ranks", rows, 7, "No saved profiles yet.");
}
// ---------- actions ----------
on("#toggle-duels", (b) => {
  const a = admin(),
    enabled = !a.config.enabled,
    open = a.duels.filter((d) => OPEN.has(d.status)).length;
  act(
    "config",
    { patch: { enabled }, baseVersion: a.configVersion, note: enabled ? "duels enabled" : "duels paused" },
    {
      button: b,
      confirmText:
        !enabled && open
          ? `Pause duels? The ${open} open duel${open === 1 ? "" : "s"} will be cancelled without scoring.`
          : undefined,
      done: enabled ? "Duels are on." : "Duels are paused. Open duels were cancelled without scoring.",
    },
  );
});
on("#show-overlay-now", async (b) => {
  const status = $("#show-overlay-status");
  setStatus(status, "Saving…");
  const r = await busy(b, () =>
    post({
      action: "config",
      payload: { patch: { overlayShown: true }, baseVersion: admin().configVersion, note: "overlay on" },
    }),
  );
  if (!r.ok) return setStatus(status, "Couldn't save: " + errorText(r) + ".", "error");
  setStatus(status, "");
  await load();
});
// The overlay switches (src/served/switches.ts) as rows in the Control room's Overlay box, built once here:
// "Show overlay on stream" stands on its own above the size picks, the rest follow under it. renderSummary sets each
// row from the channel config and a flip saves through saveSetting.
const switchId = (key: string) => "switch-" + key;
// The box says what each switch does in fewer words than its label; the status line and the version-history note
// (src/admin/rules.ts) keep the full label from switches.ts.
const SWITCH_ROW_TEXT: Record<string, string> = {
  overlayShown: "Show overlay on stream",
  overlayChatText: "Chat messages",
  overlayBubbles: "Win taunts",
};
const shownSwitch = OVERLAY_SWITCHES.find((s) => s.key === "overlayShown") ?? OVERLAY_SWITCHES[0];
function switchRow(s: SwitchEntry) {
  const id = switchId(s.key);
  const input = h("input", { id, type: "checkbox", role: "switch", checked: s.defaultOn });
  input.addEventListener("change", () =>
    saveSetting({
      status: $("#" + id + "-status"),
      lock: [input],
      restore: () => {
        input.checked = settingOn(admin().config[s.key], s);
      },
      patch: { [s.key]: input.checked },
      note: s.note + (input.checked ? " on" : " off"),
      done:
        (input.checked ? s.label + " on." : s.label + " off.") +
        " Open overlays change within seconds, no new link needed.",
    }),
  );
  return h(
    "div",
    { class: "cr-item" },
    h("label", { class: "cr-switch-row", for: id }, h("span", {}, SWITCH_ROW_TEXT[s.key] ?? s.label), input),
    h("p", { class: "status", id: id + "-status", role: "status" }),
  );
}
$("#cr-switch-shown").replaceChildren(switchRow(shownSwitch));
$("#cr-switch-rest").replaceChildren(...OVERLAY_SWITCHES.filter((s) => s.key !== shownSwitch.key).map(switchRow));
// The Banner picks are one segmented group in the same box.
const announceRadios = () => [
  ...$<HTMLElement>("#cr-announce").querySelectorAll<HTMLInputElement>('input[name="cr-announce"]'),
];
// The group follows the saved config unless a save is running: its radios are disabled then, and that pick is the
// one the snapshot must not undo.
function syncAnnounce() {
  const radios = announceRadios();
  if (radios.some((radio) => radio.disabled)) return;
  const want = admin().config.announce || "off";
  for (const radio of radios) radio.checked = radio.value === want;
}
$<HTMLElement>("#cr-announce").addEventListener("change", (e) => {
  // a radio group's change event always names the radio the user picked
  if (!(e.target instanceof HTMLInputElement)) return;
  saveSetting({
    status: $("#announce-status"),
    lock: announceRadios(),
    restore: syncAnnounce,
    patch: { announce: e.target.value },
    note: "announcements " + e.target.value,
    done:
      e.target.value === "off"
        ? "Announcements hidden on every overlay."
        : "Saved. Overlays show announcements within seconds.",
  });
});
// Announcements, character size and the on-screen limit live in the channel config: every open overlay picks a
// change up from its next snapshot. A failed save puts the control back to the saved value.
async function saveSetting(opts: {
  status: HTMLElement;
  lock: HTMLInputElement[]; // every control of the setting's row: a save in flight has nothing else to disable
  restore: () => void; // the control, or each radio of a group, back on the saved value
  patch: Record<string, unknown>;
  note: string;
  done: string;
}) {
  const { status, lock, restore, patch, note, done } = opts;
  setStatus(status, "Saving…");
  for (const control of lock) control.disabled = true;
  const r = await post({ action: "config", payload: { patch, baseVersion: admin().configVersion, note } });
  for (const control of lock) control.disabled = false;
  if (!r.ok) {
    setStatus(status, "Couldn't save: " + errorText(r) + ".", "error");
    restore();
    return;
  }
  setStatus(status, done, "ok");
  // Right even when the reload below fails. A new object: the Rules form compares its fields with the one it was built from.
  S.admin = { ...admin(), config: { ...admin().config, ...patch } };
  // The controls and the overlay picture both answer from this snapshot, so show it at once, then confirm with the reload.
  renderSummary();
  renderControlRoom();
  await load();
}
on<HTMLInputElement>(
  "#cap",
  (input) => {
    const value = Number(input.value),
      saved = () => String(admin().config.maxOnStream || 50);
    if (Number.isInteger(value) && value >= 15 && value <= 100)
      return saveSetting({
        status: $("#cap-status"),
        lock: [input],
        restore: () => {
          input.value = saved();
        },
        patch: { maxOnStream: value },
        note: "up to " + value + " on stream",
        done: "Saved. Overlays show up to " + value + " characters within seconds.",
      });
    setStatus($("#cap-status"), "Pick a whole number from 15 to 100.", "error");
    input.value = saved();
  },
  "change",
);
on<HTMLInputElement>(
  "#size",
  (input) => {
    const value = Number(input.value),
      saved = () => String(admin().config.overlaySize ?? 60);
    if (Number.isInteger(value) && value >= 24 && value <= 96) {
      return (async () => {
        setSliderSaving(true);
        try {
          await saveSetting({
            status: $("#size-status"),
            lock: [input],
            // the slider's own value is what the size picks and the "More" label read, so it is redrawn too
            restore: () => {
              input.value = saved();
              input.dispatchEvent(new Event("input"));
            },
            patch: { overlaySize: value },
            note: "character size " + value + "px",
            done: "Saved. Overlays resize to " + value + "px within seconds.",
          });
        } finally {
          setSliderSaving(false);
        }
      })();
    }
    setStatus($("#size-status"), "Pick a whole number from 24 to 96.", "error");
    input.value = saved();
    input.dispatchEvent(new Event("input"));
  },
  "change",
);
on("#open-chat-setup", () => openTabSection("chat", "steps", { focusTab: true }));
// [button, action, confirm text, done text]: the arena-wide resets.
const RESETS = [
  [
    "#reset-health",
    "resetHealth",
    "Put every viewer in the arena back to full health?",
    "Everyone in the arena is back to full health.",
  ],
  [
    "#reset-round",
    "resetRound",
    "Cancel every open duel without scoring and restart rounds at 1?",
    "Open duels cancelled; rounds restart at 1.",
  ],
  [
    "#reset-all-ranks",
    "resetAllRanks",
    "Reset Elo, wins and losses for every saved profile on " + CHANNEL + "? This can't be undone.",
    "All ranks reset.",
  ],
  [
    "#reset-all",
    "resetAll",
    "Remove every character from the arena and cancel all duels? Saved profiles and ranks stay.",
    "Arena cleared.",
  ],
] as const;
for (const [id, action, confirmText, done] of RESETS)
  on(id, (b) => act(action, undefined, { button: b, confirmText, done }));
const NAME = /^[a-z0-9_]{1,25}$/i;
const nameIn = (id: string) => $<HTMLInputElement>(id).value.trim().replace(/^@/, "");
// Mod gift: dollars to one saved fighter (server/room-economy.ts giftDollars). Negative takes them back.
onSubmit("#gift-form", async () => {
  const status = $("#gift-status"),
    username = nameIn("#gift-user"),
    amount = Number($<HTMLInputElement>("#gift-amount").value);
  if (!NAME.test(username)) return setStatus(status, "Type the viewer's Twitch name.", "error");
  if (!Number.isInteger(amount) || !amount || Math.abs(amount) > 10000)
    return setStatus(status, "Pick a whole number from -10000 to 10000, not 0.", "error");
  setStatus(status, "Saving…");
  const r = await busy($<HTMLButtonElement>("#gift-send"), () =>
    post({ action: "giftDollars", payload: { username, amount } }),
  );
  if (!r.ok) {
    const why =
      r.status === 404 ? `${username} has no saved fighter on ${CHANNEL}.` : `Couldn't gift: ${errorText(r)}.`;
    return setStatus(status, why, "error");
  }
  const gave = amount > 0 ? `Gave $${amount} to` : `Took $${-amount} from`;
  setStatus(status, `${gave} ${r.data.displayName || r.data.username}. They have $${r.data.dollars} now.`, "ok");
  $<HTMLInputElement>("#gift-amount").value = "";
  await loadLeaderboard();
});
// Pair reset: one pair's ranked duels this stream start over (server/room-economy.ts resetPair), like !resetpair in chat.
onSubmit("#pair-form", async () => {
  const status = $("#pair-status"),
    a = nameIn("#pair-a"),
    b = nameIn("#pair-b");
  if (!NAME.test(a) || !NAME.test(b)) return setStatus(status, "Type both viewers' Twitch names.", "error");
  if (a.toLowerCase() === b.toLowerCase()) return setStatus(status, "Pick two different viewers.", "error");
  setStatus(status, "Saving…");
  const r = await busy($<HTMLButtonElement>("#pair-send"), () => post({ action: "resetPair", payload: { a, b } }));
  if (!r.ok) {
    const missing = r.data?.missing || `${a} or ${b}`;
    const why =
      r.status === 404 ? `${missing} has no saved fighter on ${CHANNEL}.` : `Couldn't reset: ${errorText(r)}.`;
    return setStatus(status, why, "error");
  }
  const left =
    typeof r.data.left === "number" ? `${r.data.left} ranked duels left this stream.` : "no limit on this channel.";
  setStatus(status, `Reset ${r.data.a} and ${r.data.b}: ${left}`, "ok");
});
// The weekly crown race: who a mod took out of it (server/crown.ts setCrownOut), each with a way back in.
export function renderCrownOut() {
  if (!tabShown("players") || !inSection("players", "crown")) return;
  const out = admin().crownOut;
  if (out === lastCrown) return;
  lastCrown = out;
  const rows = (out || []).map((p) =>
    row([
      p.displayName || p.username,
      button("Put back", (b) => setCrownOut(b, p.username, false), {
        "data-key": "crown-in:" + p.userId,
        "aria-label": `Put ${p.displayName || p.username} back in the crown race`,
      }),
    ]),
  );
  fillTable("crown-out", rows, 2, "Nobody: every fighter is in the race.");
}
onSectionChange("players", (key) => {
  if (key === "ranks") renderRanks();
  if (key === "crown") renderCrownOut();
});
async function setCrownOut(b: HTMLButtonElement, username: string, out: boolean) {
  const status = $("#crown-out-status");
  setStatus(status, "Saving…");
  const r = await busy(b, () => post({ action: "crownOut", payload: { username, out } }));
  if (!r.ok) {
    const why =
      r.status === 404 ? `${username} has no saved fighter on ${CHANNEL}.` : `Couldn't save: ${errorText(r)}.`;
    return setStatus(status, why, "error");
  }
  setStatus(status, `${r.data.displayName} is ${out ? "out of" : "back in"} the crown race.`, "ok");
  if (out) $<HTMLInputElement>("#crown-out-user").value = "";
  admin().crownOut = r.data.crownOut;
  renderCrownOut();
}
onSubmit("#crown-out-form", async () => {
  const username = nameIn("#crown-out-user");
  if (!NAME.test(username)) return setStatus($("#crown-out-status"), "Type the viewer's Twitch name.", "error");
  await setCrownOut($<HTMLButtonElement>("#crown-out-send"), username, true);
});
// Countdown text in the duels table ages; refresh it every few seconds without refetching.
setInterval(() => {
  if (S.admin && !document.hidden) renderDuels();
}, 5000);
// The live socket brings duels, fighters and settings, but not how many overlays OBS has open. That count only comes
// with a reload, so the Control room asks for one every 10 s while it is on screen, as Stream setup does.
let deskRefreshing = false;
let deskRefetchedAt = 0;
setInterval(() => {
  if (!S.admin || document.hidden || deskRefreshing || $("#app").hidden || $("#panel-live").hidden) return;
  if (Date.now() - deskRefetchedAt < 10_000) return;
  deskRefetchedAt = Date.now();
  deskRefreshing = true;
  load().finally(() => (deskRefreshing = false));
}, 1000);
