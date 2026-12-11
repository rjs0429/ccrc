import fs from "node:fs";
import path from "node:path";
import { fileRootProblem } from "./file-roots.ts";
import { paths } from "./paths.ts";
import { UPDATE_CHANNELS, type UpdateChannel } from "./releases.ts";

export { paths };

// How broker sessions (the ones ccrc starts itself through the Agent SDK) sign in. off: none start, VS Code sessions are
// still driven; apiKey: with the key in <configDir>/anthropic-api-key; subscription: with Claude Code's own login.
export type BrokerSessions = "off" | "apiKey" | "subscription";
export const BROKER_SESSIONS: readonly BrokerSessions[] = ["off", "apiKey", "subscription"];

export interface Config {
  // The config format; see MIGRATIONS.
  schemaVersion?: number;
  host: string;
  port: number;
  // Tailnet machine names (first DNS label, e.g. "phone") allowed through `tailscale serve`.
  allowedDevices: string[];
  // Requests without X-Forwarded-For come from this machine itself.
  allowLocal: boolean;
  // Claude Code CLI for broker sessions: a path, or "vscode" (or unset) for the one bundled in the newest VS Code
  // extension, else ~/.local/bin/claude, else the one bundled with the Agent SDK.
  claudePath?: string;
  // New sessions may start in these folders and below, besides folders that already have sessions.
  roots: string[];
  leaseIdleMinutes: number;
  sessionIdleMinutes: number;
  // Unset only where a config is made in code; a config file always has it once migrated.
  brokerSessions?: BrokerSessions;
  // Look for new ccrc releases with git ls-remote a minute after start and daily, on the stable or rc channel, in
  // updateRepo when the install does not name its source; updateNotify pushes one notification per new version.
  // Unset only where a config is made in code, which means true, "stable" and true.
  updateCheck?: boolean;
  updateChannel?: UpdateChannel;
  updateRepo?: string;
  updateNotify?: boolean;
  // Sessions the Claude Code extension in VS Code archived, by hand or after its days without use, count as archived in
  // ccrc's list too. Read from VS Code's state database, never written. Unset means false.
  vscodeArchive?: boolean;
  // A turn VS Code left running, by a closed tab or window, goes on in a process of the broker when no VS Code opens the
  // session again soon. Unset means true.
  continueAfterVscode?: boolean;
  // Once a phone has registered a passkey, a remote login is confirmed with it when it starts and again after this many
  // hours. Unset only where a config is made in code, which means 18.
  passkeyHours?: number;
  // Folders whose files the phone's viewer opens for every session, besides each session's own folders; set on this
  // machine or added from a phone. Never / nor the home folder or one above it (see file-roots.ts). Unset means none.
  fileRoots?: string[];
  // A remote device does what asks for a recent passkey (adding a file root, opening a terminal or connecting to the
  // terminals) only within this many minutes of its last passkey confirmation. Unset only where a config is made in
  // code, which means 15.
  stepUpMinutes?: number;
  // Windows may open terminals on this machine: a shell with all the user's rights. Set on this machine only (no phone
  // API writes it); unset means false. The devices that may, of allowedDevices (this machine always may), unset meaning
  // all; and the hours a terminal no window shows lasts without input or output (unset only in code: 24).
  terminal?: boolean;
  terminalDevices?: string[];
  terminalIdleHours?: number;
}

export const FOLLOW_VSCODE = "vscode";

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);

function defaults(): Config {
  return {
    host: "127.0.0.1",
    port: 8737,
    allowedDevices: [],
    allowLocal: true,
    claudePath: FOLLOW_VSCODE,
    roots: [],
    leaseIdleMinutes: 720,
    sessionIdleMinutes: 15,
    updateCheck: true,
    updateChannel: "stable",
    updateNotify: true,
    vscodeArchive: false,
    passkeyHours: 18,
    fileRoots: [],
    stepUpMinutes: 15,
    terminalIdleHours: 24,
  };
}

// What a config file starts as when there is none.
export function newConfig(): Config {
  return { schemaVersion: SCHEMA_VERSION, ...defaults(), brokerSessions: "off" };
}

export function brokerSessionsOf(c: Pick<Config, "brokerSessions">): BrokerSessions {
  return c.brokerSessions ?? "subscription";
}

