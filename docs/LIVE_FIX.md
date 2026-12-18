# Owner page developer tools and deploy flow

Who reads this: the owner (nesszerra) setting up and using the **Developer tools** section of the
owner page (`/admin/dev/`) to fix the live game without a laptop build. The top of that page is
for the sign-up link and following each streamer's setup; the tools below are folded until opened. What's needed: which secrets to add, how a fix reaches production, and how
to undo it.

**How releases work today (2026-12-18):** from a local checkout, with the `gh` and `cf`
command-line tools. Deploy to staging with `bun run deploy:test`, check https://staging.pixfray.xyz, then deploy
to production with `bun run deploy:prod`, then run `bun run test:prod` from the same commit. GitHub isn't set up on the Worker, so the owner page hides the code editor
and release steps and shows this flow instead. The rest of this file describes the in-browser flow for when
`GITHUB_TOKEN` is set.

**The deploy wrapper** (`scripts/deploy.ts`, `node scripts/deploy.ts [--mode test] [--force] [--dry-run]
[--message M] [--profile P]`; the profile defaults to `CF_PROFILE`, else `ness`) runs `bunx cf --profile <p> deploy
[--mode test] --tag <tag> --message <msg>`, never with `--secrets-file` (the Worker keeps its secrets) and never
wrangler. Before that it:

1. Refuses a dirty tree: a changed tracked file or an untracked file that is not git-ignored. `--force` doesn't
   override this, because the build would not match any commit.
2. Fetches `origin` (when that fails it warns and uses local refs, which can only make it stricter) and tags the
   version `main-<sha7>` when HEAD is on `origin/main`, else `branch-<sha7>`.
   Production refuses a commit that is not on `origin/main` unless `--force` (a hotfix).
3. Finds the live commit of every version in the Worker's current deployment (`bunx cf workers deployments list`,
   then `workers versions get <id>`): the version's `BUILD_COMMIT` text binding; for a version built before that
   binding existed, the `commit` of `<origin>/api/health` when that version serves all traffic, else the sha in its
   `main-<sha7>` / `branch-<sha7>` tag when git knows it; otherwise the commit is unknown.
4. Refuses when any live commit is not an ancestor of HEAD (`git merge-base --is-ancestor`), printing the live
   version id, its message, both shas and the commits deploying would undo (`git log --oneline HEAD..<live>`). An
   unknown commit and a `-dirty` build count as not an ancestor. `--force` deploys anyway, after you have read those
   lines and know the live version is one you mean to replace (your own earlier branch, or an approved `main`).
5. After the deploy, reads `<origin>/api/health` until it reports HEAD's commit (up to 60 s).

`--dry-run` runs every check and prints the `bunx cf deploy` command without deploying. `GET /api/health` answers
`{ok, version, commit}`: the `package.json` version and the git commit the build came from (`<sha>-dirty` for a
build with local changes, `unknown` without git), set by `cloudflare.config.ts` as public text bindings.

**Production smoke test** (`bun run test:prod`, tests/prod-check.ts). Run it after each production deploy, from
the commit you deployed: by default it expects this checkout's `git rev-parse HEAD` and `package.json` version.

```sh
bun run test:prod                                   # https://pixfray.xyz, expects HEAD and package.json's version
bun run test:prod -- --expect-commit <sha7+>        # another commit (prefix match, 7 to 40 hex)
bun run test:prod -- --expect-version <x.y.z>       # another version
bun run test:prod -- --no-expect                    # print what is live, match nothing
bun run test:prod -- --version-id <uuid>            # pin one version of a gradual deployment
MINI_BASE_URL=https://staging.pixfray.xyz bun run test:prod   # rehearse on staging
```

- It checks `/api/health` (200, `ok`, and `version` and `commit` equal the expected ones; a `-dirty` or `unknown`
  commit never matches), the pages `/`, `/play/`, `/admin/` and `/changelog/` (200 HTML with the security headers
  from `public/_headers`), `/changelog/`'s `#current-version`, `/api/channels` (lists every `builtinChannels`
  entry), `/api/picker` and `/api/catalog/<defaultChannel>` (`Cache-Control: no-store` and `X-PixFray-Edge: hit` on
  one of three repeat reads, since each colo has its own cache) and `/assets/adventurer.png` with its `_headers`
  cache rule. One PASS or FAIL line per check; exit 0 when all pass, 1 otherwise.
- Read-only by construction: every request goes through `readOnlyGet` (scripts/lib/prod-check.ts), which sends
  only GET or HEAD, no cookie and no credentials header, follows redirects itself, and refuses another origin and
  `/api/devtools`, `/api/admin`, `/api/dev`, `/api/state`, `/api/live` and `/auth/` before any request is made. It
  reads no token or key file, never opens the live socket and never touches chat. `tests/prod-check.test.ts` covers
  the refusals and fails if the script's source names `DEV_TOOLS_TOKEN`, a secrets file, `Authorization` or a write
  method.
