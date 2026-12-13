import fs from "node:fs";
import path from "node:path";
import { paths, runtimeSocket, tempPaths } from "../paths.ts";
import { FOLDER_MAX, type FileKind, type FolderEntry } from "../protocol.ts";
import { indexedFiles } from "./files.ts";
import { PathSlow, fsOn, onPath, pathSlow, remoteAt, remoteMount } from "./folder-state.ts";
import { inside, isSecretPath } from "./secret-paths.ts";

export { inside, isSecretPath };

// What Claude Code's read_file allows at most, and what the viewer reads of a text file.
export const MAX_BINARY_BYTES = 10_000_000;
export const MAX_TEXT_BYTES = 1_000_000;
const MAX_HREF = 4096;
const SNIFF_CHARS = 8000;
// The names a folder list sorts before it keeps FOLDER_MAX; past them it only says there are more.
const FOLDER_SCAN = 20_000;
const STATS_MS = 2000;
const NAME_ORDER = new Intl.Collator(undefined, { numeric: true });

// path_slow: the path lies on a mount that does not answer; too_deep: it has more than PATH_PARTS_MAX parts.
export type ReadErrorCode = "invalid" | "not_found" | "denied" | "too_large" | "path_slow" | "too_deep" | "failed";

export const READ_STATUS: Record<ReadErrorCode, number> = { invalid: 400, not_found: 404, denied: 403, too_large: 413, path_slow: 503, too_deep: 400, failed: 502 };
// The most of a path an audit line keeps.
export const LOGGED_PATH_MAX = 1024;
// The most parts a path the phone names may have, as the checks of a path look at each folder above it.
export const PATH_PARTS_MAX = 128;
export const tooDeep = (p: string): boolean => p.split("/").filter(Boolean).length > PATH_PARTS_MAX;

export class ReadError extends Error {
  readonly code: ReadErrorCode;

  constructor(code: ReadErrorCode, message: string = code) {
    super(message);
    this.code = code;
  }
}

export interface LinkTarget {
  path: string;
  line?: number;
  endLine?: number;
  heading?: string;
}

export interface Resolved {
  abs: string;
  fallback?: "parent" | "suffix";
}

export interface FileContents {
  contents: string;
  absPath?: string;
  truncated: boolean;
  base64: boolean;
}

const decode = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

const lineNo = (s: string | undefined): number | undefined => {
  const n = s === undefined ? NaN : Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

// A link in Claude's answer as a path and an anchor: relative or absolute paths, file:// URLs,
// percent-encoding, #L42, #L42-L50, :42, :42:7 and #heading. Other URL schemes are not files.
export function parseLink(href: string): LinkTarget | undefined {
  let s = href.trim();
  let hash = "";
  if (!s || s.length > MAX_HREF || s.includes("\0")) return undefined;
  if (/^file:/i.test(s)) {
    let u: URL;
    try {
      u = new URL(s);
    } catch {
      return undefined;
    }
    if (u.host && u.host !== "localhost") return undefined;
    hash = u.hash.slice(1);
    s = decode(u.pathname);
  } else {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^(javascript|data|mailto|tel|blob|vbscript|about):/i.test(s)) return undefined;
    const at = s.indexOf("#");
    if (at !== -1) {
      hash = s.slice(at + 1);
      s = s.slice(0, at);
    }
    s = decode(s);
  }
  const out: LinkTarget = { path: s };
  const setLines = (from?: string, to?: string) => {
    const line = lineNo(from);
    const end = lineNo(to);
    if (line) out.line = line;
    if (line && end && end >= line) out.endLine = end;
  };
  const range = /^L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i.exec(hash) ?? /^(\d+)(?:-(\d+))?$/.exec(hash);
  if (range) setLines(range[1], range[2]);
  else if (hash) out.heading = decode(hash);
  const m = out.line ? null : /^(.+?):(\d+)(?::\d+)?(?:-(\d+))?$/.exec(s);
  if (m) {
    out.path = m[1];
    setLines(m[2], m[3]);
  }
  if (out.path === "~" || out.path.startsWith("~/")) out.path = path.join(paths.home, out.path.slice(1));
  return out.path && !out.path.includes("\0") ? out : undefined;
}

// What p leads to, through its mount's lane; undefined when nothing is there. Throws PathSlow.
const statOf = (p: string): Promise<fs.Stats | undefined> =>
  fsOn.stat(p).catch((e: unknown) => {
    if (e instanceof PathSlow) throw e;
    return undefined;
  });

async function isFile(p: string): Promise<boolean> {
  return Boolean((await statOf(p))?.isFile());
}

async function isFileOrFolder(p: string): Promise<boolean> {
  const st = await statOf(p);
  return Boolean(st && (st.isFile() || st.isDirectory()));
}

