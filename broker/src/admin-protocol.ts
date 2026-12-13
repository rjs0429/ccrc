// Shapes of the Claude Code settings, audit log and health endpoints, shared by the broker and the web client.

import type { BrokerSessionsInfo } from "./protocol.ts";
import type { TermHostInfo } from "./term/protocol.ts";

export type SettingField =
  | { key: string; kind: "choice"; values: string[] }
  | { key: string; kind: "text"; pattern: RegExp }
  | { key: string; kind: "bool" | "rules" | "dirs" };

// Claude Code keeps the effort each model starts with as modelSettings.<model>.effortLevel, keyed by the canonical
// model name, as /effort saves it. The top-level effortLevel of the user settings reaches only the models older than
// per-model effort, and of those only the ones without their own.
export const MODEL_EFFORTS = ["low", "medium", "high", "xhigh"];
export const LEGACY_EFFORT = "effortLevel";
const LEGACY_EFFORT_MODELS = new Set([
  "claude-3-5-haiku",
  "claude-3-5-sonnet",
  "claude-3-7-sonnet",
  "claude-haiku-4-5",
  "claude-sonnet-4-0",
  "claude-sonnet-4-5",
  "claude-sonnet-4-6",
  "claude-sonnet-5",
  "claude-opus-4-0",
  "claude-opus-4-1",
  "claude-opus-4-5",
  "claude-opus-4-6",
  "claude-opus-4-7",
  "claude-opus-4-8",
  "claude-opus-5",
  "claude-fable-5",
  "claude-fable-5-1",
  "claude-mythos-5",
  "claude-mythos-5-1",
]);

// "default" is how Claude Code's pickers name having no model setting; as a value of the setting it is taken for a
// model name.
export const MODEL_DEFAULT = "default";

// Keys of Claude Code's user settings the web client may change; "a.b" is key b inside object a.
// Keys that run commands or widen what Claude Code may do unasked are left out on purpose.
export const CLAUDE_SETTING_FIELDS: SettingField[] = [
  { key: "model", kind: "text", pattern: /^(?!default$)[A-Za-z0-9][\w.:/@[\]-]{0,199}$/i },
  { key: "permissions.defaultMode", kind: "choice", values: ["default", "acceptEdits", "plan", "auto"] },
  { key: "permissions.allow", kind: "rules" },
  { key: "permissions.ask", kind: "rules" },
  { key: "permissions.deny", kind: "rules" },
  { key: "permissions.additionalDirectories", kind: "dirs" },
  { key: LEGACY_EFFORT, kind: "choice", values: MODEL_EFFORTS },
  { key: "alwaysThinkingEnabled", kind: "bool" },
  { key: "showThinkingSummaries", kind: "bool" },
  { key: "language", kind: "text", pattern: /^[\p{L}\p{M}][\p{L}\p{M} ()-]{0,39}$/u },
  { key: "theme", kind: "choice", values: ["auto", "dark", "light", "dark-daltonized", "light-daltonized", "dark-ansi", "light-ansi"] },
  { key: "autoCompactEnabled", kind: "bool" },
  { key: "includeGitInstructions", kind: "bool" },
  { key: "respectGitignore", kind: "bool" },
];

const MODEL_NAME = /^[a-z0-9][a-z0-9_-]{0,99}$/;
const EFFORT_KEY = /^modelSettings\.([^.]+)\.effortLevel$/;

export function isModelName(name: string): boolean {
  return MODEL_NAME.test(name) && !Object.hasOwn(Object.prototype, name);
}

export function takesLegacyEffort(model: string): boolean {
  return LEGACY_EFFORT_MODELS.has(model);
}

export function modelEffortKey(model: string): string {
  return `modelSettings.${model}.effortLevel`;
}

export function effortKeyModel(key: string): string | undefined {
  const m = EFFORT_KEY.exec(key);
  return m && isModelName(m[1]) ? m[1] : undefined;
}

export function settingField(key: string): SettingField | undefined {
  return CLAUDE_SETTING_FIELDS.find((f) => f.key === key) ?? (effortKeyModel(key) ? { key, kind: "choice", values: MODEL_EFFORTS } : undefined);
}

// Whether an undo or the first backup may write a value back: any value the key held, but a permission mode only as
// one of the screen's choices or none.
export function restorable(key: string, value: unknown): boolean {
  if (key !== "permissions.defaultMode" || value === undefined || value === null) return true;
  const f = settingField(key);
  return f?.kind === "choice" && typeof value === "string" && f.values.includes(value);
}

// The name Claude Code keys a model's settings by: no 1M suffix, no date.
export function canonicalModel(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/\[[12]m\]$/, "")
    .replace(/-\d{8}$/, "");
}

export const MAX_RULES = 500;
export const MAX_DIRS = 100;
const RULE = /^([A-Za-z][\w.*-]*)(?:\((.+)\))?$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

