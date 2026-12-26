---
bump: patch
page: Steadier overlay
---
An OBS overlay whose scene is hidden no longer drops and reopens its connection every couple of minutes. After five minutes hidden, Chromium holds a page's timers back, some of them to once a minute, so the 20 s ping went out too late and the 45 s watchdog replaced a healthy socket. In a hidden Chrome page the old client reconnected 5 times in 20 minutes, the new one never.

- `src/served/arena-client.ts`: after 35 s of silence the watchdog sends its own ping, and replaces the socket only when nothing arrives in the next 10 s. A dead connection on a visible overlay is still replaced after 45 s; on a hidden one it can take up to about three minutes.

<!-- page -->
- Fixed: The overlay stays connected while its OBS scene is hidden, instead of reconnecting every couple of minutes.
