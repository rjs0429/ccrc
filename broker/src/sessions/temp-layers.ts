import { execFile, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TempChange, TempDiff, TempDone, TempFile } from "../protocol.ts";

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
const PROBE_MS = 5000;

// Run as root of a new user namespace that has a mount namespace of its own: lays each layer over its folder, enters the
// folder again so the process stands on the layer, and goes back to the user's own ids in a namespace below before
// starting the command. Arguments: count, then folder upper work for each, then the folder to start in, uid, gid, command.
const SCRIPT = [
  "set -e",
  "n=$1; shift",
  'while [ "$n" -gt 0 ]; do mount -t overlay overlay -o "lowerdir=$1,upperdir=$2,workdir=$3,userxattr" "$1"; shift 3; n=$((n - 1)); done',
  'cd "$1"; uid=$2; gid=$3; shift 3',
  'exec unshare --user --map-user="$uid" --map-group="$gid" "$@"',
].join("\n");

// A folder that overlay options cannot name, as they split at these characters.
export const unlayerable = (folder: string): boolean => /[,:\\\n]/.test(folder);

// The command line that starts `command` with the layers laid over their folders, in `cwd`. Only that process and its
// children see the layers; the folders stay as they are for everything else.
export function launchCommand(layers: Layer[], cwd: string, command: string, args: string[]): { command: string; args: string[] } {
  const { uid, gid } = os.userInfo();
  return {
    command: "unshare",
    args: ["--user", "--map-root-user", "--mount", "sh", "-c", SCRIPT, "sh", String(layers.length), ...layers.flatMap((l) => [l.folder, l.upper, l.work]), cwd, String(uid), String(gid), command, ...args],
  };
}

// Whether layers work on this machine: user namespaces, overlay in them, and an unshare that maps back to the user's ids.
export function probeLayers(base: string): { ok: boolean; why?: string } {
  if (process.platform !== "linux") return { ok: false, why: "needs Linux" };
  let dir: string | undefined;
  try {
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    dir = fs.mkdtempSync(path.join(base, ".probe-"));
    const l: Layer = { n: 0, folder: path.join(dir, "lower"), upper: path.join(dir, "upper"), work: path.join(dir, "work") };
    for (const d of [l.folder, l.upper, l.work]) fs.mkdirSync(d);
    const run = launchCommand([l], l.folder, "true", []);
    const r = spawnSync(run.command, run.args, { cwd: "/", timeout: PROBE_MS, encoding: "utf8" });
    if (r.status === 0) return { ok: true };
    const said = (r.stderr || "").trim().split("\n").pop();
    return { ok: false, why: said || r.error?.message || `exit ${r.status}` };
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : String(e) };
  } finally {
    if (dir) removeTree(dir);
  }
}

// Removes a folder tree, opening up the folders overlay leaves without permissions first.
export function removeTree(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    return;
  } catch {}
  const open = (d: string): void => {
    try {
      fs.chmodSync(d, 0o700);
      for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) open(path.join(d, e.name));
    } catch {}
  };
  open(dir);
  fs.rmSync(dir, { recursive: true, force: true });
}

// A path relative to a folder that names something in it: no climbing out, nothing absolute, nothing of git's own.
export function safeRelative(rel: unknown): string | undefined {
  if (typeof rel !== "string" || !rel || rel.length > 4096 || rel.includes("\0") || path.isAbsolute(rel)) return undefined;
  const segs = rel.split("/");
  if (segs.some((s) => s === "" || s === "." || s === ".." || s === ".git")) return undefined;
  return rel;
}

const within = (p: string, root: string): boolean => p === root || p.startsWith(root.endsWith("/") ? root : `${root}/`);

// The files of a folder, without following links, by path relative to it.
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
      if (e.isDirectory()) {
        if (!walk(p, r)) return false;
      } else if (e.isSymbolicLink()) files.push({ path: r, size: 0, link: true });
      else if (e.isFile()) files.push({ path: r, size: fs.lstatSync(p).size });
    }
    return true;
  };
  const whole = walk(dir, "");
  return { files, ...(whole ? {} : { truncated: true }) };
}

// The bytes and entries under a folder, links not followed.
export function treeSize(dir: string): { bytes: number; files: number } {
  let bytes = 0;
  let files = 0;
  const walk = (d: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (files > WALK_MAX) return;
      const p = path.join(d, e.name);
      try {
        const st = fs.lstatSync(p);
        bytes += st.blocks ? st.blocks * 512 : st.size;
        files++;
        if (st.isDirectory()) walk(p);
      } catch {}
    }
  };
  walk(dir);
  return { bytes, files };
}

// Overlay marks a file deleted on the layer with a character device numbered 0:0.
const whiteout = (st: fs.Stats): boolean => st.isCharacterDevice() && st.rdev === 0;

