// `cf dev` (Vite) does not apply public/_headers, so the overlay and the page's workers would load with no
// Content-Security-Policy in the browser tests. This adds the policies the deployed site sends (server/security.ts):
// OVERLAY_CSP on the overlay document and WORKER_CSP on a worker's own script (Vite serves those with ?worker_file,
// a build under /assets/build/), so a violation fails the test.
import type { BrowserContext, Page, Request } from "@playwright/test";
import { OVERLAY_CSP, WORKER_CSP } from "../server/security.ts";
function policyFor(url: URL, request: Request) {
  if (url.pathname.endsWith("/overlay.html")) return request.resourceType() === "document" ? OVERLAY_CSP : "";
  if (url.searchParams.has("worker_file")) {
    // In dev Vite serves the worker with its HMR client, which opens a same-origin websocket. The deployed worker has
    // no client, so only the dev worker's policy gets that origin; production builds keep WORKER_CSP unchanged.
    const ws = (url.protocol === "https:" ? "wss://" : "ws://") + url.host;
    return WORKER_CSP.replace("connect-src 'self'", `connect-src 'self' ${ws}`);
  }
  return /^\/assets\/build\/[\w-]*worker[\w-]*\.js$/.test(url.pathname) ? WORKER_CSP : "";
}
export async function enforceCsp(target: BrowserContext | Page): Promise<void> {
  await target.route(
    (url) => url.pathname.endsWith("/overlay.html") || url.pathname.includes("worker"),
    async (route) => {
      const csp = policyFor(new URL(route.request().url()), route.request());
      if (!csp) return route.fallback();
      try {
        const response = await route.fetch(),
          headers = response.headers();
        if (!headers["content-security-policy"]) headers["content-security-policy"] = csp;
        await route.fulfill({ response, headers });
      } catch (e) {
        // the page navigated or closed while the document was in flight; nothing is left to fulfill
        if (!/disposed|closed/i.test(String(e))) throw e;
      }
    },
  );
}
// Collects page errors and CSP refusals from `page` into `errors`, each prefixed with `tag`.
export function watchErrors(page: Page, errors: string[], tag = ""): void {
  page.on("pageerror", (e) => errors.push(tag + e.message));
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to (load|execute|apply|connect|create)/.test(m.text()))
      errors.push(tag + "CSP: " + m.text());
  });
}