- `--version-id` sends `Cloudflare-Workers-Version-Overrides: <worker>="<uuid>"` on every request (the Worker from
  `site.config.js` `workers.production`, or `workers.test` on the test origin). Cloudflare applies it only when that
  version is in the current deployment, even at 0%; otherwise the request follows the split, which the health
  commit check then catches. Edge-cached reads are keyed by URL, so within their few seconds a hit may come from the
  other version.
- A production build from before version and commit were on `/api/health` reports both as `unknown`: use
  `--no-expect` there.

**Status on 2026-10-03:** the site is deployed (now https://pixfray.xyz), and the project's git
`origin` is https://github.com/nesszer/pixfray.git. The flow below has only been tested
against mocked APIs, and this file doesn't record whether `GITHUB_TOKEN`, the Cloudflare API
token or the Actions secrets are set. Wherever one is missing, the GitHub and Cloudflare
routes answer `501` with `reason: github_not_configured` or
`cloudflare_not_configured`, and the page hides the code editor and release steps. Diagnostics, the error log, live
settings work without any of them.

## Versions

PixFray uses semver below 1.0: a minor bump (`0.8.0` to `0.9.0`) for anything a viewer or streamer can
see, a patch bump for fixes and behind-the-scenes work. `package.json` `version` is the one source, and the version
moves only at release time, so parallel pull requests never edit the same version lines.

1. **Each PR adds a fragment.** One file, `changes/<slug>.md`: front matter with `bump: patch` or `bump: minor`
   (and `page: <release name>` when players or streamers would notice), the `CHANGELOG.md` text, and for a page
   release a `<!-- page -->` line followed by the page items (format in `changes/README.md`). A PR doesn't touch
   `package.json` `version`, `CHANGELOG.md` headings, `changelog/index.html` or `server/release.ts`.
2. **The release PR cuts.** On a clean release branch from `main`, `bun run release:cut` (try `-- --dry-run` first;
   `-- --date YYYY-MM-DD` overrides today in UTC) rolls every fragment into those four files: the new version
   (minor when any fragment says minor), a `## <version> - <date>` entry at the top of `CHANGELOG.md`, the page
   subtitle, and, when a fragment sets `page:`, a new release on the page with `LATEST_RELEASE` for `!changelog`.
   It deletes the fragments it used and never commits, pushes or deploys. Commit, open the PR, merge it.
3. **Production deploys from `main` after the release PR merges.**

`bun run check` fails when a fragment doesn't parse or when the four files disagree (tests/changelog.test.ts runs
the same checks on the repo and on a cut). **Hotfix:** the hotfix PR adds its fragment like any PR, and the cut
runs on that hotfix branch (or as its own release PR) before its production deploy.

## The flow

1. **Save to a branch.** In the code editor, pick a branch named `live-fix/<name>` or
   `hotfix/<name>`, load a file, edit it and press **Save to branch**. If the branch doesn't exist,
   it's created from `main` (or `GITHUB_BASE_BRANCH`).
2. **Deploy to test.** **Deploy branch to test** starts `.github/workflows/deploy.yml` with
   `target=test`. Its `check` job runs `bun run check` (format, lint, types, unit tests) without secrets. Then its
   `release` job uploads a new version of `nesszerra-mini-chat-test` and sends it 100% of test traffic.
