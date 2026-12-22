import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import {
  query,
  type CanUseTool,
  type HookCallback,
  type McpServerConfig,
  type ModelInfo,
  type OnElicitation,
  type OnUserDialog,
  type PermissionResult,
  type PermissionUpdate,
  type Query,
  type SDKUserMessage,
  type Settings,
} from "@anthropic-ai/claude-agent-sdk";
import { claudeSettingsFile } from "../claude-settings.ts";
import { BROKER_DIALOGS, dialogInfo, type DialogResult } from "../dialogs.ts";
import { elicitInfo } from "../elicit.ts";
import type { ClaudeNotice } from "../push/rules.ts";
import { allowedOAuthCallback, pushHookAnswer } from "../wrapper/relay.ts";
import type {
  ContextDetail,
  DisplayItem,
  UsageCauses,
  UsageInfo,
  EffortName,
  LiveState,
  StartSettings,
  TempMark,
  McpAuthStart,
  McpServerInfo,
  PermissionModeName,
  RewindResult,
  SideTurn,
  TaskOutput,
  WorktreeChoice,
} from "../protocol.ts";
import { worktreeOf } from "../worktree-names.ts";
import {
  CAUSES_MS,
  CONTEXT_MS,
  DIFF_MS,
  ELICIT_MS,
  MCP_CHANGE_MS,
  READ_MS,
  SessionCore,
  THINKING_TOKENS,
  mcpAuthStart,
  mcpServers,
  rewindResult,
  shellOutput,
  sideHistory,
  type ContentBlock,
  type Decision,
  type ElicitAnswer,
} from "./core.ts";
import type { ContextWindow } from "./context-gauge.ts";
import { sessionEnv } from "./entrypoint.ts";
import { fileContents, type FileContents } from "./file-read.ts";
import type { RawMessage } from "./items.ts";
import type { TurnEnd } from "./outcome.ts";
import { contextDetail, usageAnswer, usageCauses } from "./reports.ts";
import { startSettingsOf } from "./start-store.ts";

const CLOSE_WAIT_MS = 10_000;
const REQUEST_MS = 15_000;
const LATER_WAIT_MS = 20_000;
// A process started for one question still has to start up and sign in.
const PROBE_MS = 45_000;
const SCHEDULERS = new Set<unknown>(["CronCreate", "CronDelete", "ScheduleWakeup"]);
// How long a job counts from the last word of it. Claude Code keeps a wakeup's delay within these bounds, rounded up to the
// minute.
const CRON_MS = 7 * 24 * 60 * 60_000;
const WAKEUP_MIN_S = 60;
const WAKEUP_MAX_S = 3600;
const WAKEUP_SLACK_MS = 60_000;
const STDERR_LINES = 20;
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

const setOnly = (env: Record<string, string | undefined>): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined));

const inside = (dir: string, top: string) => dir === top || dir.startsWith(`${top}/`);

type Requester = { request(r: Record<string, unknown>, opts?: { signal?: AbortSignal }): Promise<{ response?: Record<string, unknown> }> };

// Claude Code's answer, or an error once `ms` pass without one.
function timed<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Error("Claude Code did not answer")), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

export interface StartOptions {
  resume?: boolean;
  model?: string;
  mode?: PermissionModeName;
  effort?: EffortName;
  claudePath?: string;
  // Starts with Ultracode asked for, as a flag setting, so the first message waits for nothing.
  ultracode?: boolean;
  // Starts with Fast mode asked for, or with Thinking off.
  fast?: boolean;
  thinking?: boolean;
  // Applied once Claude Code has started, the way a running session changes them.
  later?: { effort?: EffortName; ultracode?: boolean };
  // Starts in a worktree Claude Code makes, or opens again, by this name.
  worktree?: WorktreeChoice;
  // Starts as a copy of session `from`, up to and with row `at`; Claude Code writes the copy once its first input comes.
  fork?: { from: string; at?: string };
  // Laid over the session's environment, for its sign-in; an undefined value leaves the variable out.
  env?: Record<string, string | undefined>;
  // A temporary session (temp-session.ts): the flag settings it runs by instead of the user's settings files, the MCP
  // servers it gets and no others, the other folders it may write, the command line it starts through, and why a
  // request its rules refuse is denied without asking.
  isolated?: {
    settings: Settings;
    mcpServers: Record<string, McpServerConfig>;
    dirs: string[];
    wrap?: (command: string, args: string[]) => { command: string; args: string[] };
    refuse?: (toolName: string, input: Record<string, unknown>) => string | undefined;
  };
  // Asks Claude Code to guess the next message after each turn.
  suggestions?: boolean;
}

class InputQueue {
  private queue: SDKUserMessage[] = [];
  private wake?: () => void;
  private closed = false;
  private given = 0;
  // Nothing goes out before this settles.
  held: Promise<void> = Promise.resolve();

  push(m: SDKUserMessage): void {
    this.queue.push(m);
    this.wake?.();
  }

  // Takes back a message not yet given to Claude Code.
  remove(uuid: string): boolean {
    const i = this.queue.findIndex((m) => m.uuid === uuid);
    if (i < 0) return false;
    this.queue.splice(i, 1);
    return true;
  }

  // Nothing has gone to Claude Code yet and nothing waits to.
  get untouched(): boolean {
    return !this.given && !this.queue.length;
  }

  close(): void {
    this.closed = true;
    this.wake?.();
  }

