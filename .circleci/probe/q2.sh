#!/bin/bash
# Q2: unit tests (bun run test:unit:run) per variant, interleaved. Usage: q2.sh <rounds> <variant>...
source .circleci/probe/lib.sh
ROUNDS=$1; shift
declare -A FILES=(
  [main]=""
  [pr180]="$PR180_FILES"
  [part1-hooks]="tests/register.ts tests/cloudflare-test-loader.ts"
  [part2-agent-rules]="tests/agent-rules.test.ts scripts/agent-rules.baseline.json"
  [part3-channel-split]="tests/channel.test.ts tests/channel-bot.test.ts tests/channel-chat.test.ts tests/channel-loot.test.ts tests/channel-room.ts tests/channel-shop.test.ts"
)
VARIANTS=("$@")
for r in $(seq "$ROUNDS"); do
  order=("${VARIANTS[@]}")
  if (( r % 2 == 0 )); then order=(); for ((i=${#VARIANTS[@]}-1; i>=0; i--)); do order+=("${VARIANTS[i]}"); done; fi
  for v in "${order[@]}"; do
    set_variant ${FILES[$v]}
    timed "$v r$r" bun run test:unit:run
  done
done
set_variant
git status --short | head -3
