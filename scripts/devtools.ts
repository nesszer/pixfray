#!/usr/bin/env node
// Test-site tooling: bot fighters and scripted duels through the test site's fake chat. See docs/DEVTOOLS.md.
// Talks only to the test site (DEV_TOOLS_TOKEN exists only there) and never posts in Twitch chat.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import siteConfig from "../site.config.js";
import type { Snapshot } from "../server/model.ts";
import { terminalSafe } from "./lib/terminal-text.ts";
import { productionRefusal } from "./lib/staging-check.ts";

/** A test bot, as the devtools routes take a chatter. */
type Who = { userId: string; username: string; displayName: string };
/** ~/.pixfray/secrets.test.json, as far as devtools reads it. */
type Secrets = { DEV_TOOLS_TOKEN?: string };

// Real secrets stay outside the repo folder, in ~/.pixfray/ (docs/SELF_HOSTING.md).
const SECRETS = process.env.MINI_SECRETS || path.join(os.homedir(), ".pixfray", "secrets.test.json"); // DEV_TOOLS_TOKEN
const BASE = (process.env.MINI_DEVTOOLS_BASE || siteConfig.origins.test).replace(/\/$/, "");
const BOT_LETTERS = "abcd";
const SELF = "scripts/devtools.ts";

const argv = process.argv.slice(2);
const flags: Record<string, string | true> = {},
  args: string[] = [];
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i] ?? "",
    next = argv[i + 1],
    m = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
  if (!m) args.push(arg);
  else flags[m[1] ?? ""] = m[2] ?? (next !== undefined && !next.startsWith("--") ? (argv[++i] ?? "") : true);
}
const command = args.shift() || "help";
const CHANNEL = String(flags.channel || siteConfig.defaultChannel).toLowerCase();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fail(message: string): never {
  console.error("devtools: " + message);
  process.exit(1);
}
// JSON.parse is typed any; T names the shape of the file the caller reads.
function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
function secrets() {
  const s = readJson<Secrets>(SECRETS) || {};
  return { ...s, DEV_TOOLS_TOKEN: process.env.DEV_TOOLS_TOKEN || s.DEV_TOOLS_TOKEN };
}
const refusal = productionRefusal(BASE, siteConfig);
if (refusal) fail(refusal);

