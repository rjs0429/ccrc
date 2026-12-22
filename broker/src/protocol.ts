import type { Lang } from "./lang.ts";
import type { TermOverview } from "./term/protocol.ts";

// Messages and shapes shared by the broker and the web client.

export type PermissionModeName = "default" | "acceptEdits" | "plan" | "auto";
export const PERMISSION_MODES: PermissionModeName[] = ["default", "acceptEdits", "plan", "auto"];
export type EffortName = "low" | "medium" | "high" | "xhigh" | "max";

// owned: run by this broker. attached: running in VS Code and reached through the wrapper.
// live: open in another process this broker cannot drive. inactive: no process.
export type SessionState = "owned" | "attached" | "live" | "inactive";

// What a session open in another program waits for there, which only that program answers: a permission prompt, input
// (as an MCP server asks), another dialog, or what this broker cannot name.
export type OutsideWait = "permission" | "input" | "dialog" | "other";

export interface SessionSummary {
  id: string;
  title: string;
  cwd: string;
  branch?: string;
  lastModified: number;
  createdAt?: number;
  state: SessionState;
  // Where the session's process runs ("ccrc", "VS Code", "Terminal", ...).
  host?: string;
  // Open in another program: "busy", "idle" or "waiting" as its registry file says; waitingFor comes with a wait for an
  // answer, not with a menu open there.
  liveStatus?: string;
  waitingFor?: OutsideWait;
  // The ccrc terminal its process runs in, while the terminal host holds that terminal.
  terminal?: string;
  busy?: boolean;
  pendingCount?: number;
  // A session without a process whose working folder is gone: Claude Code cannot start in it.
  folderMissing?: boolean;
  // Archived in ccrc: left out of the full list here, and nowhere else.
  archived?: boolean;
  // VS Code archived it, which counts as archived here while vscodeArchive is on unless it was brought back here.
  vscodeArchived?: boolean;
  // A turn the remote user waits for ended, or a notice about the session went out, and nobody opened it since.
  unread?: boolean;
  // Its turn ends, Claude's notifications and files sent are not notified; what waits for an answer is.
  muted?: boolean;
  // Open in another program that takes messages from here through its inbox socket.
  inbox?: boolean;
  // Hidden by itself or with its folder (as the home list groups sessions): left out of the home list, the folder tab
  // and search, and shown where it waits for an answer.
  hidden?: boolean;
  folderHidden?: boolean;
  // Its folder's notifications are off, which mutes every session of the folder; muted tells the session's own mark.
  folderMuted?: boolean;
}

// The sender name of a message sent from here to a session open in another program, as Claude and that session show it,
// in the sending phone's language.
export const INBOX_SENDER: Record<Lang, string> = { ko: "ccrc 휴대폰", en: "ccrc phone" };

// How a session open in another program would treat a message from here, as far as ccrc can tell: delivered, held
// until approved in its terminal, held where nobody can approve it (by its permission mode or its settings), or
// dropped by its settings.
export interface InboxInfo {
  gate: "deliver" | "approve" | "held" | "refused";
  why?: "mode" | "setting";
}

// images: the pictures the result holds, in order, without their data; size in bytes. GET
// /api/sessions/:id/tools/:call/images/:n serves them, from a subagent's transcript with ?agent=.
export interface ToolResult {
  text: string;
  isError: boolean;
  truncated: boolean;
  images?: ToolImage[];
}

export interface ToolImage {
  mediaType: string;
  size: number;
}

// "ultracode": Ultracode was asked for at the start but Claude Code could not turn it on.
// "fast": Fast mode asked for here could not go on (text: Claude Code's reason), or the usage credits ran out ("credits").
// "scheduled", "loop": a scheduled task or a /loop wakeup started a turn (text: its prompt, when Claude Code tells it).
// "memory": a temporary session started without the memory copy of a folder whose memory folder did not answer.
export type NoteCode = "interrupted" | "compacted" | "command" | "error" | "unsent" | "ultracode" | "fast" | "continued" | "scheduled" | "loop" | "memory";

// One hunk of a file change as Claude Code reports it; each line starts with " ", "-" or "+".
export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

// What a subagent started by an Agent/Task tool call has done so far. ended: how it ended, from the notice
// Claude Code gives the model (agents and agentsFailed for a workflow). agentId: the subagent's id, which names its
// transcript; runId: a workflow's run, which names the folder of its agents. Both come from the call's result.
export interface SubagentActivity {
  tools: number;
  recent: { name: string; summary: string }[];
  text?: string;
  ended?: { status: "completed" | "failed" | "stopped"; tokens?: number; ms?: number; agents?: number; agentsFailed?: number };
  agentId?: string;
  runId?: string;
}

// What the user did with a question or plan call (AskUserQuestion, ExitPlanMode). answers, notes and
// previews are keyed by question text; an answer with several choices joins them with ", ". plan: the
// plan as the user edited it before approving.
export type ToolReply =
  | {
      kind: "answered";
      answers: Record<string, string>;
      notes?: Record<string, string>;
      previews?: Record<string, string>;
      response?: string;
      followUp?: boolean;
      timedOut?: boolean;
    }
  | { kind: "unanswered" }
  | { kind: "declined"; reason?: string }
  | { kind: "interrupted" }
  | { kind: "approved"; plan?: string }
  | { kind: "kept_planning"; feedback?: string };

// An image or document attached to a user message, without its data; size in bytes, 0 when unknown.
// GET /api/sessions/:id/messages/:messageId/attachments/:index serves the images.
export interface UserAttachment {
  kind: "image" | "document";
  mediaType: string;
  size: number;
  name?: string;
}

// A file Claude sent with SendUserFile, as the call's result names it: its path as Claude Code resolved it and its size
// in bytes when sent. error: why it is not served, as Claude Code put it (empty when it said nothing); a file with an
// error never opens. GET /api/sessions/:id/sent/:call/:n serves the others by their place in the call.
export interface SentFile {
  name: string;
  path: string;
  size: number;
  mediaType?: string;
  image?: boolean;
  error?: string;
}

// The most a phone may fetch of a file Claude sent.
export const SENT_MAX_BYTES = 50 * 1024 * 1024;

// How the phone names a file Claude sent: its call, its place among the call's files, and the subagent whose transcript
// holds the call when it is not the session's own.
export interface SentRef {
  call: string;
  n: number;
  agent?: string;
}

// What the numbers of a chart are in: seconds, bytes, a percentage, money or a plain number. sign: the currency mark
// before an amount of money, or what a plain number counts, after it.
export interface ChartUnit {
  kind: "seconds" | "bytes" | "percent" | "money" | "number";
  sign?: string;
}

// A bar of a chart, or a part of a whole. text and percent are as the result writes them, value in the chart's unit.
// group and series: the halves of a label that names both, the second as an index into the chart's names.
export interface ChartBar {
  label: string;
  text: string;
  value: number;
  percent?: string;
  group?: string;
  series?: number;
  // The smallest parts, drawn as one.
  rest?: boolean;
}

// A series of a chart over time. max, last, min, mean and total are as the result writes them.
export interface ChartSeries {
  name: string;
  unit: ChartUnit;
  max: string;
  last: string;
  min: string;
  mean: string;
  total?: string;
  // The smallest series, drawn as one.
  rest?: boolean;
  // When each value was, left out where the series before has the same times.
  at?: number[];
  values: number[];
  // The values with samples missing before them.
  breaks?: number[];
  // How many points it has: more than values holds when those are only the largest and smallest of each stretch.
  points: number;
}

// The last unit a chart's times are told to.
export type ChartGrain = "year" | "month" | "day" | "minute" | "second";

// A chart drawn with Claude Code's chart tool. measure: the names of its value columns; notes: Claude Code's remarks, in
// English; peak: the largest total of columns that stack. Times are in ms, what the clock of the chart's zone shows as if
// it were UTC.
export type ChartInfo = { title?: string; measure?: string; notes?: string[] } & (
  | { form: "bars" | "share"; unit: ChartUnit; names?: string[]; bars: ChartBar[]; total?: string }
  | {
      form: "line" | "columns" | "sparks";
      from: number;
      to: number;
      grain: ChartGrain;
      zone?: string;
      log?: boolean;
      peak?: string;
      series: ChartSeries[];
      marks?: { at: number; label: string }[];
    }
);

