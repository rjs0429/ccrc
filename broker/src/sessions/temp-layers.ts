import { execFile, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MAX_EDIT_BYTES, type TempChange, type TempDiff, type TempDone, type TempFile, type TempWhy } from "../protocol.ts";
import { fileHistory } from "./file-history.ts";
import { decode, foldName } from "./file-write.ts";
import { onPath } from "./folder-state.ts";
import { TrashError, trash } from "./trash.ts";
import { SAFE, gitEnv } from "./worktrees.ts";

// One tried-out folder of a temporary session: the session sees `folder` as `folder` with `upper` laid over it, which
// takes every change; `work` is the overlay's own scratch folder beside it.
export interface Layer {
  n: number;
  folder: string;
  upper: string;
  work: string;
}

const LIST_MAX = 2000;
const WALK_MAX = 200_000;
const COMPARE_MAX = 16 * 1024 * 1024;
const DIFF_TEXT_MAX = 256 * 1024;
const PATCH_MAX = 8 * 1024 * 1024;
const PROBE_MS = 10_000;
const SPACE_MS = 60_000;
const LINUX = process.platform === "linux";
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
const O_DIRECTORY = fs.constants.O_DIRECTORY ?? 0;

// The launcher's outer namespace, made by bwrap, which may make user namespaces where AppArmor keeps other programs
// from it. It sees the whole machine, has its own processes and System V IPC, and keeps only what laying overlay
// (CAP_SYS_ADMIN, CAP_DAC_OVERRIDE) and mapping the user back in a namespace below (CAP_SETFCAP) take.
const OUTER = [
  "--unshare-user",
  "--uid",
  "0",
  "--gid",
  "0",
  "--cap-add",
  "CAP_SYS_ADMIN",
  "--cap-add",
  "CAP_DAC_OVERRIDE",
  "--cap-add",
  "CAP_SETFCAP",
  "--unshare-pid",
  "--unshare-ipc",
  "--die-with-parent",
  "--dev-bind",
  "/",
  "/",
  "--proc",
  "/proc",
  "--chdir",
  "/",
];

// Run in the outer namespace: lays each layer over its folder, enters the folder again so the process stands on the
// layer, and goes back to the user's own ids in a namespace below, where no capability is left, before starting the
// command. Arguments: mount and unshare by path, count, then folder upper work for each, then the folder to start in,
// uid, gid, command.
const SCRIPT = [
  "set -e",
  "mount=$1; unshare=$2; n=$3; shift 3",
  'while [ "$n" -gt 0 ]; do "$mount" -t overlay overlay -o "lowerdir=$1,upperdir=$2,workdir=$3,userxattr" "$1"; shift 3; n=$((n - 1)); done',
  'cd "$1"; uid=$2; gid=$3; shift 3',
  'exec "$unshare" --user --map-user="$uid" --map-group="$gid" "$@"',
].join("\n");

// A sandbox like the one Claude Code runs commands in: bwrap with namespaces of its own.
export const SANDBOX_PROBE = ["--ro-bind", "/", "/", "--unshare-user", "--unshare-pid", "--unshare-net", "true"];

// A folder that overlay options cannot name, as they split at these characters.
export const unlayerable = (folder: string): boolean => /[,:\\\n]/.test(folder);

const realOr = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

function program(name: string, folders: string[]): string {
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (!path.isAbsolute(dir)) continue;
    try {
      const p = fs.realpathSync(path.join(dir, name));
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile() && !folders.some((f) => within(p, f))) return p;
    } catch {}
  }
  throw Error(`${name} is not installed`);
}

// The command line that starts `command` with the layers laid over their folders, in `cwd`; only that process and its
// children see them. A tried-out folder there holds the session's files, so the launcher's programs, the command and a
// file it is given to run come from outside the tried-out folders.
export function launchCommand(layers: Layer[], cwd: string, command: string, args: string[]): { command: string; args: string[] } {
  const { uid, gid } = os.userInfo();
  const folders = layers.map((l) => l.folder);
  const [bwrap, sh, mount, unshare] = ["bwrap", "sh", "mount", "unshare"].map((n) => program(n, folders));
  for (const p of [command, ...args].filter((a) => path.isAbsolute(a) && (a === command || fs.statSync(a, { throwIfNoEntry: false })?.isFile())))
    if (folders.some((f) => within(path.resolve(p), f) || within(realOr(p), f))) throw Error(`${p} is in a tried-out folder`);
  return {
    command: bwrap,
    args: [...OUTER, "--", sh, "-c", SCRIPT, "sh", mount, unshare, String(layers.length), ...layers.flatMap((l) => [l.folder, l.upper, l.work]), cwd, String(uid), String(gid), command, ...args],
  };
}

