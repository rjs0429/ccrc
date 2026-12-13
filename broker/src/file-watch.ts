import fs from "node:fs";
import path from "node:path";
import { HOME_PLACE, type Access, type Place } from "./file-scope.ts";
import { WATCH_MAX, type FileBase, type FileChange, type WatchedFile } from "./protocol.ts";
import { changedLines } from "./sessions/diff3.ts";
import { EditError, openText, writable } from "./sessions/file-write.ts";
import { PathSlow, fsOn, remoteMount } from "./sessions/folder-state.ts";
import { inside } from "./sessions/secret-paths.ts";

// Polled rather than watched with inotify, whose watches the laptop runs short of.
const WATCH_MS = 1500;
// A Claude Code write shows in its transcript a moment after the file changed: a change is told once that moment passed.
const CLAUDE_LAG_MS = 1500;
const SHA = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface FileWatchDeps {
  // The rule at a place for the window's device; undefined for a session not known.
  access(place: Place, device: string): Promise<Access | undefined>;
  // Whether a session's Claude Code wrote one of `paths` as the file took its time `mtime`.
  claudeWrote(place: Place, paths: string[], mtime: number): Promise<boolean>;
  post(change: FileChange): void;
}

interface Watch {
  key: string;
  file: WatchedFile;
  place: Place;
  device: string;
  real: string;
  // The base's text, when the disk held the window's base as the watch began.
  baseText?: string;
  // What was told last: a sha256, or "gone" or "other" for a file no longer there or no longer text.
  told?: string;
  busy?: boolean;
  again?: boolean;
  listener: () => void;
  // A file on a remote mount: polled through its mount's lane, `seen` what the last look found.
  poll?: NodeJS.Timeout;
  seen?: string;
}

const keyOf = (f: WatchedFile) => `${f.sessionId ?? ""}\n${f.path}`;

function parse(v: unknown): WatchedFile[] {
  if (!Array.isArray(v)) throw Error("invalid request");
  return v.slice(0, WATCH_MAX).map((f: unknown) => {
    const o = (f ?? {}) as Record<string, unknown>;
    const { path: p, sha256, sessionId } = o;
    if (typeof p !== "string" || !path.isAbsolute(p) || p.length > 4096 || p.includes("\0")) throw Error("invalid request");
    if (typeof sha256 !== "string" || !SHA.test(sha256)) throw Error("invalid request");
    if (sessionId !== undefined && (typeof sessionId !== "string" || !UUID.test(sessionId))) throw Error("invalid request");
    return { path: path.normalize(p), sha256, ...(sessionId ? { sessionId } : {}) };
  });
}

// The files the window in use edits, each polled while the window is in front, told of when the disk no longer holds
// the base the window named. A new window, or none, ends every watch.
export class FileWatch {
  private watches = new Map<string, Watch>();
  private paused = false;
  private round = 0;
  private d: FileWatchDeps;

  constructor(d: FileWatchDeps) {
    this.d = d;
  }

  async set(files: unknown, device: string): Promise<void> {
    const list = parse(files);
    const round = ++this.round;
    const want = new Map(list.map((f) => [keyOf(f), f]));
    for (const [k, w] of this.watches) if (!want.has(k)) this.stop(w);
    for (const [k, f] of want) {
      const kept = this.watches.get(k);
      if (kept && kept.file.sha256 === f.sha256) continue;
      const place: Place = f.sessionId ? { session: f.sessionId } : HOME_PLACE;
      const a = await this.d.access(place, device);
      const real = a && (await writable(a, f.path).then((w) => w.real, () => undefined));
      if (round !== this.round) return;
      if (kept) this.stop(kept);
      if (!a || !real) continue;
      const w: Watch = { key: k, file: f, place, device, real, listener: () => void this.check(w) };
      this.watches.set(k, w);
      const now = await this.read(w, a);
      if (this.watches.get(k) !== w) continue;
      if (now.base?.sha256 === f.sha256) w.baseText = now.text;
      if (!this.paused) this.start(w);
      if (now.sha !== f.sha256) void this.check(w);
    }
  }

  // The window went to the background: polling stops until it is in front again, when each file is looked at at once.
  pause(): void {
    this.paused = true;
    for (const w of this.watches.values()) this.halt(w);
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    for (const w of this.watches.values()) {
      this.start(w);
      void this.check(w);
    }
  }