  async *messages(): AsyncGenerator<SDKUserMessage> {
    await this.held;
    for (;;) {
      while (this.queue.length) {
        this.given++;
        yield this.queue.shift()!;
      }
      if (this.closed) return;
      await new Promise<void>((resolve) => (this.wake = resolve));
      this.wake = undefined;
    }
  }
}

// One Claude Code process run by the broker through the Agent SDK.
export class BrokerSession extends SessionCore {
  readonly kind = "owned";
  readonly host = "ccrc";

  private input = new InputQueue();
  private q?: Query;
  private child?: ChildProcess;
  private done: Promise<void> = Promise.resolve();
  private modelsRequested = false;
  private resolvers = new Map<string, (result: PermissionResult) => void>();
  private refuse?: (toolName: string, input: Record<string, unknown>) => string | undefined;
  private elicits = new Map<string, (result: ElicitAnswer) => void>();
  private dialogs = new Map<string, (result: DialogResult) => void>();
  elicitMs = ELICIT_MS;
  // The Claude Code the process runs, while it runs.
  claudePath?: string;
  // What Claude Code last wrote to stderr, where it says why it could not start.
  private stderrLines: string[] = [];
  private stderrPart = "";
  // Asked to start in a worktree, whose folder a WorktreeCreate hook may choose; the worktree a hook made, and the
  // folder the session worked in before it went into a worktree.
  private worktreeStart = false;
  private hooked?: string;
  private before?: string;
  // Decides a PushNotification call (tool use id, message); without it Claude's call reads as Claude Code answered it.
  pushNotice?: (toolUseId: string, message: string) => ClaudeNotice | undefined;
  // While parking, a call of the main conversation does not start here but waits in its PreToolUse hook (parkHook).
  parking = false;
  private holds = new Map<string, () => void>();
  // The main conversation's calls of this turn whose PreToolUse hook was asked.
  private hookAsked = new Set<string>();

  // What it was started with or has been set to here, and the permission mode its first turn reported, "" for none.
  private chosen: StartSettings = {};
  private firstMode?: string;

  // The calls that schedule under way, by tool use id, and the jobs they made, by the id Claude Code deletes one by:
  // until when each counts and, for one that runs once, when it is due.
  private scheduling = new Map<string, { name: string; input: Record<string, unknown> }>();
  private jobs = new Map<string, { until: number; due?: number; wakeup?: boolean }>();

  // A temporary session's mark, as its live state shows it.
  tempMark?: () => TempMark | undefined;

  constructor(id: string, cwd: string, history: DisplayItem[] = [], title?: string) {
    super(id, cwd, history, title);
    this.decidesHeld = true;
  }

  state(): LiveState {
    const temp = this.tempMark?.();
    return temp ? { ...super.state(), temp } : super.state();
  }

  // Whether its Claude Code process has ended, or never started.
  get exited(): boolean {
    return !this.child || this.child.exitCode !== null || this.child.signalCode !== null;
  }

  // What it goes on with once it has ended: the permission mode it last ran in, unless that is the one Claude Code started
  // it in unasked, with Effort, Thinking off and an Ultracode that was on as chosen here. All it was to start with when no
  // turn ran.
  goesOnWith(): StartSettings {
    const { model, fast, ultracode, ...kept } = this.chosen;
    const unused = this.firstMode === undefined;
    const mode = this.chosen.mode || (!unused && this.permissionMode !== this.firstMode) ? this.permissionMode : undefined;
    return startSettingsOf({ ...kept, ...(unused ? { model, fast, ultracode } : { ultracode: ultracode && this.ultracode !== false }), mode }) ?? {};
  }