// A permission rule in the form Claude Code accepts: Tool or Tool(content); MCP rules take no content.
export function isPermissionRule(rule: string): boolean {
  if (rule.length > 1000 || rule !== rule.trim() || CONTROL_CHARS.test(rule)) return false;
  const m = RULE.exec(rule);
  if (!m) return false;
  if (m[1].startsWith("mcp__")) return m[2] === undefined;
  return m[1].includes("_") || /^[A-Z]/.test(m[1]);
}

// An absolute folder path without "." or ".." parts, doubled or trailing slashes.
export function isAbsoluteDir(dir: string): boolean {
  if (dir.length > 4096 || !dir.startsWith("/") || CONTROL_CHARS.test(dir)) return false;
  if (dir === "/") return true;
  return dir
    .slice(1)
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== "..");
}

// Why a key of the file is not offered here: it runs commands, it concerns security, or its
// current value is not one that can be picked here.
export type SettingNoteReason = "command" | "security" | "value";

export interface ClaudeSettingsView {
  path: string;
  exists: boolean;
  // Changes are refused unless they name the hash of the file they were made against.
  hash: string;
  // The file is not strict JSON (comments, for example) or not an object, so it is left alone.
  problem?: "not_json" | "not_object";
  values: Record<string, unknown>;
  // Everything else in the file, with environment variable values hidden.
  rest: Record<string, unknown>;
  notes: { key: string; reason: SettingNoteReason }[];
}

export interface AuditEntry {
  ts: string;
  event: string;
  device?: string;
  sessionId?: string;
  [detail: string]: unknown;
}

export interface AuditPage {
  // Newest first.
  entries: AuditEntry[];
  // Passed as `before` for the entries older than these; absent at the start of the log.
  next?: number;
}

// warn: passes, with something to know.
export interface DoctorCheck {
  name: string;
  ok: boolean;
  warn?: boolean;
  detail?: string;
}

export interface DoctorResult {
  ok: boolean;
  at: string;
  extensionVersion?: string;
  cliVersion?: string;
  brokerVersion?: string;
  // The Claude Code broker sessions ran with at the check, as "<version> <source>".
  brokerCli?: string;
  checks: DoctorCheck[];
}

export interface HealthInfo {
  brokerVersion?: string;
  extensionVersion?: string;
  cliVersion?: string;
  // VS Code's claudeCode.claudeProcessWrapper setting: whether it is in effect and points at this broker's wrapper.
  wrapper: { path?: string; on: boolean; thisBroker: boolean; unreadable?: boolean };
  // The Claude Code a broker session starting now runs: set in the config, bundled in VS Code's extension, the global
  // install or the Agent SDK's own.
  brokerCli?: { source: "config" | "vscode" | "global" | "sdk"; version?: string; path?: string };
  last?: DoctorResult;
  running: boolean;
  brokerSessions?: BrokerSessionsInfo;
  update?: UpdateInfo;
  // The terminals: on is the `terminal` setting, pty whether this platform's node-pty binary is installed; the host
  // while one runs, with how many terminals it holds.
  terminal?: { on: boolean; pty: boolean; host?: TermHostInfo & { count?: number } };
}

// ccrc's own version and the newest release the broker found. kind: an install made by install.sh or `ccrc update`,
// a git checkout, or a copy that is neither.
export interface UpdateInfo {
  version?: string;
  kind: "installed" | "git" | "plain";
  // Whether the broker looks for new versions (updateCheck).
  enabled: boolean;
  channel: "stable" | "rc";
  latest?: string;
  // latest is a later version than this one.
  available: boolean;
  // The release page of latest, when the source is on GitHub.
  url?: string;
  checkedAt?: string;
  // Why the last look failed.
  error?: string;
}

// Claude sends files to the phone from broker sessions only with this Claude Code or newer.
export const SEND_FILES_CLI = "2.1.300";

// The remote_ssh, devices and serve_tcp checks' details, which the phone shows in its own words.
export const REMOTE_SSH_DETAIL = 'Remote-SSH windows may get this wrapper path too: set "claudeCode.claudeProcessWrapper": "" in each remote\'s settings';
export const LOCAL_NAMED_DETAIL = 'allowedDevices or terminalDevices names "local", which is this machine: no tailnet machine is let in by that name';
export const SERVE_TCP_DETAIL = "tailscale serve passes TCP on to the broker (--tcp or --tls-terminated-tcp), so a tailnet device that sends a loopback Host gets in as this machine, past the device allowlist and the passkey: turn that off";
// The temp_sessions check's details, a reason following the two that warn.
export const TEMP_READY = "sandbox and folder try-out ready";
export const TEMP_NO_SANDBOX = "temporary sessions cannot start";
export const TEMP_NO_TRYOUT = "folders cannot be tried out";