// A notice Claude Code showed in the conversation. fallback: a model's safeguards flagged a message and another model
// answered, from then on in the session, or only in a subagent or side question (local); refusal: they stopped the
// response and no other model answered; line: any other line, at its level. text: Claude Code's words, in English;
// model, fallback: model ids; detail: why the API refused, as it put it.
export interface NoticeInfo {
  notice: "fallback" | "refusal" | "line";
  text: string;
  level?: "notice" | "suggestion" | "warning";
  model?: string;
  fallback?: string;
  local?: boolean;
  category?: string;
  detail?: string;
  // What Claude Code could not save as it exited, the disk or its quota being full: lines of the conversation, its
  // changes to ~/.claude.json. text says it in English for a page that does not read this.
  unsaved?: { conversation: boolean; settings: boolean; quota: boolean };
}

export type DisplayItem =
  | { kind: "user"; id: string; ts?: string; text: string; attachments?: UserAttachment[] }
  // model: the model that wrote it, as the API named it.
  | { kind: "assistant"; id: string; ts?: string; text: string; model?: string }
  | { kind: "thinking"; id: string; ts?: string; text: string }
  // file and patch: the file a tool changed and how, when Claude Code reports it; patchCut: patch lines
  // left out to keep the item small.
  | {
      kind: "tool";
      id: string;
      ts?: string;
      name: string;
      summary: string;
      input: unknown;
      result?: ToolResult;
      file?: string;
      patch?: Hunk[];
      patchCut?: number;
      sub?: SubagentActivity;
      reply?: ToolReply;
      // SendUserFile: the files its result names; sentCut: those that open left out to keep the item small. by: the
      // Agent call whose subagent sent them, shown here while it runs.
      sent?: SentFile[];
      sentCut?: number;
      by?: string;
      // Claude Code's chart tool: what it drew, when that can be told from its result.
      chart?: ChartInfo;
    }
  // "unsent": a message sent from here that Claude Code never took in; its text, and how many files it carried.
  | { kind: "note"; id: string; ts?: string; code: NoteCode; text?: string; attachments?: number }
  // The result of a local command (/usage, /context, ...): its text, and for some the data to draw it from.
  | { kind: "command"; id: string; ts?: string; name?: string; args?: string; text: string; usage?: UsageInfo; context?: ContextDetail }
  // A message Claude Code passed to the model from someone other than the user: a subagent's report ("agent"),
  // another Claude session ("session") or a channel ("channel"). text: Markdown, without the frame Claude Code
  // puts around a report. msgId: the id another session's message came with, as inbox_send gives one.
  | { kind: "message"; id: string; ts?: string; from: "agent" | "session" | "channel"; name?: string; text: string; msgId?: string }
  // Claude Code's notice to the model about a background task: how it ended, its summary, and the result or
  // event it carried.
  | { kind: "task"; id: string; ts?: string; status?: "completed" | "failed" | "stopped"; summary: string; text?: string }
  // A shell command run with "!" in the terminal, and its output once it is in.
  | { kind: "shell"; id: string; ts?: string; command: string; output?: string }
  | ({ kind: "notice"; id: string; ts?: string } & NoticeInfo);

// A task of a session as Claude Code reports it: a subagent, a workflow, a shell, a monitor, ...
// description: as the task started; activity: what it does now. kind: Claude Code's task_type (local_agent,
// local_workflow, local_bash, monitor_mcp, ...); agentType: the subagent type. type: agentType or kind.
// parentId: the subagent that started it. ms: how long it has run as the broker measured it when the state was
// made, or in all once it ended.
export interface TaskInfo {
  id: string;
  description: string;
  type?: string;
  kind?: string;
  agentType?: string;
  status: "running" | "completed" | "failed" | "stopped";
  toolUseId?: string;
  parentId?: string;
  depth?: number;
  background?: boolean;
  ms?: number;
  tokens?: number;
  tools?: number;
  activity?: string;
  summary?: string;
  error?: string;
  workflow?: WorkflowInfo;
}

export type WorkflowAgentState = "queued" | "running" | "done" | "failed";

// An agent of a workflow; id: its agent id, which a permission request it makes carries. phase: index into phases.
export interface WorkflowAgent {
  label: string;
  id?: string;
  phase?: number;
  state: WorkflowAgentState;
  model?: string;
  tokens?: number;
  tools?: number;
  ms?: number;
  activity?: string;
  error?: string;
}

// A workflow's phases and agents as its progress reports them; agents lists at most the first 40, the counts cover all.
export interface WorkflowInfo {
  name?: string;
  phases: string[];
  phase?: number;
  agents: WorkflowAgent[];
  total: number;
  running: number;
  done: number;
  failed: number;
}

// What the phone holds of a transcript it follows: how many items from the start, the last one's id, and the tool
// items still without a result.
export interface TranscriptAfter {
  count: number;
  lastId: string;
  open?: string[];
}

// A page of a subagent's transcript as conversation items. from: where items[0] stands among all `total` items.
// changed: items the phone holds that changed since (after.open). reset: the phone's items no longer line up, so this
// is the latest page instead. promptId: the item of the subagent's instructions. missing: no transcript yet.
export interface AgentTranscript {
  agentId: string;
  items: DisplayItem[];
  from: number;
  total: number;
  changed?: DisplayItem[];
  reset?: boolean;
  promptId?: string;
  agentType?: string;
  description?: string;
  missing?: boolean;
}

// Items of the conversation next to the ones the phone holds; more: items remain on that side.
export interface HistoryPage {
  items: DisplayItem[];
  more: boolean;
}

// What the conversation's sheets list from all of it: the user's messages or the file changes.
export type HistoryFind = "users" | "changes";

// The end of a shell or monitor task's output as Claude Code hands it out; truncated: the output began earlier.
export interface TaskOutput {
  text: string;
  totalBytes: number;
  truncated: boolean;
}

// A message sent while Claude Code works, which it holds until it takes it in: from here ("remote") or from VS Code ("host").
export interface QueuedMessage {
  id: string;
  ts: string;
  text: string;
  attachments?: UserAttachment[];
  from: "remote" | "host";
}

export interface CommandInfo {
  name: string;
  description: string;
  argumentHint?: string;
}

// autoCompactAt: the token count at which Claude Code compacts on its own, absent while auto-compact is off.
export interface ContextDetail {
  percentage: number;
  totalTokens: number;
  maxTokens: number;
  autoCompactAt?: number;
  model?: string;
  categories: { name: string; tokens: number; kind: string }[];
  memoryFiles?: { path: string; tokens: number }[];
  agents?: { name: string; tokens: number }[];
}

// How full the session's context window is. last: read from the transcript of a session without a process.
export interface ContextGauge {
  percent: number;
  tokens: number;
  max: number;
  autoCompactAt?: number;
  last?: boolean;
}

// The prompt cache as the last response of the main conversation left it, read the way VS Code reads it: at, when the
// request that wrote or read it went out (ms since the epoch); ttl, how long Claude Code asked to keep it; tokens, what
// the next request re-caches once it expired. compactedAt: a compaction since, which the cache does not hold.
export interface PromptCache {
  at?: number;
  ttl?: "5m" | "1h";
  tokens?: number;
  compactedAt?: number;
}

// What a session without a process starts with when the broker next starts it.
export interface StartSettings {
  model?: string;
  mode?: PermissionModeName;
  effort?: EffortName;
  ultracode?: boolean;
  // Fast mode on, or Thinking off, from the start; kept only when set that way.
  fast?: boolean;
  thinking?: boolean;
}

// A new session's own worktree, made by Claude Code (--worktree). base: what its branch starts from, origin's default
// branch ("fresh", the local HEAD when there is none) or the folder's HEAD.
export interface WorktreeChoice {
  name: string;
  base: "fresh" | "head";
}

