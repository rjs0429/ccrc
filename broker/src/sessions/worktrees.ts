import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { claudeSettingsFile } from "../claude-settings.ts";
import type { GitFolderInfo, WorktreeRemoved, WorktreeSeen, WorktreeStatus } from "../protocol.ts";
import { suggestWorktreeName, worktreeBranch, worktreeFolder, worktreeOf } from "../worktree-names.ts";
import { LONG_MS, folderState, onPath, realPath, remoteUnder } from "./folder-state.ts";
import { startTime } from "./live.ts";

const INFO_MS = 2000;
const STATUS_MS = 10_000;
const REMOVE_MS = 60_000;
const NAMES_MAX = 200;
const IGNORED_SAMPLE = 3;
const MARKED_MS = 60_000;
const MARKED_FILES = 2000;
const MARKED_BYTES = 64 << 20;
// Repositories here are not vouched for: git runs without their hooks or fsmonitor command, takes a folder shaped like
// a git directory for a repository only as a .git, reaches no remote (each transport by name, as a repository's
// protocol.<name>.allow outranks protocol.allow), fetches nothing a partial clone lacks, and never prompts.
const TRANSPORTS = ["ext", "fd", "file", "git", "ssh", "http", "https", "ftp", "ftps"];
export const SAFE = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=",
  "-c",
  "safe.bareRepository=explicit",
  "-c",
  "protocol.allow=never",
  ...TRANSPORTS.flatMap((t) => ["-c", `protocol.${t}.allow=never`]),
];
// Has git look into a file whose size and mtime are as before but whose ctime is not, whatever the repository's config
// says; for the looks a removal rests on.
const FULL_STAT = ["-c", "core.trustctime=true", "-c", "core.checkStat=default"];
// The lock Claude Code puts on a worktree one of its sessions or agents works in.
const CLAUDE_LOCK = /^claude (?:agent|session) .{1,255} \(pid (\d{1,10})(?: start (.{1,255}))?\)$/;

// code -1: git did not finish; late: it was stopped for running past its time.
export interface Run {
  code: number;
  out: string;
  err: string;
  late?: boolean;
}

