// The pure parts of scripts/shots-box.ts: the arguments, the list of pictures, one protocol line, the verdict and the
// remote command. No process or file access here.
import { parseArgs } from "node:util";
import { BOX_PRELUDE, STARTED } from "./check-box.ts";
import { DEV_VARS_LINE } from "./test-box.ts";

export const AS_NAMES = ["owner", "alice", "bob", "carol"] as const;
export type AsName = (typeof AS_NAMES)[number];
export type Options = { pages: string[]; widths: number[]; jobs: number; as: AsName | null; out: string | null };
export type Shot = { page: string; width: number; file: string };
export type Bad = { page: string; width: number; reason: string };
export type Line =
  | { kind: "shot"; page: string; width: number; sha256: string; base64: string }
  | { kind: "bad"; page: string; width: number; reason: string }
  | { kind: "time"; seconds: number; jobs: number };

export const DEFAULT_WIDTHS = [390, 1280, 1440];
const MAX_JOBS = 8;
const MAX_PICTURES = 60;
const MIN_WIDTH = 320;
const MAX_WIDTH = 2560;
// A path only: starts with one slash, no scheme, no //host, no quotes, no $ or backslash.
const PAGE_RE = /^\/(?!\/)[A-Za-z0-9/?&=._~%+,:@#-]*$/;

// a box has no GPU, so 3D frames are drawn on the CPU; at most 4 a second leaves room for the other pages, and
// __shotHold stops them while the picture is taken.
export const FRAME_SCRIPT =
  "(() => { const raf = window.requestAnimationFrame.bind(window), caf = window.cancelAnimationFrame.bind(window), wait = new Map(); let n = 0, next = 0; " +
  "window.requestAnimationFrame = (cb) => { const id = ++n; if (window.__shotHold) return id; const go = () => wait.set(id, { raf: raf((ts) => { wait.delete(id); if (window.__shotHold) return; next = performance.now() + 250; cb(ts); }) }); " +
  "const left = next - performance.now(); if (left <= 0) go(); else wait.set(id, { t: setTimeout(go, left) }); return id; }; " +
  "window.cancelAnimationFrame = (id) => { const w = wait.get(id); if (!w) return; wait.delete(id); if (w.t) clearTimeout(w.t); if (w.raf) caf(w.raf); }; })()";

function parseWidths(text: string): number[] {
  return text.split(",").map((w) => {
    const n = Number(w);
    if (!/^\d+$/.test(w) || n < MIN_WIDTH || n > MAX_WIDTH)
      throw new Error("bad width: " + w + " (" + MIN_WIDTH + " to " + MAX_WIDTH + ")");
    return n;
  });
}

function parseJobs(text: string): number {
  const n = Number(text);
  if (!/^\d+$/.test(text) || n < 1 || n > MAX_JOBS)
    throw new Error("--jobs must be 1 to " + MAX_JOBS + ", got " + text);
  return n;
}

function parsePage(text: string): string {
  if (!PAGE_RE.test(text)) throw new Error("a page is a path that starts with one /, got: " + text);
  return text;
}

function parseAs(text: string): AsName {
  // the cast is safe: the name is checked against AS_NAMES on the line above
  const known = AS_NAMES.find((name) => name === text);
  if (known === undefined) throw new Error("--as must be one of " + AS_NAMES.join(", "));
  return known;
}

function unique<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}

// Reads the command line. Throws on anything it does not accept.
export function readArgs(argv: string[]): Options {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      widths: { type: "string" },
      jobs: { type: "string" },
      as: { type: "string" },
      out: { type: "string" },
    },
  });
  if (positionals.length === 0) throw new Error("give at least one page, for example /");
  const pages = unique(positionals.map(parsePage));
  const widths = values.widths === undefined ? DEFAULT_WIDTHS : unique(parseWidths(values.widths));
  if (pages.length * widths.length > MAX_PICTURES)
    throw new Error("too many pictures: " + pages.length * widths.length + " (at most " + MAX_PICTURES + ")");
  const jobs = values.jobs === undefined ? MAX_JOBS : parseJobs(values.jobs);
  const as = values.as === undefined ? null : parseAs(values.as);
  return { pages, widths, jobs, as, out: values.out ?? null };
}