// Whether a new session can start in a worktree of the folder. root: the checkout worktrees go under; origin: the ref
// "fresh" starts from when known here, "origin" when only the remote is; hook: a WorktreeCreate hook makes it instead.
// existing: worktrees Claude Code opens again by that name; blocked: names whose branch is left without its worktree.
// changed: of a session's folder, the files git status lists, which a worktree made from its HEAD leaves behind.
// subfolder: the session's folder lies below the top of its checkout, so a fork of it gets no worktree: the fork would
// work at the worktree's top, where the relative paths of its transcript and file checkpoints name other files.
export interface GitFolderInfo {
  repo: boolean;
  root?: string;
  branch?: string;
  head?: string;
  origin?: string;
  hook: boolean;
  suggested: string;
  existing: string[];
  blocked: string[];
  changed?: number;
  subfolder?: boolean;
}

// A session's worktree as it is now. changed: files git status lists, each new file counted; commits: commits no other
// branch or remote has that removal leaves on the own branch; lock: claude when Claude Code put it, alive while its
// process runs; running: where a process works in it.
export interface WorktreeStatus {
  path: string;
  name: string;
  root: string;
  // The worktree's own branch, and another branch it has checked out, which removal leaves alone.
  branch?: string;
  checkedOut?: string;
  exists: boolean;
  registered: boolean;
  changed: number;
  commits: number;
  // What git ignores in it, which removal deletes too: a folder git ignores as a whole counts once, a link not at all;
  // ignoredSample names the first few. Absent when there is nothing.
  ignoredFiles?: number;
  ignoredSample?: string[];
  // Commits only a detached HEAD holds that the own branch cannot take; removal waits until a branch holds them.
  stranded?: number;
  // Submodules were checked out in it: removal refuses, as the counts leave out the commits and files only they hold.
  submodules?: boolean;
  lock?: { claude: boolean; alive: boolean; reason?: string };
  running?: string;
  ignored: boolean;
}

// What removing a worktree did: its own branch stays when it holds commits no other branch or remote has; checkedOut
// is the other branch it had checked out, left as it was. ignoredFiles: the files and folders git ignores that went
// with it.
export interface WorktreeRemoved {
  path: string;
  branch?: string;
  branchKept: boolean;
  commits: number;
  discarded: number;
  ignoredFiles?: number;
  checkedOut?: string;
}

// The counts of a worktree's status the user agreed on when removing it. ignoredFiles 0 also refuses a removal once git
// ignores something in it; a count above 0 is not compared.
export interface WorktreeSeen {
  changed: number;
  commits: number;
  ignoredFiles?: number;
}

// The worktree calls: about a session's worktree, and (git) about a folder before a session starts in it.
export interface CallMap {
  git: { args: Record<string, never>; data: GitFolderInfo };
  worktree_status: { args: Record<string, never>; data: WorktreeStatus };
  // discard: the user agreed a second time to drop changed files and what git ignores, or to leave commits on a kept
  // branch. seen: what the status showed then; a worktree that differs now stays.
  worktree_remove: { args: { discard: boolean; seen?: WorktreeSeen }; data: WorktreeRemoved };
}

// One of the plan's usage limits. kind: "session", "weekly_all", "weekly_scoped", ...; scope names the model
// or surface a scoped limit is for; severity is Claude's reading of it ("normal", "warning", "critical").
export interface UsageLimit {
  kind: string;
  scope?: string;
  percent: number;
  resetsAt?: string;
  severity?: string;
  active?: boolean;
}

export interface UsageInfo {
  limits: UsageLimit[];
  session?: { costUsd: number; durationMs: number; apiDurationMs: number; linesAdded: number; linesRemoved: number };
}

// A trait of the usage in a window as Claude Code names it (an open set: cache_miss, long_context, ...): its share of the
// weighted usage, the traits overlapping, and the requests that show it.
export interface UsageTrait {
  key: string;
  pct: number;
  count: number;
}

export interface UsageShare {
  name: string;
  pct: number;
}

export interface UsageWindowCauses {
  requests: number;
  sessions: number;
  traits: UsageTrait[];
  agents: UsageShare[];
  skills: UsageShare[];
  plugins: UsageShare[];
  mcpServers: UsageShare[];
}

// What the usage of the last day and week went to, from Claude Code's scan of this machine's transcripts. none: Claude
// Code gave no answer to it (not a claude.ai subscription, or the scan failed).
export interface UsageCauses {
  day?: UsageWindowCauses;
  week?: UsageWindowCauses;
  none?: boolean;
}

// auth: how the server is signed in to, when it can be from here: OAuth, or a claude.ai connector.
export interface McpServerInfo {
  name: string;
  status: string;
  error?: string;
  scope?: string;
  tools?: number;
  auth?: "oauth" | "claudeai";
}

// How signing in to an MCP server goes on: a page to open, after which the address the browser could not open (on the
// laptop's localhost) is pasted back when callback is true; done: nothing was left to do.
export interface McpAuthStart {
  url?: string;
  callback: boolean;
  done?: boolean;
}

export interface RewindResult {
  canRewind: boolean;
  error?: string;
  filesChanged?: string[];
  insertions?: number;
  deletions?: number;
  // Files left as they are because they are links, and because a backup of them failed. A dry run knows only the latter.
  skippedLinks?: number;
  skippedBackup?: number;
}

// id: the new session's id, chosen by the phone. before: the message the copy leaves out with all after it.
// text and attachments (POST /api/upload ids): the fork's first message, which starts it at once. name: the fork's name
// in place of the original's with " (fork)". worktree: the fork runs in a new worktree Claude Code makes by this name
// from the HEAD of the original's folder.
export type ForkArgs = {
  id: string;
  before?: string;
  text?: string;
  attachments?: string[];
  name?: string;
  worktree?: { name: string };
};

// sent: the fork has its first message, from this request or an earlier one with the same id. draft: the message starts
// the conversation, so nothing comes before it; a new session in its folder stands instead.
export type ForkResult = { sessionId: string; cwd: string; title: string; sent?: boolean } | { draft: { cwd: string } };

// lastSeen: the latest message the phone shows; Claude Code refuses when a later turn came. forkId: the id of the new
// session a rewind opens where it cannot happen in place.
export type RewindConversationArgs = {
  userMessageId: string;
  choice: "both" | "conversation";
  lastSeen?: string;
  forkId?: string;
};

// prefill: the message's text, for the composer. files: how rewinding the code went, when asked for. fallback: Claude Code
// could not rewind in place, so a new session stands instead.
export type RewindConversationResult = { prefill: string; files?: RewindResult } & (
  | { mode: "in_place" }
  | { mode: "forked"; sessionId: string; fallback?: boolean }
  | { mode: "draft"; cwd: string }
);

// The session's output style and the styles it can switch to, built-in and custom, as Claude Code lists them.
export interface OutputStyleInfo {
  current: string;
  available: string[];
}

// One file of a session folder's git changes. path: from the repository's top as git names it, "old => new" for a rename,
// whose plain names are previousPath and newPath. hunks: none for a binary, untracked or too large ("large") file, nor
// for one whose contents stay hidden: a key or token file, or one outside the session's folders. cut: lines left out.
export interface GitFileChange {
  path: string;
  status: "added" | "modified" | "removed" | "renamed" | "copied";
  added: number;
  removed: number;
  binary?: boolean;
  untracked?: boolean;
  previousPath?: string;
  newPath?: string;
  hunks?: Hunk[];
  cut?: number;
  large?: boolean;
  hidden?: boolean;
}

// A session folder's git changes as the official diff panel shows them: since the branch left its base branch when it is
// ahead of it (committed and uncommitted together), else since HEAD. state "none": no repository; "busy": mid merge or
// rebase. more: files beyond the ones listed. via: Claude Code worked them out, or ccrc did with git.
export interface GitChanges {
  state: "ok" | "none" | "busy";
  root?: string;
  base?: { branch: string; ref: string };
  stats?: { files: number; added: number; removed: number };
  files: GitFileChange[];
  more?: number;
  via: "claude" | "broker";
}

// A name on a commit of the Git graph: a local branch (current: checked out in the session's worktree), a remote branch,
// a tag, the session's detached HEAD, or another worktree's HEAD by its folder's name.
export interface GitRef {
  kind: "branch" | "remote" | "tag" | "head" | "worktree";
  name: string;
  current?: boolean;
}

// at: the author's time in ms.
export interface GitCommit {
  sha: string;
  parents: string[];
  subject: string;
  author: string;
  at: number;
  refs?: GitRef[];
}

