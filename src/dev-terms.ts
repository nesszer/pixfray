import { h } from "./ui.ts";
import type { Channel, Channels } from "./parse.ts";

/** One channel's Terms cell on the owner page: current, older, not agreed yet, or unknown when the listing failed. */
export function termsCell(
  terms: { version: string; at: number } | null | undefined,
  currentVersion: string,
  fmtTime: (ms: number) => string,
): HTMLElement {
  if (terms === undefined) return h("td", {}, h("span", { class: "muted" }, "Unknown"));
  if (terms === null) return h("td", {}, h("span", { class: "muted" }, "Not yet"));
  const current = currentVersion !== "" && terms.version >= currentVersion;
  return h(
    "td",
    {},
    h("span", { class: "badge " + (current ? "positive" : "warning") }, current ? "Agreed" : "Older"),
    h("div", { class: "small muted" }, `${terms.version} · ${fmtTime(terms.at)}`),
  );
}

/** The terms summary a channel row shows, or undefined when the owner overview could not list agreements. */
export function channelTerms(d: Channels, c: Channel | undefined, login: string) {
  return d.termsKnown === false ? undefined : c ? c.terms : d.builtinTerms?.[login];
}
