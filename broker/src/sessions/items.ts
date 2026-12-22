import type { ChartInfo, DisplayItem, Hunk, NoteCode, NoticeInfo, SubagentActivity, ToolImage, ToolResult, UserAttachment } from "../protocol.ts";
import { CHART_TOOL, workflowMeta } from "../tools.ts";
import { attachmentsOf, toolImageBlocks, toolImages } from "./attachments.ts";
import { CHART_DATA_MAX, chartOf } from "./chart.ts";
import { classify, uncheckedActions } from "./outcome.ts";
import { PLAN_LIMIT, approvedPlan, toolReply } from "./replies.ts";
import { contextDetail, usageReport } from "./reports.ts";
import { sentCut, sentFiles } from "./sent-files.ts";

const RESULT_LIMIT = 4000;
const INPUT_STRING_LIMIT = 2000;
const SUMMARY_LIMIT = 120;
const PATCH_LINES = 800;
const PATCH_LINE_LIMIT = 500;
const SUB_RECENT = 5;
const SUB_TEXT_LIMIT = 200;
// The calls whose end notices tell how a subagent or workflow ended; a background shell's notice tells nothing more.
const NOTICE_OWNERS = new Set(["Agent", "Task", "Workflow"]);
// A subagent's calls that reach the user, which show as items of their own: a file it sends, a notification.
const FOR_USER = new Set(["SendUserFile", "PushNotification"]);
const COMMAND_TEXT_LIMIT = 8000;
const COMMAND_NAME_LIMIT = 100;
const MESSAGE_LIMIT = 20000;
const NOTICE_SUMMARY_LIMIT = 1000;
const NOTICE_TEXT_LIMIT = 4000;
const NOTICE_DETAIL_LIMIT = 1000;
const MODEL_LIMIT = 100;
const SENDER_LIMIT = 60;
// The latest results a chart that names no data may be drawn from.
const CHART_SOURCES = 5;
const LEVELS = new Set<unknown>(["notice", "suggestion", "warning"]);
const ENDED = new Map<string, NonNullable<SubagentActivity["ended"]>["status"]>([
  ["completed", "completed"],
  ["failed", "failed"],
  ["killed", "stopped"],
  ["stopped", "stopped"],
]);

type Block = { type: string; [key: string]: unknown };
type UserItem = Extract<DisplayItem, { kind: "user" }>;
type ToolItem = Extract<DisplayItem, { kind: "tool" }>;
type CommandItem = Extract<DisplayItem, { kind: "command" }>;

// The subset of SDK and transcript messages that the conversation view uses.
export interface RawMessage {
  type: string;
  subtype?: string;
  uuid?: string;
  timestamp?: string;
  parent_tool_use_id?: string | null;
  // A message Claude Code wrote rather than the user: isSynthetic live, is_meta from the transcript reader.
  // origin: who it came from (human, peer, channel, task-notification, ...).
  isSynthetic?: boolean;
  is_meta?: boolean;
  origin?: unknown;
  message?: { content?: string | Block[]; model?: unknown };
  content?: string;
  is_error?: boolean;
  result?: string;
  errors?: string[];
  terminal_reason?: string;
  permission_denials?: unknown[];
  // A tool's structured output next to its tool_result: tool_use_result live, toolUseResult in a transcript.
  tool_use_result?: unknown;
  toolUseResult?: unknown;
  // task_progress and task_notification: the call that started the task and its tool count so far.
  tool_use_id?: string;
  usage?: { tool_uses?: unknown };
  // A local command's result: the command and its data beside the text (/usage, /context). A transcript
  // keeps them on a system/local_command row; history.ts gives them these names.
  local_command_run?: unknown;
  local_command_source?: unknown;
  usage_report?: unknown;
  context_usage?: unknown;
  // A turn a scheduled task or a /loop wakeup started: its command_lifecycle as it starts, and the echo with its prompt
  // that Claude Code writes only for VS Code's panel (history.ts gives a transcript's row the same form).
  command_uuid?: unknown;
  state?: unknown;
  wakeup_source?: unknown;
  wakeup_prompt?: { text?: unknown };
}

const ROUNDS = new Map<unknown, NoteCode>([
  ["schedule_wakeup", "scheduled"],
  ["loop_wakeup", "loop"],
]);

// Text blocks that carry editor or harness context rather than something the user typed.
const CONTEXT_TAGS =
  /^<(system-reminder|ide_opened_file|ide_selection|ide_diagnostics|local-command-caveat|task-notification|user-prompt-submit-hook|tick)(?:\s[^>]*)?>[\s\S]*<\/\1(?:\s[^>]*)?>$/;
const INTERRUPTED = /^\[Request interrupted by user[^\]]*\]$/;
// The mark Claude Code ends its error about actions auto mode could not check with.
const UNCHECKED_TAG = /\s*\[auto_mode_unchecked\]/g;
// A message Claude Code passes on from someone other than the user: maybe a line saying where it came from, the
// opening tag on a line of its own, the body, and the closing tag on a line of its own.
const SENT = /^(?:[^<\n][^\n]*\n)?<(agent-message|cross-session-message|channel)((?:[ \t][^>\n]*)?)>\n/;
const SENDERS: Record<string, "agent" | "session" | "channel"> = { "agent-message": "agent", "cross-session-message": "session", channel: "channel" };
// Claude Code hands a subagent's report back under this notice line, every report line indented by two spaces;
// notes of its own, indented the same way, may come before the notice.
const HANDBACK = "[Subagent hand-back]";
const SHELL_INPUT = /^<bash-input>([\s\S]*)<\/bash-input>$/;
const TRANSCRIPT_ID = /^[A-Za-z0-9_-]{1,128}$/;
// Claude Code keeps the id a message from another session came with when it is a UUID.
const MSG_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Claude Code ends a subagent's result text with a line naming its id.
const AGENT_ID = /^agentId: ([A-Za-z0-9_-]+)/gm;
const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