export function gitEnv(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  return { ...env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" };
}

export function git(dir: string, args: string[], ms = INFO_MS): Promise<Run> {
  return new Promise((resolve) => {
    execFile("git", [...SAFE, "-C", dir, ...args], { timeout: ms, maxBuffer: 16 << 20, env: gitEnv() }, (err, stdout, stderr) => {
      const e = err as { code?: unknown; killed?: boolean } | null;
      const code = e ? (typeof e.code === "number" ? e.code : -1) : 0;
      resolve({ code, out: String(stdout), err: String(stderr), ...(e?.killed && e.code === null ? { late: true } : {}) });
    });
  });
}

// The last line git wrote to stderr, for an error.
function gitError(r: Run, what: string): Error {
  const line = r.err.trim().split("\n").pop()?.replace(/^(fatal|error): /, "");
  return Error(`${what}: ${line || (r.code === -1 ? "git did not finish" : `exit ${r.code}`)}`);
}

// The checkout worktrees belong to: the main working tree, also from inside a linked worktree.
function mainRoot(toplevel: string, common: string): string {
  return common.endsWith("/.git") ? path.dirname(common) : toplevel;
}

// Claude Code makes worktrees through a WorktreeCreate hook, when the user's or the project's settings name one.
async function worktreeHook(dirs: string[]): Promise<boolean> {
  const files = [claudeSettingsFile(), ...[...new Set(dirs)].flatMap((d) => [path.join(d, ".claude", "settings.json"), path.join(d, ".claude", "settings.local.json")])];
  const named = async (f: string) => {
    try {
      const hooks = (JSON.parse(await fs.promises.readFile(f, "utf8")) as { hooks?: { WorktreeCreate?: unknown } }).hooks?.WorktreeCreate;
      return Array.isArray(hooks) && hooks.length > 0;
    } catch {
      return false;
    }
  };
  return (await Promise.all(files.map(named))).some(Boolean);
}

// What starting a new session in a worktree of the folder needs: whether git or a hook can make one, where, from what,
// and the names already taken. existing: worktree folders Claude Code opens again; blocked: names whose branch is left
// without its folder, which Claude Code would move to the new base.
export async function gitFolderInfo(dir: string, now = new Date()): Promise<GitFolderInfo> {
  const top = await git(dir, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]);
  if (top.code !== 0) return { repo: false, hook: await worktreeHook([dir]), suggested: suggestWorktreeName(now), existing: [], blocked: [] };
  const [toplevel, common] = top.out.trim().split("\n");
  const root = mainRoot(toplevel, common ?? "");
  const [branch, head, origin, remotes, refs] = await Promise.all([
    git(dir, ["symbolic-ref", "--short", "-q", "HEAD"]),
    git(dir, ["rev-parse", "--short", "-q", "--verify", "HEAD"]),
    git(root, ["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"]),
    git(root, ["remote"]),
    git(root, ["for-each-ref", `--count=${NAMES_MAX}`, "--format=%(refname:short)", "refs/heads/worktree-*"]),
  ]);
  const folders = (await fs.promises.readdir(path.join(root, ".claude", "worktrees"), { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory()).map((e) => e.name);
  const existing = folders.slice(0, NAMES_MAX).map((f) => f.replaceAll("+", "/"));
  const blocked = refs.out
    .split("\n")
    .filter((b) => b.startsWith("worktree-") && !folders.includes(b.slice("worktree-".length)))
    .map((b) => b.slice("worktree-".length).replaceAll("+", "/"));
  let suggested = suggestWorktreeName(now);
  for (let i = 0; i < 20 && (existing.includes(suggested) || blocked.includes(suggested)); i++) suggested = suggestWorktreeName(now);
  const hasOrigin = remotes.out.split("\n").includes("origin");
  return {
    repo: true,
    root,
    ...(branch.code === 0 && branch.out.trim() ? { branch: branch.out.trim() } : {}),
    ...(head.code === 0 && head.out.trim() ? { head: head.out.trim() } : {}),
    ...(hasOrigin ? { origin: origin.code === 0 && origin.out.trim() ? origin.out.trim() : "origin" } : {}),
    hook: await worktreeHook([dir, root]),
    suggested,
    existing,
    blocked,
  };
}

// What Claude Code keeps untracked in a checkout's .claude folder: its worktrees and local settings, or the folder as a
// whole while nothing in it is committed.
const CLAUDE_OWN = /^"?\.claude\/(?:worktrees\/.*|settings\.local\.json)?"?$/;

// The settings that blank the filter drivers the repository's own config names, for a command that reads the work tree
// (git status runs a clean filter on a file it reads again); the user's and the system's, as git-lfs's, stay. Undefined
// when git cannot list them.
export async function ownFilters(dir: string): Promise<string[] | undefined> {
  const r = await git(dir, ["config", "--includes", "-z", "--show-scope", "--name-only", "--get-regexp", "^filter\\."]);
  if (r.code === 1) return [];
  if (r.code !== 0) return undefined;
  const f = r.out.split("\0");
  const names = new Set<string>();
  for (let i = 0; i + 1 < f.length; i += 2) {
    const name = /^filter\.(.+)\.[^.]+$/.exec(f[i + 1]!)?.[1];
    if (name === undefined || ["system", "global", "command"].includes(f[i]!)) continue;
    if (name.includes("=")) return undefined;
    names.add(name);
  }
  return [...names].flatMap((n) => ["clean=", "smudge=", "process=", "required=false"].flatMap((k) => ["-c", `filter.${n}.${k}`]));
}

// git pathspecs leaving out the remote mounts in the work tree dir lies in, for git run in dir on the whole tree.
async function treeAway(dir: string): Promise<string[]> {
  if (!remoteUnder("/").length) return [];
  const r = await git(dir, ["rev-parse", "--path-format=absolute", "--show-toplevel"]);
  const top = r.code === 0 ? r.out.trim() : "";
  if (!top) return [];
  const real = await realPath(top);
  return remoteUnder(real).map((at) => `:(top,exclude,literal)${path.relative(real, at)}`);
}

// How many files git status lists in the folder's checkout, a new folder counted once; what Claude Code keeps untracked
// in .claude is left out, a committed file there that changed is not; so are the remote mounts in the work tree.
// Undefined when git cannot say soon.
export async function uncommitted(dir: string): Promise<number | undefined> {
  const off = await ownFilters(dir);
  if (!off) return undefined;
  const away = await treeAway(dir);
  const r = await git(dir, [...off, "status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=dirty", ...(away.length ? ["--", ...away] : [])]);
  return r.code === 0 ? r.out.split("\n").filter((l) => l && !(l.startsWith("?? ") && CLAUDE_OWN.test(l.slice(3)))).length : undefined;
}

// Whether the folder lies below the top of its checkout; undefined when git cannot say.
export async function belowTop(dir: string): Promise<boolean | undefined> {
  const r = await git(dir, ["rev-parse", "--show-prefix"]);
  return r.code === 0 ? r.out.trim() !== "" : undefined;
}

// The worktree a session works in as Claude Code recorded it.
export interface WorktreeState {
  worktreePath?: string;
  worktreeName?: string;
  worktreeBranch?: string;
  originalCwd?: string;
}

// The last worktree-state row of a transcript: null once the session left its worktree.
export async function worktreeState(file: string): Promise<WorktreeState | null | undefined> {
  let found: WorktreeState | null | undefined;
  try {
    const lines = readline.createInterface({ input: fs.createReadStream(file, "utf8"), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line.includes('"worktree-state"')) continue;
      try {
        const row = JSON.parse(line) as { type?: string; worktreeSession?: unknown };
        if (row.type !== "worktree-state") continue;
        const w = row.worktreeSession;
        found = w && typeof w === "object" ? (w as WorktreeState) : null;
      } catch {}
    }
  } catch {}
  return found;
}

// A worktree ccrc can look after: one Claude Code made under <root>/.claude/worktrees.
export interface WorktreeTarget {
  path: string;
  root: string;
  name: string;
  branch: string;
}

export function worktreeTarget(cwd: string, state?: WorktreeState | null): WorktreeTarget | undefined {
  const at = (state?.worktreePath && worktreeOf(state.worktreePath)) || worktreeOf(cwd);
  if (!at) return undefined;
  const branch = state?.worktreePath === at.path && state.worktreeBranch ? state.worktreeBranch : worktreeBranch(at.name);
  return { path: at.path, root: at.root, name: at.name, branch };
}

// Whether the process a lock names still runs: the same pid started at the same time.
export function lockOf(reason: string): NonNullable<WorktreeStatus["lock"]> {
  const m = CLAUDE_LOCK.exec(reason);
  if (!m) return { claude: false, alive: false, ...(reason ? { reason } : {}) };
  const started = startTime(Number(m[1]));
  return { claude: true, alive: started !== undefined && (m[2] === undefined || started === m[2]), reason };
}

interface Registered {
  head?: string;
  branch?: string;
  locked?: string;
}

async function registered(t: WorktreeTarget): Promise<Registered | undefined> {
  const r = await git(t.root, ["worktree", "list", "--porcelain"], STATUS_MS);
  if (r.code !== 0) throw gitError(r, "git worktree list failed");
  const want = new Set([t.path, await realPath(t.path)]);
  for (const entry of r.out.split("\n\n")) {
    const lines = entry.split("\n");
    const at = lines.find((l) => l.startsWith("worktree "))?.slice("worktree ".length);
    if (!at || !(want.has(at) || want.has(await realPath(at)))) continue;
    const head = lines.find((l) => l.startsWith("HEAD "))?.slice(5);
    const branch = lines.find((l) => l.startsWith("branch "))?.slice(7).replace(/^refs\/heads\//, "");
    const locked = lines.find((l) => l === "locked" || l.startsWith("locked "));
    return { ...(head ? { head } : {}), ...(branch ? { branch } : {}), ...(locked !== undefined ? { locked: locked.slice(6).trim() } : {}) };
  }
  return undefined;
}

async function count(root: string, revs: string[]): Promise<number> {
  const r = await git(root, ["rev-list", "--count", ...revs], STATUS_MS);
  if (r.code !== 0) throw gitError(r, "git rev-list failed");
  return Number(r.out.trim()) || 0;
}

// Commits of `ref` that no other branch and no remote has, `own` left out of the others.
const onlyHere = (root: string, ref: string, own: string) => count(root, [ref, "--not", `--exclude=${own}`, "--branches", "--remotes"]);

async function branchExists(root: string, branch: string): Promise<boolean> {
  return (await git(root, ["rev-parse", "-q", "--verify", `refs/heads/${branch}`])).code === 0;
}

// Of the paths git status lists as ignored, those a removal loses: a link goes by itself and what it leads to stays.
async function notLinks(dir: string, listed: string[]): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < listed.length; i += 256) {
    const part = listed.slice(i, i + 256);
    const links = await Promise.all(part.map((p) => !p.endsWith("/") && fs.promises.lstat(path.join(dir, p)).then((s) => s.isSymbolicLink(), () => false)));
    out.push(...part.filter((_, j) => !links[j]));
  }
  return out;
}

// A tracked file marked skip-worktree or assume-unchanged, as the worktree holds it; st is undefined when it cannot be
// looked at.
interface Marked {
  mode: string;
  oid: string;
  file: Buffer;
  st?: fs.Stats;
}

// The folder whose mount's lane a call on a marked file is made on: lstat, readlink and an O_NOFOLLOW open stop at the
// file's own name, so a link in the folders on its way decides where the call goes.
const laneOf = (file: Buffer) => path.dirname(file.toString());

// What lstat says of a file: null when nothing is there, undefined when it cannot be looked at, as on a remote mount
// that does not answer.
async function look(file: Buffer): Promise<fs.Stats | null | undefined> {
  try {
    return await onPath(laneOf(file), () => fs.promises.lstat(file));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? null : undefined;
  }
}

// The path of an ls-files -v -s record ("<tag> <mode> <object> <stage>\t<path>") in the worktree.
const fileOf = (dir: string, rec: Buffer) => Buffer.concat([Buffer.from(`${dir}/`), rec.subarray(rec.indexOf(9) + 1)]);

// The file of such a record when the worktree holds something at its path; one gone loses nothing.
async function marked(dir: string, rec: Buffer): Promise<Marked | undefined> {
  const [, mode = "", oid = ""] = rec.subarray(0, rec.indexOf(9)).toString("latin1").split(" ");
  const file = fileOf(dir, rec);
  const st = await look(file);
  return st === null ? undefined : { mode, oid, file, st };
}

// Whether a marked file holds other bytes than its object, hashed as git hashes a blob, with no filter run. One that
// cannot be read, reads to another length than its size, or is past the files and bytes left to read, counts.
async function differs(m: Marked, left: { files: number; bytes: number }): Promise<boolean> {
  const link = m.mode === "120000";
  if (!m.st || link !== m.st.isSymbolicLink() || (!link && !m.st.isFile())) return true;
  if (--left.files < 0 || (link && (left.bytes -= m.st.size) < 0)) return true;
  const lane = laneOf(m.file);
  const ino = m.st.ino;
  let data: Buffer | undefined;
  if (link) data = await onPath(lane, () => fs.promises.readlink(m.file, { encoding: "buffer" })).catch(() => undefined);
  else {
    const read = async () => {
      const fh = await fs.promises.open(m.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        const st = await fh.stat();
        return st.isFile() && st.ino === ino && (left.bytes -= st.size) >= 0 ? await readSized(fh, st.size) : undefined;
      } finally {
        await fh.close();
      }
    };
    data = await onPath(lane, read, LONG_MS).catch(() => undefined);
  }
  if (!data) return true;
  return createHash(m.oid.length === 64 ? "sha256" : "sha1").update(`blob ${data.length}\0`).update(data).digest("hex") !== m.oid;
}

// The bytes of an open file when it holds just `size` of them, read no further than one past.
async function readSized(fh: fs.promises.FileHandle, size: number): Promise<Buffer | undefined> {
  const buf = Buffer.alloc(size + 1);
  let n = 0;
  for (;;) {
    const { bytesRead } = await fh.read(buf, n, buf.length - n, null);
    n += bytesRead;
    if (!bytesRead || n === buf.length) return n === size ? buf.subarray(0, n) : undefined;
  }
}

// What git status passes over and a removal loses too. changed: tracked files marked skip-worktree or assume-unchanged
// (tag "S" or a lower-case one of ls-files -v) that the worktree holds otherwise than the index; submodules: whether one
// was checked out in it, by the two signs git worktree remove goes by.
async function passedOver(dir: string): Promise<{ changed: number; submodules: boolean }> {
  const modules = await git(dir, ["rev-parse", "--path-format=absolute", "--git-path", "modules"]);
  if (modules.code !== 0) throw gitError(modules, "git rev-parse failed");
  let submodules = (await look(Buffer.from(modules.out.trim()))) !== null;
  const child = spawn("git", [...SAFE, "-C", dir, "ls-files", "-v", "-s", "-z"], { stdio: ["ignore", "pipe", "ignore"], env: gitEnv(), timeout: MARKED_MS });
  const ended = new Promise<number | null>((resolve) => {
    child.on("error", () => resolve(-1));
    child.on("close", (code) => resolve(code));
  });
  const left = { files: MARKED_FILES, bytes: MARKED_BYTES };
  let n = 0;
  let rest = Buffer.alloc(0);
  for await (const chunk of child.stdout) {
    const buf = Buffer.concat([rest, chunk as Buffer]);
    const recs: Buffer[] = [];
    const gitlinks: Buffer[] = [];
    let start = 0;
    for (let end = buf.indexOf(0); end >= 0; end = buf.indexOf(0, start)) {
      const tag = buf[start]!;
      const rec = buf.subarray(start, end);
      if (rec.toString("latin1", 2, 8) === "160000") gitlinks.push(rec);
      else if (tag === 0x53 || (tag >= 0x61 && tag <= 0x7a)) recs.push(rec);
      start = end + 1;
    }
    rest = buf.subarray(start);
    for (const m of await Promise.all(recs.map((r) => marked(dir, r)))) if (m && (await differs(m, left))) n++;
    for (const l of gitlinks) submodules ||= (await look(Buffer.concat([fileOf(dir, l), Buffer.from("/.git")]))) !== null;
  }
  if ((await ended) !== 0) throw Error("git ls-files failed");
  return { changed: n, submodules };
}

// The status, and the detached HEAD the worktree's own branch is set to before removal so that commits no branch has
// stay on it. That is done only when the branch holds nothing the HEAD lacks and no other branch or remote has.
async function inspect(t: WorktreeTarget): Promise<{ st: WorktreeStatus; keep?: string }> {
  const state = await folderState(t.path);
  if (state === "slow") throw Error("folder is not responding");
  const exists = state === "ok";
  const reg = await registered(t);
  const own = await branchExists(t.root, t.branch);
  let changed = 0;
  let submodules = false;
  let ignoredPaths: string[] = [];
  if (exists && reg) {
    const off = await ownFilters(t.path);
    if (!off) throw Error("git config failed");
    const r = await git(t.path, [...off, ...FULL_STAT, "status", "--porcelain", "-z", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=dirty"], STATUS_MS);
    if (r.code !== 0) throw gitError(r, "git status failed");
    const listed: string[] = [];
    const entries = r.out.split("\0");
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i] ?? "";
      if (e.startsWith("!! ")) listed.push(e.slice(3));
      else if (e) {
        changed++;
        // A rename or a copy names the path it came from next.
        if (/^(?:[RC].|.[RC]) /.test(e)) i++;
      }
    }
    ignoredPaths = await notLinks(t.path, listed);
    const over = await passedOver(t.path);
    changed += over.changed;
    submodules = over.submodules;
  }
  const detached = reg?.head && !reg.branch ? reg.head : undefined;
  const loose = detached ? await count(t.root, [detached, "--not", "--branches", "--remotes"]) : 0;
  const movable = loose > 0 && (!own || (await count(t.root, [`refs/heads/${t.branch}`, "--not", detached!, `--exclude=${t.branch}`, "--branches", "--remotes"])) === 0);
  const keep = movable ? detached : undefined;
  const commits = keep ? await onlyHere(t.root, keep, t.branch) : own ? await onlyHere(t.root, `refs/heads/${t.branch}`, t.branch) : 0;
  const ignored = (await git(t.root, ["check-ignore", "-q", `.claude/worktrees/${worktreeFolder(t.name)}`])).code === 0;
  const st: WorktreeStatus = {
    path: t.path,
    name: t.name,
    root: t.root,
    ...(own || keep ? { branch: t.branch } : {}),
    ...(reg?.branch && reg.branch !== t.branch ? { checkedOut: reg.branch } : {}),
    exists,
    registered: Boolean(reg),
    changed,
    commits,
    ...(ignoredPaths.length ? { ignoredFiles: ignoredPaths.length, ignoredSample: ignoredPaths.slice(0, IGNORED_SAMPLE) } : {}),
    ...(loose && !keep ? { stranded: loose } : {}),
    ...(submodules ? { submodules } : {}),
    ...(reg?.locked !== undefined ? { lock: lockOf(reg.locked) } : {}),
    ignored,
  };
  return { st, ...(keep ? { keep } : {}) };
}

// The worktree as it is now; `running` is the caller's to fill in.
export async function worktreeStatus(t: WorktreeTarget): Promise<WorktreeStatus> {
  return (await inspect(t)).st;
}

// Removes the worktree, lifting Claude Code's lock once its process has ended (any other lock keeps it). Changed and
// ignored files, and commits only its own branch holds, need `discard`: the files go, the branch stays while it holds
// such commits, and no other branch is touched. `seen`, the counts the user agreed on, refuses once they differ.
export async function removeWorktree(t: WorktreeTarget, discard: boolean, seen?: WorktreeSeen): Promise<WorktreeRemoved> {
  const { st, keep } = await inspect(t);
  if (st.exists && !st.registered) throw Error(`not a registered worktree: ${t.path}`);
  if (st.lock && !st.lock.claude) throw Error(st.lock.reason ? `worktree is locked: ${st.lock.reason}` : "worktree is locked");
  if (st.lock?.alive) throw Error("worktree is in use");
  if (st.stranded) throw Error("worktree has commits on no branch");
  if (st.submodules) throw Error("worktree has submodules checked out");
  if (seen !== undefined && (seen?.changed !== st.changed || seen.commits !== st.commits || (seen.ignoredFiles === 0 && st.ignoredFiles))) {
    throw Error("worktree changed since it was shown");
  }
  if ((st.changed || st.commits || st.ignoredFiles) && !discard) throw Error("worktree has work to keep");
  if (keep) {
    const r = await git(t.root, ["branch", "-f", t.branch, keep], STATUS_MS);
    if (r.code !== 0) throw gitError(r, "git branch failed");
  }
  if (st.lock) {
    const r = await git(t.root, ["worktree", "unlock", t.path], STATUS_MS);
    if (r.code !== 0) throw gitError(r, "git worktree unlock failed");
  }
  if (st.registered) {
    const r = await git(t.root, [...FULL_STAT, "worktree", "remove", ...(st.changed ? ["--force"] : []), t.path], REMOVE_MS);
    if (r.code !== 0) throw gitError(r, "git worktree remove failed");
  }
  const own = await branchExists(t.root, t.branch);
  let kept = false;
  let commits = 0;
  if (own) {
    commits = await onlyHere(t.root, `refs/heads/${t.branch}`, t.branch);
    kept = commits > 0 || (await git(t.root, ["branch", "-D", t.branch], STATUS_MS)).code !== 0;
  }
  return {
    path: t.path,
    ...(own ? { branch: t.branch } : {}),
    branchKept: kept,
    commits,
    discarded: st.changed,
    ...(st.ignoredFiles ? { ignoredFiles: st.ignoredFiles } : {}),
    ...(st.checkedOut ? { checkedOut: st.checkedOut } : {}),
  };
}
