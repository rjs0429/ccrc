import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { GitCommit, GitCommitView, GitFileChange, GitLog, GitRef, GitState } from "../protocol.ts";
import { DIFF, DIFF_LINES_MAX, FILE_TEXT_MAX, GIT_MS, LIST_MAX, parseHunks, shortStat, tracked, type Row } from "./git-changes.ts";
import { inside, isSecretPath } from "./secret-paths.ts";
import { git, uncommitted, type Run } from "./worktrees.ts";

export const LOG_PAGE = 200;
export const LOG_MAX = 1000;
// A commit as the phone names it: hex, as short as git takes.
export const SHA = /^[0-9a-f]{4,64}$/i;
const HEX = /^[0-9a-f]{40,64}$/;
const REFS_MAX = 5000;
const REFS_SHOWN = 24;
const NAME_MAX = 200;
const SUBJECT_MAX = 300;
const MESSAGE_MAX = 20_000;
// git log checks no signature (which runs gpg as the repository's config says) and writes no colour, in UTF-8.
const LOG = ["-c", "log.showSignature=false", "log", "--no-color", "--encoding=UTF-8"];
const ORDER: Record<GitRef["kind"], number> = { head: 0, branch: 1, worktree: 2, remote: 3, tag: 4 };

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

function real(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function failed(r: Run, what: string): Error {
  if (r.code === -1) return Error("git did not finish");
  return Error(`${what}: ${r.err.trim().split("\n").pop()?.replace(/^(fatal|error): /, "") || `exit ${r.code}`}`);
}

// git log ran past its time: a repository with many commits and no commit-graph file, which git commit-graph write makes.
export class GitSlow extends Error {}

// The top of the worktree cwd lies in, by its real path; undefined outside a repository, and with exact, unless cwd is
// that top (a repository found under a session's folder, which git would otherwise pass over for one around it).
export async function topOf(cwd: string, exact = false): Promise<string | undefined> {
  const r = await git(cwd, ["rev-parse", "--path-format=absolute", "--show-toplevel"], GIT_MS);
  if (r.code === -1) throw failed(r, "git rev-parse failed");
  const top = r.out.trim();
  if (r.code !== 0 || !top) return undefined;
  return !exact || real(top) === real(cwd) ? real(top) : undefined;
}

interface Named {
  name: string;
  full: string;
  sha: string;
  upstream?: string;
}

interface Places {
  heads: Named[];
  remotes: Named[];
  tags: Named[];
  // The HEADs of the repository's other worktrees, by folder; a folder gone or a bare repository has none, nor a
  // submodule's git folder, which git lists as the submodule's main worktree.
  others: { name: string; head: string }[];
  head?: string;
  branch?: string;
  // The session works in a linked worktree, by this folder's name.
  worktree?: string;
  // The remote branches that are a local branch's upstream.
  upstreams: Set<string>;
  key: string;
}

// The refs and every worktree's HEAD, and the session's own HEAD; key changes whenever one of them does.
async function places(cwd: string, top: string): Promise<Places> {
  const [refs, trees, head, sym] = await Promise.all([
    git(cwd, ["for-each-ref", `--count=${REFS_MAX}`, "--format=%(objectname)%00%(refname)%00%(*objectname)%00%(upstream)%00%(symref)", "refs/heads", "refs/remotes", "refs/tags"], GIT_MS),
    git(cwd, ["worktree", "list", "--porcelain"], GIT_MS),
    git(cwd, ["rev-parse", "-q", "--verify", "HEAD"], GIT_MS),
    git(cwd, ["symbolic-ref", "-q", "HEAD"], GIT_MS),
  ]);
  if (refs.code !== 0) throw failed(refs, "git for-each-ref failed");
  const p: Places = { heads: [], remotes: [], tags: [], others: [], upstreams: new Set(), key: "" };
  for (const line of refs.out.split("\n")) {
    const [sha, full, peeled, upstream, symref] = line.split("\0");
    if (!sha || !full || symref) continue;
    if (full.startsWith("refs/heads/")) p.heads.push({ name: full.slice(11), full, sha, ...(upstream ? { upstream } : {}) });
    else if (full.startsWith("refs/remotes/")) p.remotes.push({ name: full.slice(13), full, sha });
    else if (full.startsWith("refs/tags/")) p.tags.push({ name: full.slice(10), full, sha: peeled || sha });
  }
  const remote = new Set(p.remotes.map((r) => r.full));
  for (const b of p.heads) if (b.upstream && remote.has(b.upstream)) p.upstreams.add(b.upstream);
  const own = head.out.trim();
  if (head.code === 0 && HEX.test(own)) p.head = own;
  if (sym.code === 0 && sym.out.trim().startsWith("refs/heads/")) p.branch = sym.out.trim().slice(11);
  const entries = trees.code === 0 ? trees.out.split("\n\n").map((e) => e.split("\n")) : [];
  entries.forEach((lines, i) => {
    const at = lines.find((l) => l.startsWith("worktree "))?.slice(9);
    if (!at) return;
    const mine = real(at) === top;
    if (mine && i > 0) p.worktree = path.basename(at);
    const sha = lines.find((l) => l.startsWith("HEAD "))?.slice(5);
    if (mine || !sha || !HEX.test(sha) || lines.some((l) => l === "bare" || l.startsWith("prunable"))) return;
    if (i === 0 && fs.existsSync(path.join(at, "HEAD")) && !fs.existsSync(path.join(at, ".git"))) return;
    p.others.push({ name: path.basename(at), head: sha });
  });
  p.key = createHash("sha256").update([refs.out, trees.out, head.out, sym.out].join("\0")).digest("base64url").slice(0, 22);
  return p;
}

// The names on each commit: local branches, the session's detached HEAD, the other worktrees' HEADs, the remote
// branches shown and tags.
function namesOf(p: Places, remote: boolean): Map<string, GitRef[]> {
  const at = new Map<string, GitRef[]>();
  const put = (sha: string, ref: GitRef) => at.set(sha, [...(at.get(sha) ?? []), ref]);
  for (const b of p.heads) put(b.sha, { kind: "branch", name: clip(b.name, NAME_MAX), ...(b.name === p.branch ? { current: true } : {}) });
  if (p.head && !p.branch) put(p.head, { kind: "head", name: "HEAD", current: true });
  for (const w of p.others) put(w.head, { kind: "worktree", name: clip(w.name, NAME_MAX) });
  for (const r of p.remotes) if (remote || p.upstreams.has(r.full)) put(r.sha, { kind: "remote", name: clip(r.name, NAME_MAX) });
  for (const t of p.tags) put(t.sha, { kind: "tag", name: clip(t.name, NAME_MAX) });
  for (const [sha, list] of at) at.set(sha, list.sort((a, b) => Number(Boolean(b.current)) - Number(Boolean(a.current)) || ORDER[a.kind] - ORDER[b.kind]).slice(0, REFS_SHOWN));
  return at;
}

// git log's lines of LOG_FORMAT. A subject holds no line break, a name no NUL. git cuts the author and the subject to
// their columns (".." marks a cut) and pads them with spaces, which parseLog takes off.
const LOG_FORMAT = `--format=%H%x00%P%x00%at%x00%<(${NAME_MAX},trunc)%an%x00%<(${SUBJECT_MAX},trunc)%s`;
export function parseLog(out: string): GitCommit[] {
  const list: GitCommit[] = [];
  for (const line of out.split("\n")) {
    const [sha, parents = "", at = "", author = "", ...subject] = line.split("\0");
    if (!HEX.test(sha)) continue;
    list.push({
      sha,
      parents: parents.split(" ").filter((x) => HEX.test(x)),
      subject: clip(subject.join(" ").replace(/\r/g, "").replace(/ +$/, ""), SUBJECT_MAX),
      author: clip(author.replace(/ +$/, ""), NAME_MAX),
      at: (Number(at) || 0) * 1000,
    });
  }
  return list;
}

const count = (v: unknown, least: number, most: number, fallback: number) => (Number.isSafeInteger(v) ? Math.min(most, Math.max(least, v as number)) : fallback);

// How far HEAD's branch and its upstream have gone apart: the commits each has that the other lacks.
async function apart(cwd: string, p: Places): Promise<{ ahead: number; behind: number } | undefined> {
  const up = p.branch === undefined ? undefined : p.heads.find((b) => b.name === p.branch)?.upstream;
  if (!p.head || !up || ![...p.heads, ...p.remotes].some((b) => b.full === up)) return undefined;
  const r = await git(cwd, ["rev-list", "--left-right", "--count", `${p.head}...${up}`, "--"], GIT_MS);
  const [ahead, behind] = r.out.trim().split(/\s+/).map(Number);
  return r.code === 0 && Number.isSafeInteger(ahead) && Number.isSafeInteger(behind) ? { ahead, behind } : undefined;
}

// A page of the graph of the repository cwd lies in (exact: whose top cwd is). skip and limit count commits; remote takes
// in every remote branch.
export async function gitLog(cwd: string, o: { skip?: number; limit?: number; remote?: boolean; exact?: boolean } = {}): Promise<GitLog> {
  const top = await topOf(cwd, o.exact);
  if (!top) return { state: "none", commits: [] };
  const skip = count(o.skip, 0, 1_000_000, 0);
  const limit = count(o.limit, 1, LOG_MAX, LOG_PAGE);
  const remote = o.remote === true;
  const [p, changed] = await Promise.all([places(cwd, top), skip === 0 ? uncommitted(cwd) : undefined]);
  const starts = [...new Set([p.head, ...p.others.map((w) => w.head), ...p.upstreams].filter((x): x is string => Boolean(x)))];
  const info = {
    state: "ok" as const,
    key: p.key,
    ...(p.head ? { head: p.head } : {}),
    ...(p.branch ? { branch: clip(p.branch, NAME_MAX) } : {}),
    ...(p.worktree ? { worktree: clip(p.worktree, NAME_MAX) } : {}),
    remotes: p.remotes.filter((r) => !p.upstreams.has(r.full)).length,
    ...(changed !== undefined ? { uncommitted: changed } : {}),
  };
  if (!p.heads.length && !starts.length && !(remote && p.remotes.length)) return { ...info, commits: [] };
  const [r, gone] = await Promise.all([
    git(
      cwd,
      [...LOG, "--topo-order", LOG_FORMAT, `--skip=${skip}`, `--max-count=${limit + 1}`, ...(p.heads.length ? ["--branches"] : []), ...(remote ? ["--remotes"] : []), ...starts, "--"],
      GIT_MS,
    ),
    skip === 0 ? apart(cwd, p) : undefined,
  ]);
  if (r.code !== 0) throw r.late ? new GitSlow("git log took too long") : failed(r, "git log failed");
  const all = parseLog(r.out);
  const commits = all.slice(0, limit);
  const names = namesOf(p, remote);
  for (const c of commits) {
    const refs = names.get(c.sha);
    if (refs) c.refs = refs;
  }
  return { ...info, ...gone, commits, ...(all.length > limit ? { more: true } : {}) };
}

// What the refs and HEADs are now, and the uncommitted files: enough to tell whether the graph moved.
export async function gitState(cwd: string, exact = false): Promise<GitState> {
  const top = await topOf(cwd, exact);
  if (!top) return { state: "none" };
  const [p, changed] = await Promise.all([places(cwd, top), uncommitted(cwd)]);
  return { state: "ok", key: p.key, ...(changed !== undefined ? { uncommitted: changed } : {}) };
}

// The commit sha names, as a commit whose id starts with it (a branch or tag of that name does not count).
async function resolve(cwd: string, sha: string): Promise<string | undefined> {
  if (!SHA.test(sha)) return undefined;
  const want = sha.toLowerCase();
  const r = await git(cwd, ["rev-parse", "-q", "--verify", `${want}^{commit}`], GIT_MS);
  if (r.code === -1) throw failed(r, "git rev-parse failed");
  const full = r.out.trim();
  return r.code === 0 && HEX.test(full) && full.startsWith(want) ? full : undefined;
}

async function baseOf(top: string, parents: string[]): Promise<string> {
  if (parents[0]) return parents[0];
  const r = await git(top, ["hash-object", "-t", "tree", "/dev/null"], GIT_MS);
  if (r.code !== 0) throw failed(r, "git hash-object failed");
  return r.out.trim();
}

// The commit's files against base in git's order, key and token files left out; over: too many files to list.
async function filesOf(top: string, base: string, sha: string): Promise<{ rows: Row[]; secret: number } | { over: number }> {
  const counted = shortStat((await git(top, [...DIFF, "--shortstat", base, sha, "--"], GIT_MS)).out);
  if (counted && counted.files > LIST_MAX) return { over: counted.files };
  const rows = await tracked(top, [base, sha]);
  if (!rows) throw Error("git diff failed");
  const kept = rows.filter((r) => !r.paths.some((p) => isSecretPath(path.join(top, p))));
  return { rows: kept, secret: rows.length - kept.length };
}

// Whether a file's lines may show: under one of the session's folders, and not a key or token file.
async function shownIn(roots: string[]): Promise<(abs: string) => boolean> {
  const at = await Promise.all(roots.map((r) => fs.promises.realpath(r).catch(() => path.resolve(r))));
  return (abs) => !isSecretPath(abs) && at.some((r) => inside(abs, r));
}

const META = "--format=%H%x00%P%x00%an%x00%at%x00%cn%x00%ct%x00%B";

// One commit of the repository cwd lies in (exact: whose top cwd is); undefined when there is none by that name. roots:
// the session's folders.
export async function gitCommit(cwd: string, sha: string, roots: string[], exact = false): Promise<GitCommitView | undefined> {
  const top = await topOf(cwd, exact);
  const full = top && (await resolve(cwd, sha));
  if (!top || !full) return undefined;
  const [meta, p] = await Promise.all([git(cwd, [...LOG, "-1", META, full, "--"], GIT_MS), places(cwd, top)]);
  if (meta.code !== 0) throw failed(meta, "git log failed");
  const [, parentList = "", author = "", at = "", committer = "", committedAt = "", ...body] = meta.out.split("\0");
  const parents = parentList.trim().split(" ").filter((x) => HEX.test(x));
  const text = body.join("\0").replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  const listed = await filesOf(top, await baseOf(top, parents), full);
  const refs = namesOf(p, true).get(full);
  const view: GitCommitView = {
    sha: full,
    parents,
    author: clip(author, NAME_MAX),
    at: (Number(at) || 0) * 1000,
    ...(committer !== author || committedAt !== at ? { committer: clip(committer, NAME_MAX), committedAt: (Number(committedAt) || 0) * 1000 } : {}),
    message: text.slice(0, MESSAGE_MAX),
    ...(text.length > MESSAGE_MAX ? { cut: true } : {}),
    ...(refs ? { refs } : {}),
    files: [],
  };
  if ("over" in listed) return { ...view, more: listed.over };
  const shown = await shownIn(roots);
  const files = listed.rows.slice(0, LIST_MAX).map((r) => (r.paths.every((x) => shown(path.join(top, x))) ? r.file : { ...r.file, hidden: true }));
  return {
    ...view,
    files,
    ...(listed.rows.length > files.length ? { more: listed.rows.length - files.length } : {}),
    ...(listed.secret ? { secret: listed.secret } : {}),
    stats: { files: listed.rows.length, added: listed.rows.reduce((n, r) => n + r.file.added, 0), removed: listed.rows.reduce((n, r) => n + r.file.removed, 0) },
  };
}

// The nth file of the commit as gitCommit lists it, with its hunks unless it is hidden, binary or too large.
export async function gitCommitFile(cwd: string, sha: string, n: number, roots: string[], exact = false): Promise<GitFileChange | undefined> {
  const top = await topOf(cwd, exact);
  const full = top && (await resolve(cwd, sha));
  if (!top || !full) return undefined;
  const meta = await git(cwd, [...LOG, "-1", "--format=%P", full, "--"], GIT_MS);
  if (meta.code !== 0) throw failed(meta, "git log failed");
  const base = await baseOf(top, meta.out.trim().split(" ").filter((x) => HEX.test(x)));
  const listed = await filesOf(top, base, full);
  const row = "over" in listed || n >= LIST_MAX ? undefined : listed.rows[n];
  if (!row) return undefined;
  const file = row.file;
  const shown = await shownIn(roots);
  if (!row.paths.every((x) => shown(path.join(top, x)))) return { ...file, hidden: true };
  if (file.binary) return file;
  if (file.added + file.removed > DIFF_LINES_MAX) return { ...file, large: true };
  const d = await git(top, [...DIFF, "-U3", base, full, "--", ...row.paths], GIT_MS);
  if (d.code !== 0 || d.out.length > FILE_TEXT_MAX) return { ...file, large: true };
  const { hunks, cut, files } = parseHunks(d.out);
  if (files > row.parts) return { ...file, large: true };
  return { ...file, ...(hunks.length ? { hunks } : {}), ...(cut ? { cut } : {}) };
}
