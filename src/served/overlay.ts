// The OBS overlay entry (overlay.html loads overlay.js?v=): checks the channel is on, loads the characters, then starts
// drawing and the chat and arena connections. The modules beside it hold the pieces (docs/CONTRACTS.md section 8).
import {
  arena,
  arenaDemo,
  arenaEnabled,
  channel,
  configure,
  debug,
  demo,
  findPlayer,
  meetPoints,
  overlayHidden,
  players,
  profilesById,
  replayRatings,
  replays,
  resize,
  stage,
  stageCap,
  switches,
} from "./overlay-stage.ts";
import { addCatalog, fighterIds, ids, loadArenaCatalog } from "./overlay-sprites.ts";
import { banners, glows, push, sparks } from "./overlay-fx.ts";
import { liveAnnouncements, results } from "./overlay-duels.ts";
import { build, connect, ownVersion, updateStatus, watchBuild } from "./overlay-sync.ts";
import type { FirstState } from "./arena-client.ts";
import { nameColor, startDrawing } from "./overlay-draw.ts";
import { lootDebug } from "./overlay-loot.ts";
import { bossDebug } from "./overlay-boss.ts";

// The server's reason when the channel is off ('paused' | 'not_enabled'); '' (any other answer) lets the overlay run.
// The same answer is the arena's first snapshot, so an ok answer comes back as `first` and the client does not read again.
async function readChannel(): Promise<{ off: string; first?: FirstState }> {
  try {
    // no-store: the answer is the arena's first snapshot, so a cached copy would start the overlay on old state
    const r = await fetch(`/api/state/${channel}`, { cache: "no-store", headers: { Accept: "application/json" } });
    if (r.status === 403) return { off: String((await r.json())?.off || "") };
    if (!r.ok) return { off: "" };
    return { off: "", first: { state: await r.json(), at: Date.now() } };
  } catch {
    return { off: "" }; // the client asks for the state itself
  }
}

// A channel that is off shows nothing and checks again every 5 minutes, so turning it back on needs no OBS refresh.
// One never set up (often a typo in the link) says so for a minute once per OBS session: seen in the preview, not on stream.
function showOff(off: string) {
  const status = document.querySelector("#status");
  let told: boolean;
  try {
    told = sessionStorage.getItem("pixfray:off-told") === channel;
    sessionStorage.setItem("pixfray:off-told", channel);
  } catch {
    told = false;
  }
  if (off === "not_enabled" && status && !told) {
    status.textContent = `PixFray isn't set up for "${channel}". Check the channel name in this OBS link, or set it up at ${location.host}/start`;
    setTimeout(() => {
      status.textContent = "";
    }, 60_000);
  }
  setTimeout(() => location.reload(), 300_000);
}

function exposeDebug() {
  window.__arenaMove = (userId, x) => {
    const p = findPlayer(String(userId));
    if (p) p.x = x;
  }; // tests: place fighters
  window.__arenaDebug = () => ({
    revision: arena.revision,
    paused: arena.paused,
    chat: arena.chat,
    profiles: profilesById.size,
    duels: arena.duels,
    replays: [...replays.values()],
    players: [...players.values()].map((p) => ({
      userId: p.userId,
      label: p.label,
      color: p.color,
      nameColor: nameColor(p.color),
      avatar: p.renderAvatar,
      elo: p.arenaProfile?.elo,
      shownElo: replayRatings(p.userId)?.before ?? p.arenaProfile?.elo,
      x: Math.round(p.x),
      ko: p.koUntil > Date.now(),
      anim: p.anim && Date.now() < p.anim.until ? p.anim.kind : "",
      grow: Math.round((p.grow || 1) * 100) / 100,
      shake: !!(p.shake && Date.now() < p.shake.until),
      die: p.die && Date.now() < p.die.until ? p.die.value : 0,
      float: p.floatText && Date.now() < p.floatText.until ? p.floatText.text : "",
      bubble: p.text && Date.now() < p.bubbleUntil ? p.text : "",
    })),
    announce: arena.announce,
    cap: arena.cap,
    stageCap: stageCap(), // arena.cap, or fewer when the stage is too narrow for them all
    build: build.first,
    staleBuild: build.stale,
    shown: !overlayHidden(),
    fx: switches.overlayFx ? "on" : "off",
    glows: glows.length,
    sparks: sparks.length,
    push: !!push,
    announcement: liveAnnouncements()
      .map((a) => a.text)
      .join(" | "),
    meets: [...meetPoints.values()].map((m) => Math.round(m.x)),
    gaps: [...meetPoints.values()].map((m) => Math.round(m.gap)),
    ownVersion,
    buildChanged: build.changed,
    banners: banners.filter((b) => Date.now() < b.until).map((b) => b.text),
    results: results.map((r) => ({ ...r })),
    loot: lootDebug(),
    boss: bossDebug(),
  });
}

async function start() {
  if (!stage) return;
  await configure();
  // the arena catalog already holds the built-ins, so start it beside the channel read; off channels don't wait for it
  const arenaCatalog = arenaEnabled && !arenaDemo ? loadArenaCatalog() : null;
  const { off, first } = demo ? { off: "", first: undefined } : await readChannel();
  if (off) return showOff(off);
  addEventListener("resize", resize);
  resize();
  // the bundled list fills in when the channel's catalog failed, or came without the built-ins (the server couldn't read them)
  if (arenaCatalog) await arenaCatalog;
  if (!fighterIds().length && !(await addCatalog("./assets/characters.json")))
    updateStatus("Using fallback characters");
  ids.push(...fighterIds());
  watchBuild();
  startDrawing();
  connect(first);
  if (debug && arenaEnabled) exposeDebug();
  updateStatus();
}
start().catch((error) => {
  const status = document.querySelector<HTMLElement>("#status");
  if (status) {
    status.hidden = false;
    status.textContent = `Overlay error: ${error.message}`;
  }
});
