#!/usr/bin/env node
// Owner checks on the deployed sites, through a Chrome profile signed in to Twitch as the broadcaster and to the site as
// the owner. See docs/DEVTOOLS.md.
//   node scripts/ops.ts postdeploy [--test]     chat and loot status of every channel that is on
//   node scripts/ops.ts stage-chat [--live] "!fray" "!wallet" ...
//       types each line in the default channel's real chat, answered by the test site's bot, then hands the chat back
//       to the production bot and proves it hears again. Refuses while the channel is live. --live pretends a stream
//       on the test site (for !checkin) and ends it after.
// Env: PIXFRAY_CHROME_PROFILE (that Chrome user data folder), MINI_SECRETS (default ~/.pixfray/secrets.test.json:
// DEV_TOOLS_TOKEN, TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET). Prints no secret.
import { chromium } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import site from "../site.config.js";

type Secrets = { DEV_TOOLS_TOKEN?: string; TWITCH_CLIENT_ID?: string; TWITCH_CLIENT_SECRET?: string };
type Reply<T> = { status: number; json: T | null };
// GET /api/admin/:channel, the parts read here.
type AdminView = {
  config?: {
    botEnabled?: boolean;
    lootEveryMin?: number;
    lootWindowSec?: number;
    lootDropWaitMin?: number;
    lootStreamerLuck?: number;
    lootOwnedCommon?: number;
    lootOwnedRare?: number;
  };
  chatStatus?: { connected?: boolean; error?: string };
  lootOn?: boolean;
  botStatus?: { heardAt?: number; heard?: string };
};
// GET /api/dev/channels, the parts read here.
type ChannelList = { builtin?: string[]; channels?: { login: string; pausedAt?: number | null }[] };

const argv = process.argv.slice(2);
const command = argv[0] || "help";
const flag = (name: string) => argv.includes("--" + name);
const CHANNEL = site.defaultChannel;
const SECRETS = process.env.MINI_SECRETS || path.join(os.homedir(), ".pixfray", "secrets.test.json");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const say = (s: string) => console.log(new Date().toISOString().slice(11, 19), s);

function fail(message: string): never {
  console.error("ops: " + message);
  process.exit(1);
}

async function browser(): Promise<BrowserContext> {
  const dir = process.env.PIXFRAY_CHROME_PROFILE;
  if (!dir || !fs.existsSync(dir))
    fail("set PIXFRAY_CHROME_PROFILE to a Chrome user data folder signed in to Twitch and to the site as the owner");
  return chromium.launchPersistentContext(dir, { channel: "chrome", headless: true });
}

// The owner API, called from a page on the site so the owner's session cookie goes along.
async function ownerPage(ctx: BrowserContext, origin: string) {
  const page = await ctx.newPage();
  await page.goto(origin + "/admin/?channel=" + CHANNEL);
  return async <T>(url: string, body?: object): Promise<Reply<T>> =>
    // as: the page returns the JSON it parsed, typed by the caller
    (await page.evaluate(
      async ([url, body]) => {
        const init = body
          ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
          : undefined;
        const r = await fetch(url, init);
        return { status: r.status, json: await r.json().catch(() => null) };
      },
      [url, body ?? null] as const,
    )) as Reply<T>;
}

// The channel's popout chat, typed into as the profile's Twitch account.
async function openChat(ctx: BrowserContext) {
  const page: Page = await ctx.newPage();
  await page.goto("https://www.twitch.tv/popout/" + CHANNEL + "/chat");
  const input = page.locator('[data-a-target="chat-input"]');
  await input.waitFor({ timeout: 30_000 });
  await sleep(3000);
  const type = async (line: string) => {
    await input.click();
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Backspace");
    await page.keyboard.insertText(line);
    await page.keyboard.press("Enter");
    say("typed " + line);
  };
  await type("hi"); // the first line typed after the popout loads never reaches chat
  await sleep(4000);
  const lines = async () =>
    (await page.$$eval(".chat-line__message", (ns) => ns.map((n) => (n as HTMLElement).innerText))).map((l) =>
      l.replace(/\s+/g, " ").trim(),
    );
  return { type, lines };
}

function secrets(): Secrets {
  try {
    return JSON.parse(fs.readFileSync(SECRETS, "utf8"));
  } catch {
    fail("can't read " + SECRETS);
  }
}

async function isLive(s: Secrets): Promise<boolean> {
  if (!s.TWITCH_CLIENT_ID || !s.TWITCH_CLIENT_SECRET) fail("no Twitch client id/secret in " + SECRETS);
  const body = new URLSearchParams({
    client_id: s.TWITCH_CLIENT_ID,
    client_secret: s.TWITCH_CLIENT_SECRET,
    grant_type: "client_credentials",
  });
  const tok = await (await fetch("https://id.twitch.tv/oauth2/token", { method: "POST", body })).json();
  if (!tok.access_token) fail("Twitch refused the app token");
  const r = await fetch("https://api.twitch.tv/helix/streams?user_login=" + CHANNEL, {
    headers: { "Client-Id": s.TWITCH_CLIENT_ID, Authorization: "Bearer " + tok.access_token },
  });
  const data = (await r.json()).data;
  if (!Array.isArray(data)) fail("Twitch streams lookup failed");
  return data.length > 0;
}

