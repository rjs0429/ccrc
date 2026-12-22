import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Access } from "./file-scope.ts";
import { LIST_PAGE, LIST_SCAN, SEARCH_MAX, SEARCH_MS, type FileHit, type FileSearch, type FolderListing, type ListEntry } from "./protocol.ts";
import { ReadError, fenceOf, fences, folderEntries, inside, isSecretFolder, isSecretPath, scopedPath, statsOf } from "./sessions/file-read.ts";
import { indexedFiles, rankFiles } from "./sessions/files.ts";
import { PathSlow, fsOn, gitAway, onPath, remoteUnder } from "./sessions/folder-state.ts";
import { SAFE, git, gitEnv, ownFilters } from "./sessions/worktrees.ts";

const GIT_MS = 3000;
const IGNORE_BATCH = 500;
const NAMES = new Intl.Collator(undefined, { numeric: true });
// A search without git reads files up to SCAN_FILE_BYTES, and SCAN_BYTES in all.
const SCAN_FILE_BYTES = 1_000_000;
const SCAN_BYTES = 64_000_000;
const HIT_TEXT = 240;
const LINE_MAX = 64 * 1024;

type Mark = NonNullable<ListEntry["git"]>;

interface Found {
  name: string;
  dir: boolean;
  link: boolean;
  away: boolean;
  slow?: boolean;
}

interface RealScope {
  roots: string[];
  files: string[];
  fenced: string[];
}

const secret = (p: string, dir: boolean): boolean => (dir ? isSecretFolder(p) : isSecretPath(p));

// The real paths of what opens here; one on a mount that does not answer is left out.
async function realScope(a: Access): Promise<RealScope> {
  const real = async (list: string[]) => (await Promise.all(list.map((p) => fsOn.realpath(p).catch(() => undefined)))).filter((p): p is string => p !== undefined);
  return { roots: await real(a.roots), files: await real(a.files), fenced: await fences() };
}

const opens = (s: RealScope, real: string, dir: boolean): boolean => {
  const fence = fenceOf(real, s.fenced);
  return s.roots.some((r) => (inside(real, r) || (dir && real === r)) && (!fence || inside(r, fence))) || (!dir && !fence && s.files.includes(real));
};

// The real folder at `abs` when it opens here and is not secret.
async function openFolder(abs: string, a: Access): Promise<string> {
  if (isSecretFolder(abs)) throw new ReadError("denied");
  const real = await scopedPath(abs, a.roots, [], true);
  if (isSecretFolder(real)) throw new ReadError("denied");
  return real;
}

// A page of a folder's entries (FolderListing). Secret files and folders, links to them and .git are left out; a link
// that leads outside what opens here, nowhere, or to a mount that does not answer (slow too) shows as away.
export async function listPage(abs: string, a: Access, from = 0): Promise<FolderListing> {
  const real = await openFolder(abs, a);
  const names = folderEntries(real);
  const scope = await realScope(a);
  const found: Found[] = [];
  let capped = false;
  for await (const e of names) {
    if (e.name === ".git" || secret(path.join(real, e.name), e.isDirectory()) || secret(path.join(abs, e.name), e.isDirectory())) continue;
    if (found.length >= LIST_SCAN) {
      capped = true;
      break;
    }
    if (!e.isSymbolicLink()) {
      found.push({ name: e.name, dir: e.isDirectory(), link: false, away: false });
      continue;
    }
    let slow = false;
    const failed = (err: unknown): undefined => {
      slow ||= err instanceof PathSlow;
      return undefined;
    };
    const target = await fsOn.realpath(path.join(real, e.name)).catch(failed);
    const st = target ? await fsOn.stat(target).catch(failed) : undefined;
    const isDir = Boolean(st?.isDirectory());
    if (target && (secret(target, isDir) || secret(path.join(abs, e.name), isDir))) continue;
    found.push({ name: e.name, dir: isDir, link: true, away: !st || !opens(scope, target!, isDir), slow });
  }
  found.sort((x, y) => Number(y.dir) - Number(x.dir) || NAMES.compare(x.name, y.name));
  const page = found.slice(from, from + LIST_PAGE);
  const [stats, marks] = await Promise.all([
    statsOf(
      page.map((f) => path.join(real, f.name)),
      page.map((f) => f.link),
    ),
    gitMarks(real, page),
  ]);
  const entries = page.map((f, i): ListEntry => {
    const st = stats[i];
    const mark = marks.ignored.has(f.name) ? undefined : (marks.marks.get(f.name) ?? marks.all);
    return {
      name: f.name,
      dir: f.dir,
      size: st?.isFile() ? st.size : 0,
      mtime: st ? Math.round(st.mtimeMs) : 0,
      ...(f.link ? { link: true as const } : {}),
      ...(f.away ? { away: true as const } : {}),
      ...(f.slow ? { slow: true as const } : {}),
      ...(marks.ignored.has(f.name) ? { ignored: true as const } : {}),
      ...(mark ? { git: mark } : {}),
    };
  });
  return {
    path: abs,
    entries,
    total: found.length,
    ...(from + LIST_PAGE < found.length ? { next: from + LIST_PAGE } : {}),
    ...(capped ? { capped: true as const } : {}),
    ...(marks.repo ? { repo: true as const } : {}),
  };
}

