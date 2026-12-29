import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

// The mod page sections: the four tabs (Players, Rules, Characters, Stream setup) at /admin/?channel=<channel>
// are split into sections. One shared section switcher (nav.sec-nav with a.sec-link to #players/ranks and similar)
// moves between them. These tests read the page's files; tests/ui.ts clicks
// through the sections in a browser.

const ROOT = path.join(import.meta.dirname, "..");
const read = (rel: string) => readFile(path.join(ROOT, rel), "utf8");

const SECTION_TS = "src/admin/sections.ts";
const SECTION_CSS = "src/admin/sections.css";

// [control id, index of the .sec-pane it must sit in, counted from 0 inside its tab panel]
type Expect = [string, number];

const PLAYERS: Expect[] = [
  ["ranks-title", 0],
  ["ranks", 0],
  ["reset-all-ranks", 0],
  ["gift-title", 1],
  ["gift-form", 1],
  ["gift-user", 1],
  ["gift-amount", 1],
  ["gift-send", 1],
  ["gift-status", 1],
  ["pair-title", 2],
  ["pair-form", 2],
  ["pair-a", 2],
  ["pair-b", 2],
  ["pair-send", 2],
  ["pair-status", 2],
  ["crown-out-title", 3],
  ["crown-out-form", 3],
  ["crown-out-user", 3],
  ["crown-out-send", 3],
  ["crown-out-status", 3],
  ["crown-out", 3],
];

const CHARACTERS: Expect[] = [
  ["sprites-title", 0],
  ["sprite-count", 0],
  ["sprite-pending", 0],
  ["sprite-review-status", 0],
  ["sprite-live", 0],
  ["custom-title", 1],
  ["usage-title", 1],
  ["usage-bars", 1],
  ["custom-list", 1],
  ["upload-root", 1],
  ["pets-title", 2],
  ["pet-count", 2],
  ["pet-custom-list", 2],
  ["pet-form", 2],
  ["pet-file", 2],
  ["pet-label", 2],
  ["pet-tier", 2],
  ["pet-stat-wrap", 2],
  ["pet-stat", 2],
  ["pet-stat2-wrap", 2],
  ["pet-stat2", 2],
  ["pet-upload", 2],
  ["pet-upload-status", 2],
];

const CHAT: Expect[] = [
  ["setup-check", 0],
  ["check-title", 0],
  ["check-intro", 0],
  ["check-status", 0],
  ["checklist", 0],
  ["check-bot", 0],
  ["bot-actions", 0],
  ["bot-status", 0],
  ["check-overlay", 0],
  ["obs-setup", 0],
  ["obs-drag", 0],
  ["obs-tile", 0],
  ["live", 0],
  ["obs-drop-note", 0],
  ["copy", 0],
  ["copy-status", 0],
  ["obs-manual", 0],
  ["obs-url", 0],
  ["setup-overlay-note", 0],
  ["open-control-room", 0],
  ["picks", 0],
  ["picks-status", 0],
  ["check-fray", 0],
  ["fray-setup", 0],
  ["fray-text", 0],
  ["fray-open", 0],
  ["fray-copy", 0],
  ["fray-copy-status", 0],
  ["fray-live", 0],
  ["check-mods", 0],
  ["setup-account", 0],
  ["setup-account-name", 0],
  ["sample-stage", 0],
  ["sample-frame", 0],
  ["test-title", 0],
  ["test-log", 0],
  ["test-hint", 0],
  ["test-form", 0],
  ["test-input", 0],
  ["test-send", 0],
  ["chat-title", 1],
  ["chat-text", 1],
  ["chat-box", 1],
  ["bot-health", 1],
  ["connect-chat", 1],
  ["disconnect-chat", 1],
  ["chat-status", 1],
  ["owner-chat", 1],
  ["bot-commands", 2],
  ["bot-commands-title", 2],
  ["bot-commands-table", 2],
  ["command-form", 2],
  ["command-name", 2],
  ["command-reply", 2],
  ["command-save", 2],
  ["command-cancel", 2],
  ["command-status", 2],
  ["bot-counters", 2],
  ["bot-counters-table", 2],
  ["counter-status", 2],
  ["points", 3],
  ["points-title", 3],
  ["points-connect", 3],
  ["points-connect-text", 3],
  ["points-login", 3],
  ["points-table", 3],
  ["points-form", 3],
  ["points-title-input", 3],
  ["points-cost", 3],
  ["points-dollars", 3],
  ["points-add", 3],
  ["points-note", 3],
  ["points-status", 3],
  ["points-redemptions", 3],
  ["troubleshoot", 4],
  ["trouble-title", 4],
  ["checkin-test", 4],
  ["checkin-test-title", 4],
  ["checkin-test-text", 4],
  ["checkin-test-toggle", 4],
  ["checkin-test-status", 4],
  ["channel-power", 4],
  ["power-title", 4],
  ["power-text", 4],
  ["power-toggle", 4],
  ["power-status", 4],
];

