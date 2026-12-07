import type { Hunk } from "../../../../broker/src/protocol.ts";

const MAX_CELLS = 250_000;

export interface DiffLine {
  kind: "context" | "removed" | "added" | "note";
  text: string;
  oldNo?: number;
  newNo?: number;
}

export function numbered(h: Hunk): DiffLine[] {
  let oldNo = h.oldStart;
  let newNo = h.newStart;
  return h.lines.map((line): DiffLine => {
    const text = line.slice(1);
    if (line[0] === "-") return { kind: "removed", text, oldNo: oldNo++ };
    if (line[0] === "+") return { kind: "added", text, newNo: newNo++ };
    if (line[0] === "\\") return { kind: "note", text: text.trim() };
    return { kind: "context", text, oldNo: oldNo++, newNo: newNo++ };
  });
}

// Added and removed line counts. They come from the hunk headers, which keep their full counts when
// the broker leaves lines out of a long patch.
export function patchStats(hunks: Hunk[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const h of hunks) {
    const context = h.lines.filter((l) => l[0] !== "+" && l[0] !== "-" && l[0] !== "\\").length;
    added += Math.max(h.newLines - context, 0);
    removed += Math.max(h.oldLines - context, 0);
  }
  return { added, removed };
}

// A line diff of the text an edit replaces and its replacement, for edits without a reported patch.
// Where they sit in the file is unknown, so both sides count from 1.
export function snippetHunk(before: string, after: string): Hunk {
  const a = before ? before.split("\n") : [];
  const b = after ? after.split("\n") : [];
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const lines = [
    ...a.slice(0, head).map((l) => ` ${l}`),
    ...changed(a.slice(head, a.length - tail), b.slice(head, b.length - tail)),
    ...a.slice(a.length - tail).map((l) => ` ${l}`),
  ];
  return { oldStart: 1, oldLines: a.length, newStart: 1, newLines: b.length, lines };
}

// A whole file before and after as hunks of its changed lines with `context` lines around them, numbered from the
// file's first line. A newline that ends both sides ends their last line rather than starting another.
export function fileHunks(before: string, after: string, context = 3): Hunk[] {
  const ended = before.endsWith("\n") && after.endsWith("\n");
  const all = snippetHunk(ended ? before.slice(0, -1) : before, ended ? after.slice(0, -1) : after).lines;
  const olds: number[] = [];
  const news: number[] = [];
  let oldNo = 1;
  let newNo = 1;
  for (const l of all) {
    olds.push(oldNo);
    news.push(newNo);
    if (l[0] !== "+") oldNo++;
    if (l[0] !== "-") newNo++;
  }
  const ranges: [number, number][] = [];
  all.forEach((l, i) => {
    if (l[0] !== "+" && l[0] !== "-") return;
    const last = ranges.at(-1);
    if (last && i - context <= last[1] + 1) last[1] = Math.min(all.length - 1, i + context);
    else ranges.push([Math.max(0, i - context), Math.min(all.length - 1, i + context)]);
  });
  return ranges.map(([s, e]) => {
    const lines = all.slice(s, e + 1);
    return { oldStart: olds[s], oldLines: lines.filter((l) => l[0] !== "+").length, newStart: news[s], newLines: lines.filter((l) => l[0] !== "-").length, lines };
  });
}

// Removed and added lines around the longest common subsequence of the two sides; very large inputs
// are shown as all removed then all added.
function changed(a: string[], b: string[]): string[] {
  if (a.length * b.length > MAX_CELLS) return [...a.map((l) => `-${l}`), ...b.map((l) => `+${l}`)];
  const w = b.length + 1;
  const common = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i * w + j] = a[i] === b[j] ? common[(i + 1) * w + j + 1] + 1 : Math.max(common[(i + 1) * w + j], common[i * w + j + 1]);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push(` ${a[i]}`);
      i++;
      j++;
    } else if (j === b.length || (i < a.length && common[(i + 1) * w + j] >= common[i * w + j + 1])) {
      out.push(`-${a[i++]}`);
    } else {
      out.push(`+${b[j++]}`);
    }
  }
  return out;
}
