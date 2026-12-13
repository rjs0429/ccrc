import fs from "node:fs";
import path from "node:path";
import type { Access } from "../file-scope.ts";
import { paths } from "../paths.ts";
import { ITEM_SHOW, type FolderListing, type ItemKind, type ItemSurvey, type ListEntry, type TrashItem } from "../protocol.ts";
import { fileHistory } from "./file-history.ts";
import { ReadError, folderEntries, scopedPath, tooDeep } from "./file-read.ts";
import { EditError, Refusals, fold, foldName, heldAt, linkNameRefusal, nameRefusal, realIfThere, secret, type Refusal } from "./file-write.ts";
import { PathSlow, fsOn, holdsMount, onPath, pathSlow, realOf, remoteAt, remoteMount } from "./folder-state.ts";
import { nameProblem, newNameProblem } from "./item-name.ts";
import { liveProcesses } from "./live.ts";
import { inside } from "./secret-paths.ts";
import { TrashError, moveNew, trash } from "./trash.ts";

// A folder renamed, deleted or brought back is looked through first, up to CHECK_MAX entries within CHECK_MS; one
// that holds more stays where it is. The sheet that asks before a deletion counts up to ITEM_SHOW within SHOW_MS.
const CHECK_MAX = 200_000;
const CHECK_MS = 5000;
const SHOW_MS = 2000;
const MARK_MS = 2000;
const NAME_TRIES = 100;
const DIR_FLAGS = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;

// What one request may change at a place: its rule, the refusals read once for it, and the folders kept as they are,
// folded as written and as real paths: where files open from (the session's folders, the file roots, the roots new
// sessions start in, the home folder) and where Claude Code sessions run now. Neither those nor a folder holding one
// is renamed or deleted. One on a mount that does not answer is kept by the real path last found for it on that mount;
// unsure: one was never found, so nothing is.
export interface Guard {
  a: Access;
  refusals: Refusals;
  kept: string[];
  unsure?: true;
}

const KNOWN_REAL_MAX = 1000;
const knownReal = new Map<string, { mount: string; real: string }>();

export async function guardOf(a: Access, roots: string[]): Promise<Guard> {
  const kept = new Set<string>();
  let unsure = false;
  for (const r of [...a.own, ...a.bases, ...(a.slowFolders ?? []), ...roots, paths.home, ...liveProcesses().map((l) => l.cwd)]) {
    if (!r || !path.isAbsolute(r)) continue;
    kept.add(fold(r));
    const mount = remoteMount(r);
    let real = mount ? await realOf(r) : (realIfThere(r) ?? "missing");
    if (mount && real === "slow") {
      const known = knownReal.get(r);
      if (known?.mount === mount) real = known.real;
    } else if (mount) {
      knownReal.delete(r);
      if (real !== "missing") knownReal.set(r, { mount, real });
      if (knownReal.size > KNOWN_REAL_MAX) knownReal.delete(knownReal.keys().next().value!);
    }
    if (real === "slow") unsure = true;
    else if (real !== "missing") kept.add(fold(real));
  }
  return { a, refusals: new Refusals(a.roots), kept: [...kept], ...(unsure ? { unsure: true as const } : {}) };
}

// Nothing changes while a kept folder's real path is not known.
function sure(g: Guard): void {
  if (g.unsure) throw new EditError("path_slow");
}

const holdsKept = (g: Guard, ...forms: string[]): boolean =>
  forms.some((x) => {
    const f = fold(x);
    return g.kept.some((k) => k === f || inside(k, f));
  });

const at = (fh: fs.promises.FileHandle, name: string) => `/proc/self/fd/${fh.fd}/${name}`;

function failure(e: unknown): Error {
  if (e instanceof EditError) return e;
  if (e instanceof TrashError) return new EditError(e.code);
  if (e instanceof PathSlow) return new EditError("path_slow");
  const code = (e as NodeJS.ErrnoException).code;
  if (code === "ENOENT") return new EditError("not_found");
  if (code === "EEXIST" || code === "ENOTEMPTY") return new EditError("exists");
  if (code === "EXDEV") return new EditError("cross_device");
  if (code === "ELOOP" || code === "ENOTDIR") return new EditError("denied");
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return new EditError("read_only", "permission");
  return new EditError("failed");
}

