import {
  isArenaChat,
  isObject,
  parseArenaEvent,
  parseArenaSnapshot,
  parseLooksMessage,
  parseBossShow,
  parseLootShow,
  warnOnce,
} from "./parse.ts";
import type { ArenaChat, ArenaEvent, ArenaSnapshot, BossShow, LooksMessage, LootShow } from "./parse.ts";
import { channelKey } from "./text.ts";
import { ROOM_FULL_CODE, ROOM_FULL_RESET_MS, roomFullWaitMs } from "./room-full.ts";

type SnapshotMeta = { revision: number | null; source: string };
type ArenaStatus = {
  state: string;
  message?: string | undefined;
  revision?: number | null;
  retryInMs?: number;
  transport?: string;
  chat?: ArenaChat | null | undefined;
  lastSeen?: number | undefined;
};
// an /api/state answer the page already has, and the local time it arrived
export type FirstState = { state: unknown; at: number };
type ArenaClientOptions = {
  channel: string;
  role?: string;
  // the overlay's per-channel key: sent with role=overlay so the room can give the streamer's OBS a protected slot
  key?: string;
  // the page's own first /api/state read (see readFirst); undefined makes the client read the state itself
  first?: FirstState | undefined;
  onSnapshot?: (snapshot: ArenaSnapshot, meta: SnapshotMeta) => void;
  onEvent?: (event: ArenaEvent) => void;
  onLooks?: (message: LooksMessage) => void;
  onLoot?: (loot: LootShow) => void;
  onBoss?: (boss: BossShow) => void;
  onWelcome?: () => void;
  onDrop?: () => void;
  onStatus?: (status: ArenaStatus) => void;
  pingMs?: number;
  watchdogMs?: number;
  fetchImpl?: typeof fetch;
  WebSocketImpl?: new (url: string) => WebSocket;
};

const MAX_SEEN_EVENTS = 2000;
const MAX_RETRY_MS = 30_000;
const ANSWER_MS = 10_000; // the last part of watchdogMs: how long the room has to answer the watchdog's own ping
const FIRST_FRAME_MS = 1500; // reconnect fallback: a new socket that sends no snapshot by then gets one HTTP read

function revisionOf(value: unknown) {
  const revision = Number(isObject(value) ? value.revision : undefined);
  return Number.isFinite(revision) && revision >= 0 ? revision : null;
}