// ---- test site API (dev token): a GET, or a POST when there is a body (DELETE when asked) ----
async function site<T = unknown>(pathname: string, body?: unknown, verb?: "DELETE"): Promise<T> {
  const token = secrets().DEV_TOOLS_TOKEN;
  if (!token) fail(`DEV_TOOLS_TOKEN not found in ${path.basename(SECRETS)} or the environment`);
  const post = body !== undefined,
    method = verb || (post ? "POST" : "GET");
  const res = await fetch(BASE + pathname, {
    method,
    headers: { Authorization: "Bearer " + token, ...(post ? { "Content-Type": "application/json" } : {}) },
    ...(post ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  const shown = terminalSafe(typeof data === "string" ? data.slice(0, 200) : JSON.stringify(data));
  if (
    res.status === 409 &&
    typeof data === "object" &&
    data &&
    "reason" in data &&
    data.reason === "real_chat_connected"
  )
    fail(
      `${CHANNEL} is on real Twitch chat, so fake chat refuses it (409 real_chat_connected); ` +
        "pick a channel whose chat is off with --channel, or disconnect chat on the admin page",
    );
  if (!res.ok) fail(`${method} ${pathname} -> ${res.status} ${shown}`);
  return data as T; // the route's JSON answer; each caller names the fields it reads
}
const dev = <T = unknown>(route: string, body: unknown) => site<T>(`/api/devtools/${CHANNEL}/${route}`, body);
const admin = <T = unknown>(body: unknown) => site<T>(`/api/admin/${CHANNEL}`, body);
const state = () => site<Snapshot>(`/api/state/${CHANNEL}`);
const bot = (letter: string): Who => ({
  userId: "testbot:" + letter,
  username: "testbot_" + letter,
  displayName: "testbot_" + letter,
});
function botByName(name: string | true | undefined) {
  const letter = /^(?:@?testbot_)?([a-d])$/i.exec(String(name || ""))?.[1];
  if (!letter) fail(`unknown bot "${name}"; use testbot_a … testbot_d`);
  return bot(letter.toLowerCase());
}

// One fake chat line as a bot, through the test site's fake chat route: the room reads it as the PixFray bot reads chat and
// answers with the bot's reply lines, which go nowhere else. mod: the bot wears a mod badge (!drop, !fray on/off).
async function say(who: Who, line: string, mod = false) {
  const r = await dev<{ reply?: string; replies?: string[]; reason?: string }>("chat", { ...who, text: line, mod });
  const reply = r.replies?.length ? r.replies.map(terminalSafe).join("\n  ") : terminalSafe(r.reply ?? "");
  return reply || terminalSafe(r.reason ?? "");
}

async function seed() {
  const n = Math.max(2, Math.min(4, Number(flags.bots) || 2));
  const catalog = await site<{ id: string }[] | { characters?: { id: string }[] }>(`/api/catalog/${CHANNEL}`);
  const avatars = (Array.isArray(catalog) ? catalog : catalog.characters || []).map((c) => c.id);
  const colors = ["#4FA3FF", "#FF7A45", "#5AD17A", "#C77DFF"],
    abilities = ["strike", "heavy", "heal", "strike"];
  for (let i = 0; i < n; i++) {
    const b = bot(BOT_LETTERS[i] ?? "a");
    const avatar = avatars[(i * 3) % avatars.length] || "player";
    await dev("profile", { ...b, avatar, color: colors[i], defaultAbility: abilities[i] });
    await say(b, "hi"); // a plain line puts the bot in the arena so it can be challenged
    console.log(`seeded ${b.username} (${b.userId})`);
  }
}

async function clean() {
  const bots = (await state()).players.map((p) => String(p.userId)).filter((id) => id.startsWith("testbot:"));
  // Seeded viewer sprites first (the room puts a fighter wearing one back on the default character), then the bots.
  // Each step sends one request per bot at the same time; the second waits for the whole first one.
  await Promise.all(
    BOT_LETTERS.split("").map((letter) =>
      site(`/api/devtools/${CHANNEL}/sprite`, { login: bot(letter).username }, "DELETE"),
    ),
  );
  const ids = new Set([...bots, ...BOT_LETTERS.split("").map((l) => bot(l).userId)]);
  await Promise.all([...ids].map((userId) => admin({ action: "removePlayer", userId })));
  console.log("removed test bots, their profiles and their viewer sprites from " + CHANNEL);
}

// A real approved viewer sprite owned by a bot (a PNG at most 128x128 px and 64 KB), or `remove` to take it away.
async function sprite() {
  const b = botByName(args[0]),
    file = args[1];
  if (!file) fail("usage: sprite <bot> <file.png> [label] | sprite <bot> remove");
  if (file === "remove") {
    const r = await site<{ removed: string[] }>(`/api/devtools/${CHANNEL}/sprite`, { login: b.username }, "DELETE");
    console.log(`${b.username}: removed ${r.removed.length ? r.removed.map(terminalSafe).join(", ") : "nothing"}`);
    return;
  }
  const image = Buffer.from(fs.readFileSync(file)).toString("base64"),
    label =
      args[2] ||
      path
        .basename(file)
        .replace(/\.[^.]*$/, "")
        .slice(0, 24);
  const r = await dev<{ id: string; worn: boolean; url: string }>("sprite", { login: b.username, label, image });
  console.log(
    `${b.username}: approved ${terminalSafe(r.id)}${r.worn ? ", worn" : " (no saved fighter, catalog only)"} ${BASE}${terminalSafe(r.url)}`,
  );
}

async function duel() {
  const [a, b] = [botByName(args[0] || "a"), botByName(args[1] || "b")];
  console.log(`${a.username}: !fight @${b.username}\n  -> ${await say(a, "!fight @" + b.username)}`);
  await sleep(Number(flags.wait) || 1500);
  console.log(`${b.username}: !accept\n  -> ${await say(b, "!accept")}`);
}

// Pretend live state for !daily: on (a new stream id each time unless --stream), off, or real (ask Twitch).
async function live() {
  const mode = args[0] || "on";
  if (!["on", "off", "real"].includes(mode)) fail("usage: live on|off|real [--stream id]");
  const body =
    mode === "real"
      ? { live: null }
      : { live: mode === "on", ...(flags.stream ? { streamId: String(flags.stream) } : {}) };
  const r = await dev<{ live: boolean; streamId?: string }>("live", body);
  console.log(
    mode === "real"
      ? `${CHANNEL}: live check goes to Twitch again`
      : `${CHANNEL}: ${r.live ? "live, stream " + terminalSafe(String(r.streamId)) : "offline"}`,
  );
}

// Makes the test site's next overlay open with the welcome fight again.
async function welcome() {
  await dev("welcome", {});
  console.log(`${CHANNEL}: the next overlay plays the welcome fight`);
}

async function show() {
  const s = await state();
  console.log(
    `${CHANNEL} rev ${s.revision} | chat ${terminalSafe(String(s.chat?.status))} | paused ${s.paused} | quickDuel ${s.config?.quickDuel}`,
  );
  for (const p of s.players)
    console.log(
      `  ${terminalSafe(p.username).padEnd(25)} ${terminalSafe(String(p.userId)).padEnd(14)} hp ${p.hp} elo ${p.elo} (${p.wins}-${p.losses})`,
    );
  for (const d of s.duels.filter((x) => !["cancelled", "expired", "completed"].includes(x.status)))
    console.log(
      `  duel ${terminalSafe(String(d.id))} ${terminalSafe(String(d.status))} ${terminalSafe(String(d.a))} vs ${terminalSafe(String(d.b))}`,
    );
}

async function equip() {
  const b = botByName(args[0]),
    p = (await state()).players.find((x) => x.userId === b.userId);
  if (!p) fail(b.username + " is not in the arena; run seed first");
  // The pack the bot brings: the pet word is the whole pack, lead first ("fox,owl,dragon"). "-" or no word keeps the
  // saved one, "none" takes every pet off; a pet= or morePets= field names those places on their own.
  const fields = args.slice(2).map((a) => a.split("=")),
    named = (key: string) => fields.find(([k]) => k === key)?.[1],
    ids = (raw: string) =>
      raw === "none" || raw === "-"
        ? []
        : raw
            .split(",")
            .map((id) => id.trim())
            .filter(Boolean),
    lead = named("pet") ?? args[1] ?? "-",
    pack = ids(lead),
    followers = named("morePets"),
    spotsRaw = named("petSpots") ?? named("spots"),
    spots =
      spotsRaw === undefined
        ? undefined
        : spotsRaw === "none" || spotsRaw === "default"
          ? []
          : spotsRaw
              .split(",")
              .map((spot) => spot.trim())
              .filter(Boolean);
  const r = await dev<{ error?: string; profile?: Record<string, string | number | string[] | undefined> }>("profile", {
    ...b,
    avatar: p.avatar,
    color: p.color,
    defaultAbility: p.defaultAbility || "strike",
    ...(lead !== "-" && { pet: pack[0] ?? "" }),
    // pet=<one id> moves only the lead; the saved followers stay
    ...((lead === "-" || (named("pet") !== undefined && pack.length === 1)) && followers === undefined
      ? {}
      : { morePets: followers === undefined ? pack.slice(1) : ids(followers) }),
    ...(spots === undefined ? {} : { petSpots: spots }),
    ...Object.fromEntries(
      fields
        .filter(([k]) => k !== "pet" && k !== "morePets" && k !== "petSpots" && k !== "spots")
        .map(([k, v]) => [k, k === "build" ? Number(v) : v === "none" ? "" : v || ""]),
    ),
  });
  if (r.error) fail(b.username + ": " + terminalSafe(r.error));
  const prof = r.profile ?? {};
  // An older server answers without morePets, so the pack is read from whatever the profile carries.
  const brought = [String(prof.pet || ""), ...(Array.isArray(prof.morePets) ? prof.morePets : [])].filter(Boolean);
  const worn = ["recolor", "petColor", "accessory", "trail", "winEffect", "taunt", "title"].filter((k) => prof[k]);
  const shownSpots = Array.isArray(prof.petSpots) ? ` spots=${terminalSafe(prof.petSpots.join(",") || "none")}` : "";
  console.log(
    `${b.username}: pet ${terminalSafe(brought.join(", ") || "none")} (${terminalSafe(String(prof.petTier || "-"))})${shownSpots}` +
      worn.map((k) => ` ${k}=${terminalSafe(String(prof[k] ?? ""))}`).join("") +
      ` build=${String(prof.build ?? 0)}`,
  );
}

const usage = `Usage: node ${SELF} <command> [--channel ${siteConfig.defaultChannel}]   (site: ${BASE})

Bots on the test site
  seed [--bots 2..4]          save fighters for testbot_a… and put them in the arena
  duel [a] [b]                testbot_a challenges testbot_b, testbot_b answers !accept
  say <bot> <line> [--mod]    one fake chat line as a bot, answered with the bot's reply (never posted to Twitch),
                              e.g. say a "!fight @testbot_b", say c "!drop" --mod (--mod last: a mod badge)
  state                       players and open duels
  live on|off|real [--stream id]  pretend the channel is live for !daily and !pay (real = ask Twitch)
  welcome                     the next overlay opened plays the welcome fight again
  buy <bot> <kind> [id]       the bot buys with its dollars: pet|hat|recolor|petcolor|accessory|trail|effect|taunt|title <id>,
                              slot (a build slot), or petslot (the 2nd or 3rd pet slot, duel dollars only)
  equip <bot> <pets|none|-> [field=id ...]
                              the bot brings pets it owns, lead first and comma-separated (fox,owl,dragon);
                              - keeps the saved pack, none takes every pet off; morePets= names the followers alone.
                              petSpots= moves each pet to a spot (behind,front,shoulder,head,above,far; spots= is an alias); none or default resets them.
                              Wears cosmetics it owns too, e.g.
                              recolor=crimson petColor=gold accessory=cape trail=flames winEffect=confetti taunt=gg title=legend build=1
  gift <bot> <amount>         a mod gift of PixFray dollars (negative takes them back)
  style <bot> <amount>        style dollars as a channel point reward adds them (negative takes them back)
  sprite <bot> <file.png> [label]  a real approved viewer sprite the bot owns and wears (PNG, at most 128x128 px, 64 KB)
  sprite <bot> remove         remove the bot's viewer sprite
  clean                       remove the bots, their profiles and their viewer sprites

Nothing here posts in Twitch chat. Checks in real chat are typed by hand.`;

const commands: Record<string, () => Promise<unknown>> = {
  seed,
  clean,
  duel,
  live,
  welcome,
  state: show,
  buy: async () => {
    const b = botByName(args[0]);
    const r = await dev<{ reason: string; kind?: string; id?: string; dollars: number }>("shop", {
      ...b,
      kind: args[1],
      id: args[2] || "",
    });
    console.log(
      `${b.username}: ${terminalSafe(r.reason)} ${terminalSafe(String(r.kind || args[1]))} ${terminalSafe(String(r.id || args[2]))} -> $${r.dollars}`,
    );
  },
  equip,
  sprite,
  gift: async () => {
    const payload = { username: botByName(args[0]).username, amount: Number(args[1]) };
    const r = await admin<{ username: string; amount: number; dollars: number }>({ action: "giftDollars", payload });
    console.log(`${terminalSafe(r.username)}: ${r.amount > 0 ? "+" : ""}${r.amount} -> $${r.dollars}`);
  },
  style: async () => {
    const b = botByName(args[0]);
    const r = await dev<{ styleDollars: number }>("style", { ...b, amount: Number(args[1]) });
    console.log(`${b.username}: style $${r.styleDollars}`);
  },
  say: async () => console.log(await say(botByName(args[0]), args.slice(1).join(" "), flags.mod === true)),
  help: async () => console.log(usage),
};
const run = commands[command];
if (!run) {
  console.log(usage);
  process.exit(1);
}
await run();