// The folder at `real` held open, checked to be that folder by the path the kernel names for what it opened; every
// step after names files through it, and the last one (still) checks that path again first.
async function hold(real: string): Promise<fs.promises.FileHandle> {
  const fh = await onPath(real, () => fs.promises.open(real, DIR_FLAGS)).catch((e: unknown) => {
    throw failure(e);
  });
  if (!(await heldAt(fh, real))) {
    await fh.close();
    throw new EditError("denied");
  }
  return fh;
}

async function still(fh: fs.promises.FileHandle, real: string): Promise<void> {
  if (!(await heldAt(fh, real))) throw new EditError("denied");
}

// The real path of a folder of this place: one of what opens here, or inside one. Outside, it is refused whether or not
// it exists.
async function folderIn(a: Access, dir: string): Promise<string> {
  try {
    return await scopedPath(dir, a.roots, [], true);
  } catch (e) {
    if (e instanceof ReadError && e.code === "path_slow") throw new EditError("path_slow");
    const missing = e instanceof ReadError && e.code === "not_found";
    throw new EditError(missing && a.roots.some((r) => dir === r || inside(dir, r)) ? "not_found" : "denied");
  }
}

interface Item {
  abs: string;
  // The real folder it lies in; real: its path there, a link not followed.
  parent: string;
  name: string;
  real: string;
  st: fs.Stats;
  kind: ItemKind;
}

const kindOf = (st: fs.Stats): ItemKind => (st.isSymbolicLink() ? "link" : st.isDirectory() ? "folder" : "file");

// A folder is secret when every file in it would be.
const secretAs = (p: string, folder: boolean): boolean => secret(p) || (folder && secret(path.join(p, "_")));

const lower = foldName;

// A thing the phone may rename or delete: in a folder of this place, by both its paths neither secret (refused as a
// thing outside is) nor in a refused place, not kept, no mount point nor holding one, not a folder with .git right in
// it or holding a refused place. A link is the link itself, but one named as a repository or a settings folder stays.
async function itemAt(g: Guard, abs: string): Promise<Item> {
  const name = path.basename(abs);
  if (!path.isAbsolute(abs) || abs.includes("\0") || abs === "/" || nameProblem(name)) throw new EditError("invalid");
  if (secret(abs)) throw new EditError("denied");
  if (g.a.temp || g.a.layers) throw new EditError("read_only", "temp");
  sure(g);
  const parent = await folderIn(g.a, path.dirname(abs));
  const real = path.join(parent, name);
  if (secret(real)) throw new EditError("denied");
  if (holdsMount(real, true)) throw new EditError("read_only", "mount");
  const st = await lstatOf(real);
  if (!st) throw new EditError("not_found");
  const kind = kindOf(st);
  if (kind === "folder" && (secretAs(abs, true) || secretAs(real, true))) throw new EditError("denied");
  await refusalsFor(g, abs, real);
  const why = g.refusals.of(abs, real) ?? (kind === "link" ? linkNameRefusal(lower(name)) : undefined);
  if (why) throw why === "secret" ? new EditError("denied") : new EditError("read_only", why);
  if (holdsKept(g, abs, real)) throw new EditError("read_only", "root");
  if (kind === "folder") {
    if (await lstatOf(path.join(real, ".git"))) throw new EditError("read_only", "repo");
    const held = g.refusals.holds(abs, real);
    if (held) throw new EditError("read_only", held);
  }
  return { abs, parent, name, real, st, kind };
}

// What lies at p, links not followed, through its mount's lane; undefined when nothing is there.
const lstatOf = (p: string): Promise<fs.Stats | undefined> =>
  fsOn.lstat(p).catch((e: unknown) => {
    if (e instanceof PathSlow) throw failure(e);
    return undefined;
  });

// The same for a real path (no links on its way), its mount found by the table alone.
const lstatReal = (p: string): Promise<fs.Stats | undefined> => (remoteAt(p) ? lstatOf(p) : fs.promises.lstat(p).catch(() => undefined));

// Reads ahead what the refusals of a request need for these paths and those in their folder.
const refusalsFor = (g: Guard, abs: string, real: string): Promise<void> =>
  g.refusals.load(abs, real).catch((e: unknown) => {
    throw failure(e);
  });