// A config.json that cannot be used; the message names the file, and the key and what it takes.
export class ConfigError extends Error {}

// A config.json written by a newer ccrc.
export class ConfigTooNewError extends ConfigError {}

// Each step brings a config of the version before it to `to`, in place. A file without schemaVersion is version 0.
interface Migration {
  to: number;
  run: (c: Obj) => void;
}

export const MIGRATIONS: readonly Migration[] = [
  // Files from before brokerSessions existed keep broker sessions on Claude Code's own login, as they ran then.
  {
    to: 1,
    run: (c) => {
      if (c.brokerSessions === undefined) c.brokerSessions = "subscription";
    },
  },
];

export const SCHEMA_VERSION = MIGRATIONS.at(-1)!.to;

const isText = (v: unknown) => typeof v === "string";
const isTexts = (v: unknown) => Array.isArray(v) && v.every(isText);
const isPositive = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0;

// The keys a config file may hold: their check and what the error says they take.
const KEYS: Record<string, { ok: (v: unknown) => boolean; expected: string; restart?: boolean }> = {
  schemaVersion: { ok: (v) => Number.isInteger(v) && (v as number) >= 0, expected: "a whole number" },
  host: { ok: (v) => isText(v) && v !== "", expected: "a non-empty string", restart: true },
  port: { ok: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 65535, expected: "a whole number from 0 (any free port) to 65535", restart: true },
  allowedDevices: { ok: isTexts, expected: "a list of strings" },
  allowLocal: { ok: (v) => typeof v === "boolean", expected: "true or false" },
  claudePath: { ok: isText, expected: `a string: a path, or "${FOLLOW_VSCODE}"`, restart: true },
  roots: { ok: isTexts, expected: "a list of strings" },
  leaseIdleMinutes: { ok: isPositive, expected: "a number above 0" },
  sessionIdleMinutes: { ok: isPositive, expected: "a number above 0" },
  brokerSessions: { ok: (v) => BROKER_SESSIONS.includes(v as BrokerSessions), expected: BROKER_SESSIONS.map((m) => `"${m}"`).join(", ") },
  updateCheck: { ok: (v) => typeof v === "boolean", expected: "true or false" },
  updateChannel: { ok: (v) => UPDATE_CHANNELS.includes(v as UpdateChannel), expected: UPDATE_CHANNELS.map((m) => `"${m}"`).join(", ") },
  updateRepo: { ok: (v) => isText(v) && v !== "", expected: "a git URL or path" },
  updateNotify: { ok: (v) => typeof v === "boolean", expected: "true or false" },
  vscodeArchive: { ok: (v) => typeof v === "boolean", expected: "true or false" },
  continueAfterVscode: { ok: (v) => typeof v === "boolean", expected: "true or false" },
  passkeyHours: { ok: isPositive, expected: "a number of hours above 0" },
  fileRoots: {
    ok: (v) => isTexts(v) && (v as string[]).every((s) => !fileRootProblem(s)),
    expected: "a list of absolute folders (~/... for one in the home folder), none of them / or the home folder or a folder holding it",
  },
  stepUpMinutes: { ok: isPositive, expected: "a number of minutes above 0" },
  terminal: { ok: (v) => typeof v === "boolean", expected: "true or false" },
  terminalDevices: { ok: isTexts, expected: "a list of strings" },
  terminalIdleHours: { ok: isPositive, expected: "a number of hours above 0" },
};

export const CONFIG_KEYS = Object.keys(KEYS);

// Keys that hold true or false, which `ccrc config set` also takes as on and off.
export const SWITCH_KEYS = Object.keys(KEYS).filter((k) => KEYS[k].expected === "true or false");

// Keys a running broker only takes in when it starts again.
export const RESTART_KEYS = Object.keys(KEYS).filter((k) => KEYS[k].restart);

function shown(v: unknown): string {
  const s = JSON.stringify(v);
  return s === undefined ? String(v) : s.length > 60 ? `${s.slice(0, 57)}...` : s;
}