// GET /api/sessions/:id/git/log[?repo=]: the repository from its local branches, worktree HEADs and upstreams (all remote
// branches with ?remote=1), a page at a time in topological order. key: the same while no ref or HEAD moves; worktree:
// the linked worktree's folder; first page only: uncommitted (git status's files), ahead and behind HEAD's upstream.
export interface GitLog {
  state: "ok" | "none";
  key?: string;
  head?: string;
  branch?: string;
  worktree?: string;
  commits: GitCommit[];
  more?: boolean;
  remotes?: number;
  uncommitted?: number;
  ahead?: number;
  behind?: number;
}

// A repository the Git tab shows: the one the session's folder lies in (session, path "") or one found under that
// folder, by its path from there. kind: a checkout of its own, a submodule's or a linked worktree's. branch: the branch
// checked out; head: the commit's short id when HEAD is detached.
export interface GitRepo {
  path: string;
  name: string;
  kind: "repo" | "submodule" | "worktree";
  branch?: string;
  head?: string;
  session?: boolean;
}

// GET /api/sessions/:id/git/repos: the session's repository first, then those under its folder, 4 folders deep at most,
// by depth and path. more: the look stopped at a bound (folders read, time, or 100 repositories) with more to see.
export interface GitRepos {
  repos: GitRepo[];
  more?: boolean;
}

export interface GitState {
  state: "ok" | "none";
  key?: string;
  uncommitted?: number;
}

// GET /api/sessions/:id/git/commits/:sha: a commit against its first parent (a root against the empty tree); .../files/:n
// gives the nth file with its hunks. Key or token files are left out (secret: how many), one outside the session's
// folders is hidden. more: files not listed, all of them when none is. cut: the message was clipped.
export interface GitCommitView {
  sha: string;
  parents: string[];
  author: string;
  at: number;
  committer?: string;
  committedAt?: number;
  message: string;
  cut?: boolean;
  refs?: GitRef[];
  files: GitFileChange[];
  more?: number;
  secret?: number;
  stats?: { files: number; added: number; removed: number };
}

// A file change a subagent made, from its transcript: the call that made it (id), the subagent, what the subagent is
// for (agent), the tool and when.
export interface AgentFileChange {
  id: string;
  agentId: string;
  agent?: string;
  name: string;
  ts?: string;
  file: string;
  patch: Hunk[];
  patchCut?: number;
}

// The most UTF-8 a side question's thread may take as JSON: with the question it stays well inside one WebSocket message.
export const SIDE_THREAD_BYTES = 256 * 1024;

// An earlier side question and its answer, which a follow-up is asked with.
export interface SideTurn {
  question: string;
  answer: string;
  notice?: string;
}

// The answer to a side question; null when Claude Code had none. synthetic: the text is Claude Code's notice in place of
// an answer. notice: the answer came from another model after a refusal.
export interface SideAnswer {
  answer: string | null;
  synthetic?: boolean;
  notice?: string;
}

// Requests the web client makes about one session and their answers ("call" / "call_result").
export interface CallMap {
  // summary: from the last response's usage, without counting each category.
  context: { args: { summary?: boolean }; data: ContextDetail };
  usage: { args: Record<string, never>; data: UsageInfo };
  mcp_status: { args: Record<string, never>; data: McpServerInfo[] };
  mcp_toggle: { args: { server: string; enabled: boolean }; data: McpServerInfo[] };
  mcp_reconnect: { args: { server: string }; data: McpServerInfo[] };
  rewind: { args: { userMessageId: string; dryRun: boolean }; data: RewindResult };
  // Copies the conversation into a new session the broker runs: up to a message, or as it stands without a turn that runs.
  // The same id gives the same session.
  fork: { args: ForkArgs; data: ForkResult };
  // Takes the conversation back to before a message: in place where the broker runs the session, else in a new session.
  rewind_conversation: { args: RewindConversationArgs; data: RewindConversationResult };
  stop_task: { args: { taskId: string }; data: Record<string, never> };
  // A subagent's transcript, by its id or else by the Agent call that started it: the latest page, the page before
  // item `before`, or what follows the items the phone holds.
  agent_transcript: { args: { agentId?: string; toolUseId?: string; before?: number; after?: TranscriptAfter }; data: AgentTranscript };
  // The page of the conversation before item `before`, or the items after item `after` up to item `until` (a gap).
  history: { args: { before: string } | { after: string; until?: string }; data: HistoryPage };
  history_find: { args: { find: HistoryFind }; data: { items: DisplayItem[] } };
  task_output: { args: { taskId: string }; data: TaskOutput };
  // The agents of a workflow run, from the journal Claude Code keeps of it.
  workflow_agents: { args: { runId: string }; data: WorkflowInfo };
  commands: { args: Record<string, never>; data: CommandInfo[] };
  files: { args: { query: string }; data: string[] };
  // Starts the session's Claude Code process here without sending anything.
  resume: { args: Record<string, never>; data: Record<string, never> };
  output_style: { args: Record<string, never>; data: OutputStyleInfo };
  set_output_style: { args: { style: string }; data: OutputStyleInfo };
  // Takes back a message sent from here that Claude Code has not taken in yet.
  unqueue: { args: { messageId: string }; data: Record<string, never> };
  // Names the session where Claude Code keeps names; data.title: the name as Claude Code keeps it.
  rename: { args: { title: string }; data: { title: string } };
  // Leaves the session out of ccrc's full list, or brings it back.
  archive: { args: { archived: boolean }; data: { archived: boolean } };
  // The git changes of the session's folder, or of repo, a repository the Git tab lists under it.
  git_changes: { args: { repo?: string }; data: GitChanges };
  // The file changes the session's subagents made; follow: asked again while the sheet stays open.
  agent_changes: { args: { follow?: boolean }; data: AgentFileChange[] };
  // A question beside the conversation that neither interrupts a turn nor enters the conversation, answered after
  // call_progress lines. history: the earlier questions and answers of the same thread. ask: the phone's id for it.
  side_question: { args: { question: string; history?: SideTurn[]; ask?: string }; data: SideAnswer };
  // The side question asked with `ask`, waited for again after the connection dropped; how it ended is kept a while.
  side_question_wait: { args: { ask: string }; data: SideAnswer };
  // Gives up the side question under way, only the one asked with `ask` where given.
  side_question_cancel: { args: { ask?: string }; data: Record<string, never> };
}
export type CallOp = keyof CallMap;
export const CALL_OPS: CallOp[] = ["context", "usage", "mcp_status", "mcp_toggle", "mcp_reconnect", "rewind", "stop_task", "commands", "files", "resume", "output_style", "set_output_style", "unqueue", "rename", "archive"];
// The calls the new-session screen makes about a folder before any session runs in it, and the marks a folder of the
// home list takes for every session in it, the ones to come too (hide, mute).
export type FolderOp = "files" | "commands" | "usage" | "git" | "usage_causes" | "hide" | "mute";
export const FOLDER_OPS: FolderOp[] = ["files", "commands", "usage", "git", "usage_causes", "hide", "mute"];

// The agent map's reads, about one session like the calls above.
CALL_OPS.push("agent_transcript", "task_output", "workflow_agents");
CALL_OPS.push("worktree_status", "worktree_remove");
CALL_OPS.push("fork", "rewind_conversation");
CALL_OPS.push("history", "history_find");
CALL_OPS.push("git_changes", "agent_changes", "side_question", "side_question_wait", "side_question_cancel");

export interface CallMap {
  // Marks the session unread until it is opened again, or read.
  mark_unread: { args: { unread: boolean }; data: { unread: boolean } };
  mute: { args: { muted: boolean }; data: { muted: boolean } };
}
CALL_OPS.push("mark_unread", "mute");

export interface CallMap {
  // Leaves the session out of the home list, the folder tab and search, or brings it back.
  hide: { args: { hidden: boolean }; data: { hidden: boolean } };
}
CALL_OPS.push("hide");

export interface CallMap {
  // Starts signing in to an MCP server, and finishes it with the address the sign-in ended on.
  mcp_authenticate: { args: { server: string }; data: McpAuthStart };
  mcp_oauth_callback: { args: { server: string; url: string }; data: McpServerInfo[] };
}
CALL_OPS.push("mcp_authenticate", "mcp_oauth_callback");