interface Ran {
  ok: boolean;
  stderr: string;
  err?: { code?: unknown; killed?: boolean; path?: string; message: string };
}

function runQuiet(command: string, args: string[], ms: number): Promise<Ran> {
  return new Promise((resolve) =>
    execFile(command, args, { cwd: "/", timeout: ms, encoding: "utf8" }, (e, _out, stderr) => resolve({ ok: !e, stderr: String(stderr ?? ""), ...(e ? { err: e as Ran["err"] } : {}) })),
  );
}

const apparmorKeepsUserns = (): boolean => {
  try {
    return fs.readFileSync("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "utf8").trim() === "1";
  } catch {
    return false;
  }
};

// Why a test run failed, as a code the phone words and a line in English.
export function whyFailed(r: Ran): { code: TempWhy; why: string } {
  const lines = r.stderr.trim().split("\n").filter(Boolean);
  const text = lines.join("\n");
  if (r.err?.code === "ENOENT") return { code: "missing", why: `${path.basename(String(r.err.path ?? "a program"))} is not installed` };
  if (r.err?.killed) return { code: "failed", why: "the test run did not finish in time" };
  const notFound = text.match(/: ([\w.+-]+): (?:command )?not found$/m);
  if (notFound) return { code: "missing", why: `${notFound[1]} is not installed` };
  if (/unrecognized option.*map-(user|group)/.test(text)) return { code: "old_unshare", why: "unshare from util-linux 2.38 or later is needed" };
  if (/user namespace|uid.map|Operation not permitted|Permission denied/i.test(text))
    return apparmorKeepsUserns() ? { code: "apparmor", why: "AppArmor keeps programs here from making user namespaces" } : { code: "no_userns", why: "user namespaces are not available here" };
  if (/overlay/i.test(text)) return { code: "no_overlay", why: "overlay cannot be mounted in a user namespace here" };
  return { code: "failed", why: lines[0] ?? r.err?.message ?? "the test run failed" };
}

// Whether Claude Code's command sandbox runs here.
export async function probeSandbox(): Promise<{ ok: boolean; code?: TempWhy; why?: string }> {
  const r = await runQuiet("bwrap", SANDBOX_PROBE, PROBE_MS);
  return r.ok ? { ok: true } : { ok: false, ...whyFailed(r) };
}

// Whether layers work on this machine: the launcher on an empty folder, with the command sandbox inside it.
export async function probeLayers(base: string): Promise<{ ok: boolean; code?: TempWhy; why?: string }> {
  if (!LINUX) return { ok: false, code: "not_linux", why: "needs Linux" };
  let dir: string | undefined;
  try {
    await fs.promises.mkdir(base, { recursive: true, mode: 0o700 });
    dir = await fs.promises.mkdtemp(path.join(base, ".probe-"));
    const l: Layer = { n: 0, folder: path.join(dir, "lower"), upper: path.join(dir, "upper"), work: path.join(dir, "work") };
    for (const d of [l.folder, l.upper, l.work]) await fs.promises.mkdir(d);
    const run = launchCommand([l], l.folder, "bwrap", SANDBOX_PROBE);
    const r = await runQuiet(run.command, run.args, PROBE_MS);
    return r.ok ? { ok: true } : { ok: false, ...whyFailed(r) };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    return { ok: false, code: why.endsWith(" is not installed") ? "missing" : "failed", why };
  } finally {
    if (dir) removeTree(dir);
  }
}

// Removes a folder tree. What is left, such as folders overlay leaves without permissions or a tree too deep for a path
// to name, chmod and rm open up and remove in child processes, which walk it one folder at a time.
export function removeTree(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    return;
  } catch {}
  if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) spawnSync("chmod", ["-R", "u+rwx", "--", dir], { stdio: "ignore" });
  spawnSync("rm", ["-rf", "--", dir], { stdio: "ignore" });
  if (fs.lstatSync(dir, { throwIfNoEntry: false })) throw Error(`${dir} could not be removed`);
}

