// The whole chat loop on the real Workers runtime, with a stand-in for Twitch: a new streamer signs in, confirms the
// channel, the bot joins, a viewer types !fray, and Stream setup shows the answer. Uses the built bundle and pages.
// Real Twitch is never reached: every request the Worker sends out ends in twitch() below, and Chrome can open this
// server only. The stand-in signs each chat line with the secret the Worker gave it when it subscribed, as Twitch does.
// What this can't show is Twitch's own side: that it delivers the line, and that it accepts the bot's answer.
// Run after `bunx cf build --mode test`:  node tests/twitch-loop.ts
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";
import type { Request } from "miniflare";
import site from "../site.config.js";
import { launchChrome } from "./chrome.ts";

const root = fileURLToPath(new URL("../", import.meta.url).href);
const built = path.join(root, ".cloudflare/output/v0/workers/default");
// The test site's address, so its pages show the bot's wording; Chrome is told it lives on this machine.
const ORIGIN = site.origins.test,
  HOST = new URL(ORIGIN).host;
const CLIENT = "stand-in-client",
  INTERNAL = "test-only-internal-secret-not-real";
const STREAMER = {
  id: "7001",
  login: "newstreamer",
  display_name: "NewStreamer",
  created_at: "2020-01-01T00:00:00Z",
  broadcaster_type: "affiliate",
};
const BOT = { id: "7099", login: "pixfray", display_name: "PixFray" };
const OWNER = { id: "7000", login: site.owner.login, display_name: site.owner.login };

// ---------- the stand-in for Twitch ----------
type Subscription = {
  id: string;
  status: string;
  type: string;
  version: string;
  condition: Record<string, string>;
  transport: { method: string; callback: string; secret?: string };
  created_at: string;
};
type ChatPost = { broadcaster_id: string; sender_id: string; message: string; reply_parent_message_id?: string };
const subscriptions: Subscription[] = [],
  chat: ChatPost[] = [],
  unexpected: string[] = [];
let granted: string[] = [], // the scopes the sign-in page asked for
  dropNext = ""; // the reason Twitch gives for dropping the bot's next line

async function twitch(request: Request): Promise<Response> {
  const url = new URL(request.url),
    call = request.method + " " + url.host + url.pathname;
  const asApp = request.headers.get("Authorization") === "Bearer app-token";
  switch (call) {
    case "POST id.twitch.tv/oauth2/token": {
      const grant = new URLSearchParams(await request.text()).get("grant_type");
      return Response.json({
        access_token: grant === "client_credentials" ? "app-token" : "streamer-token",
        refresh_token: "streamer-refresh",
        expires_in: 14000,
        scope: granted,
        token_type: "bearer",
      });
    }
    case "GET id.twitch.tv/oauth2/validate":
      return Response.json({ client_id: CLIENT, user_id: STREAMER.id, login: STREAMER.login, scopes: granted });
    case "GET api.twitch.tv/helix/users": {
      const login = url.searchParams.get("login"),
        id = url.searchParams.get("id");
      const known = [STREAMER, BOT, OWNER].filter((u) =>
        login || id ? u.login === login || u.id === id : !asApp && u === STREAMER,
      );
      return Response.json({ data: known });
    }
    case "GET api.twitch.tv/helix/moderation/moderators":
    case "GET api.twitch.tv/helix/streams":
      return Response.json({ data: [] });
    case "GET api.twitch.tv/helix/eventsub/subscriptions":
      return Response.json({ data: subscriptions, pagination: {} });
    case "POST api.twitch.tv/helix/eventsub/subscriptions": {
      assert.ok(asApp, "a webhook subscription needs the app token");
      // as: the Worker's own request body, in the shape Twitch documents
      const asked = (await request.json()) as Pick<Subscription, "type" | "version" | "condition" | "transport">;
      const made = {
        ...asked,
        id: randomUUID(),
        status: "webhook_callback_verification_pending",
        created_at: new Date().toISOString(),
      };
      subscriptions.push(made);
      return Response.json({ data: [made] }, { status: 202 });
    }
    case "POST api.twitch.tv/helix/chat/messages": {
      assert.ok(asApp, "the bot answers with the app token");
      chat.push((await request.json()) as ChatPost); // as: the Worker's own request body
      const code = dropNext;
      dropNext = "";
      return Response.json({
        data: [{ message_id: randomUUID(), is_sent: !code, drop_reason: code ? { code, message: code } : null }],
      });
    }
  }
  unexpected.push(call);
  return Response.json({ error: "the stand-in has no " + call }, { status: 500 });
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};
const config: { env: Record<string, { type: string; value?: string }> } = JSON.parse(
  await readFile(path.join(built, "worker.config.json"), "utf8"),
);
assert.equal(config.env.CHAT_BOT?.value, "1", "this needs the test site's build: bunx cf build --mode test");
const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    scriptPath: path.join(built, "bundle/index.js"),
    compatibilityDate: "2026-09-25",
    https: true,
    host: "127.0.0.1",
    port: 0,
    durableObjects: {
      ROOMS: { className: "ChannelRoom", useSQLite: true },
      AUTH: { className: "AuthStore", useSQLite: true },
    },
    bindings: {
      AUTH_SECRET: "test-only-auth-secret-not-real",
      INTERNAL_SECRET: INTERNAL,
      TWITCH_CLIENT_ID: CLIENT,
      TWITCH_CLIENT_SECRET: "stand-in-secret",
      PUBLIC_ORIGIN: ORIGIN,
      CHAT_BOT: "1",
      BOT_LOGIN: BOT.login,
    },
    outboundService: twitch,
    serviceBindings: {
      ASSETS: async (request) => {
        const name = decodeURIComponent(new URL(request.url).pathname),
          file = path.join(built, "assets", name.endsWith("/") ? name + "index.html" : name);
        try {
          return new Response(await readFile(file), {
            headers: { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" },
          });
        } catch {
          return new Response("Not found", { status: 404 });
        }
      },
    },
  }),
);

