import fs from "node:fs";
import path from "node:path";
import type { UpdateInfo } from "./admin-protocol.ts";
import { writeFileAtomic, type Config } from "./config.ts";
import { installKind, readInstallInfo, type InstallKind } from "./install.ts";
import { paths } from "./paths.ts";
import { isNewer, latestTag, listTags, releaseUrl, UPDATE_CHANNELS, updateSource, type UpdateChannel } from "./releases.ts";
import { run, type Runner } from "./run.ts";

const FIRST_DELAY_MS = 60_000;
const INTERVAL_MS = 24 * 3600_000;
const TICK_MS = 3600_000;
const RETRY_MS = 15 * 60_000;
// After updateChannel or updateRepo changes, so a few edits in a row make one look.
const RECHECK_DELAY_MS = 5000;

// <stateDir>/update-check.json: the last look for a new version, and the versions a notification went out for.
export interface UpdateCheckState {
  checkedAt?: string;
  source?: string;
  channel?: UpdateChannel;
  latest?: string;
  error?: string;
  notified?: string[];
}

export interface UpdateCheckOptions {
  config: Pick<Config, "updateCheck" | "updateChannel" | "updateRepo" | "updateNotify">;
  version: () => string | undefined;
  kind?: () => InstallKind;
  // The install's own source, when it is an install.
  installSource?: () => string | undefined;
  file?: string;
  runner?: Runner;
  now?: () => Date;
  // Sends the notification of a new version; false when no device could be told.
  notify?: (tag: string, url: string | undefined) => boolean;
  firstDelayMs?: number;
  intervalMs?: number;
  // How soon a look that failed is made again.
  retryMs?: number;
  log?: (line: string) => void;
}

export function updateCheckFile(stateDir = paths.stateDir): string {
  return path.join(stateDir, "update-check.json");
}

