// launchChrome refuses HEADLESS before it starts Chrome (AGENTS.md: browser tests run headed).
import test from "node:test";
import assert from "node:assert/strict";

test("HEADLESS is refused before Chrome starts", async () => {
  // CHROME_PATH is read when chrome.ts loads; a binary that exits at once keeps the run cheap if the guard is missing
  process.env.CHROME_PATH = "/usr/bin/false";
  process.env.HEADLESS = "1";
  try {
    const { launchChrome } = await import("./chrome.ts");
    await assert.rejects(launchChrome(), {
      message: "HEADLESS is not supported: browser tests run headed with GPU flags (AGENTS.md)",
    });
  } finally {
    delete process.env.HEADLESS;
  }
});
