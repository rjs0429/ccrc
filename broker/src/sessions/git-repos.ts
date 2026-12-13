import fs from "node:fs";
import path from "node:path";
import type { GitRepo, GitRepos } from "../protocol.ts";
import { mountPoints, onPath } from "./folder-state.ts";
import { topOf } from "./git-graph.ts";
import { isSecretPath } from "./secret-paths.ts";

// A session's folder is looked through breadth first for the repositories under it, DEPTH folders down, never into a
// dot folder, node_modules, a secret folder, a link or a mount point, each level taking the subfolders in turns between
// the folders above them at every depth, within FOLDERS_MAX folders read, LOOK_MS and REPOS_MAX repositories. A look
// serves its folder for KEEP_MS.
const DEPTH = 4;
const FOLDERS_MAX = 4000;
const LOOK_MS = 1500;
const REPOS_MAX = 100;
const PARALLEL = 8;
const KEEP_MS = 30_000;
const KEPT_MAX = 50;
const NAME_MAX = 200;
const HEAD_MAX = 512;
const GITFILE_MAX = 4096;

type Found = Omit<GitRepo, "path" | "name">;
interface Folder {
  abs: string;
  rel: string;
  up?: Folder;
}
interface Look {
  at: number;
  settled: boolean;
  done: Promise<GitRepos>;
}

const looks = new Map<string, Look>();

// The start of a regular file, read without following a link or waiting on a pipe; undefined when there is none.
async function start(file: string, max: number): Promise<string | undefined> {
  let fh: fs.promises.FileHandle | undefined;
  try {
    fh = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    if (!(await fh.stat()).isFile()) return undefined;
    const buf = Buffer.alloc(max);
    const { bytesRead } = await fh.read(buf, 0, max, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } catch {
    return undefined;
  } finally {
    await fh?.close().catch(() => {});
  }
}

// The branch a HEAD file names, or its commit's short id when it is detached.
function headOf(text: string): Pick<GitRepo, "branch" | "head"> {
  const line = text.split("\n")[0]!.trim();
  const branch = /^ref: refs\/heads\/(.+)$/.exec(line)?.[1];
  if (branch && branch !== ".invalid") return { branch: branch.slice(0, NAME_MAX) };
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(line) ? { head: line.slice(0, 7) } : {};
}

// The checkout a folder's .git makes of it: a git folder holding HEAD, or a file naming a git folder ("gitdir: <path>"),
// which a superproject keeps in its modules (a submodule) or a repository in its worktrees (a linked worktree). The
// branch is read from the HEAD file, with no git run; one on a remote mount that does not answer makes no checkout.
async function checkout(dir: string, dotGit: "dir" | "file"): Promise<Found | undefined> {
  let gitDir = path.join(dir, ".git");
  let kind: GitRepo["kind"] = "repo";
  if (dotGit === "file") {
    const line = (await start(gitDir, GITFILE_MAX))?.split("\n")[0]!.replace(/\r$/, "");
    const to = line?.startsWith("gitdir:") ? line.slice(7).trim() : "";
    if (!to) return undefined;
    gitDir = path.resolve(dir, to);
    if (isSecretPath(gitDir)) return undefined;
    const [w, m] = [gitDir.lastIndexOf("/worktrees/"), gitDir.lastIndexOf("/modules/")];
    if (w >= 0 || m >= 0) kind = w > m ? "worktree" : "submodule";
  }
  const head = path.join(gitDir, "HEAD");
  const text = await onPath(head, () => start(head, HEAD_MAX)).catch(() => undefined);
  return text === undefined ? undefined : { kind, ...headOf(text) };
}

const dotGitOf = (e: { isDirectory(): boolean; isFile(): boolean }) => (e.isDirectory() ? "dir" : e.isFile() ? "file" : undefined);

// A folder of the look: the checkout its .git makes (below the session's folder only) and, above the last depth, the
// folders to go into.
async function readFolder(f: Folder, depth: number, mounted: (rel: string) => boolean): Promise<{ found?: Found; dirs: Folder[] }> {
  if (depth === DEPTH) {
    const st = await fs.promises.lstat(path.join(f.abs, ".git")).catch(() => undefined);
    const dotGit = st && dotGitOf(st);
    return { ...(dotGit ? { found: await checkout(f.abs, dotGit) } : {}), dirs: [] };
  }
  const list = await fs.promises.readdir(f.abs, { withFileTypes: true }).catch(() => []);
  const git = list.find((e) => e.name === ".git");
  const dotGit = depth > 0 && git ? dotGitOf(git) : undefined;
  const dirs = list
    .filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules" && !isSecretPath(path.join(f.abs, e.name)))
    .map((e) => e.name)
    .sort()
    .map((name) => ({ abs: path.join(f.abs, name), rel: f.rel ? `${f.rel}/${name}` : name, up: f }))
    .filter((d) => !mounted(d.rel));
  return { ...(dotGit ? { found: await checkout(f.abs, dotGit) } : {}), dirs };
}

function inTurns(lists: Folder[][], max: number): Folder[] {
  const out: Folder[] = [];
  for (let j = 0; lists.length && out.length < max; j++) {
    lists = lists.filter((l) => j < l.length);
    for (const l of lists) {
      if (out.length >= max) break;
      out.push(l[j]!);
    }
  }
  return out;
}

async function pool<T, R>(items: T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const work = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await run(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, work));
  return out;
}