/** One webhook from Twitch to the Worker, signed with the subscription's own secret (or a wrong one). */
async function deliver(sub: Subscription, type: string, extra: object, secret = sub.transport.secret) {
  assert.ok(secret, "the Worker gave its subscription a secret");
  const id = randomUUID(),
    at = new Date().toISOString(),
    { secret: _, ...transport } = sub.transport,
    raw = JSON.stringify({ subscription: { ...sub, transport }, ...extra });
  const signature =
    "sha256=" +
    createHmac("sha256", secret)
      .update(id + at + raw)
      .digest("hex");
  return mf.dispatchFetch(sub.transport.callback, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Twitch-Eventsub-Message-Id": id,
      "Twitch-Eventsub-Message-Timestamp": at,
      "Twitch-Eventsub-Message-Signature": signature,
      "Twitch-Eventsub-Message-Type": type,
      "Twitch-Eventsub-Subscription-Type": sub.type,
      "Twitch-Eventsub-Subscription-Version": sub.version,
    },
    body: raw,
  });
}
/** A viewer's chat line, as Twitch describes it. */
const line = (text: string) => ({
  event: {
    broadcaster_user_id: STREAMER.id,
    broadcaster_user_login: STREAMER.login,
    broadcaster_user_name: STREAMER.display_name,
    chatter_user_id: "7050",
    chatter_user_login: "viewer",
    chatter_user_name: "Viewer",
    message_id: randomUUID(),
    message: { text, fragments: [{ type: "text", text }] },
    message_type: "text",
    color: "",
    badges: [],
  },
});
async function until(what: string, done: () => boolean) {
  for (const started = Date.now(); !done(); await new Promise((r) => setTimeout(r, 50)))
    if (Date.now() - started > 10_000) throw new Error("timed out: " + what);
}