async function postdeploy() {
  const origin = flag("test") ? site.origins.test : site.origins.production;
  const loot = (flag("test") ? site.loot?.test : site.loot?.production) || [];
  const ctx = await browser();
  let bad = 0;
  try {
    const owner = await ownerPage(ctx, origin);
    const list = await owner<ChannelList>("/api/dev/channels");
    if (list.status !== 200 || !list.json)
      fail(`owner API answered ${list.status}: is the profile signed in as the owner?`);
    const on = (list.json.channels || []).filter((c) => !c.pausedAt).map((c) => c.login);
    for (const login of new Set([...(list.json.builtin || []), ...on])) {
      const { status, json: v } = await owner<AdminView>("/api/admin/" + login);
      const c = v?.config || {};
      const connected = status === 200 && v?.chatStatus?.connected === true;
      // A built-in or loot channel must hear chat; others may not have connected yet.
      const must = (list.json.builtin || []).includes(login) || loot.includes(login);
      if (must && !connected) bad++;
      const chat = connected
        ? "chat ok"
        : `chat NOT connected${v?.chatStatus?.error ? " (" + v.chatStatus.error + ")" : ""}`;
      const drops = v?.lootOn
        ? `loot every ${c.lootEveryMin} min, ${c.lootWindowSec} s, !drop wait ${c.lootDropWaitMin} min, streamer luck ${c.lootStreamerLuck}%, owned $${c.lootOwnedCommon}/$${c.lootOwnedRare}`
        : "no loot";
      console.log(
        `${must && !connected ? "FAIL" : "ok  "} ${login.padEnd(16)} ${status} ${chat}, bot ${c.botEnabled === false ? "off" : "on"}, ${drops}`,
      );
    }
  } finally {
    await ctx.close();
  }
  if (bad) fail(bad + " built-in or loot channel(s) not connected");
}

async function stageChat() {
  const lines = argv.slice(1).filter((a) => !a.startsWith("--"));
  if (!lines.length) fail('give the lines to type, e.g. stage-chat "!fray" "!wallet"');
  const s = secrets();
  if (!s.DEV_TOOLS_TOKEN) fail("no DEV_TOOLS_TOKEN in " + SECRETS);
  if (await isLive(s)) fail(CHANNEL + " is live: chat tests run only while offline");
  const test = async <T>(method: string, url: string, body?: object): Promise<Reply<T>> => {
    const r = await fetch(site.origins.test + url, {
      method,
      headers: {
        authorization: "Bearer " + s.DEV_TOOLS_TOKEN,
        "content-type": "application/json",
        origin: site.origins.test,
      },
      body: body ? JSON.stringify(body) : null,
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const ctx = await browser();
  let fakeLive = false,
    failed = "";
  try {
    const take = await test("POST", "/api/dev/settings", { action: "connectChat", takeover: true });
    if (take.status !== 200) throw new Error("the test site refused the chat takeover: " + take.status);
    for (let i = 0; ; i++) {
      if ((await test<AdminView>("GET", "/api/admin/" + CHANNEL)).json?.chatStatus?.connected) break;
      if (i === 30) throw new Error("the test site's chat never connected");
      await sleep(3000);
    }
    say("the test site's bot has " + CHANNEL + " chat");
    if (flag("live")) {
      fakeLive = (await test("POST", `/api/devtools/${CHANNEL}/live`, { live: true })).status === 200;
      if (!fakeLive) throw new Error("the test site refused a pretend stream");
    }
    const chat = await openChat(ctx);
    const before = (await chat.lines()).length;
    for (const line of lines) {
      await chat.type(line);
      await sleep(6000);
    }
    const bot = site.bot?.test || "pixfray";
    const said = (await chat.lines()).slice(before).filter((l) => l.toLowerCase().includes(bot + ":"));
    console.log("bot lines:\n  " + (said.join("\n  ") || "(none)"));
  } catch (error) {
    failed = (error as Error).message; // as: the steps above throw Errors
  } finally {
    if (fakeLive)
      say("pretend stream off: " + (await test("POST", `/api/devtools/${CHANNEL}/live`, { live: false })).status);
    await handBack(ctx);
    await ctx.close();
  }
  if (failed) fail(failed);
}

// The production bot takes the chat back, and must hear a command typed after.
async function handBack(ctx: BrowserContext) {
  const owner = await ownerPage(ctx, site.origins.production);
  const url = "/api/admin/" + CHANNEL;
  const took = await owner(url, { action: "connectChat", takeover: true });
  say("handed back to production: " + took.status);
  const heardAt = async () => (await owner<AdminView>(url)).json?.botStatus?.heardAt || 0;
  const was = await heardAt();
  await sleep(5000);
  const chat = await openChat(ctx);
  await chat.type("!elo"); // any bot command; heard_at moves even while the bot is off
  for (let i = 0; i < 15; i++) {
    await sleep(2000);
    if ((await heardAt()) !== was) return say("production hears " + CHANNEL + " chat again");
  }
  fail(
    `production did NOT hear ${CHANNEL} chat after the handback: hand it back from ${site.origins.production}/admin`,
  );
}

const commands: Record<string, () => Promise<unknown>> = { postdeploy, "stage-chat": stageChat };
const run = commands[command];
if (!run) {
  console.log("node scripts/ops.ts postdeploy [--test] | stage-chat [--live] <line> ...");
  process.exit(command === "help" ? 0 : 1);
}
await run();