// The session's repository (the one its folder lies in, maybe above it), then the repositories under the folder.
async function look(cwd: string): Promise<GitRepos> {
  const until = Date.now() + LOOK_MS;
  const repos: GitRepo[] = [];
  let more = false;
  const mounts = mountPoints();
  const [top, real] = await Promise.all([topOf(cwd).catch(() => undefined), fs.promises.realpath(cwd).catch(() => cwd)]);
  const mounted = (rel: string) => mounts.has(path.join(real, rel));
  if (top) {
    const st = await fs.promises.lstat(path.join(top, ".git")).catch(() => undefined);
    const dotGit = st && dotGitOf(st);
    const own = dotGit && (await checkout(top, dotGit));
    repos.push({ path: "", name: path.basename(top).slice(0, NAME_MAX), ...(own || { kind: "repo" }), session: true });
  }
  let level: Folder[] = [{ abs: cwd, rel: "" }];
  let read = 0;
  for (let depth = 0; depth <= DEPTH && level.length && !more; depth++) {
    if (read + level.length > FOLDERS_MAX) {
      level = level.slice(0, FOLDERS_MAX - read);
      more = true;
    }
    read += level.length;
    const got = await pool(level, (f) => (Date.now() < until ? readFolder(f, depth, mounted) : Promise.resolve(undefined)));
    let turns = new Map<Folder, Folder[]>();
    for (const [i, f] of level.entries()) {
      const r = got[i];
      if (!r) {
        more = true;
        continue;
      }
      if (r.found) {
        if (repos.length >= REPOS_MAX) more = true;
        else repos.push({ path: f.rel, name: path.basename(f.rel).slice(0, NAME_MAX), ...r.found });
      }
      if (r.dirs.length) turns.set(f, r.dirs);
    }
    for (let d = depth; d > 0; d--) {
      const lists = new Map<Folder, Folder[][]>();
      for (const [f, l] of turns) {
        const ls = lists.get(f.up!);
        if (ls) ls.push(l);
        else lists.set(f.up!, [l]);
      }
      turns = new Map([...lists].map(([f, ls]) => [f, inTurns(ls, FOLDERS_MAX - read + 1)]));
    }
    level = inTurns([...turns.values()], FOLDERS_MAX - read + 1);
  }
  const depthOf = (r: GitRepo) => (r.session ? -1 : r.path.split("/").length);
  repos.sort((a, b) => depthOf(a) - depthOf(b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { repos, ...(more ? { more: true } : {}) };
}

// The repositories the Git tab offers for a session's folder, from a look KEEP_MS old at most; fresh: a new look, unless
// one is under way.
export function gitRepos(cwd: string, fresh = false): Promise<GitRepos> {
  const kept = looks.get(cwd);
  if (kept && (!kept.settled || (!fresh && Date.now() - kept.at < KEEP_MS))) return kept.done;
  const l: Look = { at: Date.now(), settled: false, done: look(cwd) };
  l.done.then(
    () => (l.settled = true),
    () => looks.get(cwd) === l && looks.delete(cwd),
  );
  looks.delete(cwd);
  looks.set(cwd, l);
  for (const old of looks.keys()) {
    if (looks.size <= KEPT_MAX) break;
    looks.delete(old);
  }
  return l.done;
}

// The folder of rel, a repository the look of cwd lists, while the path still leads there through no link; one look
// more when the kept one lacks it. Undefined for anything else, a path that steps out or names the session's own.
export async function repoDir(cwd: string, rel: string): Promise<string | undefined> {
  for (const fresh of [false, true]) {
    if (!(await gitRepos(cwd, fresh)).repos.some((r) => !r.session && r.path === rel)) continue;
    const dir = path.join(cwd, rel);
    const [at, base] = await Promise.all([fs.promises.realpath(dir).catch(() => ""), fs.promises.realpath(cwd).catch(() => "")]);
    return at && base && at === path.join(base, rel) ? dir : undefined;
  }
  return undefined;
}
