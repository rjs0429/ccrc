import fs from "node:fs";
import path from "node:path";
import type { GitChanges, GitFileChange, Hunk } from "../protocol.ts";
import { gitAway, pathExists, realPath } from "./folder-state.ts";
import { inside, isSecretPath } from "./secret-paths.ts";
import { git, ownFilters } from "./worktrees.ts";

// The bounds Claude Code's own diff keeps to: git commands, the whole read, files listed, a file's diff and lines, and all
// diffs together. A folder with more changed files than LIST_MAX gets its counts only.
export const GIT_MS = 5000;
const TOTAL_MS = 8000;
const FILES_MAX = 50;
export const LIST_MAX = 500;
const UNTRACKED_MAX = 500;
export const FILE_TEXT_MAX = 1_000_000;
const FILE_LINES_MAX = 400;
const TOTAL_TEXT_MAX = 2_000_000;
const LINE_MAX = 500;
const NAME_MAX = 4096;
// A file with more changed lines than this is not diffed at all.
export const DIFF_LINES_MAX = 20_000;
const PARALLEL = 4;
const BUSY = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"];
const STATUS: Record<string, GitFileChange["status"]> = { A: "added", D: "removed", R: "renamed", C: "copied" };
const STATUSES = new Set<unknown>(["added", "modified", "removed", "renamed", "copied"]);
// Paths go to git as they are: a name with glob characters names that file alone. A submodule counts and shows by its
// commit alone: git run inside it would take that repository's own config. A diff never rewrites the index, which the
// user's or Claude's own git may hold at that moment.
export const DIFF = ["--literal-pathspecs", "-c", "diff.relative=false", "-c", "core.quotePath=false", "-c", "diff.autoRefreshIndex=false", "-c", "diff.suppressBlankEmpty=false", "diff", "--no-ext-diff", "--no-textconv", "--submodule=short", "--ignore-submodules=dirty", "--no-color", "-M"];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const count = (v: unknown): number => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0);
const name = (v: unknown): string | undefined => (typeof v === "string" && v && v.length <= NAME_MAX && !v.includes("\0") ? v : undefined);
const clip = (line: string): string => (line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)}…` : line);

// The repository a folder belongs to: its top and git folder; undefined outside one, and with exact, unless the folder is
// that top.
async function repoOf(cwd: string, exact = false): Promise<{ root: string; gitDir: string } | undefined> {
  const r = await git(cwd, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--absolute-git-dir"], GIT_MS);
  const [root, gitDir] = r.out.trim().split("\n");
  if (r.code !== 0 || !root || !gitDir) return undefined;
  const real = (p: string) => fs.promises.realpath(p).catch(() => p);
  return !exact || (await real(root)) === (await real(cwd)) ? { root, gitDir } : undefined;
}

const busy = async (gitDir: string) => (await Promise.all(BUSY.map((f) => pathExists(path.join(gitDir, f))))).some(Boolean);

// Where the paths of a change may be shown from: under one of the session's folders, never a key or token file, and on
// disk a regular file with no other name, as Claude Code's own diff demands.
async function shownIn(roots: string[]): Promise<(abs: string) => Promise<boolean>> {
  const real = await Promise.all(roots.map((r) => realPath(r)));
  const under = (p: string) => real.some((r) => inside(p, r));
  return async (abs) => {
    if (isSecretPath(abs) || !under(abs)) return false;
    const st = await fs.promises.lstat(abs).catch(() => undefined);
    if (!st) return true;
    if (st.isSymbolicLink() || !st.isFile() || st.nlink > 1) return false;
    const at = await fs.promises.realpath(abs).catch(() => abs);
    return !isSecretPath(at) && under(at);
  };
}

// The hunks of a unified diff, at most FILE_LINES_MAX lines, each taking only the lines its header counts; cut: the lines
// left out; files: the files the text holds.
export function parseHunks(text: string): { hunks: Hunk[]; cut: number; files: number } {
  const hunks: Hunk[] = [];
  let at: Hunk | undefined;
  let left = { old: 0, new: 0 };
  let lines = 0;
  let cut = 0;
  let files = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      files++;
      at = undefined;
      continue;
    }
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h) {
      at = { oldStart: Number(h[1]), oldLines: Number(h[2] ?? 1), newStart: Number(h[3]), newLines: Number(h[4] ?? 1), lines: [] };
      left = { old: at.oldLines, new: at.newLines };
      hunks.push(at);
      continue;
    }
    if (!at) continue;
    if (line[0] === " " && left.old > 0 && left.new > 0) {
      left.old--;
      left.new--;
    } else if (line[0] === "-" && left.old > 0) left.old--;
    else if (line[0] === "+" && left.new > 0) left.new--;
    else if (line[0] !== "\\") {
      at = undefined;
      continue;
    }
    if (lines >= FILE_LINES_MAX) cut++;
    else {
      at.lines.push(clip(line));
      lines++;
    }
  }
  return { hunks, cut, files };
}

// The default branch as Claude Code finds it: origin's HEAD, else origin's main or master, else main.
async function defaultBranch(root: string): Promise<string> {
  const head = await git(root, ["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"], GIT_MS);
  const named = head.code === 0 ? head.out.trim().replace(/^origin\//, "") : "";
  for (const b of [named, "main", "master"].filter(Boolean)) {
    if ((await git(root, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${b}`], GIT_MS)).code === 0) return b;
  }
  return "main";
}

