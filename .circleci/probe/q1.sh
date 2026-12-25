#!/bin/bash
# Q1: startup floor per process, compile cache, registerHooks vs register, and isolation flag (Node from the CI image)
source .circleci/probe/lib.sh
node -v
mkdir -p /tmp/q1 && printf 'export {};\n' > /tmp/q1/empty.ts && : > /tmp/q1/empty.js
TF=$(ls -S tests/*.test.ts | tail -1)
echo "files: $(ls tests/*.test.ts | wc -l), smallest: $TF ($(wc -c < "$TF") bytes)"
rep() { local label=$1; shift; for i in 1 2 3 4 5; do timed "$label" "$@"; done; }
rep node-start node -e 0
rep js-file node /tmp/q1/empty.js
rep ts-file-strip node /tmp/q1/empty.ts
rep runner-import node --input-type=module -e "await import('node:test')"
rep import-register-main node --import ./tests/register.ts -e 0
rep import-server-channel node --input-type=module --import ./tests/register.ts -e "await import('./server/channel.ts')"
rep one-small-file node --import ./tests/register.ts --test "$TF"
# registerHooks + compile cache from the #180 head
set_variant tests/register.ts tests/cloudflare-test-loader.ts
rep import-register-180 node --import ./tests/register.ts -e 0
rm -rf node_modules/.cache/node-compile-cache
timed one-small-file-180-cold-cache node --import ./tests/register.ts --test "$TF"
timed one-small-file-180-warm-cache node --import ./tests/register.ts --test "$TF"
timed one-small-file-180-warm-cache node --import ./tests/register.ts --test "$TF"
rm -rf node_modules/.cache/node-compile-cache
timed suite-180-cold-cache bun run test:unit:run
timed suite-180-warm-cache bun run test:unit:run
set_variant
rm -rf node_modules/.cache/node-compile-cache
timed suite-main-cold-cache bun run test:unit:run
timed suite-main-warm-cache bun run test:unit:run
# process-count floor: one process for the whole suite instead of one per file
node --test --help | grep -i isolation || echo "no isolation flag in this Node"
timed suite-isolation-default node --import ./tests/register.ts --test "tests/*.test.ts"
timed suite-isolation-none node --import ./tests/register.ts --test --test-isolation=none "tests/*.test.ts"
timed suite-isolation-default node --import ./tests/register.ts --test "tests/*.test.ts"
timed suite-isolation-none node --import ./tests/register.ts --test --test-isolation=none "tests/*.test.ts"
