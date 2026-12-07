import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  CLAUDE_SETTING_FIELDS,
  MAX_DIRS,
  MAX_RULES,
  isAbsoluteDir,
  isModelName,
  isPermissionRule,
  modelEffortKey,
  restorable,
  settingField,
  type ClaudeSettingsView,
  type SettingField,
  type SettingNoteReason,
} from "./admin-protocol.ts";
import { paths } from "./paths.ts";

const KEEP_BACKUPS = 10;
// Changes made this soon after the newest backup belong to the same sitting, which that backup already covers.
const SITTING_MS = 10 * 60_000;
const HIDDEN = "••••";
const BACKUP_STAMP = /\.ccrc-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z\.bak$/;

// Keys whose values are commands Claude Code runs, and keys that decide what it may do or load unasked.
const COMMAND_KEYS = new Set([
  "hooks",
  "statusLine",
  "subagentStatusLine",
  "apiKeyHelper",
  "proxyAuthHelper",
  "awsCredentialExport",
  "awsAuthRefresh",
  "gcpAuthRefresh",
  "otelHeadersHelper",
  "fileSuggestion",
  "processWrapper",
  "policyHelper",
]);
const SECURITY_KEYS = new Set([
  "env",
  "sandbox",
  "skipDangerousModePermissionPrompt",
  "disableAllHooks",
  "enableAllProjectMcpServers",
  "enabledMcpjsonServers",
  "disabledMcpjsonServers",
  "allowedMcpServers",
  "deniedMcpServers",
  "enabledPlugins",
  "extraKnownMarketplaces",
  "additionalMarketplaces",
  "pluginConfigs",
  "disableAutoMode",
  "remoteControlAtStartup",
]);

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

export class SettingsError extends Error {
  readonly status: number;
  readonly key?: string;

  constructor(status: number, code: string, key?: string) {
    super(code);
    this.status = status;
    this.key = key;
  }
}

interface Loaded {
  raw: string;
  exists: boolean;
  mode: number;
  mtimeMs?: number;
  hash: string;
  data?: Obj;
  problem?: "not_json" | "not_object";
}

// A key a write changed, with its value before and after (undefined: not set).
export interface KeyChange {
  key: string;
  before: unknown;
  after: unknown;
}

// The keys the screen edits that a settings object holds, model Effort keys included.
function shownValues(data: Obj): Obj {
  const values: Obj = {};
  const models = isObject(data.modelSettings) ? Object.keys(data.modelSettings).filter(isModelName) : [];
  for (const f of [...CLAUDE_SETTING_FIELDS, ...models.map((m) => settingField(modelEffortKey(m))!)]) {
    const v = getKey(data, f.key);
    if (v !== undefined) values[f.key] = v;
  }
  return values;
}

export function claudeSettingsFile(): string {
  return path.join(paths.claudeConfigDir, "settings.json");
}

function getKey(data: Obj, key: string): unknown {
  let cur: unknown = data;
  for (const part of key.split(".")) {
    if (!isObject(cur) || !Object.hasOwn(cur, part)) return undefined;
    cur = cur[part];
  }
  return cur;
}

// Sets or, for undefined, removes a key; objects this empties go too.
function setKey(data: Obj, key: string, value: unknown): void {
  const parts = key.split(".");
  const last = parts.pop()!;
  const chain: Obj[] = [data];
  for (const [i, part] of parts.entries()) {
    const obj = Object.hasOwn(chain[i], part) ? chain[i][part] : undefined;
    if (obj !== undefined && !isObject(obj)) throw new SettingsError(422, "not_object", parts.slice(0, i + 1).join("."));
    if (obj === undefined) {
      if (value === undefined) return;
      chain[i][part] = {};
    }
    chain.push(chain[i][part] as Obj);
  }
  if (value !== undefined) {
    chain[parts.length][last] = value;
    return;
  }
  delete chain[parts.length][last];
  for (let i = parts.length; i > 0 && !Object.keys(chain[i]).length; i--) delete chain[i - 1][parts[i - 1]];
}

function fits(f: SettingField, v: unknown): boolean {
  switch (f.kind) {
    case "bool":
      return typeof v === "boolean";
    case "choice":
      return typeof v === "string" && f.values.includes(v);
    case "text":
      return typeof v === "string" && f.pattern.test(v);
    case "rules":
      return Array.isArray(v) && v.length <= MAX_RULES && v.every((r) => typeof r === "string" && isPermissionRule(r));
    case "dirs":
      return Array.isArray(v) && v.length <= MAX_DIRS && v.every((d) => typeof d === "string" && isAbsoluteDir(d));
  }
}

