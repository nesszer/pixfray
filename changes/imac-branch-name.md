---
bump: patch
---
`scripts/imac-test.sh` refuses a branch name with characters other than letters, digits, `.`, `_`, `/` and `-`. The name goes to the iMac's shell, where one like `x$(command)` ran as a command.

- `scripts/imac-test.sh`: checks the name before it makes or sends anything.
- `tests/imac-test-branch.test.ts`: hostile names send nothing; ordinary names still go through.
