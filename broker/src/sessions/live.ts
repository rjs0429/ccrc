import fs from "node:fs";
import path from "node:path";
import { paths } from "../paths.ts";
import type { OutsideWait } from "../protocol.ts";
import { TERM_ID } from "../term/protocol.ts";
import { INBOX_PROTOCOL } from "./inbox.ts";

// inbox: the session's inbox socket, when it speaks the line format ccrc knows. status: "busy", "idle" or "waiting",
// the last only with what the process waits for (waitingFor). statusAt: when the status last changed, on Claude Code's
// clock. terminal: the ccrc terminal a terminal session runs in.
export interface LiveProcess {
  pid: number;
  sessionId: string;
  cwd: string;
  host: string;
  status?: string;
  waitingFor?: OutsideWait;
  statusAt?: number;
  procStart: string;
  inbox?: string;
  terminal?: string;
}

const CACHE_MS = 2000;

const HOSTS: Record<string, string> = {
  "claude-vscode": "VS Code",
  cli: "Terminal",
  "sdk-cli": "SDK",
  "sdk-ts": "SDK",
  "sdk-py": "SDK",
};

// A background session (claude --bg) runs Claude Code's terminal screen, which `claude agents` and `claude attach` open.
export const BACKGROUND = "Background";

// Claude Code's words for what a waiting session waits for (its registry's waitingFor); words not here read as "other".
const WAITS: Record<string, OutsideWait> = {
  "permission prompt": "permission",
  "worker request": "permission",
  "sandbox request": "permission",
  "input needed": "input",
  "goal proposal": "dialog",
};
// Written for a menu the user opened there (/model) as for a dialog that pauses a turn: not a wait for an answer.
const MENU = "dialog open";

let cache: { at: number; list: LiveProcess[] } | undefined;
// What each registry file said when last read, by folder and file name. Claude Code rewrites a file in place, so a read
// can catch it half written: it reads as before while it is there and its process is the same one.
const lastRead = new Map<string, Map<string, LiveProcess>>();
// The stat of each registry file that named no running process when last read, by folder and file name.
const ended = new Map<string, Map<string, string>>();
const ENDED = Symbol("ended");

// Field 22 of /proc/<pid>/stat; Claude Code records the same value as `procStart`. null when no process has the pid.
function procStart(pid: number): string | null | undefined {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? null : undefined;
  }
}

export const startTime = (pid: number): string | undefined => procStart(pid) ?? undefined;

const TERMINAL_VAR = Buffer.from("CCRC_TERMINAL=");

// The ccrc terminal a process was started in: CCRC_TERMINAL of the environment it started with, the first entry of that
// name. Only that entry is decoded; the rest of the environment is neither kept nor logged.
export function terminalOf(pid: number, file = `/proc/${pid}/environ`): string | undefined {
  let env: Buffer;
  try {
    env = fs.readFileSync(file);
  } catch {
    return undefined;
  }
  for (let at = 0; at < env.length; ) {
    let end = env.indexOf(0, at);
    if (end < 0) end = env.length;
    if (env.subarray(at, at + TERMINAL_VAR.length).equals(TERMINAL_VAR)) {
      const id = env.toString("latin1", at + TERMINAL_VAR.length, end);
      return TERM_ID.test(id) ? id : undefined;
    }
    at = end + 1;
  }
  return undefined;
}

const stampOf = (file: string) => {
  try {
    const st = fs.statSync(file);
    return `${st.size}:${st.mtimeMs}:${st.ino}:${st.ctimeMs}`;
  } catch {
    return undefined;
  }
};

// What a registry file says of the process's status. The status and waitingFor fields are not documented: a status of
// another shape, or "waiting" without what for, counts as none.
function statusOf(r: Record<string, unknown>): Pick<LiveProcess, "status" | "waitingFor" | "statusAt"> {
  const at = typeof r.statusUpdatedAt === "number" && Number.isFinite(r.statusUpdatedAt) ? { statusAt: r.statusUpdatedAt } : {};
  if (r.status === "waiting") {
    if (typeof r.waitingFor !== "string") return {};
    if (r.waitingFor === MENU) return { status: r.status, ...at };
    return { status: r.status, waitingFor: Object.hasOwn(WAITS, r.waitingFor) ? WAITS[r.waitingFor] : "other", ...at };
  }
  return typeof r.status === "string" ? { status: r.status, ...at } : {};
}

const ENTRY_MAX = 1024 * 1024;

// A registry file's text. It is opened without waiting and read only as a regular file of a registry entry's size, so
// a FIFO or device of that name holds nothing.
function entryText(file: string): string {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > ENTRY_MAX) throw Object.assign(Error(`not a registry entry: ${file}`), { code: "EINVAL" });
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

// The process a registry file names while it runs; ENDED when it names none, or its pid is gone or now another
// process's; undefined when /proc cannot be read. Throws when the file cannot be read or parsed.
function processOf(file: string): LiveProcess | typeof ENDED | undefined {
  const r = JSON.parse(entryText(file));
  if (typeof r?.pid !== "number" || typeof r.sessionId !== "string") return ENDED;
  const start = procStart(r.pid);
  if (start !== String(r.procStart)) return start === undefined ? undefined : ENDED;
  const host = r.kind === "bg" ? BACKGROUND : (HOSTS[r.entrypoint] ?? r.entrypoint ?? "Claude Code");
  const terminal = host === HOSTS.cli ? terminalOf(r.pid) : undefined;
  return {
    pid: r.pid,
    sessionId: r.sessionId,
    cwd: r.cwd,
    host,
    ...statusOf(r),
    procStart: String(r.procStart),
    ...(r.peerProtocol === INBOX_PROTOCOL && typeof r.messagingSocketPath === "string" ? { inbox: r.messagingSocketPath } : {}),
    ...(terminal ? { terminal } : {}),
  };
}

// Claude Code processes that are running right now, from their registry files.
// A file whose pid is gone or now belongs to another process is ignored, and read again only once its stat changes,
// as when a new process with the same pid writes it.
export function liveProcesses(opts: { dir?: string; fresh?: boolean } = {}): LiveProcess[] {
  if (!opts.fresh && !opts.dir && cache && Date.now() - cache.at < CACHE_MS) return cache.list;
  const dir = opts.dir ?? paths.claudeSessionsDir;
  const list: LiveProcess[] = [];
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".json"));
  } catch {}
  const before = lastRead.get(dir);
  const endedBefore = ended.get(dir);
  const read = new Map<string, LiveProcess>();
  const endedNow = new Map<string, string>();
  for (const name of names) {
    const file = path.join(dir, name);
    const stamp = stampOf(file);
    if (stamp && endedBefore?.get(name) === stamp) {
      endedNow.set(name, stamp);
      continue;
    }
    let found: LiveProcess | typeof ENDED | undefined;
    try {
      found = processOf(file);
    } catch (e) {
      const was = before?.get(name);
      if (was && (e as NodeJS.ErrnoException).code !== "ENOENT" && startTime(was.pid) === was.procStart) found = was;
    }
    if (found === ENDED && stamp) endedNow.set(name, stamp);
    if (!found || found === ENDED) continue;
    read.set(name, found);
    list.push(found);
  }
  if (read.size) lastRead.set(dir, read);
  else lastRead.delete(dir);
  if (endedNow.size) ended.set(dir, endedNow);
  else ended.delete(dir);
  if (!opts.dir) cache = { at: Date.now(), list };
  return list;
}
