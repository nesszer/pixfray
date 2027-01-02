// Tiny DOM helpers shared by the start page, which loads this instead of ui.ts so it never pulls hats, pets or cosmetics.
// Strings become text nodes, so user-supplied names are never parsed as HTML.
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, unknown> = {},
  ...children: unknown[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value as string; // callers pass the class list as a string
    else if (key === "style" && typeof value === "object")
      for (const [p, v] of Object.entries(value)) node.style.setProperty(p, v as string); // style values are strings
    else if (key.startsWith("on") && typeof value === "function")
      node.addEventListener(key.slice(2), value as EventListener); // on* attrs are event handlers
    else if (key in node && typeof value !== "string") (node as unknown as Record<string, unknown>)[key] = value; // key in node: a property this element has (own or inherited, like value or checked)
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat(Infinity))
    if (child !== null && child !== undefined && child !== false)
      node.append(child instanceof Node ? child : String(child));
  return node;
}
// The element at selector, typed as the caller's page HTML holds it (T includes null where it may be missing).
export const $ = <T extends Element | null = HTMLElement>(selector: string, root: ParentNode = document) =>
  root.querySelector(selector) as T; // as T: the caller names the element type, as above
