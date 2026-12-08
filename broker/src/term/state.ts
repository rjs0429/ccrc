import fs from "node:fs";
import { paths } from "../paths.ts";

// What a running terminal host writes to <stateDir>/term-host.json: its pid, the version folder its code runs from (which
// `ccrc update` keeps while it runs), its protocol, socket and systemd scope.
export interface TermHostState {
  pid: number;
  proto: number;
  caps: string[];
  codeRoot: string;
  version?: string;
  socket: string;
  unit?: string;
  startedAt: number;
}

// The program name a host's command line carries, by which its pid is told from one the system gave to another program.
export const HOST_ARG = "term-host";

export function readTermHostState(file = paths.termHostFile): TermHostState | undefined {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<TermHostState>;
    return Number.isSafeInteger(v.pid) && typeof v.codeRoot === "string" && typeof v.socket === "string" ? (v as TermHostState) : undefined;
  } catch {
    return undefined;
  }
}

export function hostAlive(pid: number): boolean {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").includes(HOST_ARG);
  } catch {
    if (process.platform === "linux") return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "EPERM";
    }
  }
}

// The state of the host that runs now, if one does.
export function liveTermHost(file = paths.termHostFile): TermHostState | undefined {
  const s = readTermHostState(file);
  return s && hostAlive(s.pid) ? s : undefined;
}
