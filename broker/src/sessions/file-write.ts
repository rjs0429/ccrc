import { createHash, randomBytes } from "node:crypto";
import { isUtf8 } from "node:buffer";
import fs from "node:fs";
import path from "node:path";
import type { Access } from "../file-scope.ts";
import { paths, runtimeSocket, tempPaths } from "../paths.ts";
import { MAX_EDIT_BYTES, type FileBase, type VersionWhy } from "../protocol.ts";
import { unitFile } from "../setup/service.ts";
import { fileHistory } from "./file-history.ts";
import { ReadError, lexicallyWithin, scopedPath } from "./file-read.ts";
import { PathSlow, farMount, fsOn, onPath, realNear, realOf, remoteMount } from "./folder-state.ts";
import { foldName, inside, isSecretPath } from "./secret-paths.ts";

// Why the phone may read a file but never write it: a secret, git's own files, ccrc's own folders, or settings that
// decide how Claude Code starts and what it may do (Claude Code's and VS Code's), which only the laptop changes.
export type WriteRefusal = "secret" | "git" | "ccrc" | "claude" | "vscode";

// root: a folder files open from, or one holding it; repo: a folder with .git right in it; mount: a folder another file
// system is mounted on, or one holding such a folder.
export type Refusal = WriteRefusal | "temp" | "permission" | "root" | "repo" | "mount";

// exists: the name is taken; cross_device: the trash lies on another file system; too_many: a folder holds more than
// can be looked through; path_slow: a folder it needs lies on a mount that does not answer; too_deep: the path has
// more than PATH_PARTS_MAX parts.
export type EditErrorCode = "invalid" | "not_found" | "denied" | "read_only" | "too_large" | "not_text" | "exists" | "cross_device" | "too_many" | "path_slow" | "too_deep" | "failed";

export const EDIT_STATUS: Record<EditErrorCode, number> = {
  invalid: 400,
  not_found: 404,
  denied: 403,
  read_only: 403,
  too_large: 413,
  not_text: 415,
  exists: 409,
  cross_device: 409,
  too_many: 409,
  path_slow: 503,
  too_deep: 400,
  failed: 500,
};

export class EditError extends Error {
  readonly code: EditErrorCode;
  readonly reason?: Refusal;

  constructor(code: EditErrorCode, reason?: Refusal) {
    super(code);
    this.code = code;
    this.reason = reason;
  }
}

// The disk no longer holds the base a save named: what it holds now, when that is still text the editor takes.
export class ChangedOnDisk extends Error {
  readonly disk?: { text: string; base: FileBase };

  constructor(disk?: { text: string; base: FileBase }) {
    super("changed");
    this.disk = disk;
  }
}

export { foldName };

export const fold = (p: string) => foldName(path.resolve(p));

export function realIfThere(p: string): string | undefined {
  try {
    return fs.realpathSync(p);
  } catch {
    return undefined;
  }
}

const realOr = (p: string) => realIfThere(p) ?? p;

// Where `p` leads with the links on its way followed, also when its end, or what a link names, is not made yet;
// undefined when something on the way is neither a folder nor a link. Throws when the links go on for too many steps.
function leadsTo(p: string, left = { steps: 256 }): string | undefined {
  const real = realIfThere(p);
  if (real) return real;
  const dir = path.dirname(p);
  if (dir === p) return undefined;
  if (--left.steps < 0) throw new Error("links too long");
  const up = leadsTo(dir, left);
  if (!up) return undefined;
  const at = path.join(up, path.basename(p));
  const st = fs.lstatSync(at, { throwIfNoEntry: false });
  if (!st) return at;
  return st.isSymbolicLink() ? leadsTo(path.resolve(up, fs.readlinkSync(at)), left) : undefined;
}

export const secret = (p: string) => isSecretPath(p) || isSecretPath(fold(p));

function linksIn(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isSymbolicLink())
      .map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
}

// The places refused by where they are.
function refusedFolders(): [string, WriteRefusal][] {
  const unit = unitFile(paths.xdgConfigHome);
  const ccrc = [paths.configDir, paths.stateDir, paths.dataDir, path.dirname(runtimeSocket("_")), tempPaths.memory, tempPaths.disk, unit, `${unit}.d`];
  const claude = [paths.claudeConfigDir, path.join(paths.home, ".claude"), path.join(paths.home, ".claude.json"), path.join(paths.claudeConfigDir, ".claude.json")];
  const vscode = [paths.vscodeUserDir, path.join(paths.vscodeUserDir, "User")];
  const all: [string, WriteRefusal][] = [
    ...ccrc.map((d): [string, WriteRefusal] => [d, "ccrc"]),
    ...claude.map((d): [string, WriteRefusal] => [d, "claude"]),
    ...vscode.map((d): [string, WriteRefusal] => [d, "vscode"]),
  ];
  return all;
}

