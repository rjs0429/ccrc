import type { FileChange, WatchedFile } from "../../../../broker/src/protocol.ts";
import { onConnected, onFileChanged, send } from "../../state.ts";

// The files the editors on show have open, each by the base it holds; the broker is told the whole list each time it
// changes and on each connection.
const files = new Map<string, WatchedFile>();
let hooked = false;
let queued = false;

function tell(): void {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    send({ t: "watch_files", files: [...files.values()] });
  });
}

// Watches the file while the editor shows it; `on` hears of each change on the laptop to a base other than its own.
export function watchFile(key: string, file: WatchedFile, on: (c: FileChange) => void): () => void {
  if (!hooked) {
    hooked = true;
    onConnected(tell);
  }
  files.set(key, file);
  tell();
  const off = onFileChanged((c) => {
    if (c.path === file.path && c.sessionId === file.sessionId) on(c);
  });
  return () => {
    off();
    if (files.get(key) !== file) return;
    files.delete(key);
    tell();
  };
}
