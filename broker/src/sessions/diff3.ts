// Line diffs and three-way merges of texts. The broker and the phone both use this module, so it imports nothing.

// A text as its lines, each with the break that ends it; the last has none when the text does not end in one.
export function lines(text: string): string[] {
  const out: string[] = [];
  let at = 0;
  while (at < text.length) {
    const nl = text.indexOf("\n", at);
    if (nl < 0) {
      out.push(text.slice(at));
      break;
    }
    out.push(text.slice(at, nl + 1));
    at = nl + 1;
  }
  return out;
}

// Where b differs from a: a's lines [aStart, aEnd) became b's lines [bStart, bEnd).
export interface Hunk {
  aStart: number;
  aEnd: number;
  bStart: number;
  bEnd: number;
}

// Past this many lines added and removed a diff stops looking for the fewest and replaces what is left whole.
const EDITS_MAX = 1000;

// The pairs of lines a and b keep in common, by Myers' algorithm; undefined past EDITS_MAX.
function common(a: Int32Array, b: Int32Array): [number, number][] | undefined {
  const n = a.length;
  const m = b.length;
  const limit = Math.min(n + m, EDITS_MAX);
  const off = limit + 1;
  const v = new Int32Array(2 * limit + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= limit; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) return back(trace, d, n, m);
    }
  }
  return undefined;
}

function back(trace: Int32Array[], last: number, n: number, m: number): [number, number][] {
  const pairs: [number, number][] = [];
  let x = n;
  let y = m;
  for (let d = last; d > 0; d--) {
    const v = trace[d];
    const at = (k: number) => v[k + d + 1];
    const k = x - y;
    const prev = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const px = at(prev);
    const py = px - prev;
    while (x > px && y > py) pairs.push([--x, --y]);
    x = px;
    y = py;
  }
  while (x > 0 && y > 0) pairs.push([--x, --y]);
  return pairs.reverse();
}

// The hunks that turn a into b, in order.
export function diff(a: readonly string[], b: readonly string[]): Hunk[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const ids = new Map<string, number>();
  const id = (s: string) => {
    let n = ids.get(s);
    if (n === undefined) ids.set(s, (n = ids.size));
    return n;
  };
  const A = Int32Array.from(a.slice(pre, a.length - suf), id);
  const B = Int32Array.from(b.slice(pre, b.length - suf), id);
  const pairs = common(A, B) ?? [];
  const hunks: Hunk[] = [];
  let x = 0;
  let y = 0;
  for (const [i, j] of [...pairs, [A.length, B.length] as [number, number]]) {
    if (i > x || j > y) hunks.push({ aStart: pre + x, aEnd: pre + i, bStart: pre + y, bEnd: pre + j });
    x = i + 1;
    y = j + 1;
  }
  return hunks;
}

// How many lines changed from a to b: each hunk counts the longer of its two sides.
export function changedLines(a: string, b: string): number {
  return diff(lines(a), lines(b)).reduce((n, h) => n + Math.max(h.aEnd - h.aStart, h.bEnd - h.bStart), 0);
}

// A stretch of the merge: lines both sides agree on, or a conflict where each changed the base's lines its own way.
export type Chunk = { ok: string[] } | { base: string[]; mine: string[]; theirs: string[] };

export type Pick = "mine" | "theirs" | "both";

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((s, i) => s === b[i]);

// Merges the changes mine and theirs each made to base. Changes that overlap or touch the same place are a conflict,
// unless both made the same one.
export function merge3(base: string, mine: string, theirs: string): { chunks: Chunk[]; conflicts: number } {
  const o = lines(base);
  const sides = [lines(mine), lines(theirs)];
  const all = sides.flatMap((s, side) => diff(o, s).map((h) => ({ ...h, side }))).sort((p, q) => p.aStart - q.aStart || p.side - q.side);
  const chunks: Chunk[] = [];
  const keep = (ls: string[]) => {
    if (!ls.length) return;
    const last = chunks.at(-1);
    if (last && "ok" in last) last.ok.push(...ls);
    else chunks.push({ ok: [...ls] });
  };
  let conflicts = 0;
  let at = 0;
  for (let i = 0; i < all.length; ) {
    const start = all[i].aStart;
    let end = all[i].aEnd;
    const group = [all[i++]];
    while (i < all.length && all[i].aStart <= end) {
      end = Math.max(end, all[i].aEnd);
      group.push(all[i++]);
    }
    keep(o.slice(at, start));
    const of = (side: number): string[] | undefined => {
      const hs = group.filter((h) => h.side === side);
      if (!hs.length) return undefined;
      const first = hs[0];
      const last = hs[hs.length - 1];
      return sides[side].slice(first.bStart - (first.aStart - start), last.bEnd + (end - last.aEnd));
    };
    const a = of(0);
    const b = of(1);
    if (!b || !a || same(a, b)) keep((a ?? b)!);
    else {
      chunks.push({ base: o.slice(start, end), mine: a, theirs: b });
      conflicts++;
    }
    at = end;
  }
  keep(o.slice(at));
  return { chunks, conflicts };
}

// The merged text, each conflict taking the side picked for it (both: mine, then theirs).
export function resolve(chunks: readonly Chunk[], picks: readonly Pick[]): string {
  let n = 0;
  return chunks
    .map((c) => {
      if ("ok" in c) return c.ok.join("");
      const p = picks[n++] ?? "mine";
      return p === "theirs" ? c.theirs.join("") : p === "both" ? both(c.mine.join(""), c.theirs.join("")) : c.mine.join("");
    })
    .join("");
}

// Theirs after mine, on a line of its own even where mine ends the text without a break.
function both(mine: string, theirs: string): string {
  if (!mine || !theirs || mine.endsWith("\n")) return mine + theirs;
  return `${mine}${/\r\n/.test(theirs) ? "\r\n" : "\n"}${theirs}`;
}