// The same thing still lies at the name in the folder held: a swap between the check and the change refuses it.
async function same(parent: fs.promises.FileHandle, it: Item): Promise<void> {
  const now = await onPath(it.real, () => fs.promises.lstat(at(parent, it.name))).catch((e: unknown) => {
    if (e instanceof PathSlow) throw failure(e);
    return undefined;
  });
  if (!now || now.ino !== it.st.ino || now.dev !== it.st.dev || kindOf(now) !== it.kind) throw new EditError("not_found");
}

// A new name's place in the folder for a thing of `kind`: neither secret nor refused, by the path as written and the
// real one; a folder there holds no refused place, and a link is not named as a repository or a settings folder.
async function nameAllowed(g: Guard, abs: string, real: string, kind: ItemKind): Promise<void> {
  const folder = kind === "folder";
  if (secretAs(abs, folder) || secretAs(real, folder)) throw new EditError("read_only", "secret");
  await refusalsFor(g, abs, real);
  const why = g.refusals.of(abs, real) ?? (folder ? g.refusals.holds(abs, real) : kind === "link" ? linkNameRefusal(lower(path.basename(abs))) : undefined);
  if (why) throw new EditError("read_only", why);
}

interface Survey {
  files: number;
  folders: number;
  more: boolean;
  why?: Refusal;
}

// A look through the folder at `real` without following links: how many files and folders it holds, up to `max`
// entries within `ms`, and the first name in it refused by itself (a secret, .git, Claude Code's or VS Code's
// settings, a link named as their folders), a secret by where it shows: under each of `shown`. A folder that does not
// open is refused for its permission, and one on another file system (mounted there) is not entered.
async function survey(real: string, shown: string[], max: number, ms: number): Promise<Survey> {
  const out: Survey = { files: 0, folders: 0, more: false };
  const until = Date.now() + ms;
  const dev = (await lstatOf(real))?.dev;
  const stack: [string, string, string[]][] = [[real, "", shown.map((s) => lower(path.basename(s)))]];
  while (stack.length) {
    const [dir, rel, dirNames] = stack.pop()!;
    try {
      for await (const e of folderEntries(dir)) {
        if (out.files + out.folders >= max || Date.now() > until) return { ...out, more: true };
        const r = path.join(rel, e.name);
        const name = lower(e.name);
        const why = shown.some((s) => secret(path.join(s, r)))
          ? "secret"
          : (dirNames.map((n) => nameRefusal(n, name)).find(Boolean) ?? (e.isSymbolicLink() ? linkNameRefusal(name) : undefined));
        if (why) return { ...out, why };
        if (e.isDirectory()) {
          const sub = path.join(dir, e.name);
          if (holdsMount(sub) || (await lstatReal(sub))?.dev !== dev) return { ...out, why: "mount" };
          out.folders++;
          stack.push([sub, r, [name]]);
        } else out.files++;
      }
    } catch (e) {
      if (e instanceof EditError) throw e;
      if (e instanceof ReadError && e.code === "path_slow") throw new EditError("path_slow");
      return { ...out, why: "permission" };
    }
  }
  return out;
}

async function checkInside(real: string, shown: string[]): Promise<Survey> {
  const s = await survey(real, shown, CHECK_MAX, CHECK_MS);
  if (s.why) throw new EditError("read_only", s.why);
  if (s.more) throw new EditError("too_many");
  return s;
}

// What a deletion would take, for the sheet that asks first.
export async function surveyItem(g: Guard, abs: string): Promise<ItemSurvey> {
  const it = await itemAt(g, abs);
  if (it.kind !== "folder") return { kind: it.kind };
  const s = await survey(it.real, [abs, it.real], ITEM_SHOW, SHOW_MS);
  if (s.why) throw new EditError("read_only", s.why);
  return { kind: "folder", files: s.files, folders: s.folders, ...(s.more ? { more: true as const } : {}) };
}

// Makes an empty file or folder `name` in `folder`, never over something there, with the permissions the umask leaves.
export async function makeItem(g: Guard, folder: string, name: string, kind: "file" | "folder"): Promise<{ path: string; real: string }> {
  if (!path.isAbsolute(folder) || folder.includes("\0") || newNameProblem(name)) throw new EditError("invalid");
  if (g.a.temp || g.a.layers) throw new EditError("read_only", "temp");
  sure(g);
  const parent = await folderIn(g.a, folder);
  const abs = path.join(folder, name);
  const real = path.join(parent, name);
  await nameAllowed(g, abs, real, kind);
  const fh = await hold(parent);
  try {
    await fsOn.access(parent, fs.constants.W_OK).catch((e: unknown) => {
      throw e instanceof PathSlow ? e : new EditError("read_only", "permission");
    });
    await still(fh, parent);
    if (kind === "folder") await onPath(parent, () => fs.promises.mkdir(at(fh, name), { mode: 0o777 }));
    else await onPath(parent, async () => (await fs.promises.open(at(fh, name), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o666)).close());
    await fh.sync().catch(() => {});
    return { path: abs, real };
  } catch (e) {
    throw failure(e);
  } finally {
    await fh.close();
  }
}

