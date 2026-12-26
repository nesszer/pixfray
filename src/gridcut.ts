// The cheapest cut of a picture's pixels into subject and background, for src/autosprite.ts: a max flow that keeps its
// search trees between pushes (Boykov and Kolmogorov, 2004) on typed arrays with a link from each pixel to its 4
// neighbors, so there are no edge lists to build or walk. It gives the smallest source side, which is the same for
// every max flow.

const EPS = 1e-9; // a link with less room than this is full
// which tree a pixel is in
const FREE = 0,
  SOURCE = 1,
  SINK = 2;
// a pixel's parent in its tree is a direction (0 right, 1 left, 2 down, 3 up; d ^ 1 is the way back) or one of these
const ROOT = 4,
  ORPHAN = 5;

/** Pixels are numbered i = y * w + x outside this class and stored with an empty column and rows around them. */
export class GridCut {
  w: number;
  h: number;
  step: Int32Array; // from a pixel to its neighbor in each direction
  room: Float64Array; // what can still flow from pixel p in direction d, at p * 4 + d
  pull: Float64Array; // what can still flow from the source into p (above 0) or from p into the sink (below 0)
  asked: Float64Array; // the pulls of the last solve()
  tree: Uint8Array;
  parent: Uint8Array;
  depth: Int32Array; // steps to the terminal, right as of the push numbered in stamp
  stamp: Int32Array;
  pushes = 0;
  // pixels whose neighbors need a look, in a ring
  queue: Int32Array;
  queued: Uint8Array;
  first = 0;
  waiting = 0;
  orphans: number[] = [];
  constructor(w: number, h: number) {
    const size = (w + 1) * (h + 2) + 1;
    this.w = w;
    this.h = h;
    this.step = Int32Array.of(1, -1, w + 1, -w - 1);
    this.room = new Float64Array(size * 4);
    this.pull = new Float64Array(size);
    this.asked = new Float64Array(size);
    this.tree = new Uint8Array(size);
    this.parent = new Uint8Array(size);
    this.depth = new Int32Array(size);
    this.stamp = new Int32Array(size);
    this.queue = new Int32Array(size);
    this.queued = new Uint8Array(size);
  }
  /** Where pixel i is stored. */
  slot(i: number) {
    return i + Math.floor(i / this.w) + this.w + 2;
  }
  /** Joins pixel i to its right (d = 0) or lower (d = 2) neighbor: v is the cost of cutting between them. */
  link(i: number, d: 0 | 2, v: number) {
    const p = this.slot(i);
    this.room[p * 4 + d] = v;
    this.room[(p + (this.step[d] ?? 0)) * 4 + d + 1] = v;
  }
  /**
   * Cuts with the pulls given (above 0 toward the subject, below 0 toward the background), writes 1 for each subject
   * pixel into side, and says whether side changed. A later call starts from the flow of the one before.
   */
  solve(pulls: Float64Array, side: Uint8Array) {
    const { pull, asked, tree, parent, depth } = this;
    tree.fill(FREE);
    this.stamp.fill(0);
    this.pushes = 0;
    for (let i = 0; i < pulls.length; i++) {
      const p = this.slot(i),
        want = pulls[i] ?? 0,
        left = (pull[p] ?? 0) + want - (asked[p] ?? 0);
      asked[p] = want;
      pull[p] = left;
      if (Math.abs(left) <= EPS) continue;
      tree[p] = left > 0 ? SOURCE : SINK;
      parent[p] = ROOT;
      depth[p] = 1;
      this.wake(p);
    }
    for (let p = this.next(); p >= 0;) {
      const at = this.grow(p);
      if (at >= 0) {
        this.push(at);
        this.adopt();
      }
      if (at < 0 || tree[p] === FREE) p = this.next();
    }
    let changed = false;
    for (let i = 0; i < side.length; i++) {
      const v = tree[this.slot(i)] === SOURCE ? 1 : 0;
      if (side[i] !== v) changed = true;
      side[i] = v;
    }
    return changed;
  }
  wake(p: number) {
    if (this.queued[p]) return;
    this.queued[p] = 1;
    this.queue[(this.first + this.waiting++) % this.queue.length] = p;
  }
  // The next pixel in a tree whose neighbors need a look, or -1.
  next() {
    while (this.waiting) {
      const p = this.queue[this.first] ?? 0;
      this.first = (this.first + 1) % this.queue.length;
      this.waiting--;
      this.queued[p] = 0;
      if (this.tree[p] !== FREE) return p;
    }
    return -1;
  }
  // Adds p's free neighbors to its tree. Returns the link where p's tree meets the other one, from the source's side,
  // or -1.
  grow(p: number) {
    const { step, room, tree, parent, depth, stamp } = this,
      mine = tree[p] ?? 0,
      from = (depth[p] ?? 0) + 1,
      when = stamp[p] ?? 0;
    for (let d = 0; d < 4; d++) {
      const q = p + (step[d] ?? 0),
        out = p * 4 + d,
        back = q * 4 + (d ^ 1);
      if (!((room[mine === SOURCE ? out : back] ?? 0) > EPS)) continue;
      const its = tree[q];
      if (its === FREE) {
        tree[q] = mine;
        this.wake(q);
      } else if (its !== mine) return mine === SOURCE ? out : back;
      else if ((stamp[q] ?? 0) > when || (depth[q] ?? 0) <= from) continue;
      parent[q] = d ^ 1; // new in the tree, or a shorter way to the terminal
      depth[q] = from;
      stamp[q] = when;
    }
    return -1;
  }
  // The most that fits between p and its terminal, up to `most`. Flow runs down a source tree and up a sink tree.
  fits(p: number, down: boolean, most: number) {
    const { step, room, parent } = this;
    for (let d = parent[p] ?? 0; d < ROOT; d = parent[p] ?? 0) {
      const q = p + (step[d] ?? 0);
      most = Math.min(most, room[down ? q * 4 + (d ^ 1) : p * 4 + d] ?? 0);
      p = q;
    }
    return Math.min(most, Math.abs(this.pull[p] ?? 0));
  }
  // Sends v between p and its terminal. A pixel whose link to its parent fills up is an orphan.
  send(p: number, down: boolean, v: number) {
    const { step, room, parent, pull } = this;
    for (let d = parent[p] ?? 0; d < ROOT; d = parent[p] ?? 0) {
      const q = p + (step[d] ?? 0),
        up = p * 4 + d,
        back = q * 4 + (d ^ 1),
        used = down ? back : up,
        freed = down ? up : back,
        left = (room[used] ?? 0) - v;
      room[used] = left;
      room[freed] = (room[freed] ?? 0) + v;
      if (left <= EPS) this.orphan(p);
      p = q;
    }
    const left = (pull[p] ?? 0) + (down ? -v : v);
    pull[p] = left;
    if (Math.abs(left) <= EPS) this.orphan(p);
  }
  orphan(p: number) {
    this.parent[p] = ORPHAN;
    this.orphans.push(p);
  }
  // Sends as much as fits along the path through link `at`.
  push(at: number) {
    const { room } = this,
      s = at >> 2,
      t = s + (this.step[at & 3] ?? 0),
      back = t * 4 + ((at & 3) ^ 1),
      v = this.fits(t, false, this.fits(s, true, room[at] ?? 0));
    this.pushes++;
    room[at] = (room[at] ?? 0) - v;
    room[back] = (room[back] ?? 0) + v;
    this.send(s, true, v);
    this.send(t, false, v);
  }
  // Steps from q to its terminal, or Infinity when an orphan is on the way. Notes the answer on the pixels passed.
  steps(q: number) {
    const { step, parent, depth, stamp, pushes } = this;
    let p = q,
      n = 0;
    for (; stamp[p] !== pushes; n++) {
      const d = parent[p] ?? 0;
      if (d === ORPHAN) return Infinity;
      if (d === ROOT) {
        stamp[p] = pushes;
        depth[p] = 1;
        break;
      }
      p += step[d] ?? 0;
    }
    n += depth[p] ?? 0;
    for (let m = n; stamp[q] !== pushes; q += step[parent[q] ?? 0] ?? 0) {
      stamp[q] = pushes;
      depth[q] = m--;
    }
    return n;
  }
  // Gives each orphan a new parent in its tree, the one nearest the terminal, or frees it and orphans its children.
  adopt() {
    const { step, room, tree, parent, depth, stamp, orphans } = this;
    for (let i = 0; i < orphans.length; i++) {
      const p = orphans[i] ?? 0,
        mine = tree[p];
      let best = -1,
        least = Infinity;
      for (let d = 0; d < 4; d++) {
        const q = p + (step[d] ?? 0);
        if (tree[q] !== mine || !((room[mine === SOURCE ? q * 4 + (d ^ 1) : p * 4 + d] ?? 0) > EPS)) continue;
        const n = this.steps(q);
        if (n < least) {
          least = n;
          best = d;
        }
      }
      if (best >= 0) {
        parent[p] = best;
        depth[p] = least + 1;
        stamp[p] = this.pushes;
        continue;
      }
      tree[p] = FREE;
      for (let d = 0; d < 4; d++) {
        const q = p + (step[d] ?? 0);
        if (tree[q] !== mine) continue;
        this.wake(q);
        if (parent[q] === (d ^ 1)) this.orphan(q);
      }
    }
    orphans.length = 0;
  }
}