function slug(page: string): string {
  if (page === "/") return "home";
  return (
    page
      .slice(1)
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "page"
  );
}

// Every page at every width, in order. The number in front is the page's place in the list, so /a-b and /a/b differ.
export function shotList(o: Options): Shot[] {
  const list: Shot[] = [];
  o.pages.forEach((page, i) => {
    for (const width of o.widths) list.push({ page, width, file: i + 1 + "-" + slug(page) + "-" + width + ".png" });
  });
  return list;
}

// One line of the box's output. Anything else is null.
export function readLine(raw: string): Line | null {
  const line = raw.replace(/\r$/, "");
  const shot = /^SHOT (\S+) (\d+) ([0-9a-f]{64}) ([A-Za-z0-9+/]+={0,2})$/.exec(line);
  if (shot)
    return { kind: "shot", page: shot[1] ?? "", width: Number(shot[2]), sha256: shot[3] ?? "", base64: shot[4] ?? "" };
  const bad = /^BAD (\S+) (\d+) (.+)$/.exec(line);
  if (bad) return { kind: "bad", page: bad[1] ?? "", width: Number(bad[2]), reason: bad[3] ?? "" };
  const time = /^TIME (\d+(?:\.\d+)?) (\d+)$/.exec(line);
  if (time) return { kind: "time", seconds: Number(time[1]), jobs: Number(time[2]) };
  return null;
}

function fail(page: string, width: number, reason: string): string {
  return "FAIL " + page + " at " + width + ": " + reason;
}

// The lines to print and the exit code. Any failure gives 1; a box that never started says NO BOX.
export function verdict(input: {
  started: boolean;
  status: number | null;
  shots: Shot[];
  saved: Set<string>;
  bad: Bad[];
}): { lines: string[]; code: number } {
  if (!input.started) {
    return { lines: ["NO BOX: the box or its setup did not start, so no picture was taken"], code: 1 };
  }
  const lines: string[] = [];
  for (const b of input.bad) lines.push(fail(b.page, b.width, b.reason));
  for (const s of input.shots) {
    const reported = input.bad.some((b) => b.page === s.page && b.width === s.width);
    if (!input.saved.has(s.file) && !reported) lines.push(fail(s.page, s.width, "no picture came back"));
  }
  if (input.status !== 0)
    lines.push("FAIL the box exited with " + (input.status ?? "no status") + ": see its output above");
  return { lines, code: lines.length === 0 ? 0 : 1 };
}

// Quotes a value for the shell. Pages and logins are checked first, so single quotes are enough.
function quote(text: string): string {
  return "'" + text + "'";
}

// Brings up loopback only in a new network namespace, then runs the rest of the arguments.
export const NO_NET_PY =
  'import fcntl,os,socket,struct,sys;s=socket.socket();fcntl.ioctl(s,0x8914,struct.pack("16sH14x",b"lo",0x41));s.close();os.execvp(sys.argv[1],sys.argv[1:])';

// The whole remote command: the box setup, the throwaway .dev.vars, the start line, then the pictures with no network.
export function remoteCommand(o: Options): string {
  const args = ["--on-box", ...o.pages.map(quote), "--widths", o.widths.join(","), "--jobs", String(o.jobs)];
  if (o.as !== null) args.push("--as", o.as);
  const pictures =
    "unshare -n --map-current-user --keep-caps python3 -c '" +
    NO_NET_PY +
    "' timeout -k 10 480 node scripts/shots-box.ts " +
    args.join(" ");
  return [...BOX_PRELUDE, DEV_VARS_LINE, "echo " + STARTED, pictures].join("\n");
}