// Git's own folder by any name a file system that folds case (an SMB share, say) takes for it.
const gitName = (name: string): boolean => foldName(name) === ".git";

// A name shaped as a short 8.3 one (`SETTIN~1.JSO`), which FAT and SMB may open as any name in its folder, git's
// folder among them.
const shortName = (name: string): boolean => {
  const m = /^([^.]{1,8})(\.[^.]{1,3})?$/.exec(name.replace(/\.+$/, "").toLowerCase());
  return Boolean(m && /.~[0-9a-z]/.test(m[1]));
};

// A path relative to a folder that names something in it: no climbing out, nothing absolute, nothing of git's own, no
// part shaped as a short name.
export function safeRelative(rel: unknown): string | undefined {
  if (typeof rel !== "string" || !rel || rel.length > 4096 || rel.includes("\0") || path.isAbsolute(rel)) return undefined;
  const segs = rel.split("/");
  if (segs.some((s) => s === "" || s === "." || s === ".." || gitName(s) || shortName(s))) return undefined;
  return rel;
}

const within = (p: string, root: string): boolean => p === root || p.startsWith(root.endsWith("/") ? root : `${root}/`);

const code = (e: unknown): string => (e as NodeJS.ErrnoException | undefined)?.code ?? (e instanceof Error ? e.message : "");

// Opens the folders of `rel` under the real folder `root` one part at a time, never through a link, making those
// missing when `make`: on Linux each from the descriptor of the one before it, so nothing put in a folder's place
// meanwhile is followed. Gives the descriptor path of the last folder and the last part's name; done closes the folder.
function folderUnder(root: string, rel: string, make = false): { at: string; name: string; done: () => void } {
  const segs = rel.split("/");
  const name = segs.pop()!;
  if (!LINUX) {
    let at = root;
    for (const s of segs) {
      at = path.join(at, s);
      const st = fs.lstatSync(at, { throwIfNoEntry: !make });
      if (!st) fs.mkdirSync(at, { mode: 0o755 });
      else if (!st.isDirectory()) throw Error(st.isSymbolicLink() ? "link" : "invalid");
    }
    return { at, name, done: () => {} };
  }
  let dir = fs.openSync(root, O_RDONLY | O_DIRECTORY);
  for (const s of segs) {
    const at = `/proc/self/fd/${dir}/${s}`;
    let next: number;
    try {
      if (make && !fs.lstatSync(at, { throwIfNoEntry: false })) fs.mkdirSync(at, { mode: 0o755 });
      next = fs.openSync(at, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
    } catch (e) {
      const why = fs.lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink() ? "link" : failure(e);
      fs.closeSync(dir);
      throw Error(why);
    }
    fs.closeSync(dir);
    dir = next;
  }
  const fd = dir;
  return { at: `/proc/self/fd/${fd}`, name, done: () => fs.closeSync(fd) };
}

const failure = (e: unknown): string => {
  const c = code(e);
  return c === "ELOOP" ? "link" : c === "ENOTDIR" ? "invalid" : c === "ENOENT" ? "not_found" : ["link", "invalid", "not_found", "too_large"].includes(c) ? c : "failed";
};

// What `rel` under `root` is, without following a link anywhere on the way; undefined when nothing is there, and an
// error ("link", "invalid") when the way to it goes through something that is not a folder.
export function lstatUnder(root: string, rel: string): fs.Stats | undefined {
  let f: ReturnType<typeof folderUnder>;
  try {
    f = folderUnder(root, rel);
  } catch (e) {
    if (failure(e) === "not_found") return undefined;
    throw e;
  }
  try {
    return fs.lstatSync(path.join(f.at, f.name), { throwIfNoEntry: false });
  } finally {
    f.done();
  }
}

// Reads the regular file `rel` under `root`, nothing on the way and not the file itself a link, and the file read the
// one looked at.
export function readUnder(root: string, rel: string, max = Infinity): Buffer {
  const f = folderUnder(root, rel);
  try {
    const p = path.join(f.at, f.name);
    const seen = fs.lstatSync(p, { throwIfNoEntry: false });
    if (!seen) throw Error("not_found");
    if (seen.isSymbolicLink()) throw Error("link");
    if (!seen.isFile()) throw Error("invalid");
    if (seen.size > max) throw Error("too_large");
    const fd = fs.openSync(p, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.dev !== seen.dev || st.ino !== seen.ino) throw Error("link");
      return fs.readFileSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    throw Error(failure(e));
  } finally {
    f.done();
  }
}

// readUnder for a folder on a remote mount, made on the mount's lane. Throws PathSlow for a mount that does not answer.
export function readUnderOn(root: string, rel: string, max = Infinity): Promise<Buffer> {
  const segs = rel.split("/");
  return onPath(root, async () => {
    const open = [await fs.promises.open(root, O_RDONLY | O_DIRECTORY)];
    try {
      for (const [n, s] of segs.entries()) {
        const at = LINUX ? `/proc/self/fd/${open[n]!.fd}/${s}` : path.join(root, ...segs.slice(0, n + 1));
        open.push(await fs.promises.open(at, n < segs.length - 1 ? O_RDONLY | O_DIRECTORY | O_NOFOLLOW : O_RDONLY | O_NOFOLLOW | O_NONBLOCK));
      }
      const st = await open.at(-1)!.stat();
      if (!st.isFile() || st.size > max) throw Error(st.isFile() ? "too_large" : "invalid");
      return await open.at(-1)!.readFile();
    } finally {
      await Promise.all(open.map((fh) => fh.close()));
    }
  });
}

// Files that make programs run, or decide what they or Claude Code may do, once they are in a project.
const SENSITIVE = [
  /(^|\/)\.claude\//,
  /(^|\/)\.mcp\.json$/,
  /(^|\/)\.vscode\//,
  /(^|\/)\.idea\//,
  /(^|\/)\.husky\//,
  /(^|\/)\.githooks\//,
  /(^|\/)\.envrc$/,
  /(^|\/)\.npmrc$/,
  /(^|\/)\.yarnrc(\.yml)?$/,
  /(^|\/)\.pre-commit-config\.yaml$/,
  /(^|\/)\.gitattributes$/,
  /(^|\/)\.gitmodules$/,
  /(^|\/)\.github\/workflows\//,
  /(^|\/)(CLAUDE|AGENTS)(\.local)?\.md$/i,
];
const sensitive = (rel: string): boolean => rel.split("/").some(shortName) || SENSITIVE.some((r) => r.test(foldName(rel)));

// The files of a folder, without following links or going into git's own folders, by path relative to it.
export function listFiles(dir: string, max = LIST_MAX): { files: TempFile[]; truncated?: boolean } {
  const files: TempFile[] = [];
  let seen = 0;
  const walk = (d: string, rel: string): boolean => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return true;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (++seen > WALK_MAX || files.length >= max) return false;
      const r = rel ? `${rel}/${e.name}` : e.name;
      const p = path.join(d, e.name);
      const mark = sensitive(r) ? { sensitive: true } : {};
      if (e.isDirectory()) {
        if (!gitName(e.name) && !walk(p, r)) return false;
      } else if (e.isSymbolicLink()) files.push({ path: r, size: 0, link: true, ...mark });
      else if (e.isFile()) files.push({ path: r, size: fs.lstatSync(p).size, ...mark });
    }
    return true;
  };
  const whole = walk(dir, "");
  return { files, ...(whole ? {} : { truncated: true }) };
}

