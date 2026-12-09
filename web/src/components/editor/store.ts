import { useSyncExternalStore } from "react";
import type { FileBase } from "../../../../broker/src/protocol.ts";

// Whether the editor starts as a plain text box rather than CodeMirror on a device that has not chosen: the one switch
// for the default, which phones' Korean input decides.
export const SIMPLE_DEFAULT = false;

const MODE_KEY = "ccrc.editor";
const EDITS_KEY = "ccrc.edits";
const EDITS_KEPT = 8;
const WRITE_MS = 400;

// What an editor holds of a file: its text now, and the disk's text and base as last read or saved, which a save names
// and a merge starts from.
export interface Buffer {
  name: string;
  text: string;
  baseText: string;
  base: FileBase;
  // The base's text did not fit in sessionStorage: it is known again once the disk is read holding that base.
  noBase?: true;
}

export const bufferKey = (place: string, path: string): string => `${place}\n${path}`;
export const dirty = (b?: Buffer): boolean => !!b && b.text !== b.baseText;

// Every buffer of this window, kept in its memory; those with edits not saved are kept in sessionStorage too, so a
// reload of the page finds them.
let buffers: Map<string, Buffer> | undefined;
let writeTimer: number | undefined;
const listeners = new Set<() => void>();

const isBuffer = (v: unknown): v is Buffer => {
  const b = v as Buffer;
  return (
    !!b &&
    typeof b === "object" &&
    typeof b.name === "string" &&
    typeof b.text === "string" &&
    typeof b.baseText === "string" &&
    !!b.base &&
    typeof b.base.sha256 === "string" &&
    typeof b.base.size === "number" &&
    typeof b.base.mtime === "number"
  );
};

function all(): Map<string, Buffer> {
  if (buffers) return buffers;
  buffers = new Map();
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(EDITS_KEY) ?? "[]");
    if (Array.isArray(v)) for (const e of v) if (Array.isArray(e) && typeof e[0] === "string" && isBuffer(e[1])) buffers.set(e[0], e[1]);
  } catch {}
  return buffers;
}

// The edits not saved, the latest last; past the storage's room the oldest go, then a buffer's base text.
function write(): void {
  writeTimer = undefined;
  let kept = [...all()].filter(([, b]) => dirty(b)).slice(-EDITS_KEPT);
  for (;;) {
    try {
      if (kept.length) sessionStorage.setItem(EDITS_KEY, JSON.stringify(kept));
      else sessionStorage.removeItem(EDITS_KEY);
      return;
    } catch {
      if (kept.length > 1) kept = kept.slice(1);
      else if (kept.length === 1 && !kept[0][1].noBase) kept = [[kept[0][0], { ...kept[0][1], baseText: "", noBase: true }]];
      else return;
    }
  }
}

function changed(): void {
  for (const l of listeners) l();
}

// Editors hand over the text they hold before the page goes away or to the background, and it is written at once.
const pulls = new Set<() => void>();

export function onLeave(pull: () => void): () => void {
  pulls.add(pull);
  return () => pulls.delete(pull);
}

function leave(): void {
  for (const pull of pulls) pull();
  if (writeTimer === undefined) return;
  window.clearTimeout(writeTimer);
  write();
}

addEventListener("pagehide", leave);
document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && leave());

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const bufferOf = (key: string): Buffer | undefined => all().get(key);

// Keeps an editor's buffer (none: drops it). Listeners hear of a buffer that came, went or gained or lost its edits.
export function keepBuffer(key: string, b: Buffer | undefined): void {
  const map = all();
  const was = map.get(key);
  if (b) {
    map.delete(key);
    map.set(key, b);
  } else if (!map.delete(key)) return;
  window.clearTimeout(writeTimer);
  writeTimer = window.setTimeout(write, WRITE_MS);
  if (!was || !b || dirty(was) !== dirty(b)) changed();
}

// A file or folder at a place renamed from `from` to `to`: the buffers of what it held go by their new paths.
export function moveBuffers(place: string, from: string, to: string): void {
  const map = all();
  let moved = false;
  for (const [key, b] of [...map]) {
    const p = key.startsWith(`${place}\n`) ? key.slice(place.length + 1) : undefined;
    const rest = p === from ? "" : p?.startsWith(`${from}/`) ? p.slice(from.length) : undefined;
    if (rest === undefined) continue;
    map.delete(key);
    map.set(bufferKey(place, to + rest), rest ? b : { ...b, name: to.split("/").pop() ?? b.name });
    moved = true;
  }
  if (!moved) return;
  window.clearTimeout(writeTimer);
  writeTimer = window.setTimeout(write, WRITE_MS);
  changed();
}

// The paths at a place with edits not saved.
export function useUnsaved(place: string): Set<string> {
  const joined = useSyncExternalStore(subscribe, () => {
    const out: string[] = [];
    for (const [key, b] of all()) if (dirty(b) && key.startsWith(`${place}\n`)) out.push(key.slice(place.length + 1));
    return out.join("\0");
  });
  return new Set(joined ? joined.split("\0") : []);
}

export function useUnsavedFile(place: string, path: string | undefined): boolean {
  return useSyncExternalStore(subscribe, () => (path ? dirty(all().get(bufferKey(place, path))) : false));
}

// Plain or CodeMirror, as this device chose last.
export function simpleChosen(): boolean {
  try {
    const v = localStorage.getItem(MODE_KEY);
    return v === "simple" ? true : v === "code" ? false : SIMPLE_DEFAULT;
  } catch {
    return SIMPLE_DEFAULT;
  }
}

export function chooseSimple(simple: boolean): void {
  try {
    localStorage.setItem(MODE_KEY, simple ? "simple" : "code");
  } catch {}
}