  start(opts: StartOptions): void {
    this.chosen = startSettingsOf({ ...opts, ...opts.later }) ?? {};
    this.permissionMode = opts.mode;
    this.effort = opts.effort;
    this.claudePath = opts.claudePath;
    this.worktreeStart = Boolean(opts.worktree);
    if (opts.fast) this.fastWanted = true;
    if (opts.thinking === false) this.thinking = false;
    const flags = {
      ...(opts.ultracode ? { ultracode: true } : {}),
      ...(opts.fast ? { fastMode: true } : {}),
      ...(opts.worktree ? { worktree: { baseRef: opts.worktree.base } } : {}),
    };
    // The first message waits for the settings applied after start, so its turn already runs with them.
    let ready = () => {};
    const own = opts.isolated;
    this.refuse = own?.refuse;
    if (opts.later) this.input.held = timed(new Promise<void>((r) => (ready = r)), LATER_WAIT_MS).catch(() => {});
    this.q = query({
      prompt: this.input.messages(),
      options: {
        cwd: this.cwd,
        ...(opts.fork
          ? { resume: opts.fork.from, forkSession: true, sessionId: this.id, ...(opts.fork.at ? { resumeSessionAt: opts.fork.at } : {}) }
          : opts.resume
            ? { resume: this.id }
            : { sessionId: this.id }),
        pathToClaudeCodeExecutable: opts.claudePath,
        permissionMode: opts.mode,
        model: opts.model,
        effort: opts.effort,
        ...(Object.keys(flags).length || own ? { settings: { ...own?.settings, ...flags } } : {}),
        ...(opts.thinking === false ? { thinking: { type: "disabled" as const } } : {}),
        settingSources: own ? ["user"] : ["user", "project", "local"],
        ...(own
          ? { strictMcpConfig: true, mcpServers: own.mcpServers, ...(Object.keys(own.mcpServers).length ? { mcpServersDelivery: "initialize" as const } : {}), additionalDirectories: own.dirs }
          : {}),
        systemPrompt: { type: "preset", preset: "claude_code" },
        includePartialMessages: true,
        forwardSubagentText: true,
        ...(opts.suggestions ? { promptSuggestions: true } : {}),
        // The stop button ends only the turn; background agents and workflows are stopped one by one.
        perTaskStopAffordance: true,
        allowDangerouslySkipPermissions: false,
        enableFileCheckpointing: true,
        extraArgs: { "replay-user-messages": null, ...(opts.worktree ? { worktree: opts.worktree.name } : {}) },
        env: setOnly({ ...sessionEnv(), ...opts.env }),
        canUseTool: this.canUseTool,
        onElicitation: this.onElicitation,
        onUserDialog: this.onUserDialog,
        supportedDialogKinds: BROKER_DIALOGS,
        hooks: { PreToolUse: [{ hooks: [this.parkHook] }], PostToolUse: [{ matcher: "PushNotification", hooks: [this.pushHook] }], Stop: [{ hooks: [this.jobsHook] }] },
        spawnClaudeCodeProcess: (o) => {
          const run = own?.wrap ? own.wrap(o.command, o.args) : { command: o.command, args: o.args };
          const child = spawn(run.command, run.args, { cwd: own?.wrap ? "/" : o.cwd, env: o.env, signal: o.signal, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
          child.stderr!.setEncoding("utf8");
          child.stderr!.on("data", (data: string) => this.noteStderr(data));
          this.child = child;
          return child;
        },
      },
    });
    this.done = this.consume(this.q);
    this.q
      .initializationResult()
      .then(async (r) => {
        this.adoptCommands(r.commands);
        this.adoptStyles(r.output_style, r.available_output_styles);
        this.adoptFast(r.fast_mode_state, r.fast_mode_disabled_reason, true);
        // The phone answers held messages from other sessions, so Claude Code shows their words and keeps them until answered.
        void this.request({ subtype: "set_peer_delivery", shows_held_messages: true }).catch(() => {});
        if (opts.later) await this.applyLater(opts.later).catch(() => {});
        ready();
        if (opts.ultracode || opts.later?.ultracode) await this.confirmUltracode();
        else this.refreshApplied();
        this.refreshContext();
      })
      .catch(() => ready());
  }

  // Resolves once Claude Code has started, or fails with the last line it wrote to stderr.
  async started(ms: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    let late = false;
    const wait = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        late = true;
        reject(Error("late"));
      }, ms);
    });
    try {
      await Promise.race([this.query().initializationResult(), wait]);
    } catch (e) {
      const said = this.stderrLines.at(-1) ?? (this.stderrPart.trim() || undefined);
      if (late) throw Error(`Claude Code did not start in ${Math.round(ms / 1000)}s${said ? `: ${said}` : ""}`);
      throw said ? Error(`Claude Code could not start: ${said}`) : e;
    } finally {
      clearTimeout(timer);
    }
  }

  private noteStderr(data: string): void {
    const lines = (this.stderrPart + data).replace(ANSI, "").split("\n");
    this.stderrPart = lines.pop() ?? "";
    this.stderrLines.push(...lines.map((l) => l.trim()).filter(Boolean));
    this.stderrLines.splice(0, this.stderrLines.length - STDERR_LINES);
  }

  // The init line's cwd is the shell's, which a cd in Bash moves. The session works from the folder Claude Code works
  // from; without that in the line, it follows the shell only into a worktree, to the worktree's top, and out of one
  // back to where it was.
  protected initCwd(cwd: string, original?: string): void {
    if (original) return this.moveTo(original);
    if (this.worktreeStart && !worktreeOf(cwd) && cwd !== this.cwd) this.hooked = cwd;
    this.worktreeStart = false;
    const at = (dir: string) => worktreeOf(dir)?.path ?? (this.hooked && inside(dir, this.hooked) ? this.hooked : undefined);
    const next = at(cwd);
    const now = at(this.cwd);
    if (next === now) return;
    if (next) {
      if (!now) this.before = this.cwd;
      return this.moveTo(next);
    }
    const home = this.before ?? worktreeOf(this.cwd)?.root;
    if (home && !inside(cwd, home) && !inside(home, cwd)) return;
    this.moveTo(this.before ?? cwd);
    this.before = this.hooked = undefined;
  }

  // Claude Code takes Ultracode only with a model that offers it and workflows on; the conversation says so when it did not.
  private async confirmUltracode(): Promise<void> {
    this.adoptSettings(await this.readApplied().catch(() => ({})));
    if (this.ultracodeAvailable === undefined || this.ultracode === true || this.closed) return;
    const item = this.builder.note("ultracode", undefined, new Date().toISOString());
    if (item) this.emit("item", item);
  }

  // Sends a local command ("/rename x") and resolves once Claude Code has run it.
  async command(text: string, ms: number): Promise<void> {
    let off = () => {};
    try {
      await timed(
        new Promise<void>((resolve, reject) => {
          const ended = (end: TurnEnd) => (end.outcome === "local" ? resolve() : reject(Error(`Claude Code did not run ${text.split(" ")[0]}`)));
          const closed = () => reject(Error("session closed"));
          this.on("turn_end", ended);
          this.on("closed", closed);
          off = () => {
            this.off("turn_end", ended);
            this.off("closed", closed);
          };
          this.send(text);
        }),
        ms,
      );
    } finally {
      off();
    }
  }

  // Ultracode goes on only where the model offers it.
  private async applyLater({ effort, ultracode }: NonNullable<StartOptions["later"]>): Promise<void> {
    if (ultracode) this.adoptSettings(await this.readApplied().catch(() => ({})));
    const on = ultracode === true && this.ultracodeAvailable !== false;
    if (!effort && !on) return;
    await this.query().applyFlagSettings({ ...(effort ? { effortLevel: effort } : {}), ...(on ? { ultracode: true } : {}) });
    if (effort) this.effort = effort;
    this.touch();
  }

  send(text: string, blocks: ContentBlock[] = []): void {
    this.ensureOpen();
    const uuid = randomUUID();
    const message: SDKUserMessage = {
      type: "user",
      message: { role: "user", content: [...blocks, ...(text ? [{ type: "text", text }] : [])] as unknown as SDKUserMessage["message"]["content"] },
      parent_tool_use_id: null,
      session_id: this.id,
      uuid,
      origin: { kind: "human" },
    };
    this.queueSent(uuid, text, blocks);
    this.input.push(message);
    this.busy = true;
    this.touch();
  }

  // An input request or a dialog belongs to the turn, so it ends with it.
  async interrupt(): Promise<void> {
    await this.query().interrupt();
    this.endRetry();
    for (const id of [...this.elicits.keys()]) this.endElicitation(id);
    for (const id of [...this.dialogs.keys()]) this.endDialog(id);
  }

  async setModel(model: string): Promise<void> {
    await this.query().setModel(model);
    this.model = this.chosen.model = model;
    this.modelPicked = true;
    this.touch();
    this.refreshApplied();
  }

  async setEffort(effort: EffortName): Promise<void> {
    await this.query().applyFlagSettings(this.effortSettings(effort));
    this.effort = this.chosen.effort = effort;
    this.touch();
    this.refreshApplied();
  }

  async setUltracode(on: boolean): Promise<void> {
    this.checkUltracode(on);
    await this.query().applyFlagSettings({ ultracode: on ? true : null });
    this.chosen.ultracode = on;
    this.touch();
    this.refreshApplied();
  }

  protected async applyFast(on: boolean): Promise<void> {
    await timed(this.query().applyFlagSettings({ fastMode: on }), REQUEST_MS);
    this.chosen.fast = on;
  }

  protected async applyThinking(on: boolean): Promise<void> {
    await timed(this.query().setMaxThinkingTokens(on ? THINKING_TOKENS : 0), REQUEST_MS);
    this.chosen.thinking = on;
  }

  // As VS Code does: Claude Code keeps Fast mode on and tells again on every turn.
  protected creditsOut(): void {
    this.setFast(false).catch(() => {});
  }

  async contextDetail(summary = false): Promise<ContextDetail> {
    return this.counted(contextDetail(await timed(this.query().getContextUsage({ detail: summary ? "summary" : "full" }), CONTEXT_MS)));
  }

  async usage(): Promise<UsageInfo> {
    return usageAnswer((await this.request({ subtype: "get_usage", skip_behaviors: true })).response);
  }

  async usageCauses(): Promise<UsageCauses> {
    return usageCauses((await this.request({ subtype: "get_usage" }, CAUSES_MS)).response);
  }

  async mcpStatus(): Promise<McpServerInfo[]> {
    return mcpServers(await timed(this.query().mcpServerStatus(), REQUEST_MS));
  }

  async mcpToggle(server: string, enabled: boolean): Promise<McpServerInfo[]> {
    const name = await this.knownServer(server);
    await timed(this.query().toggleMcpServer(name, enabled === true), MCP_CHANGE_MS);
    return this.mcpStatus();
  }

  async mcpReconnect(server: string): Promise<McpServerInfo[]> {
    const name = await this.knownServer(server);
    await timed(this.query().reconnectMcpServer(name), MCP_CHANGE_MS);
    return this.mcpStatus();
  }

  async mcpAuthenticate(server: string): Promise<McpAuthStart> {
    const serverName = await this.knownServer(server);
    const q = this.query() as unknown as Requester;
    return mcpAuthStart((await timed(q.request({ subtype: "mcp_authenticate", serverName }), MCP_CHANGE_MS)).response);
  }

  async mcpOAuthCallback(server: string, url: string): Promise<McpServerInfo[]> {
    if (!allowedOAuthCallback(url)) throw Error("invalid callback URL");
    const serverName = await this.knownServer(server);
    const q = this.query() as unknown as Requester;
    await timed(q.request({ subtype: "mcp_oauth_callback_url", serverName, callbackUrl: url }), MCP_CHANGE_MS);
    await timed(this.query().reconnectMcpServer(serverName), MCP_CHANGE_MS).catch(() => {});
    return this.mcpStatus();
  }

  async rewind(userMessageId: string, dryRun: boolean): Promise<RewindResult> {
    const id = this.rewindPoint(userMessageId, dryRun);
    return rewindResult(await timed(this.query().rewindFiles(id, { dryRun }), REQUEST_MS));
  }

  // In place, as Claude Code's own rewind: the message and all after it leave the conversation, and with `files` the
  // files go back to before it too. Claude Code refuses without a change while the session is not still or a turn came
  // after `lastSeen`, the latest message the phone shows. prefill: the message's text.
  async rewindConversation(userMessageId: string, lastSeen: unknown, files: boolean): Promise<{ prefill: string; files?: RewindResult }> {
    const id = this.rewindPoint(userMessageId, false);
    if (this.pending.size) throw Error("rewind refused: prompt_pending");
    if (this.queue.size) throw Error("rewind refused: commands_queued");
    const seen = this.seenItem(lastSeen);
    const r = (await this.request({ subtype: "rewind_conversation", target_message_uuid: id, ...(seen ? { last_seen_user_message_uuid: seen } : {}) })).response ?? {};
    if (r.rewound !== true) throw Error(`rewind refused: ${typeof r.reason === "string" && /^[a-z_]{1,64}$/.test(r.reason) ? r.reason : "unknown"}`);
    const restored = files
      ? await timed(this.query().rewindFiles(id, { dryRun: false }), REQUEST_MS).then(rewindResult, (e: unknown) => ({ canRewind: false, error: e instanceof Error ? e.message : String(e) }))
      : undefined;
    if (typeof r.targetMessageUuid !== "string" || !this.builder.cut(r.targetMessageUuid)) this.builder.cut(id);
    this.touch();
    this.refreshContext();
    return { prefill: typeof r.prefillText === "string" ? r.prefillText : "", ...(restored ? { files: restored } : {}) };
  }

  async stopTask(taskId: string): Promise<void> {
    await timed(this.query().stopTask(this.runningTask(taskId)), REQUEST_MS);
  }

  // "host": a rename made by the user in the program that runs Claude Code, as VS Code sends it.
  async rename(title: string): Promise<void> {
    await this.request({ subtype: "rename_session", title, source: "host", session_id: this.id });
    this.setTitle(title);
  }

  async taskOutput(taskId: string): Promise<TaskOutput> {
    return shellOutput((await this.request({ subtype: "get_task_output", task_id: this.shellTask(taskId) })).response);
  }

  async background(toolUseId: string): Promise<boolean> {
    return timed(this.query().backgroundTasks(this.foregroundCall(toolUseId)), REQUEST_MS);
  }

  protected async cancelQueued(messageId: string): Promise<boolean> {
    if (this.input.remove(messageId)) {
      if (this.input.untouched) this.busy = false;
      return true;
    }
    return (await this.request({ subtype: "cancel_async_message", message_uuid: messageId })).response?.cancelled === true;
  }

  protected async decideHeld(request: Record<string, unknown>): Promise<string | undefined> {
    this.ensureOpen();
    const outcome = (await this.request(request)).response?.outcome;
    return typeof outcome === "string" ? outcome : undefined;
  }

  // What ending the process now would cut short: work a continued turn loses or starts over ("long", TaskBook.long), a tool
  // call running ("tool"), only the turn ("turn": an answer being written, a call held back, a request waiting, a message
  // not taken in), or nothing.
  handoffWork(): "long" | "tool" | "turn" | "none" {
    if (this.tasks.long()) return "long";
    if (!this.busy && !this.pending.size && !this.queue.size) return "none";
    return !this.pending.size && this.callRuns() ? "tool" : "turn";
  }

  // Calls whose hook was not asked yet wait behind a held one.
  private callRuns(): boolean {
    return [...this.calls].some((id) => !this.holds.has(id) && (!this.holds.size || this.hookAsked.has(id)));
  }

  // Resolves once the current turn is over and nothing waits for an answer, or after `ms`.
  async idle(ms: number): Promise<boolean> {
    const until = Date.now() + ms;
    while (!this.closed && (this.busy || this.pending.size)) {
      if (Date.now() >= until) return false;
      await new Promise((r) => setTimeout(r, 200));
    }
    return true;
  }

  // keepTurn: Claude Code ends by SIGTERM alone, its input still open and its requests unanswered, so the turn under way
  // stays one another process can run on (CLAUDE_CODE_RESUME_INTERRUPTED_TURN). Input closed first ends the requests.
  async close(reason: string, keepTurn = false): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.closedReason = reason;
    if (keepTurn && this.child && this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill("SIGTERM");
      await Promise.race([this.done, new Promise((r) => setTimeout(r, CLOSE_WAIT_MS))]);
    }
    for (const id of keepTurn ? [] : [...this.pending.keys()]) {
      if (this.elicits.has(id)) {
        this.endElicitation(id);
        continue;
      }
      if (this.dialogs.has(id)) {
        this.endDialog(id);
        continue;
      }
      this.unask(id);
      this.settle(id, { behavior: "deny", message: "The session was closed.", interrupt: true });
    }
    this.input.close();
    this.q?.close();
    await Promise.race([this.done, new Promise((r) => setTimeout(r, CLOSE_WAIT_MS))]);
    this.finish(reason);
  }

  protected async applyMode(mode: PermissionModeName): Promise<void> {
    await this.query().setPermissionMode(mode);
    this.chosen.mode = mode;
  }

  protected settle(requestId: string, decision: Decision): void {
    const resolve = this.resolvers.get(requestId);
    this.resolvers.delete(requestId);
    resolve?.(decision as PermissionResult);
  }

  protected settleElicitation(requestId: string, answer: ElicitAnswer): void {
    const resolve = this.elicits.get(requestId);
    if (!resolve) throw Error("request is no longer pending");
    this.elicits.delete(requestId);
    resolve(answer);
  }

  private endElicitation(requestId: string): void {
    this.elicits.get(requestId)?.({ action: "cancel" });
    this.elicits.delete(requestId);
    this.unask(requestId);
  }

  protected settleDialog(requestId: string, result: DialogResult): void {
    const resolve = this.dialogs.get(requestId);
    if (!resolve) throw Error("request is no longer pending");
    this.dialogs.delete(requestId);
    resolve(result);
  }

  private endDialog(requestId: string): void {
    this.dialogs.get(requestId)?.({ behavior: "cancelled" });
    this.dialogs.delete(requestId);
    this.unask(requestId);
  }

  protected refreshContext(): void {
    this.q
      ?.getContextUsage({ detail: "summary" })
      .then((u) => this.counted(contextDetail(u)))
      .catch(() => {});
  }

  protected onInit(): void {
    this.firstMode ??= this.permissionMode ?? "";
    if (this.modelsRequested || !this.q) return;
    this.modelsRequested = true;
    this.q
      .supportedModels()
      .then((models: ModelInfo[]) => this.emit("models", models))
      .catch(() => {});
  }

  readFile(path: string, maxBytes: number, encoding: "utf-8" | "base64"): Promise<FileContents> | undefined {
    if (this.closed || !this.q) return undefined;
    const q = this.q as unknown as Requester;
    return timed(q.request({ subtype: "read_file", path, max_bytes: maxBytes, encoding }), READ_MS).then((r) => fileContents(r.response));
  }

  workspaceDiff(): Promise<Record<string, unknown>> | undefined {
    if (this.closed || !this.q) return undefined;
    const q = this.q as unknown as Requester;
    return timed(q.request({ subtype: "get_workspace_diff" }), DIFF_MS).then((r) => r.response ?? {});
  }

  // The SDK names its requests itself, so the progress lines that come meanwhile belong to the one side question under way.
  protected async askSide(question: string, history: SideTurn[], progress: (m: Record<string, unknown>) => void, signal: AbortSignal): Promise<unknown> {
    const q = this.query() as unknown as Requester;
    this.on("request_progress", progress);
    try {
      return (await q.request({ subtype: "side_question", question, ...(history.length ? { history: sideHistory(history) } : {}) }, { signal })).response;
    } finally {
      this.off("request_progress", progress);
    }
  }

  // Reduced to what the wrapper passes on for a VS Code session, and the Thinking the settings start Claude Code with.
  protected async readApplied(): Promise<Record<string, unknown>> {
    const [r, init] = await Promise.all([this.request({ subtype: "get_settings" }), this.query().initializationResult()]);
    const settings = r.response ?? {};
    const style = (settings.effective as Record<string, unknown> | undefined)?.outputStyle;
    return {
      applied: settings.applied,
      ...(typeof style === "string" ? { outputStyle: style } : {}),
      outputStyles: init.available_output_styles,
      thinking: thinkingDefault(settings.effective),
    };
  }

  // Thinking stays as the start or a change here set it.
  protected adoptSettings(r: Record<string, unknown>): void {
    if (this.thinking === undefined && typeof r.thinking === "boolean") {
      this.thinking = r.thinking;
      this.emit("state");
    }
    super.adoptSettings(r);
  }

  protected async writeOutputStyle(style: string): Promise<void> {
    await timed(this.query().updateSettings("localSettings", { outputStyle: style }), REQUEST_MS);
  }

  // A control request the SDK sends but does not declare.
  private request(r: Record<string, unknown>, ms = REQUEST_MS): Promise<{ response?: Record<string, unknown> }> {
    return timed((this.query() as unknown as Requester).request(r), ms);
  }

  private query(): Query {
    if (!this.q || this.closed) throw Error("session closed");
    return this.q;
  }

  private canUseTool: CanUseTool = (toolName, input, opts) => {
    const refused = this.refuse?.(toolName, input);
    if (refused) return Promise.resolve({ behavior: "deny", message: refused });
    return new Promise<PermissionResult>((resolve, reject) => {
      this.resolvers.set(opts.requestId, resolve);
      this.ask({
        requestId: opts.requestId,
        toolName,
        input,
        suggestions: opts.suggestions as PermissionUpdate[] | undefined,
        title: opts.title,
        description: opts.description,
        decisionReason: opts.decisionReason,
        blockedPath: opts.blockedPath,
        suppressAlwaysAllowRule: opts.suppressAlwaysAllowRule,
        defaultToNo: opts.defaultToNo,
        agentId: opts.agentID,
        toolUseId: opts.toolUseID,
      });
      opts.signal.addEventListener(
        "abort",
        () => {
          this.resolvers.delete(opts.requestId);
          this.unask(opts.requestId);
          reject(Error("aborted"));
        },
        { once: true },
      );
    });
  };

  // ccrc sends Claude's notifications itself, and Claude reads what became of each.
  private pushHook: HookCallback = async (input, toolUseId) => {
    const i = input as { tool_input?: unknown; tool_use_id?: unknown };
    const id = typeof i.tool_use_id === "string" ? i.tool_use_id : toolUseId;
    const message = i.tool_input !== null && typeof i.tool_input === "object" ? (i.tool_input as Record<string, unknown>).message : undefined;
    return pushHookAnswer(input, id ? this.pushNotice?.(id, typeof message === "string" ? message : "") : undefined);
  };

  // A held call waits unanswered until unpark(): a process ended meanwhile never runs it, and the turn continued in the
  // next one calls it again, as it asks a permission prompt again.
  private parkHook: HookCallback = async (input, toolUseId) => {
    const i = input as { agent_id?: unknown; tool_use_id?: unknown };
    const id = typeof i.tool_use_id === "string" ? i.tool_use_id : toolUseId;
    if (i.agent_id !== undefined || !id) return {};
    this.hookAsked.add(id);
    if (!this.parking) return {};
    await new Promise<void>((resolve) => this.holds.set(id, resolve));
    return {};
  };

  // As a turn ends, Claude Code lists the jobs that will wake the session, with those a resumed one took up again.
  private jobsHook: HookCallback = async (input) => {
    const { session_crons } = input as { session_crons?: { id: string; recurring: boolean; loop?: boolean; next_fire_at?: number }[] };
    if (!session_crons) return {};
    this.jobs.clear();
    for (const { id, recurring, loop, next_fire_at: at } of session_crons) {
      const until = Math.max(Date.now() + (loop ? 0 : CRON_MS), (at ?? 0) + WAKEUP_SLACK_MS);
      this.jobs.set(id, { until, ...(recurring ? {} : { due: at ?? Infinity }), ...(loop ? { wakeup: true } : {}) });
    }
    return {};
  };

  // The calls held back start here after all.
  unpark(): void {
    this.parking = false;
    for (const release of this.holds.values()) release();
    this.holds.clear();
  }

  private onElicitation: OnElicitation = (request, opts) =>
    new Promise((resolve) => {
      const id = opts.requestId;
      const timer = setTimeout(() => this.endElicitation(id), this.elicitMs);
      timer.unref();
      this.elicits.set(id, (answer) => {
        clearTimeout(timer);
        resolve(answer);
      });
      opts.signal.addEventListener("abort", () => this.endElicitation(id), { once: true });
      const elicitation = elicitInfo(request);
      this.ask({ requestId: id, kind: "elicitation", toolName: elicitation.server, input: {}, elicitation });
    });

  // Only the dialogs declared in supportedDialogKinds come, and Claude Code cancels one nobody answers by its own
  // deadline (dialogExpiry); one whose payload cannot be shown is closed at once, as VS Code closes it.
  private onUserDialog: OnUserDialog = (request, opts) =>
    new Promise((resolve) => {
      const id = opts.requestId;
      const dialog = dialogInfo(request.dialogKind, request.payload);
      if (!dialog || !BROKER_DIALOGS.includes(request.dialogKind)) return resolve({ behavior: "cancelled" });
      this.dialogs.set(id, resolve);
      opts.signal.addEventListener("abort", () => this.endDialog(id), { once: true });
      this.ask({ requestId: id, kind: "dialog", toolName: request.dialogKind, input: {}, dialog });
    });

  // Until when jobs Claude scheduled (CronCreate, ScheduleWakeup) keep the process, which holds them and ends with them.
  get scheduledUntil(): number {
    return Math.max(0, ...[...this.jobs.values()].map((j) => j.until));
  }

  // Jobs a subagent schedules run in the same process and count alike.
  private noteScheduling(m: RawMessage & Record<string, unknown>): void {
    if (m.type === "command_lifecycle") {
      if (m.state === "started" && (m.wakeup_source === "loop_wakeup" || m.wakeup_source === "schedule_wakeup")) this.jobRan();
      return;
    }
    const content = m.message?.content;
    if ((m.type !== "assistant" && m.type !== "user") || !Array.isArray(content)) return;
    for (const b of content as Record<string, unknown>[]) {
      if (b?.type === "tool_use" && SCHEDULERS.has(b.name)) this.scheduling.set(String(b.id), { name: String(b.name), input: isObject(b.input) ? b.input : {} });
      else if (b?.type === "tool_result") {
        const call = this.scheduling.get(String(b.tool_use_id));
        if (call && this.scheduling.delete(String(b.tool_use_id)) && b.is_error !== true) this.scheduled(String(b.tool_use_id), call.name, call.input, m.tool_use_result, JSON.stringify(b.content ?? ""));
      }
    }
  }

  private scheduled(callId: string, name: string, input: Record<string, unknown>, result: unknown, text: string): void {
    const r = isObject(result) ? result : {};
    const now = Date.now();
    if (name === "CronDelete") this.jobs.delete(String(input.id));
    else if (name === "CronCreate") {
      const id = typeof r.id === "string" ? r.id : (/\b(?:job|task) ([\w-]+)/.exec(text)?.[1] ?? callId);
      const once = input.recurring === false ? { due: typeof r.nextFireAt === "number" ? r.nextFireAt : Infinity } : {};
      this.jobs.set(id, { until: now + CRON_MS, ...once });
    } else if (input.stop === true) {
      for (const [id, j] of this.jobs) if (j.wakeup) this.jobs.delete(id);
    } else if (r.scheduledFor !== 0) {
      const delay = Math.min(Math.max(Number(input.delaySeconds) || WAKEUP_MAX_S, WAKEUP_MIN_S), WAKEUP_MAX_S);
      const due = typeof r.scheduledFor === "number" ? r.scheduledFor : now + delay * 1000;
      this.jobs.set(callId, { until: due + WAKEUP_SLACK_MS, due, wakeup: true });
    }
  }

  // Claude Code does not say which job started: those due by now, or else one whose time it never told while no other
  // job repeats.
  private jobRan(): void {
    const once = [...this.jobs].filter(([, j]) => j.due !== undefined);
    const due = once.filter(([, j]) => j.due! <= Date.now() + WAKEUP_SLACK_MS);
    const ran = due.length ? due : once.length === this.jobs.size ? once.filter(([, j]) => j.due === Infinity).slice(0, 1) : [];
    for (const [id] of ran) this.jobs.delete(id);
  }

  protected onMessage(m: RawMessage & Record<string, unknown>, at?: string): void {
    this.noteScheduling(m);
    super.onMessage(m, at);
  }

  // Claude Code ending on its own during a turn is a crash; one ccrc closes is not.
  private async consume(q: Query): Promise<void> {
    try {
      for await (const raw of q) {
        const m = raw as unknown as RawMessage & Record<string, unknown>;
        if (m.type === "result") this.hookAsked.clear();
        this.onMessage(m);
      }
    } catch (e) {
      if (!this.closed) {
        const item = this.builder.note("error", e instanceof Error ? e.message : String(e));
        if (item) this.emit("item", item);
      }
    }
    const crashed = !this.closed && this.busy;
    if (crashed) this.crashed();
    this.finish(this.closedReason ?? (crashed ? "crashed" : "ended"));
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

// Whether Claude Code thinks when nothing at the start said: MAX_THINKING_TOKENS (0 is off) over alwaysThinkingEnabled.
export function thinkingDefault(effective: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  const e = isObject(effective) ? effective : {};
  const set = isObject(e.env) && typeof e.env.MAX_THINKING_TOKENS === "string" ? e.env.MAX_THINKING_TOKENS : env.MAX_THINKING_TOKENS;
  const tokens = set === undefined ? NaN : Number.parseInt(set, 10);
  return Number.isFinite(tokens) ? tokens > 0 : e.alwaysThinkingEnabled !== false;
}

// What a probe takes from the user's settings without loading them (and so their hooks or Remote Control): the
// env, which may name where the account's credentials are, and the auto-compact window.
export function probeSettings(file = claudeSettingsFile()): { env: Record<string, string>; settings: Settings } {
  let data: unknown;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  if (!isObject(data)) return { env: {}, settings: {} };
  const env = isObject(data.env) ? Object.fromEntries(Object.entries(data.env).filter((e): e is [string, string] => typeof e[1] === "string")) : {};
  const settings: Settings = {};
  if (typeof data.autoCompactWindow === "number") settings.autoCompactWindow = data.autoCompactWindow;
  if (isObject(data.modelSettings)) {
    const windows = Object.entries(data.modelSettings).flatMap(([m, v]) => (isObject(v) && v.autoCompactWindow !== undefined ? [[m, { autoCompactWindow: v.autoCompactWindow }]] : []));
    if (windows.length) settings.modelSettings = Object.fromEntries(windows) as Settings["modelSettings"];
  }
  return { env, settings };
}

// Asks a Claude Code process started for this question alone: it loads no settings files or MCP servers, writes no
// transcript and never starts a turn.
async function probe<T>(cwd: string, claudePath: string | undefined, model: string | undefined, env: Record<string, string | undefined>, ask: (q: Query) => Promise<T>, ms = PROBE_MS): Promise<T> {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  async function* nothing(): AsyncGenerator<SDKUserMessage> {
    await held;
  }
  const user = probeSettings();
  const q = query({
    prompt: nothing(),
    options: {
      cwd,
      pathToClaudeCodeExecutable: claudePath,
      model,
      persistSession: false,
      settingSources: [],
      strictMcpConfig: true,
      env: setOnly({ ...process.env, ...user.env, ...env }),
      ...(Object.keys(user.settings).length ? { settings: user.settings } : {}),
      stderr: () => {},
    },
  });
  void (async () => {
    try {
      for await (const _ of q);
    } catch {}
  })();
  try {
    return await timed(ask(q), ms);
  } finally {
    release();
    q.close();
  }
}

// The account's plan limits.
export async function probeUsage(cwd: string, claudePath?: string, env: Record<string, string | undefined> = {}): Promise<UsageInfo> {
  const r = await probe(cwd, claudePath, undefined, env, (q) => (q as unknown as Requester).request({ subtype: "get_usage", skip_behaviors: true }));
  return { limits: usageAnswer(r.response).limits };
}

// What the account's usage of the last day and week went to, from the transcripts on this machine.
export async function probeUsageCauses(cwd: string, claudePath?: string, env: Record<string, string | undefined> = {}): Promise<UsageCauses> {
  const r = await probe(cwd, claudePath, undefined, env, (q) => (q as unknown as Requester).request({ subtype: "get_usage" }), PROBE_MS + CAUSES_MS);
  return usageCauses(r.response);
}

// The context window of a model and where auto-compact starts, from the default settings.
export async function probeWindow(cwd: string, model: string, claudePath?: string, env: Record<string, string | undefined> = {}): Promise<ContextWindow | undefined> {
  const d = contextDetail(await probe(cwd, claudePath, model, env, (q) => q.getContextUsage({ detail: "summary" })));
  return d.maxTokens > 0 ? { max: d.maxTokens, ...(d.autoCompactAt ? { autoCompactAt: d.autoCompactAt } : {}) } : undefined;
}

// The models Claude Code offers.
export function probeModels(cwd: string, claudePath?: string, env: Record<string, string | undefined> = {}): Promise<ModelInfo[]> {
  return probe(cwd, claudePath, undefined, env, (q) => q.supportedModels());
}
