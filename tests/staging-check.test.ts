// The no-browser staging check's helpers (scripts/lib/staging-check.ts): production refusal, the dev token and its
// redaction, public/_headers rules, the live snapshot's shape and which channel fake chat may use. No network.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import siteConfig from "../site.config.js";
import {
  baseUrl,
  comparableLists,
  devToken,
  edgeHit,
  edgeWaitMs,
  headerProblems,
  headersFor,
  parseFlags,
  parseHeadersFile,
  pickChatChannel,
  productionRefusal,
  realChatReason,
  redact,
  secretsPath,
  snapshotProblem,
  summarize,
} from "../scripts/lib/staging-check.ts";
import type { PublicChat } from "../scripts/lib/staging-check.ts";

const CONFIG = {
  origins: { production: "https://prod.example", test: "https://staging.example" },
  media: "https://media.alice.example",
  source: "https://code.alice.example",
  channelDomains: { production: { "chat.alice.example": "alice" }, test: { "chat-test.alice.example": "alice" } },
};

test("staging check: the test origin by default; production and its channel domains are refused", () => {
  assert.equal(baseUrl({}, CONFIG), "https://staging.example");
  assert.equal(baseUrl({ MINI_BASE_URL: "http://127.0.0.1:5173/" }, CONFIG), "http://127.0.0.1:5173");
  assert.equal(productionRefusal("https://staging.example", CONFIG), "");
  assert.equal(productionRefusal("https://chat-test.alice.example", CONFIG), "");
  for (const base of [
    "https://prod.example",
    "https://PROD.example/",
    "http://prod.example:8443",
    "https://chat.alice.example",
    "https://prod.example.",
  ])
    assert.match(productionRefusal(base, CONFIG), /^refusing to run against production/, base);
  assert.match(productionRefusal("not a url", CONFIG), /^not a URL/);
  // the real site.config.js: its production origin is refused, its test origin is not
  assert.notEqual(productionRefusal(siteConfig.origins.production, siteConfig), "");
  assert.equal(productionRefusal(siteConfig.origins.test, siteConfig), "");
});

test("staging check: the dev token comes from the environment, else the secrets file, and is redacted from errors", () => {
  const token = "tok_" + "x".repeat(40);
  assert.equal(secretsPath({}, "/home/me"), "/home/me/.pixfray/secrets.test.json");
  assert.equal(secretsPath({ MINI_SECRETS: "/tmp/s.json" }, "/home/me"), "/tmp/s.json");
  assert.equal(devToken({ DEV_TOOLS_TOKEN: token }, '{"DEV_TOOLS_TOKEN":"other"}'), token);
  assert.equal(devToken({}, JSON.stringify({ DEV_TOOLS_TOKEN: token })), token);
  assert.equal(devToken({}, "{not json"), "");
  assert.equal(devToken({}, null), "");
  assert.equal(devToken({}, '{"DEV_TOOLS_TOKEN":5}'), "");
  const shown = redact(`fetch failed for ${token}; Authorization: Bearer ${token}`, [token]);
  assert.ok(!shown.includes(token), shown);
  assert.equal(shown, "fetch failed for [redacted]; Authorization: Bearer [redacted]");
  assert.equal(redact("Authorization: Bearer abc.DEF-123", []), "Authorization: Bearer [redacted]", "any bearer value");
  assert.equal(redact("short ab", ["ab"]), "short ab", "too short to be a token");
});