// Where a branch left its base branch, from origin's copy of the base or the local one, whichever is later.
async function branchPoint(root: string, base: string): Promise<string | undefined> {
  const found: string[] = [];
  for (const ref of [`origin/${base}`, base]) {
    const r = await git(root, ["merge-base", "HEAD", ref], GIT_MS);
    if (r.code === 0 && r.out.trim()) found.push(r.out.trim());
  }
  const [a, b] = found;
  if (!b || a === b) return a;
  return (await git(root, ["merge-base", "--is-ancestor", a, b], GIT_MS)).code === 0 ? b : a;
}

// What the changes are against: the branch point while the branch is ahead of its base branch, else HEAD, else (no
// commit yet) the empty tree.
async function baseOf(root: string): Promise<{ ref: string; head?: string; base?: GitChanges["base"] }> {
  const head = (await git(root, ["rev-parse", "--verify", "-q", "HEAD"], GIT_MS)).out.trim();
  if (!head) return { ref: (await git(root, ["hash-object", "-t", "tree", "/dev/null"], GIT_MS)).out.trim() };
  const branch = (await git(root, ["symbolic-ref", "--short", "-q", "HEAD"], GIT_MS)).out.trim();
  if (!branch || branch.startsWith("-")) return { ref: "HEAD", head };
  const main = await defaultBranch(root);
  if (main === branch || !/^[\w.][\w./-]*$/.test(main)) return { ref: "HEAD", head };
  const point = await branchPoint(root, main);
  return point && point !== head ? { ref: point, head, base: { branch: main, ref: point } } : { ref: "HEAD", head };
}

// git diff --shortstat's line: "3 files changed, 5 insertions(+), 2 deletions(-)".
export function shortStat(out: string): GitChanges["stats"] | undefined {
  const m = /(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/.exec(out);
  return m ? { files: Number(m[1]), added: Number(m[2] ?? 0), removed: Number(m[3] ?? 0) } : undefined;
}

// parts: the files git shows the change as, two where a path changed its type.
export interface Row {
  file: GitFileChange;
  paths: string[];
  parts: number;
}

// git diff --raw -z and --numstat -z against `revs` (the working tree against one, or two commits), as rows in git's order;
// away: pathspecs it leaves out.
export async function tracked(root: string, revs: string[], diff = DIFF, away: string[] = []): Promise<Row[] | undefined> {
  const [raw, num] = await Promise.all([git(root, [...diff, "--raw", "-z", ...revs, "--", ...away], GIT_MS), git(root, [...diff, "--numstat", "-z", ...revs, "--", ...away], GIT_MS)]);
  if (raw.code !== 0 || num.code !== 0) return undefined;
  const counts = new Map<string, { added: number; removed: number; binary: boolean }>();
  const n = num.out.split("\0");
  for (let i = 0; i < n.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(n[i]);
    if (!m) continue;
    const p = m[3] === "" ? n[(i += 2)] : m[3];
    counts.set(p, { added: m[1] === "-" ? 0 : Number(m[1]), removed: m[2] === "-" ? 0 : Number(m[2]), binary: m[1] === "-" && m[2] === "-" });
  }
  const rows: Row[] = [];
  const r = raw.out.split("\0");
  for (let i = 0; i < r.length; i++) {
    const m = /^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) ([A-Z])\d*$/.exec(r[i]);
    if (!m) continue;
    const two = m[2] === "R" || m[2] === "C";
    const from = r[++i];
    const to = two ? r[++i] : from;
    if (!from || !to) continue;
    // With the index not refreshed, a file whose stat alone changed is listed as modified in the work tree but has no
    // numstat line, as its content is the same.
    if (m[2] === "M" && /^0+$/.test(m[1]) && !counts.has(to)) continue;
    const c = counts.get(to) ?? { added: 0, removed: 0, binary: false };
    rows.push({
      file: {
        path: two ? `${from} => ${to}` : to,
        status: STATUS[m[2]] ?? "modified",
        added: c.added,
        removed: c.removed,
        ...(c.binary ? { binary: true } : {}),
        ...(two ? { previousPath: from, newPath: to } : {}),
      },
      paths: two ? [from, to] : [to],
      parts: m[2] === "T" ? 2 : 1,
    });
  }
  return rows;
}