// The bytes and entries under a folder, measured by du in a child process so the broker does not wait on a large tree;
// a measure that does not finish in time counts as over any limit.
export async function spaceOf(dir: string): Promise<{ bytes: number; files: number; over?: boolean }> {
  const du = (args: string[]) =>
    new Promise<{ out: string; late?: boolean }>((resolve) =>
      execFile("du", [...args, dir], { timeout: SPACE_MS, encoding: "utf8" }, (e, out) => resolve({ out: String(out ?? ""), ...((e as { killed?: boolean } | null)?.killed ? { late: true } : {}) })),
    );
  const [k, n] = await Promise.all([du(["-skx"]), LINUX ? du(["-sx", "--inodes"]) : Promise.resolve({ out: "" })]);
  const first = (s: string) => Number(s.trim().split("\n").pop()?.split(/\s/)[0]) || 0;
  if (k.late || ("late" in n && n.late)) return { bytes: first(k.out) * 1024, files: first(n.out), over: true };
  return { bytes: first(k.out) * 1024, files: first(n.out) };
}

// Overlay marks a file deleted on the layer with a character device numbered 0:0.
const whiteout = (st: fs.Stats): boolean => st.isCharacterDevice() && st.rdev === 0;

function statOr(root: string, rel: string): { st?: fs.Stats; blocked?: boolean } {
  try {
    const st = lstatUnder(root, rel);
    return st ? { st } : {};
  } catch {
    return { blocked: true };
  }
}