// The refused places as written and as real paths, with where the links they hold lead: a settings file kept in a
// dotfiles folder and linked in is still that settings file. A place on a remote mount farMount names is taken as far
// as the mount, and the rest is read ahead by farFolders.
function refusedPaths(): [string, WriteRefusal][] {
  const real = (p: string) => realNear(p) ?? p;
  return refusedFolders().flatMap(([d, why]) => [d, real(d), ...(farMount(d) ? [] : linksIn(d).map(real))].map((p): [string, WriteRefusal] => [fold(p), why]));
}

// The real paths of the refused places on a remote mount farMount names and where the links they hold lead, and where
// the links right in the other refused places lead onto such a mount, read through their lanes; nothing of a mount that
// does not answer.
async function farFolders(): Promise<[string, WriteRefusal][]> {
  const found: [string, WriteRefusal][] = [];
  for (const [d, why] of refusedFolders()) {
    if (!farMount(d)) {
      for (const l of linksIn(d).filter((l) => farMount(l))) {
        const to = await realOf(l);
        if (to !== "missing" && to !== "slow") found.push([fold(to), why]);
      }
      continue;
    }
    const real = await realOf(d);
    if (real === "missing" || real === "slow") continue;
    found.push([fold(real), why]);
    for (const e of await fsOn.entries(real).catch(() => [])) {
      const to = e.isSymbolicLink() ? await realOf(path.join(real, e.name)) : "missing";
      if (to !== "missing" && to !== "slow") found.push([fold(to), why]);
    }
  }
  return found;
}

// What git, Claude Code and VS Code read in a folder as its repository and its settings, by the first name and what
// lies under it.
const NAMED: [string, string[], WriteRefusal][] = [
  [".git", [""], "git"],
  [".claude", ["settings.json", "settings.local.json"], "claude"],
  [".vscode", ["settings.json"], "vscode"],
];

// Why a name is refused by itself, under a parent folder of the name `parent` (both folded): what git, Claude Code
// and VS Code read as a repository and as settings.
export function nameRefusal(parent: string | undefined, name: string): WriteRefusal | undefined {
  if (name === ".git") return "git";
  if (parent === ".claude" && (name === "settings.json" || name === "settings.local.json")) return "claude";
  if ((parent === ".vscode" && name === "settings.json") || name.endsWith(".code-workspace")) return "vscode";
  return undefined;
}

// Why a link is refused by its name (folded) alone: a repository or a settings folder of git, Claude Code or VS Code,
// wherever it leads.
export const linkNameRefusal = (name: string): WriteRefusal | undefined => NAMED.find(([first]) => first === name)?.[2];

// The remote mount a folder's names NAMED lists reach: the folder's own, or one a link among them leads onto.
function namedMount(d: string): string | undefined {
  return remoteMount(d) ?? NAMED.flatMap(([first, under]) => under.map((rest) => remoteMount(path.join(d, first, rest)))).find(Boolean);
}

// leadsTo, each step on a remote mount made through its lane. Throws PathSlow for a mount that does not answer.
async function leadsToOn(p: string, left = { steps: 256 }): Promise<string | undefined> {
  const real = await realOf(p);
  if (real === "slow") throw new PathSlow(remoteMount(p) ?? p);
  if (real !== "missing") return real;
  const dir = path.dirname(p);
  if (dir === p) return undefined;
  if (--left.steps < 0) throw new Error("links too long");
  const up = await leadsToOn(dir, left);
  if (!up) return undefined;
  const at = path.join(up, path.basename(p));
  const st = await fsOn.lstat(at).catch((e: unknown) => {
    if (e instanceof PathSlow) throw e;
    return undefined;
  });
  if (!st) return at;
  return st.isSymbolicLink() ? leadsToOn(path.resolve(up, await onPath(at, () => fs.promises.readlink(at))), left) : undefined;
}