function lstat(p: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(p);
  } catch {
    return undefined;
  }
}

function sameBytes(a: string, b: string, size: number): boolean {
  if (size > COMPARE_MAX) return false;
  try {
    return fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
}

// Files that make programs run, or decide what they or Claude Code may do, once they are in the original.
const SENSITIVE = [
  /^\.claude\//,
  /^\.mcp\.json$/,
  /^\.vscode\//,
  /^\.idea\//,
  /^\.husky\//,
  /^\.githooks\//,
  /(^|\/)\.envrc$/,
  /(^|\/)\.npmrc$/,
  /(^|\/)\.yarnrc(\.yml)?$/,
  /^\.pre-commit-config\.yaml$/,
  /^\.gitattributes$/,
  /^\.gitmodules$/,
  /^\.github\/workflows\//,
  /(^|\/)(CLAUDE|AGENTS)(\.local)?\.md$/,
];

// The files a layer holds otherwise than its folder. A folder deleted and made again shows only what it holds now.
export async function layerChanges(layer: Layer, since: number, max = LIST_MAX): Promise<{ changes: TempChange[]; truncated?: boolean }> {
  const changes: TempChange[] = [];
  let seen = 0;
  let whole = true;
  const note = (rel: string, change: TempChange["change"], up?: fs.Stats, low?: fs.Stats) => {
    changes.push({
      layer: layer.n,
      folder: layer.folder,
      path: rel,
      change,
      ...(up && !up.isSymbolicLink() && change !== "deleted" ? { size: up.size } : {}),
      ...(up?.isSymbolicLink() ? { link: true } : {}),
      ...(SENSITIVE.some((r) => r.test(rel)) ? { sensitive: true } : {}),
      ...(low && low.mtimeMs > since ? { originalChanged: true } : {}),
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
      if (e.name === ".git") continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      const up = lstat(path.join(layer.upper, r));
      if (!up) continue;
      const low = lstat(path.join(layer.folder, r));
      if (whiteout(up)) {
        if (low) note(r, "deleted", undefined, low);
      } else if (up.isDirectory()) walk(r);
      else if (!low) note(r, "added", up);
      else if (up.isSymbolicLink() || low.isSymbolicLink() || !low.isFile() || up.size !== low.size || !sameBytes(path.join(layer.upper, r), path.join(layer.folder, r), up.size)) note(r, "changed", up, low);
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
    const child = execFile("git", ["-C", folder, "check-ignore", "-z", "--stdin"], { timeout: 10_000, maxBuffer: PATCH_MAX }, (_e, out) => {
      const ignored = new Set(String(out ?? "").split("\0").filter(Boolean));
      for (const c of changes) if (ignored.has(c.path)) c.ignored = true;
      resolve();
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(changes.map((c) => c.path).join("\0") + "\0");
  });
}

function readText(p: string): { text?: string; binary?: boolean; tooLarge?: boolean } {
  const st = lstat(p);
  if (!st?.isFile()) return {};
  if (st.size > DIFF_TEXT_MAX) return { tooLarge: true };
  const data = fs.readFileSync(p);
  if (data.subarray(0, 8192).includes(0)) return { binary: true };
  return { text: data.toString("utf8") };
}

export function layerDiff(layer: Layer, rel: string, since: number): TempDiff {
  const up = lstat(path.join(layer.upper, rel));
  const low = lstat(path.join(layer.folder, rel));
  if (!up || up.isDirectory() || (whiteout(up) && !low)) throw Error("not changed");
  const change: TempChange["change"] = whiteout(up) ? "deleted" : low ? "changed" : "added";
  const before = low ? readText(path.join(layer.folder, rel)) : {};
  const after = change === "deleted" ? {} : readText(path.join(layer.upper, rel));
  return {
    path: rel,
    change,
    ...(before.text !== undefined ? { before: before.text } : {}),
    ...(after.text !== undefined ? { after: after.text } : {}),
    ...(before.binary || after.binary ? { binary: true } : {}),
    ...(before.tooLarge || after.tooLarge ? { tooLarge: true } : {}),
    ...(low && low.mtimeMs > since ? { originalChanged: true } : {}),
  };
}

// Makes the folders of `rel` under `root`, refusing a link or a file on the way, and gives the folder the file goes in.
function folderFor(root: string, rel: string, make = true): string {
  let at = fs.realpathSync(root);
  for (const seg of rel.split("/").slice(0, -1)) {
    const next = path.join(at, seg);
    const st = lstat(next);
    if (!st && !make) throw Error("not_found");
    if (!st) fs.mkdirSync(next, { mode: 0o755 });
    else if (!st.isDirectory()) throw Error(st.isSymbolicLink() ? "link" : "invalid");
    at = next;
  }
  return at;
}

// Writes a file in place of `target` through a new file beside it, so a reader sees the old file or the new one whole.
function writeBeside(target: string, data: Buffer, mode: number): void {
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.ccrc-${randomBytes(4).toString("hex")}`);
  fs.writeFileSync(temp, data, { flag: "wx", mode: mode & 0o777 });
  try {
    fs.renameSync(temp, target);
  } catch (e) {
    fs.rmSync(temp, { force: true });
    throw e;
  }
}

// Reads a regular file without following a link in its last part.
function readPlain(p: string): Buffer {
  const fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    if (!fs.fstatSync(fd).isFile()) throw Error("invalid");
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// Puts files of the layer into the original folder: a changed or added file replaces the original's, a deleted one is
// removed. Links and folders are never applied, and an original changed since the session started only with force.
export function applyLayer(layer: Layer, rels: string[], since: number, force: boolean): TempDone {
  const done: string[] = [];
  const refused: TempDone["refused"] = [];
  for (const raw of rels) {
    const rel = safeRelative(raw);
    if (!rel) {
      refused.push({ path: String(raw).slice(0, 4096), why: raw === ".git" || String(raw).split("/").includes(".git") ? "git" : "invalid" });
      continue;
    }
    try {
      const up = lstat(path.join(layer.upper, rel));
      if (!up) throw Error("not_found");
      if (up.isSymbolicLink()) throw Error("link");
      if (!whiteout(up) && !up.isFile()) throw Error("invalid");
      const dir = folderFor(layer.folder, rel, !whiteout(up));
      if (!within(dir, fs.realpathSync(layer.folder))) throw Error("invalid");
      const target = path.join(dir, path.basename(rel));
      const low = lstat(target);
      if (low?.isSymbolicLink()) throw Error("link");
      if (low && !low.isFile()) throw Error("invalid");
      if (low && low.mtimeMs > since && !force) throw Error("original_changed");
      if (whiteout(up)) {
        if (low) fs.unlinkSync(target);
      } else writeBeside(target, readPlain(path.join(layer.upper, rel)), up.mode);
      done.push(rel);
    } catch (e) {
      const why = e instanceof Error ? e.message : "";
      refused.push({ path: rel, why: ["not_found", "link", "invalid", "original_changed"].includes(why) ? why : "failed" });
    }
  }
  return { done, refused };
}

// A unified diff of the files, as a patch the original folder takes with `git apply` or `patch -p1`.
export async function layerPatch(layer: Layer, rels: string[]): Promise<{ patch: string; skipped: string[] }> {
  const parts: string[] = [];
  const skipped: string[] = [];
  let size = 0;
  for (const raw of rels) {
    const rel = safeRelative(raw);
    const up = rel ? lstat(path.join(layer.upper, rel)) : undefined;
    const low = rel ? lstat(path.join(layer.folder, rel)) : undefined;
    if (!rel || !up || up.isDirectory() || up.isSymbolicLink() || (low && !low.isFile())) {
      skipped.push(String(raw).slice(0, 4096));
      continue;
    }
    const before = low ? path.join(layer.folder, rel) : "/dev/null";
    const after = whiteout(up) ? "/dev/null" : path.join(layer.upper, rel);
    if (readText(before).binary || readText(after).binary) {
      skipped.push(rel);
      continue;
    }
    const out = await new Promise<string>((resolve) =>
      execFile("diff", ["-u", "--label", low ? `a/${rel}` : "/dev/null", "--label", whiteout(up) ? "/dev/null" : `b/${rel}`, before, after], { maxBuffer: PATCH_MAX }, (_e, stdout) => resolve(String(stdout ?? ""))),
    );
    size += out.length;
    if (size > PATCH_MAX) {
      skipped.push(rel);
      continue;
    }
    parts.push(out);
  }
  return { patch: parts.join(""), skipped };
}

// Copies regular files of the session's own folder into `to`, keeping their relative paths. Links are never copied,
// and nothing is read through a linked folder.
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
      const src = path.join(root, rel);
      const st = lstat(src);
      if (!st) throw Error("not_found");
      if (st.isSymbolicLink()) throw Error("link");
      if (!st.isFile() || !within(fs.realpathSync(path.dirname(src)), root)) throw Error("invalid");
      const dir = folderFor(to, rel);
      const target = path.join(dir, path.basename(rel));
      const there = lstat(target);
      if (there?.isSymbolicLink()) throw Error("link");
      if (there && (!there.isFile() || !overwrite)) throw Error(there.isFile() ? "exists" : "invalid");
      writeBeside(target, readPlain(src), st.mode);
      done.push(rel);
    } catch (e) {
      const why = e instanceof Error ? e.message : "";
      refused.push({ path: rel, why: ["not_found", "link", "invalid", "exists"].includes(why) ? why : "failed" });
    }
  }
  return { done, refused };
}
