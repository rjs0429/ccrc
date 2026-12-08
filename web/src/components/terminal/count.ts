import type { TermOverview, TermPlace } from "../../../../broker/src/term/protocol.ts";

// Whether a path is the folder or lies inside it.
export function inFolder(p: string, folder: string): boolean {
  if (!folder) return false;
  const f = folder.length > 1 && folder.endsWith("/") ? folder.slice(0, -1) : folder;
  return p === f || p.startsWith(f === "/" ? "/" : `${f}/`);
}

// A conversation's terminals: those opened from it, and those opened in its folder or below.
export const ofSession = (t: Pick<TermPlace, "startCwd" | "session">, sessionId: string, cwd: string): boolean => t.session === sessionId || inFolder(t.startCwd, cwd);

// The number on a conversation's terminal button: its terminals whose shell runs.
export function termCount(o: TermOverview | undefined, sessionId: string, cwd: string): number {
  let n = 0;
  for (const t of o?.terminals ?? []) if (t.running && ofSession(t, sessionId, cwd)) n++;
  return n;
}