// Refusals' targetsOf for a folder whose names reach a remote mount, read through its lane. Throws PathSlow for a mount
// that does not answer.
async function remoteTargets(d: string): Promise<[string, WriteRefusal][]> {
  const found: [string, WriteRefusal][] = [];
  const realD = await realOf(d);
  if (realD === "slow") throw new PathSlow(namedMount(d) ?? d);
  const base = realD === "missing" ? d : realD;
  for (const [first, under, why] of NAMED) {
    const there = await fsOn.lstat(path.join(d, first)).then(
      () => true,
      (e: unknown) => {
        if (e instanceof PathSlow) throw e;
        return false;
      },
    );
    if (!there) continue;
    for (const rest of under) {
      const p = path.join(d, first, rest);
      const real = await realOf(p);
      if (real === "slow") throw new PathSlow(namedMount(d) ?? d);
      let to: string | undefined;
      try {
        to = real !== "missing" ? real : await leadsToOn(p);
      } catch (e) {
        if (e instanceof PathSlow) throw e;
        to = base;
      }
      if (to && (real !== "missing" || to !== path.join(base, first, rest))) found.push([fold(to), why]);
    }
  }
  return found;
}

// The refusal rule for one request: the refused places are read once, and what each folder's names lead to once.
// near: folders whose settings links count besides those above a path (a session's own folders). Folders whose names
// reach a remote mount, and the refused places on one, are read ahead by load(); a check that reaches a folder not read
// throws PathSlow.
export class Refusals {
  private readonly folders: [string, WriteRefusal][] = refusedPaths();
  private far?: Promise<void>;
  private readonly targets = new Map<string, [string, WriteRefusal][]>();
  private readonly reachedFrom = new Map<string, [string, WriteRefusal][]>();
  private readonly resolvedPaths = new Map<string, string>();
  private readonly near: readonly string[];

  constructor(near: readonly string[] = []) {
    this.near = near;
  }

  // Reads ahead the refused places on a remote mount and the folders whose names reach one that the checks of `paths`
  // look at.
  async load(...paths: string[]): Promise<void> {
    await (this.far ??= farFolders().then((found) => void this.folders.push(...found)));
    for (const p of paths) for (const d of this.dirs(p)) if (!this.targets.has(d) && namedMount(d)) this.targets.set(d, await remoteTargets(d));
  }

  // The real paths, folded, that the names NAMED lists lead to from the folder `d`: where they are, or where a link on
  // the way has them made. Links that cannot be followed to an end refuse all of `d`.
  private targetsOf(d: string): [string, WriteRefusal][] {
    let found = this.targets.get(d);
    if (found) return found;
    const mount = namedMount(d);
    if (mount) throw new PathSlow(mount);
    found = [];
    for (const [first, under, why] of NAMED) {
      if (!fs.lstatSync(path.join(d, first), { throwIfNoEntry: false })) continue;
      for (const rest of under) {
        const real = realIfThere(path.join(d, first, rest));
        let to: string | undefined;
        try {
          to = real ?? leadsTo(path.join(d, first, rest));
        } catch {
          to = realOr(d);
        }
        if (to && (real || to !== path.join(realOr(d), first, rest))) found.push([fold(to), why]);
      }
    }
    this.targets.set(d, found);
    return found;
  }

  // The folders above `p` and those in `near`.
  private dirs(p: string): Set<string> {
    const dirs = new Set(this.near);
    let up = p;
    while (up !== path.dirname(up)) dirs.add((up = path.dirname(up)));
    return dirs;
  }

  // What those names lead to from a folder above `p` or in `near`, the same for every path in one folder.
  private reached(p: string): [string, WriteRefusal][] {
    const key = path.dirname(p) === p ? "" : path.dirname(p);
    let found = this.reachedFrom.get(key);
    if (!found) this.reachedFrom.set(key, (found = [...this.dirs(p)].flatMap((d) => this.targetsOf(d))));
    return found;
  }

  // p resolved, once per path: a path inside a folder starts with the folder's resolved path.
  private resolved(p: string): string {
    let r = this.resolvedPaths.get(p);
    if (r === undefined) this.resolvedPaths.set(p, (r = path.resolve(p)));
    return r;
  }

