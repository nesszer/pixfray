#!/bin/bash
# Q3: node --test concurrency 3..6, 3 interleaved rounds, on the main tree
source .circleci/probe/lib.sh
node -p 'require("os").availableParallelism()'
nproc
for r in 1 2 3; do
  if (( r % 2 )); then list="3 4 5 6"; else list="6 5 4 3"; fi
  for c in $list; do
    timed "c$c r$r" node --import ./tests/register.ts --test --test-concurrency="$c" --test-reporter=tap "tests/*.test.ts"
  done
done