export function readUpdateCheck(file = updateCheckFile()): UpdateCheckState {
  let v: unknown;
  try {
    v = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const o = v as Record<string, unknown>;
  const s: UpdateCheckState = {};
  for (const k of ["checkedAt", "source", "latest", "error"] as const) {
    const x = o[k];
    if (typeof x === "string") s[k] = x;
  }
  if (UPDATE_CHANNELS.includes(o.channel as UpdateChannel)) s.channel = o.channel as UpdateChannel;
  if (Array.isArray(o.notified)) s.notified = o.notified.filter((t): t is string => typeof t === "string");
  return s;
}

export function writeUpdateCheck(state: UpdateCheckState, file = updateCheckFile()): void {
  writeFileAtomic(file, JSON.stringify(state, null, 2) + "\n");
}

// Looks for a release newer than this ccrc a minute after the broker starts and once a day, while updateCheck is on, and
// every retryMs after a look that failed until one works. Of failures in a row only a new error is logged.
export class UpdateCheck {
  private o: Required<Omit<UpdateCheckOptions, "notify" | "installSource">> & Pick<UpdateCheckOptions, "notify" | "installSource">;
  private timers: NodeJS.Timeout[] = [];
  private soon?: NodeJS.Timeout;
  private retry?: NodeJS.Timeout;
  private closed = false;
  private failed?: string;
  private running?: Promise<UpdateCheckState>;

  constructor(options: UpdateCheckOptions) {
    this.o = {
      kind: () => installKind(),
      installSource: () => {
        const info = readInstallInfo();
        return info?.updateSource || info?.source;
      },
      file: updateCheckFile(),
      runner: run,
      now: () => new Date(),
      firstDelayMs: FIRST_DELAY_MS,
      intervalMs: INTERVAL_MS,
      retryMs: RETRY_MS,
      log: (line) => console.log(line),
      ...options,
    };
  }

  // The day is counted on the wall clock, as timers stand still while the machine sleeps; a clock set far back counts too.
  start(): void {
    const look = () => void this.checkIfOn().catch(() => {});
    let last = this.o.now().getTime();
    const daily = () => {
      const now = this.o.now().getTime();
      if (Math.abs(now - last) < this.o.intervalMs) return;
      last = now;
      look();
    };
    this.timers.push(setTimeout(look, this.o.firstDelayMs), setInterval(daily, Math.min(TICK_MS, this.o.intervalMs)));
    for (const t of this.timers) t.unref();
  }

  close(): void {
    this.closed = true;
    for (const t of this.timers) clearTimeout(t);
    clearTimeout(this.soon);
    clearTimeout(this.retry);
    this.timers = [];
  }

  // A changed channel or repository is looked at shortly, not at the next daily look.
  configChanged(keys: string[]): void {
    if (!keys.some((k) => k === "updateCheck" || k === "updateChannel" || k === "updateRepo")) return;
    clearTimeout(this.soon);
    this.soon = setTimeout(() => void this.checkIfOn().catch(() => {}), RECHECK_DELAY_MS);
    this.soon.unref();
  }

  source(): string {
    return updateSource({ source: this.o.installSource?.() ?? "" }, this.o.config.updateRepo);
  }

  private channel(): UpdateChannel {
    return this.o.config.updateChannel ?? "stable";
  }

  async checkIfOn(): Promise<UpdateCheckState | undefined> {
    if (this.o.config.updateCheck === false) return undefined;
    return this.check();
  }

  check(): Promise<UpdateCheckState> {
    this.running ??= this.look().finally(() => (this.running = undefined));
    return this.running;
  }

  info(): UpdateInfo {
    const s = readUpdateCheck(this.o.file);
    const channel = this.channel();
    const version = this.o.version();
    // A look made for another channel or repository no longer says what is new.
    const fits = s.channel === channel && s.source === this.source();
    const latest = fits ? s.latest : undefined;
    const url = latest ? releaseUrl(this.source(), latest) : undefined;
    return {
      ...(version ? { version } : {}),
      kind: this.o.kind(),
      enabled: this.o.config.updateCheck !== false,
      channel,
      ...(latest ? { latest } : {}),
      available: Boolean(latest && isNewer(latest, version)),
      ...(url ? { url } : {}),
      ...(fits && s.checkedAt ? { checkedAt: s.checkedAt } : {}),
      ...(fits && s.error ? { error: s.error } : {}),
    };
  }

  private async look(): Promise<UpdateCheckState> {
    const before = readUpdateCheck(this.o.file);
    const source = this.source();
    const channel = this.channel();
    const state: UpdateCheckState = { checkedAt: this.o.now().toISOString(), source, channel, ...(before.notified ? { notified: before.notified } : {}) };
    try {
      const latest = latestTag(await listTags(this.o.runner, source), channel);
      if (latest) state.latest = latest;
    } catch (e) {
      state.error = e instanceof Error ? e.message : String(e);
      if (before.source === source && before.channel === channel && before.latest) state.latest = before.latest;
      if (state.error !== this.failed) this.o.log(`ccrc: looking for a new version failed: ${state.error}; looking again every ${Math.round(this.o.retryMs / 60_000)} minutes until it works`);
    }
    this.failed = state.error;
    clearTimeout(this.retry);
    if (state.error && !this.closed) {
      this.retry = setTimeout(() => void this.checkIfOn().catch(() => {}), this.o.retryMs);
      this.retry.unref();
    }
    // Only an install is told: a development checkout is updated with git, not ccrc update.
    if (state.latest && !state.error && this.o.kind() === "installed" && isNewer(state.latest, this.o.version()) && !state.notified?.includes(state.latest)) {
      this.o.log(`ccrc: ${state.latest} is out (this is ${this.o.version()}); run ccrc update`);
      if (this.o.config.updateNotify !== false && this.o.notify?.(state.latest, releaseUrl(source, state.latest))) {
        state.notified = [...(state.notified ?? []), state.latest].slice(-20);
      }
    }
    try {
      writeUpdateCheck(state, this.o.file);
    } catch (e) {
      this.o.log(`ccrc: cannot write ${this.o.file}: ${e instanceof Error ? e.message : String(e)}`);
    }
    return state;
  }
}
