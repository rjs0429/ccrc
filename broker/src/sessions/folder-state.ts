import fs from "node:fs";
import path from "node:path";
import { paths } from "../paths.ts";

// A folder on a network, FUSE or automounted file system can stop answering; a call on it then holds its thread (the
// broker's own when synchronous) until the mount answers. Such a path is called off the main thread, one call per mount
// at a time, each given CHECK_MS from its start; a mount whose call ran past that is slow, its calls not made, until the
// call comes back with an answer (a result, or an error of ANSWERS), and for SLOW_MS when it fails otherwise (EIO).

export type FolderState = "ok" | "missing" | "slow";

const MOUNTS_MS = 5000;
const CHECK_MS = 1500;
// A call that waited this long for its turn counts as slow by itself, its mount left as it is.
const WAIT_MS = 5000;
const SLOW_MS = 60_000;
const KNOWN_MS = 10_000;
const KNOWN_MAX = 2000;
const LINKS_MAX = 40;
const REMOTE = /^(?:nfs4?|cifs|smb3?|smbfs|9p|ceph|glusterfs|afs|lustre|gpfs|beegfs|virtiofs|davfs|coda|ncpfs|fuse|fuseblk|autofs)$|^fuse\./;
// File systems that also open a file by its short 8.3 name (`SETTIN~1.JSO` for settings.json): FAT, SMB and NTFS.
const SHORT_NAMES = /^(?:vfat|msdos|cifs|smb3|ntfs3?|fuseblk)$/;
const ANSWERS = new Set(["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ENAMETOOLONG"]);

let table: { read: number; all: string[]; remote: string[]; short: string[] } | undefined;

// The mount points /proc/self/mountinfo lists, all, the remote ones and those of SHORT_NAMES, read again once MOUNTS_MS
// old; none where it cannot be read.
function mounts(): { all: string[]; remote: string[]; short: string[] } {
  const now = Date.now();
  if (table && now - table.read < MOUNTS_MS) return table;
  let text = "";
  try {
    text = fs.readFileSync("/proc/self/mountinfo", "utf8");
  } catch {}
  const all: string[] = [];
  const remote: string[] = [];
  const short: string[] = [];
  for (const line of text.split("\n")) {
    const dash = line.indexOf(" - ");
    const field = dash < 0 ? undefined : line.slice(0, dash).split(" ")[4];
    if (!field) continue;
    const at = field.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)));
    all.push(at);
    const type = line.slice(dash + 3).split(" ")[0] ?? "";
    if (REMOTE.test(type)) remote.push(at);
    if (SHORT_NAMES.test(type)) short.push(at);
  }
  table = { read: now, all, remote, short };
  return table;
}

export const mountPoints = (): Set<string> => new Set(mounts().all);

const under = (p: string, at: string) => at === "/" || p === at || p.startsWith(`${at}/`);

// Whether a file system is mounted at the real path `real` or under it; `now` reads the table again first, for a step
// that removes or moves what lies there.
export function holdsMount(real: string, now = false): boolean {
  if (now) table = undefined;
  return mounts().all.some((at) => at !== "/" && under(at, real));
}

function mountAt(abs: string): string | undefined {
  let found: string | undefined;
  for (const at of mounts().remote) if (under(abs, at) && (found === undefined || at.length < found.length)) found = at;
  return found;
}

// The remote mount a real path (one with no links on its way) lies on, by the table alone.
export const remoteAt = (real: string): string | undefined => (mounts().remote.length ? mountAt(real) : undefined);

// The remote mounts mounted under a real path, by the table alone.
export const remoteUnder = (real: string): string[] => mounts().remote.filter((at) => at !== real && under(at, real));

// The outermost mount of a file system that also opens a file by its short 8.3 name that the path `abs` lies below, as
// written, by the table alone.
export function shortNamesAt(abs: string): string | undefined {
  let found: string | undefined;
  for (const at of mounts().short) if (at !== abs && under(abs, at) && (found === undefined || at.length < found.length)) found = at;
  return found;
}

