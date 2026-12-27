# Owner page developer tools and deploy flow

Who reads this: the owner (nesszerra) setting up and using the **Developer tools** section of the
owner page (`/admin/dev/`) to fix the live game without a laptop build. The top of that page is
for the sign-up link and following each streamer's setup; the tools below are folded until opened. What's needed: which secrets to add, how a fix reaches production, and how
to undo it.

**How releases work today (2026-12-18):** from a local checkout, with the `gh` and `cf` command-line tools.
Deploy the branch to staging with `bun run deploy:test` and check https://staging.pixfray.xyz. After the release cut
PR merges, production goes out gradually from `main` (each step below needs the owner's go for that change):

1. `node scripts/deploy.ts rollout start` uploads a version and sends it 10% of traffic (`--percent N` for another
   share).
2. `node scripts/deploy.ts rollout check` runs the smoke test pinned to the new and the old version and lists the
   new version's error lines and exceptions in Workers Logs (the same as `bun run test:prod -- --version-id <new>`
   and `node scripts/logs.ts --version <new> --errors`). Optionally raise the share with `rollout step --percent 50`.
3. `node scripts/deploy.ts rollout promote` moves it to 100% and waits for `/api/health` to report its commit; then
   run `bun run test:prod -- --wait` from the same commit.
4. `node scripts/deploy.ts rollout rollback`, at any point of a rollout, puts 100% back on the previous version.

A release that changes a Durable Object or Workflow class uses the full deploy, `bun run deploy:prod`, instead (see
"Gradual rollout" below). GitHub isn't set up on the Worker, so the owner page hides the code editor and release
steps and shows this flow instead. The in-browser flow further down, for when `GITHUB_TOKEN` is set, plans its
splits and rollbacks with the same code (`scripts/lib/rollout.ts`, through `scripts/release.ts`).

**The deploy wrapper** (`scripts/deploy.ts`, `node scripts/deploy.ts [--mode test] [--force] [--dry-run]
[--message M] [--profile P]`; the profile defaults to `CF_PROFILE`, else `ness`) runs `bunx cf --profile <p> deploy
[--mode test] --tag <tag> --message <msg>`, never with `--secrets-file` (the Worker keeps its secrets) and never
wrangler. Before that it:

1. Refuses a dirty tree: a changed tracked file or an untracked file that is not git-ignored. `--force` doesn't
   override this, because the build would not match any commit. On production it also refuses while
   `changes/*.md` fragments are pending: the release cut runs first ("Versions" below), so production never serves a
   version whose number and changelog miss its changes. `--force` doesn't override that either.
2. Fetches `origin` with `GIT_TERMINAL_PROMPT=0` and a 30 s limit, so it never waits on a credential prompt (when
   the fetch fails it warns and uses local refs, which can only make it stricter) and tags the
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
6. Then reads the deployments list again and exits 1, naming each one, when another deploy landed between step 3
   and this deploy. `bunx cf deploy` builds and deploys in one command, so the guard can't check again right before
   the deploy itself: two sessions deploying within one build time can both pass the guard, and the later one
   replaces the earlier. Step 6 makes that loud instead of silent (put the replaced one back with `rollout rollback
   --version <uuid>`, or deploy a commit that contains both). When the other deploy lands after this one instead,
   step 5 fails.