// Keeps what the phone shows of a subagent's transcript or a shell's output current; id names it in "follow" messages.
// after: what the phone holds of the transcript, as for agent_transcript.
export type FollowArgs = { id: string } & ({ kind: "transcript"; agentId?: string; toolUseId?: string; after: TranscriptAfter } | { kind: "output"; taskId: string });

// live: the broker sends changes as they happen; false when it cannot watch, so the phone reads again itself.
// transcript: what changed since `after`; output: the output as it stands.
export interface FollowStart {
  live: boolean;
  transcript?: AgentTranscript;
  output?: TaskOutput;
}

export interface CallMap {
  // Moves a call the turn waits on, a Bash command or a subagent in the foreground, to the background, and the turn goes
  // on. backgrounded: false when it no longer ran in the foreground.
  background: { args: { toolUseId: string }; data: { backgrounded: boolean } };
  follow: { args: FollowArgs; data: FollowStart };
}
CALL_OPS.push("background", "follow");

export interface LiveState {
  // The VS Code wrapper is too old to move calls to the background.
  backgroundUnknown?: boolean;
}

// One image or document of a user message made an upload again, or why it could not be: "unreadable" when it is not one
// the phone attaches, "too_large" past the upload limits.
export type ReattachedFile = { upload: UploadInfo } | { failed: "unreadable" | "too_large" };

// files: in the order the message holds them, as many as one message from the phone carries. gone: the transcript no
// longer holds the message.
export interface ReattachResult {
  files: ReattachedFile[];
  gone?: boolean;
}

// fork_git: the folder call git about the folder a fork of the session starts in. reattach: a message's images and
// documents as uploads, for the message a fork or a rewind puts back in a composer.
export interface CallMap {
  fork_git: { args: Record<string, never>; data: GitFolderInfo };
  reattach: { args: { messageId: string }; data: ReattachResult };
}
CALL_OPS.push("fork_git", "reattach");

// The conversation as a Markdown file, made from the transcript. tools: with a line per tool call; tz: the phone's time
// zone, which the times are written in; lang: the phone's language, which the broker's own words are written in.
export type ExportArgs = {
  tools?: boolean;
  tz?: string;
  lang?: Lang;
};

export interface ExportInfo {
  name: string;
  text: string;
  messages: number;
  // Items left out at the end to keep the file within its limit.
  cut?: number;
}

export interface CallMap {
  export: { args: ExportArgs; data: ExportInfo };
  // Slow: Claude Code reads every transcript of the last seven days.
  usage_causes: { args: Record<string, never>; data: UsageCauses };
}
CALL_OPS.push("export", "usage_causes");

export interface CallMap {
  // Sends text to a session open in another program through its inbox socket; Claude gets it as a message from
  // another session. What becomes of it shows in the transcript, where its message has msgId.
  inbox_send: { args: { text: string; lang?: Lang }; data: { msgId: string } };
}
CALL_OPS.push("inbox_send");

// A file uploaded for the next message (POST /api/upload).
export interface UploadInfo {
  id: string;
  name: string;
  kind: "image" | "pdf" | "text";
  size: number;
}

export type FileKind = "markdown" | "text" | "json" | "csv" | "tsv" | "html" | "image" | "pdf" | "binary" | "folder";

// One entry of a folder a link points to; mtime in ms.
export interface FolderEntry {
  name: string;
  dir: boolean;
  size: number;
  mtime: number;
}

// The most entries a folder shows, and the HTML page's view address: POST .../file/view gives
// /api/view/<key>/<absolute path>, which serves the page and what it loads without the login cookie.
export const FOLDER_MAX = 1000;
export const VIEW_PREFIX = "/api/view/";
// What a page in the viewer's frame may do besides showing itself: run its scripts. It opens no window or dialog and
// starts no download; its links leave through the app.
export const VIEW_SANDBOX = "allow-scripts";

// A file a link in the conversation points to (GET /api/sessions/:id/file); its bytes are at .../file/raw?path=.
// fallback: found by dropping leading ../ ("parent") or by the end of its path ("suffix").
// via: read by the session's Claude Code process or by ccrc itself.
// A folder (kind "folder") comes with its entries, folders first, and more when it holds more than FOLDER_MAX.
export interface FileView {
  path: string;
  name: string;
  size: number;
  kind: FileKind;
  text?: string;
  truncated?: boolean;
  fallback?: "parent" | "suffix";
  via: "claude" | "broker";
  line?: number;
  endLine?: number;
  heading?: string;
  // A file Claude sent: whether it changed after it was sent.
  sent?: { changed: boolean };
  entries?: FolderEntry[];
  more?: boolean;
  // The phone may edit it (GET/PUT …/file/edit).
  edit?: true;
}

// The editor (GET and PUT …/file/edit): a regular UTF-8 text file of at most MAX_EDIT_BYTES, given with LF line ends
// and no byte order mark, which a save puts back as the file had them (crlf, bom), every line end one way also where
// they were mixed (mixed). A save names its base by sha256 and is refused (409 FileChangedReply) once the file on disk
// no longer holds those bytes.
export const MAX_EDIT_BYTES = 1_000_000;

export interface FileBase {
  sha256: string;
  size: number;
  mtime: number;
}

export interface FileEdit {
  path: string;
  name: string;
  text: string;
  base: FileBase;
  crlf?: true;
  bom?: true;
  mixed?: true;
}

export interface FileSave {
  base: string;
  text: string;
}

// disk: what the file holds now, when it is still text the editor takes. A file no longer there answers 404 instead.
export interface FileChangedReply {
  error: "changed";
  disk?: { text: string; base: FileBase };
}

// What a file being edited is watched for (watch_files) and what is told of it (file_changed). sessionId: the place is
// that session's conversation, else home. sha256: the base the window holds. lines: the lines that differ from that
// base; by: a session's Claude Code wrote it so (Write, Edit, MultiEdit, NotebookEdit).
export interface WatchedFile {
  sessionId?: string;
  path: string;
  sha256: string;
}

export interface FileChange {
  sessionId?: string;
  path: string;
  base?: FileBase;
  gone?: true;
  lines?: number;
  by?: "claude";
}

export const WATCH_MAX = 8;

// What a version of a file kept by ccrc was replaced by: a save, the undo of a save, a merged save, a version put back
// from the history, or a temporary session's change applied.
export type VersionWhy = "save" | "undo" | "merge" | "restore" | "apply";

// Each file keeps its last HISTORY_MAX versions for HISTORY_DAYS; all files together keep HISTORY_BYTES, the oldest
// versions going first.
export const HISTORY_MAX = 20;
export const HISTORY_DAYS = 30;
export const HISTORY_BYTES = 100 * 1024 * 1024;

// lines: the lines that differ from the file now; none when the version is no text the editor takes.
export interface FileVersion {
  id: string;
  at: number;
  size: number;
  why: VersionWhy;
  lines?: number;
}

// A file's history (GET …/file/history): the versions ccrc kept as it replaced the file, newest first, and the one git
// holds at HEAD when git tracks the file; base: the file now, which putting a version back names.
export interface FileVersions {
  path: string;
  base: FileBase;
  versions: FileVersion[];
  head?: { size: number; lines?: number };
}

// One version's text, when it is UTF-8 text of at most MAX_EDIT_BYTES.
export interface VersionText {
  size: number;
  text?: string;
}

// Deleting moves a file or folder to ccrc's trash for TRASH_DAYS. kind link: a symbolic link, which moves as itself.
export const TRASH_DAYS = 7;

export type ItemKind = "file" | "folder" | "link";

export interface TrashItem {
  id: string;
  path: string;
  kind: ItemKind;
  size?: number;
  files?: number;
  folders?: number;
  at: number;
  device?: string;
}

// The trash at a place (GET …/files/trash): what was deleted from where the place's rule opens now, newest first. due:
// the home folder's would show too once this remote device confirms its passkey again, which ?home=1 asks for.
export interface TrashList {
  items: TrashItem[];
  due?: true;
}

// What a folder holds, counted up to ITEM_SHOW entries (more: past them), for the sheet that asks before deleting it.
export const ITEM_SHOW = 10_000;

export interface ItemSurvey {
  kind: ItemKind;
  files?: number;
  folders?: number;
  more?: true;
}

