// The owner page (/admin/dev/) at 1280px and 390px.
// Signed-out runs against the real local server; owner states stub /api/session and /api/dev/* with page.route,
// unless MINI_OWNER_COOKIE (a local test session id) is set, which adds one unstubbed owner run.
// Usage: MINI_BASE_URL=http://127.0.0.1:5195 node tests/dev-ui.ts   (screenshots go to the OS temp dir)
import { launchLight } from "./light-chrome.ts";
import type { Dialog, Page, Route } from "@playwright/test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const base = process.env.MINI_BASE_URL || "http://127.0.0.1:5173";
const shots = path.join(os.tmpdir(), "mini-chat-dev-shots");
fs.mkdirSync(shots, { recursive: true });
// 3 was fastest measured on an 8 vCPU box, and they share one browser turn.
const browsers = await Promise.all(Array.from({ length: 3 }, () => launchLight()));
let turn = 0;
const sizes = [
  { name: "1280", width: 1280, height: 900 },
  { name: "390", width: 390, height: 844 },
];
type Size = (typeof sizes)[number];
type StubOptions = { configured: boolean; calls?: { progress: string[][] } };
type OpenSetup = { cookie?: string; stub?: StubOptions };
const json = (route: Route, data: unknown, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
const owner = { id: "900001", login: "nesszerra", displayName: "nesszerra" };
const now = Date.now(),
  errors: string[] = [];
// The page shows these as raw JSON and diffs edits against them; a few keys stand in for the full config.
const config = {
  enabled: true,
  maxHp: 100,
  maxDuels: 5,
  abilities: {
    strike: { damage: 20, cooldownMs: 2000 },
    heavy: { damage: 35, cooldownMs: 5000 },
    heal: { amount: 15, cooldownMs: 12000 },
  },
};
// /api/dev/diagnostics, only the fields the page reads (it isn't parsed, so nothing else is required)
const diag = (configured: boolean) => ({
  worker: {
    version: "0.2.0",
    deployedVersion: configured ? { id: "5d1c9a3e-0000-4000-8000-000000000001", tag: "gh-1a2b3c4-1234" } : null,
  },
  room: {
    chatStatus: { connected: configured, lastNotificationAt: now - 4000 },
    players: 6,
    openDuels: 1,
    sockets: { live: 2 },
    errors: 2,
    lastError: { at: now - 600000 },
  },
  integrations: {
    github: configured
      ? { configured: true, missing: [], repo: "Finesssee/pixfray" }
      : { configured: false, missing: ["GITHUB_TOKEN", "GITHUB_REPO"], repo: "" },
    cloudflare: {
      configured,
      missing: configured ? [] : ["CF_API_TOKEN", "CF_ACCOUNT_ID"],
      versionMetadata: configured,
    },
  },
  usage: configured
    ? { configured: true, requests: 18234, percent: 18.2, resetsAt: new Date(Date.UTC(2026, 9, 2)).toISOString() }
    : { configured: false },
});
const progress = (p: Record<string, string | number | boolean>) => ({
  overlays: 0,
  source: "",
  lastChatAt: 0,
  players: 0,
  ...p,
});
async function stub(page: Page, { configured, calls = { progress: [] } }: StubOptions) {
  const reg: { builtin: string[]; max: number; channels: { login: string; enabledAt: number }[] } = {
    builtin: ["nesszerra", "miolafff"],
    max: 200,
    channels: [{ login: "oldstreamer", enabledAt: now - 86400000 }],
  };
  const setup: Record<string, ReturnType<typeof progress>> = {
    nesszerra: progress({ overlays: 1, source: "twitch", lastChatAt: now - 60000 }),
    miolafff: progress({ source: "twitch", lastChatAt: now - 120000 }),
    oldstreamer: progress({ firstOverlayAt: now - 80000000 }),
  };
  // answers for the dev API ops; the GitHub ones need the token (501 below without it)
  const answers: Record<string, unknown> = {
    diagnostics: diag(configured),
    signups: { days: 30, from: configured ? now - 2 * 86400000 : 0, start: 1240, signin: 4 },
    stats: {
      channel: "nesszerra",
      days: [
        { day: "2026-10-16", counts: { requests: 1840, alarms: 212, event_challenge_created: 9, bot_sent: 31 } },
        { day: "2026-10-15", counts: { requests: 2310, alarms: 260, bot_sent: 44 } },
      ],
    },
    logs: [
      { at: now - 600000, source: "room", message: "room error", context: { path: "/eventsub", method: "POST" } },
      {
        at: now - 900000,
        source: "worker",
        message: "Unexpected token in JSON at position 0",
        context: { path: "/api/profile/nesszerra" },
      },
    ],
  };
  const github: Record<string, unknown> = {
    runs: [
      {
        id: 1,
        title: "deploy test live-fix/overlay-text r1a2b3c4d5e",
        status: "completed",
        conclusion: "success",
        branch: "live-fix/overlay-text",
        createdAt: new Date(now - 1200000).toISOString(),
        url: "https://github.com/",
      },
      {
        id: 2,
        title: "deploy production main r9f8e7d6c5b",
        status: "in_progress",
        conclusion: null,
        branch: "main",
        createdAt: new Date(now - 60000).toISOString(),
        url: "https://github.com/",
      },
    ],
    versions: {
      production: {
        script: "nesszerra-mini-chat",
        deployments: [
          {
            id: "d",
            createdOn: new Date(now - 60000).toISOString(),
            message: "promote #7",
            versions: [
              { versionId: "5d1c9a3e-0000-4000-8000-000000000001", percentage: 90 },
              { versionId: "4c0b8a2d-0000-4000-8000-000000000000", percentage: 10 },
            ],
          },
        ],
        versions: [
          {
            id: "4c0b8a2d-0000-4000-8000-000000000000",
            number: 11,
            tag: "gh-0a1b2c3-1200",
            createdOn: new Date(now - 86400000).toISOString(),
          },
        ],
      },
      test: { script: "nesszerra-mini-chat-test", deployments: [], versions: [], error: "Cloudflare API error 404" },
    },
    "code/file": {
      path: "src/served/overlay.js",
      ref: "main",
      sha: "a".repeat(40),
      size: 120,
      content: "// overlay\nconst size = 60;\nexport function draw(ctx) {\n  ctx.fillText('hello', 10, 10);\n}\n",
    },
    "code/save": {
      ok: true,
      path: "src/served/overlay.js",
      branch: "live-fix/overlay-text",
      branchCreated: true,
      sha: "b".repeat(40),
      commit: "c".repeat(40),
    },
  };
  await page.route("**/api/session", (r) =>
    json(r, { user: owner, owner: true, configured: true, channels: ["nesszerra"], productionEnabled: false }),
  );
  await page.route("**/api/dev/**", (r) => {
    const u = new URL(r.request().url()),
      op = u.pathname.slice("/api/dev/".length),
      method = r.request().method();
    if (op === "settings" && method === "GET")
      return json(r, {
        config,
        configVersion: 3,
        history: [
          { version: 3, actorId: "900001", at: now - 3600000, note: "Lower heavy to 25" },
          { version: 2, actorId: "900001", at: now - 7200000, note: "" },
          { version: 1, actorId: "system", at: now - 86400000, note: "initial" },
        ],
      });
    if (op === "settings") return json(r, { ok: true });
    if (Object.hasOwn(answers, op)) return json(r, answers[op]);
    if (op === "channels" && method === "POST") {
      // !: the page's channel actions always POST a JSON body
      const b: { action: string; login: string } = JSON.parse(r.request().postData()!);
      // !: the page offers Turn on and Turn off only for rows from the registry above
      const c = reg.channels.find((x) => x.login === b.login)!;
      if (b.action === "pause") Object.assign(c, { pausedAt: Date.now(), pausedBy: "owner" });
      else reg.channels = reg.channels.map((x) => (x === c ? { login: c.login, enabledAt: c.enabledAt } : x));
      return json(r, { ok: true, ...reg });
    }
    if (op === "channels") return json(r, { ...reg, progressBatch: 2 }); // two per call, so three channels take two calls
    if (op === "progress") {
      const logins = (u.searchParams.get("logins") || "").split(",");
      calls.progress.push(logins);
      return json(r, { progress: Object.fromEntries(logins.filter((l) => setup[l]).map((l) => [l, setup[l]])) });
    }
    if (!configured)
      return json(
        r,
        {
          error: "GitHub is not configured: set the GITHUB_TOKEN secret and GITHUB_REPO (see docs/LIVE_FIX.md)",
          reason: "github_not_configured",
        },
        501,
      );
    if (Object.hasOwn(github, op)) return json(r, github[op]);
    if (op === "deploy") return json(r, { ok: true, requestId: "r0123456789" }, 202);
    return json(r, { error: "unexpected " + op }, 500);
  });
}
async function open(size: Size, setup?: OpenSetup) {
  const n = turn++;
  // the browsers take turns; the ! is safe because the list is never empty
  const ctx = await browsers[n % browsers.length]!.newContext({ viewport: { width: size.width, height: size.height } });
  // __Host- needs Secure and no Domain: the { url } form sets secure only for https, and a dotless domain is host-only
  if (setup?.cookie)
    await ctx.addCookies([
      { name: "__Host-mini_session", value: setup.cookie, domain: new URL(base).hostname, path: "/", secure: true },
    ]);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(size.name + ": " + e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(size.name + ": " + m.text());
  });
  if (setup?.stub) await stub(page, setup.stub);
  await page.goto(base + "/admin/dev/", { waitUntil: "networkidle" });
  return { ctx, page };
}
// an element's text; page.textContent takes the first match
async function text(page: Page, sel: string) {
  const t = await page.textContent(sel);
  assert.ok(t !== null, sel + " is on the page");
  return t;
}
const waitText = (page: Page, sel: string, re: RegExp) =>
  page.waitForFunction(
    ([s, source, flags]) => new RegExp(source, flags).test(document.querySelector(s)?.textContent ?? ""),
    [sel, re.source, re.flags] as const,
  );