// Where in the text JSON.parse gave up, found by walking the text the way JSON reads.
export function jsonErrorAt(text: string): number {
  let i = 0;
  const ws = () => {
    while (i < text.length && " \t\n\r".includes(text[i])) i++;
  };
  const fail = (): never => {
    throw i;
  };
  const literal = (word: string) => {
    if (text.startsWith(word, i)) i += word.length;
    else fail();
  };
  const str = () => {
    i++;
    while (i < text.length && text[i] !== '"') {
      if (text.charCodeAt(i) < 0x20) fail();
      if (text[i] === "\\") {
        i++;
        if (text[i] === "u") {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 1, i + 5))) fail();
          i += 4;
        } else if (!'"\\/bfnrt'.includes(text[i] ?? "x")) fail();
      }
      i++;
    }
    if (i >= text.length) fail();
    i++;
  };
  const value = (): void => {
    ws();
    const c = text[i];
    if (c === "{" || c === "[") {
      const close = c === "{" ? "}" : "]";
      i++;
      ws();
      if (text[i] === close) return void i++;
      for (;;) {
        if (c === "{") {
          ws();
          if (text[i] !== '"') fail();
          str();
          ws();
          if (text[i] !== ":") fail();
          i++;
        }
        value();
        ws();
        if (text[i] === ",") i++;
        else if (text[i] === close) return void i++;
        else fail();
      }
    }
    if (c === '"') return str();
    if (c === "t") return literal("true");
    if (c === "f") return literal("false");
    if (c === "n") return literal("null");
    const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i));
    if (!m) fail();
    i += m![0].length;
  };
  try {
    value();
    ws();
    if (i < text.length) fail();
  } catch (at) {
    if (typeof at === "number") return Math.min(at, text.length);
    throw at;
  }
  return text.length;
}

function lineColumn(text: string, at: number): { line: number; column: number } {
  const before = text.slice(0, at).split("\n");
  return { line: before.length, column: before.at(-1)!.length + 1 };
}

export function parseConfigText(text: string, file = paths.configFile): Obj {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    const { line, column } = lineColumn(text, jsonErrorAt(text));
    throw new ConfigError(`${file}: not valid JSON at line ${line}, column ${column}`);
  }
  if (!isObject(v)) throw new ConfigError(`${file}: must hold a JSON object`);
  return v;
}

// The config brought to SCHEMA_VERSION in memory, with the version it had.
export function applyMigrations(raw: Obj, file = paths.configFile): { config: Obj; from: number } {
  const from = raw.schemaVersion === undefined ? 0 : raw.schemaVersion;
  if (!KEYS.schemaVersion.ok(from)) throw new ConfigError(`${file}: "schemaVersion" must be ${KEYS.schemaVersion.expected}, not ${shown(from)}`);
  const v = from as number;
  if (v > SCHEMA_VERSION) {
    throw new ConfigTooNewError(
      `${file} is of format ${v}, newer than this ccrc knows (${SCHEMA_VERSION}). A newer ccrc wrote it: run \`ccrc update\` to that version, or \`ccrc rollback\`.`,
    );
  }
  const config = structuredClone(raw);
  for (const m of MIGRATIONS) if (m.to > v) m.run(config);
  config.schemaVersion = SCHEMA_VERSION;
  return { config, from: v };
}

// Checks every known key's type and returns warnings for the keys ccrc does not know.
export function checkConfig(raw: Obj, file = paths.configFile): string[] {
  const warnings: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    const k = KEYS[key];
    if (!k) warnings.push(`${file}: unknown key "${key}" is ignored`);
    else if (!k.ok(value)) throw new ConfigError(`${file}: "${key}" must be ${k.expected}, not ${shown(value)}`);
  }
  return warnings;
}

export interface ReadConfig {
  config: Config;
  // As the file holds it.
  raw: Obj;
  // The format the file is of, before any migration.
  from: number;
  warnings: string[];
}

// The config a file holds, migrated in memory and checked, over the defaults. Throws ConfigError.
export function readConfig(file = paths.configFile): ReadConfig {
  const raw = parseConfigText(fs.readFileSync(file, "utf8"), file);
  const { config, from } = applyMigrations(raw, file);
  const warnings = checkConfig(config, file);
  const known = Object.fromEntries(Object.entries(config).filter(([k]) => k in KEYS));
  return { config: { ...defaults(), brokerSessions: "off", ...known } as Config, raw, from, warnings };
}

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

