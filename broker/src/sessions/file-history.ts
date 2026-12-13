import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { paths } from "../paths.ts";
import { HISTORY_BYTES, HISTORY_DAYS, HISTORY_MAX, MAX_EDIT_BYTES, type VersionWhy } from "../protocol.ts";
import { inside } from "./secret-paths.ts";
import { SAFE, gitEnv } from "./worktrees.ts";

const DAY_MS = 86_400_000;
const INDEX = "index.json";
const INDEX_MAX = 1 << 20;
const KEY = /^[0-9a-f]{64}$/;
export const VERSION_ID = /^[0-9a-z]{1,12}-[0-9a-f]{8}$/;
const WHY = new Set<VersionWhy>(["save", "undo", "merge", "restore", "apply"]);
const GIT_MS = 3000;

export interface Version {
  id: string;
  at: number;
  size: number;
  why: VersionWhy;
  device?: string;
}

// A version as the index holds it: another ccrc may have kept it for a cause this one does not list, and it stays in
// the index and on disk under the same limits, unlisted.
type Kept = Omit<Version, "why"> & { why: unknown };

// A file's versions, oldest first, under the real path they were kept for.
interface Index {
  path: string;
  versions: Kept[];
}

const keyOf = (real: string) => createHash("sha256").update(real).digest("hex");

function isIndex(v: unknown): v is Index {
  const ix = v as Index;
  return (
    !!ix &&
    typeof ix.path === "string" &&
    path.isAbsolute(ix.path) &&
    Array.isArray(ix.versions) &&
    ix.versions.every((x) => !!x && typeof x.id === "string" && VERSION_ID.test(x.id) && Number.isFinite(x.at) && Number.isSafeInteger(x.size))
  );
}

const known = (v: Kept): v is Version => WHY.has(v.why as VersionWhy);

const gone = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

class IndexLost extends Error {}

// A new file whose bytes reach the disk before anything names it.
async function writeNew(file: string, data: string | Buffer): Promise<void> {
  const fh = await fs.promises.open(file, "wx", 0o600);
  try {
    await fh.writeFile(data);
    await fh.sync().catch(() => {});
  } finally {
    await fh.close();
  }
}

// The bytes ccrc replaced in a file each time it wrote one (a save, the undo of a save, a merged save, a version put
// back, a temporary session's change applied), kept by the file's real path in a folder of its own: index.json and one
// file per version, all private to the user. Nothing the laptop changes is kept. One change at a time runs.
export class FileHistory {
  private readonly dirOf: () => string;
  now: () => number;
  // The bytes all versions together may take.
  room: number;
  private queue: Promise<unknown> = Promise.resolve();
  // What all versions take, once a sweep counted them.
  private total?: number;

  constructor(dir: () => string, now = () => Date.now(), room = HISTORY_BYTES) {
    this.dirOf = dir;
    this.now = now;
    this.room = room;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  private folder(real: string): string {
    return path.join(this.dirOf(), keyOf(real));
  }

  // The file's index, or undefined when it has none. One a crash left empty or as zero bytes is made again from the
  // versions in the folder when the caller names the file's real path, and throws IndexLost otherwise; any other that
  // cannot be read or made out throws and is never written over.
  private async read(dir: string, real?: string): Promise<Index | undefined> {
    let fh: fs.promises.FileHandle;
    try {
      fh = await fs.promises.open(path.join(dir, INDEX), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    } catch (e) {
      if (gone(e)) return undefined;
      throw e;
    }
    let raw: Buffer;
    try {
      if ((await fh.stat()).size > INDEX_MAX) throw Error("index too large");
      raw = await fh.readFile();
    } finally {
      await fh.close();
    }
    if (raw.every((b) => b === 0)) {
      if (real === undefined) throw new IndexLost("index lost");
      return { path: real, versions: await this.versionFiles(dir) };
    }
    const v: unknown = JSON.parse(raw.toString("utf8"));
    if (!isIndex(v)) throw Error("index not understood");
    return v;
  }

  // The versions a folder holds by their names, each kept at the time its name tells and taken for a save's.
  private async versionFiles(dir: string): Promise<Kept[]> {
    const out: Kept[] = [];
    for (const id of await fs.promises.readdir(dir)) {
      if (!VERSION_ID.test(id)) continue;
      const st = await fs.promises.lstat(path.join(dir, id)).catch(() => undefined);
      if (st?.isFile()) out.push({ id, at: parseInt(id, 36), size: st.size, why: "save" });
    }
    return out.sort((x, y) => x.at - y.at);
  }

  private async write(dir: string, ix: Index): Promise<void> {
    const tmp = path.join(dir, `.${INDEX}-${randomBytes(6).toString("hex")}.tmp`);
    try {
      await writeNew(tmp, JSON.stringify(ix));
      await fs.promises.rename(tmp, path.join(dir, INDEX));
    } catch (e) {
      await fs.promises.rm(tmp, { force: true });
      throw e;
    }
  }

  private async rid(dir: string, versions: Kept[]): Promise<void> {
    for (const v of versions) await fs.promises.rm(path.join(dir, v.id), { force: true }).catch(() => {});
  }

  // Keeps `data`, the bytes the file at `real` held before a write replaced them; gives the version's id.
  keep(real: string, data: Buffer, why: VersionWhy, device?: string): Promise<string> {
    return this.serial(async () => {
      await fs.promises.mkdir(this.dirOf(), { recursive: true, mode: 0o700 });
      const dir = this.folder(real);
      await fs.promises.mkdir(dir, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "EEXIST") throw e;
      });
      const ix = (await this.read(dir, real)) ?? { path: real, versions: [] };
      const at = this.now();
      const id = `${at.toString(36)}-${randomBytes(4).toString("hex")}`;
      await writeNew(path.join(dir, id), data);
      const out: Kept[] = [...ix.versions, { id, at, size: data.length, why, ...(device ? { device } : {}) }];
      const over = out.splice(0, Math.max(0, out.length - HISTORY_MAX));
      await this.write(dir, { ...ix, path: real, versions: out });
      await this.rid(dir, over);
      if (this.total !== undefined) this.total += data.length - over.reduce((n, v) => n + v.size, 0);
      if (this.total === undefined || this.total > this.room) setImmediate(() => void this.sweep().catch(() => {}));
      return id;
    });
  }