// The HTML of the element with this id, up to its matching closing tag.
function blockOf(html: string, id: string): string {
  const open = new RegExp('<([a-zA-Z][\\w-]*)[^>]*\\bid="' + id + '"[^>]*>').exec(html);
  if (!open) return "";
  const tag = open[1] ?? ""; // ?? : the tag name is always captured when open matches
  const tagRe = new RegExp("<(/?)" + tag + "\\b[^>]*>", "g");
  tagRe.lastIndex = open.index;
  let depth = 0;
  for (let m = tagRe.exec(html); m; m = tagRe.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(open.index, m.index + m[0].length);
  }
  return "";
}

// Panel HTML for one tab, plus the positions of its .sec-pane openings.
function panelOf(html: string, panel: string) {
  const block = blockOf(html, panel);
  const panes = [...block.matchAll(/<[a-zA-Z][^>]*class="[^"]*\bsec-pane\b[^"]*"/g)].map((m) => m.index ?? 0);
  return { block, panes };
}

// The data-section value of each .sec-pane opening tag, in document order.
function sectionsOf(block: string): (string | null)[] {
  return [...block.matchAll(/<[a-zA-Z][^>]*class="[^"]*\bsec-pane\b[^"]*"[^>]*>/g)].map(
    (m) => /data-section="([^"]+)"/.exec(m[0])?.[1] ?? null,
  );
}

// Index of the .sec-pane that holds the id, or -1 when the id is not in the panel.
function paneIndexOf(panel: { block: string; panes: number[] }, id: string): number {
  const at = panel.block.indexOf('id="' + id + '"');
  if (at < 0) return -1;
  return panel.panes.filter((p) => p < at).length - 1;
}

function countId(html: string, id: string): number {
  return html.split('id="' + id + '"').length - 1;
}

async function html() {
  return read("admin/index.html");
}

// Static: the HTML layout

const ORDER: Record<string, string[]> = {
  "panel-players": ["ranks", "gift", "pair", "crown"],
  "panel-characters": ["review", "custom", "pets"],
  "panel-chat": ["steps", "chat", "commands", "rewards", "help"],
};

for (const [panel, expects, label] of [
  ["panel-players", PLAYERS, "Players"],
  ["panel-characters", CHARACTERS, "Characters"],
  ["panel-chat", CHAT, "Stream setup"],
] as const) {
  test("static: " + label + " has a .sec-layout with its sections in order", async () => {
    const page = await html();
    const p = panelOf(page, panel);
    assert.match(p.block, /class="[^"]*\bsec-layout\b/, label + " has no .sec-layout");
    const want = Math.max(...expects.map(([, n]) => n)) + 1;
    assert.equal(p.panes.length, want, label + " should have " + want + " .sec-pane wrappers");
    assert.deepEqual(
      sectionsOf(p.block),
      ORDER[panel],
      label + " sections must have these data-section values in order",
    );
    for (const [id, pane] of expects) {
      assert.equal(paneIndexOf(p, id), pane, "#" + id + " should sit in " + label + " section " + pane);
    }
  });
}

test("static: Rules has one form and the sections in order, with history last", async () => {
  const page = await html();
  const p = panelOf(page, "panel-rules");
  assert.match(p.block, /class="[^"]*\bsec-layout\b/, "Rules has no .sec-layout");
  assert.ok(p.panes.length >= 1, "Rules needs at least the history .sec-pane in admin/index.html");
  const last = p.panes.length - 1;
  assert.equal(paneIndexOf(p, "history-title"), last, "#history-title must be in the last section");
  assert.equal(paneIndexOf(p, "history"), last, "#history must be in the last section");
  const form = blockOf(page, "config-form");
  assert.ok(form.includes('id="config-fields"'), "#config-fields must sit inside #config-form");
  assert.ok(form.includes('id="config-bar"'), "#config-bar must sit inside #config-form");
  assert.equal(countId(page, "config-form"), 1, "#config-form must appear once");
  assert.equal(countId(page, "config-bar"), 1, "#config-bar must appear once");
  assert.ok(blockOf(page, "config-bar").includes('id="config-note"'), "#config-note must sit inside #config-bar");
  if (p.panes.length > 1) {
    assert.deepEqual(sectionsOf(p.block), ["duels", "ranking", "checkins", "dollars", "shop", "history"]);
  } else {
    assert.equal(sectionsOf(p.block)[0], "history", "the one static Rules pane must be data-section=history");
  }
});

