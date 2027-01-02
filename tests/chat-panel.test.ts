// The chat panel (src/chat-panel.ts): it keeps the newest 200 lines and coalesces scroll-to-bottom into one
// animation frame, skipping hidden pages and detached logs. The real pages run it in tests/ui.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { chatPanel } from "../src/chat-panel.ts";

class FakeElement {
  tagName: string;
  className = "";
  textContent = "";
  hidden = false;
  dataset: Record<string, string> = {};
  nodes: (FakeElement | string)[] = [];
  parent: FakeElement | null = null;
  scrollTop = 0;
  scrollHeight = 0;
  isRoot = false;
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
  }
  get children(): FakeElement[] {
    return this.nodes.filter((node): node is FakeElement => typeof node !== "string");
  }
  get childElementCount(): number {
    return this.children.length;
  }
  get firstElementChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  get isConnected(): boolean {
    return connectedToRoot(this);
  }
  append(...kids: (FakeElement | string)[]) {
    for (const kid of kids) {
      if (typeof kid === "string") {
        this.nodes.push(kid);
        continue;
      }
      kid.remove();
      kid.parent = this;
      this.nodes.push(kid);
    }
  }
  replaceChildren(...kids: (FakeElement | string)[]) {
    for (const child of this.children) child.parent = null;
    this.nodes = [];
    this.append(...kids);
  }
  remove() {
    if (!this.parent) return;
    this.parent.nodes = this.parent.nodes.filter((node) => node !== this);
    this.parent = null;
  }
  // The text a reader would see, including the name <b> and the text passed as strings.
  get plainText(): string {
    return this.textContent + this.nodes.map((node) => (typeof node === "string" ? node : node.plainText)).join("");
  }
}

function connectedToRoot(el: FakeElement | null): boolean {
  if (!el) return false;
  return el.isRoot || connectedToRoot(el.parent);
}

const body = Object.assign(new FakeElement(), { isRoot: true });
function makeLog(): FakeElement {
  const log = Object.assign(new FakeElement(), { dataset: { bot: "PixFray" } });
  body.append(log);
  return log;
}
function makeHint(): FakeElement {
  const hint = new FakeElement("p");
  body.append(hint);
  return hint;
}

const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
let rafCalls = 0;
function runFrame() {
  const due = [...frames.values()];
  frames.clear();
  for (const cb of due) cb(16);
}
// as: FakeElement implements the DOM surface chatPanel uses (append, children, scrollTop, scrollHeight, dataset).
const asHtml = (el: FakeElement) => el as unknown as HTMLElement;
const page = {
  hidden: false,
  createElement: (tag: string) => new FakeElement(tag),
};
Object.defineProperty(globalThis, "document", { value: page, configurable: true, writable: true });
Object.defineProperty(globalThis, "requestAnimationFrame", {
  value: (cb: FrameRequestCallback) => {
    rafCalls += 1;
    const id = nextFrame++;
    frames.set(id, cb);
    return id;
  },
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, "cancelAnimationFrame", {
  value: (id: number) => {
    frames.delete(id);
  },
  configurable: true,
  writable: true,
});

test("chat panel keeps the newest 200 lines and drops the oldest", () => {
  const log = makeLog();
  const panel = chatPanel(asHtml(log), asHtml(makeHint()));
  for (let i = 1; i <= 250; i++) {
    if (i % 2) panel.add({ who: "viewer", text: "line " + i, tone: "you" });
    else panel.add({ who: "", text: "line " + i });
  }
  assert.equal(log.childElementCount, 200, "the log holds at most 200 lines");
  const lines = log.children;
  assert.match(lines[0]?.plainText ?? "", /line 51\b/, "the oldest kept line is 51");
  assert.match(lines[199]?.plainText ?? "", /line 250\b/, "the newest line is last");
  assert.equal(lines[0]?.tagName, "P");
  assert.equal(lines[0]?.firstElementChild?.tagName, "B");
});

test("chat panel coalesces scroll-to-bottom and skips hidden, detached and cleared logs", () => {
  const log = makeLog();
  log.scrollHeight = 480;
  const panel = chatPanel(asHtml(log), asHtml(makeHint()));
  rafCalls = 0;

  for (let i = 0; i < 10; i++) panel.add({ who: "you", text: "hello " + i, tone: "you" });
  assert.equal(rafCalls, 1, "a burst of lines asks for one animation frame");
  assert.equal(log.scrollTop, 0, "scrollTop is not written synchronously per line");
  runFrame();
  assert.equal(log.scrollTop, 480, "the frame scrolls to the bottom");

  log.scrollTop = 0;
  page.hidden = true;
  panel.add({ who: "", text: "while hidden" });
  runFrame();
  assert.equal(log.scrollTop, 0, "a hidden page does not scroll");
  page.hidden = false;

  log.scrollTop = 0;
  log.parent = null;
  panel.add({ who: "", text: "while detached" });
  runFrame();
  assert.equal(log.scrollTop, 0, "a detached log does not scroll");
  body.append(log);

  log.scrollTop = 0;
  panel.add({ who: "", text: "then cleared" });
  panel.clear();
  assert.equal(log.childElementCount, 0, "clear empties the log");
  assert.equal(frames.size, 0, "clear cancels the pending scroll frame");
  runFrame();
  assert.equal(log.scrollTop, 0, "the cancelled frame never scrolls");
});

test("chat panel bot lines use the log's data-bot name", () => {
  const log = makeLog();
  const panel = chatPanel(asHtml(log), asHtml(makeHint()));
  // as: panel.bot returns the FakeElement the fake document created.
  const p = panel.bot("Challenge me.") as unknown as FakeElement;
  assert.match(p.plainText, /^PixFray: Challenge me\.$/, "the bot line names the bot before the text");
});
