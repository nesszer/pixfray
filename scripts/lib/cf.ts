import path from "node:path";
import { spawn } from "node:child_process";

/** The environment for `bunx cf` calls. NODE_COMPILE_CACHE points Node at a compile cache under node_modules, so
 *  each `bunx cf` start reuses compiled code (staging `rollout status`, 1 live version: median 4.6 s without, 3.7 s
 *  with). Telemetry and colour settings are left as they are. */
export function cfEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const cache = path.resolve(import.meta.dirname, "../../node_modules/.cache/node-compile-cache");
  return { ...env, NODE_COMPILE_CACHE: env["NODE_COMPILE_CACHE"] || cache };
}

export type RunResult = { status: number | null; stdout: string; stderr: string };

/** Runs a command without blocking the event loop; stdin is closed. A spawn error or a signal gives status null. */
export function runAsync(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => (stdout += d));
    child.stderr.on("data", (d: string) => (stderr += d));
    child.on("error", (e) => resolve({ status: null, stdout, stderr: stderr + String(e) }));
    // a signal ends the process with no exit code: that is a failure (status null), never 0
    child.on("close", (code, signal) => {
      if (!signal) return resolve({ status: code, stdout, stderr });
      const gap = stderr === "" || stderr.endsWith("\n") ? "" : "\n";
      resolve({ status: null, stdout, stderr: `${stderr}${gap}ended by signal ${signal}\n` });
    });
  });
}