let passed = 0;
const ok = (name: string) => {
  passed++;
  console.log("ok - " + name);
};
let browser: Awaited<ReturnType<typeof launchChrome>> | undefined;
try {
  const server = await mf.ready;
  // The bot account, signed in once by the owner: the record /auth/callback writes for it.
  const auth = await mf.getDurableObjectNamespace("AUTH");
  const saved = await auth.get(auth.idFromName("auth")).fetch("https://auth/entry?key=bot:twitch", {
    method: "POST",
    headers: { "X-Mini-Internal": INTERNAL, "Content-Type": "application/json" },
    body: JSON.stringify({
      value: { id: BOT.id, login: BOT.login, at: Date.now() },
      expires: Date.now() + 3_600_000,
    }),
  });
  assert.equal(saved.status, 200);

  browser = await launchChrome([
    // this server and nothing else: any other name fails to resolve, so no page can reach Twitch
    `--host-resolver-rules=MAP ${HOST} 127.0.0.1:${server.port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
    "--ignore-certificate-errors",
  ]);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ignoreHTTPSErrors: true });
  // Twitch's own sign-in page: it answers yes at once
  await context.route("https://id.twitch.tv/**", async (route) => {
    const asked = new URL(route.request().url()).searchParams;
    granted = (asked.get("scope") || "").split(" ").filter(Boolean);
    const back =
      asked.get("redirect_uri") + "?" + new URLSearchParams({ code: "yes", state: asked.get("state") || "" });
    await route.fulfill({
      contentType: "text/html",
      body: `<script>location.replace(${JSON.stringify(back)})</script>`,
    });
  });
  const page = await context.newPage();
  // The admin page re-reads its state every 3 seconds. The fake clock keeps running in real time, and fastForward skips
  // ahead, so shown() skips 3 seconds at a time until the wanted text shows.
  await page.clock.install();
  const shown = async (target: ReturnType<typeof page.locator>) => {
    let done = false;
    const seen = target.waitFor({ timeout: 15_000 }).finally(() => (done = true));
    seen.catch(() => {});
    while (!done) {
      await page.clock.fastForward(3_000);
      await Promise.race([seen, new Promise((r) => setTimeout(r, 1000))]).catch(() => {});
    }
    await seen;
  };
  const shots = path.join(root, "screenshots");
  mkdirSync(shots, { recursive: true });

  await page.goto(ORIGIN + "/start/");
  // Playwright does not route a redirected request, so the redirect to id.twitch.tv meets the host-resolver rule above and
  // is refused. Open that same address ourselves: the route answers it, and we skip Chrome's own retry a second later.
  const refused = page.waitForEvent("requestfailed", (r) => new URL(r.url()).host === "id.twitch.tv");
  await page.locator("#signup-actions a.btn-primary").click();
  await page.goto((await refused).url(), { waitUntil: "commit" });
  await page.locator(".pact").waitFor({ timeout: 15_000 });
  await page.locator("#pact-next", { hasText: "Yes, that's my channel" }).waitFor({ timeout: 15_000 });
  await shown(page.locator(".pact-log", { hasText: "NewStreamer" }));
  assert.equal(subscriptions.length, 0, "the bot stays out until the seal");
  await page.screenshot({ path: path.join(shots, "twitch-loop-question.png") });
  ok("a new streamer is asked about their channel, and the bot has not joined yet");

  await page.locator("#pact-next").click();
  await page.locator("#pact-next", { hasText: "Got it" }).waitFor({ timeout: 15_000 });
  await page.locator("#pact-next").click();
  await page.locator("#pact-next", { hasText: "Sounds good" }).waitFor({ timeout: 15_000 });
  await page.locator("#pact-next").click();
  await page.locator("#pact-next", { hasText: "Deal" }).waitFor({ timeout: 15_000 });
  await page.locator("#pact-next").click();
  await page.locator("#pact-seal").waitFor({ timeout: 15_000 });
  assert.equal(subscriptions.length, 0, "the bot stays out until the seal");
  await page.locator("#pact-seal").focus();
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/admin\/\?.*channel=newstreamer/, { timeout: 15_000 });
  await until("the chat subscription", () => subscriptions.length === 1);
  const sub = subscriptions[0]!; // !: until() saw one
  assert.equal(sub.type, "channel.chat.message");
  assert.deepEqual(sub.condition, { broadcaster_user_id: STREAMER.id, user_id: BOT.id });
  assert.match(sub.transport.callback, new RegExp("^" + ORIGIN.replaceAll(".", "\\.") + "/api/eventsub/[0-9a-f]{32}$"));
  ok("the yes subscribes the bot to that channel's chat, and to no other");

  const challenge = await deliver(sub, "webhook_callback_verification", { challenge: "prove-it" });
  assert.deepEqual([challenge.status, await challenge.text()], [200, "prove-it"]);
  sub.status = "enabled";
  await shown(page.locator("#check-bot", { hasText: "Done" }));
  await shown(page.locator("#check-fray", { hasText: "Not tried yet." }));
  ok("the Worker answers Twitch's check; the bot step is Done and !fray is To do");

  assert.equal((await deliver(sub, "notification", line("!fray"), "a-wrong-secret")).status, 403);
  assert.equal((await deliver(sub, "notification", line("hello"))).status, 204);
  assert.equal(chat.length, 0);
  ok("a forged !fray is refused, and plain chat gets no answer");

  dropNext = "msg_rejected";
  assert.equal((await deliver(sub, "notification", line("!fray"))).status, 204);
  await until("the dropped answer", () => chat.length === 1);
  if (!(await page.locator("#fray-live").isVisible())) await page.locator("#check-fray .step-toggle").click();
  await shown(page.locator("#fray-live", { hasText: "its answer didn't go out" }));
  assert.doesNotMatch(await page.locator("#check-fray").innerText(), /\bDone\b/);
  await page.locator("#check-fray").screenshot({ path: path.join(shots, "twitch-loop-dropped.png") });
  ok("an answer Twitch drops keeps the step open and says why");

  const asked = line("!fray");
  assert.equal((await deliver(sub, "notification", asked)).status, 204);
  await until("the answer", () => chat.length === 2);
  const answer = chat[1]!; // !: until() saw two
  assert.deepEqual(
    [answer.broadcaster_id, answer.sender_id, answer.reply_parent_message_id],
    [STREAMER.id, BOT.id, asked.event.message_id],
  );
  assert.match(answer.message, /^PixFray duels: !fight @name/);
  await shown(page.locator("#check-fray", { hasText: "The bot answered" }));
  await shown(page.locator("#check-fray", { hasText: "Done" }));
  await page.screenshot({ path: path.join(shots, "twitch-loop-done.png") });
  ok(
    "!fray is answered as the bot, in reply to the viewer, and the step turns Done: " + JSON.stringify(answer.message),
  );

  assert.deepEqual(unexpected, [], "every Twitch call the Worker made is one the stand-in knows");
  console.log(`\n${passed} passed; real Twitch was not contacted`);
} finally {
  await browser?.close();
  await mf.dispose();
}
