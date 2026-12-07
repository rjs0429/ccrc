import { useSyncExternalStore } from "react";

// What a row shows of the last change made on it. done: saved, with an undo while it may be taken back; busy: saving or
// undoing; failed: nothing was saved, with a retry when there is one; conflict: the value changed elsewhere meanwhile
// and stands. before/after are the row's own values, which the row puts in words; `what` stands in for them.
export interface Line {
  state: "done" | "busy" | "failed" | "conflict";
  before?: unknown;
  after?: unknown;
  what?: string;
  error?: string;
  undo?: () => void;
  retry?: () => void;
}

// A band under the screen's header, for a conflict or a lost connection; it stays until closed or the screen is left.
export interface Band {
  text: string;
  tone: "warn" | "danger";
  action?: { label: string; run: () => void };
}

// Lines and the band live as long as the screen does: the app clears them when the screen changes, not when a screen
// is drawn again (a language change draws every screen anew).
const lines = new Map<string, Line>();
let band: Band | undefined;
let version = 0;
const listeners = new Set<() => void>();

function changed(): void {
  version++;
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

export function setLine(id: string, line?: Line): void {
  if (line) lines.set(id, line);
  else if (!lines.delete(id)) return;
  changed();
}

export const lineOf = (id: string): Line | undefined => lines.get(id);

export function useLine(id: string): Line | undefined {
  return useSyncExternalStore(subscribe, () => lines.get(id));
}

// Every line whose id starts with `prefix`, by the rest of its id; drawn again when any line changes.
export function useLines(prefix: string): Map<string, Line> {
  useSyncExternalStore(subscribe, () => version);
  const out = new Map<string, Line>();
  for (const [id, line] of lines) if (id.startsWith(prefix)) out.set(id.slice(prefix.length), line);
  return out;
}

export function showBand(b?: Band): void {
  band = b;
  changed();
}

export function useBand(): Band | undefined {
  return useSyncExternalStore(subscribe, () => band);
}

export function clearLines(prefix: string): void {
  let gone = false;
  for (const id of lines.keys()) if (id.startsWith(prefix)) gone = lines.delete(id) || gone;
  if (gone) changed();
}

export function clearChanges(): void {
  if (!lines.size && !band) return;
  lines.clear();
  band = undefined;
  changed();
}
