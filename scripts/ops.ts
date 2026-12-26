#!/usr/bin/env node
// Owner checks on the deployed sites, through a Chrome profile signed in to Twitch as the broadcaster and to the site as
// the owner. See docs/DEVTOOLS.md.
//   node scripts/ops.ts postdeploy [--test]     chat and loot status of every channel that is on
// It reads only; nothing here types or posts in Twitch chat (staging chat tests use fake chat: scripts/devtools.ts say).
// Env: PIXFRAY_CHROME_PROFILE (that Chrome user data folder). Prints no secret.
import type { BrowserContext } from "@playwright/test";
import fs from "node:fs";
import site from "../site.config.js";
import { terminalSafe } from "./lib/terminal-text.ts";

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
};
// GET /api/dev/channels, the parts read here.
type ChannelList = { builtin?: string[]; channels?: { login: string; pausedAt?: number | null }[] };

const argv = process.argv.slice(2);
const command = argv[0] || "help";
const flag = (name: string) => argv.includes("--" + name);
const CHANNEL = site.defaultChannel;

function fail(message: string): never {
  console.error("ops: " + message);
  process.exit(1);
}

async function browser(): Promise<BrowserContext> {
  const dir = process.env.PIXFRAY_CHROME_PROFILE;
  if (!dir || !fs.existsSync(dir))
    fail("set PIXFRAY_CHROME_PROFILE to a Chrome user data folder signed in to Twitch and to the site as the owner");
  // Loaded here, so help and a missing profile answer without waiting for Playwright.
  const { chromium } = await import("@playwright/test");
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
      // "*" (loot everywhere) names no channel, so it makes none of them required.
      const must = (list.json.builtin || []).includes(login) || loot.includes(login);
      if (must && !connected) bad++;
      const chat = connected
        ? "chat ok"
        : `chat NOT connected${v?.chatStatus?.error ? " (" + terminalSafe(v.chatStatus.error) + ")" : ""}`;
      const drops = v?.lootOn
        ? `loot every ${c.lootEveryMin} min, ${c.lootWindowSec} s, !drop wait ${c.lootDropWaitMin} min, streamer luck ${c.lootStreamerLuck}%, owned $${c.lootOwnedCommon}/$${c.lootOwnedRare}`
        : "no loot";
      console.log(
        `${must && !connected ? "FAIL" : "ok  "} ${terminalSafe(login).padEnd(16)} ${status} ${chat}, bot ${c.botEnabled === false ? "off" : "on"}, ${drops}`,
      );
    }
  } finally {
    await ctx.close();
  }
  if (bad) fail(bad + " built-in or loot channel(s) not connected");
}

const commands: Record<string, () => Promise<unknown>> = { postdeploy };
const run = commands[command];
if (!run) {
  console.log("node scripts/ops.ts postdeploy [--test]");
  process.exit(command === "help" ? 0 : 1);
}
await run();
