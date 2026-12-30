import { h } from "./ui.ts";

/** One channel's Terms cell on the owner page: current, older, or not agreed yet. */
export function termsCell(
  terms: { version: string; at: number } | null | undefined,
  currentVersion: string,
  fmtTime: (ms: number) => string,
): HTMLElement {
  if (!terms) return h("td", {}, h("span", { class: "muted" }, "Not yet"));
  const current = currentVersion !== "" && terms.version >= currentVersion;
  return h(
    "td",
    {},
    h("span", { class: "badge " + (current ? "positive" : "warning") }, current ? "Agreed" : "Older"),
    h("div", { class: "small muted" }, `${terms.version} · ${fmtTime(terms.at)}`),
  );
}
