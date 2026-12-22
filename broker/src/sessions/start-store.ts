import fs from "node:fs";
import { writeFileAtomic } from "../config.ts";
import { PERMISSION_MODES, type EffortName, type StartSettings } from "../protocol.ts";

const KEEP_MS = 3 * 24 * 60 * 60 * 1000;
const KEEP_SESSIONS = 200;
const FIRST_TAIL = 64 * 1024;
const READ_MAX = 16 * 1024 * 1024;
const EFFORTS: EffortName[] = ["low", "medium", "high", "xhigh", "max"];
// Permission modes, from the one that lets Claude do the least unasked.
const STRICTEST_FIRST: unknown[] = ["plan", "dontAsk", "default", "acceptEdits", "auto", "bypassPermissions"];
export const MODEL_NAME = /^[A-Za-z0-9][\w.:[\]\/@-]{0,99}$/;
const SESSION_ID = /^[0-9a-f-]{36}$/;

// tab: the wrapper process of the VS Code session the permission mode was chosen in.
type Kept = { at: number; start: StartSettings; tab?: number };
type Saved = Record<string, Kept>;

// The start settings in `v` of the right form, each checked alone. A switch is kept only when it differs from how
// Claude Code starts anyway.
export function startSettingsOf(v: unknown): StartSettings | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const out: StartSettings = {};
  if (typeof o.model === "string" && MODEL_NAME.test(o.model)) out.model = o.model;
  if (PERMISSION_MODES.includes(o.mode as never)) out.mode = o.mode as StartSettings["mode"];
  if (EFFORTS.includes(o.effort as never)) out.effort = o.effort as EffortName;
  if (o.ultracode === true) out.ultracode = true;
  if (o.fast === true) out.fast = true;
  if (o.thinking === false) out.thinking = false;
  return Object.keys(out).length ? out : undefined;
}

type Row = { type?: unknown; timestamp?: unknown; permissionMode?: unknown; isSidechain?: unknown; message?: { model?: unknown } };

function rowOf(line: string): Row | undefined {
  try {
    const v = JSON.parse(line) as unknown;
    return v && typeof v === "object" ? (v as Row) : undefined;
  } catch {
    return undefined;
  }
}

// The permission mode of the transcript's last prompt after `at`: undefined when no turn ran since, "" when one ran whose
// mode the transcript does not tell. Read from the end in growing pieces.
export async function modeSince(file: string, at: number): Promise<string | undefined> {
  const fh = await fs.promises.open(file, "r");
  try {
    const { size } = await fh.stat();
    for (let want = FIRST_TAIL; ; want *= 8) {
      const start = Math.max(0, size - Math.min(want, READ_MAX));
      const buf = Buffer.alloc(size - start);
      await fh.read(buf, 0, buf.length, start);
      const rows = buf.toString("utf8").split("\n").slice(start > 0 ? 1 : 0).map(rowOf);
      const dated = rows.filter((r): r is Row => typeof r?.timestamp === "string" && r.isSidechain !== true);
      const since = dated.filter((r) => Date.parse(r.timestamp as string) > at);
      const mode = since.findLast((r) => typeof r.permissionMode === "string")?.permissionMode as string | undefined;
      if (mode) return mode;
      if (start === 0 || since.length < dated.length) return since.some((r) => r.type === "assistant" && r.message?.model !== "<synthetic>") ? "" : undefined;
      if (want >= READ_MAX) return "";
    }
  } finally {
    await fh.close();
  }
}

// What sessions start with when the broker next starts them, chosen for them or kept from their run, across broker
// restarts for a few days.
export class StartStore {
  private file: string;
  private now: () => number;
  private loaded?: Map<string, Kept>;

  constructor(file: string, now: () => number = Date.now) {
    this.file = file;
    this.now = now;
  }

  get(sessionId: string): StartSettings | undefined {
    const e = this.load().get(sessionId);
    if (!e) return undefined;
    if (this.now() - e.at <= KEEP_MS) return e.start;
    this.delete(sessionId);
    return undefined;
  }

  set(sessionId: string, start: StartSettings, tab?: number): void {
    const m = this.load();
    m.delete(sessionId);
    if (Object.keys(start).length) m.set(sessionId, { at: this.now(), start, tab });
    this.save();
  }

  chosenIn(sessionId: string, tab: number | undefined): boolean {
    return tab !== undefined && this.load().get(sessionId)?.tab === tab;
  }

  delete(sessionId: string): void {
    if (this.load().delete(sessionId)) this.save();
  }

  // The permission mode kept for the session no longer holds, nor does Thinking once a turn ran elsewhere.
  dropMode(sessionId: string, ran = true): void {
    const e = this.load().get(sessionId);
    if (!e || (e.start.mode === undefined && e.start.thinking === undefined)) return;
    const { mode: _mode, ...start } = e.start;
    if (ran) delete start.thinking;
    if (Object.keys(start).length) this.load().set(sessionId, { at: e.at, start });
    else this.load().delete(sessionId);
    this.save();
  }

  // What the session starts with now. Once a program the broker does not drive ran it in another mode than the one kept, it
  // starts in that mode where it is stricter than settingsMode, what the user's settings start in, and in the latter
  // otherwise; a mode the transcript does not tell counts as the one kept.
  async current(sessionId: string, transcript: string | undefined, settingsMode: () => unknown): Promise<StartSettings | undefined> {
    const e = this.get(sessionId) && this.load().get(sessionId);
    if (e?.start.mode && transcript) {
      const ran = await modeSince(transcript, e.at).catch(() => undefined);
      if (ran !== undefined && ran !== e.start.mode && this.load().get(sessionId) === e) {
        this.dropMode(sessionId);
        const mode = PERMISSION_MODES.find((m) => m === (ran || e.start.mode));
        if (mode && STRICTEST_FIRST.indexOf(mode) < STRICTEST_FIRST.indexOf(settingsMode())) this.set(sessionId, { ...this.get(sessionId), mode });
      }
    }
    return this.get(sessionId);
  }

  private save(): void {
    const m = this.load();
    const cutoff = this.now() - KEEP_MS;
    for (const [id, e] of m) if (e.at < cutoff) m.delete(id);
    for (const old of [...m.keys()].slice(0, -KEEP_SESSIONS)) m.delete(old);
    try {
      writeFileAtomic(this.file, JSON.stringify(Object.fromEntries(m) satisfies Saved) + "\n");
    } catch {}
  }

  private load() {
    if (this.loaded) return this.loaded;
    this.loaded = new Map();
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, "utf8")) as unknown;
      if (!saved || typeof saved !== "object" || Array.isArray(saved)) return this.loaded;
      for (const [id, v] of Object.entries(saved as Record<string, unknown>)) {
        const e = v as { at?: unknown; start?: unknown; tab?: unknown } | null;
        const start = startSettingsOf(e?.start);
        if (SESSION_ID.test(id) && start && typeof e?.at === "number" && Number.isFinite(e.at)) this.loaded.set(id, { at: e.at, start, tab: typeof e.tab === "number" ? e.tab : undefined });
      }
    } catch {}
    return this.loaded;
  }
}
