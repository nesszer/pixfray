#!/bin/bash
# Probe helpers, sourced by the q*.sh scripts. Each measured command prints one RUN line.
set +e
export PATH="$HOME/bin:$PATH"
export TIMEFORMAT="%R %U %S"
cd "$(git rev-parse --show-toplevel)"
PR180_REF=origin/test/faster-unit-tests
PR180_FILES="changes/faster-unit-tests.md scripts/agent-rules.baseline.json tests/agent-rules.test.ts tests/channel-bot.test.ts tests/channel-chat.test.ts tests/channel-loot.test.ts tests/channel-room.ts tests/channel-shop.test.ts tests/channel.test.ts tests/cloudflare-test-loader.ts tests/register.ts"
LOG=/tmp/probe.log
git fetch -q --no-tags origin +refs/heads/test/faster-unit-tests:refs/remotes/origin/test/faster-unit-tests

# set_variant [paths...]: test files back to main, then the given paths copied from the #180 head
set_variant() {
  git reset -q HEAD -- tests scripts changes
  git checkout -q HEAD -- tests scripts changes
  git clean -fdq tests scripts changes
  if [ $# -gt 0 ]; then git checkout -q "$PR180_REF" -- "$@"; fi
}

# timed <label> <cmd...>: output goes to $LOG; prints wall, CPU (user+sys, children included), exit code, test counts
timed() {
  local label=$1; shift
  local tm rc wall user sys counts
  tm=$( { time "$@" > "$LOG" 2>&1; } 2>&1 ); rc=$?
  read -r wall user sys <<< "$tm"
  counts=$(grep -E '^# (pass|fail) |^ℹ (pass|fail) ' "$LOG" | tr '\n' ' ')
  awk -v l="$label" -v w="$wall" -v u="$user" -v s="$sys" -v rc="$rc" -v c="$counts" \
    'BEGIN { printf "RUN %s wall=%.2f cpu=%.2f exit=%d %s\n", l, w, u + s, rc, c }'
  if [ "$rc" != 0 ]; then grep -E '^not ok|✖' "$LOG" | head -5; fi
}