test("staging check: public/_headers rules as Cloudflare applies them, and the header comparison", () => {
  const rules = parseHeadersFile(fs.readFileSync(new URL("../public/_headers", import.meta.url), "utf8"));
  const png = headersFor(rules, "/assets/adventurer.png");
  assert.equal(png["cache-control"], "public, max-age=86400, stale-while-revalidate=604800");
  assert.equal(png["x-content-type-options"], "nosniff", "the /* rule applies too");
  assert.equal(headersFor(rules, "/assets/build/app-1.js")["cache-control"], "public, max-age=31536000, immutable");
  assert.equal(headersFor(rules, "/hats.js")["cache-control"], "public, max-age=300, stale-while-revalidate=604800");
  assert.equal(headersFor(rules, "/overlay.js")["cache-control"], "public, max-age=300, stale-while-revalidate=604800");
  assert.equal(headersFor(rules, "/admin/")["x-frame-options"], "DENY");
  assert.equal(headersFor(rules, "/overlay")["x-frame-options"], undefined, "the overlay stays frameable");
  assert.match(headersFor(rules, "/overlay")["cache-control"] || "", /no-transform/);
  const rootCsp = headersFor(rules, "/")["content-security-policy"] || "";
  const playCsp = headersFor(rules, "/play/")["content-security-policy"] || "";
  assert.equal(rootCsp, headersFor(rules, "/start/")["content-security-policy"]);
  assert.match(rootCsp, /script-src[^;]*https:\/\/challenges\.cloudflare\.com/);
  assert.match(rootCsp, /frame-src[^;]*https:\/\/challenges\.cloudflare\.com/);
  assert.equal(playCsp, headersFor(rules, "/admin/")["content-security-policy"]);
  assert.doesNotMatch(playCsp, /challenges\.cloudflare\.com/);
  assert.match(playCsp, /frame-ancestors 'none'/);
  const joined = headersFor(parseHeadersFile("/*\n  X-A: 1\n/a\n  X-A: 2\n"), "/a");
  assert.equal(joined["x-a"], "1, 2", "two rules setting one header join");
  const answer = new Headers({ "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800" });
  assert.deepEqual(headerProblems(answer, { "cache-control": png["cache-control"] ?? "" }), []);
  assert.deepEqual(headerProblems(new Headers({ "Cache-Control": "no-store" }), { "cache-control": "public" }), [
    'cache-control is "no-store" (want "public")',
  ]);
  assert.deepEqual(headerProblems(new Headers(), { "x-a": "1", "x-b": "2" }, ["x-b"]), ['x-b missing (want "2")']);
  assert.equal(edgeHit(new Headers({ "X-PixFray-Edge": "hit" })), true);
  assert.equal(edgeHit(new Headers()), false);
});

test("staging check: the live socket's first frame must be this channel's snapshot", () => {
  const snapshot = {
    type: "snapshot",
    channel: "nesszerra",
    revision: 4,
    paused: false,
    serverNow: 1,
    chat: { connected: true, lastSeen: 0, status: "enabled", bot: false, local: true },
    players: [],
    duels: [],
    events: [],
  };
  assert.equal(snapshotProblem(JSON.stringify(snapshot), "nesszerra"), "");
  assert.match(snapshotProblem(JSON.stringify(snapshot), "miolafff"), /^channel is nesszerra/);
  assert.match(snapshotProblem(JSON.stringify({ ...snapshot, type: "looks" }), "nesszerra"), /^type is looks/);
  assert.match(snapshotProblem(JSON.stringify({ ...snapshot, revision: "4" }), "nesszerra"), /wrong type/);
  assert.match(snapshotProblem("pong", "nesszerra"), /^not JSON/);
});

