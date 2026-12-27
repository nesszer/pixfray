// Release-time versioning (docs/LIVE_FIX.md "Versions"). A pull request adds one fragment file in changes/; the
// release cut (scripts/cut-release.ts, `bun run release:cut`) rolls every fragment into package.json, CHANGELOG.md,
// changelog/index.html and server/release.ts and bumps the version once, so parallel PRs never edit those lines.
// Pure helpers, tested by tests/changelog.test.ts; only pendingFragments() reads the disk.
import { readdirSync } from "node:fs";

/** How far a fragment moves the version: minor for things players or streamers see, patch for the rest. */
export type Bump = "patch" | "minor";
/** The page badges the /changelog/ page uses. */
export const BADGES = ["New", "Fixed", "Changed", "Removed"] as const;
export type Badge = (typeof BADGES)[number];
/** One line on the /changelog/ page: its badge and its text (plain text with `code` spans). */
export type PageItem = { badge: Badge; text: string };
/** A parsed fragment. `page` is the release name when players or streamers would notice the change. */
export type Fragment = { name: string; bump: Bump; page?: string; body: string; pageItems: PageItem[] };
/** The release the !new chat line names (server/release.ts LATEST_RELEASE). */
export type LatestRelease = { version: string; name: string };
/** The four files a cut rewrites, as text. */
export type ReleaseFiles = { packageJson: string; changelogMd: string; changelogHtml: string; releaseTs: string };

/** The line that separates a fragment's CHANGELOG.md body from its page items. */
export const PAGE_MARKER = "<!-- page -->";
const FILE_NAME = /^[a-z0-9][a-z0-9._-]*\.md$/;

/** Fragment file names in `dir` (every `*.md` but README.md), sorted; none when the folder is missing. */
export function pendingFragments(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => n.endsWith(".md") && n.toLowerCase() !== "readme.md").sort();
}