  private refusalOf(p: string): WriteRefusal | undefined {
    if (secret(p)) return "secret";
    const f = fold(p);
    const segs = f.split(path.sep).filter(Boolean);
    if (segs.includes(".git")) return "git";
    const r = path.resolve(f);
    for (const [dir, why] of this.folders) if (f === dir || (r.startsWith(this.resolved(dir)) && inside(f, dir))) return why;
    const named = nameRefusal(segs.at(-2), segs.at(-1) ?? "");
    if (named) return named;
    for (const [to, why] of this.reached(p)) if (f === to || (r.startsWith(this.resolved(to)) && inside(f, to))) return why;
    return undefined;
  }

  // Why writing at `p` is refused, by the path as asked for and by the real path its links lead to.
  of(p: string, real?: string): WriteRefusal | undefined {
    for (const q of new Set([p, ...(real ? [real] : [])])) {
      const why = this.refusalOf(q);
      if (why) return why;
    }
    return undefined;
  }

  // Why a folder is refused for a refused place inside it: a refused folder, or what those names lead to from above
  // it. Names inside it are for a walk through it to find.
  holds(dir: string, real?: string): WriteRefusal | undefined {
    for (const q of new Set([dir, ...(real ? [real] : [])])) {
      const f = fold(q);
      const r = path.resolve(f);
      for (const [at, why] of [...this.folders, ...this.reached(q)]) if (this.resolved(at).startsWith(r) && inside(at, f)) return why;
    }
    return undefined;
  }
}

// Why writing the file at `p` is refused, by the path as asked for and by the real path its links lead to; undefined
// when it is not. near: folders whose settings links count besides those above the file (a session's own folders).
export function writeRefusal(p: string, real?: string, near: readonly string[] = []): WriteRefusal | undefined {
  return new Refusals(near).of(p, real);
}

// The same, with what folders on a remote mount hold read ahead through their lanes.
async function refusalAt(p: string, real?: string, near: readonly string[] = []): Promise<WriteRefusal | undefined> {
  const r = new Refusals(near);
  await r.load(p, ...(real ? [real] : []));
  return r.of(p, real);
}

export interface Decoded {
  text: string;
  crlf: boolean;
  bom: boolean;
  mixed?: true;
}

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

// A file's bytes as the editor's text: UTF-8 without NUL. Line ends become LF; the file's own is CRLF when most of its
// breaks are, and a save writes every break that way. mixed: its breaks are not all CRLF or all LF.
export function decode(data: Buffer): Decoded | undefined {
  const bom = data.subarray(0, 3).equals(BOM);
  const body = bom ? data.subarray(3) : data;
  if (body.includes(0) || !isUtf8(body)) return undefined;
  const raw = body.toString("utf8");
  const crlfs = raw.match(/\r\n/g)?.length ?? 0;
  const lfs = (raw.match(/\n/g)?.length ?? 0) - crlfs;
  const mixed = (crlfs > 0 && lfs > 0) || /\r(?!\n)/.test(raw);
  return { text: raw.replace(/\r\n?/g, "\n"), crlf: crlfs > 0 && crlfs >= lfs, bom, ...(mixed ? { mixed: true as const } : {}) };
}

export function encode(text: string, how: { crlf: boolean; bom: boolean }): Buffer {
  const lf = text.replace(/\r\n?/g, "\n");
  const body = Buffer.from(how.crlf ? lf.replace(/\n/g, "\r\n") : lf, "utf8");
  return how.bom ? Buffer.concat([BOM, body]) : body;
}

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

export const baseOf = (data: Buffer, st: fs.Stats): FileBase => ({ sha256: sha256(data), size: data.length, mtime: Math.round(st.mtimeMs) });

export interface Opened extends Decoded {
  // The file the path leads to, which a save replaces.
  real: string;
  base: FileBase;
}

// The real path of a file the phone may write at this place: inside what opens there, in no refused place by either
// path, a regular file this user may write in a folder it may write. A temporary session's files only show; a secret
// is refused as a file outside is, whether or not it exists.
export async function writable(a: Access, abs: string): Promise<{ real: string; st: fs.Stats }> {
  if (!path.isAbsolute(abs) || abs.includes("\0")) throw new EditError("invalid");
  if (secret(abs)) throw new EditError("denied");
  if (a.temp || a.layers) throw new EditError("read_only", "temp");
  let real: string;
  try {
    real = await scopedPath(abs, a.roots, a.files);
  } catch (e) {
    const code = e instanceof ReadError ? e.code : "failed";
    if (code === "path_slow") throw new EditError("path_slow");
    throw new EditError(code === "not_found" && lexicallyWithin(abs, a.roots, a.files) ? "not_found" : "denied");
  }
  const why = await refusalAt(abs, real, a.roots).catch((e: unknown) => {
    throw failure(e);
  });
  if (why === "secret") throw new EditError("denied");
  if (why) throw new EditError("read_only", why);
  const st = await fsOn.lstat(real).catch((e: unknown) => {
    if (e instanceof PathSlow) throw failure(e);
    return undefined;
  });
  if (!st?.isFile()) throw new EditError("not_found");
  try {
    await fsOn.access(real, fs.constants.W_OK);
    await fsOn.access(path.dirname(real), fs.constants.W_OK);
  } catch (e) {
    throw e instanceof PathSlow ? failure(e) : new EditError("read_only", "permission");
  }
  return { real, st };
}