function sameBytes(a: Layer, rel: string, size: number): boolean {
  if (size > COMPARE_MAX) return false;
  try {
    return readUnder(a.upper, rel).equals(readUnder(a.folder, rel));
  } catch {
    return false;
  }
}

// When the original of a file counts as changed by someone else: after the session started, or after the session's
// own last apply of that file.
export type Since = (rel: string) => number;

// When a file last changed: ctime too, since a move or a copy that keeps the old mtime (mv, cp -p, rsync -a) sets it.
const changedAt = (st: fs.Stats): number => Math.max(st.mtimeMs, st.ctimeMs);

// The files a layer holds otherwise than its folder. A folder deleted and made again shows only what it holds now.
export async function layerChanges(layer: Layer, since: Since, max = LIST_MAX): Promise<{ changes: TempChange[]; truncated?: boolean }> {
  const changes: TempChange[] = [];
  let seen = 0;
  let whole = true;
  const note = (rel: string, change: TempChange["change"], up?: fs.Stats, low?: fs.Stats, link = false) => {
    changes.push({
      layer: layer.n,
      folder: layer.folder,
      path: rel,
      change,
      ...(up && !up.isSymbolicLink() && change !== "deleted" ? { size: up.size } : {}),
      ...(up?.isSymbolicLink() || link ? { link: true } : {}),
      ...(sensitive(rel) ? { sensitive: true } : {}),
      ...(low && changedAt(low) > since(rel) ? { originalChanged: true } : {}),
    });
  };
  const walk = (rel: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(layer.upper, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (++seen > WALK_MAX || changes.length >= max) {
        whole = false;
        return;
      }
      if (gitName(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      const { st: up } = statOr(layer.upper, r);
      if (!up) continue;
      const lower = statOr(layer.folder, r);
      const low = lower.st;
      if (whiteout(up)) {
        if (low || lower.blocked) note(r, "deleted", undefined, low, lower.blocked);
      } else if (up.isDirectory()) walk(r);
      else if (lower.blocked) note(r, "changed", up, undefined, true);
      else if (!low) note(r, "added", up);
      else if (up.isSymbolicLink() || low.isSymbolicLink() || !low.isFile() || up.size !== low.size || !sameBytes(layer, r, up.size)) note(r, "changed", up, low);
    }
  };
  walk("");
  await markIgnored(layer.folder, changes);
  return { changes, ...(whole ? {} : { truncated: true }) };
}

// Marks what the folder's git ignores, when the folder is in a git repository.
function markIgnored(folder: string, changes: TempChange[]): Promise<void> {
  if (!changes.length) return Promise.resolve();
  return new Promise((resolve) => {
    const child = execFile("git", [...SAFE, "-C", folder, "check-ignore", "-z", "--stdin"], { timeout: 10_000, maxBuffer: PATCH_MAX, env: gitEnv() }, (_e, out) => {
      const ignored = new Set(String(out ?? "").split("\0").filter(Boolean));
      for (const c of changes) if (ignored.has(c.path)) c.ignored = true;
      resolve();
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(changes.map((c) => c.path).join("\0") + "\0");
  });
}

function readText(root: string, rel: string): { data?: Buffer; text?: string; binary?: boolean; tooLarge?: boolean } {
  let data: Buffer;
  try {
    data = readUnder(root, rel, DIFF_TEXT_MAX);
  } catch (e) {
    if (failure(e) === "too_large") return { tooLarge: true };
    return {};
  }
  if (data.subarray(0, 8192).includes(0)) return { data, binary: true };
  return { data, text: data.toString("utf8") };
}

export function layerDiff(layer: Layer, rel: string, since: Since): TempDiff {
  const up = lstatUnder(layer.upper, rel);
  const low = statOr(layer.folder, rel).st;
  if (!up || up.isDirectory() || (whiteout(up) && !low)) throw Error("not changed");
  const change: TempChange["change"] = whiteout(up) ? "deleted" : low ? "changed" : "added";
  const before = low ? readText(layer.folder, rel) : {};
  const after = change === "deleted" ? {} : readText(layer.upper, rel);
  return {
    path: rel,
    change,
    ...(before.text !== undefined ? { before: before.text } : {}),
    ...(after.text !== undefined ? { after: after.text } : {}),
    ...(before.binary || after.binary ? { binary: true } : {}),
    ...(before.tooLarge || after.tooLarge ? { tooLarge: true } : {}),
    ...(low && changedAt(low) > since(rel) ? { originalChanged: true } : {}),
  };
}

// Writes a file in place of `target` through a new file beside it, so a reader sees the old file or the new one whole.
// The new file is named as a save names its own, whose leftovers a later save in the folder removes.
function writeBeside(target: string, data: Buffer, mode: number): void {
  const temp = path.join(path.dirname(target), `.ccrc-save-${randomBytes(6).toString("hex")}.tmp`);
  const fd = fs.openSync(temp, "wx", mode & 0o777);
  try {
    try {
      fs.writeFileSync(fd, data);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, target);
  } catch (e) {
    fs.rmSync(temp, { force: true });
    throw e;
  }
}

function unchanged(target: string, low: fs.Stats): void {
  const now = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!now || now.dev !== low.dev || now.ino !== low.ino || changedAt(now) !== changedAt(low)) throw Error("original_changed");
}

// Keeps what the original at `target` holds in the history of the file at `real`, when it is text the editor opens;
// gives the version's id.
async function keepOriginal(target: string, real: string, low: fs.Stats): Promise<string | undefined> {
  if (low.size > MAX_EDIT_BYTES) return undefined;
  let data: Buffer | undefined;
  try {
    const fd = fs.openSync(target, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      const st = fs.fstatSync(fd);
      if (st.dev === low.dev && st.ino === low.ino) data = fs.readFileSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {}
  return data && data.length <= MAX_EDIT_BYTES && decode(data) ? fileHistory.keep(real, data, "apply").catch(() => undefined) : undefined;
}

// Moves the original `name` of the folder `dir` to the trash, listed as `shown`, with its history as a deletion takes
// it; where the trash lies on another file system, keeps it as keepOriginal does and removes it.
async function removeOriginal(dir: string, name: string, real: string, shown: string, low: fs.Stats): Promise<void> {
  const target = path.join(dir, name);
  const parent = await fs.promises.open(dir, O_RDONLY | O_DIRECTORY);
  try {
    const item = await trash.put(parent, name, { path: shown, kind: "file", size: low.size }, async () => unchanged(target, low));
    await fileHistory.move(real, trash.itemPath(item.id), false).catch(() => {});
    return;
  } catch (e) {
    if (!(e instanceof TrashError && e.code === "cross_device")) throw e;
  } finally {
    await parent.close();
  }
  const kept = await keepOriginal(target, real, low);
  try {
    unchanged(target, low);
    fs.unlinkSync(target);
  } catch (e) {
    if (kept) await fileHistory.drop(real, kept).catch(() => {});
    throw e;
  }
}

// Puts files of the layer into the original folder: a changed or added file replaces the original's, a deleted one is
// removed. Links and folders are never applied, nothing is read through a link, and an original changed meanwhile only
// with force. What an original held stays as the file manager keeps it: a replaced one in the file's history, a removed
// one in the trash. applied hears each file put in, with the original's time after it.
export async function applyLayer(layer: Layer, rels: string[], since: Since, force: boolean, applied: (rel: string, at: number) => void = () => {}): Promise<TempDone> {
  const done: string[] = [];
  const refused: TempDone["refused"] = [];
  const upper = fs.realpathSync(layer.upper);
  for (const raw of rels) {
    const rel = safeRelative(raw);
    if (!rel) {
      refused.push({ path: String(raw).slice(0, 4096), why: String(raw).split("/").some(gitName) ? "git" : "invalid" });
      continue;
    }
    try {
      const up = lstatUnder(upper, rel);
      if (!up) throw Error("not_found");
      if (up.isSymbolicLink()) throw Error("link");
      if (!whiteout(up) && !up.isFile()) throw Error("invalid");
      const data = whiteout(up) ? undefined : readUnder(upper, rel);
      const root = fs.realpathSync(layer.folder);
      const f = folderUnder(root, rel, Boolean(data));
      try {
        const target = path.join(f.at, f.name);
        const real = path.join(root, rel);
        const low = fs.lstatSync(target, { throwIfNoEntry: false });
        if (low?.isSymbolicLink()) throw Error("link");
        if (low && !low.isFile()) throw Error("invalid");
        if (low && changedAt(low) > since(rel) && !force) throw Error("original_changed");
        if (!data) {
          if (low) await removeOriginal(f.at, f.name, real, path.join(layer.folder, rel), low);
          applied(rel, Date.now());
        } else {
          const kept = low && (await keepOriginal(target, real, low));
          try {
            if (low) unchanged(target, low);
            writeBeside(target, data, up.mode);
          } catch (e) {
            if (kept) await fileHistory.drop(real, kept).catch(() => {});
            throw e;
          }
          applied(rel, changedAt(fs.lstatSync(target)));
        }
      } finally {
        f.done();
      }
      done.push(rel);
    } catch (e) {
      const why = failure(e);
      refused.push({ path: rel, why: code(e) === "original_changed" ? "original_changed" : ["not_found", "link", "invalid"].includes(why) ? why : "failed" });
    }
  }
  return { done, refused };
}

function diffFiles(a: string, b: string, labels: [string, string]): Promise<string> {
  return new Promise((resolve) => execFile("diff", ["-u", "--label", labels[0], "--label", labels[1], a, b], { maxBuffer: PATCH_MAX }, (_e, stdout) => resolve(String(stdout ?? ""))));
}

// A unified diff of the files, as a patch the original folder takes with `git apply` or `patch -p1`. Each side is read
// as applying reads it, and diff only sees those copies.
export async function layerPatch(layer: Layer, rels: string[]): Promise<{ patch: string; skipped: string[] }> {
  const parts: string[] = [];
  const skipped: string[] = [];
  let size = 0;
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-patch-"));
  try {
    for (const raw of rels) {
      const rel = safeRelative(raw);
      const up = rel ? statOr(layer.upper, rel).st : undefined;
      const lower = rel ? statOr(layer.folder, rel) : {};
      const low = lower.st;
      if (!rel || !up || up.isDirectory() || up.isSymbolicLink() || lower.blocked || (low && !low.isFile())) {
        skipped.push(String(raw).slice(0, 4096));
        continue;
      }
      const before = low ? readText(layer.folder, rel) : { data: Buffer.alloc(0) };
      const after = whiteout(up) ? { data: Buffer.alloc(0) } : readText(layer.upper, rel);
      if (!before.data || !after.data || before.binary || after.binary) {
        skipped.push(rel);
        continue;
      }
      const a = path.join(scratch, "a");
      const b = path.join(scratch, "b");
      fs.writeFileSync(a, before.data, { mode: 0o600 });
      fs.writeFileSync(b, after.data, { mode: 0o600 });
      const out = await diffFiles(low ? a : "/dev/null", whiteout(up) ? "/dev/null" : b, [low ? `a/${rel}` : "/dev/null", whiteout(up) ? "/dev/null" : `b/${rel}`]);
      size += out.length;
      if (size > PATCH_MAX) {
        skipped.push(rel);
        continue;
      }
      parts.push(out);
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  return { patch: parts.join(""), skipped };
}

// Copies regular files of the session's own folder into `to`, keeping their relative paths. Links are never copied,
// and nothing is read through a link.
export function copyOut(from: string, rels: string[], to: string, overwrite: boolean): TempDone {
  const done: string[] = [];
  const refused: TempDone["refused"] = [];
  const root = fs.realpathSync(from);
  for (const raw of rels) {
    const rel = safeRelative(raw);
    if (!rel) {
      refused.push({ path: String(raw).slice(0, 4096), why: "invalid" });
      continue;
    }
    try {
      const st = lstatUnder(root, rel);
      if (!st) throw Error("not_found");
      if (st.isSymbolicLink()) throw Error("link");
      if (!st.isFile()) throw Error("invalid");
      const data = readUnder(root, rel);
      const f = folderUnder(fs.realpathSync(to), rel, true);
      try {
        const target = path.join(f.at, f.name);
        const there = fs.lstatSync(target, { throwIfNoEntry: false });
        if (there?.isSymbolicLink()) throw Error("link");
        if (there && (!there.isFile() || !overwrite)) throw Error(there.isFile() ? "exists" : "invalid");
        writeBeside(target, data, st.mode);
      } finally {
        f.done();
      }
      done.push(rel);
    } catch (e) {
      const why = code(e) === "exists" ? "exists" : failure(e);
      refused.push({ path: rel, why: ["not_found", "link", "invalid", "exists"].includes(why) ? why : "failed" });
    }
  }
  return { done, refused };
}