3. **Check in OBS.** Point a test browser source at
   `https://staging.pixfray.xyz/overlay.html?channel=nesszerra&arena=1`. The overlay's code is in
   `src/served/` (the owner page's own code is `src/dev.ts`). An open overlay reloads itself between
   duels once a deploy changes that code, so OBS needs no manual refresh.
4. **Promote.** Enter the pull request number (use **Open pull request** first) and press
   **Promote to production**. The Worker squash-merges the PR, but only if its base is `main` and
   its head is a `live-fix/` or `hotfix/` branch. Then it starts the workflow with
   `target=production` on the merge commit. A traffic value below 100% does a gradual rollout:
   the new version gets that share and the version currently serving gets the rest.
5. **Roll back.** Choose the site and either "Previous deployment" or a specific version. The
   workflow points 100% of traffic at it. Rollback uploads nothing and runs no build.

**Hotfix:** **Deploy hotfix to production** takes a `hotfix/` branch straight to production. It
skips the test site but still runs the unit tests, then opens a PR so `main` keeps the change.
Merge that PR afterwards, or the next promote from `main` will undo the hotfix.

Recent runs and the versions now serving are listed on the page. Every run name ends with a
request id (`r` + 10 hex digits), so a click can be matched to its run.

## Logs and counters

The owner page's **Room log** filters by source (errors, commands, warnings, alarms, duels, chat delivery), and
**Room counters by day** shows each channel's daily counts, up to 10 seconds behind. Every log line also goes to
Workers Logs for 3 days, with more detail than the room keeps. With the `ANALYTICS` binding (every deployed Worker)
alarms, duels and chat delivery keep only their first 50 rows a UTC day in the Room log; the rest are in Workers Logs
and Analytics Engine (docs/SELF_HOSTING.md has the SQL query), without their context JSON. Errors, commands and
warnings are kept as before and never reach Analytics Engine. Read
the logs from a terminal:

```
node scripts/logs.ts --mode test --channel nesszers --source alarm --hours 6
node scripts/logs.ts --channel miolafff --source duel --limit 300
```

Without `--mode test` it reads production. It needs `bunx cf` signed in, and prints only the log fields.
The routes and every counter name are in [CONTRACTS.md](CONTRACTS.md) §2.

## Backups

Cloudflare keeps 30 days of every change to each channel's storage (point-in-time recovery on SQLite
Durable Objects, included on the Free plan). To undo a mistake, such as a rank reset or a bad
setting, open the owner page (`/admin/dev/`), go to **Restore a channel**, pick the channel and the
time, and press **Restore channel**. Everything that channel saved after that time is gone: fighters,
ranks, dollars, settings and its error log. Open overlays and pages reload on their own. **Undo last
restore** puts the channel back to how it was just before the restore. Only that channel moves; the
channel list and sign-ins stay as they are. Restore works on Cloudflare only, not with `bun run dev`.

For a copy you keep yourself, or anything older than 30 days, download the data from the same page:
- **Export** on a channel row: that channel's fighters, ranks, config and config history, and the
  metadata of its custom characters (not their images), in `mini-chat-<login>-<date>.json`.
- **Export channel list**: the signed-up channels, on and off (`mini-chat-channels-<date>.json`).

Neither file holds Twitch tokens. A paused channel can still be exported.

Every day at 09:00 UTC each channel also saves that same export into a D1 database on the Free plan,
kept 90 days. The owner reads it through `/api/dev/backups` (docs/CONTRACTS.md): the days kept for a
channel, the whole export for one day, or one fighter on that day. That last one is the quick way to
put back a single fighter's rank (`restoreRank` on `/api/admin`) without rolling back the whole
channel. `POST /api/dev/backups` saves one now, for example before a risky change.

On Cloudflare the daily run is a Workflow, `<worker name>-backups`: one instance a day named `backup-<YYYY-MM-DD>`,
with a step per channel that is retried 3 times before it counts as failed. To see a run, open **Workers & Pages >
Workflows > <worker name>-backups** in the dashboard and pick the day's instance: each step shows its tries and error.
Instances are kept 3 days on the Free plan. A channel that still failed is logged as "Daily backup failed for N
channel(s)" in the owner page's error log. If the Workflow can't be started, the cron backs up channel by channel.

## Settings to add

### Worker secrets and vars (both Workers: production and test)

| Name | Kind | Required for | Minimum permissions |
| --- | --- | --- | --- |
| `GITHUB_TOKEN` | secret | Code editor, PRs, deploy, promote, hotfix, rollback, runs | Fine-grained PAT for **one repo only**: Contents read/write, Pull requests read/write, Actions read/write, Metadata read. **Don't** grant Workflows; without it, the editor also can't change `.github/`. |
| `GITHUB_REPO` | var | Same as above | `owner/name`, for example `nesszer/pixfray` |
| `GITHUB_BASE_BRANCH` | var, optional | Same as above | Defaults to `main` |
| `GITHUB_WORKFLOW` | var, optional | Same as above | Defaults to `deploy.yml` |
| `CF_API_TOKEN` | secret | Request usage, version list | **Read-only** token: Account Analytics Read, Workers Scripts Read |
| `CF_ACCOUNT_ID` | var | Same as above | 32-hex Cloudflare account id |
| `CF_VERSION_METADATA` | `version_metadata` binding, declared in `cloudflare.config.ts` | Showing which version served the page | None |

The other variables and secrets stay out of `cloudflare.config.ts` on purpose, because a declared secret
is required on every deploy. Set them with `cf` or the Cloudflare dashboard.

### GitHub Actions secrets (repo settings, never in the Worker)

| Name | Permissions |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Workers Scripts Edit on this account (the only token that can deploy) |
| `CLOUDFLARE_ACCOUNT_ID` | The account id |

Optional: create GitHub environments named `test` and `production`, and add required reviewers
to `production` for a second confirmation. The `release` and `rollback` jobs use `environment: <target>`, so the environment's
rules apply to them. `check` has no environment, so its checks run before anyone is asked to approve.

## Before the first use

- Run the **first** deploy of each Worker locally with `cf deploy` (and `cf deploy --mode test`).
  Do the same for any release that adds a Durable Object migration. Version uploads can't apply
  DO migrations, so the workflow isn't the right tool for those.