const RANK: Record<Mark, number> = { M: 3, A: 2, U: 1 };

// What git says of a page's entries: changed, added or not tracked (a folder by what lies under it, a submodule by its
// commit; all: the folder listed lies in one not tracked) and ignored. Nothing when git is slow or the folder lies in
// no work tree.
async function gitMarks(real: string, page: Found[]): Promise<{ repo: boolean; marks: Map<string, Mark>; all?: Mark; ignored: Set<string> }> {
  const marks = new Map<string, Mark>();
  const top = await git(real, ["rev-parse", "--show-toplevel"], GIT_MS);
  const root = top.code === 0 ? top.out.trim() : "";
  if (!root) return { repo: false, marks, ignored: new Set() };
  const away = remoteUnder(real).map((at) => path.relative(real, at));
  const status = ownFilters(real).then((off) => (off ? git(real, [...off, "status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=dirty", "--", ".", ...gitAway(real)], GIT_MS) : undefined));
  const [st, ignored] = await Promise.all([status, ignoredNames(real, page.map((f) => f.name).filter((n) => !away.includes(n)))]);
  let all: Mark | undefined;
  const records = st?.code === 0 ? st.out.split("\0") : [];
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (r.length < 4) continue;
    const xy = r.slice(0, 2);
    if (xy.includes("R") || xy.includes("C")) i++;
    const mark: Mark = xy === "??" ? "U" : xy[0] === "A" ? "A" : "M";
    const at = path.resolve(root, r.slice(3));
    const rel = path.relative(real, at);
    if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`)) {
      if (mark === "U" && (at === real || inside(real, at))) all = "U";
      continue;
    }
    const name = rel.split(path.sep)[0];
    const had = marks.get(name);
    if (!had || RANK[mark] > RANK[had]) marks.set(name, mark);
  }
  return { repo: true, marks, ...(all ? { all } : {}), ignored };
}

// The names .gitignore leaves out, asked as ./name so a leading colon is no pathspec magic.
async function ignoredNames(real: string, names: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < names.length; i += IGNORE_BATCH) {
    const r = await git(real, ["-c", "core.quotePath=false", "check-ignore", "--", ...names.slice(i, i + IGNORE_BATCH).map((n) => `./${n}`)], GIT_MS);
    if (r.code === 1) continue;
    if (r.code !== 0) break;
    for (const line of r.out.split("\n")) if (line) out.add(unquote(line).replace(/^\.\//, ""));
  }
  return out;
}

const ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };

// A path as git writes one holding a control character, a quote or a backslash: in quotes, C escapes, bytes in octal.
export function unquote(s: string): string {
  if (s.length < 2 || !s.startsWith('"') || !s.endsWith('"')) return s;
  const raw = Buffer.from(s.slice(1, -1), "utf8");
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== 0x5c || i + 1 >= raw.length) {
      bytes.push(raw[i]);
      continue;
    }
    const c = String.fromCharCode(raw[++i]);
    if (c in ESCAPES) bytes.push(ESCAPES[c]);
    else if (/[0-7]/.test(c)) {
      bytes.push(parseInt(raw.subarray(i, i + 3).toString("latin1"), 8));
      i += 2;
    } else bytes.push(raw[i]);
  }
  return Buffer.from(bytes).toString("utf8");
}

// A line's text around where the search found it.
function around(text: string, at: number): string {
  if (text.length <= HIT_TEXT) return text;
  const start = Math.max(0, Math.min(at - HIT_TEXT / 3, text.length - HIT_TEXT));
  return text.slice(start, start + HIT_TEXT);
}

interface Raw {
  rel: string;
  line?: number;
  text?: string;
}

// Files under a folder by name or by a line's text, case aside (FileSearch): within git, the files it lists that
// .gitignore does not leave out; elsewhere a bounded walk (indexedFiles) that follows no links. A hit shows only when
// neither its path nor the real file it leads to is secret and that file lies in what opens here.
export async function searchFolder(abs: string, a: Access, q: string, mode: "name" | "text"): Promise<FileSearch> {
  const real = await openFolder(abs, a);
  if (!(await fsOn.stat(real)).isDirectory()) throw new ReadError("invalid");
  const deadline = Date.now() + SEARCH_MS;
  const found = mode === "name" ? await byName(real, q) : (await inWorkTree(real)) ? await grep(real, q, deadline) : await scan(real, q, deadline);
  const scope = await realScope(a);
  const hits: FileHit[] = [];
  let i = 0;
  for (; i < found.hits.length && hits.length < SEARCH_MAX; i++) {
    const h = found.hits[i];
    const p = path.join(real, h.rel);
    if (secret(p, false) || secret(path.join(abs, h.rel), false) || h.rel.split("/").includes(".git")) continue;
    const target = await fsOn.realpath(p).catch(() => undefined);
    if (!target || secret(target, true) || !opens(scope, target, false)) continue;
    hits.push({ path: path.join(abs, h.rel), ...(h.line !== undefined ? { line: h.line } : {}), ...(h.text !== undefined ? { text: h.text } : {}) });
  }
  return { hits, ...(found.more || i < found.hits.length ? { more: true as const } : {}), ...(found.slow ? { slow: true as const } : {}) };
}

interface Hits {
  hits: Raw[];
  more?: boolean;
  slow?: boolean;
}

// The "@" listing ranked against the name, compared in one Unicode form.
async function byName(real: string, q: string): Promise<Hits> {
  const files = await indexedFiles(real);
  const byForm = new Map<string, string>();
  for (const f of files) if (!byForm.has(f.normalize("NFC"))) byForm.set(f.normalize("NFC"), f);
  const ranked = rankFiles([...byForm.keys()], q.normalize("NFC"));
  return { hits: ranked.slice(0, SEARCH_MAX * 2).map((f) => ({ rel: byForm.get(f)! })), more: ranked.length > SEARCH_MAX };
}

async function inWorkTree(real: string): Promise<boolean> {
  const r = await git(real, ["rev-parse", "--is-inside-work-tree"], GIT_MS);
  return r.code === 0 && r.out.trim() === "true";
}

// The settings that change what git grep prints, or keep it from searching untracked files.
const GREP_CONFIG = ["core.quotePath", "grep.fullName", "grep.column", "submodule.recurse"].flatMap((k) => ["-c", `${k}=false`]);

// git grep, read as it comes and stopped once it found more than a page could show or the time is up.
function grep(real: string, q: string, deadline: number): Promise<Hits> {
  return new Promise((resolve) => {
    const hits: Raw[] = [];
    let rest = "";
    let settled = false;
    const child = spawn("git", [...SAFE, ...GREP_CONFIG, "-C", real, "grep", "-n", "-I", "-i", "-F", "-z", "--untracked", "--no-color", "-e", q, "--", ".", ...gitAway(real)], {
      stdio: ["ignore", "pipe", "ignore"],
      env: gitEnv(),
    });
    const finish = (more: boolean, slow: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      resolve({ hits, more, slow });
    };
    const timer = setTimeout(() => finish(false, true), Math.max(0, deadline - Date.now()));
    const needle = q.toLowerCase();
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      const lines = (rest + chunk).split("\n");
      rest = (lines.pop() ?? "").slice(0, LINE_MAX);
      for (const l of lines) {
        const [rel, n, ...parts] = l.split("\0");
        if (n === undefined || !rel) continue;
        const text = parts.join("\0");
        hits.push({ rel, line: Number(n), text: around(text, text.toLowerCase().indexOf(needle)) });
        if (hits.length > SEARCH_MAX * 2) return finish(true, false);
      }
    });
    child.on("error", () => finish(false, false));
    child.on("close", () => finish(false, false));
  });
}

// A bounded read of the regular files under a folder outside git, opened without waiting on a pipe, skipping those that
// look binary.
async function scan(real: string, q: string, deadline: number): Promise<Hits> {
  const hits: Raw[] = [];
  const needle = q.normalize("NFC").toLowerCase();
  let read = 0;
  for (const rel of await indexedFiles(real)) {
    if (Date.now() > deadline || read > SCAN_BYTES) return { hits, slow: true };
    const p = path.join(real, rel);
    if (isSecretPath(p)) continue;
    let data: Buffer;
    try {
      const fh = await onPath(p, () => fs.promises.open(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK));
      try {
        const st = await onPath(p, () => fh.stat());
        if (!st.isFile() || st.size > SCAN_FILE_BYTES) continue;
        data = await fh.readFile();
      } finally {
        await fh.close();
      }
    } catch (e) {
      if (e instanceof PathSlow) return { hits, slow: true };
      continue;
    }
    read += data.length;
    if (data.subarray(0, 8000).includes(0)) continue;
    const text = data.toString("utf8").normalize("NFC");
    const lines = text.split("\n");
    const lower = text.toLowerCase().split("\n");
    for (let i = 0; i < lines.length; i++) {
      const at = lower[i].indexOf(needle);
      if (at < 0) continue;
      hits.push({ rel, line: i + 1, text: around(lines[i].replace(/\r$/, ""), at) });
      if (hits.length > SEARCH_MAX * 2) return { hits, more: true };
    }
  }
  return { hits };
}