  clear(): void {
    this.round++;
    this.paused = false;
    for (const w of [...this.watches.values()]) this.stop(w);
  }

  // The window saved the file: what it saved is its base now.
  saved(file: Omit<WatchedFile, "sha256">, base: FileBase, text: string): void {
    const w = this.watches.get(keyOf({ ...file, sha256: base.sha256 }));
    if (!w) return;
    w.file = { ...w.file, sha256: base.sha256 };
    w.baseText = text;
    w.told = undefined;
  }

  // The phone renamed or deleted the thing at `abs` (real: `real`): windows editing it, or a file in it, are told at once
  // that the file is gone. Paths match exactly: a name that differs in case may be another file.
  moved(abs: string, real: string): void {
    const at = [abs, real];
    for (const w of this.watches.values()) {
      const mine = [w.file.path, w.real];
      if (!mine.some((p) => at.some((q) => p === q || inside(p, q)))) continue;
      w.told = "gone";
      this.d.post({ ...(w.file.sessionId ? { sessionId: w.file.sessionId } : {}), path: w.file.path, gone: true });
    }
  }

  get size(): number {
    return this.watches.size;
  }

  private start(w: Watch): void {
    if (!remoteMount(w.real)) {
      fs.watchFile(w.real, { interval: WATCH_MS, persistent: false }, w.listener);
      return;
    }
    clearInterval(w.poll);
    w.poll = setInterval(() => {
      void fsOn.stat(w.real).then(
        (st) => `${st.ino}:${st.size}:${st.mtimeMs}`,
        (e: unknown) => (e instanceof PathSlow ? w.seen : "none"),
      ).then((now) => {
        if (w.seen !== undefined && now !== w.seen) w.listener();
        w.seen = now;
      });
    }, WATCH_MS);
    w.poll.unref();
  }

  private halt(w: Watch): void {
    if (w.poll) {
      clearInterval(w.poll);
      w.poll = undefined;
    } else fs.unwatchFile(w.real, w.listener);
  }

  private stop(w: Watch): void {
    this.halt(w);
    if (this.watches.get(w.key) === w) this.watches.delete(w.key);
  }

  // The file as the place's rule reads it now; "denied" when the rule no longer opens it (a passkey grown old, say),
  // which tells the window nothing: its save asks again.
  private async read(w: Watch, a?: Access): Promise<{ sha: string; base?: FileBase; text?: string }> {
    const access = a ?? (await this.d.access(w.place, w.device));
    if (!access) return { sha: "denied" };
    try {
      const o = await openText(access, w.file.path);
      return { sha: o.base.sha256, base: o.base, text: o.text };
    } catch (e) {
      const code = e instanceof EditError ? e.code : "failed";
      return { sha: code === "not_found" ? "gone" : code === "denied" ? "denied" : "other" };
    }
  }

  private async check(w: Watch): Promise<void> {
    if (w.busy) {
      w.again = true;
      return;
    }
    w.busy = true;
    try {
      do {
        w.again = false;
        const now = await this.read(w);
        if (now.sha === "denied" || now.sha === w.file.sha256 || now.sha === w.told || this.watches.get(w.key) !== w) continue;
        let by = false;
        if (now.base) {
          by = await this.d.claudeWrote(w.place, [w.file.path, w.real], now.base.mtime);
          if (!by) {
            await new Promise((r) => setTimeout(r, CLAUDE_LAG_MS));
            by = await this.d.claudeWrote(w.place, [w.file.path, w.real], now.base.mtime);
          }
        }
        if (this.watches.get(w.key) !== w) return;
        w.told = now.sha;
        const lines = w.baseText !== undefined && now.text !== undefined ? changedLines(w.baseText, now.text) : undefined;
        this.d.post({
          ...(w.file.sessionId ? { sessionId: w.file.sessionId } : {}),
          path: w.file.path,
          ...(now.base ? { base: now.base } : {}),
          ...(now.sha === "gone" ? { gone: true as const } : {}),
          ...(lines !== undefined ? { lines } : {}),
          ...(by ? { by: "claude" as const } : {}),
        });
      } while (w.again);
    } catch {
    } finally {
      w.busy = false;
    }
  }
}
