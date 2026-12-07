import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ensureDir, writeFileAtomic } from "./config.ts";
import { paths } from "./paths.ts";

// claude: Claude Code's settings the phone edits; ccrc: the config.json keys it sets; passkey: passkeys registered and
// removed.
export type HistoryArea = "claude" | "ccrc" | "passkey";
export const HISTORY_AREAS: HistoryArea[] = ["claude", "ccrc", "passkey"];

// One change of one key. A value's before and after (absent: not set), or the items a list gained and lost. device:
// the device it was made from; laptop: found on the laptop by comparing with the value last seen, not made through
// ccrc. undoes: the change it took back; first: the key went back to the first backup's value.
export interface HistoryEntry {
  id: string;
  at: number;
  area: HistoryArea;
  key: string;
  device?: string;
  laptop?: true;
  target?: string;
  before?: unknown;
  after?: unknown;
  added?: string[];
  removed?: string[];
  undoes?: string;
  first?: true;
  // Too large to keep; listed, never undone.
  big?: true;
}

// How an entry stands now. stands: it can be taken back; changed: the key changed again since; fixed: it is not taken
// back here (too large, a passkey registration, or a removal past its time).
export type HistoryState = "stands" | "changed" | "fixed";
export type HistoryView = HistoryEntry & { state: HistoryState };

// What a passkey entry names of it.
export interface PasskeyMark {
  device: string;
  createdAt: number;
}

export type NewEntry = Omit<HistoryEntry, "id" | "at">;
type Values = Record<string, unknown>;
type Seen = Partial<Record<HistoryArea, { at: number; values: Values }>>;

const KEEP = 300;
const MAX_LINES = 400;
const MAX_BYTES = 256 * 1024;
const KEEP_DAYS = 180;
const DAY_MS = 86_400_000;
const ENTRY_BYTES = 8 * 1024;

export const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const isList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

// What a list change added and removed; undefined counts as empty.
export function listChange(before: unknown, after: unknown): { added: string[]; removed: string[] } | undefined {
  if (!(before === undefined || isList(before)) || !(after === undefined || isList(after))) return undefined;
  const b = new Set(before ?? []);
  const a = new Set(after ?? []);
  return { added: [...a].filter((x) => !b.has(x)), removed: [...b].filter((x) => !a.has(x)) };
}

// The change as the history keeps it: lists by the items that came and went, other values whole.
export function changeEntry(base: NewEntry, before: unknown, after: unknown): NewEntry {
  const list = Array.isArray(before) || Array.isArray(after) ? listChange(before, after) : undefined;
  if (list) return { ...base, added: list.added, removed: list.removed };
  return { ...base, ...(before === undefined ? {} : { before }), ...(after === undefined ? {} : { after }) };
}

// Whether the change still stands where `current` is the key's value now, so taking it back overwrites nothing made since.
export function stands(e: HistoryEntry, current: unknown): boolean {
  if (e.added || e.removed) {
    const now = new Set(isList(current) ? current : []);
    return (e.added ?? []).every((x) => now.has(x)) && !(e.removed ?? []).some((x) => now.has(x));
  }
  return same(current, e.after);
}

// The key's value with the change taken back: a list loses what it gained and gets back what it lost, in place.
export function undone(e: HistoryEntry, current: unknown): unknown {
  if (!(e.added || e.removed)) return e.before;
  const gone = new Set(e.added ?? []);
  const kept = (isList(current) ? current : []).filter((x) => !gone.has(x));
  const back = (e.removed ?? []).filter((x) => !kept.includes(x));
  const out = [...kept, ...back];
  return out.length ? out : undefined;
}

// The settings changes made from the phone and found made on the laptop, one JSON line each, newest last. Only the
// entries within KEEP_DAYS are listed, and the file is cut down to the newest KEEP of them once it passes MAX_LINES or
// MAX_BYTES. A line torn or of another shape is skipped. settings-seen.json holds the values last seen of each area,
// which tell what the laptop changed since.
export class SettingsHistory {
  readonly file: string;
  readonly seenFile: string;
  private cache?: { size: number; mtimeMs: number; entries: HistoryEntry[] };

  constructor(file = paths.settingsHistoryFile, seenFile = paths.settingsSeenFile) {
    this.file = file;
    this.seenFile = seenFile;
  }