const hidden = (page: Page, sel: string) => page.$eval(sel, (x: HTMLElement) => x.hidden);
const devToolsOpen = (page: Page) => page.$eval("#dev-tools", (d: HTMLDetailsElement) => d.open);
// no sideways scroll, then a full-page screenshot
async function shot(page: Page, name: string) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(wide <= 1, `${name}: page scrolls sideways by ${wide}px`);
  await page.screenshot({ path: path.join(shots, `dev-${name}.png`), fullPage: true });
}

async function signedOut(size: Size) {
  // 1. Real server, signed out: the gate offers Twitch sign-in and hides the app.
  const { ctx, page } = await open(size);
  assert.match(await text(page, "#gate-text"), /Sign in with the nesszerra Twitch account/);
  assert.equal(
    await page.getAttribute("#gate-actions a", "href"),
    "/auth/login?next=%2Fadmin%2Fdev%2F",
    "signing in comes back to the owner page",
  );
  assert.equal(await page.isVisible("#app"), false);
  await shot(page, `signed-out-${size.name}`);
  await ctx.close();
}

async function unconfigured(size: Size) {
  // 2. Owner, integrations not configured: the editor and release steps are hidden, and the page points to the local CLI flow.
  const { ctx, page } = await open(size, { stub: { configured: false } });
  assert.equal(await page.isVisible("#app"), true);
  assert.match(await text(page, "#summary-title"), /chat offline/);
  // lead counters first, then the rest by name; a day without a counter shows a dash
  assert.deepEqual(
    await page.$$eval("#stats tr", (trs: HTMLTableRowElement[]) => trs.map((t) => t.innerText.split("	").join(" "))),
    ["requests 1,840 2,310", "alarms 212 260", "bot_sent 31 44", "event_challenge_created 9 –"],
  );
  assert.equal(await page.textContent("#stats-head"), "Counter10-1610-15");
  assert.equal(await text(page, "#signups"), "No one opened the sign-up page in the last 30 days.");
  assert.equal(await page.isDisabled("#deploy-test"), true);
  assert.equal(await page.isDisabled("#save-file"), true);
  assert.deepEqual(
    [await hidden(page, "#sec-code"), await hidden(page, "#sec-release"), await hidden(page, "#local-release")],
    [true, true, false],
  );
  assert.equal(await devToolsOpen(page), false, "developer tools start folded");
  await shot(page, `unconfigured-${size.name}`);
  await ctx.close();
}

