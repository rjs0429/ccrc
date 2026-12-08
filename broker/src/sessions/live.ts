import fs from "node:fs";
import path from "node:path";
import { paths } from "../paths.ts";
import type { OutsideWait } from "../protocol.ts";
import { INBOX_PROTOCOL } from "./inbox.ts";

// inbox: the session's inbox socket, when it speaks the line format ccrc knows. status: "busy", "idle" or "waiting",
// the last only with what the process waits for (waitingFor). statusAt: when the status last changed, on Claude Code's
// clock.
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

// The process a registry file names while it runs; ENDED when it names none, or its pid is gone or now another
// process's; undefined when /proc cannot be read. Throws when the file cannot be read or parsed.
function processOf(file: string): LiveProcess | typeof ENDED | undefined {
  const r = JSON.parse(fs.readFileSync(file, "utf8"));
  if (typeof r?.pid !== "number" || typeof r.sessionId !== "string") return ENDED;
  const start = procStart(r.pid);
  if (start !== String(r.procStart)) return start === undefined ? undefined : ENDED;
  return {
    pid: r.pid,
    sessionId: r.sessionId,
    cwd: r.cwd,
    host: r.kind === "bg" ? BACKGROUND : (HOSTS[r.entrypoint] ?? r.entrypoint ?? "Claude Code"),
    ...statusOf(r),
    procStart: String(r.procStart),
    ...(r.peerProtocol === INBOX_PROTOCOL && typeof r.messagingSocketPath === "string" ? { inbox: r.messagingSocketPath } : {}),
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
