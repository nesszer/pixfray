// OBS Browser Source link for this channel (mod controls): the field on the Stream setup tab and the short one in the
// Control room's Overlay box.
// Character size, duel announcements and the on-screen limit are channel settings (src/admin/arena.ts), not part of the link, so they change without touching OBS.
import { overlayLinks } from "./obs-link.ts";
import { $, CHANNEL } from "./ui.ts";
import { S } from "./admin/state.ts";
const size = $<HTMLInputElement>("#size");
const tile = $<HTMLAnchorElement>("#obs-tile");
const obsUrl = $<HTMLInputElement>("#obs-url");
const OBS_DONE = "Copied. Paste it into your OBS Browser Source.";
export function renderOverlayLinks() {
  const name = $("#obs-tile strong").textContent; // the source is named as the tile
  const links = overlayLinks(location.origin, CHANNEL, size.value, name, S.admin?.overlayKey);
  $<HTMLInputElement>("#cr-obs-url").value = obsUrl.value = links.overlay;
  $<HTMLAnchorElement>("#preview-link").href = links.preview;
  tile.href = links.drop;
  $<HTMLAnchorElement>("#demo").href = links.demo;
  $<HTMLOutputElement>("#size-label").value = size.value + "px";
}
size.addEventListener("input", renderOverlayLinks);
async function copyLink(input: HTMLInputElement, status: HTMLParagraphElement, done: string, reveal?: () => void) {
  try {
    await navigator.clipboard.writeText(input.value);
    status.textContent = done;
  } catch {
    reveal?.();
    input.focus();
    input.select();
    status.textContent = "Select the URL and copy it with Ctrl+C.";
  }
}
// The Stream setup field sits inside a closed details, so a failed copy has to open it before selecting the URL.
$("#copy").addEventListener("click", () =>
  copyLink(obsUrl, $<HTMLParagraphElement>("#copy-status"), OBS_DONE, () => {
    $<HTMLDetailsElement>("#obs-manual").open = true;
  }),
);
$("#cr-copy-link").addEventListener("click", () =>
  copyLink($<HTMLInputElement>("#cr-obs-url"), $<HTMLParagraphElement>("#cr-copy-status"), OBS_DONE),
);
// a click would open the overlay over this page, and Enter can't drag: both copy the link instead
tile.addEventListener("click", (e) => {
  e.preventDefault();
  copyLink(
    obsUrl,
    $<HTMLParagraphElement>("#copy-status"),
    "Link copied. Drag the tile onto the OBS preview, or paste the link into a Browser Source.",
    () => {
      $<HTMLDetailsElement>("#obs-manual").open = true;
    },
  );
});
renderOverlayLinks();
