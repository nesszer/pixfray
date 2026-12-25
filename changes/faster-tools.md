---
bump: patch
---
Two command line tools answer faster. Output and exit codes are the same.

- `scripts/ops.ts`: Playwright loads only when `postdeploy` opens the browser, so help takes 57 ms, down from 359 ms.
- `scripts/devtools.ts`: `clean` removes the four viewer sprites together, then the bots together: 272 ms, down from 588 ms, against a local fake site that answers in 50 ms.
- `tests/tool-speed.test.ts`: runs both tools against fakes and checks what they load, send and print.

Measured on the box, median of 8 runs.