/** Parses one fragment, or throws an error naming the file and what is wrong. */
export function parseFragment(name: string, text: string): Fragment {
  // Typed on the declaration so TypeScript narrows after each `if (...) fail(...)`.
  const fail: (why: string) => never = (why) => {
    throw new Error(`changes/${name}: ${why}`);
  };
  if (!FILE_NAME.test(name)) fail("name it <slug>.md in lowercase letters, digits, dots, dashes or underscores");
  const src = text.replace(/\r\n/g, "\n");
  const front = /^---\n([\s\S]*?)\n---\n/.exec(src);
  if (!front) fail("start with a front matter block: ---, bump: patch|minor, optional page: <name>, ---");
  const [head, meta = ""] = front;
  const fields: Record<string, string> = {};
  for (const line of meta.split("\n")) {
    if (!line.trim()) continue;
    const m = /^([a-z]+):\s*(.*?)\s*$/.exec(line);
    if (!m) fail(`front matter line "${line}" is not "key: value"`);
    const [, key = "", value = ""] = m;
    if (key !== "bump" && key !== "page") fail(`unknown front matter key "${key}" (use bump and page)`);
    fields[key] = value;
  }
  const bump = fields.bump;
  if (bump === undefined || bump === "") fail("front matter needs bump: patch or bump: minor");
  if (bump !== "patch" && bump !== "minor") fail(`bump is "${bump}"; use patch or minor`);
  const page = fields.page;
  if (page !== undefined && (page === "" || /[<>&"]/.test(page))) fail('page: needs a release name without < > & or "');

  const rest = src.slice(head.length);
  const lines = rest.split("\n");
  const at = lines.findIndex((l) => l.trim() === PAGE_MARKER);
  const body = (at < 0 ? lines : lines.slice(0, at)).join("\n").trim();
  if (!body) fail("the CHANGELOG.md text after the front matter is empty");
  if (/^## /m.test(body)) fail("use ### or lower inside the text; ## is the version heading the cut writes");

  const pageItems: PageItem[] = [];
  if (at >= 0) {
    if (page === undefined) fail(`${PAGE_MARKER} needs page: <release name> in the front matter`);
    for (const line of lines.slice(at + 1)) {
      if (!line.trim()) continue;
      const item = /^- (\w+): (.+)$/.exec(line);
      const last = pageItems[pageItems.length - 1];
      if (item) {
        const badge = BADGES.find((b) => b === item[1]);
        if (!badge) fail(`page item badge "${item[1] ?? ""}" is not one of ${BADGES.join(", ")}`);
        pageItems.push({ badge, text: (item[2] ?? "").trim() });
      } else if (/^\s+\S/.test(line) && last) {
        last.text += " " + line.trim();
      } else fail(`page line "${line}" is not "- <${BADGES.join("|")}>: text"`);
    }
  }
  if (page !== undefined && pageItems.length === 0) fail(`page: is set, so add ${PAGE_MARKER} and at least one item`);
  return { name, bump, ...(page === undefined ? {} : { page }), body, pageItems };
}

const parseSemver = (v: string): [number, number, number] => {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (!m) throw new Error(`not a semver version: ${v}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
};

/** The version after `current` (semver below 1.0): any minor fragment bumps minor and resets patch, else patch. */
export function nextVersion(current: string, bumps: Bump[]): string {
  if (bumps.length === 0) throw new Error("no fragments, so nothing to release");
  const [major, minor, patch] = parseSemver(current);
  return bumps.includes("minor") ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
}

/** True when semver `a` is newer than `b`. */
export function newerVersion(a: string, b: string): boolean {
  const [x, y] = [a.split(".").map(Number), b.split(".").map(Number)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** One release section on the page: its anchor, the version and name in its heading, its date and item count. */
export type PageRelease = { id: string; version: string; name: string; date: string; items: number };
/** The page without comments, so the format note at its top isn't read as a release. */
export const pageWithoutComments = (html: string) => html.replace(/<!--[\s\S]*?-->/g, "");
/** The page's release sections, newest first. */
export function pageReleases(html: string): PageRelease[] {
  return [...pageWithoutComments(html).matchAll(/<section class="release" id="([^"]+)"[\s\S]*?<\/section>/g)].map(
    ([block, id]) => {
      const heading = /<h2[^>]*><span class="num">([^<]+)<\/span> ?([^<]*)<\/h2>/.exec(block);
      return {
        id: id ?? "",
        version: heading?.[1] ?? "",
        name: heading?.[2] ?? "",
        date: /<time datetime="([^"]+)">/.exec(block)?.[1] ?? "",
        items: (block.match(/<li>/g) || []).length,
      };
    },
  );
}
/** CHANGELOG.md's `## <version> - <date>` headings, newest first. */
export function changelogHeadings(md: string): { version: string; date: string }[] {
  return [...md.matchAll(/^## (\S+) - (\S+)$/gm)].map(([, v, d]) => ({ version: v ?? "", date: d ?? "" }));
}
/** package.json's version, or "" when it has none. */
export function packageVersion(packageJson: string): string {
  // as: package.json is JSON we wrote; a missing version is caught by the string check
  const { version } = JSON.parse(packageJson) as { version?: unknown };
  return typeof version === "string" ? version : "";
}

const SEMVER = /^\d+\.\d+\.\d+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A YYYY-MM-DD that is a real day: 2027-02-31 and 2027-13-01 are not. */
const realDay = (day: string) => {
  if (!DAY.test(day)) return false;
  const d = new Date(day + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
};
const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every way the four version files disagree (tests/changelog.test.ts runs it on the repo and on a cut); [] if none. */
export function consistencyProblems(files: {
  packageJson: string;
  changelogMd: string;
  changelogHtml: string;
  latestRelease: LatestRelease;
}): string[] {
  const problems: string[] = [];
  const version = packageVersion(files.packageJson);
  const html = pageWithoutComments(files.changelogHtml);
  const releases = pageReleases(files.changelogHtml);
  const md = changelogHeadings(files.changelogMd);
  if (releases.length === 0) problems.push("the page lists no releases");
  if (md[0]?.version !== version) problems.push(`CHANGELOG.md's newest is ${md[0]?.version}, package.json ${version}`);
  if (!html.includes(`<span class="num" id="current-version">${version}</span>`))
    problems.push(`the page's #current-version is not ${version}`);
  for (const r of releases) {
    if (!SEMVER.test(r.version)) problems.push(`${r.id}: version "${r.version}" is not semver`);
    if (r.id !== "v" + r.version) problems.push(`${r.id}: anchor is not v${r.version}`);
    if (!realDay(r.date)) problems.push(`${r.id}: date "${r.date}" is not real`);
    if (r.items === 0) problems.push(`${r.id} lists no change`);
    if (!new RegExp(`<a href="#${reEscape(r.id)}">`).test(html)) problems.push(`${r.id} is not in the index`);
    if (md.find((m) => m.version === r.version)?.date !== r.date)
      problems.push(`${r.version} is not in CHANGELOG.md with date ${r.date}`);
  }
  for (const [i, r] of md.entries()) {
    if (!SEMVER.test(r.version)) problems.push(`CHANGELOG.md ${r.version} is not semver`);
    if (!realDay(r.date)) problems.push(`CHANGELOG.md ${r.version} has no date`);
    const prev = md[i - 1];
    if (prev && !(newerVersion(prev.version, r.version) && prev.date >= r.date))
      problems.push(`CHANGELOG.md ${prev.version} should be newer than ${r.version}`);
  }
  const newest = releases[0];
  if (newest && (newest.version !== files.latestRelease.version || newest.name !== files.latestRelease.name))
    problems.push(
      `server/release.ts names ${files.latestRelease.version} ${files.latestRelease.name}, the page ${newest.version} ${newest.name}`,
    );
  return problems;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** A page item as HTML: the text escaped, `code` spans as <code>. */
export const itemHtml = (item: PageItem) =>
  `<li><span class="badge">${item.badge}</span> ${escapeHtml(item.text).replace(/`([^`]+)`/g, "<code>$1</code>")}</li>`;

const MONTHS = "January February March April May June July August September October November December".split(" ");
/** "2026-12-18" as the page writes it: "18 December 2026". */
export function longDate(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return `${d} ${MONTHS[(m ?? 1) - 1]} ${y}`;
}

/** Replaces the one match of `re` in `text`, or throws naming `what` when there is none. */
function replaceOnce(text: string, re: RegExp, to: string, what: string): string {
  if (!re.test(text)) throw new Error(`cannot find ${what}`);
  return text.replace(re, to);
}

/**
 * Rolls `fragments` into the four version files for a release on `date` (YYYY-MM-DD). Fragments go in file-name
 * order. A page section is added only when some fragment sets page:; it takes the first page name and every item.
 */
export function cutRelease(input: ReleaseFiles & { fragments: { name: string; text: string }[]; date: string }): {
  version: string;
  latestRelease?: LatestRelease;
  files: ReleaseFiles;
} {
  const { date } = input;
  if (!realDay(date)) throw new Error(`--date ${date} is not YYYY-MM-DD`);
  const fragments = [...input.fragments]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((f) => parseFragment(f.name, f.text));
  const current = packageVersion(input.packageJson);
  const version = nextVersion(
    current,
    fragments.map((f) => f.bump),
  );

  const packageJson = replaceOnce(
    input.packageJson,
    /"version": "[^"]*"/,
    `"version": "${version}"`,
    "package.json version",
  );

  const entry = `## ${version} - ${date}\n\n${fragments.map((f) => f.body).join("\n\n")}\n\n`;
  const firstHeading = /^## /m.exec(input.changelogMd);
  const changelogMd = firstHeading
    ? input.changelogMd.slice(0, firstHeading.index) + entry + input.changelogMd.slice(firstHeading.index)
    : input.changelogMd.replace(/\n*$/, "\n\n") + entry.replace(/\n$/, "");

  let changelogHtml = replaceOnce(
    input.changelogHtml,
    /<span class="num" id="current-version">[^<]*<\/span>/,
    `<span class="num" id="current-version">${version}</span>`,
    "#current-version on the page",
  );
  let { releaseTs } = input;
  const name = fragments.find((f) => f.page !== undefined)?.page;
  let latestRelease: LatestRelease | undefined;
  if (name !== undefined) {
    const id = `v${version}`;
    changelogHtml = replaceOnce(
      changelogHtml,
      /(<nav class="page-index"[^>]*><ol>\n)( *)/,
      `$1$2<li><a href="#${id}">${version} ${name}</a></li>\n$2`,
      "the release index on the page",
    );
    const items = fragments.flatMap((f) => f.pageItems);
    const section = (indent: string) =>
      [
        `<section class="release" id="${id}" aria-labelledby="${id}-title">`,
        `  <h2 id="${id}-title"><span class="num">${version}</span> ${name}</h2>`,
        `  <p class="meta"><time datetime="${date}">${longDate(date)}</time></p>`,
        `  <ul>`,
        ...items.map((it) => `    ${itemHtml(it)}`),
        `  </ul>`,
        `</section>`,
      ]
        .map((l) => indent + l)
        .join("\n") + "\n";
    // The id="v<digit>" part skips the format note in the page's top comment, which also names the section tag.
    const newest = /^( *)<section class="release" id="v\d/m.exec(changelogHtml);
    if (!newest) throw new Error("cannot find the newest release section on the page");
    changelogHtml = changelogHtml.slice(0, newest.index) + section(newest[1] ?? "") + changelogHtml.slice(newest.index);
    latestRelease = { version, name };
    releaseTs = replaceOnce(
      releaseTs,
      /export const LATEST_RELEASE = \{[^}]*\};/,
      `export const LATEST_RELEASE = { version: ${JSON.stringify(version)}, name: ${JSON.stringify(name)} };`,
      "LATEST_RELEASE in server/release.ts",
    );
  }
  return {
    version,
    ...(latestRelease ? { latestRelease } : {}),
    files: { packageJson, changelogMd, changelogHtml, releaseTs },
  };
}

/** server/release.ts's LATEST_RELEASE read from its text (the cut rewrites the file, so tests read the new text). */
export function latestReleaseOf(releaseTs: string): LatestRelease {
  const m = /export const LATEST_RELEASE = \{ version: "([^"]*)", name: "([^"]*)" \};/.exec(releaseTs);
  if (!m) throw new Error("cannot read LATEST_RELEASE from server/release.ts");
  return { version: m[1] ?? "", name: m[2] ?? "" };
}