// Cuts between characters, never inside a surrogate pair.
function clipText(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  const high = text.charCodeAt(limit - 1);
  return { text: text.slice(0, high >= 0xd800 && high <= 0xdbff ? limit - 1 : limit), truncated: true };
}

function clipped(text: string, limit: number): string {
  const c = clipText(text, limit);
  return c.truncated ? `${c.text}…` : c.text;
}

const record = (v: unknown): Record<string, unknown> | undefined =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

// The blocks of a message's content; anything in it that is not an object is left out.
const blockList = (content: unknown): Block[] => (Array.isArray(content) ? content.filter((b): b is Block => record(b) !== undefined) : []);

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

function firstLine(text: string): string {
  const line = text.split("\n").find((l) => l.trim()) ?? "";
  return clipText(line.trim(), SUMMARY_LIMIT).text;
}

// Tool input with long strings shortened for display.
export function clipInput(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return clipped(value, INPUT_STRING_LIMIT);
  if (depth > 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => clipInput(v, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clipInput(v, depth + 1)]));
}

export const COMMAND_LIMIT = 64 * 1024;

// A request's input as the phone is sent it: each string goes whole up to COMMAND_LIMIT, as an approval runs or writes
// all of it, so what the phone approves is what it shows; cut says one is longer.
export function requestInput(input: Record<string, unknown>): { input: Record<string, unknown>; cut: boolean } {
  let cut = false;
  const shown = (value: unknown, depth: number): unknown => {
    if (typeof value === "string") {
      cut ||= value.length > COMMAND_LIMIT;
      return clipped(value, COMMAND_LIMIT);
    }
    if (depth > 6 || value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map((v) => shown(v, depth + 1));
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shown(v, depth + 1)]));
  };
  return { input: shown(input, 0) as Record<string, unknown>, cut };
}

// A plan is shown whole, so it gets more room than other input strings; a chart's rows are cut short as text.
function toolInput(name: string, input: unknown): unknown {
  const i = record(input);
  if (name === CHART_TOOL && Array.isArray(i?.data)) return clipInput({ ...i, data: JSON.stringify(i.data) });
  if (name !== "ExitPlanMode" || typeof i?.plan !== "string") return clipInput(input);
  return { ...(clipInput(i) as Record<string, unknown>), plan: clipped(i.plan, PLAN_LIMIT) };
}

function relative(file: string, cwd: string): string {
  return file.startsWith(cwd + "/") ? file.slice(cwd.length + 1) : file;
}

export function summarizeTool(name: string, input: unknown, cwd: string): string {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const s = (key: string) => (typeof i[key] === "string" ? (i[key] as string) : "");
  switch (name) {
    case "Bash":
      return firstLine(s("description") || s("command"));
    case "Read":
    case "Write":
    case "Edit":
    case "MultiEdit":
      return relative(s("file_path"), cwd);
    case "NotebookEdit":
      return relative(s("notebook_path"), cwd);
    case "Grep":
      return firstLine(s("pattern") + (s("path") ? ` · ${relative(s("path"), cwd)}` : ""));
    case "Glob":
      return firstLine(s("pattern"));
    case "WebFetch":
      return firstLine(s("url"));
    case "WebSearch":
      return firstLine(s("query"));
    case "Task":
    case "Agent":
      return firstLine(s("description") || s("subagent_type"));
    case "TodoWrite":
      return Array.isArray(i.todos) ? String(i.todos.length) : "";
    case "TaskCreate":
      return firstLine(s("subject"));
    case "TaskUpdate":
      return `#${s("taskId")} ${s("status")}`.trim();
    case "Workflow":
      return firstLine(workflowMeta(s("script"), "name") || s("name") || s("scriptPath"));
    case "SendUserFile":
      return Array.isArray(i.files) ? firstLine(i.files.filter((f) => typeof f === "string").map((f) => f.split("/").pop()).join(", ")) : "";
    case "PushNotification":
      return firstLine(s("message"));
    case CHART_TOOL:
      return firstLine(s("title"));
    case "AskUserQuestion": {
      const q = Array.isArray(i.questions) ? (i.questions[0] as { question?: unknown } | undefined)?.question : undefined;
      return typeof q === "string" ? firstLine(q) : "";
    }
    default: {
      const v = Object.values(i).find((x) => typeof x === "string");
      return typeof v === "string" ? firstLine(v) : "";
    }
  }
}

// A tool result's text, and the pictures in it that ccrc serves; any other picture stays a mark in the text.
function resultParts(content: unknown): { text: string; images: ToolImage[] } {
  if (typeof content === "string") return { text: content, images: [] };
  if (!Array.isArray(content)) return { text: content == null ? "" : JSON.stringify(content), images: [] };
  const served = toolImageBlocks(content);
  const text = blockList(content)
    .map((b) => (b.type === "text" ? String(b.text ?? "") : b.type === "image" && !served.includes(b) ? "[image]" : ""))
    .filter(Boolean)
    .join("\n");
  return { text, images: toolImages(served) };
}

function hunks(value: unknown): Hunk[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((v) => {
    const h = record(v);
    if (!h || !Array.isArray(h.lines)) return [];
    const n = (key: string) => (typeof h[key] === "number" ? (h[key] as number) : 0);
    const lines = h.lines.filter((l): l is string => typeof l === "string");
    return [{ oldStart: n("oldStart"), oldLines: n("oldLines"), newStart: n("newStart"), newLines: n("newLines"), lines }];
  });
}