  // Takes back a version kept for a write that did not happen.
  drop(real: string, id: string): Promise<void> {
    return this.serial(async () => {
      const dir = this.folder(real);
      const ix = await this.read(dir, real);
      const v = ix?.versions.find((x) => x.id === id);
      if (!ix || !v) return;
      await this.write(dir, { ...ix, versions: ix.versions.filter((x) => x !== v) });
      await this.rid(dir, [v]);
      if (this.total !== undefined) this.total -= v.size;
    });
  }

  // The versions of the file at `real` within HISTORY_DAYS, newest first.
  async list(real: string): Promise<Version[]> {
    const ix = await this.read(this.folder(real), real).catch(() => undefined);
    const since = this.now() - HISTORY_DAYS * DAY_MS;
    return (ix?.path === real ? ix.versions : []).filter((v): v is Version => known(v) && v.at > since).reverse();
  }

  // A version's bytes, when the file at `real` has it.
  async bytes(real: string, id: string): Promise<Buffer | undefined> {
    if (!VERSION_ID.test(id) || !(await this.list(real)).some((v) => v.id === id)) return undefined;
    try {
      const fh = await fs.promises.open(path.join(this.folder(real), id), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const st = await fh.stat();
        return st.isFile() && st.size <= MAX_EDIT_BYTES ? await fh.readFile() : undefined;
      } finally {
        await fh.close();
      }
    } catch {
      return undefined;
    }
  }

  // A file renamed from `from` to `to` takes its versions along; a folder renamed so takes those of every file in it.
  // The versions `to` had, left by a file deleted there, are set apart rather than mixed in: all of them, or with clear
  // false only those a moved file's versions replace.
  move(from: string, to: string, folder: boolean, clear = true): Promise<void> {
    return this.serial(async () => {
      const { pairs, there } = folder ? await this.under(from, to) : { pairs: new Map([[from, to]]), there: [to] };
      if (clear) for (const p of there) await this.setApart(p);
      for (const [a, b] of pairs) {
        const src = this.folder(a);
        const ix = await this.read(src, a).catch(() => undefined);
        if (!ix) continue;
        await this.setApart(b);
        await this.write(src, { ...ix, path: b });
        await fs.promises.rename(src, this.folder(b));
      }
    });
  }

  // The files with versions under `from`, each to its path under `to`, and those with versions under `to`.
  private async under(from: string, to: string): Promise<{ pairs: Map<string, string>; there: string[] }> {
    const pairs = new Map<string, string>();
    const there: string[] = [];
    for (const key of await fs.promises.readdir(this.dirOf()).catch(() => [] as string[])) {
      if (!KEY.test(key)) continue;
      const ix = await this.read(path.join(this.dirOf(), key)).catch(() => undefined);
      if (ix && inside(ix.path, from)) pairs.set(ix.path, path.join(to, path.relative(from, ix.path)));
      if (ix && inside(ix.path, to)) there.push(ix.path);
    }
    return { pairs, there };
  }

  // Moves the versions kept for `p` under a key no path has, where they stay unlisted until they expire.
  private async setApart(p: string): Promise<void> {
    await fs.promises.rename(this.folder(p), this.folder(`${p}\0${randomBytes(6).toString("hex")}`)).catch((e: unknown) => {
      if (!gone(e)) throw e;
    });
  }

