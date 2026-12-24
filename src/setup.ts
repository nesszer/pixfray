// OBS Browser Source link for this channel (mod controls, Stream setup tab).
// Duel announcements and the on-screen limit are channel settings (src/admin.ts), not part of the link, so they change without touching OBS.
import { $, CHANNEL } from "./ui.ts";
const size = $<HTMLInputElement>("#size");
const tile = $<HTMLAnchorElement>("#obs-tile");
// OBS adds a dropped link as a Browser Source; it reads the layer-* fields for the source's name and size and takes
// them off the URL (AddDropURL in obs-studio's OBSBasic_Dropfiles.cpp).
function dropUrl(overlay: string) {
  const url = new URL(overlay);
  url.searchParams.set("layer-name", tile.querySelector("strong")?.textContent || "Overlay"); // the source is named as the tile
  url.searchParams.set("layer-width", "1920");
  url.searchParams.set("layer-height", "1080");
  return url.href;
}
function update() {
  const url = new URL("/overlay.html", location.href);
  url.searchParams.set("channel", CHANNEL);
  url.searchParams.set("size", size.value);
  url.searchParams.set("arena", "1"); // shared duels from the server; remove for the chat-only v1 overlay
  $<HTMLInputElement>("#obs-url").value = url.href;
  $<HTMLAnchorElement>("#preview-link").href = url.href;
  tile.href = dropUrl(url.href);
  url.searchParams.set("demo", "1");
  $<HTMLAnchorElement>("#demo").href = url.href;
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