function createdFile(content: string): Hunk {
  const lines = content.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return { oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines: lines.map((l) => `+${l}`) };
}

// Keeps the first PATCH_LINES lines of a change. Hunk headers keep their full counts.
function capPatch(all: Hunk[]): { patch: Hunk[]; patchCut?: number } {
  const patch: Hunk[] = [];
  let room = PATCH_LINES;
  let cut = 0;
  for (const h of all) {
    const lines = h.lines.slice(0, room);
    cut += h.lines.length - lines.length;
    room -= lines.length;
    if (lines.length || !h.lines.length) patch.push({ ...h, lines: lines.map((l) => clipped(l, PATCH_LINE_LIMIT)) });
  }
  return cut ? { patch, patchCut: cut } : { patch };
}

// A notebook cell's change, numbered within the cell: the lines both sides share at the start and the end around the
// ones removed and added.
function cellChange(before: string, after: string): Hunk {
  const a = before ? before.split("\n") : [];
  const b = after ? after.split("\n") : [];
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const lines = [
    ...a.slice(0, head).map((l) => ` ${l}`),
    ...a.slice(head, a.length - tail).map((l) => `-${l}`),
    ...b.slice(head, b.length - tail).map((l) => `+${l}`),
    ...a.slice(a.length - tail).map((l) => ` ${l}`),
  ];
  return { oldStart: a.length ? 1 : 0, oldLines: a.length, newStart: b.length ? 1 : 0, newLines: b.length, lines };
}

// The file a tool changed and how, from its structured output (Edit, Write, MultiEdit, NotebookEdit). Claude Code
// reports a newly written file without hunks, so its whole content becomes one added hunk; a notebook edit shows only
// when the output holds the cell's source from before it.
export function fileChange(output: unknown): Pick<ToolItem, "file" | "patch" | "patchCut"> {
  const r = record(output);
  if (r && typeof r.notebook_path === "string" && typeof r.new_source === "string" && !r.error) {
    const before = r.edit_mode === "insert" ? "" : typeof r.old_source === "string" ? r.old_source : undefined;
    const cell = before === undefined ? undefined : cellChange(before, r.edit_mode === "delete" ? "" : r.new_source);
    return cell?.lines.some((l) => l[0] !== " ") ? { file: r.notebook_path, ...capPatch([cell]) } : {};
  }
  if (!r || typeof r.filePath !== "string" || !Array.isArray(r.structuredPatch) || r.staged === true) return {};
  let all = hunks(r.structuredPatch);
  if (!all.length && r.type === "create" && typeof r.content === "string") all = [createdFile(r.content)];
  return all.length ? { file: r.filePath, ...capPatch(all) } : {};
}

// The ids an Agent call's subagent or a Workflow call's run keeps its transcripts under, from the call's output or,
// for a subagent, from its result text.
function transcriptIds(name: string, output: unknown, text: string): Pick<SubagentActivity, "agentId" | "runId"> | undefined {
  const o = record(output);
  const id = (v: unknown) => (typeof v === "string" && TRANSCRIPT_ID.test(v) ? v : undefined);
  if (name === "Agent" || name === "Task") {
    const agentId = id(o?.agentId) ?? id([...text.matchAll(AGENT_ID)].at(-1)?.[1]);
    return agentId ? { agentId } : undefined;
  }
  const runId = name === "Workflow" ? id(o?.runId) : undefined;
  return runId ? { runId } : undefined;
}

// The activity with the tool count Claude Code reports for a subagent, when that is more than was seen here.
function counted(sub: SubagentActivity | undefined, tools: unknown): SubagentActivity | undefined {
  const known = sub?.tools ?? 0;
  if (typeof tools !== "number" || tools <= known) return undefined;
  return { recent: [], ...sub, tools };
}

function commandNote(text: string): { code: NoteCode; text?: string } | undefined {
  if (INTERRUPTED.test(text)) return { code: "interrupted" };
  const name = text.match(/<command-name>([\s\S]*?)<\/command-name>/)?.[1];
  if (name !== undefined) {
    const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1] ?? "";
    return { code: "command", text: `${name.trim()} ${args.trim()}`.trim() };
  }
  return undefined;
}

// The text of a local command's output, without the tags Claude Code wraps it in.
function commandOutput(text: string): string | undefined {
  return /^<local-command-(stdout|stderr)>([\s\S]*)<\/local-command-\1>$/.exec(text.trim())?.[2].trim();
}

const unescaped = (text: string) => text.replace(/&(?:amp|lt|gt|quot|apos);/g, (e) => ENTITIES[e]);

// The text inside the first <name> tag, trimmed.
function tagText(text: string, name: string): string {
  return new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1].trim() ?? "";
}

function senderName(value: string | undefined): string | undefined {
  const name = value?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim();
  return name ? clipped(name, SENDER_LIMIT) : undefined;
}

// A subagent's report without Claude Code's notice and indent; its notes, if any, follow the report.
function handedBack(body: string): string {
  const lines = body.split("\n");
  const at = lines.findIndex((l) => l.startsWith(HANDBACK));
  if (at < 0) return body.trim();
  const unindent = (part: string[]) => part.map((l) => (l.startsWith("  ") ? l.slice(2) : l)).join("\n").trim();
  return [unindent(lines.slice(at + 1)), unindent(lines.slice(0, at))].filter(Boolean).join("\n\n");
}