// Renames a thing within its folder, never over something there. A file's history goes with it, and so do those of
// the files in a folder.
export async function renameItem(g: Guard, abs: string, name: string): Promise<{ kind: ItemKind; real: string; path: string; to: string }> {
  if (newNameProblem(name)) throw new EditError("invalid");
  const it = await itemAt(g, abs);
  if (name === it.name) throw new EditError("invalid");
  const to = path.join(path.dirname(abs), name);
  const toReal = path.join(it.parent, name);
  await nameAllowed(g, to, toReal, it.kind);
  if (it.kind === "folder") await checkInside(it.real, [abs, it.real, to]);
  const fh = await hold(it.parent);
  try {
    await same(fh, it);
    await still(fh, it.parent);
    await onPath(it.parent, () => moveNew(at(fh, it.name), at(fh, name), it.kind === "folder"));
    await fh.sync().catch(() => {});
  } catch (e) {
    throw failure(e);
  } finally {
    await fh.close();
  }
  if (it.kind !== "link") await fileHistory.move(it.real, toReal, it.kind === "folder").catch(() => {});
  return { kind: it.kind, real: it.real, path: to, to: toReal };
}

// Moves a thing to the trash, with what it held and the history of its files, which comes back with it.
export async function trashItem(g: Guard, abs: string, device?: string): Promise<{ item: TrashItem; real: string }> {
  const it = await itemAt(g, abs);
  const held = it.kind === "folder" ? await checkInside(it.real, [abs, it.real]) : undefined;
  const fh = await hold(it.parent);
  try {
    await same(fh, it);
    const item = await onPath(it.parent, () =>
      trash.put(
        fh,
        it.name,
        {
          path: abs,
          kind: it.kind,
          ...(held ? { files: held.files, folders: held.folders } : { size: it.st.size }),
          ...(device ? { device } : {}),
        },
        () => still(fh, it.parent),
      ),
    );
    if (it.kind !== "link") await fileHistory.move(it.real, trash.itemPath(item.id), it.kind === "folder").catch(() => {});
    return { item, real: it.real };
  } catch (e) {
    throw failure(e);
  } finally {
    await fh.close();
  }
}

// Whether the rule opens the place a thing was deleted from: the trash shows and brings back only that.
export const shows = (a: Access, p: string): boolean => !secret(p) && a.roots.some((r) => inside(p, r));

export async function trashList(a: Access): Promise<TrashItem[]> {
  return (await trash.list()).filter((i) => shows(a, i.path));
}

// A name not taken: "a (2).txt" for a file, "a (2)" for a folder.
function numbered(name: string, n: number, folder: boolean): string {
  const dot = folder ? -1 : name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
}

// The real folder `dir`, made again with the folders above it that are gone, each strictly inside what opens here.
async function madeFolder(g: Guard, dir: string): Promise<string> {
  const missing: string[] = [];
  let up = dir;
  while (!(await lstatOf(up))) {
    if (!g.a.roots.some((r) => inside(up, r))) throw new EditError("denied");
    missing.unshift(path.basename(up));
    up = path.dirname(up);
  }
  let real = await folderIn(g.a, up);
  for (const name of missing) {
    up = path.join(up, name);
    await nameAllowed(g, up, path.join(real, name), "folder");
    const fh = await hold(real);
    try {
      await onPath(real, () => fs.promises.mkdir(at(fh, name), { mode: 0o777 })).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "EEXIST") throw e;
      });
    } catch (e) {
      throw failure(e);
    } finally {
      await fh.close();
    }
    real = await folderIn(g.a, up);
  }
  return real;
}

