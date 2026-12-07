// The Claude Code folder of each temporary session this broker knows, by session id. A temporary session keeps its
// transcript there instead of in the user's Claude Code folder, so whatever reads a transcript asks here first.
const dirs = new Map<string, string>();

export function tempClaudeDir(sessionId: string): string | undefined {
  return dirs.get(sessionId);
}

export function setTempClaudeDir(sessionId: string, dir: string | undefined): void {
  if (dir) dirs.set(sessionId, dir);
  else dirs.delete(sessionId);
}
