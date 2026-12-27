// The game changelog page (changelog/index.html) and the code changelog (CHANGELOG.md) against package.json, the
// changes/ fragments, and the release cut that rolls them up (scripts/lib/changes.ts, docs/LIVE_FIX.md "Versions").
// Run with: node --import ./tests/register.ts --test tests/changelog.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL as NodeURL } from "node:url";
import { LATEST_RELEASE } from "../server/release.ts";
import {
  changelogHeadings,
  consistencyProblems,
  cutRelease,
  type LatestRelease,
  newerVersion,
  nextVersion,
  packageVersion,
  pageReleases,
  pageWithoutComments,
  parseFragment,
  pendingFragments,
} from "../scripts/lib/changes.ts";

/** server/release.ts's LATEST_RELEASE read from its text (the cut rewrites the file, so tests read the new text). */
function latestReleaseOf(releaseTs: string): LatestRelease {
  const m = /export const LATEST_RELEASE = \{ version: "([^"]*)", name: "([^"]*)" \};/.exec(releaseTs);
  if (!m) throw new Error("cannot read LATEST_RELEASE from server/release.ts");
  return { version: m[1] ?? "", name: m[2] ?? "" };
}

const read = (file: string) => readFileSync(new NodeURL("../" + file, import.meta.url), "utf8");
const repo = {
  packageJson: read("package.json"),
  changelogMd: read("CHANGELOG.md"),
  changelogHtml: read("changelog/index.html"),
  releaseTs: read("server/release.ts"),
};
// Comments are dropped so the format note at the top of the page isn't read as a release.
const html = pageWithoutComments(repo.changelogHtml);
const version = packageVersion(repo.packageJson);
const releases = pageReleases(repo.changelogHtml);
const md = changelogHeadings(repo.changelogMd);

test("CHANGELOG.md's newest release is package.json's version, and the page names it", () => {
  assert.ok(releases.length > 0, "the page lists releases");
  assert.equal(md[0]?.version, version);
  assert.match(html, new RegExp('<span class="num" id="current-version">' + version.replace(/\./g, "\\.") + "</span>"));
});

test("every release has a semver version, its anchor, a real date and at least one change", () => {
  for (const r of releases) {
    assert.match(r.version, /^\d+\.\d+\.\d+$/, r.id);
    assert.equal(r.id, "v" + r.version);
    assert.match(r.date, /^\d{4}-\d{2}-\d{2}$/, r.id);
    assert.ok(!Number.isNaN(Date.parse(r.date)), r.id);
    assert.ok(r.items > 0, r.id + " lists a change");
    assert.match(html, new RegExp('<a href="#' + r.id.replace(/\./g, "\\.") + '">'), r.id + " is in the index");
  }
});

test("CHANGELOG.md goes newest first with semver versions and real dates", () => {
  for (const [i, r] of md.entries()) {
    assert.match(r.version, /^\d+\.\d+\.\d+$/, r.version);
    assert.ok(!Number.isNaN(Date.parse(r.date)) && /^\d{4}-\d{2}-\d{2}$/.test(r.date), r.version + " has a date");
    const prev = md[i - 1];
    if (prev)
      assert.ok(newerVersion(prev.version, r.version) && prev.date >= r.date, prev.version + " before " + r.version);
  }
});

test("every release on the page is in CHANGELOG.md with the same date", () => {
  for (const r of releases) {
    assert.equal(md.find((m) => m.version === r.version)?.date, r.date, r.version);
  }
});

test("!new's release (server/release.ts) is the page's newest release, named as its heading names it", () => {
  const heading = /<h2[^>]*><span class="num">([^<]+)<\/span> ([^<]+)<\/h2>/.exec(html);
  assert.deepEqual(heading?.slice(1), [LATEST_RELEASE.version, LATEST_RELEASE.name]);
});

test("consistencyProblems finds none in the repo and names a disagreement", () => {
  assert.deepEqual(consistencyProblems({ ...repo, latestRelease: LATEST_RELEASE }), []);
  const bumped = repo.packageJson.replace(`"version": "${version}"`, `"version": "9.9.9"`);
  const problems = consistencyProblems({ ...repo, packageJson: bumped, latestRelease: LATEST_RELEASE });
  assert.ok(
    problems.some((p) => p.includes("package.json 9.9.9")),
    problems.join("\n"),
  );
  assert.ok(
    problems.some((p) => p.includes("#current-version is not 9.9.9")),
    problems.join("\n"),
  );
});

const changesDir = fileURLToPath(new NodeURL("../changes/", import.meta.url));

test("every changes/*.md fragment parses: a valid bump, a body, page items when page: is set", () => {
  for (const name of pendingFragments(changesDir)) {
    const f = parseFragment(name, read("changes/" + name));
    assert.ok(f.body.length > 0, name);
    if (f.page !== undefined) assert.ok(f.pageItems.length > 0, name + " has page items");
  }
});

const PATCH = `---
bump: patch
---
The release cut rolls \`changes/\` fragments up.

- \`scripts/lib/changes.ts\`: parse and cut.
`;
const MINOR = `---
bump: minor
page: Brawl & <banter>
---
Viewers can taunt.

<!-- page -->
- New: \`!taunt\` makes your fighter taunt <loudly> & proudly.
- Fixed: A long
  item wraps onto two lines.
`;