// Brings a thing back from the trash to where it was, through the same rule as a deletion; under a free name when its
// own is taken, its folder made again when gone.
export async function restoreItem(g: Guard, id: string): Promise<{ item: TrashItem; path: string; name: string }> {
  const item = await trash.get(id);
  if (!item) throw new EditError("not_found");
  if (tooDeep(item.path)) throw new EditError("too_deep");
  if (g.a.temp || g.a.layers) throw new EditError("read_only", "temp");
  if (!shows(g.a, item.path)) throw new EditError("denied");
  sure(g);
  const dir = path.dirname(item.path);
  const own = path.basename(item.path);
  const st = await fs.promises.lstat(trash.itemPath(id)).catch(() => undefined);
  if (!st) throw new EditError("not_found");
  const kind = kindOf(st);
  if (kind === "folder" && holdsMount(await fs.promises.realpath(trash.itemPath(id)).catch(() => trash.itemPath(id)), true)) throw new EditError("read_only", "mount");
  const parent = await madeFolder(g, dir);
  if (kind === "folder") await checkInside(trash.itemPath(id), [item.path]);
  const fh = await hold(parent);
  try {
    for (let n = 1; n <= NAME_TRIES; n++) {
      const name = n === 1 ? own : numbered(own, n, kind === "folder");
      if (nameProblem(name)) break;
      const abs = path.join(dir, name);
      await nameAllowed(g, abs, path.join(parent, name), kind);
      if (await onPath(parent, () => fs.promises.lstat(at(fh, name))).catch((e: unknown) => (e instanceof PathSlow ? Promise.reject(e) : undefined))) continue;
      try {
        await onPath(parent, () => trash.takeOut(id, fh, name, () => still(fh, parent)));
      } catch (e) {
        if (e instanceof TrashError && e.code === "exists") continue;
        throw e;
      }
      if (kind !== "link") await fileHistory.move(trash.itemPath(id), path.join(parent, name), kind === "folder", false).catch(() => {});
      return { item, path: abs, name };
    }
    throw new EditError("exists");
  } catch (e) {
    throw failure(e);
  } finally {
    await fh.close();
  }
}

const writableFolder = (real: string): Promise<boolean> => fsOn.access(real, fs.constants.W_OK).then(
  () => true,
  () => false,
);

// Whether an entry of the folder at `abs` (real: `real`) stays as it is: the rule of itemAt, by its name and paths. A
// folder on a remote mount is looked into through its lane until `until`, and stays once that passed or it does not
// answer; a mount point is not looked into.
async function fixedEntry(g: Guard, abs: string, real: string, e: ListEntry, until: number): Promise<boolean> {
  const p = path.join(abs, e.name);
  const r = path.join(real, e.name);
  if (nameProblem(e.name) || g.refusals.of(p, r) || holdsKept(g, p, r)) return true;
  if (e.link && linkNameRefusal(lower(e.name))) return true;
  if (e.link) return false;
  if (holdsMount(r)) return true;
  if (!e.dir) return false;
  if (!remoteAt(r)) return Boolean(fs.lstatSync(path.join(r, ".git"), { throwIfNoEntry: false })) || Boolean(g.refusals.holds(p, r));
  if (Date.now() > until || pathSlow(r)) return true;
  return Boolean(await lstatOf(path.join(r, ".git"))) || Boolean(g.refusals.holds(p, r));
}

// Marks a page of a folder for the explorer's menus: whether the phone may make things in it (make), and the entries
// it may neither rename, delete nor show the history of (fixed). What a folder entry holds is looked through only when
// it is renamed or deleted.
export async function markListing(g: Guard, listing: FolderListing): Promise<void> {
  const abs = listing.path;
  const real = await scopedPath(abs, g.a.roots, [], true).catch(() => undefined);
  const read = real !== undefined && (await g.refusals.load(path.join(abs, "_"), path.join(real, "_")).then(() => true, () => false));
  const open = read && !g.unsure && !g.a.temp && !g.a.layers && !secret(abs) && !g.refusals.of(abs, real) && (await writableFolder(real));
  if (open) listing.make = true;
  const until = Date.now() + MARK_MS;
  for (const e of listing.entries) if (!open || (await fixedEntry(g, abs, real, e, until).catch(() => true))) e.fixed = true;
}

// Empties the trash of what is past its days and the history of what is past its days or room.
export async function sweepKept(): Promise<void> {
  await Promise.all([trash.sweep().catch(() => 0), fileHistory.sweep().catch(() => {})]);
}
