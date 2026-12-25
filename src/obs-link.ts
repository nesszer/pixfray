// The overlay links on the Stream setup tab, built without the page so a unit test can check them.
export function overlayLinks(origin: string, channel: string, size: string, sourceName: string) {
  const url = new URL("/overlay.html", origin);
  url.searchParams.set("channel", channel);
  url.searchParams.set("size", size);
  url.searchParams.set("arena", "1"); // shared duels from the server; remove for the chat-only v1 overlay
  const overlay = url.href;
  // OBS adds a dropped link as a Browser Source; it reads the layer-* fields for the source's name and size and takes
  // them off the URL (AddDropURL in obs-studio's OBSBasic_Dropfiles.cpp). It keeps a "+" as a plus, so spaces go as %20.
  const drop = `${overlay}&layer-name=${encodeURIComponent(sourceName)}&layer-width=1920&layer-height=1080`;
  // the live link on the setup page: the page counts this viewer as a viewer, not a second overlay
  return { overlay, drop, demo: overlay + "&demo=1", preview: overlay + "&preview=1" };
}
