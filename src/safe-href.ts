// Decides whether an address the server sent may become a link on a page. DOM-free, so unit tests load it.
// Only https, or plain http on the page's own origin (local dev), passes. Anything else is null: show the text, no link.
export function webHref(value: unknown, pageOrigin: string): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  let url: URL;
  try {
    url = new URL(value, pageOrigin);
  } catch {
    return null;
  }
  const local = url.protocol === "http:" && url.origin === pageOrigin;
  return url.protocol === "https:" || local ? value : null;
}
