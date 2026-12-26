---
bump: patch
---
`bun run shots:box <path>...` takes full-page PNG screenshots of the local site on one cloud box, up to 8 at a time, with the network cut off on the box. The PNG files come back to a folder outside the repo, and the command prints their absolute paths. A failure exits non-zero and names the page and width. A box that cannot start prints `NO BOX`. Pictures use reduced motion and fresh seeded data.

- `scripts/shots-box.ts`: the command, the box side (`--on-box`) and the local checks of each picture.
- `scripts/lib/shots-box.ts`: argument parsing, the picture list, the box output protocol, the verdict and the remote command.
- `tests/shots-box.test.ts`: unit tests for the pure parts and fake-box runs.
- `package.json`: the `shots:box` script.
- `docs/DEVELOPMENT.md`: the command, for agents to use instead of local screenshots.
