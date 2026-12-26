---
bump: patch
page: Steadier overlay
---
An OBS overlay whose scene is hidden no longer drops and reopens its connection every couple of minutes. After five minutes hidden, Chromium runs a page's timers only once a minute, so the ping and the 45 s watchdog came due together and the watchdog replaced a healthy socket before the room could answer.

- `src/served/arena-client.ts`: after 35 s of silence the watchdog sends its own ping, and replaces the socket only when nothing arrives in the next 10 s. A dead connection on a visible overlay is still replaced after 45 s; on a hidden one it takes two or three minutes.

<!-- page -->
- Fixed: The overlay stays connected while its OBS scene is hidden, instead of reconnecting every couple of minutes.
