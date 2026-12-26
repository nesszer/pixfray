#!/usr/bin/env bash
# Tests the current branch on the iMac (see docs/DEVELOPMENT.md). Run from the Razer, in Git Bash, in the repo.
# It bundles the branch's commits, copies the bundle to ~/ness on the iMac, fetches it into the iMac repo as
# refs/remotes/razer/<branch> and detaches HEAD there. Then it runs `bun run check` and
# `HEADLESS=1 MINI_PORT=8795 bun run test:all`. Only committed work is tested. Nothing is merged, stashed,
# reset or cleaned: a dirty iMac working tree stops the run. Everything on the iMac stays under ~/ness.
# Log: ~/ness/imac-test-<branch>.log on the iMac. Exit status: 0 pass, otherwise the failing step's status.
set -u

HOST=imac
branch=$(git rev-parse --abbrev-ref HEAD) || exit 2
if [ -z "$branch" ] || [ "$branch" = "HEAD" ]; then
  echo "imac-test: check out a branch first (a detached HEAD has no name to test under)." >&2
  exit 2
fi
# The name goes through the iMac's shell (ssh joins its arguments into one command line), so only plain characters pass.
if [[ "$branch" == -* ]] || LC_ALL=C grep -q '[^A-Za-z0-9._/-]' <<<"$branch"; then
  echo "imac-test: use only letters, digits, '.', '_', '/' and '-' in a branch name; rename the branch and rerun." >&2
  exit 2
fi
safe=${branch//\//-}
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "imac-test: note: uncommitted changes on this machine are not in the bundle; only commits on $branch are tested." >&2
fi

tmp_dir="${TMPDIR:-/tmp}/imac-test"
mkdir -p "$tmp_dir" || exit 2
bundle="$tmp_dir/$safe.bundle"
git bundle create "$bundle" "refs/heads/$branch" || { echo "imac-test: git bundle failed for $branch." >&2; exit 2; }

ssh "$HOST" 'mkdir -p ~/ness' || { echo "imac-test: cannot reach $HOST over ssh." >&2; exit 255; }
scp "$bundle" "$HOST:ness/imac-test-$safe.bundle" || { echo "imac-test: scp to $HOST failed." >&2; exit 255; }

# The remote part reads its script from stdin, so every command it runs gets </dev/null.
ssh "$HOST" bash -s -- "$safe" "$branch" <<'REMOTE'
set -u
safe="$1"
branch="$2"
export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"
repo="$HOME/ness/pixfray/repo"
log="$HOME/ness/imac-test-$safe.log"
cd "$repo" || { echo "imac-test: $repo is missing on the iMac." >&2; exit 3; }
if [ -n "$(git status --porcelain)" ]; then
  echo "imac-test: the iMac working tree in $repo is dirty, so nothing was changed. This script never stashes, resets or cleans it;" >&2
  echo "imac-test: tidy it by hand (git status --short shows what) and rerun." >&2
  git status --short | head -n 20 >&2
  exit 4
fi
if ! git fetch --no-tags "$HOME/ness/imac-test-$safe.bundle" "+refs/heads/$branch:refs/remotes/razer/$branch" </dev/null; then
  echo "imac-test: fetching the bundle failed." >&2
  exit 5
fi
if ! git checkout --detach "refs/remotes/razer/$branch" </dev/null; then
  echo "imac-test: could not detach HEAD at refs/remotes/razer/$branch." >&2
  exit 5
fi
commit=$(git rev-parse --short HEAD)
{
  echo "== $(date '+%Y-%m-%d %H:%M:%S') $branch at $commit in $repo"
  (
    set -e
    echo "== bun run check"
    bun run check </dev/null
    echo "== HEADLESS=1 MINI_PORT=8795 bun run test:all"
    HEADLESS=1 MINI_PORT=8795 bun run test:all </dev/null
  )
} > "$log" 2>&1
rc=$?
tail -n 60 "$log"
if [ "$rc" -eq 0 ]; then
  echo "imac-test: PASS $branch at $commit (log: $log)"
else
  echo "imac-test: FAIL $branch at $commit, exit $rc (log: $log)"
fi
exit "$rc"
REMOTE
status=$?
echo "imac-test: finished with exit $status"
exit "$status"
