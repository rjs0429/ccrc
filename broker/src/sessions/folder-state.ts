import fs from "node:fs";
import path from "node:path";

// A folder on a network, FUSE or automounted file system can stop answering; a call on it then holds its thread (the
// broker's own when synchronous) until the mount answers. Such a folder is looked at off the main thread, one call per
// mount at a time, each given CHECK_MS; a mount whose call ran past that is slow until the call comes back with an
// answer (a result, or an error of ANSWERS), and for SLOW_MS when it fails otherwise (EIO of a soft mount).

export type FolderState = "ok" | "missing" | "slow";

const MOUNTS_MS = 5000;
const CHECK_MS = 1500;
const SLOW_MS = 60_000;
const KNOWN_MS = 10_000;
const KNOWN_MAX = 2000;
const LINKS_MAX = 40;
const REMOTE = /^(?:nfs4?|cifs|smb3?|smbfs|9p|ceph|glusterfs|afs|lustre|gpfs|beegfs|virtiofs|davfs|coda|ncpfs|fuse|fuseblk|autofs)$|^fuse\./;
const ANSWERS = new Set(["ENOENT", "ENOTDIR", "EACCES", "EPERM", "ELOOP", "ENAMETOOLONG"]);

let table: { read: number; all: string[]; remote: string[] } | undefined;

// The mount points /proc/self/mountinfo lists, all and the remote ones, read again once MOUNTS_MS old; none where it
// cannot be read.
function mounts(): { all: string[]; remote: string[] } {
  const now = Date.now();
  if (table && now - table.read < MOUNTS_MS) return table;
  let text = "";
  try {
    text = fs.readFileSync("/proc/self/mountinfo", "utf8");
  } catch {}
  const all: string[] = [];
  const remote: string[] = [];
  for (const line of text.split("\n")) {
    const dash = line.indexOf(" - ");
    const field = dash < 0 ? undefined : line.slice(0, dash).split(" ")[4];
    if (!field) continue;
    const at = field.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)));
    all.push(at);
    if (REMOTE.test(line.slice(dash + 3).split(" ")[0] ?? "")) remote.push(at);
  }
  table = { read: now, all, remote };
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

function keep<V>(map: Map<string, V>, key: string, v: V): void {
  map.delete(key);
  map.set(key, v);
  if (map.size > KNOWN_MAX) map.delete(map.keys().next().value!);
}

// p's real path by its links, each part read with lstat until one lies on a remote mount: undefined when a part is
// missing, and where the path reaches a remote mount, the mount and the path from there.
function walk(p: string): { real: string } | { mount: string; rest: string } | undefined {
  const todo = path.resolve(p).split("/").filter(Boolean);
  let at = "/";
  for (let links = 0; todo.length; ) {
    const name = todo.shift()!;
    if (name === ".") continue;
    if (name === "..") {
      at = path.dirname(at);
      continue;
    }
    const step = path.join(at, name);
    const mount = mountAt(step);
    if (mount) return { mount, rest: path.join(step, ...todo) };
    let st: fs.Stats;
    try {
      st = fs.lstatSync(step);
    } catch {
      return undefined;
    }
    if (!st.isSymbolicLink()) {
      at = step;
      continue;
    }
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
  const w = walk(abs);
  const mount = w && "mount" in w ? w.mount : undefined;
  keep(reached, abs, { at: Date.now(), mount });
  return mount;
}

interface Job {
  read: () => Promise<unknown>;
  done: (v: unknown) => void;
  started: boolean;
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

function next(lane: Lane): void {
  while (!lane.busy && lane.queue.length) {
    const job = lane.queue.shift()!;
    if (job.over) continue;
    lane.busy = job.started = true;
    const end = (v: unknown) => {
      if (lane.stuck && (!(v instanceof Error) || ANSWERS.has((v as NodeJS.ErrnoException).code ?? ""))) lane.slowUntil = 0;
      lane.busy = lane.stuck = false;
      clearTimeout(job.timer);
      if (!job.over) {
        job.over = true;
        job.done(v);
      }
      next(lane);
    };
    job.read().then(end, (e: unknown) => end(e instanceof Error ? e : Error(String(e))));
  }
}

// read run alone on the mount's lane, or "slow": at once while the mount is slow, else once CHECK_MS pass.
function onLane<T>(mount: string, read: () => Promise<T>): Promise<T | Error | "slow"> {
  let lane = lanes.get(mount);
  if (!lane) lanes.set(mount, (lane = { busy: false, stuck: false, slowUntil: 0, queue: [] }));
  const l = lane;
  if (l.stuck || Date.now() < l.slowUntil) return Promise.resolve("slow");
  return new Promise((resolve) => {
    const job: Job = { read, done: (v) => resolve(v as T | Error), started: false, over: false };
    job.timer = setTimeout(() => {
      if (job.over) return;
      job.over = true;
      resolve("slow");
      if (!job.started) return;
      l.stuck = true;
      l.slowUntil = Date.now() + SLOW_MS;
      for (const j of l.queue.splice(0)) {
        if (j.over) continue;
        j.over = true;
        clearTimeout(j.timer);
        j.done("slow");
      }
    }, CHECK_MS);
    l.queue.push(job);
    next(l);
  });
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
  const state = got === "slow" ? "slow" : got === true ? "ok" : "missing";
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
  if (got === "slow") return { state: "slow" };
  if (got instanceof Error) return { state: "missing" };
  return got.folder ? { state: "ok", real: got.real } : { state: "file" };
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
  const got = await onLane(mount, () => fs.promises.realpath(p));
  return typeof got === "string" && got !== "slow" ? got : path.resolve(p);
}

// Whether p exists, through its mount's lane when it lies on a remote one; false when that cannot be had.
export async function pathExists(p: string): Promise<boolean> {
  const mount = remoteMount(p);
  if (!mount) return fs.existsSync(p);
  return (await onLane(mount, async () => Boolean(await fs.promises.stat(p)))) === true;
}