async function signUps(size: Size) {
  // Sign-up steps while the room reads are out, then after a refresh whose request fails.
  const { ctx, page } = await open(size);
  await stub(page, { configured: true });
  let answer = () => {};
  const held = new Promise<void>((done) => (answer = done));
  await page.route("**/api/dev/progress?*", async (r) => (await held, r.fallback()));
  await page.reload();
  await waitText(page, "#signups", /Channel turned on125%Overlay connectedChecking…–First duel finishedChecking…–/);
  assert.equal(await hidden(page, "#signups-note"), true, "nothing is called unreadable while it loads");
  answer();
  await waitText(page, "#signups", /Overlay connected1100%/);
  for (const [op, error] of [
    ["signups", /^steps down/],
    ["channels", /^channels down/],
  ] as const) {
    await page.route("**/api/dev/" + op, (r) =>
      json(r, { error: op === "signups" ? "steps down" : "channels down" }, 500),
    );
    await page.click("#refresh");
    await waitText(page, "#signups", error);
    await page.waitForLoadState("networkidle");
    assert.match(await text(page, "#signups"), error, "old numbers don't come back over the error");
    await page.unroute("**/api/dev/" + op);
    await page.click("#refresh");
    await waitText(page, "#signups", /Overlay connected1100%/);
  }
  // A turn-off that answers after a refresh failed brings both tables back.
  page.on("dialog", (d) => d.accept());
  let release = () => {};
  const hold = () => new Promise<void>((done) => (release = done));
  let gate = hold();
  await page.route("**/api/dev/channels", async (r) => {
    if (r.request().method() === "GET") return json(r, { error: "channels down" }, 500);
    await gate;
    return r.fallback();
  });
  await page.click('#channels button:has-text("Turn off")');
  await page.click("#refresh");
  await waitText(page, "#channels", /^channels down/);
  await waitText(page, "#signups", /^channels down/);
  release();
  await waitText(page, "#channels", /oldstreamer.*Off \(by you\)/s);
  await waitText(page, "#signups", /Channel turned on00%/);
  await page.unroute("**/api/dev/channels");
  // A turn-on whose room read answers after a whole refresh doesn't leave the steps on "Checking…".
  gate = hold();
  await page.route("**/api/dev/progress?logins=oldstreamer", async (r) => (await gate, r.fallback()), { times: 1 });
  await page.click('#channels button:has-text("Turn on")');
  await waitText(page, "#signups", /Overlay connectedChecking…/);
  await page.click("#refresh");
  await waitText(page, "#channels-title", /^3 channels are on, 1 with an overlay open right now$/);
  assert.match(await text(page, "#signups"), /Overlay connectedChecking…/, "the first read is still out");
  release();
  await waitText(page, "#signups", /Overlay connected1100%/);
  await ctx.close();
}

