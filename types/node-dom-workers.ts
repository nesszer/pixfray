// Stand-in for the `cloudflare:workers` module for the tsconfig.node-dom.json program only (see its `paths` and
// types/node-dom-server.ts): the one export the server modules named by the shared test helper use.
export class DurableObject<Env = unknown, Reloadable = unknown> {
  ctx: DurableObjectState<Env>;
  env: Env;
  declare readonly reloadable?: Reloadable;
  constructor(ctx: DurableObjectState<Env>, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}