// Finds the file or folder a link means. Relative links try each base in turn; when none has it, the
// leading ./ and ../ are dropped, and then a file under a root whose path ends with the link's last
// segments counts if it is the only one. A path too deep for the checks counts for nothing.
export async function resolveLink(p: string, bases: string[], roots: string[], index = indexedFiles): Promise<Resolved | undefined> {
  const absolute = path.isAbsolute(p);
  for (const t of absolute ? [path.resolve(p)] : bases.map((b) => path.resolve(b, p))) {
    if (!tooDeep(t) && (await isFileOrFolder(t))) return { abs: t };
  }
  const segs = p.split(/[\\/]+/).filter(Boolean);
  if (!absolute) {
    let i = 0;
    while (i < segs.length && (segs[i] === "." || segs[i] === "..")) i++;
    if (i > 0 && i < segs.length) {
      for (const b of bases) {
        const t = path.join(b, ...segs.slice(i));
        if (!tooDeep(t) && (await isFileOrFolder(t))) return { abs: t, fallback: "parent" };
      }
    }
  }
  const last = Math.max(segs.lastIndexOf("."), segs.lastIndexOf(".."));
  const tail = segs.slice(last + 1);
  if (tail.length < 2) return undefined;
  const lists = await Promise.all(roots.map(async (r) => ({ root: r, files: await index(r).catch(() => [] as string[]) })));
  for (let n = tail.length; n >= 2; n--) {
    const suffix = tail.slice(-n).join("/");
    const found = new Set<string>();
    for (const { root, files } of lists) {
      for (const f of files) if (f === suffix || f.endsWith(`/${suffix}`)) found.add(path.join(root, f));
    }
    if (found.size > 1) return undefined;
    if (found.size === 1) {
      const abs = [...found][0];
      return !tooDeep(abs) && (await isFile(abs)) ? { abs, fallback: "suffix" } : undefined;
    }
  }
  return undefined;
}

// The real path when it lies inside one of the roots, or is one of `files`, after links are resolved on both sides.
// A folder may also be a root itself. A root or file on a mount that does not answer counts for nothing, and a path on
// one is refused as path_slow.
export async function scopedPath(abs: string, roots: string[], files: string[] = [], folder = false): Promise<string> {
  let real: string;
  try {
    real = await fsOn.realpath(abs);
  } catch (e) {
    throw new ReadError(e instanceof PathSlow ? "path_slow" : "not_found");
  }
  if (await inScope(real, roots, files, folder)) return real;
  throw new ReadError("denied", `read denied: ${abs}`);
}

async function inScope(real: string, roots: string[], files: string[], folder = false): Promise<boolean> {
  if (await withinRoots(real, roots, folder)) return true;
  if (fenceOf(real, await fences())) return false;
  for (const f of files) if ((await fsOn.realpath(f).catch(() => undefined)) === real) return true;
  return false;
}

// ccrc's runtime folder and the folders temporary sessions live under, as real paths: a path in one opens only from a
// root inside the innermost one holding it (fenceOf), as a temporary session's own folder is, never from a wider root
// or as a single file.
export async function fences(): Promise<string[]> {
  return Promise.all([path.dirname(runtimeSocket("_")), tempPaths.memory, tempPaths.disk].map((p) => fsOn.realpath(p).catch(() => path.resolve(p))));
}

export const fenceOf = (real: string, fenced: string[]): string | undefined =>
  fenced.filter((f) => real === f || inside(real, f)).sort((a, b) => b.length - a.length)[0];

// Whether a real path lies inside one of the roots (or is one, for a folder).
export async function withinRoots(real: string, roots: string[], orRoot = false): Promise<boolean> {
  const fence = fenceOf(real, await fences());
  for (const r of roots) {
    const root = await fsOn.realpath(r).catch(() => undefined);
    if (root && (inside(real, root) || (orRoot && real === root)) && (!fence || inside(root, fence))) return true;
  }
  return false;
}

// Whether a real path lies in one of the fences where none of the roots opens it.
export async function fencedOff(real: string, roots: string[]): Promise<boolean> {
  return fenceOf(real, await fences()) !== undefined && !(await withinRoots(real, roots, true));
}

// Whether a path as written lies in one of the roots (or is one) or is one of `files`, links left as they are.
export const lexicallyWithin = (p: string, roots: string[], files: string[] = []): boolean => roots.some((r) => inside(p, r) || p === r) || files.includes(p);

// A folder whose every file would be secret is itself refused.
export const isSecretFolder = (p: string): boolean => isSecretPath(p) || isSecretPath(path.join(p, "_"));