type Sent = Pick<Extract<DisplayItem, { kind: "message" }>, "from" | "name" | "text" | "msgId">;

// Who sent a message Claude Code passed on, and its body. A sender is named as Claude Code names it, or by the
// start of its id when a long id is all there is.
function sentMessage(text: string, origin?: Record<string, unknown>): Sent | undefined {
  const open = SENT.exec(text);
  const close = open ? text.lastIndexOf(`\n</${open[1]}>`) : -1;
  if (!open || close < open[0].length - 1) return undefined;
  const from = SENDERS[open[1]];
  const attr = (key: string) => {
    const v = new RegExp(`[ \\t]${key}="([^"]*)"`).exec(open[2])?.[1];
    return v === undefined ? undefined : unescaped(v);
  };
  const named = typeof origin?.name === "string" ? origin.name : undefined;
  const id = attr("from");
  const name = senderName(from === "channel" ? attr("source") || named : named || attr("from-name") || (id && id.length > 12 ? id.slice(0, 8) : id));
  const body = text.slice(open[0].length, close);
  const msgId = from === "session" && typeof origin?.msg_id === "string" && MSG_ID.test(origin.msg_id) ? origin.msg_id : undefined;
  return { from, ...(name ? { name } : {}), text: clipped(from === "agent" ? handedBack(body) : body.trim(), MESSAGE_LIMIT), ...(msgId ? { msgId } : {}) };
}

// The output Claude Code records for a "!" command, stdout then stderr.
function shellOutput(text: string): string | undefined {
  if (!/^<bash-std(?:out|err)>/.test(text)) return undefined;
  const part = (name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1].replace(/^\n+|\s+$/g, "") ?? "";
  return clipped([part("bash-stdout"), part("bash-stderr")].filter(Boolean).join("\n").replace(ANSI, ""), COMMAND_TEXT_LIMIT);
}

// A text block Claude Code wrote on someone else's behalf: a task notice or a passed-on message.
function fromElsewhere(text: string): boolean {
  return text.startsWith("<task-notification>") || sentMessage(text) !== undefined;
}

// Whether a user text block is something the user typed, not context or a command and its output.
export function typedText(text: string): boolean {
  return !CONTEXT_TAGS.test(text) && !fromElsewhere(text) && commandOutput(text) === undefined && !commandNote(text);
}

// What the user typed and attached in a message's content, without the editor and harness context.
export function typedContent(content: unknown): { text: string; attachments: UserAttachment[] } {
  const blocks: unknown[] = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
  const texts: string[] = [];
  for (const v of blocks) {
    const b = record(v);
    if (b?.type !== "text") continue;
    const text = String(b.text ?? "").trim();
    if (text && !CONTEXT_TAGS.test(text) && !fromElsewhere(text)) texts.push(text);
  }
  return { text: texts.join("\n\n"), attachments: attachmentsOf(blocks as Record<string, unknown>[]) };
}

// The model a main-thread reply came from, as the API named it; none for a message Claude Code made itself.
export function answeringModel(m: RawMessage): string | undefined {
  const v = m.message?.model;
  return typeof v === "string" && v && v !== "<synthetic>" ? v.slice(0, MODEL_LIMIT) : undefined;
}

// A system message Claude Code shows in the conversation, as a notice; its fields come by their SDK names live and by
// the transcript's from a file. A line at level "info" shows only in Claude Code's transcript mode.
function noticeOf(m: RawMessage): NoticeInfo | undefined {
  const r = m as unknown as Record<string, unknown>;
  const field = (live: string, kept: string, limit: number) => {
    const v = (str(r[live]) ?? str(r[kept]))?.trim();
    return v ? clipped(v, limit) : undefined;
  };
  const text = clipped(str(m.content)?.trim() ?? "", NOTICE_TEXT_LIMIT);
  const model = field("original_model", "originalModel", MODEL_LIMIT);
  const category = field("api_refusal_category", "apiRefusalCategory", MODEL_LIMIT);
  const detail = field("api_refusal_explanation", "apiRefusalExplanation", NOTICE_DETAIL_LIMIT);
  const refusal = { ...(model ? { model } : {}), ...(category ? { category } : {}), ...(detail ? { detail } : {}) };
  if (m.subtype === "model_refusal_fallback") {
    const fallback = field("fallback_model", "fallbackModel", MODEL_LIMIT);
    return { notice: "fallback", text, ...refusal, ...(fallback ? { fallback } : {}), ...(r.scope === "local" ? { local: true } : {}) };
  }
  if (m.subtype === "model_refusal_no_fallback") return { notice: "refusal", text, ...refusal };
  if (m.subtype === "session_writes_lost") return unsavedOf(r);
  if (m.subtype !== "informational" || !text || r.level === "info") return undefined;
  return { notice: "line", text, level: LEVELS.has(r.level) ? (r.level as NonNullable<NoticeInfo["level"]>) : "notice" };
}

function unsavedOf(r: Record<string, unknown>): NoticeInfo | undefined {
  const lost = Array.isArray(r.lost) ? r.lost : [];
  const conversation = lost.includes("transcript");
  const settings = lost.includes("global_config");
  if (!conversation && !settings) return undefined;
  const quota = r.error_code === "EDQUOT";
  const what = conversation && settings ? "part of this conversation and its changes to ~/.claude.json" : conversation ? "part of this conversation" : "its changes to ~/.claude.json";
  const after = conversation ? " Opening this session again may miss part of the conversation." : "";
  const text = `Claude Code could not save ${what}: the disk ${quota ? "quota is used up" : "is full"}.${after}`;
  return { notice: "line", text, level: "warning", unsaved: { conversation, settings, quota } };
}

