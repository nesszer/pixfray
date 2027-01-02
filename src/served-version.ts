// The served modules' build version: vite.config.ts (servedBuild) writes <meta name="served-version"> into every
// built page, so the runtime loaders request /<name>.js?v=<hash> like the modules' own imports. The dev server has
// no meta, so the loaders stay unversioned there.
/** A page's served-version meta content, or "" when missing or not the build's 10 lowercase hex digits. */
export function servedVersionFromMeta(content: string | null | undefined): string {
  const v = content?.trim() ?? "";
  return /^[0-9a-f]{10}$/.test(v) ? v : "";
}

/** The version from the current page's meta tag, or "" when there is none (dev server, or a test without a DOM). */
export function servedVersionFromPage(): string {
  if (typeof document === "undefined") return "";
  const el = document.querySelector<HTMLMetaElement>('meta[name="served-version"]');
  // A test's fake element may carry content without getAttribute; a real meta element has both.
  const content = typeof el?.getAttribute === "function" ? el.getAttribute("content") : el?.content;
  return servedVersionFromMeta(content);
}

/** The URL path of a served module, with ?v=<version> when there is one. */
export function servedUrl(name: string, version: string): string {
  return `/${name}.js${version ? `?v=${version}` : ""}`;
}