- `AUTH_SECRET`, `INTERNAL_SECRET` and the Twitch secrets must already be set on each Worker.
  `scripts/release.ts` checks that the uploaded version has `AUTH_SECRET` and `INTERNAL_SECRET`,
  and refuses to move traffic if either is missing.
- `.github/workflows/ci.yml` runs in one job only when started by hand (metered minutes; the deploy workflow's
  own check job runs before every upload): `bun run check`, `bunx cf build` without credentials, `bun run audit` and a gitleaks scan of
  the whole history.

## Security limits

- The owner session effectively has push access to the repo. Anyone holding that session can
  change code on a branch and, with a promote, in production. So saving code, deploying to test, promote, hotfix and
  rollback also need a Twitch sign-in from the last 10 minutes: an older session gets 403 `fresh_login_required`.
  **Sign in again** at the top of the owner page signs in through Twitch once more (`/auth/login?fresh=1`). Sign out
  on shared machines; **Sign out everywhere** ends the account's sessions on every device.
- The editor refuses `.dev.vars*`, `.env*`, `.secrets*`, `*.dpapi`, `.github/`, `.git`, `node_modules`, `dist`, `.wrangler` and `.cloudflare`, and files over 512 KB.
- Build files open read-only. Saving one returns 403 `build_file`. Change them from a local checkout.
  - These files decide what runs in the release job's install and upload steps. Only the upload step holds the
    deploy workflow's Cloudflare token: `package.json`, `package-lock.json`, `bun.lock`, `bunfig.toml`, `.npmrc`, `site.config.js`,
    `site.config.ts`, `cloudflare.config.ts`, `vite.config.{js,mjs,cjs,ts,mts,cts}`,
    `postcss.config.{js,mjs,cjs,ts,mts,cts}`, `.postcssrc`, `.postcssrc.{json,yaml,yml,js,cjs,mjs,ts,cts,mts}`,
    `tsconfig.json`, `tsconfig.<name>.json`, `types/` and `scripts/`.
  - Wrangler config is refused as a precaution, because the Cloudflare Vite plugin reads a `wrangler.json` or
    `wrangler.jsonc` in the project root: `wrangler.{json,jsonc,toml}`.
- Only the `release` job (its upload step) and the `rollback` job (its rollback step) get `CLOUDFLARE_API_TOKEN`
  and `CLOUDFLARE_ACCOUNT_ID`. The `check` job has no environment, no secrets and `contents: read` only. It runs the
  ref and ancestry checks, `bun install --frozen-lockfile` and `bun run check` on the branch's code. Its only output is
  the commit SHA it verified.
- `release` waits for its environment, then starts on a new runner, checks out that SHA, confirms the checkout matches,
  runs `bun install --frozen-lockfile`, and only then runs the upload step with the token. It restores no Actions
  cache (setup-bun runs with `no-cache: true`), because `check` and CI run branch code that could write one. Only the
  SHA passes from `check` to it. That install runs the committed `package.json`'s lifecycle scripts before the token step, so a script added
  by a push from outside the editor could change the Cloudflare CLI before the upload step runs.
- `rollback` refuses to run unless it was dispatched on the base branch, then checks out `github.sha`, the base
  branch's head. So `scripts/release.ts` from another ref never runs with the token through a rollback.
- Code on a `live-fix/` or `hotfix/` branch, such as a lint plugin in `.oxlintrc.json`, runs in `check` without
  secrets, so it can't reach the token. The commit that `release` deploys is still that branch's code:
  `scripts/release.ts` and the Cloudflare CLI run from it while the token is set. The token is scoped to Workers
  Scripts Edit only, and the editor refuses the files those scripts read, so a branch can change them only with a push
  from outside the editor.
- Workflow inputs reach shell steps only through `env`, never through `${{ }}` inside `run:`. The `check` job checks
  that the commit is on the branch it names, and `release` deploys only that commit.
- Mutating `/api/dev/*` requests must be same-origin, and every route returns `403` to anyone but
  the owner. The one exception is the test site's `DEV_TOOLS_TOKEN` (docs/DEVTOOLS.md): it skips the
  same-origin check and counts as the owner, but `code/save`, the test `deploy`, and promote, hotfix and rollback to
  production return 403 `owner_session_required`. Rollback to the test site still works with it. Saving code, test
  deploys and production deploys need the owner signed in with Twitch within the last 10 minutes.

## Unverified

The GitHub REST, Cloudflare Workers versions/deployments and GraphQL analytics request shapes
follow the public docs. They were tested only against local fakes (`tests/dev-api.test.ts`,
`tests/dev-release.test.ts`), not against the live services. Expect to adjust field names on
the first real run.

## Open items

None. `server/worker.ts` awaits `handleDeveloper(...)`, and the optional settings above stay undeclared
by design.
