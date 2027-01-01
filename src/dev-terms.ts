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

// Why a sign-up waits for approval (server/channels.ts reviewReasons).
const REVIEW: Record<string, string | undefined> = {
  young: "Twitch account under 30 days old",
  never_streamed: "no past broadcast, not Affiliate or Partner",
  unchecked: "past broadcasts couldn't be checked",
  kick_no_subscribers: "Kick channel has no active subscribers (Kick gives no account age)",
  kick_unchecked: "Kick channel details couldn't be checked",
};

/** The reasons a channel is waiting for owner approval, in words. */
export const reviewReasons = (c: Channel) => (c.review ? c.review.reasons : []).map((r) => REVIEW[r] || r).join("; ");

/** The terms summary a channel row shows, or undefined when the owner overview could not list agreements. */
export function channelTerms(d: Channels, c: Channel | undefined, login: string) {
  return d.termsKnown === false ? undefined : c ? c.terms : d.builtinTerms?.[login];
}
