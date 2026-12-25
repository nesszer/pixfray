import assert from "node:assert/strict";
import { test } from "node:test";
import { overlayLinks } from "../src/obs-link.ts";

test("the drag tile's link is the overlay link plus the name and size OBS reads on drop", () => {
  const { overlay, drop, demo } = overlayLinks("https://pixfray.xyz", "nesszerra", "72", "PixFray overlay");
  assert.equal(overlay, "https://pixfray.xyz/overlay.html?channel=nesszerra&size=72&arena=1");
  // %20, not "+": OBS would name the source "PixFray+overlay"
  assert.equal(drop, overlay + "&layer-name=PixFray%20overlay&layer-width=1920&layer-height=1080");
  assert.equal(demo, overlay + "&demo=1");
});

test("only the live overlay button's link carries preview=1, never the drag tile or the copied link", () => {
  const { overlay, drop, preview } = overlayLinks("https://pixfray.xyz", "nesszerra", "64", "PixFray overlay");
  assert.equal(preview, overlay + "&preview=1");
  assert.equal(overlay.includes("preview"), false);
  assert.equal(drop.includes("preview"), false);
});