// A notice about a tool call replaces the one before it about the same call.
function noticeId(m: RawMessage): string | undefined {
  const r = m as unknown as Record<string, unknown>;
  const call = str(r.tool_use_id) ?? str(r.toolUseID);
  return call ? `notice:${call}` : m.uuid;
}

// Two model ids name the same model, with the [1m] window or a date the API may add or without.
const modelBase = (id: string) => id.replace(/\[1m\]$/i, "").replace(/-\d{8}$/, "");
const sameModel = (a: string, b: string): boolean => modelBase(a) === modelBase(b);

export interface ModelFacts {
  answered?: string;
  swapped?: { from: string; to: string };
}

// The model of the latest reply, and the safeguards' latest move of the session to another model while every reply since
// came from that model.
export function modelFacts(items: readonly DisplayItem[]): ModelFacts {
  let answered: string | undefined;
  let swapped: ModelFacts["swapped"];
  const since = new Set<string>();
  for (let i = items.length - 1; i >= 0 && !answered; i--) {
    const item = items[i];
    if (item.kind === "assistant" && item.model) answered = item.model;
  }
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === "assistant" && item.model) since.add(item.model);
    else if (item.kind === "notice" && item.notice === "fallback" && !item.local && item.model && item.fallback) {
      const to = item.fallback;
      if ([...since].every((m) => sameModel(m, to))) swapped = { from: item.model, to };
      break;
    }
  }
  return { ...(answered ? { answered } : {}), ...(swapped ? { swapped } : {}) };
}

function commandResult(id: string, ts: string | undefined, text: string, m: RawMessage): CommandItem {
  const run = record(m.local_command_run);
  const name = typeof run?.command === "string" ? run.command.slice(0, COMMAND_NAME_LIMIT) : "";
  const args = typeof run?.args === "string" ? clipped(run.args.trim(), SUMMARY_LIMIT) : "";
  const usage = usageReport(m.usage_report);
  const context = record(m.context_usage) ? contextDetail(m.context_usage) : undefined;
  return {
    kind: "command",
    id,
    ts,
    ...(name ? { name } : {}),
    ...(args ? { args } : {}),
    text: clipped(text.trim(), COMMAND_TEXT_LIMIT),
    ...(usage ? { usage } : {}),
    ...(context ? { context } : {}),
  };
}

// Turns SDK messages (live or from a transcript) into conversation items. Items keep stable ids
// (message uuid and block index, or tool_use id) so live updates and reloads line up.
export class ItemBuilder {
  items: DisplayItem[] = [];
  private pos = new Map<string, number>();
  // Tool calls made inside subagents, by id, mapped to the top-level call whose item shows them.
  private subCalls = new Map<string, string>();
  // The whole input of the charts still without a result, and the latest results their items show cut short.
  private charts = new Map<string, unknown>();
  private longResults = new Map<string, string>();
  private cwd: string;
  private noteCount = 0;
  private facts?: ModelFacts;

  constructor(cwd: string) {
    this.cwd = cwd;
  }

  private put(item: DisplayItem): DisplayItem {
    const at = this.pos.get(item.id);
    if (at === undefined) {
      this.pos.set(item.id, this.items.length);
      this.items.push(item);
    } else {
      this.items[at] = item;
    }
    if (item.kind === "assistant" || item.kind === "notice") this.facts = undefined;
    return item;
  }

  modelFacts(): ModelFacts {
    return (this.facts ??= modelFacts(this.items));
  }

  has(id: string): boolean {
    return this.pos.has(id);
  }

  // The id of the item before this one, null for the first, undefined when no item has the id.
  prevId(id: string): string | null | undefined {
    const at = this.pos.get(id);
    return at === undefined ? undefined : at > 0 ? this.items[at - 1].id : null;
  }

  // Paths in tool summaries are shown relative to this folder from now on.
  setCwd(cwd: string): void {
    this.cwd = cwd;
  }

  seed(items: DisplayItem[]): void {
    this.items = [...items];
    this.pos = new Map(this.items.map((item, i) => [item.id, i]));
    this.facts = undefined;
  }

  // Puts earlier items in front of the ones built so far; an item built here wins over the same id from before.
  merge(earlier: DisplayItem[]): void {
    const later = this.items;
    this.seed(earlier);
    for (const item of later) this.put(item);
  }

  // Leaves out the item and everything after it, as a rewind leaves the conversation; false when no item has the id.
  cut(id: string): boolean {
    const at = this.pos.get(id);
    if (at === undefined) return false;
    this.seed(this.items.slice(0, at));
    for (const [call, owner] of this.subCalls) if (!this.pos.has(owner)) this.subCalls.delete(call);
    return true;
  }

  note(code: NoteCode, text?: string, ts?: string, id?: string, attachments?: number): DisplayItem | undefined {
    const last = this.items.at(-1);
    if (code === "interrupted" && last?.kind === "note" && last.code === "interrupted") return undefined;
    return this.put({ kind: "note", id: id ?? `note-${++this.noteCount}`, ts, code, ...(text ? { text } : {}), ...(attachments ? { attachments } : {}) });
  }

  userText(id: string, text: string, ts?: string, attachments: UserAttachment[] = []): DisplayItem {
    return this.put({ kind: "user", id, ts, text, ...(attachments.length ? { attachments } : {}) });
  }