// The value to write for a change, undefined to remove the key. Items a list already has may stay
// as they are; only new ones must have the right form.
function checkValue(f: SettingField, v: unknown, current: unknown): unknown {
  if (v === null) return undefined;
  if (f.kind === "rules" || f.kind === "dirs") {
    const max = f.kind === "rules" ? MAX_RULES : MAX_DIRS;
    const valid = f.kind === "rules" ? isPermissionRule : isAbsoluteDir;
    const kept = new Set(Array.isArray(current) ? current : []);
    if (!Array.isArray(v) || v.length > max) throw new SettingsError(400, "invalid", f.key);
    for (const item of v) {
      if (typeof item !== "string" || !(kept.has(item) || valid(item))) throw new SettingsError(400, "invalid", f.key);
    }
    return [...new Set(v as string[])];
  }
  if (!fits(f, v)) throw new SettingsError(400, "invalid", f.key);
  return v;
}

function indentOf(raw: string): string | number | undefined {
  if (!raw.trim()) return 2;
  const m = /\n([ \t]+)\S/.exec(raw);
  return m ? m[1] : raw.trim().includes("\n") ? 2 : undefined;
}

function stamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:.]/g, "");
}

function stampTime(name: string): number | undefined {
  const m = BACKUP_STAMP.exec(name);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]) : undefined;
}

// Claude Code's user settings file, edited key by key from the web client. Only the keys settingField
// allows change; the rest of the file, its layout and its mode stay. A file that is not strict JSON is
// never rewritten, so comments in it survive.
export class ClaudeSettings {
  readonly file: string;

  constructor(file = claudeSettingsFile()) {
    this.file = file;
  }

  read(): ClaudeSettingsView {
    return this.view(this.load());
  }

  // The view and when the file last changed.
  readDated(): { view: ClaudeSettingsView; at?: number } {
    const l = this.load();
    return { view: this.view(l), at: l.mtimeMs };
  }

  // Applies the changes ({key: value, or null to remove}) when the file still has the hash they were made against, and
  // returns the keys that changed. `restore` names keys set back to a value the file held before, which need not fit
  // the screen's choices except as `restorable` asks.
  update(changes: unknown, baseHash: unknown, now = Date.now(), restore: ReadonlySet<string> = new Set()): { view: ClaudeSettingsView; changed: string[]; changes: KeyChange[] } {
    if (!isObject(changes) || typeof baseHash !== "string") throw new SettingsError(400, "invalid");
    const keys = Object.keys(changes);
    if (!keys.length) throw new SettingsError(400, "invalid");
    for (const key of keys) if (!settingField(key) || (restore.has(key) && !restorable(key, changes[key]))) throw new SettingsError(403, "not_allowed", key);
    const cur = this.load();
    if (cur.hash !== baseHash) throw new SettingsError(409, "changed");
    if (!cur.data) throw new SettingsError(422, cur.problem ?? "not_json");
    const next = structuredClone(cur.data);
    const made: KeyChange[] = [];
    for (const key of keys) {
      const before = getKey(cur.data, key);
      const value = restore.has(key) ? (changes[key] ?? undefined) : checkValue(settingField(key)!, changes[key], before);
      if (JSON.stringify(value) === JSON.stringify(before)) continue;
      setKey(next, key, value);
      made.push({ key, before, after: value });
    }
    const changed = made.map((c) => c.key);
    if (!made.length) return { view: this.view(cur), changed, changes: made };
    this.write(cur, next, now);
    return { view: this.read(), changed, changes: made };
  }

  // The oldest backup, the file as it was before ccrc first changed it: when it was made and the screen's keys in it.
  firstBackup(): { at: number; values: Obj } | { at: number; problem: "not_json" | "not_object" } | undefined {
    const dir = path.dirname(this.file);
    const prefix = `${path.basename(this.file)}.ccrc-`;
    let names: string[];
    try {
      names = fs.readdirSync(dir).filter((n) => n.startsWith(prefix) && BACKUP_STAMP.test(n));
    } catch {
      return undefined;
    }
    const first = names.sort()[0];
    if (!first) return undefined;
    const at = stampTime(first)!;
    const raw = fs.readFileSync(path.join(dir, first), "utf8");
    if (!raw.trim()) return { at, values: {} };
    try {
      const v: unknown = JSON.parse(raw);
      return isObject(v) ? { at, values: shownValues(v) } : { at, problem: "not_object" };
    } catch {
      return { at, problem: "not_json" };
    }
  }