/** Read-only client for the channel arena stream: the backend owns every profile, health value, event and rating. */
export function createArenaClient({
  channel,
  role = "", // 'overlay' lets the admin page count open OBS overlays
  key = "",
  first,
  onSnapshot = () => {},
  onEvent = () => {},
  onLooks = () => {}, // {type:'looks'} pushes: saved fighters changed for viewers the snapshot doesn't list
  onLoot = () => {}, // the loot drop, in local time: from {type:'loot'} pushes and each snapshot's loot
  onBoss = () => {}, // the chat boss, in local time: from {type:'boss'} pushes and each snapshot's boss
  onWelcome = () => {}, // {type:'welcome'}: this is the channel's first OBS overlay on an empty stage (overlay-welcome.ts)
  // A dropped snapshot may come from a newer server than this client reads; the overlay then asks for its page again.
  onDrop = () => {},
  onStatus = () => {},
  // A socket can go half open: the network dropped but no close event came, so the overlay would freeze on its last
  // picture. The client sends "ping" every pingMs and the room's auto-response answers "pong" without waking it, so a
  // socket with no message at all for watchdogMs is dead and gets replaced. 0 turns either off (the
  // watchdog still sends its own ping). A hidden page (an OBS source whose scene is off) can run its timers as rarely as
  // once a minute, so silence alone may just mean no ping went out: the watchdog sends one itself and waits ANSWER_MS
  // for the answer before it replaces the socket. watchdogMs must be 0 or more than ANSWER_MS.
  pingMs = 20_000,
  watchdogMs = 45_000,
  fetchImpl = (...args: Parameters<typeof fetch>) => fetch(...args),
  // Called with `new`, so this must be a plain function (an arrow function throws "is not a constructor").
  // as: a plain function that returns an object works with `new`, which TypeScript only allows for a construct signature
  WebSocketImpl = function (url: string) {
    return new WebSocket(url);
  } as unknown as new (url: string) => WebSocket,
}: ArenaClientOptions) {
  const normalizedChannel = channelKey(channel);
  if (!normalizedChannel) throw new Error("Invalid arena channel");

  let stopped = false;
  let socket: WebSocket | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryAttempt = 0;
  let roomFullCount = 0; // room-full closes in a row; see scheduleReconnect
  let openedAt = 0; // when the current socket opened, 0 until it does
  let revision: number | null = null;
  let generation = 0;
  let opened = false; // a socket has opened at least once (see onopen)
  let firstFailed = false; // the first read gave no snapshot
  let firstFrameTimer: ReturnType<typeof setTimeout> | null = null; // reconnect fallback read if no snapshot frame arrives
  const seenEventIds = new Set<string>();
  // Server clock minus local clock, from the latest snapshot. Server times are shifted into local time on arrival,
  // because the overlay compares them with Date.now() and a PC clock can be off by many seconds.
  let clockOffset = 0;
  const local = (value: number) => (value > 0 ? value - clockOffset : value);
  function localEvent(event: ArenaEvent): ArenaEvent {
    if (!clockOffset) return event;
    const out = { ...event };
    if (out.at !== undefined) out.at = local(out.at);
    if (out.respawnAt) out.respawnAt = local(out.respawnAt);
    return out;
  }
  function localChat(chat: ArenaChat | null | undefined) {
    return chat && { ...chat, lastSeen: chat.lastSeen === undefined ? undefined : local(chat.lastSeen) };
  }
  function localSnapshot(snapshot: ArenaSnapshot): ArenaSnapshot {
    if (snapshot.serverNow !== undefined) clockOffset = snapshot.serverNow - Date.now();
    if (!clockOffset) return snapshot;
    return {
      ...snapshot,
      chat: localChat(snapshot.chat),
      players: snapshot.players?.map((p) => (p.respawnAt ? { ...p, respawnAt: local(p.respawnAt) } : p)),
      events: snapshot.events?.map(localEvent),
    };
  }

  function clearFirstFrame() {
    clearTimeout(firstFrameTimer!); // clearTimeout(null) does nothing
    firstFrameTimer = null;
  }

  function status(state: string, detail: Omit<ArenaStatus, "state"> = {}) {
    if (!stopped) onStatus({ state, ...detail });
  }

  function rememberEvent(event: ArenaEvent) {
    const id = event.id;
    if (id === undefined || id === "") return true;
    if (seenEventIds.has(id)) return false;
    seenEventIds.add(id);
    if (seenEventIds.size > MAX_SEEN_EVENTS) {
      const oldest = seenEventIds.values().next().value;
      seenEventIds.delete(oldest!); // over MAX_SEEN_EVENTS entries, so a first one exists
    }
    return true;
  }

  /** The snapshot in a frame or an /api/state answer ({ snapshot }, { state } or the object itself), parsed;
   * undefined (after one warning) when it is dropped. */
  function parsedSnapshot(input: unknown) {
    const parsed = parseArenaSnapshot(isObject(input) ? (input.snapshot ?? input.state ?? input) : input);
    if (parsed.ok) return parsed.value;
    warnOnce("an arena snapshot", parsed.error);
    onDrop();
    return undefined;
  }

  /** Hands a newer snapshot to onSnapshot and its new events to onEvent; null when it is older than the last one. */
  function receiveSnapshot(raw: ArenaSnapshot, source: string) {
    clearFirstFrame(); // a valid snapshot arrived (socket or HTTP fallback), so no fallback read is needed
    const snapshot = localSnapshot(raw);
    const incomingRevision = revisionOf(snapshot);
    if (incomingRevision !== null && revision !== null && incomingRevision < revision) return null;
    if (incomingRevision !== null) revision = incomingRevision;
    onSnapshot(snapshot, { revision, source });
    for (const event of snapshot.events ?? []) if (rememberEvent(event)) onEvent(event);
    if (raw.loot !== undefined) receiveLoot(raw.loot);
    if (raw.boss !== undefined) receiveBoss(raw.boss);
    return snapshot;
  }

  function receiveLoot(value: unknown) {
    const loot = parseLootShow(value);
    if (!loot.ok) return warnOnce("a loot drop", loot.error);
    onLoot({ ...loot.value, openedAt: local(loot.value.openedAt), closesAt: local(loot.value.closesAt) });
  }

  function receiveBoss(value: unknown) {
    const boss = parseBossShow(value);
    if (!boss) return warnOnce("a chat boss", "a boss field has the wrong type");
    onBoss({ ...boss, openedAt: local(boss.openedAt), closesAt: local(boss.closesAt) });
  }

  async function fetchSnapshot(reason: string): Promise<boolean> {
    const controller = new AbortController();
    const activeGeneration = generation;
    try {
      const response = await fetchImpl(`/api/state/${encodeURIComponent(normalizedChannel)}`, {
        cache: "no-store",
        headers: { accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Arena state HTTP ${response.status}`);
      const payload: unknown = await response.json();
      if (stopped || activeGeneration !== generation) return false;
      const snapshot = parsedSnapshot(payload);
      if (!snapshot) return false;
      receiveSnapshot(snapshot, `http:${reason}`);
      return true;
    } catch (error: any) {
      // any: whatever was thrown; ?. reads its name and message when it has them
      if (stopped || activeGeneration !== generation || error?.name === "AbortError") return false;
      status("offline", { message: error?.message || "Arena state unavailable", revision });
      return false;
    }
  }

  // The first read. With `first` the overlay's channel-off check already fetched the state, so the snapshot comes from
  // that answer, aged by the time since it arrived. A socket that opens gets its snapshot at once (the room sends it on
  // every accepted socket), so the client reads again after a connect only when the first read failed.
  async function readFirst() {
    let success = false;
    if (first) {
      try {
        const snapshot = parsedSnapshot(first.state);
        if (snapshot) {
          const age = Date.now() - first.at;
          receiveSnapshot(
            snapshot.serverNow === undefined ? snapshot : { ...snapshot, serverNow: snapshot.serverNow + age },
            "http:initial",
          );
          success = true;
        }
      } catch {
        success = false;
      }
    } else {
      success = await fetchSnapshot("initial");
    }
    if (stopped) return;
    firstFailed = !success;
    if (firstFailed && opened && generation === 1 && revision === null) void fetchSnapshot("connect");
  }

  // A room-full close waits 30-300 s (see room-full.ts) and leaves retryAttempt alone; other closes back off from 500 ms.
  function scheduleReconnect(
    activeSocket: WebSocket | null,
    detail: Omit<ArenaStatus, "state"> = {},
    roomFull = false,
  ) {
    if (stopped || socket !== activeSocket || retryTimer) return;
    let retryInMs: number;
    if (roomFull) {
      retryInMs = roomFullWaitMs(roomFullCount++);
    } else {
      const base = Math.min(MAX_RETRY_MS, 500 * 2 ** Math.min(retryAttempt++, 6));
      retryInMs = Math.min(MAX_RETRY_MS, base + Math.floor(Math.random() * Math.min(500, base / 3)));
    }
    status("reconnecting", { retryInMs, revision, ...detail });
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, retryInMs);
  }

  function sendPing() {
    if (socket?.readyState !== 1) return;
    try {
      socket.send("ping");
    } catch {
      /* the watchdog notices */
    }
  }
  let watchdog: ReturnType<typeof setTimeout> | null = null;
  function armWatchdog() {
    clearTimeout(watchdog!); // clearTimeout(null) does nothing
    watchdog = stopped || !(watchdogMs > 0) ? null : setTimeout(watchdogAsk, watchdogMs - ANSWER_MS);
  }
  function watchdogAsk() {
    sendPing();
    watchdog = setTimeout(watchdogTick, ANSWER_MS); // any message clears it (handleMessage)
  }
  // Drop the current socket without waiting for its close event and open a fresh one now.
  function reconnectNow() {
    const old = socket;
    socket = null; // its late close event is then ignored
    clearFirstFrame();
    clearTimeout(retryTimer!); // clearTimeout(null) does nothing
    retryTimer = null;
    retryAttempt = 0;
    try {
      old?.close();
    } catch {
      /* already gone */
    }
    connect();
  }
  function watchdogTick() {
    watchdog = null;
    if (stopped) return;
    if (retryTimer) return armWatchdog(); // already reconnecting
    status("reconnecting", { message: "Arena stream went silent; reconnecting", revision });
    reconnectNow();
  }
  let pinger: ReturnType<typeof setInterval> | null = null;
  function startPing(activeSocket: WebSocket) {
    clearInterval(pinger!); // clearInterval(null) does nothing
    pinger =
      stopped || !(pingMs > 0)
        ? null
        : setInterval(() => {
            if (socket === activeSocket) sendPing();
          }, pingMs);
  }

  function handleMessage(data: unknown, activeSocket: WebSocket) {
    if (stopped || socket !== activeSocket) return;
    armWatchdog(); // any message shows the stream is alive
    if (typeof data !== "string" || data === "pong") return;
    let payload: unknown;
    try {
      payload = JSON.parse(data);
    } catch {
      warnOnce("an arena frame", "not JSON");
      return;
    }
    if (!isObject(payload)) {
      warnOnce("an arena frame", "not a JSON object");
      return;
    }

    if (payload.type === "loot") {
      receiveLoot(payload); // not a snapshot or an event either
      return;
    }
    if (payload.type === "boss") {
      receiveBoss(payload); // not a snapshot or an event either
      return;
    }
    if (payload.type === "welcome") {
      onWelcome();
      return;
    }
    if (payload.type === "looks") {
      // not a snapshot or an event: it carries no revision
      const looks = parseLooksMessage(payload);
      if (looks.ok) onLooks(looks.value);
      else warnOnce("a looks push", looks.error);
      return;
    }
    const hasSnapshotFields = ["players", "duels", "chat", "config", "events", "snapshot", "state"].some((key) =>
      Object.prototype.hasOwnProperty.call(payload, key),
    );
    if (
      payload.type === "event" ||
      payload.event ||
      (!hasSnapshotFields && payload.type && payload.type !== "snapshot")
    ) {
      const parsed = parseArenaEvent(isObject(payload.event) ? payload.event : payload);
      const chat = payload.chat;
      if (!parsed.ok || !isArenaChat(chat)) {
        warnOnce("an arena event", parsed.error || "chat has the wrong type");
        return;
      }
      const event = parsed.value;
      const eventRevision = revisionOf(payload) ?? revisionOf(event);
      if (eventRevision !== null && revision !== null && eventRevision < revision) return;
      if (eventRevision !== null) revision = Math.max(revision ?? 0, eventRevision);
      if (rememberEvent(event)) onEvent(localEvent(event));
      status("connected", { revision, chat: localChat(chat) });
      return;
    }

    const parsed = parsedSnapshot(payload);
    if (!parsed) return;
    // an older snapshot isn't shown, but its chat state still sets the status, as before
    const snapshot = receiveSnapshot(parsed, "websocket") ?? localSnapshot(parsed);
    status(snapshot.chat?.connected === false ? "degraded" : "connected", {
      revision,
      chat: snapshot.chat,
      lastSeen: snapshot.chat?.lastSeen,
    });
  }

  function connect() {
    if (stopped) return;
    clearFirstFrame();
    const activeGeneration = ++generation;
    socket = null;
    status("connecting", { revision });
    const protocol = location.protocol === "https:" ? "wss:" : "ws:",
      query = role === "overlay" ? "?role=overlay" + (key ? "&key=" + encodeURIComponent(key) : "") : "";
    const url = `${protocol}//${location.host}/api/live/${encodeURIComponent(normalizedChannel)}${query}`;
    let activeSocket: WebSocket;
    try {
      activeSocket = new WebSocketImpl(url);
    } catch (error: any) {
      // any: whatever was thrown; ?. reads its message when it has one
      status("offline", { message: error?.message || "Arena websocket unavailable", revision });
      scheduleReconnect(null, { message: error?.message });
      return;
    }
    socket = activeSocket;
    armWatchdog();

    activeSocket.onopen = () => {
      if (stopped || socket !== activeSocket || generation !== activeGeneration) {
        activeSocket.close();
        return;
      }
      opened = true;
      retryAttempt = 0;
      openedAt = Date.now();
      startPing(activeSocket);
      status("connected", { revision, transport: "websocket" });
      // The room sends its full snapshot on every accepted socket (server/channel.ts upgrade), so a fresh load and
      // every reconnect are covered by the socket's first frame. Read again only when the first read failed, or as a
      // fallback when a reconnect socket's first snapshot does not arrive within FIRST_FRAME_MS.
      if (firstFailed) void fetchSnapshot("connect");
      else if (activeGeneration > 1) {
        clearFirstFrame();
        firstFrameTimer = setTimeout(() => {
          firstFrameTimer = null;
          if (stopped || socket !== activeSocket || generation !== activeGeneration) return;
          void fetchSnapshot("connect");
        }, FIRST_FRAME_MS);
      }
    };
    activeSocket.onmessage = ({ data }) => handleMessage(data, activeSocket);
    activeSocket.onerror = () => {
      if (!stopped && socket === activeSocket) status("degraded", { message: "Arena stream interrupted", revision });
    };
    activeSocket.onclose = ({ code }) => {
      if (stopped || socket !== activeSocket) return;
      clearFirstFrame();
      if (openedAt && Date.now() - openedAt >= ROOM_FULL_RESET_MS) roomFullCount = 0;
      openedAt = 0;
      if (code === ROOM_FULL_CODE) {
        scheduleReconnect(activeSocket, { message: "Arena room is full; waiting before reconnecting" }, true);
        return;
      }
      scheduleReconnect(activeSocket);
    };
  }

  connect();
  void readFirst();

  return {
    get revision() {
      return revision;
    },
    disconnect() {
      if (stopped) return;
      stopped = true;
      generation++;
      // clearTimeout(null) and clearInterval(null) do nothing
      clearTimeout(retryTimer!);
      retryTimer = null;
      clearFirstFrame();
      clearTimeout(watchdog!);
      watchdog = null;
      clearInterval(pinger!);
      pinger = null;
      const activeSocket = socket;
      socket = null;
      activeSocket?.close();
      onStatus({ state: "offline", message: "Arena disconnected", revision });
    },
  };
}
