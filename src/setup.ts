// OBS Browser Source link for this channel (mod controls, Stream setup tab).
// Character size, duel announcements and the on-screen limit are channel settings (src/admin/arena.ts), not part of the link, so they change without touching OBS.
import { overlayLinks } from "./obs-link.ts";
import { $, CHANNEL } from "./ui.ts";
const size = $<HTMLInputElement>("#size");
const tile = $<HTMLAnchorElement>("#obs-tile");
function update() {
  const name = $("#obs-tile strong").textContent; // the source is named as the tile
  const links = overlayLinks(location.origin, CHANNEL, size.value, name);
  $<HTMLInputElement>("#obs-url").value = links.overlay;
  $<HTMLAnchorElement>("#preview-link").href = links.preview;
  tile.href = links.drop;
  $<HTMLAnchorElement>("#demo").href = links.demo;
  $<HTMLOutputElement>("#size-label").value = size.value + "px";
}
size.addEventListener("input", update);
async function copyLink(done: string) {
  const input = $<HTMLInputElement>("#obs-url");
  const status = $<HTMLParagraphElement>("#copy-status");
  try {
    await navigator.clipboard.writeText(input.value);
    status.textContent = done;
  } catch {
    $<HTMLDetailsElement>("#obs-manual").open = true; // the field has to show before it can be selected
    input.focus();
    input.select();
    status.textContent = "Select the URL and copy it with Ctrl+C.";
  }
}
$("#copy").addEventListener("click", () => copyLink("Copied. Paste it into your OBS Browser Source."));
// a click would open the overlay over this page, and Enter can't drag: both copy the link instead
tile.addEventListener("click", (e) => {
  e.preventDefault();
  copyLink("Link copied. Drag the tile onto the OBS preview, or paste the link into a Browser Source.");
});
update();