// Untracked files changed since the session began, as Claude Code lists the ones its session made.
async function untracked(root: string, since: number | undefined, known: Set<string>, away: string[]): Promise<Row[]> {
  if (since === undefined) return [];
  const r = await git(root, ["ls-files", "--others", "--exclude-standard", "--full-name", "-z", "--", ...away], GIT_MS);
  if (r.code !== 0) return [];
  const rows: Row[] = [];
  for (const p of r.out.split("\0").filter(Boolean).slice(0, UNTRACKED_MAX)) {
    if (known.has(p)) continue;
    const st = await fs.promises.lstat(path.join(root, p)).catch(() => undefined);
    if (st && Math.max(st.mtimeMs, st.ctimeMs) >= since) rows.push({ file: { path: p, status: "added", added: 0, removed: 0, untracked: true }, paths: [p], parts: 1 });
  }
  return rows;
}

// The changes ccrc works out with git for a session's folder, the way Claude Code's diff panel shows them, for a session
// without a process to ask. Only files under the session's folders (`roots`) show their contents, never key or token
// files. since: when the session began, which untracked files must have changed after to be listed. exact: cwd is a
// repository found under the session's folder, never one around it.
export async function brokerChanges(cwd: string, roots: string[], since?: number, exact = false): Promise<GitChanges> {
  const until = Date.now() + TOTAL_MS;
  const repo = await repoOf(cwd, exact);
  if (!repo) return { state: "none", files: [], via: "broker" };
  const { root, gitDir } = repo;
  if (await busy(gitDir)) return { state: "busy", root, files: [], via: "broker" };
  const [base, off, real] = await Promise.all([baseOf(root), ownFilters(root), realPath(root)]);
  if (!off) throw Error("git config failed");
  const diff = [...off, ...DIFF];
  // The work tree is read without its remote mounts, left out by pathspec magic, which --literal-pathspecs turns off.
  const away = gitAway(real);
  const tree = away.length ? diff.filter((a) => a !== "--literal-pathspecs") : diff;
  const counted = shortStat((await git(root, [...tree, "--shortstat", base.ref, "--", ...away], GIT_MS)).out);
  if (counted && counted.files > LIST_MAX) {
    return { state: "ok", root, ...(base.base ? { base: base.base } : {}), stats: counted, files: [], more: counted.files, via: "broker" };
  }
  const rows = await tracked(root, [base.ref], tree, away);
  if (!rows) throw Error("git diff failed");
  // Uncommitted changes come first, then untracked files, then what the branch committed, as Claude Code lists them.
  let open = rows;
  let committed: Row[] = [];
  if (base.base) {
    const now = await tracked(root, ["HEAD"], tree, away);
    const changed = new Set((now ?? []).flatMap((r) => r.paths));
    open = rows.filter((r) => r.paths.some((p) => changed.has(p)));
    committed = rows.filter((r) => !open.includes(r));
  }
  const extra = rows.length > LIST_MAX ? [] : await untracked(root, since, new Set(rows.flatMap((r) => r.paths)), away);
  const ordered = [...open, ...extra, ...committed];
  const head = {
    state: "ok" as const,
    root,
    ...(base.base ? { base: base.base } : {}),
    stats: { files: ordered.length, added: rows.reduce((n, r) => n + r.file.added, 0), removed: rows.reduce((n, r) => n + r.file.removed, 0) },
    via: "broker" as const,
  };
  if (ordered.length > LIST_MAX) return { ...head, files: [], more: ordered.length };
  const shown = ordered.slice(0, FILES_MAX);
  const visible = await shownIn(roots);
  const work: Row[] = [];
  for (const r of shown) {
    if (r.file.binary || r.file.untracked) continue;
    if ((await Promise.all(r.paths.map((p) => visible(path.join(root, p))))).every(Boolean)) work.push(r);
    else r.file.hidden = true;
  }
  let room = TOTAL_TEXT_MAX;
  const next = async (): Promise<void> => {
    for (let r = work.shift(); r; r = work.shift()) {
      if (r.file.added + r.file.removed > DIFF_LINES_MAX || Date.now() >= until) {
        r.file.large = true;
        continue;
      }
      const d = await git(root, [...diff, "-U3", base.ref, "--", ...r.paths], Math.min(GIT_MS, Math.max(1, until - Date.now())));
      if (d.code !== 0 || d.out.length > FILE_TEXT_MAX || d.out.length > room) {
        r.file.large = true;
        continue;
      }
      room -= d.out.length;
      const { hunks, cut, files } = parseHunks(d.out);
      if (files > r.parts) {
        r.file.large = true;
        continue;
      }
      if (hunks.length) r.file.hunks = hunks;
      if (cut) r.file.cut = cut;
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, next));
  return { ...head, files: shown.map((r) => r.file), ...(ordered.length > shown.length ? { more: ordered.length - shown.length } : {}) };
}

