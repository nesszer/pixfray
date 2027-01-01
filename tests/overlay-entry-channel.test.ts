// The overlay entry configure() reads a channel key the way every other page does: a Kick link keeps kick:demo-ch
// instead of being stripped into a different Twitch login.
import test from "node:test";
import assert from "node:assert/strict";

test("overlay entry configure(): a Kick channel link keeps its canonical key", async () => {
  // browser globals read when overlay-stage loads; stubs are enough to read the configured channel
  const g = globalThis as Record<string, unknown>;
  const search = "?channel=kick:demo-ch";
  Object.assign(g, {
    location: {
      search,
      href: "https://pixfray.example/overlay.html" + search,
      origin: "https://pixfray.example",
      host: "pixfray.example",
      protocol: "https:",
    },
    document: { querySelector: () => null },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    window: g,
    self: g,
    top: g,
    addEventListener: () => {},
  });
  const stage = await import("../src/served/overlay-stage.ts");
  await stage.configure();
  assert.equal(stage.channel, "kick:demo-ch");
});
