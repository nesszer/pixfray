// The game changelog page (changelog/index.html) and the code changelog (CHANGELOG.md) against package.json, the
// changes/ fragments, and the release cut that rolls them up (scripts/lib/changes.ts, docs/LIVE_FIX.md "Versions").
// Run with: node --import ./tests/register.ts --test tests/changelog.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, URL as NodeURL } from "node:url";
import { LATEST_RELEASE } from "../server/release.ts";
import { gitFreeEnv } from "../scripts/lib/git-env.ts";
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

/** Runs `fn` with a scratch folder that is removed afterwards. */
function inScratch(fn: (root: string) => void): void {
  const root = mkdtempSync(path.join(os.tmpdir(), "outside-text-"));
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("pendingFragments lists every note but README.md, and a missing folder has none", () => {
  inScratch((root) => {
    const dir = path.join(root, "changes");
    assert.deepEqual(pendingFragments(dir), []);
    mkdirSync(dir);
    writeFileSync(path.join(dir, "README.md"), "# changes\n");
    writeFileSync(path.join(dir, "b.md"), PATCH);
    writeFileSync(path.join(dir, "a.md"), PATCH);
    assert.deepEqual(pendingFragments(dir), ["a.md", "b.md"]);
  });
});

test("pendingFragments refuses a linked note and a folder named like a note", () => {
  inScratch((root) => {
    const dir = path.join(root, "changes");
    mkdirSync(dir);
    writeFileSync(path.join(root, "outside.md"), PATCH);
    symlinkSync(path.join(root, "outside.md"), path.join(dir, "link.md"));
    assert.throws(() => pendingFragments(dir), {
      message: "changes/link.md: must be a regular file, not a link or folder",
    });
  });
  inScratch((root) => {
    const dir = path.join(root, "changes");
    mkdirSync(path.join(dir, "folder.md"), { recursive: true });
    writeFileSync(path.join(dir, "folder.md", "a.md"), PATCH);
    assert.throws(() => pendingFragments(dir), {
      message: "changes/folder.md: must be a regular file, not a link or folder",
    });
  });
});

const repoFile = (file: string) => fileURLToPath(new NodeURL("../" + file, import.meta.url));
const RELEASE_FILES = ["package.json", "CHANGELOG.md", "changelog/index.html", "server/release.ts"];

/** A scratch repo with the cut script, its lib and the four release files, then `fragments(changes/)`, committed clean. */
function scratchRelease(fragments: (changes: string) => void, fn: (root: string) => void): void {
  inScratch((root) => {
    mkdirSync(path.join(root, "scripts"));
    cpSync(repoFile("scripts/cut-release.ts"), path.join(root, "scripts/cut-release.ts"));
    cpSync(repoFile("scripts/lib"), path.join(root, "scripts/lib"), { recursive: true });
    for (const file of [...RELEASE_FILES, "changes/README.md"]) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      cpSync(repoFile(file), path.join(root, file));
    }
    fragments(path.join(root, "changes"));
    const env = {
      ...gitFreeEnv(),
      GIT_AUTHOR_NAME: "scratch",
      GIT_AUTHOR_EMAIL: "scratch@example.invalid",
      GIT_COMMITTER_NAME: "scratch",
      GIT_COMMITTER_EMAIL: "scratch@example.invalid",
    };
    const git = (args: string[]) =>
      execFileSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: root, env, encoding: "utf8" });
    git(["init", "-q", "-b", "main"]);
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "scratch"]);
    fn(root);
  });
}

const cutScratch = (root: string, ...extra: string[]) =>
  spawnSync(process.execPath, [path.join(root, "scripts/cut-release.ts"), "--date", "2099-01-02", ...extra], {
    cwd: root,
    encoding: "utf8",
    env: gitFreeEnv(),
  });
const scratchSnapshot = (root: string) =>
  Object.fromEntries(
    [...RELEASE_FILES, "changes/a-patch.md"].map((f) => [f, readFileSync(path.join(root, f), "utf8")]),
  );

test("release cut from a scratch repo cuts a normal fragment and removes it", () => {
  scratchRelease(
    (changes) => writeFileSync(path.join(changes, "a-patch.md"), PATCH),
    (root) => {
      const before = readFileSync(path.join(root, "package.json"), "utf8");
      const run = cutScratch(root);
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.equal(existsSync(path.join(root, "changes/a-patch.md")), false);
      assert.notEqual(readFileSync(path.join(root, "package.json"), "utf8"), before);
    },
  );
});

test("release cut refuses a linked note with its message and writes nothing", () => {
  scratchRelease(
    (changes) => {
      writeFileSync(path.join(changes, "a-patch.md"), PATCH);
      writeFileSync(path.join(path.dirname(changes), "outside.md"), PATCH);
      symlinkSync(path.join(path.dirname(changes), "outside.md"), path.join(changes, "link.md"));
    },
    (root) => {
      const before = scratchSnapshot(root);
      const run = cutScratch(root);
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stderr, /changes\/link\.md: must be a regular file, not a link or folder/);
      assert.deepEqual(scratchSnapshot(root), before);
      assert.ok(existsSync(path.join(root, "changes/link.md")));
    },
  );
});

test("release cut refuses a folder named like a note with its message and writes nothing", () => {
  scratchRelease(
    (changes) => {
      writeFileSync(path.join(changes, "a-patch.md"), PATCH);
      mkdirSync(path.join(changes, "folder.md"));
      writeFileSync(path.join(changes, "folder.md", "a.md"), PATCH);
    },
    (root) => {
      const before = scratchSnapshot(root);
      const run = cutScratch(root);
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.match(run.stderr, /changes\/folder\.md: must be a regular file, not a link or folder/);
      assert.deepEqual(scratchSnapshot(root), before);
    },
  );
});

test("release cut --dry-run prints the CHANGELOG entry with control codes escaped", () => {
  scratchRelease(
    (changes) =>
      writeFileSync(
        path.join(changes, "a-patch.md"),
        PATCH.replace("The release cut", "\u001b[31mThe\u001b[0m release cut"),
      ),
    (root) => {
      const run = cutScratch(root, "--dry-run");
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.match(run.stdout, /\\u001b\[31mThe/);
      assert.doesNotMatch(run.stdout + run.stderr, /\x1b/);
    },
  );
});

test("release cut prints the page release name with control codes escaped", () => {
  scratchRelease(
    (changes) =>
      writeFileSync(path.join(changes, "a-page.md"), MINOR.replace("Brawl & <banter>", "\u001b[31mTaunts\u001b[0m")),
    (root) => {
      const run = cutScratch(root, "--dry-run");
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.match(run.stdout, /page release: \S+ \\u001b\[31mTaunts/);
      assert.doesNotMatch(run.stdout + run.stderr, /\x1b/);
    },
  );
});

test("release cut prints a fragment name with an escape code escaped, not raw", () => {
  scratchRelease(
    (changes) => writeFileSync(path.join(changes, "bad\u001b[31m.md"), PATCH),
    (root) => {
      const run = cutScratch(root);
      assert.equal(run.status, 1, run.stdout + run.stderr);
      assert.doesNotMatch(run.stderr, /\x1b/);
      assert.match(run.stderr, /bad\\u001b/);
    },
  );
});
