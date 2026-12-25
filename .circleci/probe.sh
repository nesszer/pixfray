#!/bin/bash
# throwaway: where the check job's time goes
set -u
cs() { cat /sys/fs/cgroup/cpu.stat 2>/dev/null || cat /sys/fs/cgroup/cpu/cpu.stat /sys/fs/cgroup/cpuacct/cpuacct.usage; }
t() { local n="$1"; shift; local s=$(date +%s.%N); cs > /tmp/a; "$@" > /tmp/out.txt 2>&1; local c=$?; cs > /tmp/b
  local e=$(date +%s.%N); echo "T $n wall=$(echo "$e-$s"|bc) exit=$c $(paste /tmp/a /tmp/b | awk '/usage_usec|throttled_usec|nr_throttled/{printf "%s=%s ",$1,$4-$2}')"; }
echo "nproc=$(nproc) avail=$(node -p 'os.availableParallelism()') cpus=$(node -p 'os.cpus().length') bun=$(bun -e 'console.log(navigator.hardwareConcurrency)')"
cat /sys/fs/cgroup/cpu.max 2>/dev/null; cat /sys/fs/cgroup/cpu/cpu.cfs_quota_us 2>/dev/null; grep -m1 'model name' /proc/cpuinfo; uname -r; df -h . /tmp | cat
case "${PART:-steps}" in
steps)
t node_start node -e 0
t node_start_ts node --import ./tests/register.ts -e 0
t doctor node scripts/doctor.ts
t format bun run format:check
t lint bun run lint
for p in worker web node node-dom node-all; do t types-$p bun check --no-script -p tsconfig.$p.json; done
t strict-check bun scripts/strict-check.ts
t agent-rules node scripts/agent-rules.ts
t unit bun run test:unit:run; grep -E '^ℹ (tests|pass|fail|duration)' /tmp/out.txt | tr '\n' ' '; echo
t unit-again bun run test:unit:run
t build bunx cf build
t build-again bunx cf build
t audit bun run audit
t gitleaks gitleaks git --config .gitleaks.toml --redact --no-banner . ;;
conc) for c in 1 2 4 6 8 16; do t unit-c$c node --import ./tests/register.ts --test --test-concurrency=$c "tests/*.test.ts"; done ;;
files) for f in tests/*.test.ts; do t "file:$f" node --import ./tests/register.ts --test "$f"; done ;;
esac
true