  // Drops what is past HISTORY_DAYS, whatever lies in a file's folder besides its index and versions, folders left
  // empty, and then the oldest versions while all of them take more than they may. A folder whose index cannot be
  // read or made out is left as it is, or once every version in it is past HISTORY_DAYS when a crash emptied the index.
  sweep(): Promise<void> {
    return this.serial(async () => {
      const root = this.dirOf();
      let keys: string[];
      try {
        keys = await fs.promises.readdir(root);
      } catch (e) {
        if (gone(e)) this.total = 0;
        return;
      }
      const since = this.now() - HISTORY_DAYS * DAY_MS;
      const all: { dir: string; v: Kept }[] = [];
      const kept = new Map<string, Index>();
      for (const key of keys) {
        if (!KEY.test(key)) continue;
        const dir = path.join(root, key);
        if (!(await fs.promises.lstat(dir)).isDirectory()) continue;
        let ix: Index | undefined;
        try {
          ix = await this.read(dir);
        } catch (e) {
          if (e instanceof IndexLost && !(await this.versionFiles(dir)).some((v) => v.at > since)) await fs.promises.rm(dir, { recursive: true, force: true });
          continue;
        }
        const names = new Set(await fs.promises.readdir(dir));
        const versions = (ix?.versions ?? []).filter((v) => v.at > since && names.has(v.id));
        for (const n of names) if (n !== INDEX && !versions.some((v) => v.id === n)) await fs.promises.rm(path.join(dir, n), { recursive: true, force: true });
        if (!ix || !versions.length) {
          await fs.promises.rm(dir, { recursive: true, force: true });
          continue;
        }
        if (versions.length !== ix.versions.length) await this.write(dir, { ...ix, versions });
        kept.set(dir, { ...ix, versions });
        for (const v of versions) all.push({ dir, v });
      }
      let total = all.reduce((n, x) => n + x.v.size, 0);
      if (total > this.room) {
        all.sort((x, y) => x.v.at - y.v.at);
        const touched = new Set<string>();
        for (const { dir, v } of all) {
          if (total <= this.room) break;
          const ix = kept.get(dir)!;
          ix.versions = ix.versions.filter((x) => x !== v);
          await this.rid(dir, [v]);
          total -= v.size;
          touched.add(dir);
        }
        for (const dir of touched) {
          const ix = kept.get(dir)!;
          if (ix.versions.length) await this.write(dir, ix);
          else await fs.promises.rm(dir, { recursive: true, force: true });
        }
      }
      this.total = total;
    });
  }
}

export const fileHistory = new FileHistory(() => paths.fileHistoryDir);

function gitRun(dir: string, args: string[], max: number): Promise<{ code: number; out: Buffer }> {
  return new Promise((resolve) => {
    execFile(
      "git",
      [...SAFE, "-C", dir, ...args],
      { timeout: GIT_MS, maxBuffer: max, encoding: "buffer", env: gitEnv() },
      (err, stdout) => {
        const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : -1) : 0;
        resolve({ code, out: stdout });
      },
    );
  });
}

// What git holds at HEAD for the file at `real` (its size, and its bytes up to MAX_EDIT_BYTES), when the file lies in
// a work tree whose HEAD has it. Read as a blob by object name, so the repository's filters, textconv, hooks and
// fsmonitor run nothing, and no object is fetched.
export async function headVersion(real: string): Promise<{ size: number; data?: Buffer } | undefined> {
  const dir = path.dirname(real);
  const top = await gitRun(dir, ["rev-parse", "--show-toplevel"], 1 << 16);
  if (top.code !== 0) return undefined;
  const root = await fs.promises.realpath(top.out.toString("utf8").trim()).catch(() => undefined);
  if (!root || !inside(real, root)) return undefined;
  const rel = path.relative(root, real).split(path.sep).join("/");
  const oid = await gitRun(root, ["rev-parse", "--verify", "--quiet", `HEAD:${rel}`], 1 << 12);
  const name = oid.out.toString("utf8").trim();
  if (oid.code !== 0 || !/^[0-9a-f]{40,64}$/.test(name)) return undefined;
  const type = await gitRun(root, ["cat-file", "-t", name], 1 << 12);
  if (type.code !== 0 || type.out.toString("utf8").trim() !== "blob") return undefined;
  const sized = await gitRun(root, ["cat-file", "-s", name], 1 << 12);
  const size = Number(sized.out.toString("utf8").trim());
  if (sized.code !== 0 || !Number.isSafeInteger(size)) return undefined;
  if (size > MAX_EDIT_BYTES) return { size };
  const blob = await gitRun(root, ["cat-file", "blob", name], MAX_EDIT_BYTES + 1);
  return blob.code === 0 && blob.out.length === size ? { size, data: blob.out } : undefined;
}
