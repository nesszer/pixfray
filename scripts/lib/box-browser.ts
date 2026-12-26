// Which browser the tests on a cloud box use: Blood Browser, or Chromium with TEST_BROWSER=chromium. scripts/box-browser.sh
// sets it up on the box and scripts/box-chrome.sh starts it.
export type BoxBrowser = "blood" | "chromium";

export function readBrowser(value: string | undefined): BoxBrowser {
  if (value === undefined || value === "") return "blood";
  if (value === "blood" || value === "chromium") return value;
  throw new Error(`TEST_BROWSER must be blood or chromium, got "${value}"`);
}

// Runs before the start line, so a failed download shows as NO BOX and not as a failed test.
export const setupLine = (browser: BoxBrowser) => "bash scripts/box-browser.sh " + browser;

// What `env` gets in front of the test command.
export const browserEnv = (browser: BoxBrowser) => `TEST_BROWSER=${browser} CHROME_PATH="$PWD/scripts/box-chrome.sh"`;
