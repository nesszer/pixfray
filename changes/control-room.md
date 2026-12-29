---
bump: minor
page: Control room
---
The first tab of the mod page is now the Control room. A streamer or mod sees the real stream overlay there and changes it from the same screen, without switching tabs. The Overlay box holds every overlay switch, the fighter size, the banner, and the OBS link. The picture is a muted live preview. It loads only while the tab is open and the browser window is visible, so it holds no connection when hidden.

Each overlay control now has one home on the Control room. The overlay switches were removed from the Rules tab, and the Overlay settings box was removed from Stream setup. Stream setup keeps the first-time steps and points to the Control room for overlay settings.

- `admin/index.html`: the Live tab is labelled Control room, with the overlay picture, Overlay box and moderation buttons at the top.
- `src/admin/control-room.ts`: mounts the muted preview iframe only while the tab is open and visible.
- `src/served/overlay-stage.ts` and `src/served/overlay-fx.ts`: the preview does not play sound.
- `src/admin/rules.ts`: the Overlay group is removed from the Rules tab.

<!-- page -->
- New: The Control room shows the live stream overlay beside the controls that change it.
- New: A muted preview of the overlay, with a Hidden on stream note when Show overlay on stream is off.
- New: The OBS link has a Copy link button on the Control room.
- Changed: Overlay switches, fighter size and banner moved from the Rules tab and Stream setup to the Control room.
- Changed: The Live tab is now labelled Control room. Old links still open it.