// The entries of a folder inside the roots, folders first and then by name, without hidden or secret ones or links to
// secrets; the first FOLDER_MAX of those found among the first `scan` names.
export async function listFolder(abs: string, roots: string[], scan = FOLDER_SCAN): Promise<{ entries: FolderEntry[]; more: boolean }> {
  if (isSecretFolder(abs)) throw new ReadError("denied", `read denied: ${abs}`);
  const real = await scopedPath(abs, roots, [], true);
  if (isSecretFolder(real)) throw new ReadError("denied", `read denied: ${abs}`);
  const found: { name: string; dir: boolean; link: boolean }[] = [];
  let more = false;
  for await (const e of folderEntries(real)) {
    if (e.name.startsWith(".") || isSecretPath(path.join(real, e.name))) continue;
    const target = e.isSymbolicLink() ? await fsOn.realpath(path.join(real, e.name)).catch(() => undefined) : undefined;
    if (target && isSecretFolder(target)) continue;
    if (found.length >= scan) {
      more = true;
      break;
    }
    const dirLink = target !== undefined && (await fsOn.stat(target).then((s) => s.isDirectory(), () => false));
    found.push({ name: e.name, dir: e.isDirectory() || dirLink, link: e.isSymbolicLink() });
  }
  found.sort((a, b) => Number(b.dir) - Number(a.dir) || NAME_ORDER.compare(a.name, b.name));
  const shown = found.slice(0, FOLDER_MAX);
  const stats = await statsOf(
    shown.map((e) => path.join(real, e.name)),
    shown.map((e) => e.link),
  );
  const entries = shown.map(({ name, dir }, i) => {
    const st = stats[i];
    return { name, dir, size: st?.isFile() ? st.size : 0, mtime: st ? Math.round(st.mtimeMs) : 0 };
  });
  return { entries, more: more || found.length > FOLDER_MAX };
}

// The entries of the folder at the real path `real`: read as they come, or all at once through its mount's lane when it
// lies on a remote one; ReadError when it does not open.
export async function* folderEntries(real: string): AsyncGenerator<fs.Dirent> {
  const failed = (e: unknown): never => {
    const code = (e as NodeJS.ErrnoException).code;
    throw new ReadError(e instanceof PathSlow ? "path_slow" : code === "EACCES" ? "denied" : code === "ENOTDIR" ? "invalid" : "not_found");
  };
  if (remoteAt(real)) {
    yield* await fsOn.entries(real).catch(failed);
    return;
  }
  yield* await fs.promises.opendir(real).catch(failed);
}

// The stats of what lies at the paths `reals` in a real folder, at once, a link's of where it leads (links[i]); those on a
// remote mount one by one through its lane until STATS_MS pass, the rest left without one.
export async function statsOf(reals: string[], links: boolean[] = []): Promise<(fs.Stats | undefined)[]> {
  const out: (fs.Stats | undefined)[] = new Array(reals.length).fill(undefined);
  const remote: number[] = [];
  await Promise.all(
    reals.map(async (p, i) => {
      if (links[i] ? remoteMount(p) : remoteAt(p)) remote.push(i);
      else out[i] = await fs.promises.stat(p).catch(() => undefined);
    }),
  );
  const until = Date.now() + STATS_MS;
  for (const i of remote) if (Date.now() < until && !pathSlow(reals[i])) out[i] = await fsOn.stat(reals[i]).catch(() => undefined);
  return out;
}

// Reads a file the broker checked itself: at most `max` bytes of a regular file inside the roots or one of `files`,
// and that `allow` takes by its real path when given, opened without waiting on a pipe. The file it opened is checked
// again by the path the kernel gives for it, as a folder on the way may have been swapped.
export async function readDirect(
  abs: string,
  roots: string[],
  max: number,
  files: string[] = [],
  allow?: (real: string) => boolean,
): Promise<{ data: Buffer; size: number; truncated: boolean }> {
  if (isSecretPath(abs)) throw new ReadError("denied", `read denied: ${abs}`);
  const real = await scopedPath(abs, roots, files);
  if (isSecretPath(real) || (allow && !allow(real))) throw new ReadError("denied", `read denied: ${abs}`);
  const fh = await onPath(real, () => fs.promises.open(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)).catch((e: unknown) => {
    throw new ReadError(e instanceof PathSlow ? "path_slow" : "not_found");
  });
  try {
    const opened = await fs.promises.readlink(`/proc/self/fd/${fh.fd}`).catch(() => "");
    if (!opened || isSecretPath(opened) || !(await inScope(opened, roots, files)) || (allow && !allow(opened))) throw new ReadError("denied", `read denied: ${abs}`);
    const st = await onPath(real, () => fh.stat());
    if (!st.isFile()) throw new ReadError("not_found");
    const want = Math.min(st.size, max);
    const data = Buffer.alloc(want);
    let got = 0;
    while (got < want) {
      const { bytesRead } = await fh.read(data, got, want - got, got);
      if (!bytesRead) break;
      got += bytesRead;
    }
    return { data: data.subarray(0, got), size: st.size, truncated: st.size > got };
  } finally {
    await fh.close();
  }
}

