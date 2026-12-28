import assert from "node:assert/strict";
import { test } from "node:test";
import { overlayLinks } from "../src/obs-link.ts";

test("the drag tile's link is the overlay link plus the name OBS reads on drop; the size is a channel setting", () => {
  const { overlay, drop, demo } = overlayLinks("https://pixfray.xyz", "nesszerra", "72", "PixFray overlay");
  assert.equal(overlay, "https://pixfray.xyz/overlay.html?channel=nesszerra&arena=1");
  assert.equal(overlay.includes("size"), false, "a new link carries no size");
  // %20, not "+": OBS would name the source "PixFray+overlay"
  assert.equal(drop, overlay + "&layer-name=PixFray%20overlay&layer-width=1920&layer-height=1080");
  assert.equal(drop.includes("size"), false);
  // the demo picture plays made-up duels with no channel settings, so it keeps the size
  assert.equal(demo, overlay + "&demo=1&size=72");
});

test("only the live overlay button's link carries preview=1, and no link carries a size", () => {
  const { overlay, drop, preview } = overlayLinks("https://pixfray.xyz", "nesszerra", "64", "PixFray overlay");
  assert.equal(preview, overlay + "&preview=1");
  assert.equal(overlay.includes("preview"), false);
  assert.equal(drop.includes("preview"), false);
  assert.equal(preview.includes("size"), false);
});