// git pathspecs leaving out the remote mounts under the real folder `real`: git run there neither opens nor stats them,
// as a call on one that stops answering holds git, unkillable, until it answers.
export const gitAway = (real: string): string[] => remoteUnder(real).map((at) => `:(exclude,literal)${path.relative(real, at)}`);

function keep<V>(map: Map<string, V>, key: string, v: V): void {
  map.delete(key);
  map.set(key, v);
  if (map.size > KNOWN_MAX) map.delete(map.keys().next().value!);
}

const walked = new Map<string, { at: number; real: string; links: number }>();

// p's real path by its links, each part read with lstat until one lies on a remote mount: undefined when a part is
// missing, and where the path reaches a remote mount, the mount and the path from there. kept, used to tell the mount
// alone: where p led up to each of its parts is kept for MOUNTS_MS, and the walk starts from the longest of these kept.
function walk(p: string, kept = false): { real: string } | { mount: string; rest: string } | undefined {
  const abs = path.resolve(p);
  const parts = abs.split("/").filter(Boolean);
  let end = 0;
  const ends = parts.map((name) => (end += name.length + 1));
  const now = Date.now();
  let at = "/";
  let links = 0;
  let from = 0;
  for (let i = kept ? parts.length : 0; i > 0; i--) {
    const k = walked.get(abs.slice(0, ends[i - 1]));
    if (!k || now - k.at >= MOUNTS_MS) continue;
    [at, links, from] = [k.real, k.links, i];
    const mount = mountAt(at);
    if (mount) return { mount, rest: path.join(at, ...parts.slice(i)) };
    break;
  }
  const todo = parts.slice(from);
  let left = todo.length;
  while (todo.length) {
    if (todo.length === left) left--;
    const name = todo.shift()!;
    if (name === "..") at = path.dirname(at);
    else if (name !== ".") {
      const step = path.join(at, name);
      const mount = mountAt(step);
      if (mount) return { mount, rest: path.join(step, ...todo) };
      let st: fs.Stats;
      try {
        st = fs.lstatSync(step);
      } catch {
        return undefined;
      }
      if (!st.isSymbolicLink()) at = step;
      else {
        if (++links > LINKS_MAX) return undefined;
        let to: string;
        try {
          to = fs.readlinkSync(step);
        } catch {
          return undefined;
        }
        if (path.isAbsolute(to)) at = "/";
        todo.unshift(...to.split("/").filter(Boolean));
      }
    }
    if (kept && todo.length === left) keep(walked, abs.slice(0, ends[parts.length - left - 1]), { at: now, real: at, links });
  }
  return { real: at };
}

const reached = new Map<string, { at: number; mount: string | undefined }>();

// The outermost network, FUSE or automounted file system p lies on, as written or by its links. What a path's links
// reach is kept for MOUNTS_MS.
export function remoteMount(p: string): string | undefined {
  if (!mounts().remote.length) return undefined;
  const abs = path.resolve(p);
  const direct = mountAt(abs);
  if (direct) return direct;
  const k = reached.get(abs);
  if (k && Date.now() - k.at < MOUNTS_MS) return k.mount;
  const w = walk(abs, true);
  const mount = w && "mount" in w ? w.mount : undefined;
  keep(reached, abs, { at: Date.now(), mount });
  return mount;
}

// The remote mount p reaches, as written or by its links, unless it holds the home folder: ccrc's own files and Claude
// Code's lie there and are read without a lane.
export function farMount(p: string): string | undefined {
  const mount = remoteMount(p);
  return mount !== undefined && mount !== remoteMount(paths.home) ? mount : undefined;
}