// At most MAX_EDIT_BYTES of a regular file, opened without following a link at its end or waiting on a pipe, checked
// again by the path the kernel names for what it opened.
async function readAll(a: Access, real: string): Promise<{ data: Buffer; st: fs.Stats }> {
  const fh = await onPath(real, () => fs.promises.open(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)).catch((e: NodeJS.ErrnoException) => {
    throw e instanceof PathSlow ? failure(e) : new EditError(e.code === "ENOENT" ? "not_found" : e.code === "ELOOP" ? "denied" : "failed");
  });
  try {
    const opened = await fs.promises.readlink(`/proc/self/fd/${fh.fd}`).catch(() => "");
    if (opened !== real || (await refusalAt(opened, undefined, a.roots).catch((e: unknown) => Promise.reject(failure(e))))) throw new EditError("denied");
    await scopedPath(opened, a.roots, a.files).catch(() => {
      throw new EditError("denied");
    });
    const st = await onPath(real, () => fh.stat());
    if (!st.isFile()) throw new EditError("not_found");
    if (st.size > MAX_EDIT_BYTES) throw new EditError("too_large");
    const data = Buffer.alloc(MAX_EDIT_BYTES + 1);
    let got = 0;
    while (got < data.length) {
      const { bytesRead } = await fh.read(data, got, data.length - got, got);
      if (!bytesRead) break;
      got += bytesRead;
    }
    if (got > MAX_EDIT_BYTES) throw new EditError("too_large");
    return { data: data.subarray(0, got), st };
  } finally {
    await fh.close();
  }
}

// The file as the editor opens it.
export async function openText(a: Access, abs: string): Promise<Opened> {
  const { real } = await writable(a, abs);
  const { data, st } = await readAll(a, real);
  const d = decode(data);
  if (!d) throw new EditError("not_text");
  return { ...d, real, base: baseOf(data, st) };
}

// What the disk holds now, for a save refused because it changed; nothing when that is no text the editor takes.
async function onDisk(a: Access, real: string): Promise<{ data: Buffer; disk?: { text: string; base: FileBase } }> {
  const { data, st } = await readAll(a, real).catch((e: unknown) => {
    if (e instanceof EditError && e.code === "too_large") throw new ChangedOnDisk();
    throw e;
  });
  const d = decode(data);
  return { data, ...(d ? { disk: { text: d.text, base: baseOf(data, st) } } : {}) };
}

const TEMP_NAME = /^\.ccrc-save-[0-9a-f]{12}\.tmp$/;
const TEMP_STALE_MS = 3_600_000;
const TEMP_SCAN = 20_000;
const SWEPT_MAX = 500;
const swept = new Map<string, number>();

// Removes from the local folder held by `folder` the temporary files of saves a stopped broker left: regular files of
// this user named as a save names them, an hour old. A folder is looked through once an hour at most.
async function sweepTemps(folder: fs.promises.FileHandle, dir: string): Promise<void> {
  const now = Date.now();
  if (now - (swept.get(dir) ?? 0) < TEMP_STALE_MS || remoteMount(dir)) return;
  swept.delete(dir);
  swept.set(dir, now);
  for (const old of [...swept.keys()].slice(0, -SWEPT_MAX)) swept.delete(old);
  const at = (name: string) => `/proc/self/fd/${folder.fd}/${name}`;
  let seen = 0;
  for await (const e of await fs.promises.opendir(at(""))) {
    if (++seen > TEMP_SCAN) break;
    if (!TEMP_NAME.test(e.name)) continue;
    const st = await fs.promises.lstat(at(e.name)).catch(() => undefined);
    if (st?.isFile() && st.uid === process.getuid?.() && now - st.mtimeMs >= TEMP_STALE_MS) await fs.promises.unlink(at(e.name)).catch(() => {});
  }
}

