import type { ResolveHookSync } from "node:module";

export const resolve: ResolveHookSync = (specifier, context, nextResolve) => {
  if (specifier === "cloudflare:workers") {
    return {
      url:
        "data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }" +
        " export class WorkflowEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }",
      shortCircuit: true,
    };
  }
  return nextResolve(specifier, context);
};