// p's real path, undefined where it cannot be had; on a remote mount farMount names, where p's links lead up to the
// mount and the rest as written, with no call on the mount.
export function realNear(p: string): string | undefined {
  if (farMount(p)) {
    const w = walk(p);
    return w && "mount" in w ? w.rest : path.resolve(p);
  }
  try {
    return fs.realpathSync(p);
  } catch {
    return undefined;
  }
}

const SLOW = Symbol("slow");
type Laned<T> = { v: T } | { e: Error } | typeof SLOW;

interface Job {
  read: () => Promise<unknown>;
  limit: number;
  done: (r: Laned<unknown>) => void;
  over: boolean;
  timer?: NodeJS.Timeout;
}

interface Lane {
  busy: boolean;
  stuck: boolean;
  slowUntil: number;
  queue: Job[];
}

const lanes = new Map<string, Lane>();

const slowNow = (l: Lane): boolean => l.stuck || Date.now() < l.slowUntil;

function finish(job: Job, r: Laned<unknown>): void {
  if (job.over) return;
  job.over = true;
  clearTimeout(job.timer);
  job.done(r);
}

function next(lane: Lane): void {
  while (!lane.busy && lane.queue.length) {
    const job = lane.queue.shift()!;
    if (job.over) continue;
    clearTimeout(job.timer);
    lane.busy = true;
    job.timer = setTimeout(() => {
      finish(job, SLOW);
      lane.stuck = true;
      lane.slowUntil = Date.now() + SLOW_MS;
      for (const j of lane.queue.splice(0)) finish(j, SLOW);
    }, job.limit);
    const end = (r: { v: unknown } | { e: Error }) => {
      if (lane.stuck && ("v" in r || ANSWERS.has((r.e as NodeJS.ErrnoException).code ?? ""))) lane.slowUntil = 0;
      lane.busy = lane.stuck = false;
      finish(job, r);
      next(lane);
    };
    let call: Promise<unknown>;
    try {
      call = job.read();
    } catch (e) {
      call = Promise.reject(e);
    }
    call.then(
      (v) => end({ v }),
      (e: unknown) => end({ e: e instanceof Error ? e : Error(String(e)) }),
    );
  }
}

// read run alone on the mount's lane, given `limit` from its start; SLOW at once while the mount is slow.
function onLane<T>(mount: string, read: () => Promise<T>, limit = CHECK_MS): Promise<Laned<T>> {
  let lane = lanes.get(mount);
  if (!lane) lanes.set(mount, (lane = { busy: false, stuck: false, slowUntil: 0, queue: [] }));
  const l = lane;
  if (slowNow(l)) return Promise.resolve(SLOW);
  return new Promise((resolve) => {
    const job: Job = { read, limit, done: (r) => resolve(r as Laned<T>), over: false };
    job.timer = setTimeout(() => finish(job, SLOW), WAIT_MS);
    l.queue.push(job);
    next(l);
  });
}

// A call on a path whose mount does not answer.
export class PathSlow extends Error {
  readonly mount: string;

  constructor(mount: string) {
    super(`folder is not responding: ${mount}`);
    this.mount = mount;
  }
}

// call, made on the lane of the remote mount p lies on, which throws PathSlow while that mount does not answer; made as
// it is for any other path. limit: how long it may take before the mount counts as slow.
export async function onPath<T>(p: string, call: () => Promise<T>, limit = CHECK_MS): Promise<T> {
  const mount = remoteMount(p);
  if (!mount) return call();
  const got = await onLane(mount, call, limit);
  if (got === SLOW) throw new PathSlow(mount);
  if ("e" in got) throw got.e;
  return got.v;
}

// How long a call that reads a whole folder or file on a remote mount may take before the mount counts as slow.
export const LONG_MS = 10_000;

// fs.promises' calls on a path, made through onPath.
export const fsOn = {
  realpath: (p: string) => onPath(p, () => fs.promises.realpath(p)),
  stat: (p: string) => onPath(p, () => fs.promises.stat(p)),
  lstat: (p: string) => onPath(p, () => fs.promises.lstat(p)),
  access: (p: string, mode?: number) => onPath(p, () => fs.promises.access(p, mode)),
  entries: (p: string) => onPath(p, () => fs.promises.readdir(p, { withFileTypes: true }), LONG_MS),
};

