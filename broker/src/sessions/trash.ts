import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { paths } from "../paths.ts";
import { TRASH_DAYS, type ItemKind, type TrashItem } from "../protocol.ts";
import { holdsMount } from "./folder-state.ts";

const DAY_MS = 86_400_000;
const META = "meta.json";
const META_MAX = 64 * 1024;
const ITEM = "item";
export const TRASH_ID = /^[0-9a-z]{1,12}-[0-9a-f]{8}$/;
const KINDS = new Set<ItemKind>(["file", "folder", "link"]);
const DIR_FLAGS = fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW;

// A step that cannot move what was asked for: the trash lies on another file system, or the name is taken.
export class TrashError extends Error {
  readonly code: "cross_device" | "exists";

  constructor(code: "cross_device" | "exists") {
    super(code);
    this.code = code;
  }
}

const at = (fh: fs.promises.FileHandle, name: string) => `/proc/self/fd/${fh.fd}/${name}`;

function isMeta(v: unknown): v is Omit<TrashItem, "id"> {
  const m = v as TrashItem;
  return !!m && typeof m.path === "string" && path.isAbsolute(m.path) && KINDS.has(m.kind) && Number.isFinite(m.at);
}

const crossDevice = (e: unknown) => (e as NodeJS.ErrnoException).code === "EXDEV";

