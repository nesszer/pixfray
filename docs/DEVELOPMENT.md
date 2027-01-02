# Development

## Run it locally

Requires [Bun](https://bun.sh) 1.5.0+ and Node 22.18+. Bun installs the packages and runs the
scripts; the tools themselves (`cf`, Vite, Playwright, the tests) run on Node.

```bash
bun install
```

Packages install from registry.npmjs.org, and versions are pinned exactly (no floating tags such as `beta`).

`bun install` also points git at a hooks folder inside the git directory (`<git dir>/pixfray-hooks/`, set by `scripts/install-hooks.ts`), and its two shims run the `.githooks/` scripts of the checkout being committed or pushed. The folder is fixed rather than `.githooks/`, so a branch that adds a hook such as `.githooks/post-checkout` can't make git run it. Before
each commit they run [gitleaks](https://github.com/gitleaks/gitleaks) over the staged changes and
`bun run check:fast` (format, lint and types); before each push they scan the commits being pushed for secrets
and run `bun run test:unit` (with git's `GIT_*` variables removed, so a test's `git init` can't touch this repo). Install gitleaks
first (`winget install Gitleaks.Gitleaks`, `brew install gitleaks`), or the hooks refuse.
`git commit --no-verify` skips them once; the push scan still catches a secret (CI's scan runs on pull requests into `main`, or when started by hand).

A hook skips its check only when that check already passed on exactly the same files, installed packages, and Bun, Node and git versions, in any worktree of this clone. A full pass of a hook, `bun run check`, `bun run check:fast` or `bun run test:unit` counts. A box pass counts too: when every part of `bun run ci:box` or `bun run check:box` passed and no file changed meanwhile, the commit and push that follow run no check on this machine, although the box runs Linux with a fresh install from `bun.lock`. Every change must be staged or committed, with nothing untracked. Unstaged edits, untracked files, ignored files other than `node_modules/`, `.cloudflare/`, `screenshots/` (with no `.ts` file in it) and `.dev.vars*`, a missing `node_modules/`, a Bun other than the one `packageManager` in `package.json` pins, and a damaged record or one older than 14 days all mean the check runs. The secret scans always run. The records are in `pixfray-passes/` in the shared git folder; delete that folder to forget them.

Start the dev server. The first start writes `.dev.vars` with random throwaway values if the repo folder has none
(never put your deployed secrets in it):

```bash
bun run dev
```

- Open http://127.0.0.1:5173.
- `/overlay.html?demo=1&arena=1` shows the overlay with fake chatters.
- Twitch sign-in needs a real Twitch app and a public https site, so it only works once deployed.

## Format, lint and types

`bun run check` runs everything below plus the unit tests, side by side (scripts/check.ts). The pre-commit hook runs `bun run check:fast`
(everything below, no unit tests), the pre-push hook runs the unit tests, and CI
(CircleCI, `.circleci/config.yml`) runs it in one job, next to a production build, a gitleaks scan of the
whole history and `bun run audit`. CI runs on each pull request into `main`. The trigger and auto-cancel settings are
in the CircleCI project (org `Neszr`, project `pixfray`), not in the repo. CircleCI doesn't build pull requests from
forks, so `.github/workflows/ci.yml` runs the same steps for those and when started by hand. The deploy workflow stays on
GitHub Actions and runs `bun run check` before uploading a version.

After editing a file or a few, run `bun run check:changed` (scripts/check-changed.ts): about 2 s for a page file and 5 s for a server file, against 17 s for `bun run check` on the same box. It runs every step of `check:fast` on the whole repo, and of the unit tests only the ones your edit can change. An edit is a file git sees as changed or new since the last commit, so a commit made earlier on the branch is not tested again. When it can't tell what an edit changes (`package.json`, a config, a picture, a deleted or renamed file, nothing edited, no git), it runs `bun run check`. Add `--list` to see the tests it picks. It does not replace the full check: run `bun run check:box` before you push.

`scripts/lib/changed-tests.ts` picks the tests. A test runs when the edited file is in its import graph. A test that reads files or starts programs runs every time, unless `OPENS` there lists what it opens. Each entry holds a hash of the code that decides what the test opens; after an edit to that code the test runs every time, with a note, until someone checks the list and updates the hash.

Bun 1.5.0 runs formatting, linting and type checking with its built-in `bun fmt`, `bun lint` and `bun check`; older
versions have no `bun lint`, so install that version locally. It is pinned in `package.json` (`packageManager`), in
every `setup-bun` step, in the CircleCI config and on the cloud box (`scripts/check-box.ts`), and `tests/toolchain.test.ts` fails when a pin
drifts or an old tool comes back. The scripts pass `--no-script` because `package.json` has its own `lint` and `check`
scripts. Tests, the build, deploy and the other `.ts` scripts stay on Node: `bun test` fails the tests that need the
Node module loader in `tests/register.ts`, and `bun --bun cf build` exits with an error.

Build with `bun run build` (add `--mode test` for the test site). It is `cf build` with two native threads, a compile
cache in `node_modules/.cache` and memory handed back early: the same output for about 510 MB instead of 850.
`bunx cf build` works too and takes the old amount. The first build also turns the character sheets into WebP: about 10 s and 300 MB more. Later builds take them from node_modules/.cache/webp-sheets: about 1 s and 150 MB more.

- `bun run format` formats the code with `bun fmt` (`.oxfmtrc.json`, 120 columns); `bun run format:check` only reports.
  HTML, Markdown and `public/assets` are left alone.
- `bun run lint` runs `bun lint` with type-aware rules (`.oxlintrc.json`) on 4 threads. Warnings fail it. In
  `server/` every promise must be awaited or handed to `waitUntil`, because the Worker can cancel one that is dropped.
- `bun run typecheck` runs `bun check` on five strict programs, then `bun scripts/strict-check.ts` (below).
  `tsconfig.base.json` sets the strict options for all of them. The one JavaScript file in a program is
  `site.config.js`, which is type checked through its own `// @ts-check`.
- The `typescript` package stays installed for `scripts/strict-check.ts`, which needs `tsc --showConfig` (`bun check`
  has no such flag) and `tsc --listFilesOnly`.
- Keep `.oxlintrc.json` and `.oxfmtrc.json` at the repo root: without them Bun looks in parent folders for a config.
- `bun run audit` checks every installed package against the advisory database and fails on a high or
  critical one. When the fix sits behind a dependency that pins the old version, add an exact version to
  `overrides` in `package.json` (as for `sharp`) once that release is 7 days old. Before bumping a package,
  `bun pm diff <pkg>@<old> <pkg>@<new>` shows what its code changed.
- `bun.lock` must download from `https://registry.npmjs.org/` only (`tests/lockfile.test.ts`). Bun writes the
  registry it installed from into each URL (an empty URL when that is the default registry, npmjs.org), so a
  lockfile updated behind a mirror pins that mirror, and CI's `bun install --frozen-lockfile` fails while the mirror
  is down. Rewrite the host, or run `BUN_CONFIG_REGISTRY=https://registry.npmjs.org bun install`; the integrity
  hashes stay.
- The one whole-repo format commit is listed in `.git-blame-ignore-revs`; run
  `git config blame.ignoreRevsFile .git-blame-ignore-revs` once so `git blame` skips it.

## TypeScript

Every file outside `public/`, except `site.config.js`, is strict TypeScript. Node 22.18+ runs `.ts`
scripts with no flags, and Vite and `cf build` strip the types from the pages and the Worker.

- Files import local files with the `.ts` extension and use only syntax that strips to JavaScript
  (no `enum`, `namespace` or parameter properties; `erasableSyntaxOnly`). Type-only imports say
  `import type` (`verbatimModuleSyntax`).
- Each `any`, `as` cast or `!` assertion says why in a comment on that line or the line above.
- Every TypeScript file is in one of five strict programs, split by runtime so each sees only its
  own globals. The Worker types, the DOM and Node clash (the Worker types declare `Buffer` as `any`;
  they and the DOM type streams, Web Crypto and canvas contexts differently):
  - `tsconfig.worker.json`: every file in `server/`. Workers types only.
  - `tsconfig.web.json`: every file in `src/` and `types/dom.ts`. DOM types and `vite/client`. A
    server module a page imports (`server/upgrades.ts`, and through type imports `server/cosmetics.ts`
    and `server/model.ts`) must type-check here too.
  - `tsconfig.node.json`: every `.ts` file at the root and in `scripts/` and `tests/` that the two
    programs below don't list (it excludes them), so a new script or test lands here. Workers and
    Node types, no DOM.
  - `tsconfig.node-dom.json`: unit tests of DOM modules, Playwright code whose page callbacks run in
    the browser, and the character build (`scripts/build-characters.ts`, `scripts/lib/png-io.ts`,
    `scripts/lib/zip-read.ts`, which need `Buffer`'s methods). DOM and Node types.
  - `tsconfig.node-all.json`: tests that import both a Worker module and a DOM module. Workers, DOM
    and Node types. Keep a test on one side where you can.

  To move a file to a DOM program, add it to that program's `files` and to the `exclude` list in
  `tsconfig.node.json`. `types/lib-guards.ts`, `types/site.ts` and `site.config.js` are in every
  program.
- `bun run typecheck` ends with `bun scripts/strict-check.ts`, which fails when a TypeScript file
  in the working tree (tracked, or new and not ignored) is in none of the five programs, when a
  program turns off `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
  `verbatimModuleSyntax`, `erasableSyntaxOnly` or any other `strict*` or `no*` check (as
  `tsc --showConfig` resolves it), when a program holds a `.d.ts` file (every program keeps
  `skipLibCheck`, which skips them, so new types go in `.ts` files), and when a file in a program
  holds `@ts-nocheck` or an `eslint-disable` or `oxlint-disable` comment. `bun run lint` fails
  `@ts-nocheck` and a `@ts-ignore` or `@ts-expect-error` with no reason (`typescript/ban-ts-comment`);
  the strict check covers the lint directives that could turn that rule off.
- Test doubles live in `tests/fakes.ts`: `fakeCtx()` (a Durable Object context on real SQLite
  through `node:sqlite`), `asEnv()` and `asExecutionContext()` for partial bindings, `must()` for a
  value the test expects to find, and `Loose` (`any`) for JSON bodies and rows a test asserts on.
  Worker-level tests share `tests/worker-fakes.ts`: real `ChannelRoom`s behind a fake namespace
  (`realRooms()`, `roomCall()`), an AuthStore in memory or on SQLite (`memoryAuth()`, `sqliteAuth()`),
  `req()`/`call()`/`status()` for Worker requests, and Twitch sign-in (`signIn()`, `twitchSignIn()`).
- `types/lib-guards.ts` lets `Number.isInteger` narrow `unknown` to a branded `number`. Inside
  `if (Number.isInteger(u))`, `let c = u` infers the branded type, so `c = c + 1` fails; write
  `let c: number = u`.

## Pull requests and review

Changes reach `main` through a pull request:

1. Commit on a branch (the hooks run), push it and open a PR against `main` (`gh pr create`). Add one change
   fragment, `changes/<slug>.md` (format in `changes/README.md`), instead of bumping the version; the release PR
   runs `bun run release:cut` to bump and roll the fragments up (docs/LIVE_FIX.md "Versions").
2. Run `bun run ci:all:box` on the committed branch. It runs three commands side by side, on up to 15 cloud boxes, in about 60 s:
   `ci:box` (format, lint, types, unit tests, build, audit, and a secret scan of the branch's history on your machine;
   a part whose box does not start runs here instead), `test:all:box` and `test:ui:box` (both under "Tests"). Its last line names
   the commit and says passed or FAILED; put that line in the PR. It also posts the result on the commit on GitHub as
   `box tests`, with this machine's `gh` login. `main` takes a merge only when that is a pass on the PR's last commit, so
   every PR needs it, docs and releases too. Run it before the push, so the push skips the local unit tests; the commit is not
   on GitHub yet then, so run it once more after the push: a commit that passed is not tested again, only posted.
   Each new commit needs its own run. For a PR from a fork, read its code with `gh pr diff` before you check it out here. Installing, committing or running its checks runs its code, and a PR that changes the check scripts can make its own check pass, so read those files first.
   Everyone but the owner signs the contributor agreement (`CLA.md`) with a line in `docs/CLA_SIGNATURES.md`; until they do,
   the posted result is a failure. Check that the line was added from that person's own account. Don't wait for CircleCI or start the GitHub Actions
   workflow by hand; that workflow is for PRs from forks. A fresh reviewer agent, one that didn't write the
   change, reviews the PR against `AGENTS.md` and `DESIGN.md` and posts its findings on the PR. CodeRabbit no longer
   reviews: the nesszer org's subscription is cancelled. `.coderabbit.yaml` stays in the repo unused.
3. Fix each finding with a new commit, or answer it in the thread when it doesn't apply.
4. Deploy the branch to staging with `bun run deploy:test` and check it, then squash-merge. The wrapper refuses a dirty
   tree and a live commit that isn't an ancestor of yours (docs/LIVE_FIX.md). Production deploys from `main`, gradually
   (`node scripts/deploy.ts rollout start`, then `rollout promote`; docs/LIVE_FIX.md "Gradual rollout"); the one exception is a `hotfix/*` branch deployed with `hotfix=true` (docs/LIVE_FIX.md).
   `rollout check --soak <seconds>` (0 to 3600) waits until the newest deployment has served that long, counted from its
   creation time on the server's clock, and until each live version with a commit answers `/api/health` with it (60 s limit
   per version). It exits 1 on that timeout, or when the newest deployment changed during the wait, and runs no smoke test
   or log query until then. `rollout check` runs the smoke tests and the error log query at the same time. `scripts/logs.ts`
   makes one query for `--errors`, and `--limit` (up to 2000) is read in one call. A log answer that is
   missing, unreadable or unfinished exits 1; it never reads as no errors.

## Tests

`bun run test:all` runs:

- `bun run check` (format, lint, types and the unit tests; `bun run test:unit` on its own; `bun run check:box` splits it over three cloud boxes, and runs a part here when its box does not start),
- both builds and the workerd upload test,
- the browser tests,
- the `/play/` example duel's film and bevel shaders (intro/index.html), checked by the pixels they draw (`bun run test:shaders`; needs no dev server),
- a new streamer's sign-up up to the first answered `!fray`, against a stand-in for Twitch (`tests/twitch-loop.ts`),
- a local end-to-end duel against a `cf dev` it starts on port 5199 with its own state folder.

`bun run test:all:box` runs the same suite on cloud boxes: 6 jobs on 6 boxes at once, in about 60 s, so this machine stays free. Only the job whose tests read the build output builds (`build-versions`, `upload-workerd`, `overlay-gpu-restart`, `shaders`, `twitch-loop`); each job first deletes an old build and the old test server state. Each box makes its own throwaway `.dev.vars` (yours is never sent), and starts and seeds its own server where a test needs one. It does not cover `tests/ui.ts`: run `bun run test:ui:box` for that. A box that could not start its test shows `NO BOX` and fails the run. `node scripts/test-all.ts <name>...` runs only the named tests; the names are `build-versions`, `upload-workerd`, `ui`, `e2e-local`, `smoke`, `dev-ui`, `arena-browser`, `encode-failures`, `browser-match` (box only), `overlay-gpu-restart`, `shaders` and `twitch-loop`.

Run `tests/ui.ts` with `bun run test:ui:box` by default, not on your own machine. It splits the tests over 7 boxes, four at a time on each, checks that every test ran exactly once (`ui: N of N tests ran`) and takes about 45 s. The split is by time: a test that takes 6 s or more carries its seconds (`slow(28, size)` in its `withPage` call), and the run names the tests whose number no longer fits. To rerun one test, give the source line of its `withPage` call or a line inside it: `bun run test:ui:box <line>`, or `node tests/ui.ts <line>` against a dev server here. Tests in a `for` loop share a line, so all of them run. The dev server of such a run stays on for the next one (`scripts/ui-ready.ts`), so after an edit to `tests/ui.ts` a quick test takes about 3 s, and after an edit to the site about 6 s, because that starts a new server. The box goes to sleep 5 minutes after the last run and the server ends with it; the run after that takes about 10 s. A failing test prints this command. Screenshots of a box run stay on the box; run the one test here when you need to look at them. Only one such run per folder at a time: a folder gets 8 boxes. `check:box` and `ci:box` need 3, so run them before or after it, or run `ci:all:box`, which allows itself 16.

For pictures of pages, use `bun run shots:box <path>...` instead of a local browser: it takes them on a cloud box, 8 at a time, and never opens Chrome on this machine. Example: `bun run shots:box / "/?channel=<login>" /start/`. It takes each page at 390, 1280 and 1440 wide (`--widths 390,1280`), signed out unless you add `--as owner` (or `alice`, `bob`, `carol`: the seeded test users), and prints the path of each PNG in a new temp folder (`--out <folder>` picks a new or empty folder outside the repo). The box builds the site, then serves the working tree with `cf dev` and seeded data, with its network cut, so no page can reach staging, production or Twitch. Pictures show the page with reduced motion, so animations are at their end state. The run fails and names the page and width when a page does not load, logs an uncaught error or its picture did not come back, and says `NO BOX` when no box started. `--jobs 1` takes them one after another. Open a local browser only to click through a page or to check motion.

`bun run test:staging` checks the deployed test site without a browser and `bun run test:staging:overlay` opens its
demo overlay in headless Chrome. `bun run test:prod` is the read-only production smoke test to run after each production
deploy (docs/LIVE_FIX.md). None of them is in `test:all`, since they use the network (docs/DEVTOOLS.md).

On a cloud box, `test:all:box` and `test:ui:box` run in [Blood Browser](https://github.com/context-dot-dev/blood-browser),
a small browser that isn't built on Chrome, with fixes PixFray needs. A box that cannot set it up, or whose tests do not pass in it, runs again in Chromium, and that
result counts, because visitors and OBS use Chromium. The run then prints `did not pass in Blood Browser, so Chromium
decided` with the names: look into it, since it is a browser bug or a test that fails at random. `browser-match` never runs
again, and neither does a run that got no box. Put `TEST_BROWSER=chromium` in front of either command to run only
Chromium (do that before a release), or `TEST_BROWSER=blood` to run only Blood. `scripts/box-browser.sh` downloads the browser and its libraries, each checked against a
fixed sum, and `scripts/box-chrome.sh` starts it. Both browsers draw 3D with Mesa's software driver there. The build is the
pre-release `test-browser-2` of this repo; its archive holds the source changes. For a new build, make
a new pre-release under the next number (`test-browser-3`) and change the address, folder name and sum in the two scripts;
keep the old one, since older commits download it. A Blood run of `test:all:box` also runs `tests/browser-match.ts`,
which plays one 3D scene in both browsers and fails when their graphics calls or pictures differ.
Blood runs only on Linux, so a run on a Mac or Windows, and `shots:box`, still use Chrome or Chromium.

Browser tests run in headless Chrome through `launchChrome()` (tests/chrome.ts); `HEADLESS=0` shows the windows on
the second monitor (`BROWSER_POS="x,y"` moves them). Chrome exits when the test process ends, even when it is killed,
and `close()` removes its profile folder. Each launch also removes leftover `pixfray-test-chrome-<port>` folders in the
temp folder that are older than a day and whose port nothing listens on.

`tests/ui.ts`, `tests/arena-browser.ts` and `tests/dev-ui.ts` start Chrome through `launchLight()` (tests/light-chrome.ts).
Where WebGL is drawn on the CPU (Linux, so every cloud box) it runs animation frames at 20 a second and draws a looping 3D
picture once every 5 seconds, so a screenshot of a moving 3D scene taken there can be up to 5 seconds old. The frame a
scene stops on is always drawn. On a Mac or Windows it is `launchChrome()`, unchanged. Use plain `launchChrome()` for a
test that measures speed or checks how a 3D picture moves.

Only one browser test runs at a time on a machine, across every checkout: `launchChrome()` holds local port 18797 while
Chrome is open, and a second run prints "browser turn: waiting" until it is free (it gives up after 45 minutes). Count
that wait in any time limit you put around a browser test. `UI_JOBS` sets how many pages `tests/ui.ts` opens at once
(default 4). On a box each of them gets its own browser, because tabs of one browser wait for each other's 3D drawing there. One test may open several Chromes at once (`tests/smoke.ts`, `tests/dev-ui.ts` and `tests/shaders.ts` do); they share its one turn.

The end-to-end test signs EventSub webhooks with the `AUTH_SECRET` from `.dev.vars`. `MINI_PORT`
and `MINI_PERSIST` change the dev port and the local state folder.

A test that runs git in a scratch folder passes it an env without the `GIT_*` variables (see
`gitFreeEnv` in `scripts/lib/git-env.ts`, used by `tests/strict-check.test.ts` and
`tests/deploy.test.ts`). Hooks export `GIT_DIR`, so from a linked worktree a child `git init` would re-initialize the real repo and set `core.bare = true`.

`node tests/intro-bench.ts` measures the `/play/` example duel (intro/index.html) as a visitor gets it (run `bun run build` first; `box run "bun install --frozen-lockfile && bun run build && node tests/intro-bench.ts"` runs it on a box). It serves the built site to Chrome in five cases: no network limit at 1440 px with 1x and 6x CPU slowdown, slow 4G (1.6 Mbps, 150 ms) at 1440 px with 1x CPU, slow 4G on a 390 px phone view with 6x CPU slowdown, and slow 4G with the knight picture and `characters.json` blocked. Each run prints the time to the first 3D frame, the picture step, the longest freeze, the blocking time, the JS and draw calls per frame, and the KB loaded. `--runs N` sets runs per case (default 3). It exits 1 when a run never reaches the first 3D frame or has a page error. `node tests/intro-load.ts` checks what loads before the first 3D frame and that the arena uploads the same geometry and makes the same draw calls (it builds the page itself; it does not see positions, colours, lights or the camera).

### Cutout score set

`tests/fixtures/cutout/` holds 26 pictures with a known subject mask for the automatic cutout (`subjectMask` in
`src/autosprite.ts`): busts, full-body people, animals, drawings, landscapes (kept whole) and subjects on a flat
background, each a `<name>.png` with a `<name>.mask.png` (white = subject) and a line in `manifest.json` naming its
source, license and how the mask was made. `bun run score:cutout` prints each picture's IoU against its mask and
whether the keep-whole decision was right, then the means; `--sheet <path>` also writes a contact sheet (input, truth,
ours; default `screenshots/cutout-sheet.png`, git-ignored) and `--json` prints the results as JSON.

`tests/cutout-score.test.ts` pins the numbers in `tests/fixtures/cutout/baseline.json`: a cutout change must not lower
the mean IoU or the subject-only mean IoU by more than 0.01, nor get fewer keep-whole decisions right, and the failure
names each picture that fell by more than 0.05. When a change improves the score, raise the pin in the same PR with
`node scripts/sprite-score.ts --write-baseline`. `node scripts/cutout-set.ts` rebuilds the set from Wikimedia Commons
(public-domain and CC0 files only, checked against each file page's license; downloads cached in `.asset-src/cutout/`;
JPEGs are converted with `sips` on macOS or ImageMagick `magick` elsewhere); add pictures there, never by hand.

`bun run score:cutout:tap` (`node scripts/sprite-score-tap.ts`) scores tap-to-select on the same set: MediaPipe's
Interactive Segmenter (`@mediapipe/tasks-vision` 0.10.35, MagicTouch model) runs in headless Chrome on each subject
picture, tapped at the truth pixel farthest from the background, and prints the baseline and the raw model mask
(confidence >= 0.5, the cut the fighter page uses: `TAP_CUT` in src/spritify.ts) per picture, with model times and the
means; landscapes are not tapped and keep their baseline scores. The 6.2 MB model downloads once to
`.asset-src/mediapipe/` (checked by size and SHA-256, git-ignored). `--sheet <path>` writes a contact sheet (input with
the tap, truth, raw), `--write tests/fixtures/cutout/tap-scores.json` updates the checked-in run (rerun it when the
baseline changes; `tests/cutout-score.test.ts` checks it matches and records which variant ships), `--cpu` runs the
model without WebGL. It needs Chrome and the GPU, so it isn't part of `test:all`.

To run the same checks on the iMac, run `scripts/imac-test.sh` from the Razer in Git Bash. It bundles the current
branch's commits, copies them to `~/ness` on the `imac` host, detaches the iMac repo at that commit (a
`refs/remotes/razer/<branch>` ref, never merged) and runs `bun run check` and `HEADLESS=1 MINI_PORT=8795 bun run test:all`.
The log is `~/ness/imac-test-<branch>.log` on the iMac. It stops on a dirty iMac working tree and never stashes,
resets or cleans it. Only committed work is tested. A branch name may hold only letters, digits, `.`, `_`, `/` and `-`.

## Sentry CLI

`.sentryclirc` points the [Sentry CLI](https://cli.sentry.dev) at the `pixfray` project in the `nesszer` Sentry org, so
`sentry issue list` and `sentry project view` need no target when run from this repo. Sign in once with
`sentry auth login`; the CLI keeps the token outside the repo, and a token never goes in `.sentryclirc`.

Staging and production send their server errors there (docs/LIVE_FIX.md "Errors in Sentry"); a local server doesn't.
This is Sentry the error tracker, not the game's `!sentry` chat command (`SENTRY_*` variables belong to the game).

## README banner

[banner.svg](banner.svg) is built by `python scripts/readme-banner.py` (needs Pillow) from the
knight and ninja sprites.

## Agent rules

`node scripts/agent-rules.ts` runs as the last step of `bun run typecheck` and checks the repo rules that code review keeps catching. Rules about code read the syntax tree (Vite's `parseSync`), so text in strings, comments and regexes doesn't count and code inside `${}` does:

- **mod-badges:** mod badge ids (`moderator`, `lead_moderator`) appear only in `server/badges.ts`; `.badges` is read only in `server/eventsub.ts` and `server/sentry-rules.ts`.
- **casts-need-why:** an `as` cast, `any` or postfix `!` in `server/`, `src/`, `scripts/` or `tests/` needs a `//` or `/*` comment on its line or the line above. Ratchet: a file's count may not rise above its baseline.
- **wall-clock:** `Date.now()` and `Math.random()` in `server/game.ts` and `server/room-*.ts` are ratchets; take now or rng as a parameter.
- **file-size:** a `server/` or `src/` `.ts` file over 800 lines may not grow past its baseline; a file under 800 may not cross 800 without a baseline entry.
- **server-imports-src:** nothing under `server/` imports from a path containing `/src/`.
- **site-literals:** no builtin channel, owner, bot login or listed domain in a string or template literal in `server/` or `src/`; read `site.config.js`. `src/served/chat-bots.ts` is exempt: the browser can't import that file, and `tests/served.test.ts` checks its copy.
- **no-wrangler:** the word "wrangler" stays out of `package.json` scripts, `scripts/` and `.github/workflows/`.
- **order-by-tiebreak:** an `ORDER BY` on one timestamp-like key (ending in `_at`, `at`, `_seen`, `time`, or camelCase `At` or `Time`; quoted or not) adds a second key such as `, rowid`.
- **exact-deps:** every dependency and devDependency version is exact (no `^`, `~`, `*`, `x`, tags or ranges).
- **agents-size:** `AGENTS.md` is at most 8,192 bytes.
- **coderabbit-names:** every `name()` in `.coderabbit.yaml` is defined as a function, const, let, var or class in a repo `.ts` file.

Ratchet baselines live in `scripts/agent-rules.baseline.json` (per rule, per file). When a count drops, the checker prints a note to run `--update`.

- `node scripts/agent-rules.ts --update` rewrites the baseline with current counts. It refuses any increase.
- `node scripts/agent-rules.ts --update --allow-increase` also accepts increases; use it only with a reason in the PR.