async function configured(size: Size) {
  // 3. Owner, everything configured: channel progress, then load, save and deploy in the developer tools.
  const calls = { progress: [] };
  const { ctx, page } = await open(size, { stub: { configured: true, calls } });
  await waitText(page, "#channels-title", /^3 channels are on, 1 with an overlay open right now$/);
  assert.deepEqual(
    calls.progress,
    [["nesszerra", "miolafff"], ["oldstreamer"]],
    "progress is read in batches of progressBatch",
  );
  for (const row of [
    /nesszerra.*Built in.*1 open.*Twitch chat.*1 min ago/s,
    /miolafff.*Not open.*Twitch chat.*2 min ago/s,
    /oldstreamer.*On.*Not open.*Not connected.*never/s,
  ])
    assert.match(await text(page, "#channels"), row);
  // Sign-up steps: the site's totals, then the channels that signed up since counting started (built-in ones left out).
  const steps = () =>
    page.$$eval("#signups tr", (trs: HTMLTableRowElement[]) => trs.map((t) => t.innerText.split("\t").join(" | ")));
  assert.match(await text(page, "#signups-title"), /^Sign-up steps, since /);
  assert.deepEqual(await steps(), [
    "Opened the sign-up page | 1,240 | –",
    "Signed in with Twitch | 4 | <1%",
    "Channel turned on | 1 | 25%",
    "Overlay connected | 1 | 100%",
    "First duel finished | 0 | 0%",
  ]);
  assert.equal(
    await page.getAttribute("#channels tr:nth-child(3) a >> nth=0", "href"),
    "/admin/?channel=oldstreamer#chat",
  );
  assert.deepEqual(
    await page.$$eval('#channels a:has-text("Export")', (a) => a.map((x) => x.getAttribute("href"))),
    ["/api/dev/export?channel=nesszerra", "/api/dev/export?channel=miolafff", "/api/dev/export?channel=oldstreamer"],
    "every row has an Export link",
  );
  assert.equal(await page.getAttribute("#export-registry", "href"), "/api/dev/export?registry=1");
  await page.click('a[href="#dev-tools"]');
  assert.equal(await devToolsOpen(page), true);
  await page.fill("#branch", "live-fix/overlay-text");
  await page.fill("#path", "src/served/overlay.js");
  await page.click("#load-file");
  // !: the owner page always has the #editor textarea
  await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>("#editor")!.value.includes("overlay"));
  await page.click("#save-file");
  await waitText(page, "#code-status", /Saved to live-fix\/overlay-text/);
  await page.click("#deploy-test");
  await waitText(page, "#release-status", /Test deploy of live-fix\/overlay-text started/);
  // Promote: text in a number box is refused before the confirm, which would otherwise offer main or 100%.
  const prompts: string[] = [];
  const onPrompt = (d: Dialog) => {
    prompts.push(d.message());
    void d.dismiss();
  };
  page.on("dialog", onPrompt);
  // The percentage first: Blood Browser still reports the bad text after a number box is emptied.
  await page.fill("#pr-number", "");
  await page.fill("#percentage", "");
  await page.locator("#percentage").pressSequentially("7e");
  await page.click("#promote");
  await waitText(page, "#release-status", /The percentage must be a whole number from 1 to 100\./);
  await page.locator("#pr-number").pressSequentially("7e");
  await page.click("#promote");
  await waitText(page, "#release-status", /The PR number must be a whole number, 1 or more\./);
  page.off("dialog", onPrompt);
  assert.deepEqual(prompts, [], "no confirm for text in a number box");
  page.on("dialog", (d) => d.accept());
  // Channels: the sign-up link to send a streamer, and turning a signed-up channel off.
  assert.match(await text(page, "#channels"), /miolafff.*Built in/s);
  assert.deepEqual(await page.$$eval("#log-channel option", (o: HTMLOptionElement[]) => o.map((x) => x.value)), [
    "nesszerra",
    "miolafff",
    "oldstreamer",
  ]);
  assert.equal(await page.getAttribute("#signup-link", "href"), base + "/start/");
  await page.click('#channels button:has-text("Turn off")');
  await waitText(page, "#channel-status", /oldstreamer is off/);
  assert.match(await text(page, "#channels"), /oldstreamer.*Off \(by you\).*Turn on/s);
  assert.equal(await text(page, "#signups-note"), "1 turned off since signing up.");
  const cut = await page.$eval("#sec-signups .table-wrap", (x) => x.scrollWidth - x.clientWidth);
  assert.ok(cut <= 1, "the sign-up steps fit without sideways scroll");
  await page.locator("#sec-signups").screenshot({ path: path.join(shots, `dev-signups-${size.name}.png`) });
  await page.locator("#sec-channels").screenshot({ path: path.join(shots, `dev-channels-${size.name}.png`) });
  await shot(page, `configured-${size.name}`);
  await ctx.close();
}

async function realOwner() {
  // 4. Unstubbed owner session against the local Worker (real Durable Object storage).
  // !: sizes has two entries
  const { ctx, page } = await open(sizes[0]!, { cookie: process.env.MINI_OWNER_COOKIE! });
  assert.equal(await page.isVisible("#app"), true);
  assert.match(await text(page, "#github-missing"), /GITHUB_TOKEN/);
  assert.equal(await hidden(page, "#local-release"), false);
  assert.match(await text(page, "#channels"), /nesszerra.*Built in/s);
  await page.screenshot({ path: path.join(shots, "dev-real-owner-1280.png"), fullPage: true });
  await ctx.close();
}

try {
  const flows: Promise<void>[] = [];
  for (const size of sizes) flows.push(signedOut(size), unconfigured(size), signUps(size), configured(size));
  if (process.env.MINI_OWNER_COOKIE) flows.push(realOwner());
  await Promise.all(flows);
} finally {
  await Promise.all(browsers.map((b) => b.close()));
}
assert.deepEqual(errors, [], "browser errors:\n" + errors.join("\n"));
console.log("dev UI checks passed; screenshots in " + shots);