// What link(2) answers on a file system that makes no hard links, or for a file the kernel will not link.
const NO_LINK = new Set(["EPERM", "EMLINK", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);
const taken = () => Object.assign(new Error("name taken"), { code: "EEXIST" });

// Moves `from` to the name `to`, never over something there: a folder into an empty one made under the name, else a
// hard link a taken name refuses, then the old name unlinked unless another thing came there (ENOENT, the link taken
// back, when another move took it). Without hard links, a rename after a look at the name, which a race can replace.
export async function moveNew(from: string, to: string, folder: boolean): Promise<void> {
  if (folder) {
    await fs.promises.mkdir(to, { mode: 0o700 });
    await fs.promises.rename(from, to).catch(async (e: unknown) => {
      await fs.promises.rmdir(to).catch(() => {});
      throw e;
    });
    return;
  }
  const linked = await fs.promises.lstat(from);
  try {
    await fs.promises.link(from, to);
  } catch (e) {
    if (!NO_LINK.has((e as NodeJS.ErrnoException).code ?? "")) throw e;
    if (await fs.promises.lstat(to).catch(() => undefined)) throw taken();
    await fs.promises.rename(from, to);
    return;
  }
  const [was, now] = await Promise.all([fs.promises.lstat(from).catch(() => undefined), fs.promises.lstat(to)]);
  if (!was) {
    if (now.ino === linked.ino && now.dev === linked.dev) await fs.promises.unlink(to).catch(() => {});
    throw Object.assign(new Error("moved meanwhile"), { code: "ENOENT" });
  }
  if (was.ino !== now.ino || was.dev !== now.dev) return;
  await fs.promises.unlink(from).catch(async (e: unknown) => {
    await fs.promises.unlink(to).catch(() => {});
    throw e;
  });
}

// Empties the folder held by `fh` (real path `real`) but for the name `keep`, opening each folder in it without following
// a link and giving the user write access first, so a read-only one (a module cache, say) empties too. A folder something
// is mounted on, or of another device than `dev`, stays with what it holds and the folders holding it. Whether it is empty.
async function empty(fh: fs.promises.FileHandle, real: string, dev: number, keep?: string): Promise<boolean> {
  await fh.chmod(((await fh.stat()).mode & 0o7777) | 0o700).catch(() => {});
  const entries = await fs.promises.readdir(at(fh, ""), { withFileTypes: true }).catch(() => undefined);
  if (!entries) return false;
  let all = true;
  for (const e of entries) {
    if (e.name === keep) continue;
    const name = at(fh, e.name);
    if (!e.isDirectory()) {
      const gone = await fs.promises.unlink(name).then(
        () => true,
        (err: NodeJS.ErrnoException) => (err.code === "ENOENT" ? true : err.code === "EISDIR" ? undefined : false),
      );
      if (gone !== undefined) {
        all &&= gone;
        continue;
      }
    }
    const sub = path.join(real, e.name);
    const child = holdsMount(sub) ? undefined : await fs.promises.open(name, DIR_FLAGS).catch(() => undefined);
    if (!child) {
      all = false;
      continue;
    }
    let emptied = false;
    try {
      emptied = (await child.stat()).dev === dev && (await empty(child, sub, dev));
    } finally {
      await child.close();
    }
    all &&= emptied && (await fs.promises.rmdir(name).then(() => true, () => false));
  }
  return all;
}

// Removes the item folder at the real path `where` with what it holds, on its own file system only, its meta.json last so
// an item that stays in part keeps its time for the next sweep; nothing at all while a file system is mounted in it.
async function remove(where: string): Promise<boolean> {
  if (holdsMount(where, true)) return false;
  const fh = await fs.promises.open(where, DIR_FLAGS).catch(() => undefined);
  if (!fh) return false;
  let emptied = false;
  try {
    emptied =
      (await empty(fh, where, (await fh.stat()).dev, META)) &&
      (await fs.promises.unlink(at(fh, META)).then(
        () => true,
        (e: NodeJS.ErrnoException) => e.code === "ENOENT",
      ));
  } finally {
    await fh.close();
  }
  return emptied && fs.promises.rmdir(where).then(() => true, () => false);
}

// What the phone deleted, each in a folder of its own (0700) under the trash: the thing itself, moved there by one
// rename, as `item`, and `meta.json` with where it was, what it was, its size or how many files and folders it held,
// when and from which device. Nothing is copied: a thing on another file system than the trash is not deleted.
// After TRASH_DAYS it is removed, links in it removed as links, never what another file system mounted in it holds.
export class Trash {
  private readonly dirOf: () => string;
  now: () => number;
  // The items a sweep removes or a restore takes out now, each by one of them only.
  private readonly busy = new Set<string>();

  constructor(dir: () => string, now = () => Date.now()) {
    this.dirOf = dir;
    this.now = now;
  }

  // The trash folder, made on first use, held open so every step after names files through it.
  private async open(): Promise<fs.promises.FileHandle> {
    await fs.promises.mkdir(this.dirOf(), { recursive: true, mode: 0o700 });
    return fs.promises.open(this.dirOf(), DIR_FLAGS);
  }

  // Moves `name` out of the folder held by `parent` into the trash; `ready` may refuse it right before the move.
  async put(parent: fs.promises.FileHandle, name: string, meta: Omit<TrashItem, "id" | "at">, ready?: () => Promise<void>): Promise<TrashItem> {
    const trash = await this.open();
    try {
      if ((await parent.stat()).dev !== (await trash.stat()).dev) throw new TrashError("cross_device");
      const when = this.now();
      const id = `${when.toString(36)}-${randomBytes(4).toString("hex")}`;
      await fs.promises.mkdir(at(trash, id), { mode: 0o700 });
      await trash.sync().catch(() => {});
      const item = await fs.promises.open(at(trash, id), DIR_FLAGS);
      const stored = { ...meta, at: when };
      let moved = false;
      try {
        const file = await fs.promises.open(at(item, META), "wx", 0o600);
        try {
          await file.writeFile(JSON.stringify(stored));
          await file.sync().catch(() => {});
        } finally {
          await file.close();
        }
        await ready?.();
        await fs.promises.rename(at(parent, name), at(item, ITEM)).catch((e: unknown) => {
          throw crossDevice(e) ? new TrashError("cross_device") : e;
        });
        moved = true;
        await item.sync().catch(() => {});
        await parent.sync().catch(() => {});
        return { id, ...stored };
      } finally {
        await item.close();
        if (!moved) {
          await fs.promises.rm(at(trash, `${id}/${META}`), { force: true }).catch(() => {});
          await fs.promises.rmdir(at(trash, id)).catch(() => {});
        }
      }
    } finally {
      await trash.close();
    }
  }

  // An item the trash keeps: one TRASH_DAYS old is gone, removed by a sweep or not yet.
  async get(id: string): Promise<TrashItem | undefined> {
    const item = await this.meta(id);
    return item && item.at > this.now() - TRASH_DAYS * DAY_MS ? item : undefined;
  }

  private async meta(id: string): Promise<TrashItem | undefined> {
    if (!TRASH_ID.test(id)) return undefined;
    const dir = path.join(this.dirOf(), id);
    try {
      const fh = await fs.promises.open(path.join(dir, META), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      let v: unknown;
      try {
        if ((await fh.stat()).size > META_MAX) return undefined;
        v = JSON.parse(await fh.readFile("utf8"));
      } finally {
        await fh.close();
      }
      if (!isMeta(v) || !(await fs.promises.lstat(path.join(dir, ITEM)).catch(() => undefined))) return undefined;
      return { ...v, id };
    } catch {
      return undefined;
    }
  }

  // Everything in the trash, newest first.
  async list(): Promise<TrashItem[]> {
    const names = await fs.promises.readdir(this.dirOf()).catch(() => [] as string[]);
    const items = await Promise.all(names.filter((n) => TRASH_ID.test(n)).map((n) => this.get(n)));
    return items.filter((i): i is TrashItem => i !== undefined).sort((x, y) => y.at - x.at);
  }

  // Where an item lies in the trash, for a look through a folder before it comes back.
  itemPath(id: string): string {
    return path.join(this.dirOf(), id, ITEM);
  }

  // Moves the item `id` back into the folder held by `parent` as `name`, never over something there; `ready` may refuse
  // it right before the move. One the trash no longer keeps, or a sweep is removing, is not found.
  async takeOut(id: string, parent: fs.promises.FileHandle, name: string, ready?: () => Promise<void>): Promise<void> {
    if (!TRASH_ID.test(id)) throw new TrashError("exists");
    if (!(await this.get(id)) || this.busy.has(id)) throw Object.assign(new Error("not in the trash"), { code: "ENOENT" });
    this.busy.add(id);
    const trash = await this.open().catch((e: unknown) => {
      this.busy.delete(id);
      throw e;
    });
    try {
      const item = await fs.promises.open(at(trash, id), DIR_FLAGS);
      try {
        if ((await parent.stat()).dev !== (await item.stat()).dev) throw new TrashError("cross_device");
        const folder = (await fs.promises.lstat(at(item, ITEM))).isDirectory();
        await ready?.();
        await moveNew(at(item, ITEM), at(parent, name), folder).catch((e: unknown) => {
          const code = (e as NodeJS.ErrnoException).code;
          throw crossDevice(e) ? new TrashError("cross_device") : code === "EEXIST" || code === "ENOTEMPTY" ? new TrashError("exists") : e;
        });
        await parent.sync().catch(() => {});
        await fs.promises.rm(at(item, META), { force: true });
      } finally {
        await item.close();
      }
      await fs.promises.rmdir(at(trash, id)).catch(() => {});
    } finally {
      this.busy.delete(id);
      await trash.close();
    }
  }

  // Removes what was deleted TRASH_DAYS ago or more, by its own time or, without one, its folder's; one that will not go
  // is tried again at the next sweep.
  async sweep(): Promise<number> {
    const dir = this.dirOf();
    const names = await fs.promises.readdir(dir).catch(() => [] as string[]);
    const real = await fs.promises.realpath(dir).catch(() => dir);
    const since = this.now() - TRASH_DAYS * DAY_MS;
    let removed = 0;
    for (const id of names) {
      if (!TRASH_ID.test(id)) continue;
      const when = (await this.meta(id))?.at ?? (await fs.promises.lstat(path.join(dir, id)).catch(() => undefined))?.mtimeMs;
      if (when === undefined || when > since || this.busy.has(id)) continue;
      this.busy.add(id);
      try {
        if (await remove(path.join(real, id))) removed++;
      } finally {
        this.busy.delete(id);
      }
    }
    return removed;
  }
}

export const trash = new Trash(() => paths.trashDir);