// Whether p lies on a remote mount its lane last found not answering, without a call.
export function pathSlow(p: string): boolean {
  const mount = remoteMount(p);
  const l = mount ? lanes.get(mount) : undefined;
  return Boolean(l && slowNow(l));
}

// p's real path, through its mount's lane when it lies on a remote one: "missing" when it cannot be had, "slow" when its
// mount does not answer.
export async function realOf(p: string): Promise<string | "missing" | "slow"> {
  try {
    return await onPath(p, () => fs.promises.realpath(p));
  } catch (e) {
    return e instanceof PathSlow ? "slow" : "missing";
  }
}

function isFolderNow(dir: string): boolean {
  try {
    return fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return false;
  }
}

const known = new Map<string, { state: FolderState; at: number }>();
const looking = new Map<string, Set<() => void>>();

// Whether dir is a folder that answers.
export async function folderState(dir: string): Promise<FolderState> {
  const mount = remoteMount(dir);
  if (!mount) return isFolderNow(dir) ? "ok" : "missing";
  const got = await onLane(mount, async () => (await fs.promises.stat(dir)).isDirectory());
  const state = got === SLOW ? "slow" : "v" in got && got.v ? "ok" : "missing";
  keep(known, dir, { state, at: Date.now() });
  return state;
}

// Whether dir is a folder, without waiting: on a remote mount the state last found, where one not looked at yet or slow
// counts as there. That is looked at again in the background once KNOWN_MS old, and changed() hears when it turns.
export function knownFolder(dir: string, changed?: () => void): boolean {
  if (!remoteMount(dir)) return isFolderNow(dir);
  const k = known.get(dir);
  const there = k?.state !== "missing";
  if (k && Date.now() - k.at < KNOWN_MS) return there;
  const waiting = looking.get(dir);
  if (waiting) {
    if (changed) waiting.add(changed);
    return there;
  }
  const told = new Set(changed ? [changed] : []);
  looking.set(dir, told);
  void folderState(dir).then((s) => {
    looking.delete(dir);
    if ((s !== "missing") !== there) for (const f of told) f();
  });
  return there;
}

// A folder's real path, with what it is: missing, a file, or slow.
export async function folderReal(p: string): Promise<{ state: "ok"; real: string } | { state: "missing" | "file" | "slow" }> {
  const w = walk(p);
  if (!w) return { state: "missing" };
  if ("real" in w) {
    const st = fs.statSync(w.real, { throwIfNoEntry: false });
    return !st ? { state: "missing" } : st.isDirectory() ? { state: "ok", real: w.real } : { state: "file" };
  }
  const got = await onLane(w.mount, async () => {
    const real = await fs.promises.realpath(w.rest);
    return { real, folder: (await fs.promises.stat(real)).isDirectory() };
  });
  if (got === SLOW) return { state: "slow" };
  if ("e" in got) return { state: "missing" };
  return got.v.folder ? { state: "ok", real: got.v.real } : { state: "file" };
}

// p's real path, through its mount's lane when it lies on a remote one; p itself when that cannot be had.
export async function realPath(p: string): Promise<string> {
  const mount = remoteMount(p);
  if (!mount) {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  }
  const real = await realOf(p);
  return real === "missing" || real === "slow" ? path.resolve(p) : real;
}

// Whether p exists, through its mount's lane when it lies on a remote one; false when that cannot be had.
export async function pathExists(p: string): Promise<boolean> {
  const mount = remoteMount(p);
  if (!mount) return fs.existsSync(p);
  const got = await onLane(mount, async () => Boolean(await fs.promises.stat(p)));
  return got !== SLOW && "v" in got && got.v;
}