test("staging check: fake chat picks the first channel whose chat isn't real; connected or pending Twitch chat is passed over", async () => {
  assert.equal(realChatReason({ connected: true, status: "enabled", bot: true }), "the PixFray bot posts in its chat");
  assert.equal(realChatReason({ connected: true, status: "enabled", bot: false }), "chat is connected to Twitch");
  assert.equal(realChatReason({ connected: false, status: "enabled" }), "its Twitch subscription is enabled");
  assert.match(realChatReason({ connected: false, status: "webhook_callback_verification_pending" }), /pending$/);
  assert.equal(realChatReason({ connected: true, status: "enabled", bot: false, local: true }), "", "fake chat's own");
  assert.equal(realChatReason({ connected: false, status: "authorization_revoked" }), "");
  assert.equal(realChatReason({ connected: false, status: "subscription_missing" }), "");
  assert.equal(realChatReason(null), "no chat state");
  const chats: Record<string, PublicChat | null> = {
    alpha: { connected: true, status: "enabled", bot: true },
    beta: { connected: false, status: "pending" },
    gamma: null,
    delta: { connected: false, status: "authorization_revoked", bot: false },
    omega: { connected: false, status: "disconnected" },
  };
  const read = async (c: string) => {
    if (c === "gamma") throw new Error("503");
    return chats[c] ?? null;
  };
  const picked = await pickChatChannel(Object.keys(chats), read);
  assert.equal(picked.channel, "delta");
  assert.deepEqual(picked.passed, [
    "alpha: the PixFray bot posts in its chat",
    "beta: its Twitch subscription is pending",
    "gamma: state unreadable: 503",
  ]);
  assert.deepEqual(await pickChatChannel(["alpha", "beta"], read), {
    channel: "",
    passed: ["alpha: the PixFray bot posts in its chat", "beta: its Twitch subscription is pending"],
  });
});

test("staging check: waits out the edge's HTML 403/429, never the Worker's JSON answers", () => {
  assert.equal(edgeWaitMs(429, "text/html", "10"), 10_000);
  assert.equal(edgeWaitMs(403, "text/html; charset=UTF-8", null), 10_000);
  assert.equal(edgeWaitMs(429, "text/html", "3600"), 10_000);
  assert.equal(edgeWaitMs(429, "application/json", "60"), 0);
  assert.equal(edgeWaitMs(429, null, "7"), 7_000);
  assert.equal(edgeWaitMs(500, "text/html", "10"), 0);
  assert.equal(edgeWaitMs(200, "text/html", null), 0);
});

test("staging check: flags and the summary's exit status", () => {
  assert.deepEqual(parseFlags([], "home"), { channel: "home", chatChannel: "", noChat: false, noRestore: false });
  assert.deepEqual(parseFlags(["--channel", "Alpha", "--chat-channel=beta", "--no-chat", "--no-restore"], "home"), {
    channel: "alpha",
    chatChannel: "beta",
    noChat: true,
    noRestore: true,
  });
  assert.throws(() => parseFlags(["--via", "x"], "home"), /unknown flag --via/);
  assert.throws(() => parseFlags(["--channel", "a/b"], "home"), /not a channel name/);
  const ok = summarize([
    { name: "a", outcome: "PASS", ms: 1, detail: "" },
    { name: "b", outcome: "SKIP", ms: 1, detail: "no token" },
  ]);
  assert.deepEqual(ok, { line: "1 passed, 0 failed, 1 skipped", failed: false });
  assert.equal(summarize([{ name: "c", outcome: "FAIL", ms: 1, detail: "x" }]).failed, true);
});

test("staging check: the restore comparison ignores only when a player was last seen", () => {
  const board = [{ username: "a", elo: 1000, lastSeen: 1 }],
    catalog = [{ id: "player" }];
  const before = comparableLists(board, catalog);
  assert.deepEqual(comparableLists([{ username: "a", elo: 1000, lastSeen: 2 }], catalog), before);
  assert.notEqual(comparableLists([{ username: "a", elo: 1001, lastSeen: 1 }], catalog).board, before.board);
  assert.notEqual(comparableLists([...board, { username: "b" }], catalog).board, before.board);
  assert.notEqual(comparableLists(board, [...catalog, { id: "v-x" }]).catalog, before.catalog);
  assert.throws(() => comparableLists({ error: "x" }, catalog), /not a list/);
});

test("staging check: a channel flag with no value is a usage error", () => {
  assert.throws(() => parseFlags(["--channel"], "home"), /--channel needs a value/);
  assert.throws(() => parseFlags(["--channel="], "home"), /--channel needs a value/);
  assert.throws(() => parseFlags(["--chat-channel"], "home"), /--chat-channel needs a value/);
});