`--dry-run` runs every check and prints the `bunx cf deploy` command without deploying. To undo a full deploy, run
`node scripts/deploy.ts rollout rollback --version <uuid>` with the version that served before it (`rollout status`
and the deploy's step 3 lines name it), or `rollout rollback --force` to send 100% to the previous deployment's
version after reading the printed commits. A bare `rollout rollback` refuses here: it only undoes a rollout
("Gradual rollout" below), and a failing `rollout check` prints the `--version` command with the version filled in.
`GET /api/health` answers
`{ok, version, commit}`: the `package.json` version and the git commit the build came from (`<sha>-dirty` for a
build with local changes, `unknown` without git), set by `cloudflare.config.ts` as public text bindings.

**Gradual rollout** (`node scripts/deploy.ts rollout <action> [--mode test] [--profile P]`). Each action prints the
version ids and shares, and the commands to run next.

- `start [--percent 10] [--force] [--dry-run] [--message M]` runs every check of the full deploy above (clean tree,
  no pending fragment on production (staging doesn't refuse, since branches carry fragments), production only from
  `origin/main`, every live commit an ancestor of HEAD, `--force` as there), then refuses:
  - while a split is already active: promote it or roll it back first.
  - when the newest deployment is no longer the one the deploy guard checked (another session deployed in the
    seconds between the guard's read and the plan's): nothing is uploaded; run `rollout status`, then start again.
  - when the Durable Object or Workflow exports in `cloudflare.config.ts` differ between the live commit (`git show
    <live>:cloudflare.config.ts`) and HEAD, or when Cloudflare rejects the upload for a Durable Object lifecycle
    change (error 10211): a version upload can't change those classes ("Before the first use"), so it says to use
    the full deploy, `node scripts/deploy.ts`.

  Then it uploads a version without deploying it (`bunx cf --profile <p> workers versions create [--mode test] --tag
  <tag> --message <m>`, no `--secrets-file`), finds it by tag, refuses to move traffic when it lacks `AUTH_SECRET` or
  `INTERNAL_SECRET` or reports another commit, reads the deployments list again and refuses to move traffic when the
  newest deployment is no longer the one it planned from (another session deployed during the build), and creates
  the split (`workers deployments create --worker <name>
  --body '{"strategy":"percentage","versions":[new, current]}'`), then reads the list once more for a deployment that
  landed between that read and the create (below).
- `status` prints the newest deployment, each version's commit, version and tag, and which one is rolling out. A
  version deployed before the `BUILD_COMMIT` binding shows the commit its `main-<sha7>` tag names, marked `(from
  tag)`, the same lookup the deploy guard uses (`check` and `rollback` print versions the same way). Its `undo:` line
  is a rollback that runs: bare during a split or right after a promote, else `rollout rollback --version <uuid>` with
  the version a bare one would pick (a bare one refuses there, see `rollback` below). When the deployments list names
  no earlier version, as after a rollout of many steps, it prints `--version <uuid>` for you to fill in.
- `check [--hours 1]` reads only: `tests/prod-check.ts` pinned with `--version-id` to each live version (expecting
  that version's own commit and version), then `node scripts/logs.ts --version <new> --errors`. It exits 1 on a
  failed check or any error line.
- `step --percent N` (1 to 99) changes the new version's share, keeping the versions in the split's order, so
  Cloudflare keeps each Durable Object already on the new version there.
- `promote` sends 100% to the new version and waits for `/api/health` to report its commit 10 reads in a row (a
  traffic change takes seconds to reach every Cloudflare location; `rollback` waits the same way).
  On staging an odd read from the other version still came up to about 30 s later, so check again a minute after with
  `MINI_BASE_URL=https://staging.pixfray.xyz bun run test:prod -- --wait`.
- `rollback [--version <uuid>] [--force]` sends 100% to the version that served before the split (after a promote:
  the one before it), or to `--version`. It uploads nothing and builds nothing. It prints the serving and target
  versions' commits, versions, tags and messages first. Without `--version` it refuses unless a split is active or
  the serving version got there by promoting the split right before it: otherwise the serving version came from a
  full deploy, another session or an earlier rollback, and "the version before it" could undo that work. Read the
  printed commits, then pass `--version <uuid>` or `--force`. Before it moves traffic it reads the target's secrets
  as a deploy does: a target missing `AUTH_SECRET` or `INTERNAL_SECRET` is refused, the missing names are printed,
  and traffic is not moved. A target whose details can't be read stops `scripts/deploy.ts` before any move; the
  release job's rollback (`scripts/release.ts`) warns and moves anyway.

`step`, `promote` and `rollback` also re-read the deployments list just before moving traffic and refuse when it
changed since they planned. That check can't be the last word: `workers deployments create` has no precondition
(nor ETag or If-Match header) naming the deployment it may replace, so another session's deployment can land in the
millisecond between the read and the create, and the new deployment takes it off traffic. So each of the four actions
re-reads the list **after** the create too: when a deployment sits between ours and the one we planned from, the
command exits 1, names that deployment (id, time, versions, message) and prints the command that puts it back
(`rollout rollback --profile <p> --version <uuid>` for a deployment that served one version, its exact
`bunx cf workers deployments create --body ...` for a split, which a one-version rollback can't reproduce, and the
versions spelled out in words for a list entry no create can be built from). Ours is the id `cf` printed, or the
single newer entry carrying exactly the versions and message we sent: when neither pins it down the message says the
split was not verified rather than naming somebody else's deploy. The create is printed before that re-read, and a
re-read that fails (a transient `cf` error or output the parser rejects) says the create returned and nothing was
verified, instead of ending on a "deployments list failed" line that reads as a run that moved no traffic - rerunning
`step` or `promote` after that moves it twice. The list is read once more before a split is called missing from it,
since a read taken the moment the create returned can still lag it, and our entry is matched on that second list too;
a second read that itself fails is reported as a read that failed, not as a list the split was missing from. The split
itself stays live; nothing is undone automatically, because the other session may be mid-rollback of a version
we shouldn't put back on traffic without reading it. When a deployment landed *after* ours, the message says theirs
is what serves traffic now.

During a split two versions serve at once. A page loaded from one version can fetch modules from the other (the
served modules carry `?v=<hash>`, so a module never mixes with a different build's copy under one URL), and each
Durable Object runs one version for the whole deployment: a channel moved to the new version resets once and moves
back on rollback. So a storage or message format change must stay readable by both versions. One to expect while a
split is up, or right after a rollback: a room still running the previous version sweeps the `eventsub_seen` rows the
new one wrote at timestamp + 10 minutes, so for the ids still in flight (up to about 11 minutes) the old
boundary race between the Worker's acceptance window and the room's is back. For those ids it can be slightly worse
than that version was on its own, by the first delivery's latency, and it needs no action. The rehearsal runs on
staging with `--mode test`; `scripts/release.ts` (the GitHub job) still refuses a gradual deploy to test.

**Production smoke test** (`bun run test:prod`, tests/prod-check.ts). Run it after each production deploy, from
the commit you deployed: by default it expects this checkout's `git rev-parse HEAD` and `package.json` version.

```sh
bun run test:prod                                   # https://pixfray.xyz, expects HEAD and package.json's version
bun run test:prod -- --expect-commit <sha7+>        # another commit (prefix match, 7 to 40 hex)
bun run test:prod -- --expect-version <x.y.z>       # another version
bun run test:prod -- --no-expect                    # print what is live, match nothing
bun run test:prod -- --version-id <uuid>            # pin one version of a gradual deployment
bun run test:prod -- --wait 120                    # wait until the expected build answers 5 health reads in a row, then check
bun run test:prod -- --page-wait 0                 # don't wait for /changelog/ to show the new version
MINI_BASE_URL=https://staging.pixfray.xyz bun run test:prod   # rehearse on staging
```

- It checks `/api/health` (200, `ok`, and `version` and `commit` equal the expected ones; a `-dirty` or `unknown`
  commit never matches), the pages `/`, `/play/`, `/admin/` and `/changelog/` (200 HTML with the security headers
  from `public/_headers`), `/changelog/`'s `#current-version`, `/api/channels` (lists every `builtinChannels`
  entry), `/api/picker` and `/api/catalog/<defaultChannel>` (`Cache-Control: no-store` and `X-PixFray-Edge: hit` on
  one of three repeat reads, since each colo has its own cache) and `/assets/adventurer.png` with its `_headers`
  cache rule. One PASS or FAIL line per check; exit 0 when all pass, 1 otherwise.
- The checks run side by side and print in a fixed order (scripts/lib/site-check.ts). Counted requests (the edge rule's
  paths, docs/CONTRACTS.md §2) go out at most 18 per 10.5 s, under the edge's 20 per 10 s. When health is right but
  `/changelog/` still shows another version, the check reads it every 3 s for up to 180 s (`--page-wait` sets the
  wait), then fails.
- Read-only by construction: every request goes through `readOnlyGet` (scripts/lib/prod-check.ts), which sends
  only GET or HEAD, no cookie and no credentials header, follows redirects itself, and refuses another origin and
  `/api/devtools`, `/api/admin`, `/api/dev`, `/api/state`, `/api/live` and `/auth/` before any request is made. It
  reads no token or key file, never opens the live socket and never touches chat. When the edge rate limit
  (docs/CONTRACTS.md §2) answers, it waits as told and asks again, at most twice, so runs back to back don't fail on it. `tests/prod-check.test.ts` covers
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
   subtitle, and, when a fragment sets `page:`, a new release on the page with `LATEST_RELEASE` for `!new`.
   It deletes the fragments it used and never commits, pushes or deploys. It refuses a linked or folder entry named like a fragment, and writes nothing. Commit, open the PR, merge it.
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
4. **Promote.** Check out the branch and run `bun run ci:all:box` first: `main` refuses the merge until it passed on the
   branch's last commit, and nothing deploys then. Enter the pull request number (use **Open pull request** first) and press
   **Promote to production**. The Worker squash-merges the PR, but only if its base is `main` and
   its head is a `live-fix/` or `hotfix/` branch in this repository. The check compares numeric repository ids (`head.repo.id` and `base.repo.id` must both be present and equal), not names, so a renamed or transferred repository still passes while `GITHUB_REPO` holds its old name. A pull request whose head is in another repository, or whose head or base repository is missing, is refused with 400 `invalid_pull_request`, even when it is already merged. Then it starts the workflow with
   `target=production` on the merge commit. A traffic value below 100% does a gradual rollout:
   the new version gets that share and the version currently serving gets the rest.
5. **Roll back.** Choose the site and either "Previous deployment" or a specific version. The
   workflow points 100% of traffic at it. Rollback uploads nothing and runs no build.

**Hotfix:** **Deploy hotfix to production** takes a `hotfix/` branch straight to production. It
skips the test site but still runs the unit tests, then opens a PR so `main` keeps the change.
The deploy doesn't wait for `bun run ci:all:box`; the merge does.
Run it on the branch and merge that PR afterwards, or the next promote from `main` will undo the hotfix.

Recent runs and the versions now serving are listed on the page. Every run name ends with a
request id (`r` + 10 hex digits), so a click can be matched to its run.

## Errors in Sentry

Unexpected server errors (the Room log's `room` and `worker` errors) also go to the Sentry project whose DSN is in
the `ERROR_REPORT_DSN` Worker secret, tagged with the environment, release and commit. List them with `sentry issue list`.
`server/error-report.ts` sends the error message, the stack and the route path, with long numbers (Twitch ids) and quoted
input removed; never headers, query strings, bodies, chat text or the log line's other fields. The same error on
the same path is sent at most every 10 minutes, and 20 errors an hour, per running copy of the Worker or room, so the Room log stays the full
record. Page and overlay errors in the browser are not sent.

## Logs and counters

The owner page's **Room log** filters by source (errors, commands, warnings, alarms, duels, chat delivery), and
**Room counters by day** shows each channel's daily counts, up to 10 seconds behind. Every log line also goes to
Workers Logs for 7 days (`scripts/logs.ts` reads back at most 3), with more detail than the room keeps. With the
`ANALYTICS` binding (every deployed Worker)
alarms, duels and chat delivery keep only their first 50 rows a UTC day in the Room log; the rest are in Workers Logs
and Analytics Engine (docs/SELF_HOSTING.md has the SQL query), without their context JSON. Errors, commands and
warnings are kept as before and never reach Analytics Engine. Read
the logs from a terminal:

```
node scripts/logs.ts --mode test --channel nesszers --source alarm --hours 6
node scripts/logs.ts --channel miolafff --source duel --limit 300
```

Without `--mode test` it reads production. It needs `bunx cf` signed in (`--profile P`, else `CF_PROFILE`, picks the
profile when there is more than one), and prints only the log fields. `--version <uuid>` keeps one Worker version's
events; `--errors` reads error-level lines and exceptions instead of the debug lines.
The routes and every counter name are in [CONTRACTS.md](CONTRACTS.md) §2.

### Follow a sign-up

Each step of a sign-up from `/start` is one line, only in Workers Logs (`logSignUp` in `server/sign-up.ts`). Lines
about a named account hold its channel name, never a token, account id or IP address. `--channel` hides the lines without
one (`sent_to_twitch`, `cancelled`, `not_waiting` and refusals before the question):

```
node scripts/logs.ts --source signup --hours 24
```

A sign-up that works reads `sent_to_twitch`, `asked`, `shown`, `done`. The last line says where another one stopped:

| Line | What happened |
|---|---|
| `sent_to_twitch` | Left for Twitch. Nothing after it: they closed Twitch, or took over 10 minutes there |
| `refused` | Stopped, with `reason`: `turnstile_failed`; at Twitch `denied` (pressed Cancel) or `failed`; `state_mismatch` (came back without the sign-in cookie, such as in another browser); `token_exchange`, `identity_check`, `identity_mismatch` or `owner_config` (Twitch's answer couldn't be used); after the yes `full`, `taken`, `review` or `failed` (a login PixFray can't use) |
| `asked` | Twitch answered and the sign-up waits for "Set up PixFray on <name>?" |
| `shown` | The page showed that question. `known`: already on PixFray. `waiting`: held for approval |
| `not_waiting` | No sign-up to answer, `on` the `page`, a `yes` or a `cancel`. `cookie` false: over 10 minutes passed, or the browser didn't keep the cookie. True: it was already answered, or just ran out |
| `other_account` | A yes for a name that another tab's sign-in had replaced; the page asks again |
| `cancelled` | Pressed **Use another account** |
| `yes_failed` | Our error while turning the channel on; the `worker` line beside it has the message |
| `done` | Signed in, sent to Stream setup. `new`: this yes turned the channel on; false: it was on PixFray already, and stays paused if it was. `bot`: `joined`, `allowed` (not in chat from this yes) or `not_asked` |

If Twitch or our own storage can't be reached, a sign-up can stop with only a `worker` error line, for `/auth/callback` or
`/auth/confirm`.

### Hide the internal secret in the logs

Workers Logs keep request headers and hide a value only when the header's name contains `auth`, `jwt`, `key`, `secret` or
`token`. `INTERNAL_SECRET` traveled in `X-Mini-Internal`, so that is being renamed to `X-Mini-Internal-Secret`
(`server/internal-key.ts`). A Worker can call a room on the other version during a rollout, so this takes these steps in order:

1. Release the version whose rooms and AuthStore take both names, and promote it to 100%. Done in 0.34.2.
2. Send the `X-Mini-Internal-Secret` header (`INTERNAL_HEADER`), release that and promote it to 100%. Then check that new log entries show the
   value as redacted and none still has `X-Mini-Internal`.
3. Replace `INTERNAL_SECRET` on the Worker, since entries up to seven days old still hold the old one. Do it at a quiet
   time, with no rollout running, and straight to 100%, never as a split: while a Worker and a room hold different values,
   the room answers 403. Page and overlay calls fail, and `!commands` and channel point redemptions are lost, because
   Twitch doesn't send them again. Done on 2026-12-25 for 0.34.3: production version `45f9c4b7`, staging `e0d598ef`
   (staging answered 403 for about 5 seconds).
4. Drop `OLD_INTERNAL_HEADER` in a later release.

After step 2, don't roll back past step 1's version, 0.34.2. After step 3, don't roll back to any version uploaded before the secret
was replaced: it would bring the old secret back. That includes `09da727e`, the first upload of 0.34.3:
`rollout status` names it as the undo until the next release, and again if that release is rolled back. Don't run that line. Fix forward, or if you must roll back, replace the secret again right after.

## Backups

Cloudflare keeps 30 days of every change to each channel's storage (point-in-time recovery on SQLite
Durable Objects, included on the Free plan). To undo a mistake, such as a rank reset or a bad
setting, open the owner page (`/admin/dev/`), go to **Restore a channel**, pick the channel and the
time, and press **Restore channel**. Everything that channel saved after that time is gone: fighters,
ranks, dollars, settings and its error log. Cloudflare finds the time only approximately (over a minute off in our
tests), so pick one a few minutes before the mistake. Open overlays and pages reload on their own. **Undo last
restore** puts the channel back to exactly how it was just before the restore. Only that channel moves; the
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
channel(s)" in the owner page's error log. If the Workflow can't be started, or today's instance already errored or was terminated, the cron backs up channel
by channel. A list or prune step that fails for good is logged as a Worker error ("list channels" or "prune" in its
context) before the instance errors.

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
  DO migrations, so the workflow and `rollout start` aren't the right tools for those (`rollout start` refuses them).
- `AUTH_SECRET`, `INTERNAL_SECRET` and the Twitch secrets must already be set on each Worker.
  `scripts/release.ts` checks that the uploaded version has `AUTH_SECRET` and `INTERNAL_SECRET`,
  and refuses to move traffic if either is missing.
- CircleCI (`.circleci/config.yml`) checks each pull request in one job (the deploy workflow's
  own check job runs before every upload): `bun run check`, `bunx cf build` without credentials, `bun run audit` and a gitleaks scan of
  the whole history.

## Security limits

- The owner session effectively has push access to the repo. Anyone holding that session can
  change code on a branch and, with a promote, in production. So saving code, deploying to test, promote, hotfix and
  rollback, and a restore's POST, also need a Twitch sign-in from the last 10 minutes: an older session gets 403 `fresh_login_required`.
  **Sign in again** at the top of the owner page signs in through Twitch once more (`/auth/login?fresh=1`). A plain sign-in
  doesn't count, because Twitch can pass it through without asking. Sign out on shared machines; **Sign out everywhere** ends the account's sessions on every device.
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
  deploys and production deploys need the owner signed in with Twitch, approved again (**Sign in again**), within the last 10 minutes.

## Unverified

The GitHub REST, Cloudflare Workers versions/deployments and GraphQL analytics request shapes
follow the public docs. They were tested only against local fakes (`tests/dev-api.test.ts`,
`tests/dev-release.test.ts`), not against the live services. Expect to adjust field names on
the first real run.

## Open items

None. `server/worker.ts` awaits `handleDeveloper(...)`, and the optional settings above stay undeclared
by design.