// Replaces the file with a single rename: readers see either the old or the new content.
export function writeFileAtomic(file: string, data: string): void {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// A file of ccrc's own that could not be read: why, and the path it was moved to (none when it stayed in place).
export interface Damaged {
  reason: string;
  movedTo?: string;
}

// Read errors that stay until someone changes the file or its access.
const LASTING_READ_ERRORS = new Set(["EACCES", "EPERM", "EISDIR"]);

// Reads a JSON file of ccrc's own; nothing when there is none. With setAside, one not JSON, not of the shape `valid`
// takes or unreadable for a lasting reason moves to <file>.damaged-<UTC time> so its owner starts without it; any other
// read error, which may pass, is thrown. The reason never quotes the file, which can hold secrets.
export function readOwnJson<T>(file: string, valid: (v: unknown) => v is T, setAside: boolean, now = new Date()): { value?: T; damaged?: Damaged } {
  let reason: string;
  try {
    const text = fs.readFileSync(file, "utf8");
    let v: unknown;
    try {
      v = JSON.parse(text);
    } catch {
      const { line, column } = lineColumn(text, jsonErrorAt(text));
      throw Error(`not valid JSON at line ${line}, column ${column}`);
    }
    if (valid(v)) return { value: v };
    reason = "not of the shape ccrc writes";
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return {};
    if (setAside && code !== undefined && !LASTING_READ_ERRORS.has(code)) throw e;
    reason = code ?? (e as Error).message;
  }
  if (!setAside) return { damaged: { reason } };
  const movedTo = `${file}.damaged-${now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}`;
  try {
    fs.renameSync(file, movedTo);
    return { damaged: { reason, movedTo } };
  } catch {
    return { damaged: { reason } };
  }
}

// The line logged for a file its owner started without; todo: what the user does about it.
export function damagedLine(file: string, d: Damaged, todo: string): string {
  return d.movedTo
    ? `ccrc: ${file} could not be read (${d.reason}); moved it to ${path.basename(d.movedTo)} and started without it: ${todo}`
    : `ccrc: ${file} could not be read (${d.reason}) nor moved aside; started without it: ${todo}`;
}

// The name of the newest copy of the file that was moved aside, if any.
export function setAsideCopy(file: string): string | undefined {
  const prefix = `${path.basename(file)}.damaged-`;
  try {
    return fs
      .readdirSync(path.dirname(file))
      .filter((n) => n.startsWith(prefix))
      .sort()
      .at(-1);
  } catch {
    return undefined;
  }
}

export function writeConfig(raw: Obj, file = paths.configFile): void {
  writeFileAtomic(file, JSON.stringify(raw, null, 2) + "\n");
}

// Sets one key of the config file, the others left as the file has them, checked as the broker reads it.
export function setConfigKey(key: string, value: unknown, file = paths.configFile): void {
  const raw = fs.existsSync(file) ? readConfig(file).raw : (newConfig() as unknown as Obj);
  const next = { ...raw, [key]: value };
  checkConfig(applyMigrations(next, file).config, file);
  writeConfig(next, file);
}

const CHANGE_TRIES = 5;

function textOf(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

// Changes one key of the config file from the value the file holds, the others left as they are, and returns the value
// written. The new file takes the old one's place only while the old one still reads as it did, else the file is read
// and changed again, so an edit made meanwhile on the machine stays. Throws ConfigError for a file that cannot be used.
export function changeConfigKey<T>(key: string, change: (current: unknown) => T, file = paths.configFile): T {
  for (let i = 0; i < CHANGE_TRIES; i++) {
    const before = textOf(file);
    const raw = before === undefined ? (newConfig() as unknown as Obj) : parseConfigText(before, file);
    const value = change(raw[key]);
    const next = { ...raw, [key]: value };
    checkConfig(applyMigrations(next, file).config, file);
    ensureDir(path.dirname(file));
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
    if (textOf(file) === before) {
      fs.renameSync(tmp, file);
      return value;
    }
    fs.rmSync(tmp, { force: true });
  }
  throw new ConfigError(`${file} kept changing while ccrc wrote it`);
}

// The config, made with the defaults of a new install when there is no file. Warnings go to stderr.
export function loadConfig(file = paths.configFile): Config {
  if (!fs.existsSync(file)) {
    const fresh = newConfig();
    writeConfig(fresh as unknown as Obj, file);
    return fresh;
  }
  const r = readConfig(file);
  for (const w of r.warnings) console.warn(`ccrc: ${w}`);
  return r.config;
}
