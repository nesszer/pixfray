// Which browser the tests on a cloud box use: Blood Browser, or Chromium with TEST_BROWSER=chromium. scripts/box-browser.sh
// sets it up on the box and scripts/box-chrome.sh starts it.
// With no TEST_BROWSER, a box that does not pass in Blood Browser runs again in Chromium, which visitors and OBS use, and
// that result counts. A named browser is the only one that runs.
export type BoxBrowser = "blood" | "chromium";

export function readBrowser(value: string | undefined): BoxBrowser {
  if (value === undefined || value === "") return "blood";
  if (value === "blood" || value === "chromium") return value;
  throw new Error(`TEST_BROWSER must be blood or chromium, got "${value}"`);
}

// Runs before the start line, so a failed download shows as NO BOX and not as a failed test.
export const setupLine = (browser: BoxBrowser) => "bash scripts/box-browser.sh " + browser;

// What `env` gets in front of the test command.
// Blood Browser can report an iframe's load as the page's own, and Playwright then waits 30 s after an action for a page
// load that never comes. The setting turns that wait off.
export const browserEnv = (browser: BoxBrowser) =>
  `TEST_BROWSER=${browser} CHROME_PATH="$PWD/scripts/box-chrome.sh"` +
  (browser === "blood" ? " PLAYWRIGHT_SKIP_NAVIGATION_CHECK=1" : "");

// True when a box that did not pass runs again in Chromium. Not when there was no box (null, 125, 4, or a 0 with no start
// line): that is no fault of the browser.
export const fallsBack = (chosen: string | undefined, passed: boolean, code: number | null) =>
  !chosen && !passed && code !== null && code !== 0 && code !== 125 && code !== 4;

// What a run prints last about the boxes that ran again, so a pass in Chromium never hides a problem in Blood Browser.
export const fallbackNote = (names: string[]) =>
  `did not pass in Blood Browser, so Chromium decided: ${names.join("; ")}`;
