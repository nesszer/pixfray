---
bump: patch
---
Cuts three tests that repeated another test, and stops five slow tests from sitting through real waits or repeated runs. Little was left after the last two trims.

Measured on a box, before and after:

- Tests: 1037 before, 1034 after. All passed in five runs each, so no flaky test was seen.
- Unit time, median of five runs: 8.49 s before, 8.09 s after.
- `bun run check:box`, two runs each: 22.7 and 23.5 s before, 31.6 and 21.2 s after. The box's own start time varies more than the change saves.

Deleted, each with the break that shows another test catches it:

- `tests/overlay-motion.test.ts` "the same input gives the same pose". With `Math.random() * 0.01` added to the strike's `scaleY`, "a started hit or strike is the same pose with or without walk frames" fails. With it added to every pose, seven tests fail.
- `tests/idle-pictures.test.ts` "every built-in character has an idle picture". With `idle/adventurer.png` missing, "each idle picture is the idle still's pixels from its sheet" fails. The catalog length check moved into that test, and it fails when a character's url points elsewhere.
- `tests/offline-timers.test.ts` "offline: a 24-hour offline stretch wakes the room about once an hour". Its limit of 28 wakes moved into "offline: wakes and row writes stay near a control room with the timers off", which ran the same day. With `CHAT_CHECK_MS` at 30 minutes, that test and "a parked room keeps its parked timers over a restart and starts them when the stream is live" fail.

Faster, with the same checks:

- `tests/offline-timers.test.ts` failing live lookup: 3.40 s to 0.05 s. The retry wait is skipped, because the room runs on the mock clock.
- `tests/channel-loot.test.ts` lines a second apart: 1.13 s to 0.04 s. It checks that the room asks for a wait of at least a second and sends nothing until that wait ends. It fails when `LOOT_LINE_GAP_MS` is 100, and when the room does not await the wait.
- `tests/sentry.test.ts` after Twitch fails: 1.01 s to 0.24 s, with `shortWaits()` as in the other room tests.
- `tests/arena-state-once.test.ts` close and reopen: 0.82 s to under 0.01 s, on a mock clock.
- `tests/crowd.test.ts` quiet stage: 1.00 s to under 0.01 s. It reuses the runs the test before it already made.

Left as it is, on purpose: the picture decoding tests, which are real work, and the shortened retry waits in `tests/channel-bot.test.ts` and `tests/channel-chat.test.ts`, which keep the order in which timers fire.