test("static: #history-title is an h2 and there is no details.history", async () => {
  const page = await html();
  assert.match(page, /<h2[^>]*\bid="history-title"/, "#history-title must be an h2");
  assert.doesNotMatch(page, /<details[^>]*class="[^"]*\bhistory\b/, "there must be no details.history");
});

test("static: every details.sec-more is closed", async () => {
  const page = await html();
  const opens = [...page.matchAll(/<details\b[^>]*class="[^"]*\bsec-more\b[^"]*"[^>]*>/g)].map((m) => m[0]);
  assert.ok(opens.length > 0, "expected at least one closed details.sec-more disclosure in admin/index.html");
  for (const tag of opens) {
    assert.doesNotMatch(tag, /\sopen(\s|=|>|$)/, "details.sec-more must be closed: " + tag);
  }
});

test("static: every existing control id across the four tabs appears exactly once", async () => {
  const page = await html();
  const ids = [
    ...PLAYERS,
    ...CHARACTERS,
    ...CHAT,
    ["config-title", 0],
    ["config-form", 0],
    ["config-fields", 0],
    ["config-note", 0],
    ["config-bar", 0],
    ["config-save", 0],
    ["config-discard", 0],
    ["config-status", 0],
    ["history-title", 0],
    ["history", 0],
  ].map(([id]) => String(id));
  for (const id of ids) {
    assert.equal(countId(page, id), 1, "#" + id + " must appear exactly once in admin/index.html");
  }
});

test("static: the Stream setup steps pane holds #setup-check, #sample-frame and #test-form", async () => {
  const page = await html();
  const p = panelOf(page, "panel-chat");
  for (const id of ["setup-check", "sample-frame", "test-form"]) {
    assert.equal(paneIndexOf(p, id), 0, "#" + id + " must be in the steps section");
  }
});

test("static: #troubleshoot, #checkin-test and #channel-power sit in the help section", async () => {
  const page = await html();
  const p = panelOf(page, "panel-chat");
  assert.ok(p.panes.length > 0, "Stream setup has no .sec-pane wrappers yet");
  const last = p.panes.length - 1;
  for (const id of ["troubleshoot", "checkin-test", "channel-power"]) {
    assert.equal(paneIndexOf(p, id), last, "#" + id + " must be in the help section");
  }
});

// Static: sources and wiring

test("static: src/admin/sections.ts and src/admin/sections.css exist", () => {
  assert.ok(existsSync(path.join(ROOT, SECTION_TS)), SECTION_TS + " is missing");
  assert.ok(existsSync(path.join(ROOT, SECTION_CSS)), SECTION_CSS + " is missing");
});

test("static: src/admin.ts imports the sections css after control-room.css", async () => {
  const src = await read("src/admin.ts");
  const control = src.indexOf('import "./admin/control-room.css"');
  const sections = src.indexOf('import "./admin/sections.css"');
  assert.ok(control >= 0, "admin.ts must import ./admin/control-room.css");
  assert.ok(sections > control, "admin.ts must import ./admin/sections.css after ./admin/control-room.css");
});

test("static: tests/page-assets.ts lists sections.css right after control-room.css", async () => {
  const src = await read("tests/page-assets.ts");
  assert.match(src, /"src\/admin\/control-room\.css",\s*"src\/admin\/sections\.css"/);
});

test("static: DESIGN.md names .sec-layout, .sec-nav and .sec-link", async () => {
  const doc = await read("DESIGN.md");
  for (const cls of [".sec-layout", ".sec-nav", ".sec-link"]) {
    assert.ok(doc.includes(cls), "DESIGN.md must mention " + cls);
  }
});

for (const doc of ["docs/STREAMER_SETUP.md", "docs/PAGES.md", "docs/CONTRACTS.md"]) {
  test("static: " + doc + " describes sections and #tab/section hashes", async () => {
    const text = await read(doc);
    assert.match(text, /section/i, doc + " must describe sections");
    assert.match(text, /#(players|rules|characters|chat)\/[a-z-]+/, doc + " must show a #tab/section hash");
  });
}