test("parseFragment reads bump, page, body and items, and rejects a bad bump or an empty body", () => {
  const minor = parseFragment("b-taunt.md", MINOR.replace("Brawl & <banter>", "Taunts"));
  assert.equal(minor.bump, "minor");
  assert.equal(minor.page, "Taunts");
  assert.equal(minor.body, "Viewers can taunt.");
  assert.deepEqual(minor.pageItems, [
    { badge: "New", text: "`!taunt` makes your fighter taunt <loudly> & proudly." },
    { badge: "Fixed", text: "A long item wraps onto two lines." },
  ]);
  assert.throws(() => parseFragment("x.md", "---\npage: X\n---\nBody\n"), /needs bump/);
  assert.throws(() => parseFragment("x.md", "---\nbump: major\n---\nBody\n"), /bump is "major"/);
  assert.throws(() => parseFragment("x.md", "---\nbump: patch\n---\n\n  \n"), /empty/);
  assert.throws(() => parseFragment("x.md", "Body only\n"), /front matter/);
  assert.throws(() => parseFragment("x.md", "---\nbump: patch\nlevel: 2\n---\nBody\n"), /unknown front matter key/);
  assert.throws(() => parseFragment("x.md", "---\nbump: minor\npage: Taunts\n---\nBody\n"), /at least one item/);
  assert.throws(() => parseFragment("x.md", MINOR), /page: needs a release name/);
  assert.throws(
    () => parseFragment("x.md", MINOR.replace("Brawl & <banter>", "T").replace("- New:", "- Shiny:")),
    /badge "Shiny"/,
  );
  assert.throws(() => parseFragment("x.md", "---\nbump: patch\n---\n## 1.0.0 - 2026-01-01\n"), /## is the version/);
});

test("nextVersion bumps patch, or minor with patch reset", () => {
  assert.equal(nextVersion("0.18.14", ["patch", "patch"]), "0.18.15");
  assert.equal(nextVersion("0.18.14", ["patch", "minor"]), "0.19.0");
  assert.throws(() => nextVersion("0.18.14", []), /nothing to release/);
});

test("a cut with a page fragment bumps minor, adds the page release and stays consistent", () => {
  const minor = MINOR.replace("Brawl & <banter>", "Taunts");
  const cut = cutRelease({
    ...repo,
    fragments: [
      { name: "b-taunt.md", text: minor },
      { name: "a-cut.md", text: PATCH },
    ],
    date: "2027-01-05",
  });
  const next = nextVersion(version, ["minor"]);
  assert.equal(cut.version, next);
  const latestRelease = latestReleaseOf(cut.files.releaseTs);
  assert.deepEqual(latestRelease, { version: next, name: "Taunts" });
  assert.deepEqual(consistencyProblems({ ...cut.files, latestRelease }), []);
  assert.equal(packageVersion(cut.files.packageJson), next);
  const headings = changelogHeadings(cut.files.changelogMd);
  assert.deepEqual(headings[0], { version: next, date: "2027-01-05" });
  assert.equal(headings.length, md.length + 1);
  // File-name order: a-cut.md before b-taunt.md, then the old newest heading.
  const entry = cut.files.changelogMd.slice(cut.files.changelogMd.indexOf(`## ${next}`));
  assert.ok(entry.indexOf("The release cut") < entry.indexOf("Viewers can taunt."));
  assert.ok(entry.indexOf("Viewers can taunt.") < entry.indexOf(`## ${version}`));
  const page = pageReleases(cut.files.changelogHtml);
  assert.deepEqual(page[0], { id: "v" + next, version: next, name: "Taunts", date: "2027-01-05", items: 2 });
  assert.deepEqual(page.slice(1), releases);
  assert.ok(cut.files.changelogHtml.includes('<time datetime="2027-01-05">5 January 2027</time>'));
  assert.ok(
    cut.files.changelogHtml.includes(
      '<li><span class="badge">New</span> <code>!taunt</code> makes your fighter taunt &lt;loudly&gt; &amp; proudly.</li>',
    ),
  );
  assert.ok(cut.files.changelogHtml.includes(`<li><a href="#v${next}">${next} Taunts</a></li>`));
});

test("a patch-only cut moves #current-version but leaves the page releases and LATEST_RELEASE alone", () => {
  const cut = cutRelease({ ...repo, fragments: [{ name: "a-cut.md", text: PATCH }], date: "2027-01-05" });
  const next = nextVersion(version, ["patch"]);
  assert.equal(cut.version, next);
  assert.equal(cut.files.releaseTs, repo.releaseTs);
  assert.deepEqual(pageReleases(cut.files.changelogHtml), releases);
  assert.equal(
    cut.files.changelogHtml,
    repo.changelogHtml.replace(
      `<span class="num" id="current-version">${version}</span>`,
      `<span class="num" id="current-version">${next}</span>`,
    ),
  );
  assert.deepEqual(consistencyProblems({ ...cut.files, latestRelease: LATEST_RELEASE }), []);
  assert.throws(() => cutRelease({ ...repo, fragments: [], date: "2027-01-05" }), /nothing to release/);
  assert.throws(() => cutRelease({ ...repo, fragments: [{ name: "a.md", text: PATCH }], date: "5 Jan" }), /--date/);
});

test("a cut refuses a date that is not a real day", () => {
  assert.throws(
    () => cutRelease({ ...repo, fragments: [{ name: "a.md", text: PATCH }], date: "2027-02-31" }),
    /--date/,
  );
  assert.throws(
    () => cutRelease({ ...repo, fragments: [{ name: "a.md", text: PATCH }], date: "2027-13-01" }),
    /--date/,
  );
});