  // The plan a plan's permission request gives, on its call when that came without one; the updated item, if any.
  askedPlan(id: string, plan: unknown): DisplayItem | undefined {
    const call = this.tool(id);
    if (call?.name !== "ExitPlanMode" || typeof plan !== "string" || typeof record(call.input)?.plan === "string") return undefined;
    return this.put({ ...call, input: { ...record(call.input), plan: clipped(plan, PLAN_LIMIT) } });
  }

  add(m: RawMessage, fallbackTs?: string): DisplayItem[] {
    const ts = str(m.timestamp) ?? fallbackTs;
    if (m.parent_tool_use_id) return this.subagent(m, m.parent_tool_use_id, ts);
    switch (m.type) {
      case "user":
        return this.user(m, ts);
      case "assistant":
        return this.assistant(m, ts);
      case "system":
        return this.system(m, ts);
      case "result":
        return this.result(m, ts);
      case "command_lifecycle":
        return m.state === "started" ? this.round(m, str(m.command_uuid), undefined, ts) : [];
      default:
        return [];
    }
  }

  // A turn's start the user did not type, under the id of the command that started it; a later form with the prompt
  // takes its place.
  private round(m: RawMessage, id: string | undefined, prompt: string | undefined, ts?: string): DisplayItem[] {
    const code = ROUNDS.get(m.wakeup_source);
    if (!code || !id) return [];
    const was = this.items[this.pos.get(id) ?? -1];
    const text = prompt?.trim() ? clipped(prompt.trim(), NOTICE_TEXT_LIMIT) : was?.kind === "note" ? was.text : undefined;
    const item = this.note(code, text, was?.ts ?? ts, id);
    return item ? [item] : [];
  }

  private user(m: RawMessage, ts?: string): DisplayItem[] {
    if (m.wakeup_prompt) return this.round(m, m.uuid, str(m.wakeup_prompt.text), ts);
    const out: DisplayItem[] = [];
    const content = m.message?.content;
    const blocks: Block[] = typeof content === "string" ? [{ type: "text", text: content }] : blockList(content);
    const texts: string[] = [];
    const attachments = attachmentsOf(blocks);
    const results = blocks.filter((b) => b.type === "tool_result").length;
    const output = results === 1 ? (m.tool_use_result ?? m.toolUseResult) : undefined;
    blocks.forEach((b, i) => {
      if (b.type === "tool_result") out.push(this.toolResult(b, output));
      else if (b.type === "text") {
        const text = String(b.text ?? "").trim();
        // A block of a longer message is told apart by its place in it.
        const id = m.uuid ? (blocks.length === 1 ? m.uuid : `${m.uuid}:${i}`) : `user-${this.items.length}`;
        const shown = this.passedOn(text, id, ts, m.origin);
        if (shown) out.push(...shown);
        else if (text && !CONTEXT_TAGS.test(text)) texts.push(text);
      }
    });
    // Anything else Claude Code wrote itself is not shown.
    if (m.isSynthetic || m.is_meta || (!texts.length && !attachments.length)) return out;
    const text = texts.join("\n\n");
    const id = m.uuid ?? `user-${this.items.length}`;
    const printed = commandOutput(text);
    if (printed !== undefined) {
      if (printed) out.push(this.put(commandResult(id, ts, printed, m)));
      return out;
    }
    const special = commandNote(text);
    const own = this.lastOfPrompt(id, text, attachments.length);
    const item = special ? this.note(special.code, special.text, ts, id) : this.userText(id, own?.text ?? text, ts, own ? own.attachments : attachments);
    if (item) out.push(item);
    return out;
  }

  // Claude Code takes messages that waited together in as one prompt and echoes it under the last one's id with the text
  // and files of all. The last one keeps its own when the others stand right before it and hold all the rest.
  private lastOfPrompt(id: string, text: string, files: number): UserItem | undefined {
    const at = this.pos.get(id) ?? -1;
    const own = this.items[at];
    if (own?.kind !== "user") return undefined;
    let joined = own.text;
    let count = own.attachments?.length ?? 0;
    for (let i = at - 1; i >= 0 && joined.length <= text.length && count <= files; i--) {
      const before = this.items[i];
      if (before.kind !== "user") return undefined;
      joined = [before.text, joined].filter(Boolean).join("\n\n");
      count += before.attachments?.length ?? 0;
      if (joined === text && count === files) return own;
    }
    return undefined;
  }

  // The items that show a text block Claude Code wrote on someone else's behalf, none for a notice that tells
  // nothing; undefined for any other block.
  private passedOn(text: string, id: string, ts: string | undefined, origin: unknown): DisplayItem[] | undefined {
    const sender = record(origin);
    const typed = sender?.kind === "human";
    if (!typed && text.startsWith("<task-notification>")) return [this.taskEnded(text), this.taskNotice(text, id, ts)].filter((i) => i !== undefined);
    const sent = typed ? undefined : sentMessage(text, sender);
    if (sent) return [this.put({ kind: "message", id, ts, ...sent })];
    const command = SHELL_INPUT.exec(text)?.[1];
    if (command !== undefined) return [this.put({ kind: "shell", id, ts, command: clipped(command.trim(), COMMAND_TEXT_LIMIT) })];
    const printed = shellOutput(text);
    if (printed === undefined) return undefined;
    // The output follows its command, which shows it once it is in.
    const last = this.items.at(-1);
    return [this.put(last?.kind === "shell" && last.output === undefined ? { ...last, output: printed } : { kind: "shell", id, ts, command: "", output: printed })];
  }