// A file or folder made, renamed or brought back, by its path now; id: the trash entry a deletion made.
export interface ItemDone {
  path: string;
  name: string;
  id?: string;
}

// The file explorer (GET /api/sessions/:id/files/... over a conversation, /api/home/files/... from home). A page of a
// folder holds at most LIST_PAGE entries, folders first in natural order; a folder holding more than LIST_SCAN names
// lists the first of them. A search gives at most SEARCH_MAX hits within SEARCH_MS.
export const LIST_PAGE = 2000;
export const LIST_SCAN = 20_000;
export const SEARCH_MAX = 200;
export const SEARCH_MS = 5000;

// git: changed (M), added (A) or not tracked yet (U); a folder takes what lies under it. ignored: .gitignore leaves it
// out. link: a symbolic link; away: it leads outside what opens here, or nowhere, so it shows and does not open; slow:
// the mount it leads onto does not answer. fixed: the phone neither renames nor deletes it, nor shows its history.
export interface ListEntry {
  name: string;
  dir: boolean;
  size: number;
  mtime: number;
  link?: true;
  away?: true;
  slow?: true;
  ignored?: true;
  git?: "M" | "A" | "U";
  fixed?: true;
}

// next: where the following page starts; capped: the folder holds more names than the explorer reads; make: the phone
// may make files and folders in it.
export interface FolderListing {
  path: string;
  entries: ListEntry[];
  total: number;
  next?: number;
  capped?: true;
  repo?: true;
  make?: true;
}

// The folders the explorer starts from: the session's own (start, where it last worked, Claude Code's additional
// directories) or, from home, the roots new sessions start in; then the file roots, and the home folder when this device
// may open it all (due: after a passkey check).
export interface FilePlaces {
  folders: { path: string; kind: "start" | "latest" | "added" | "root" }[];
  more: { path: string; kind: "fileRoot" | "home"; due?: true }[];
}

// A search hit: a file by its name, or a line holding the text.
export interface FileHit {
  path: string;
  line?: number;
  text?: string;
}

// more: hits were left out past SEARCH_MAX; slow: the search stopped at SEARCH_MS.
export interface FileSearch {
  hits: FileHit[];
  more?: true;
  slow?: true;
}

// dialog: a confirmation Claude Code asks for outside a tool call (dialog says which and what it shows).
// elicitation: input an MCP server asks the user for.
export type PendingKind = "permission" | "question" | "plan" | "dialog" | "elicitation";

// A dialog as the phone draws it. Refusal: the model refused the message; the user goes on with the fallback model or
// edits the message for another try. Auto fallback: auto mode's classifier now runs billed requests; the user goes on or
// stops the turn. Credits: a model runs on usage credits, which the phone never agrees to. Peer hold: a message from
// another session waits outside Claude until someone delivers or drops it (from and fromName are the sender's own
// claims; always: the narrowest "always deliver" that covers the sender; bypass: this session runs commands unasked;
// preview: the sender's words, untrusted, when Claude Code shows them).
export type DialogInfo =
  | { kind: "refusal_fallback_prompt"; model: string; fallback: string; category?: string }
  | { kind: "auto_mode_server_fallback"; title?: string; paragraphs: string[]; helpUrl?: string; gateway?: string }
  | { kind: "fable_overage_consent_prompt"; model?: string; enabled: boolean; balanceCents?: number; currency?: string }
  | { kind: "peer_message_hold"; from: string; fromName?: string; cause?: PeerHoldCause; canDeliver: boolean; always?: "mine" | "anyone"; bypass?: boolean; preview?: { text: string; whole: boolean } };

export type PeerHoldCause = "explicit-setting" | "managed-setting" | "repo-setting" | "invalid-setting" | "bypass-default" | "mode-mismatch" | "no-mode-asserted";

export type ElicitFormat = "email" | "uri" | "date" | "date-time";

export interface ElicitOption {
  value: string;
  title: string;
}

// One field of the form an MCP server asks to have filled. choice: one of the options; multi: any number of them.
export type ElicitField = { key: string; title?: string; description?: string; required: boolean } & (
  | { type: "string"; format?: ElicitFormat; minLength?: number; maxLength?: number; default?: string }
  | { type: "number" | "integer"; minimum?: number; maximum?: number; default?: number }
  | { type: "boolean"; default?: boolean }
  | { type: "choice"; options: ElicitOption[]; default?: string }
  | { type: "multi"; options: ElicitOption[]; minItems?: number; maxItems?: number; default?: string[] }
);

export type ElicitValue = string | number | boolean | string[];

// url: a page the user opens and finishes there instead of a form. unsupported: the form has fields the
// phone cannot fill, so it can only be declined or cancelled.
export interface ElicitInfo {
  server: string;
  message: string;
  mode: "form" | "url";
  url?: string;
  title?: string;
  description?: string;
  fields?: ElicitField[];
  unsupported?: boolean;
}

export interface PendingRequest {
  id: string;
  kind: PendingKind;
  toolName: string;
  title?: string;
  description?: string;
  decisionReason?: string;
  blockedPath?: string;
  input: Record<string, unknown>;
  // Offered by Claude Code for "allow and don't ask again" (for example a session-wide mode switch).
  suggestions?: unknown[];
  allowAlways: boolean;
  // Claude Code allows this answer only where the session is open.
  localOnly?: boolean;
  // The auto-mode classifier blocked the call and handed it to a person: allow or deny, never a lasting rule.
  personOnly?: boolean;
  // The answer must not be an approval by a stray tap.
  defaultToNo?: boolean;
  // A string of the input, such as a command, is longer than the phone is sent: input holds its start, and the phone may
  // deny the request, not allow it.
  commandClipped?: boolean;
  elicitation?: ElicitInfo;
  dialog?: DialogInfo;
  // The task id of the subagent that asks, when one does.
  agentId?: string;
  // The id of the tool call that asks, when Claude Code gives one.
  toolUseId?: string;
}

// choice: one of the dialog's own answers (dialogs.ts), or "cancel" to close it as Claude Code's default.
export type Answer =
  | { kind: "permission"; decision: "allow" | "allow_always" | "deny"; message?: string }
  | { kind: "question"; answers: Record<string, string> }
  | { kind: "plan"; decision: "auto" | "acceptEdits" | "default" | "keep_planning"; feedback?: string }
  | { kind: "elicitation"; action: "accept" | "decline" | "cancel"; content?: Record<string, ElicitValue> }
  | { kind: "dialog"; choice: string };

export interface ModelOption {
  value: string;
  resolved?: string;
  label: string;
  description?: string;
  efforts?: EffortName[];
  // Whether Claude Code offered Ultracode with this model in an earlier session; absent when not known.
  ultracode?: boolean;
  // Whether the model runs in Fast mode, and whether its Thinking can be turned off; absent when not known.
  fast?: boolean;
  thinkingOff?: boolean;
}

// How the Claude Code processes the broker starts sign in (the brokerSessions setting), and whether one may start now:
// not when it is "off", nor "apiKey" without a key.
export interface BrokerSessionsInfo {
  mode: "off" | "apiKey" | "subscription";
  ready: boolean;
}

export const LIMIT_TYPES = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "seven_day_overage_included", "overage"] as const;
export type LimitType = (typeof LIMIT_TYPES)[number];

// An API request of the turn that failed and that Claude Code sends again by itself: which retry it is, of how many, and
// when it goes out (ms). limit: it waits for a usage limit, which can reset later than that.
export interface RetryInfo {
  attempt?: number;
  max?: number;
  at?: number;
  limit?: { type?: LimitType; resetsAt?: number };
}