// Claude Code's answer to read_file.
export function fileContents(r: Record<string, unknown> | undefined): FileContents {
  if (!r || typeof r.contents !== "string") throw new ReadError("failed", "Claude Code gave no file");
  return {
    contents: r.contents,
    absPath: typeof r.absPath === "string" ? r.absPath : undefined,
    truncated: r.truncated === true,
    base64: r.encoding === "base64",
  };
}

// Claude Code reports a refusal or a missing file as an error message.
export function readFailure(e: unknown): ReadError {
  if (e instanceof ReadError) return e;
  if (e instanceof PathSlow) return new ReadError("path_slow", e.message);
  const msg = e instanceof Error ? e.message : String(e);
  if (/denied|not allowed|permission/i.test(msg)) return new ReadError("denied", msg);
  if (/ENOENT|not found|no such file|does not exist|not a (regular )?file|EISDIR/i.test(msg)) return new ReadError("not_found", msg);
  if (/too large|exceeds/i.test(msg)) return new ReadError("too_large", msg);
  return new ReadError("failed", msg);
}

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  heic: "image/heic",
  // Shown only as an image, where it runs nothing; served under a sandbox.
  svg: "image/svg+xml",
};
const BINARY_EXT = new Set(
  "zip gz tgz bz2 xz zst 7z rar tar exe dll so dylib bin o a class jar war wasm mp3 mp4 m4a mov avi mkv webm wav flac ogg ttf otf woff woff2 eot sqlite sqlite3 db pyc pyo npy npz pt pth onnx safetensors ckpt h5 pkl parquet xls xlsx doc docx ppt pptx key numbers pages psd ai dmg iso img deb rpm".split(
    " ",
  ),
);

export function extOf(p: string): string {
  const name = path.basename(p).toLowerCase();
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1) : "";
}

// The kind is known from the name for everything but text, which may turn out to be binary.
export function kindOf(p: string): FileKind {
  const ext = extOf(p);
  if (IMAGE_TYPES[ext]) return "image";
  if (ext === "pdf") return "pdf";
  if (ext === "md" || ext === "markdown" || ext === "mdx") return "markdown";
  if (ext === "json") return "json";
  if (ext === "csv") return "csv";
  if (ext === "tsv") return "tsv";
  if (ext === "html" || ext === "htm") return "html";
  if (BINARY_EXT.has(ext)) return "binary";
  return "text";
}

// The only types served as themselves; anything else is sent as bytes nothing renders.
export function servedType(p: string): string {
  const ext = extOf(p);
  return IMAGE_TYPES[ext] ?? (ext === "pdf" ? "application/pdf" : "application/octet-stream");
}

const TEXT_PLAIN = "text/plain; charset=utf-8";
const VIEW_TYPES: Record<string, string> = {
  ...IMAGE_TYPES,
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  map: "application/json",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  wasm: "application/wasm",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  flac: "audio/flac",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  txt: TEXT_PLAIN,
  md: TEXT_PLAIN,
  markdown: TEXT_PLAIN,
  csv: TEXT_PLAIN,
  tsv: TEXT_PLAIN,
  log: TEXT_PLAIN,
};

// The type a file has under an HTML page's view key, where it is served under the page's sandbox; anything else
// downloads.
export function viewType(p: string): string {
  return VIEW_TYPES[extOf(p)] ?? "application/octet-stream";
}

export function looksBinary(text: string): boolean {
  const head = text.slice(0, SNIFF_CHARS);
  if (head.includes("\0")) return true;
  let bad = 0;
  for (const c of head) if (c === "�" && ++bad > 8) return true;
  return false;
}

function dirsIn(text: string, base: string): string[] {
  const dirs = (JSON.parse(text) as { permissions?: { additionalDirectories?: unknown } }).permissions?.additionalDirectories;
  if (!Array.isArray(dirs)) return [];
  return dirs
    .filter((d): d is string => typeof d === "string" && d.length > 0)
    .map((d) => (d === "~" || d.startsWith("~/") ? path.join(paths.home, d.slice(1)) : path.resolve(base, d)));
}

const settingsFiles = (userSettings: string, cwd: string) => [userSettings, path.join(cwd, ".claude", "settings.json"), path.join(cwd, ".claude", "settings.local.json")];

// Additional working directories from the user's and the project's Claude Code settings, read off the main thread and
// through a remote mount's lane, for a folder that may lie on a mount that stops answering.
export async function additionalDirectoriesOf(userSettings: string, cwd: string): Promise<string[]> {
  const read = (f: string) => onPath(f, () => fs.promises.readFile(f, "utf8")).then((text) => dirsIn(text, cwd), () => []);
  return [...new Set((await Promise.all(settingsFiles(userSettings, cwd).map(read))).flat())];
}
