// The overlay links on the Stream setup tab, built without the page so a unit test can check them.
export function overlayLinks(origin: string, channel: string, size: string, sourceName: string, overlayKey?: string) {
  // public/_redirects redirects /o/<channel>[/<key>] to /overlay?channel=<channel>&arena=1[&key=<key>], so the copied link is short.
  // The key marks the streamer's OBS overlay as trusted for a protected slot; without one the link is the plain short address.
  const overlay = new URL(
    `/o/${encodeURIComponent(channel)}` + (overlayKey ? `/${encodeURIComponent(overlayKey)}` : ""),
    origin,
  ).href;
  // OBS adds a dropped link as a Browser Source; it reads the layer-* fields for the source's name and size and takes
  // them off the URL (AddDropURL in obs-studio's OBSBasic_Dropfiles.cpp). It keeps "+" as a plus, so spaces go as %20.
  const drop = `${overlay}?layer-name=${encodeURIComponent(sourceName)}&layer-width=1920&layer-height=1080`;
  // /o/<channel> drops query strings, so demo and preview keep the full /overlay.html address for their options.
  const full = new URL("/overlay.html", origin);
  full.searchParams.set("channel", channel);
  full.searchParams.set("arena", "1"); // shared duels from the server
  // the demo picture plays made-up duels with no channel settings, so it carries the size itself
  const demoUrl = new URL(full);
  demoUrl.searchParams.set("demo", "1");
  demoUrl.searchParams.set("size", size);
  // the live link on the setup page: the page counts this viewer as a viewer, not a second overlay
  return { overlay, drop, demo: demoUrl.href, preview: full.href + "&preview=1" };
}
