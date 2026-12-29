import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { overlayLinks } from "../src/obs-link.ts";

test("the copied link is the short /o/<channel> address with no query string", () => {
  const { overlay } = overlayLinks("https://pixfray.xyz", "nesszerra", "60", "PixFray overlay");
  assert.equal(overlay, "https://pixfray.xyz/o/nesszerra");
  assert.equal(overlay.includes("?"), false, "the short link carries no query string");
  assert.equal(overlay.includes("size"), false, "a new link carries no size");
  assert.equal(overlay.endsWith("/"), false, "no trailing slash");
});

test("the drag tile's link is the overlay link plus the name OBS reads on drop; the size is a channel setting", () => {
  const { overlay, drop, demo } = overlayLinks("https://pixfray.xyz", "nesszerra", "72", "PixFray overlay");
  assert.equal(overlay, "https://pixfray.xyz/o/nesszerra");
  // %20, not "+": OBS would name the source "PixFray+overlay"
  assert.equal(drop, overlay + "?layer-name=PixFray%20overlay&layer-width=1920&layer-height=1080");
  assert.equal(drop.includes("size"), false);
  assert.equal(drop.includes("preview"), false);
  // the demo picture plays made-up duels with no channel settings, so it keeps the size on /overlay.html
  assert.equal(demo, "https://pixfray.xyz/overlay.html?channel=nesszerra&arena=1&demo=1&size=72");
});

test("only the live overlay button's link carries preview=1, and no link carries a size", () => {
  const { overlay, drop, preview } = overlayLinks("https://pixfray.xyz", "nesszerra", "64", "PixFray overlay");
  assert.equal(preview, "https://pixfray.xyz/overlay.html?channel=nesszerra&arena=1&preview=1");
  assert.equal(overlay.includes("preview"), false);
  assert.equal(drop.includes("preview"), false);
  assert.equal(preview.includes("size"), false);
});

test("public/_redirects sends the copied short link to the overlay with arena=1", () => {
  // local cf dev does not run static _redirects rules; live redirects are verified in tests/staging-check.ts
  const { overlay } = overlayLinks("https://pixfray.xyz", "nesszerra", "60", "PixFray overlay");
  const pathname = new URL(overlay).pathname;
  const rules = readFileSync(path.join(import.meta.dirname, "..", "public", "_redirects"), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .map((line) => line.split(/\s+/));
  const rule = rules.find(([from]) => {
    if (!from) return false;
    const parts = from.split("/");
    const got = pathname.split("/");
    return parts.length === got.length && parts.every((p, i) => p.startsWith(":") || p === got[i]);
  });
  assert.ok(rule, `no _redirects rule matches ${pathname}`);
  const [from, to, status] = rule;
  assert.equal(from, "/o/:channel");
  const channelSeg = pathname.split("/")[2];
  assert.ok(to && channelSeg, "redirect target and channel segment exist");
  const resolved = to.replace(":channel", channelSeg);
  assert.equal(resolved, "/overlay?channel=nesszerra&arena=1");
  assert.equal(status, "302");
});