  private all(): HistoryEntry[] {
    let st: fs.Stats;
    try {
      st = fs.statSync(this.file);
    } catch {
      return [];
    }
    if (this.cache?.size === st.size && this.cache.mtimeMs === st.mtimeMs) return this.cache.entries;
    const entries: HistoryEntry[] = [];
    for (const line of fs.readFileSync(this.file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as HistoryEntry;
        if (typeof e.id === "string" && typeof e.at === "number" && HISTORY_AREAS.includes(e.area) && typeof e.key === "string" && [e.added, e.removed].every((x) => x === undefined || isList(x))) entries.push(e);
      } catch {}
    }
    this.cache = { size: st.size, mtimeMs: st.mtimeMs, entries };
    return entries;
  }

  entries(now = Date.now()): HistoryEntry[] {
    const since = now - KEEP_DAYS * DAY_MS;
    return this.all().filter((e) => e.at >= since);
  }

  find(id: string): HistoryEntry | undefined {
    return this.entries().find((e) => e.id === id);
  }

  add(e: NewEntry, now = Date.now()): HistoryEntry {
    let entry: HistoryEntry = { id: randomBytes(6).toString("base64url"), at: now, ...e };
    if (Buffer.byteLength(JSON.stringify(entry)) > ENTRY_BYTES) {
      const { before: _b, after: _a, added: _ad, removed: _r, ...rest } = entry;
      entry = { ...rest, big: true };
    }
    ensureDir(path.dirname(this.file));
    fs.appendFileSync(this.file, (this.endsOpen() ? "\n" : "") + JSON.stringify(entry) + "\n", { mode: 0o600 });
    this.cache = undefined;
    const st = fs.statSync(this.file);
    if (st.size > MAX_BYTES || this.all().length > MAX_LINES) this.cut(now);
    return entry;
  }

  // Whether the file's last line was left without its end, so the next entry starts on a line of its own.
  private endsOpen(): boolean {
    let fd: number;
    try {
      fd = fs.openSync(this.file, "r");
    } catch {
      return false;
    }
    try {
      const { size } = fs.fstatSync(fd);
      const last = Buffer.alloc(1);
      return size > 0 && fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
    } finally {
      fs.closeSync(fd);
    }
  }

  private cut(now: number): void {
    const kept = this.entries(now).slice(-KEEP);
    writeFileAtomic(this.file, kept.map((e) => JSON.stringify(e) + "\n").join(""));
    this.cache = undefined;
  }

  private readSeen(): Seen {
    try {
      const v = JSON.parse(fs.readFileSync(this.seenFile, "utf8")) as unknown;
      return v && typeof v === "object" && !Array.isArray(v) ? (v as Seen) : {};
    } catch {
      return {};
    }
  }

  // Compares an area's values now with those last seen and keeps what the laptop changed meanwhile, dated `at` (when
  // the file changed) when that falls between. A list that gained and lost nothing is no change. The first look only
  // notes the values.
  observe(area: HistoryArea, values: Values, at?: number, now = Date.now()): HistoryEntry[] {
    const seen = this.readSeen();
    const last = seen[area];
    const made: HistoryEntry[] = [];
    if (last) {
      const when = Math.round(at !== undefined && at > last.at && at <= now ? at : now);
      const keys = [...new Set([...Object.keys(last.values), ...Object.keys(values)])].filter((key) => !same(last.values[key], values[key]));
      for (const key of keys) {
        const change = changeEntry({ area, key, laptop: true }, last.values[key], values[key]);
        if (!(change.added?.length === 0 && change.removed?.length === 0)) made.push(this.add(change, when));
      }
      if (!keys.length) return made;
    }
    writeFileAtomic(this.seenFile, JSON.stringify({ ...seen, [area]: { at: now, values } }) + "\n");
    return made;
  }

  // Notes keys a change made here set, so the next look does not take them for the laptop's.
  saw(area: HistoryArea, changed: Values, now = Date.now()): void {
    const seen = this.readSeen();
    if (!seen[area]) return;
    const values = { ...seen[area].values };
    for (const [k, v] of Object.entries(changed)) {
      if (v === undefined) delete values[k];
      else values[k] = v;
    }
    writeFileAtomic(this.seenFile, JSON.stringify({ ...seen, [area]: { at: now, values } }) + "\n");
  }
}
