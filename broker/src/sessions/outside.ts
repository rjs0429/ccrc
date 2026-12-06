import fs from "node:fs";
import { paths } from "../paths.ts";
import type { OutsideWait } from "../protocol.ts";
import { BACKGROUND, liveProcesses } from "./live.ts";

// A session open in another program that waits for an answer there. host: as the session list names it. background: run
// with claude --bg, whose screen nobody may have open. key: tells one wait from the next.
export interface OutsideWaitInfo {
  what: OutsideWait;
  host: string;
  background: boolean;
  key: string;
}

export interface OutsideTiming {
  // How long after a change in the registry folder it is read, changes that come together read once.
  lookMs: number;
  // How often it is read anyway: a process can end without removing its file, and the folder can go unwatched.
  pollMs: number;
  // How long after the start a wait in VS Code is not told: longer than a wrapper waits between tries to reach the
  // broker, as a tab whose wrapper comes back tells its requests itself.
  graceMs: number;
}

const TIMING: OutsideTiming = { lookMs: 300, pollMs: 5000, graceMs: 20_000 };

// Follows the registry files (live.ts) for sessions open in another program that start or stop waiting for an answer
// there. skip: sessions the broker drives, whose requests reach the phone as its own. changed: a session started
// waiting, waits anew, or no longer waits (no wait).
export class OutsideWaits {
  private known = new Map<string, OutsideWaitInfo>();
  private watcher?: fs.FSWatcher;
  private soonTimer?: NodeJS.Timeout;
  private poller?: NodeJS.Timeout;
  private startedAt = 0;
  private skip: (sessionId: string) => boolean;
  private changed: (sessionId: string, wait?: OutsideWaitInfo) => void;
  private timing: OutsideTiming;

  constructor(skip: (sessionId: string) => boolean, changed: (sessionId: string, wait?: OutsideWaitInfo) => void, timing: Partial<OutsideTiming> = {}) {
    this.skip = skip;
    this.changed = changed;
    this.timing = { ...TIMING, ...timing };
  }

  // The sessions waiting now, as the registry files read last say (fresh: read them again).
  now(fresh = false): Map<string, OutsideWaitInfo> {
    const out = new Map<string, OutsideWaitInfo>();
    for (const l of liveProcesses({ fresh })) {
      if (!l.waitingFor || out.has(l.sessionId) || this.skip(l.sessionId)) continue;
      out.set(l.sessionId, { what: l.waitingFor, host: l.host, background: l.host === BACKGROUND, key: `${l.pid} ${l.waitingFor} ${l.statusAt ?? ""}` });
    }
    return out;
  }

  start(): void {
    if (this.poller) return;
    this.startedAt = Date.now();
    this.poller = setInterval(() => this.look(), this.timing.pollMs);
    this.poller.unref();
    this.look();
  }

  stop(): void {
    clearInterval(this.poller);
    clearTimeout(this.soonTimer);
    this.poller = this.soonTimer = undefined;
    this.watcher?.close();
    this.watcher = undefined;
  }

  // Reads the files again shortly, once started.
  soon(): void {
    if (!this.poller || this.soonTimer) return;
    this.soonTimer = setTimeout(() => {
      this.soonTimer = undefined;
      this.look();
    }, this.timing.lookMs);
    this.soonTimer.unref();
  }

  // The folder appears with the first session Claude Code starts; until then the poll tries again.
  private watch(): void {
    if (this.watcher) return;
    try {
      const w = fs.watch(paths.claudeSessionsDir, () => this.soon());
      w.on("error", () => {
        w.close();
        if (this.watcher === w) this.watcher = undefined;
      });
      w.unref();
      this.watcher = w;
    } catch {}
  }

  private look(): void {
    if (!this.poller) return;
    this.watch();
    const now = this.now(true);
    for (const id of [...this.known.keys()]) {
      if (now.has(id)) continue;
      this.known.delete(id);
      this.changed(id);
    }
    for (const [id, wait] of now) {
      if (this.known.get(id)?.key === wait.key) continue;
      if (wait.host === "VS Code" && Date.now() - this.startedAt < this.timing.graceMs) continue;
      this.known.set(id, wait);
      this.changed(id, wait);
    }
  }
}