  // How many backups lie beside the file.
  backupCount(): number {
    const prefix = `${path.basename(this.file)}.ccrc-`;
    try {
      return fs.readdirSync(path.dirname(this.file)).filter((n) => n.startsWith(prefix) && BACKUP_STAMP.test(n)).length;
    } catch {
      return 0;
    }
  }

  private load(): Loaded {
    let raw = "";
    let exists = true;
    let mode = 0o600;
    let mtimeMs: number | undefined;
    try {
      const fd = fs.openSync(this.file, "r");
      try {
        const st = fs.fstatSync(fd);
        mode = st.mode & 0o777;
        mtimeMs = st.mtimeMs;
        raw = fs.readFileSync(fd, "utf8");
      } finally {
        fs.closeSync(fd);
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      exists = false;
    }
    const hash = createHash("sha256").update(raw).digest("hex");
    const base = { raw, exists, mode, mtimeMs, hash };
    if (!raw.trim()) return { ...base, data: {} };
    try {
      const v: unknown = JSON.parse(raw);
      return isObject(v) ? { ...base, data: v } : { ...base, problem: "not_object" };
    } catch {
      return { ...base, problem: "not_json" };
    }
  }

  private view(l: Loaded): ClaudeSettingsView {
    const base = { path: this.file, exists: l.exists, hash: l.hash };
    if (!l.data) return { ...base, problem: l.problem, values: {}, rest: {}, notes: [] };
    const values = shownValues(l.data);
    const notes: { key: string; reason: SettingNoteReason }[] = [];
    const rest = structuredClone(l.data);
    for (const [key, v] of Object.entries(values)) {
      const f = settingField(key)!;
      if (f.kind !== "rules" && f.kind !== "dirs" && !fits(f, v)) notes.push({ key, reason: "value" });
      setKey(rest, key, undefined);
    }
    for (const key of Object.keys(rest)) {
      if (COMMAND_KEYS.has(key)) notes.push({ key, reason: "command" });
      else if (SECURITY_KEYS.has(key)) notes.push({ key, reason: "security" });
    }
    if (isObject(rest.permissions)) for (const key of Object.keys(rest.permissions)) notes.push({ key: `permissions.${key}`, reason: "security" });
    if (isObject(rest.env)) rest.env = Object.fromEntries(Object.keys(rest.env).map((k) => [k, HIDDEN]));
    for (const key of [...COMMAND_KEYS, "pluginConfigs"]) if (key in rest) rest[key] = HIDDEN;
    return { ...base, values, rest, notes };
  }

  // Backs the old file up beside it, then replaces the file the path leads to (through a symlink too)
  // with a single rename.
  private write(cur: Loaded, data: Obj, now: number): void {
    const text = JSON.stringify(data, null, indentOf(cur.raw)) + (cur.raw && !cur.raw.endsWith("\n") ? "" : "\n");
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    if (cur.exists) this.backup(cur.raw, now);
    const target = cur.exists ? fs.realpathSync(this.file) : this.file;
    const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${randomBytes(6).toString("hex")}.tmp`);
    try {
      const fd = fs.openSync(tmp, "wx", cur.mode);
      try {
        fs.writeSync(fd, text);
        fs.fchmodSync(fd, cur.mode);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, target);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
  }

  // settings.json.ccrc-<UTC time>.bak; names sort by time. The oldest, the file as it was before ccrc first changed
  // it, stays, and so do the newest KEEP_BACKUPS; one backup serves each sitting.
  private backup(raw: string, now: number): void {
    const dir = path.dirname(this.file);
    const prefix = `${path.basename(this.file)}.ccrc-`;
    const backups = () =>
      fs
        .readdirSync(dir)
        .filter((n) => n.startsWith(prefix) && BACKUP_STAMP.test(n))
        .sort();
    const newest = stampTime(backups().at(-1) ?? "");
    if (newest !== undefined && now >= newest && now - newest < SITTING_MS) return;
    let t = now;
    while (fs.existsSync(path.join(dir, `${prefix}${stamp(t)}.bak`))) t++;
    fs.writeFileSync(path.join(dir, `${prefix}${stamp(t)}.bak`), raw, { mode: 0o600, flag: "wx" });
    for (const name of backups().slice(1, -KEEP_BACKUPS)) fs.rmSync(path.join(dir, name), { force: true });
  }
}