// The steps a save takes on disk, which a test may make fail.
export const saveIo = {
  write: (fh: fs.promises.FileHandle, data: Buffer) => fh.writeFile(data),
  rename: (from: string, to: string) => fs.promises.rename(from, to),
};

// Whether the folder held by `fh` is still at `dir`, by the path the kernel names for it. A step that writes through it
// looks again right before, and writes nothing in a folder moved since its check.
export const heldAt = async (fh: fs.promises.FileHandle, dir: string): Promise<boolean> => (await fs.promises.readlink(`/proc/self/fd/${fh.fd}`).catch(() => "")) === dir;

function failure(e: unknown): Error {
  if (e instanceof EditError || e instanceof ChangedOnDisk) return e;
  if (e instanceof PathSlow) return new EditError("path_slow");
  const code = (e as NodeJS.ErrnoException).code;
  if (code === "ENOENT") return new EditError("not_found");
  if (code === "ELOOP" || code === "ENOTDIR") return new EditError("denied");
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return new EditError("read_only", "permission");
  return new EditError("failed");
}

// Saves `text` over the file when it still holds the bytes `base` names, in the file's line ends and byte order mark.
export function saveText(a: Access, abs: string, base: string, text: string, why: VersionWhy = "save", device?: string): Promise<{ real: string; base: FileBase }> {
  return saveWith(a, abs, base, why, device, (now) => {
    const how = decode(now);
    if (!how) throw new EditError("not_text");
    return encode(text, how);
  });
}

// Saves `data` as it is over the file when it still holds the bytes `base` names: a temporary file beside it takes the
// bytes and the file's permissions, reaches the disk, then takes the file's place in one rename. A link stays a link to
// the file it led to. The folder is held open from the check of its path on, and every step after names files through
// it. Whatever fails leaves the file as it was and no temporary file. The bytes replaced join the file's history
// (`why`: what the save was), kept before the last check so that check stays next to the rename.
export function saveBytes(a: Access, abs: string, base: string, data: Buffer, why: VersionWhy, device?: string): Promise<{ real: string; base: FileBase }> {
  return saveWith(a, abs, base, why, device, () => data);
}

async function saveWith(a: Access, abs: string, base: string, why: VersionWhy, device: string | undefined, bytes: (now: Buffer) => Buffer): Promise<{ real: string; base: FileBase }> {
  const { real, st } = await writable(a, abs);
  const now = await onDisk(a, real);
  if (sha256(now.data) !== base) throw new ChangedOnDisk(now.disk);
  const data = bytes(now.data);
  if (data.length > MAX_EDIT_BYTES) throw new EditError("too_large");
  const dir = path.dirname(real);
  const folder = await onPath(dir, () => fs.promises.open(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW)).catch((e: unknown) => {
    throw failure(e);
  });
  const at = (name: string) => `/proc/self/fd/${folder.fd}/${name}`;
  const tmp = at(`.ccrc-save-${randomBytes(6).toString("hex")}.tmp`);
  let fh: fs.promises.FileHandle | undefined;
  let kept: string | undefined;
  try {
    if (!(await heldAt(folder, dir))) throw new EditError("denied");
    fh = await onPath(dir, () => fs.promises.open(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600));
    await fh.chmod(st.mode & 0o777);
    await saveIo.write(fh, data);
    await fh.sync();
    if (!data.equals(now.data)) kept = await fileHistory.keep(real, now.data, why, device).catch(() => undefined);
    const latest = await onDisk(a, real);
    if (!latest.data.equals(now.data)) throw new ChangedOnDisk(latest.disk);
    if (!(await heldAt(folder, dir))) throw new EditError("denied");
    await onPath(dir, () => saveIo.rename(tmp, at(path.basename(real))));
    await folder.sync().catch(() => {});
    await sweepTemps(folder, dir).catch(() => {});
    return { real, base: baseOf(data, await fh.stat()) };
  } catch (e) {
    if (fh) await fs.promises.unlink(tmp).catch(() => {});
    if (kept) await fileHistory.drop(real, kept).catch(() => {});
    throw failure(e);
  } finally {
    await fh?.close().catch(() => {});
    await folder.close().catch(() => {});
  }
}