function hunksOf(v: unknown): Hunk[] {
  if (!Array.isArray(v)) return [];
  let room = FILE_LINES_MAX;
  return v.flatMap((h): Hunk[] => {
    if (!isObj(h) || !Array.isArray(h.lines) || room <= 0) return [];
    const lines = h.lines.filter((l): l is string => typeof l === "string").slice(0, room).map(clip);
    room -= lines.length;
    return [{ oldStart: count(h.oldStart), oldLines: count(h.oldLines), newStart: count(h.newStart), newLines: count(h.newLines), lines }];
  });
}

// Claude Code's get_workspace_diff answer for a session's folder, with no contents for a key or token file or one outside
// the session's folders; undefined when it has no diff to give, which ccrc then looks into itself.
export async function claudeChanges(answer: unknown, cwd: string, roots: string[]): Promise<GitChanges | undefined> {
  const d = isObj(answer) && isObj(answer.diff) ? answer.diff : undefined;
  if (!d || !Array.isArray(d.perFileStats)) return undefined;
  const root = (await repoOf(cwd))?.root ?? cwd;
  const visible = await shownIn(roots);
  const hunks = new Map<string, unknown>();
  for (const h of Array.isArray(d.hunks) ? d.hunks : []) if (isObj(h) && typeof h.path === "string") hunks.set(h.path, h.hunks);
  const set = (v: unknown) => new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const [large, restricted] = [set(d.skippedLarge), set(d.restricted)];
  let room = TOTAL_TEXT_MAX;
  const files: GitFileChange[] = [];
  for (const row of d.perFileStats.slice(0, FILES_MAX)) {
    const p = isObj(row) ? name(row.path) : undefined;
    if (!isObj(row) || !p) continue;
    const previousPath = name(row.previousPath);
    const newPath = name(row.newPath);
    const f: GitFileChange = {
      path: p,
      status: STATUSES.has(row.status) ? (row.status as GitFileChange["status"]) : "modified",
      added: count(row.added),
      removed: count(row.removed),
      ...(row.isBinary === true ? { binary: true } : {}),
      ...(row.isUntracked === true ? { untracked: true } : {}),
      ...(previousPath ? { previousPath } : {}),
      ...(newPath ? { newPath } : {}),
    };
    const paths = [newPath ?? (previousPath ? undefined : p), previousPath].filter((x): x is string => Boolean(x));
    const shown = (await Promise.all(paths.map((x) => visible(path.join(root, x))))).every(Boolean);
    const h = hunksOf(hunks.get(p));
    const size = h.reduce((n, x) => n + x.lines.reduce((m, l) => m + l.length + 1, 0), 0);
    if (restricted.has(p) || (!shown && !f.binary && !f.untracked)) f.hidden = true;
    else if (large.has(p) || size > room) f.large = true;
    else if (h.length) {
      room -= size;
      f.hunks = h;
    }
    files.push(f);
  }
  const stats = isObj(d.stats) ? { files: count(d.stats.filesCount), added: count(d.stats.linesAdded), removed: count(d.stats.linesRemoved) } : undefined;
  const source = isObj(d.source) ? d.source : {};
  const base = source.kind === "branch" && name(source.baseBranch) && name(source.baseRef) ? { branch: source.baseBranch as string, ref: source.baseRef as string } : undefined;
  const more = (stats?.files ?? files.length) - files.length;
  return { state: "ok", root, ...(base ? { base } : {}), ...(stats ? { stats } : {}), files, ...(more > 0 ? { more } : {}), via: "claude" };
}