  private assistant(m: RawMessage, ts?: string): DisplayItem[] {
    const out: DisplayItem[] = [];
    const blocks = blockList(m.message?.content);
    if (m.local_command_run || typeof m.local_command_source === "string" || m.usage_report || m.context_usage) {
      const text = blocks.map((b) => (b.type === "text" ? String(b.text ?? "") : "")).join("\n");
      // The transcript keeps the result under the same uuid, so a reload finds the same item.
      return [this.put(commandResult(m.uuid ?? `note-${++this.noteCount}`, ts, text, m))];
    }
    const model = answeringModel(m);
    blocks.forEach((b, i) => {
      const id = `${m.uuid}:${i}`;
      if (b.type === "text" && String(b.text ?? "").trim()) {
        out.push(this.put({ kind: "assistant", id, ts, text: String(b.text), ...(model ? { model } : {}) }));
      } else if (b.type === "thinking" && String(b.thinking ?? "").trim()) {
        out.push(this.put({ kind: "thinking", id, ts, text: String(b.thinking) }));
      } else if (b.type === "tool_use") {
        const toolId = String(b.id);
        const name = String(b.name);
        // What was learned from its result or subagent stays when the call is seen again, a plan it came without too.
        const prev = this.tool(toolId);
        const input = toolInput(name, b.input);
        const plan = record(prev?.input)?.plan;
        const kept = typeof plan === "string" && typeof record(input)?.plan !== "string" ? { ...record(input), plan } : input;
        if (name === CHART_TOOL && !prev?.result) this.charts.set(toolId, b.input);
        out.push(this.put({ ...prev, kind: "tool", id: toolId, ts, name, summary: summarizeTool(name, b.input, this.cwd), input: kept }));
      }
    });
    return out;
  }

  private tool(id: string): ToolItem | undefined {
    const at = this.pos.get(id);
    const item = at === undefined ? undefined : this.items[at];
    return item?.kind === "tool" ? item : undefined;
  }

  private toolResult(b: Block, output: unknown): DisplayItem {
    const id = String(b.tool_use_id);
    const { text: full, images } = resultParts(b.content);
    const text = clipText(full, RESULT_LIMIT);
    const result: ToolResult = { text: text.text, isError: b.is_error === true, truncated: text.truncated, ...(images.length ? { images } : {}) };
    const prev: ToolItem = this.tool(id) ?? { kind: "tool", id, name: "", summary: "", input: null };
    const reply = toolReply(prev.name, prev.input, full, result.isError, output);
    const ids = transcriptIds(prev.name, output, full);
    const known = { ...prev, result, ...(reply ? { reply } : {}), ...(ids ? { sub: { ...(prev.sub ?? { tools: 0, recent: [] }), ...ids } } : {}) };
    const asked = this.charts.get(id) ?? prev.input;
    this.charts.delete(id);
    if (result.isError) return this.put(known);
    if (result.truncated && full.length < CHART_DATA_MAX) this.keepLong(id, full);
    const chart = prev.name === CHART_TOOL ? this.chartIn(asked, full) : undefined;
    // A plan's call may come without the plan, which Claude Code then gives only in its permission request and result.
    const plan = prev.name === "ExitPlanMode" && typeof record(prev.input)?.plan !== "string" ? approvedPlan(full, output) : undefined;
    const sub = counted(known.sub, record(output)?.totalToolUseCount);
    const sent = prev.name === "SendUserFile" ? sentFiles(output) : undefined;
    const cut = sent ? sentCut(output) : 0;
    return this.put({
      ...known,
      ...(plan ? { input: { ...record(prev.input), plan: clipped(plan, PLAN_LIMIT) } } : {}),
      ...fileChange(output),
      ...(sub ? { sub } : {}),
      ...(sent ? { sent } : {}),
      ...(cut ? { sentCut: cut } : {}),
      ...(chart ? { chart } : {}),
    });
  }

  // A chart that cannot be read leaves its text; whatever a call holds, its conversation opens.
  private chartIn(input: unknown, result: string): ChartInfo | undefined {
    try {
      return chartOf(input, result, (call) => this.wholeResults(call));
    } catch {
      return undefined;
    }
  }

  private keepLong(id: string, text: string): void {
    this.longResults.delete(id);
    this.longResults.set(id, text);
    for (const old of [...this.longResults.keys()].slice(0, -CHART_SOURCES)) this.longResults.delete(old);
  }

  // The whole result of the call, or the latest ones, as far as they are still here.
  private wholeResults(call?: string): string[] {
    const found: string[] = [];
    for (let i = call === undefined ? this.items.length - 1 : (this.pos.get(call) ?? -1); i >= 0 && found.length < CHART_SOURCES; i--) {
      const item = this.items[i];
      const result = item.kind === "tool" && item.name !== CHART_TOOL && !item.result?.isError ? item.result : undefined;
      const text = result?.truncated ? this.longResults.get(item.id) : result?.text;
      if (text) found.push(text);
      if (call !== undefined) break;
    }
    return found;
  }

  // Folds a subagent's messages into the call that started it: how many tools it used, the last few,
  // and its latest text. Calls of subagents it starts in turn count toward the same item. A file or notification a
  // subagent sends is for the user, so its call also shows as an item of its own, with its result.
  private subagent(m: RawMessage, parentId: string, ts?: string): DisplayItem[] {
    const owner = this.tool(this.subCalls.get(parentId) ?? parentId);
    if (owner && m.type === "user") return this.subagentResults(m);
    if (!owner || m.type !== "assistant") return [];
    let sub: SubagentActivity = owner.sub ?? { tools: 0, recent: [] };
    let changed = false;
    const sent: DisplayItem[] = [];
    for (const b of blockList(m.message?.content)) {
      if (b.type === "tool_use") {
        const id = String(b.id);
        if (this.subCalls.has(id)) continue;
        this.subCalls.set(id, owner.id);
        const name = String(b.name);
        const summary = summarizeTool(name, b.input, this.cwd);
        const recent = [...sub.recent, { name, summary }].slice(-SUB_RECENT);
        sub = { ...sub, tools: sub.tools + 1, recent };
        changed = true;
        if (FOR_USER.has(name)) sent.push(this.put({ kind: "tool", id, ts, name, summary, input: toolInput(name, b.input), by: owner.id }));
      } else if (b.type === "text" && String(b.text ?? "").trim()) {
        sub = { ...sub, text: clipped(String(b.text).trim(), SUB_TEXT_LIMIT) };
        changed = true;
      }
    }
    return [...(changed ? [this.put({ ...owner, sub })] : []), ...sent];
  }