export interface LiveState {
  sessionId: string;
  cwd: string;
  title?: string;
  state: SessionState;
  host?: string;
  busy: boolean;
  model?: string;
  // The model that wrote the latest reply, as the API named it. swapped: a model's safeguards moved the session from
  // that model to another, and every reply since came from the other.
  answered?: string;
  swapped?: { from: string; to: string };
  permissionMode?: string;
  effort?: string;
  ultracode?: boolean;
  ultracodeAvailable?: boolean;
  outputStyle?: string;
  // The VS Code wrapper is too old to report the applied model, effort and ultracode state.
  appliedUnknown?: boolean;
  context?: ContextGauge;
  start?: StartSettings;
  costUsd?: number;
  closedReason?: string;
  tasks?: TaskInfo[];
  folderMissing?: boolean;
  // A session whose worktree is gone starts again here, the folder it was made from.
  resumeIn?: string;
  // In the order Claude Code takes them in.
  queued?: QueuedMessage[];
  // Claude Code's guess at the next message, after a turn and until a message goes in.
  suggestion?: string;
  retry?: RetryInfo;
  // Fast mode as Claude Code last reported it, with its reason when it cannot run; fastWanted: a change asked for here
  // that no report has confirmed yet; fastCredits: the usage credits ran out.
  fastMode?: "off" | "on" | "cooldown";
  fastReason?: string;
  fastWanted?: boolean;
  fastCredits?: boolean;
  // Thinking as the broker knows it; absent when it cannot know.
  thinking?: boolean;
  // The VS Code wrapper is too old to change Fast mode and Thinking, or to pass side questions on.
  optionsUnknown?: boolean;
  sideUnknown?: boolean;
  cache?: PromptCache;
  // Changes whenever the session's "/" command list does, so the phone asks for it again.
  commands?: string;
  // A session open in another program that takes messages from here (inbox_send).
  inbox?: InboxInfo;
  // A session open in another program waits for an answer there; terminal: the ccrc terminal that program runs in.
  waitingFor?: OutsideWait;
  terminal?: string;
}

// The longest text a message, a new session's or a fork's first message or one to another session may have, as a
// string's length counts it. A page's WebSocket message of more UTF-8 bytes than MAX_WS_BYTES closes its connection (1009).
export const MAX_TEXT = 100_000;
export const MAX_WS_BYTES = 512 * 1024;
// The longest side question (/btw), as the wrapper takes it.
export const QUESTION_MAX = 10_000;

export type ClientMsg =
  | { t: "take_window" }
  // focus: an item to include, when it lies before the latest items a snapshot holds. from: the first item the phone
  // holds, for a snapshot that keeps holding from there. keep: the items the phone reads, the top one first, for this
  // snapshot to include the first of them the conversation still has.
  | { t: "view"; sessionId: string | null; focus?: string; from?: string; keep?: string[] }
  // attachments: ids from POST /api/upload, sent before the text as Claude Code content blocks. id: the page's name for
  // the message, which it sends again with it after a reconnect; a broker with the "sent" capability takes it once and
  // answers sent, or an error with sendId.
  | { t: "send"; sessionId: string; text: string; attachments?: string[]; id?: string }
  // draftId: the phone's name for the start, returned with session_started or an error about it.
  | {
      t: "new_session";
      cwd: string;
      text: string;
      model?: string;
      mode?: PermissionModeName;
      effort?: EffortName;
      ultracode?: boolean;
      fast?: boolean;
      thinking?: boolean;
      attachments?: string[];
      draftId?: string;
      worktree?: WorktreeChoice;
      temp?: TempRequest;
    }
  | { t: "answer"; sessionId: string; requestId: string; answer: Answer }
  | { t: "interrupt"; sessionId: string }
  | { t: "set_mode"; sessionId: string; mode: PermissionModeName }
  | { t: "set_model"; sessionId: string; model: string }
  | { t: "set_effort"; sessionId: string; effort: EffortName }
  | { t: "set_ultracode"; sessionId: string; on: boolean }
  | { t: "set_fast"; sessionId: string; on: boolean }
  | { t: "set_thinking"; sessionId: string; on: boolean }
  | { t: "release"; sessionId: string }
  | { t: "call"; id: number; sessionId: string; op: CallOp; args?: Record<string, unknown> }
  | { t: "call"; id: number; cwd: string; op: FolderOp; args?: Record<string, unknown> }
  // Whether the page is in front, so the broker knows when to notify instead.
  | { t: "visibility"; visible: boolean }
  // The files the window edits now, all of them each time (at most WATCH_MAX); file_changed tells of each.
  | { t: "watch_files"; files: WatchedFile[] }
  // The phone no longer shows what it followed.
  | { t: "unfollow"; id: string }
  // The page could not add a stream message to the text it shows: the next one carries the whole text.
  | { t: "stream_whole"; sessionId: string }
  // The conversation list moved more than a screen by nothing the user did (list_bottom: reached its bottom so, from older
  // pages): what moved it, how far toward its end, its place, height and items before and after, its own height, its
  // state and last happenings as [what, ms before, times, number?]. Sent only to a broker that names "diag", which logs it.
  // page: the page's scroll and the visible area's top and height; back: times the list went back where the page put it,
  // kept: whether it stayed. field_hidden: the field typed into stood off px below (negative: above) the visible area.
  | {
      t: "diag";
      what: "list_moved";
      why: string;
      moved: number;
      top: number[];
      height: number[];
      items: number[];
      view: number;
      page?: number[];
      back?: number;
      kept?: boolean;
      flags: string;
      trail: [string, number, number, number?][];
    }
  | { t: "diag"; what: "list_bottom"; why: string; gap: number; height: number[]; items: number[]; view: number; flags: string; trail: [string, number, number][] }
  | { t: "diag"; what: "field_hidden"; why: string; off: number; page: number[]; view: number; flags: string; trail: [string, number, number, number?][] }
  // nav: the history around a notification's tap as it opened a conversation, a back left it or a step forward came
  // back (NavNote in web/src/nav.ts): the Navigation API's count and place, the entries it does not list, what the
  // listed ones before the page's own are; age, ago, waited: ms of the page, since the tap, of the worker's wait.
  | {
      t: "diag";
      what: "nav";
      why: "open" | "back" | "return";
      how: string;
      length: number;
      entries: number[];
      hidden: number;
      lead: string;
      age: number;
      ago?: number;
      waited?: number;
      flags: string;
      trail: [string, number, number, number?][];
    }
  | { t: "ping" };

// Items a snapshot leaves out between a far-back focused part and the latest items, which start at `before`.
export interface SnapshotGap {
  before: string;
  skipped: number;
}

// The latest part of the conversation, or a focused part and the latest one with a gap between. earlier: the agent and
// to-do calls among the items left out, in order, the last `earlierInGap` of them from the gap.
export interface SnapshotPart {
  items: DisplayItem[];
  hasMore: boolean;
  gap?: SnapshotGap;
  earlier?: DisplayItem[];
  earlierInGap?: number;
}

// The meta tag in the web app's index.html that names its build, which the broker says in ready for the page to compare.
export const BUILD_META = "ccrc-build";
// What a broker does beyond one that names nothing in ready. sent: it takes a send with an id once and answers it.
// diag: it logs what the page reports of its own screen.
export const PHONE_CAPS = ["sent", "diag"];
// What a page does beyond one that names nothing in /ws?c= (comma separated). stream_add: it takes a stream message as
// text added to the stream it shows.
export const PAGE_CAPS = ["stream_add"];

export type ServerMsg =
  // build: the web app the broker serves now. A page leaves alone what it does not know of caps.
  | { t: "ready"; build?: string; caps?: string[] }
  | { t: "window_conflict" }
  | { t: "window_taken" }
  | { t: "lease_revoked"; reason: string }
  | ({ t: "snapshot"; sessionId: string; pending: PendingRequest[]; state: LiveState } & SnapshotPart)
  // prev: the item before it in the conversation, null for the first; absent from a broker that does not say.
  | { t: "item"; sessionId: string; item: DisplayItem; prev?: string | null }
  | { t: "stream"; sessionId: string; text: string; thinking: boolean }
  // To a page with stream_add, a stream whose text the page shows the first `at` characters of: `add` goes after them.
  | { t: "stream"; sessionId: string; at: number; add: string; thinking: boolean }
  | { t: "pending_add"; sessionId: string; request: PendingRequest }
  | { t: "pending_remove"; sessionId: string; requestId: string }
  | { t: "state"; sessionId: string; state: LiveState }
  | { t: "session_started"; sessionId: string; draftId?: string }
  | { t: "sessions_changed" }
  // What /api/options gives changed: the folders new sessions may start in, or how broker sessions sign in.
  | { t: "options_changed" }
  // What /api/me tells of the login changed while the broker runs (`ccrc passwd`, leaseIdleMinutes, passkeyHours, the
  // first passkey or the last one gone): the window asks it again.
  | { t: "login_changed" }
  // How many terminals the host holds and how many of them run (their shell has not ended), whether terminals are on for
  // the window's device and where each was opened (term/protocol.ts), each time that changes and to each window as it
  // becomes the one in use.
  | ({ t: "terminals_changed" } & TermOverview)
  // A file the window watches no longer holds the base it named.
  | ({ t: "file_changed" } & FileChange)
  | { t: "error"; message: string; sessionId?: string; draftId?: string; sendId?: string }
  // The send with this id reached its session.
  | { t: "sent"; id: string }
  | { t: "call_result"; id: number; ok: boolean; data?: unknown; error?: string }
  // A change in what the phone follows: the transcript since `base`, where the broker's last word left it, or the output
  // as it stands. follow_end: the broker no longer watches it.
  | { t: "follow"; sessionId: string; id: string; base?: { count: number; lastId: string }; transcript?: AgentTranscript; output?: TaskOutput }
  | { t: "follow_end"; sessionId: string; id: string }
  // How a long call is going: Claude Code took the side question up, or retries the API after an error.
  | { t: "call_progress"; id: number; status: "started" | "retry"; attempt?: number; maxRetries?: number; retryInMs?: number }
  | { t: "pong" };

