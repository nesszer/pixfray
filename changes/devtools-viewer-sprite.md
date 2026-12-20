---
bump: patch
---
The test site can give a devtools bot a real approved viewer sprite, so visual tests cover the viewer sprite path now
that the dev token can't upload or approve one on `/api/sprite` and `/api/sprites`.

- `server/worker.ts`: `POST /api/devtools/:channel/sprite` `{login, label, image}` and `DELETE` `{login}`, dev token
  only, for `testbot_a` to `testbot_d` only.
- `server/sprites.ts`: `seedDevSprite` checks the PNG as a viewer's send (`validateSprite`) and approves it with
  `reviewSprite`; `removeDevSprites` removes a bot's sprites as a mod's remove does.
- `server/room-routes.ts`: the room's `/dev-sprite` routes, which exist only with `DEV_TOOLS_TOKEN`.
- `scripts/devtools.ts`: `sprite <bot> <file.png> [label]`, `sprite <bot> remove`; `clean` removes the bots' sprites.
- `tests/channel.test.ts`, `tests/worker.test.ts`: a valid seed, bad PNGs and non-bots refused, refused without the
  token and off the test site, removal.
- `docs/DEVTOOLS.md`, `docs/CONTRACTS.md`: the route and the command.