  // The results of the calls a subagent made that show as items of their own.
  private subagentResults(m: RawMessage): DisplayItem[] {
    const blocks = blockList(m.message?.content).filter((b) => b.type === "tool_result");
    const output = blocks.length === 1 ? (m.tool_use_result ?? m.toolUseResult) : undefined;
    return blocks.filter((b) => this.tool(String(b.tool_use_id))?.by).map((b) => this.toolResult(b, output));
  }

  private system(m: RawMessage, ts?: string): DisplayItem[] {
    let item: DisplayItem | undefined;
    const content = str(m.content) ?? "";
    const output = m.subtype === "local_command_output" || m.subtype === "local_command" ? (commandOutput(content) ?? content.trim()) : undefined;
    const notice = noticeOf(m);
    if (m.subtype === "compact_boundary") item = this.note("compacted", undefined, ts, m.uuid);
    else if (output) item = this.put(commandResult(m.uuid ?? `note-${++this.noteCount}`, ts, output, m));
    else if ((m.subtype === "task_progress" || m.subtype === "task_notification") && m.tool_use_id) item = this.taskTools(m.tool_use_id, m.usage?.tool_uses);
    else if (notice) item = this.put({ kind: "notice", id: noticeId(m) ?? `note-${++this.noteCount}`, ts, ...notice });
    return item ? [item] : [];
  }

  // A subagent that runs in the background reports its progress through task events.
  private taskTools(toolUseId: string, tools: unknown): DisplayItem | undefined {
    const owner = this.tool(toolUseId);
    const sub = owner && counted(owner.sub, tools);
    return owner && sub ? this.put({ ...owner, sub }) : undefined;
  }

  // A transcript keeps no task events; a background subagent's or workflow's end shows there only in the notice
  // Claude Code gives the model, with its status, usage and answer.
  private taskEnded(text: string): DisplayItem | undefined {
    const tag = (name: string) => tagText(text, name);
    const count = (name: string) => (/^\d+$/.test(tag(name)) ? Number(tag(name)) : undefined);
    const owner = this.tool(tag("tool-use-id"));
    const status = ENDED.get(tag("status"));
    const tools = count("tool_uses");
    if (!owner || !NOTICE_OWNERS.has(owner.name) || (tools === undefined && !status)) return undefined;
    const prev = owner.sub ?? { tools: 0, recent: [] };
    const answer = tag("result");
    const tokens = count("subagent_tokens") ?? count("total_tokens");
    const ms = count("duration_ms");
    const agents = count("agent_count");
    const agentsFailed = count("agents_error");
    const ended = status && {
      status,
      ...(tokens !== undefined ? { tokens } : {}),
      ...(ms !== undefined ? { ms } : {}),
      ...(agents !== undefined ? { agents } : {}),
      ...(agentsFailed !== undefined ? { agentsFailed } : {}),
    };
    const sub = {
      ...prev,
      tools: Math.max(prev.tools, tools ?? 0),
      ...(!prev.text && answer ? { text: clipped(answer, SUB_TEXT_LIMIT) } : {}),
      ...(ended ? { ended } : {}),
    };
    return JSON.stringify(sub) === JSON.stringify(owner.sub) ? undefined : this.put({ ...owner, sub });
  }

  // A task notice as one line: how the task ended, its summary, and the result or event it carried.
  private taskNotice(text: string, id: string, ts?: string): DisplayItem | undefined {
    const status = ENDED.get(tagText(text, "status"));
    const summary = clipped(unescaped(tagText(text, "summary")), NOTICE_SUMMARY_LIMIT);
    if (!summary && !status) return undefined;
    const detail = unescaped(tagText(text, "result") || tagText(text, "event") || tagText(text, "note"));
    return this.put({ kind: "task", id, ts, ...(status ? { status } : {}), summary, ...(detail ? { text: clipped(detail, COMMAND_TEXT_LIMIT) } : {}) });
  }

  // A CLI that names why the turn ended tells a stop the user made from a failure; for an older one an
  // error_during_execution result is a stop. A turn auto mode refused unchecked actions in shows its errors, as its
  // result is Claude's answer.
  private result(m: RawMessage, ts?: string): DisplayItem[] {
    if (!m.is_error) return [];
    const stopped = typeof m.terminal_reason === "string" ? classify({ ...m }, {}).outcome === "interrupted" : m.subtype === "error_during_execution";
    const errors = Array.isArray(m.errors) ? m.errors.filter((e) => typeof e === "string").join("\n") : "";
    const text = uncheckedActions({ ...m }) ? errors.replace(UNCHECKED_TAG, "").trim() || str(m.subtype) : str(m.result) || errors || str(m.subtype);
    const item = stopped ? this.note("interrupted", undefined, ts) : this.note("error", text, ts);
    return item ? [item] : [];
  }
}