// A temporary session (sessions/temp-session.ts): Claude Code starts in an empty folder of the session's own, reads none
// of the user's settings, instructions or memory unless asked to, writes nowhere else, and goes with its whole folder when
// ended or at the next boot. A chip names a set of rules; "custom" takes them one by one from the request.
export type TempChip = "isolated" | "memory" | "tryout" | "custom";
// What it may read besides its own folder: nothing, or the folders given.
export type TempRead = "temp" | "allow";
// A folder given to it: read where it lies, or tried out, the session's changes going to a layer of its own laid over
// the folder at the same path while the folder itself stays as it was. Tryout needs user namespaces (TempAvailability).
// as: the path a folder read was given by, when it reaches the folder through a link, which the session reads it by too.
export interface TempFolder {
  path: string;
  mode: "read" | "tryout";
  as?: string;
}

// new_session's temp. folders: "memory" reads them, "tryout" tries out the first, "custom" as each says. block: paths or
// file names the session may not read, beside those always blocked (secrets, the sign-in, Claude Code's and ccrc's
// folders); keep: false turns off one of the blocks that are on unless turned off (HANDOFF.md files, memory folders),
// for custom only. memory "copy": the user's instructions and
// the folders' instructions and memory go in as copies the session may change, the originals staying as they are.
// place: where the session's folder and layers are kept, in memory (default) or on disk for large work.
export interface TempRequest {
  chip: TempChip;
  folders?: TempFolder[];
  read?: TempRead;
  block?: string[];
  keep?: { handoff?: boolean; memory?: boolean };
  memory?: "none" | "copy";
  mcp?: boolean;
  net?: boolean;
  erase?: "end" | "reboot";
  place?: "memory" | "disk";
}

// The rules a temporary session runs by, as the broker settled them: folders by their real paths, blocked as the rule
// sheet lists them (paths, and file names blocked in every folder it reads, in any case). gitHidden: folders whose git
// keeps a blocked or secret file, so their .git is hidden too and git does not work in them.
export interface TempRules {
  chip: TempChip;
  read: TempRead;
  folders: TempFolder[];
  blocked: string[];
  memory: "none" | "copy";
  mcp: boolean;
  net: boolean;
  erase: "end" | "reboot";
  place: "memory" | "disk";
  gitHidden?: string[];
}

// A temporary session's mark in the list and in its live state. full: its folder outgrew the space it may use, and the
// turn was stopped.
export interface TempMark {
  chip: TempChip;
  erase: "end" | "reboot";
  full?: boolean;
}

export interface SessionSummary {
  temp?: TempMark;
}

export interface LiveState {
  temp?: TempMark;
}

// The rule sheet: the rules, the session's own folder, the bytes and files it holds, how much it may hold and how much
// the place it is kept has left, whether Claude Code runs, and the folders of programs its commands read (the broker's
// Node and the home folder's folders on its PATH).
export interface TempInfo extends TempRules {
  work: string;
  used: number;
  files: number;
  limit: number;
  free: number;
  createdAt: number;
  running: boolean;
  tools: string[];
}

// What /api/options says of temporary sessions on this machine: whether one can start at all (Claude Code's command
// sandbox), whether folders can be tried out, why not (a line in English, and a code the phone words), and the free
// bytes of each place.
export interface TempAvailability {
  sandbox: boolean;
  tryout: boolean;
  why?: { sandbox?: string; tryout?: string };
  code?: { sandbox?: TempWhy; tryout?: TempWhy };
  free: { memory: number; disk: number };
}

// Why temporary sessions or tried-out folders do not work here: a program is not installed (bwrap, socat or unshare),
// unshare is older than util-linux 2.38, AppArmor keeps programs from making user namespaces, the system has none,
// overlay does not mount in one, it is not Linux, or another failure.
export type TempWhy = "missing" | "old_unshare" | "apparmor" | "no_userns" | "no_overlay" | "not_linux" | "failed";

// A file of the session's own folder, path relative to it; link: a symbolic link, which is never copied out; sensitive:
// a file that makes programs run or decides what they may do (as TempChange's), shown with a warning.
export interface TempFile {
  path: string;
  size: number;
  link?: boolean;
  sensitive?: boolean;
}

// A file a tried-out folder holds otherwise than the original, path relative to the folder. ignored: the folder's git
// ignores it (build output); sensitive: a file that makes programs run or decides what they may do (settings, hooks,
// .envrc), shown with a warning; link: a symbolic link, which is never applied; originalChanged: the original was
// changed after the session started, so applying would overwrite that change.
export interface TempChange {
  layer: number;
  folder: string;
  path: string;
  change: "added" | "changed" | "deleted";
  size?: number;
  ignored?: boolean;
  sensitive?: boolean;
  link?: boolean;
  originalChanged?: boolean;
}

// One changed file as text before and after; binary or tooLarge leave the text out.
export interface TempDiff {
  path: string;
  change: TempChange["change"];
  before?: string;
  after?: string;
  binary?: boolean;
  tooLarge?: boolean;
  originalChanged?: boolean;
}

// What a copy or an apply did: the paths done, and the ones refused with why ("original_changed", "link", "exists",
// "not_found", "invalid", "git", "failed").
export interface TempDone {
  done: string[];
  refused: { path: string; why: string }[];
}

export interface CallMap {
  // The rule sheet of a temporary session.
  temp_info: { args: Record<string, never>; data: TempInfo };
  // Stops its Claude Code; erase (by default when its rules say "end") removes its folder, layers and transcript too.
  temp_end: { args: { erase?: boolean }; data: { erased: boolean } };
  // The files of its own folder (git's own folders left out), which GET /api/sessions/:id/file?path=…&download=1 hands to
  // the phone.
  temp_files: { args: Record<string, never>; data: { files: TempFile[]; truncated?: boolean } };
  // The calls below take files out of the session, so they answer only once its Claude Code has stopped (temp_end with
  // erase false, or after the session ended); while it runs they fail with "stop the temporary session first".
  // Copies files of its own folder into a folder the phone may open (a file root or a folder new sessions start in).
  temp_copy: { args: { paths: string[]; to: string; overwrite?: boolean }; data: TempDone };
  // The changes of its tried-out folders, one file's diff, applying files to the original, and a patch of them.
  temp_changes: { args: Record<string, never>; data: { changes: TempChange[]; truncated?: boolean } };
  temp_diff: { args: { layer: number; path: string }; data: TempDiff };
  temp_apply: { args: { layer: number; paths: string[]; force?: boolean }; data: TempDone };
  temp_patch: { args: { layer: number; paths: string[] }; data: { patch: string; skipped: string[] } };
}
CALL_OPS.push("temp_info", "temp_end", "temp_files", "temp_copy", "temp_changes", "temp_diff", "temp_apply", "temp_patch");
// temp_sessions: new_session takes temp, and the calls above answer.
PHONE_CAPS.push("temp_sessions");
// terminal: /api/terminals and /ws/term answer (term/protocol.ts), and terminals_changed is sent.
PHONE_CAPS.push("terminal");
