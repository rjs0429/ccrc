import type { GitCommit } from "../../../../broker/src/protocol.ts";

// A line through a row of the graph, between columns: "top" from the row's top down to the commit, "bottom" from the
// commit down to the row's bottom, "through" from top to bottom past it. color: the lane's, counted from 0 in the order
// the lanes began.
export interface Line {
  part: "top" | "bottom" | "through";
  from: number;
  to: number;
  color: number;
}

export interface Row {
  col: number;
  color: number;
  lines: Line[];
  // The columns the row takes, the commit's and its lines'.
  width: number;
}

type Lane = { sha: string; color: number } | null;

// The columns of a graph in topological order, newest first. A lane waits for the commit its line leads to: a commit
// takes the lane begun first (the lowest colour) of those waiting for it, the others waiting end in it, and its first
// parent goes on in its lane; another parent joins the lane waiting for it, or starts one in the first free column right
// of the commit. A commit nobody waits for (a tip) takes the first free column. Each row follows from those above it
// only, so a page added below leaves the rows before it as they were.
export function lanes(commits: readonly Pick<GitCommit, "sha" | "parents">[]): Row[] {
  let open: Lane[] = [];
  let next = 0;
  const rows: Row[] = [];
  for (const c of commits) {
    let col = -1;
    open.forEach((l, i) => {
      if (l?.sha === c.sha && (col < 0 || l.color < open[col]!.color)) col = i;
    });
    let color: number;
    if (col < 0) {
      col = open.indexOf(null);
      if (col < 0) col = open.length;
      color = next++;
    } else color = open[col]!.color;
    const lines: Line[] = [];
    open.forEach((l, i) => {
      if (l) lines.push(l.sha === c.sha ? { part: "top", from: i, to: col, color: l.color } : { part: "through", from: i, to: i, color: l.color });
    });
    const after: Lane[] = open.map((l) => (l?.sha === c.sha ? null : l));
    while (after.length <= col) after.push(null);
    const [first, ...others] = c.parents;
    after[col] = first ? { sha: first, color } : null;
    if (first) lines.push({ part: "bottom", from: col, to: col, color });
    for (const p of others) {
      let to = after.findIndex((l) => l?.sha === p);
      if (to < 0) {
        to = after.findIndex((l, i) => l === null && i > col);
        if (to < 0) to = after.length;
        after[to] = { sha: p, color: next++ };
      }
      lines.push({ part: "bottom", from: col, to, color: after[to]!.color });
    }
    while (after.length && after[after.length - 1] === null) after.pop();
    rows.push({ col, color, lines, width: Math.max(col + 1, open.length, after.length) });
    open = after;
  }
  return rows;
}
