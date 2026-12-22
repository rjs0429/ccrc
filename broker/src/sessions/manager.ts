import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import type { ModelInfo, SDKSessionInfo } from "@anthropic-ai/claude-agent-sdk";
import { readApiKey } from "../api-key.ts";
import type { Audit } from "../audit.ts";
import { ClaudeCli, type CliChoice } from "../claude-cli.ts";
import { ClaudeSettings, claudeSettingsFile } from "../claude-settings.ts";
import { brokerSessionsOf, paths, writeFileAtomic, type Config } from "../config.ts";
import { fileRootPath, fileRootUnused } from "../file-roots.ts";
import { isLang, type Lang } from "../lang.ts";
import { guarded, lineKind } from "../link/guard.ts";
import type { Hello, WorkingSession } from "../link/protocol.ts";
import type { Link } from "../link/server.ts";
import type { ClaudeNotice } from "../push/rules.ts";
import {
  PERMISSION_MODES,
  type CallOp,
  type FolderOp,
  type ContextGauge,
  type DisplayItem,
  type EffortName,
  type BrokerSessionsInfo,
  type ExportInfo,
  type ForkResult,
  type GitFolderInfo,
  type InboxInfo,
  type LiveState,
  type ModelOption,
  type PendingRequest,
  type PermissionModeName,
  type RewindConversationResult,
  type RewindResult,
  type ServerMsg,
  type SessionSummary,
  type GitChanges,
  type SideAnswer,
  type SideTurn,
  type SnapshotPart,
  type StartSettings,
  type TempAvailability,
  type UsageCauses,
  type UsageInfo,
  type WorktreeChoice,
  type WorktreeRemoved,
  type WorktreeSeen,
  type WorktreeStatus,
} from "../protocol.ts";
import { cleanTitle } from "../titles.ts";
import { groupFolder, worktreeBranch, worktreeNameProblem, worktreeOf, worktreePath } from "../worktree-names.ts";
import { HOLD_TEXT, envLang, holderKind } from "../wrapper/hold.ts";
import { CONTINUE_ENV, TurnStore } from "../wrapper/turns.ts";
import { vscodeChat, type VscodeChat } from "../wrapper/vscode.ts";
import { ArchiveStore, transcriptIds } from "./archive-store.ts";
import { BrokerSession, probeModels, probeUsage, probeUsageCauses, probeWindow, type StartOptions } from "./broker-session.ts";
import { SessionCatalog } from "./catalog.ts";
import { lastCommands, rememberCommands } from "./commands.ts";
import { ContextWindows, exactModel, gauge, lastModelId, lastUsage, widened, type ContextWindow } from "./context-gauge.ts";
import { copyTitle } from "./copies.ts";
import type { ContentBlock, SessionCore, SideProgress } from "./core.ts";
import { writeTitle } from "./custom-title.ts";
import { exportMarkdown, timeZone } from "./export.ts";
import { additionalDirectoriesOf } from "./file-read.ts";
import { searchFiles } from "./files.ts";
import { folderReal, folderState, knownFolder, remoteMount, remoteUnder, type FolderState } from "./folder-state.ts";
import { brokerChanges, claudeChanges } from "./git-changes.ts";
import { repoDir } from "./git-repos.ts";
import { forkPoint, lastCwd, loadHistory, projectDirName, transcriptPath, transcriptTitle, turnPoint } from "./history.ts";
import { inboxInfo, inboxLine, inboxToken, inboundSetting, lastPermissionMode, postToInbox, usableSocket } from "./inbox.ts";
import { liveProcesses, type LiveProcess } from "./live.ts";
import { fastEnded, modelCaps } from "./model-caps.ts";
import type { TurnEnd } from "./outcome.ts";
import { OutsideWaits, type OutsideWaitInfo } from "./outside.ts";
import { historyFind, historyPage, snapshotPart } from "./pages.ts";
import { paced } from "./paced.ts";
import { lastCache } from "./prompt-cache.ts";
import { ReadQueue } from "./read-queue.ts";
import { MODEL_NAME, StartStore } from "./start-store.ts";
import { SentIndex, sentCall, type SentCall } from "./sent-files.ts";
import { SessionCwds } from "./session-cwd.ts";
import { agentChanges, agentItem, agentTranscript, transcriptFile as agentFile, workflowAgents } from "./subagents.ts";
import { UltracodeModels } from "./ultracode-models.ts";
import { UnreadStore } from "./unread-store.ts";
import { VscodeArchive } from "./vscode-archive.ts";
import { belowTop, gitFolderInfo, removeWorktree, uncommitted, worktreeState, worktreeStatus, worktreeTarget, type WorktreeTarget } from "./worktrees.ts";
import { WrappedSession } from "./wrapped.ts";
import { claudeSignInDir, tempPaths } from "../paths.ts";
import { isSecretPath } from "./secret-paths.ts";
import { applyLayer, copyOut, layerChanges, layerDiff, layerPatch, listFiles, safeRelative, type Layer } from "./temp-layers.ts";
import { FOLDERS_MAX as TEMP_FOLDERS_MAX, TempError, TempSessions, freeBytes, gitHiddenFolders, remoteInstructions, remoteMemory, tempRules, type TempEntry } from "./temp-session.ts";

const CATALOG_MS = 3000;
// How often, and for how long, a session that starts waiting before the list has it is looked for.
const FIND_EVERY_MS = 1000;
const FIND_MS = 30_000;
// The error a start the brokerSessions setting refuses fails with, alone when the setting is "off".
export const BROKER_SESSIONS_OFF = "broker_sessions_off";

type LaunchEnv = Record<string, string | undefined>;
const EXACT_KEEP = 500;
const SWEEP_MS = 60_000;
const WATCH_INTERVAL_MS = 2000;
const REREAD_PACE = 3;
// Handing a session to VS Code: how long the broker's running turn may go on before it is interrupted (for a wrapper that
// cannot continue it), how long its tool calls may run before they are cut short (for one that can), and how long to wait
// for any other process that still holds the session to end. A resting tab answers at once whether it hands the session over.
const HANDOFF_TURN_MS = 10_000;
const HANDOFF_TOOL_MS = 15_000;
const HANDOFF_OTHER_MS = 9_000;
const HAND_OVER_ASK_MS = 3000;
// How long a VS Code that left in the middle of a turn has to open the session again, as a window reload does, before
// the broker runs the turn on.
const LEFT_WAIT_MS = 20_000;
const EARLY_LINES_MAX = 500;
const ATTACH_READS = 2;
const ENDED_KEEP_MS = 10 * 60_000;
const CRASHED_KEEP_MS = 24 * 3600_000;
const USAGE_KEEP_MS = 30_000;
const CAUSES_KEEP_MS = 5 * 60_000;
// A model whose window could not be asked is asked again after this long.
const PROBE_RETRY_MS = 60_000;
// How long a call waits for a process of this broker that is closing to end.
const CLOSING_WAIT_MS = 3000;
// Making a worktree may first fetch origin's default branch, then check the files out.
const WORKTREE_START_MS = 60_000;
// A fork: how long Claude Code may take to start on the copy, to name it and to show the name in its transcript, how long
// the same request gets the same fork, and how much of the original's title the name keeps.
const FORK_START_MS = 60_000;
const FORK_NAME_MS = 30_000;
const FORK_WRITTEN_MS = 3000;
const FORK_KEEP_MS = 10 * 60_000;
const FORK_TITLE_MAX = 120;
// How a side question asked with an id ended is kept this long, for the phone that lost its connection while it waited.
const SIDE_KEEP_MS = 10 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EFFORT_NAMES = new Set<unknown>(["low", "medium", "high", "xhigh", "max"]);
// How a Claude Code without rewind_conversation answers it.
const UNSUPPORTED = /^Unsupported control request subtype/;
// How often a running temporary session's space is measured, and how long it may take to start before it is erased.
const TEMP_WATCH_MS = 15_000;
const TEMP_START_MS = 60_000;
// The permission mode a temporary session runs in when none was chosen.
const TEMP_MODE: PermissionModeName = "acceptEdits";
// What a temporary session does not do: nothing of it goes to a store, a copy or another program.
const TEMP_REFUSED = new Set<CallOp>(["archive", "hide", "mute", "fork", "export", "worktree_remove", "inbox_send"]);
// What only its running Claude Code answers for it: once stopped, the broker would read the original folders instead.
const TEMP_RUNNING_ONLY = new Set<CallOp>(["git_changes", "agent_changes"]);
// What takes files out of it, only once nothing of the session runs.
const TEMP_TAKES = new Set<CallOp>(["temp_copy", "temp_changes", "temp_diff", "temp_apply", "temp_patch"]);
const TEMP_COPY_MAX = 500;
// The free space under which a place counts as full for the temporary sessions in it.
const TEMP_FREE_LEAST = 64 * 1024 * 1024;

export interface ManagerTiming {
  handoffTurnMs: number;
  handoffToolMs: number;
  handoffOtherMs: number;
  leftWaitMs: number;
  handOverAskMs: number;
  probeRetryMs: number;
  worktreeStartMs: number;
}

// A fork's first message, if any, starts it at once. worktree: the name of the worktree it runs in.
export interface ForkRequest {
  id: string;
  before?: string;
  text?: string;
  blocks?: ContentBlock[];
  name?: string;
  worktree?: string;
}

export type Snapshot = SnapshotPart & { pending: PendingRequest[]; state: LiveState };

// How a VS Code launch that resumes a session starts: on the session, or on a copy of it beside `holder` (live.ts's name
// for the process that kept it), with what its tab is told and the copy's name; continue: on the turn the session's last
// process was cut in.
interface Claim {
  fork: boolean;
  holder?: string;
  title?: string;
  notice?: string;
  continue?: boolean;
}

function titleOf(info: SDKSessionInfo): string {
  return info.customTitle || info.summary || info.firstPrompt || "";
}

// A fork is named as VS Code names one: the original's name on one short line, then " (fork)". A name given for it
// stands instead, as Claude Code's /branch takes one.
function forkTitle(title: string, name = ""): string {
  return cleanTitle(name) || `${[...cleanTitle(title)].slice(0, FORK_TITLE_MAX).join("").trim()} (fork)`.trim();
}

const failed = (e: unknown): RewindResult => ({ canRewind: false, error: e instanceof Error ? e.message : String(e) });

function within(dir: string, root: string): boolean {
  const rel = path.relative(root, dir);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The inbox socket of a session open elsewhere, when ccrc can use it.
const inboxOf = (l: LiveProcess): string | undefined => (l.inbox && usableSocket(l.inbox) ? l.inbox : undefined);

function isFolder(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

// Claude Code starts in the session's working folder, so a session whose folder is gone or does not answer cannot start.
async function usable(dir: string, state?: FolderState): Promise<void> {
  const s = state ?? (await folderState(dir));
  if (s === "missing") throw Error(`working folder is missing: ${dir}`);
  if (s === "slow") throw Error(`working folder is not responding: ${dir}`);
}

// The project folder a session's transcript was moved to, when it no longer lies under the one of its cwd.
function movedTo(sessionId: string, cwd: string): string | undefined {
  const file = transcriptPath(sessionId, cwd);
  const dir = file ? path.basename(path.dirname(file)) : undefined;
  return dir && dir !== projectDirName(cwd) ? dir : undefined;
}

// Claude Code resumes a session from the project folder of its cwd. A transcript that was moved to
// another project folder resumes from the known folder whose name matches where the file now is.
function resumeIn(cwd: string, moved: string | undefined, infos: SDKSessionInfo[]): string {
  return (moved && infos.find((i) => i.cwd && projectDirName(i.cwd) === moved)?.cwd) || cwd;
}

// A session whose worktree is gone starts again in the folder it was made from, and Claude Code goes on there.
async function worktreeOrigin(sessionId: string, cwd: string): Promise<string | undefined> {
  const wt = worktreeOf(cwd);
  if (!wt) return undefined;
  const file = transcriptPath(sessionId, cwd);
  const from = (file ? await worktreeState(file) : undefined)?.originalCwd;
  for (const d of [from, wt.root]) if (d && (await folderState(d)) === "ok") return d;
  return undefined;
}

// The folders asked for a temporary session, looked at off the main thread before tempFolder holds them to its rules.
async function tempChecks(asked: unknown[]): Promise<Map<string, string | TempError>> {
  const list = [...new Set(asked.filter((p): p is string => typeof p === "string" && p.length <= 4096))].slice(0, TEMP_FOLDERS_MAX);
  const found = await Promise.all(list.map((p) => folderReal(p)));
  return new Map(
    list.map((p, i) => {
      const f = found[i]!;
      return [p, f.state === "ok" ? f.real : new TempError(f.state === "slow" ? "folder is not responding" : f.state === "file" ? "not a folder" : "folder does not exist")];
    }),
  );
}

// A probe loads no project settings, so any folder serves when the session's is gone or lies on a remote mount.
const probeDir = (cwd: string): string => (!remoteMount(cwd) && isFolder(cwd) ? cwd : paths.home);

// Owns the broker's Claude Code processes, tracks the VS Code ones reached through wrappers, and
// answers questions about every session on the machine.
// Emits "event" (sessionId, ServerMsg) for one session, "changed" when the session list changed, and
// "attached" / "detached" (sessionId) when a session gains or loses a process the broker can drive, the former also when
// the conversation of one that runs loses an item;
// "turn_end" (sessionId, TurnEnd) when a turn of one ends, and "seen" (sessionId) when the remote user opens one;
// "copy_started" (sessionId, holder) when a copy VS Code opened while another process held the session takes its first
// message; "outside_wait" (sessionId, OutsideWaitInfo or nothing) once watchOutside() runs, when a session open in
// another program starts, or stops, waiting for an answer there. A wrapper that says it can ("claude_push") hears
// whether Claude's notifications reach a device, and whether the remote user has its session in front of them.
export class SessionManager extends EventEmitter {
  models: ModelOption[] = loadModels();
  private modelsAsked?: Promise<void>;
  private cfg: Config;
  private audit?: Audit;
  private owned = new Map<string, BrokerSession>();
  private wrapped = new Map<string, WrappedSession>();
  private starting = new Map<string, Promise<SessionCore>>();
  private claiming = new Set<string>();
  // Sessions that stopped lately, with the notes of phone messages Claude Code never took in, which no transcript keeps.
  private ended = new Map<string, { reason: string; at: number; unsent: DisplayItem[] }>();
  // Sessions whose turn VS Code left, which the broker runs on when the timer fires (continueLater).
  private left = new Map<string, NodeJS.Timeout>();
  // How many times a cut-off turn has run again, counted with the wrappers.
  turns = new TurnStore({ dir: path.join(paths.stateDir, "turns") });
  private catalog?: { at: number; list: SDKSessionInfo[] };
  private listing = new SessionCatalog();
  private finding = new Map<string, NodeJS.Timeout>();
  private viewed: string | null = null;
  private sweeper: NodeJS.Timeout;
  private timing: ManagerTiming;
  private accountUsage?: { at: number; value: Promise<UsageInfo> };
  private accountCauses?: { at: number; value: Promise<UsageCauses> };
  // What sessions start with when the broker next starts them.
  private starts = new StartStore(path.join(paths.stateDir, "start-settings.json"));
  private windows = new ContextWindows(path.join(paths.stateDir, "context-windows.json"));
  private ultracodeModels = new UltracodeModels(path.join(paths.stateDir, "ultracode-models.json"));
  private archive = new ArchiveStore(path.join(paths.stateDir, "archived.json"));
  private vscodeArchive = new VscodeArchive(path.join(paths.stateDir, "vscode-unarchived.json"), () => path.join(paths.vscodeUserDir, "User", "globalStorage", "state.vscdb"));
  private unread = new UnreadStore(path.join(paths.stateDir, "unread.json"));
  private muted = new ArchiveStore(path.join(paths.stateDir, "muted.json"));
  private outside = new OutsideWaits(
    (sessionId) => this.isControlled(sessionId),
    (sessionId, wait) => this.outsideChanged(sessionId, wait),
  );
  private hidden = new ArchiveStore(path.join(paths.stateDir, "hidden.json"));
  // Temporary sessions, kept out of every store above: their marks live with them and go with their folders.
  private temps = new TempSessions();
  private tempWatch: NodeJS.Timeout;
  private tempTitles = new Map<string, { at: number; title: string }>();
  private tempMeasuring = new Set<string>();
  private hiddenFolders = new ArchiveStore(path.join(paths.stateDir, "hidden-folders.json"), Date.now, path.isAbsolute);
  private mutedFolders = new ArchiveStore(path.join(paths.stateDir, "muted-folders.json"), Date.now, path.isAbsolute);
  private claudePush = false;
  private watched: string | null = null;
  // Wrappers that can hear of Claude's notifications, with what each was last told.
  private pushLinks = new Map<Link, string>();
  private probing = new Map<string, Promise<ContextWindow | undefined>>();
  // Forks made here by the id the phone chose for them; sent: a first message went to the fork.
  private forks = new Map<string, { at: number; done: Promise<ForkResult>; sent: boolean }>();
  private exact = new Map<string, { size: number; model: string }>();
  // The last side question asked with an id in each session, once it has ended.
  private sideEnded = new Map<string, { ask: string; answer?: SideAnswer; error?: string }>();
  private sent = new SentIndex();
  private cwds = new SessionCwds();
  private folderTurned = () => this.emit("changed");
  // The transcripts of VS Code sessions attaching, as after a restart, are read a few at a time, the phone's first.
  private attachReads = new ReadQueue(ATTACH_READS, () => this.viewed);
  // Where plan limits come from when no running process can say: (cwd, Claude Code path).
  usageProbe: (cwd: string, claudePath?: string, env?: LaunchEnv) => Promise<UsageInfo> = probeUsage;
  causesProbe: (cwd: string, claudePath?: string, env?: LaunchEnv) => Promise<UsageCauses> = probeUsageCauses;
  // Whether a phone can be reached now (connected, or the signed-in device gets notifications), so a VS Code
  // session's MCP input request is better answered there than declined by VS Code.
  remoteReachable: () => boolean = () => false;
  // Whether the app is open on a phone now; otherwise a taken input request waits only a short while.
  remoteWatching: () => boolean = () => false;
  // Whether the terminal host holds a terminal of this id, which a session running in it is then said to run in.
  knownTerminal: (id: string) => boolean = () => false;
  // Where the model list comes from before any session reported one: (cwd, Claude Code path, sign-in environment).
  modelProbe: (cwd: string, claudePath?: string, env?: LaunchEnv) => Promise<ModelInfo[]> = probeModels;
  // Where a model's context window comes from when no session reported it: (cwd, model, Claude Code path, sign-in environment).
  windowProbe: (cwd: string, model: string, claudePath?: string, env?: LaunchEnv) => Promise<ContextWindow | undefined> = probeWindow;
  // What becomes of a notification Claude asks for with PushNotification: (session, tool use id, message).
  claudeNotice?: (sessionId: string, toolUseId: string, message: string) => ClaudeNotice;
  // The API key of brokerSessions "apiKey", read at each start.
  apiKey: () => string | undefined = () => readApiKey();
  // The language a VS Code tab is told in that a session moved or opened as a copy, and a copy is named in.
  holdLang: () => Lang = () => envLang(process.env);
  // The Claude Code each session and probe starts with, picked again for each, and where the pick is told.
  readonly cli: ClaudeCli;
  cliLog: (line: string) => void = (line) => console.log(line);

  constructor(cfg: Config, audit?: Audit, timing: Partial<ManagerTiming> = {}) {
    super();
    this.cfg = cfg;
    this.audit = audit;
    this.timing = {
      handoffTurnMs: HANDOFF_TURN_MS,
      handoffToolMs: HANDOFF_TOOL_MS,
      handoffOtherMs: HANDOFF_OTHER_MS,
      leftWaitMs: LEFT_WAIT_MS,
      handOverAskMs: HAND_OVER_ASK_MS,
      probeRetryMs: PROBE_RETRY_MS,
      worktreeStartMs: WORKTREE_START_MS,
      ...timing,
    };
    this.cli = new ClaudeCli({ setting: cfg.claudePath });
    this.sweeper = setInterval(() => void this.sweep().catch(() => {}), SWEEP_MS);
    this.sweeper.unref();
    this.tempWatch = setInterval(() => this.watchTemps(), TEMP_WATCH_MS);
    this.tempWatch.unref();
  }

  // The session the remote user has open, and whether it is in front of them now (watching).
  setViewed(sessionId: string | null, watching = false): void {
    this.viewed = sessionId;
    this.watched = watching ? sessionId : null;
    const s = sessionId ? this.owned.get(sessionId) : undefined;
    if (s) s.lastActivity = Date.now();
    for (const link of this.pushLinks.keys()) this.tellPush(link);
  }

  markSeen(sessionId: string): void {
    this.markRead(sessionId);
    this.emit("seen", sessionId);
  }

  markUnread(sessionId: string): void {
    if (this.tempUnread(sessionId, true)) return;
    if (this.unread.mark(sessionId)) this.emit("changed");
  }

  // at: when the user saw the session, as VS Code's message to it says.
  markRead(sessionId: string, at?: number): void {
    if (this.tempUnread(sessionId, false)) return;
    if (this.unread.seen(sessionId, at)) this.emit("changed");
  }

  unreadSessions(): string[] {
    return [...this.unread.ids(), ...this.temps.all().filter((e) => e.unread).map((e) => e.id)];
  }

  setClaudePush(on: boolean): void {
    this.claudePush = on;
    for (const link of this.pushLinks.keys()) this.tellPush(link);
  }

  // Tells a wrapper whether a notification Claude sends from its session reaches a device now, when that changed.
  private tellPush(link: Link): void {
    const told = this.pushLinks.get(link);
    if (told === undefined) return;
    const on = this.claudePush && !(link.sessionId !== undefined && this.isMuted(link.sessionId));
    const watching = on && link.sessionId !== undefined && link.sessionId === this.watched;
    const now = `${on} ${watching}`;
    if (now === told) return;
    this.pushLinks.set(link, now);
    link.send({ t: "claude_push", on, watching });
  }

  // Muted, by itself or with its folder: only what waits for an answer, and a copy's first message, is notified.
  isMuted(sessionId: string): boolean {
    return this.muted.has(sessionId) || this.folderMuted(sessionId);
  }

  // The session's folder is the list's: the transcript's cwd, else its process's for one not listed yet.
  private folderMuted(sessionId: string): boolean {
    const cwd = this.catalog?.list.find((i) => i.sessionId === sessionId)?.cwd ?? this.controlled(sessionId)?.cwd;
    return Boolean(cwd) && this.mutedFolders.has(groupFolder(cwd!));
  }

  // Sessions with a request waiting for an answer, here or, for one open in another program, there.
  waitingSessions(): string[] {
    const asking = [...this.owned.values(), ...this.wrapped.values()].filter((s) => s.pending.size > 0).map((s) => s.id);
    return [...asking, ...this.outside.now().keys()];
  }

  watchOutside(): void {
    this.outside.start();
  }

  // fresh: as the registry files say now, not as last read.
  outsideWait(sessionId: string, fresh = false): OutsideWaitInfo | undefined {
    return this.outside.now(fresh).get(sessionId);
  }

  // The list, the app icon's number and the conversation on the phone follow a wait that starts or ends. A session that
  // starts waiting before the list has it changes the list again once it does.
  private outsideChanged(sessionId: string, wait?: OutsideWaitInfo): void {
    this.emit("outside_wait", sessionId, wait);
    this.emit("changed");
    if (sessionId === this.viewed) void this.restate(sessionId).catch(() => {});
    if (wait && !this.catalog?.list.some((i) => i.sessionId === sessionId)) this.findListed(sessionId, Date.now() + FIND_MS);
  }

  private findListed(sessionId: string, until: number): void {
    if (this.finding.has(sessionId)) return;
    const timer = setTimeout(async () => {
      const list = await this.infos(true).catch(() => []);
      if (this.finding.get(sessionId) !== timer) return;
      this.finding.delete(sessionId);
      if (list.some((i) => i.sessionId === sessionId)) this.emit("changed");
      else if (Date.now() < until && this.outside.now().has(sessionId)) this.findListed(sessionId, until);
    }, FIND_EVERY_MS);
    timer.unref();
    this.finding.set(sessionId, timer);
  }

  // fresh: read again, however recently it was. A read that finds a session's title changed changes the list.
  private async infos(fresh = false): Promise<SDKSessionInfo[]> {
    if (!fresh && this.catalog && Date.now() - this.catalog.at < CATALOG_MS) return this.catalog.list;
    const was = new Map(this.catalog?.list.map((i) => [i.sessionId, titleOf(i)]));
    const list = await this.cwds.fill(await this.listing.read());
    this.catalog = { at: Date.now(), list };
    if (list.some((i) => was.has(i.sessionId) && was.get(i.sessionId) !== titleOf(i))) this.emit("changed");
    return list;
  }

  private async info(sessionId: string): Promise<SDKSessionInfo | undefined> {
    const found = (await this.infos()).find((i) => i.sessionId === sessionId);
    if (found) return found;
    this.catalog = undefined;
    return (await this.infos()).find((i) => i.sessionId === sessionId);
  }

  private controlled(sessionId: string): SessionCore | undefined {
    return this.owned.get(sessionId) ?? this.wrapped.get(sessionId);
  }

  // A session object stays current until another process for the same session replaces it or it closes.
  private current(s: SessionCore): boolean {
    return this.owned.get(s.id) === s || this.wrapped.get(s.id) === s;
  }

  isControlled(sessionId: string): boolean {
    return Boolean(this.controlled(sessionId));
  }

  // The session's process this broker drives, if any.
  controlledSession(sessionId: string): SessionCore | undefined {
    return this.controlled(sessionId);
  }

  sessionCwd(sessionId: string): Promise<string> {
    return this.cwdOf(sessionId);
  }

  // A running session's title is the transcript's, which a name given anywhere reaches first; the one its process
  // announced serves until the transcript has one.
  async list(): Promise<SessionSummary[]> {
    const infos = await this.infos();
    const hidden = await this.vscodeHidden();
    const live = new Map(liveProcesses().filter((l) => !this.controlled(l.sessionId)).map((l) => [l.sessionId, l]));
    const summary = (s: SessionCore, info?: SDKSessionInfo): SessionSummary => ({
      id: s.id,
      title: (info ? titleOf(info) : "") || s.title || "",
      cwd: info?.cwd ?? s.cwd,
      branch: info?.gitBranch,
      lastModified: Math.max(info?.lastModified ?? 0, s.lastActivity),
      createdAt: info?.createdAt,
      state: s.kind,
      host: s.host,
      busy: s.busy,
      pendingCount: s.pending.size || undefined,
      ...this.archived(s.id, hidden),
      ...this.marks(s.id),
    });
    const folders = new Map<string, boolean>();
    const exists = (dir: string) => {
      if (!folders.has(dir)) folders.set(dir, knownFolder(dir, this.folderTurned));
      return folders.get(dir);
    };
    const missing = (sessionId: string, cwd: string) => {
      const dir = resumeIn(cwd, movedTo(sessionId, cwd), infos);
      const wt = worktreeOf(dir);
      return !exists(dir) && !(wt && exists(wt.root));
    };
    const out: SessionSummary[] = infos.map((info) => {
      const s = this.controlled(info.sessionId);
      if (s) return summary(s, info);
      const l = live.get(info.sessionId);
      return {
        id: info.sessionId,
        title: titleOf(info),
        cwd: info.cwd ?? "",
        branch: info.gitBranch,
        lastModified: info.lastModified,
        createdAt: info.createdAt,
        state: l ? "live" : "inactive",
        host: l?.host,
        liveStatus: l?.status,
        ...(l?.waitingFor ? { waitingFor: l.waitingFor } : {}),
        ...this.terminalOf(l),
        busy: l?.status === "busy",
        ...(l && inboxOf(l) ? { inbox: true } : {}),
        ...(!l && info.cwd && missing(info.sessionId, info.cwd) ? { folderMissing: true } : {}),
        ...this.archived(info.sessionId, hidden),
        ...this.marks(info.sessionId),
      };
    });
    const listed = new Set(out.map((o) => o.id));
    for (const s of [...this.owned.values(), ...this.wrapped.values()]) {
      if (listed.has(s.id) || (s.kind === "attached" && !s.builder.items.length && !s.busy)) continue;
      out.push(summary(s));
    }
    for (const o of out) Object.assign(o, this.placeMarks(o));
    await this.tempListed(out);
    return out.sort((a, b) => b.lastModified - a.lastModified);
  }

  // A folder qualifies when it already has sessions or lies under a configured root.
  async resolveFolder(cwd: string): Promise<string> {
    const f = await folderReal(cwd);
    if (f.state !== "ok") throw Error(f.state === "missing" ? "folder does not exist" : f.state === "slow" ? "folder is not responding" : "not a folder");
    const dir = f.real;
    const known = new Set((await this.infos()).map((i) => i.cwd).filter((c): c is string => Boolean(c)));
    if (known.has(dir) || this.cfg.roots.some((root) => within(dir, root))) return dir;
    throw Error("folder is not allowed for new sessions");
  }

  // The models Claude Code last offered; before any session reported them, asked once of a short-lived process.
  async modelList(): Promise<ModelOption[]> {
    const env = this.models.length ? undefined : this.probeEnv();
    if (env) {
      this.modelsAsked ??= this.folders()
        .then(async (dirs) => this.modelProbe(probeDir(dirs[0] ?? paths.home), (await this.claude()).path, env))
        .then(
          (list) => {
            if (!this.models.length) this.setModels(list);
          },
          () => {},
        );
      await this.modelsAsked;
    }
    // A list that marks no model for Fast mode gets Claude Code's own rule for it.
    const listsFast = this.models.some((m) => m.fast);
    return this.models.map(({ fast, ...m }) => {
      const ultracode = this.ultracodeModels.get(m.resolved ?? m.value);
      const caps = modelCaps(m.resolved ?? m.value);
      return {
        ...m,
        ...(ultracode === undefined ? {} : { ultracode }),
        ...((fast || (!listsFast && caps.fast)) && !fastEnded(m.resolved ?? m.value) ? { fast: true } : {}),
        ...(m.thinkingOff === undefined && caps.thinkingOff !== undefined ? { thinkingOff: caps.thinkingOff } : {}),
      };
    });
  }

  // Kept as Claude Code reported it, for the next broker run. A Claude Code that does not say whether a model's Thinking
  // can be turned off keeps what an earlier list said.
  private setModels(list: ModelInfo[]): void {
    const before = new Map(this.models.map((m) => [m.resolved ?? m.value, m.thinkingOff]));
    const models = modelOptions(list).map((m) => {
      const thinkingOff = m.thinkingOff ?? before.get(m.resolved ?? m.value);
      return thinkingOff === undefined ? m : { ...m, thinkingOff };
    });
    if (!models.length || JSON.stringify(models) === JSON.stringify(this.models)) return;
    this.models = models;
    const saved = models.map((m) => ({
      value: m.value,
      resolvedModel: m.resolved,
      displayName: m.label,
      description: m.description,
      supportedEffortLevels: m.efforts,
      supportsFastMode: m.fast,
      supportsThinkingOff: m.thinkingOff,
    }));
    try {
      writeFileAtomic(modelsFile(), JSON.stringify(saved) + "\n");
    } catch {}
  }

  async folders(): Promise<string[]> {
    const known = (await this.infos()).map((i) => i.cwd).filter((c): c is string => Boolean(c));
    return [...new Set([...this.cfg.roots, ...known])].sort();
  }

  // The part of the conversation a phone opening it gets (see snapshotPart), its open requests and its state.
  async snapshot(sessionId: string, opts: { focus?: string; from?: string; keep?: readonly string[] } = {}): Promise<Snapshot> {
    const s = this.controlled(sessionId);
    if (s) return { ...snapshotPart(s.builder.items, opts), pending: [...s.pending.values()].map((e) => e.request), state: s.state() };
    const { items, state } = await this.idle(sessionId);
    return { ...snapshotPart(items, opts), pending: [], state };
  }

  // The whole conversation as the phone shows it, and the state of a session without a process this broker drives.
  async conversation(sessionId: string): Promise<{ items: DisplayItem[]; state?: LiveState }> {
    const s = this.controlled(sessionId);
    return s ? { items: s.builder.items } : this.idle(sessionId);
  }

  // The listing a session's conversation is read by: the one last listed, the list read again in the background once it
  // is old. One listed without its folder is looked up as one not listed is, and one whose transcript is gone in a list
  // read again. Whatever changes a session's name or folder here lets go of the list.
  private async listed(sessionId: string): Promise<SDKSessionInfo | undefined> {
    const known = this.catalog?.list.find((i) => i.sessionId === sessionId);
    if (!known?.cwd) return this.info(sessionId);
    if (!transcriptPath(sessionId, known.cwd)) {
      this.catalog = undefined;
      return this.info(sessionId);
    }
    if (Date.now() - this.catalog!.at >= CATALOG_MS) void this.infos().catch(() => {});
    return known;
  }

  private async idle(sessionId: string): Promise<{ items: DisplayItem[]; state: LiveState }> {
    if (this.temps.has(sessionId)) return this.tempIdle(sessionId);
    const info = await this.listed(sessionId);
    if (!info?.cwd) throw Error("unknown session");
    const [items, state] = await Promise.all([loadHistory(sessionId, info.cwd), this.idleState(sessionId, info.cwd, titleOf(info))]);
    this.sent.add(sessionId, items);
    const unsent = this.ended.get(sessionId)?.unsent ?? [];
    return { items: unsent.length ? [...items, ...unsent] : items, state };
  }

  // A session without a process this broker drives: whether one runs elsewhere, the transcript's last context
  // gauge and, while nothing runs it, the choices it starts with here.
  private async idleState(sessionId: string, cwd: string, title: string): Promise<LiveState> {
    const l = liveProcesses({ fresh: true }).find((p) => p.sessionId === sessionId);
    const ended = this.ended.get(sessionId);
    const context = await this.lastGauge(sessionId, cwd, () => void this.restate(sessionId).catch(() => {}));
    const file = transcriptPath(sessionId, cwd);
    const cache = file ? await lastCache(file).catch(() => undefined) : undefined;
    const start = l ? undefined : await this.starts.current(sessionId, file, settingsMode);
    const folder = await this.resumeFolder(sessionId, cwd);
    const gone = !l && (await folderState(folder)) === "missing";
    const origin = gone ? await worktreeOrigin(sessionId, folder) : undefined;
    const inbox = l && inboxOf(l) ? await this.inboxState(l, sessionId, cwd) : undefined;
    return {
      sessionId,
      cwd,
      title,
      state: l ? "live" : "inactive",
      host: l?.host,
      busy: l?.status === "busy",
      ...(l?.waitingFor ? { waitingFor: l.waitingFor } : {}),
      ...this.terminalOf(l),
      ...(inbox ? { inbox } : {}),
      ...(ended ? { closedReason: ended.reason } : {}),
      ...(context ? { context } : {}),
      ...(cache ? { cache } : {}),
      ...(start ? { start } : {}),
      ...(!gone ? {} : origin ? { resumeIn: origin } : { folderMissing: true }),
    };
  }

  private terminalOf(l: LiveProcess | undefined): { terminal?: string } {
    return l?.terminal && this.knownTerminal(l.terminal) ? { terminal: l.terminal } : {};
  }

  private async inboxState(l: LiveProcess, sessionId: string, cwd: string): Promise<InboxInfo> {
    const file = transcriptPath(sessionId, cwd);
    return inboxInfo(l.host, file ? await lastPermissionMode(file) : undefined, await inboundSetting(claudeSettingsFile(), l.cwd || cwd));
  }

  private async restate(sessionId: string): Promise<void> {
    if (this.controlled(sessionId)) return;
    const info = await this.info(sessionId).catch(() => undefined);
    if (!info?.cwd || this.controlled(sessionId)) return;
    this.emit("event", sessionId, { t: "state", sessionId, state: await this.idleState(sessionId, info.cwd, titleOf(info)) });
  }

  // The exact model a transcript ran, kept per transcript and size: a stopped session's file is read again only when it grows.
  private async exactModel(file: string, answered: string): Promise<string> {
    const size = (await fs.promises.stat(file).catch(() => undefined))?.size ?? -1;
    const key = `${file}\n${answered}`;
    const known = this.exact.get(key);
    if (known && known.size === size) return known.model;
    const recorded = await lastModelId(file).catch(() => undefined);
    const model = exactModel(answered, recorded, recorded ? undefined : settingsModel());
    this.exact.delete(key);
    this.exact.set(key, { size, model });
    for (const old of [...this.exact.keys()].slice(0, -EXACT_KEEP)) this.exact.delete(old);
    return model;
  }

  // The context the transcript last reports against the window its model runs with, the 1M one when the transcript,
  // the settings or the context's size show it: the window this session or model last reported, or else one asked
  // of Claude Code once per model, with `found` called when it comes.
  private async lastGauge(sessionId: string, cwd: string, found: () => void): Promise<ContextGauge | undefined> {
    const file = transcriptPath(sessionId, cwd);
    const used = file ? await lastUsage(file).catch(() => undefined) : undefined;
    if (!used) return undefined;
    let model = file && used.model ? await this.exactModel(file, used.model) : used.model;
    let w = this.windows.get(sessionId, model);
    const wider = w && model ? widened(model, used.tokens, w) : undefined;
    if (wider) {
      model = wider;
      w = this.windows.get(sessionId, model);
    }
    if (w) return gauge(used.tokens, w, true);
    if (!model) return undefined;
    let asked = this.probing.get(model);
    if (!asked) {
      const env = this.probeEnv();
      if (!env) return undefined;
      const forget = () => {
        setTimeout(() => this.probing.get(model) === asked && this.probing.delete(model), this.timing.probeRetryMs).unref();
        return undefined;
      };
      asked = this.claude()
        .then((c) => this.windowProbe(probeDir(cwd), model, c.path, env))
        .then((w) => {
          if (!w) return forget();
          this.windows.learn(model, w);
          return w;
        }, forget);
      this.probing.set(model, asked);
    }
    void asked.then((w) => w && found());
    return undefined;
  }

  // A session started or reached here shows the prompt cache its transcript last left until a response comes.
  private seedCache(s: SessionCore): void {
    const file = transcriptPath(s.id, s.cwd);
    if (!file) return;
    void lastCache(file)
      .then((c) => this.current(s) && s.seedCache(c))
      .catch(() => {});
  }

  // A session started or reached here shows the transcript's last gauge until Claude Code counts.
  private seedGauge(s: SessionCore): void {
    const fill = (): void =>
      void this.lastGauge(s.id, s.cwd, fill)
        .then((g) => {
          if (!g || s.context || !this.current(s)) return;
          s.context = g;
          s.emit("state");
        })
        .catch(() => {});
    fill();
  }

  // Calls back whenever the transcript of a session without a process this broker drives changes, waiting after each call
  // three times as long as it took (paced.ts): a call reads the whole transcript again. A change also makes the list due
  // for a new read, as a name given elsewhere is written to the transcript.
  watch(sessionId: string, onChange: () => unknown): () => void {
    const file = transcriptPath(sessionId);
    if (!file) return () => {};
    const changed = paced(onChange, REREAD_PACE);
    const listener = (cur: fs.Stats, prev: fs.Stats) => {
      if (cur.mtimeMs === prev.mtimeMs || this.isControlled(sessionId)) return;
      if (this.catalog) this.catalog = { ...this.catalog, at: 0 };
      changed.run();
    };
    fs.watchFile(file, { interval: WATCH_INTERVAL_MS }, listener);
    return () => {
      changed.stop();
      fs.unwatchFile(file, listener);
    };
  }

  private get(sessionId: string): SessionCore {
    const s = this.controlled(sessionId);
    if (!s) throw Error("session is not running here");
    return s;
  }

  // A session whose turn VS Code left starts on that turn at once, as it would once the wait for VS Code ran out (onLeft).
  async activate(sessionId: string, onLeft = false): Promise<SessionCore> {
    const running = this.controlled(sessionId);
    if (running) return running;
    const pending = this.starting.get(sessionId);
    if (pending) return pending;
    const goOn = this.cancelLeft(sessionId) || onLeft;
    const p = (async (): Promise<SessionCore> => {
      const temp = this.temps.get(sessionId);
      if (temp) return this.resumeTemp(temp);
      const env = this.launchEnv();
      const info = await this.info(sessionId);
      if (!info?.cwd) throw Error("unknown session");
      const folder = await this.resumeFolder(sessionId, info.cwd);
      const at = await folderState(folder);
      const origin = at === "missing" ? await worktreeOrigin(sessionId, folder) : undefined;
      const cwd = origin ?? folder;
      await usable(cwd, origin ? "ok" : at);
      const history = await loadHistory(sessionId, cwd);
      const cli = await this.claude();
      const start = await this.starts.current(sessionId, transcriptPath(sessionId, cwd), settingsMode);
      const now = this.controlled(sessionId);
      if (now) return now;
      if (this.claiming.has(sessionId)) throw Error("session is opening in VS Code");
      const other = liveProcesses({ fresh: true }).find((l) => l.sessionId === sessionId);
      if (other) throw Error(`session is open in ${other.host}`);
      const s = new BrokerSession(sessionId, cwd, [...history, ...(this.ended.get(sessionId)?.unsent ?? [])], titleOf(info));
      const cont = goOn && this.takeTurn(sessionId);
      if (onLeft && !cont) throw Error("the turn VS Code left cannot run again");
      this.adopt(s);
      if (cont) {
        const item = s.builder.note("continued", undefined, new Date().toISOString());
        if (item) s.emit("item", item);
        this.audit?.log("continue", { sessionId, from: "VS Code" });
      }
      s.start({ resume: true, claudePath: cli.path, env: cont ? { ...env, ...CONTINUE_ENV } : env, suggestions: this.vscodeChat().promptSuggestions, ...startOptions(start) });
      this.logCli(s.id, cli);
      if (start) this.audit?.log("start_settings", { sessionId, ...start });
      this.seedGauge(s);
      this.seedCache(s);
      return s;
    })();
    this.starting.set(sessionId, p);
    try {
      return await p;
    } finally {
      this.starting.delete(sessionId);
    }
  }

  private async resumeFolder(sessionId: string, cwd: string): Promise<string> {
    const moved = movedTo(sessionId, cwd);
    return moved ? resumeIn(cwd, moved, await this.infos()) : cwd;
  }

  async create(
    cwd: string,
    opts: { model?: string; mode?: PermissionModeName; effort?: EffortName; ultracode?: boolean; fast?: boolean; thinking?: boolean; worktree?: WorktreeChoice },
  ): Promise<BrokerSession> {
    const env = this.launchEnv();
    const dir = await this.resolveFolder(cwd);
    const made = opts.worktree ? await this.worktreeFor(dir, opts.worktree) : undefined;
    const cli = await this.claude();
    const s = new BrokerSession(randomUUID(), dir);
    this.adopt(s);
    s.start({ ...opts, claudePath: cli.path, env, suggestions: this.vscodeChat().promptSuggestions });
    this.logCli(s.id, cli);
    if (opts.worktree) await this.inWorktree(s, made);
    return s;
  }

  // Where Claude Code will make the worktree: under the repository's root, or wherever a WorktreeCreate hook says. A name
  // whose branch is left without its worktree is refused, since Claude Code would move that branch to the new base.
  private async worktreeFor(dir: string, w: WorktreeChoice): Promise<string | undefined> {
    const problem = worktreeNameProblem(w.name);
    if (problem) throw Error(`invalid worktree name: ${problem}`);
    const info = await gitFolderInfo(dir);
    if (info.hook) return undefined;
    if (!info.repo || !info.root) throw Error("not a git repository");
    if (!info.head) throw Error("repository has no commits");
    if (info.blocked.includes(w.name)) throw Error(`branch ${worktreeBranch(w.name)} already exists`);
    return worktreePath(info.root, w.name);
  }

  // Claude Code makes the worktree before it answers initialize, and goes on in it. A start that fails leaves no session.
  private async inWorktree(s: BrokerSession, place?: string): Promise<void> {
    try {
      await s.started(this.timing.worktreeStartMs);
    } catch (e) {
      await s.close("failed");
      for (const d of ["file-history", "session-env"]) fs.rmSync(path.join(paths.claudeConfigDir, d, s.id), { recursive: true, force: true });
      throw e;
    }
    if (place && (await folderState(place)) === "ok") s.moveTo(place);
  }

  // The folder a fork of the session starts in: where it works now, or where it would resume.
  private async forkFolder(sourceId: string): Promise<{ cwd: string; source?: SessionCore; info?: SDKSessionInfo }> {
    const source = this.controlled(sourceId);
    const info = await this.info(sourceId);
    if (!source && !info?.cwd) throw Error("unknown session");
    const cwd = source ? source.cwd : await this.resumeFolder(sourceId, info!.cwd!);
    await usable(cwd);
    return { cwd, source, info };
  }

  // Whether a fork of the session can run in a worktree of its own, and what of the folder it would leave behind.
  private async forkGit(sourceId: string): Promise<GitFolderInfo> {
    const { cwd } = await this.forkFolder(sourceId);
    const [info, changed, below] = await Promise.all([gitFolderInfo(cwd), uncommitted(cwd), belowTop(cwd)]);
    return { ...info, ...(info.repo && changed !== undefined ? { changed } : {}), ...(below ? { subfolder: true } : {}) };
  }

  // Where the worktree a fork asks for will be: always a new one, from the HEAD of the original's folder, and none for a
  // session below the top of its checkout, whose fork would work at the worktree's top.
  private async forkWorktree(cwd: string, w: WorktreeChoice): Promise<string | undefined> {
    const at = await this.worktreeFor(cwd, w);
    if (await belowTop(cwd)) throw Error("session works in a subfolder of its repository");
    const there = at ? await folderState(at) : "missing";
    if (there === "slow") throw Error("folder is not responding");
    if (there === "ok") throw Error(`worktree ${w.name} already exists`);
    return at;
  }

  // A copy of the session's conversation that runs here. Claude Code copies the transcript up to the fork point with its
  // message ids and file checkpoints, and writes the copy once its first input comes, which names it. The same id gives
  // the same fork, which takes a first message the earlier request for it did not bring; one before the conversation's
  // first message gives a draft in the session's folder instead.
  fork(sourceId: string, req: ForkRequest): Promise<ForkResult> {
    if (this.temps.has(sourceId)) return Promise.reject(Error("not for a temporary session"));
    if (!UUID.test(req.id) || req.id === sourceId || (req.before !== undefined && !UUID.test(req.before))) return Promise.reject(Error("invalid request"));
    const now = Date.now();
    for (const [id, f] of this.forks) if (now - f.at > FORK_KEEP_MS) this.forks.delete(id);
    const first = Boolean(req.text || req.blocks?.length);
    const known = this.forks.get(req.id);
    if (known) return first && !known.sent ? this.sendToFork(known, req) : known.done;
    const f = { at: now, done: this.makeFork(sourceId, req), sent: first };
    this.forks.set(req.id, f);
    f.done.catch(() => this.forks.delete(req.id));
    return f.done;
  }

  private async sendToFork(f: { done: Promise<ForkResult>; sent: boolean }, req: ForkRequest): Promise<ForkResult> {
    f.sent = true;
    const r = await f.done;
    if (!("sessionId" in r)) return r;
    try {
      await this.send(r.sessionId, req.text ?? "", req.blocks);
    } catch (e) {
      f.sent = false;
      throw e;
    }
    const sent = { ...r, sent: true };
    f.done = Promise.resolve(sent);
    return sent;
  }

  // Without a message to cut at, a fork leaves out the turn running now. One asked for in a worktree runs in a new worktree
  // Claude Code makes from the HEAD of the original's folder, under the repository's main checkout, and keeps its
  // transcript in that worktree's project folder; a worktree made for a fork that then failed goes again if it holds nothing.
  private async makeFork(sourceId: string, req: ForkRequest): Promise<ForkResult> {
    const taken = this.controlled(req.id);
    if (taken) return { sessionId: taken.id, cwd: taken.cwd, title: taken.title ?? "" };
    const kept = transcriptPath(req.id) ? await this.info(req.id) : undefined;
    if (kept?.cwd) return { sessionId: req.id, cwd: kept.cwd, title: titleOf(kept) };
    const env = this.launchEnv();
    const { cwd, source, info } = await this.forkFolder(sourceId);
    const busy = source ? source.busy : liveProcesses({ fresh: true }).find((l) => l.sessionId === sourceId)?.status === "busy";
    const point = req.before ? await forkPoint(sourceId, cwd, req.before) : busy ? await turnPoint(sourceId, cwd) : undefined;
    if (!point && req.before) throw Error("unknown message");
    if (point && point.at === undefined) return { draft: { cwd } };
    const worktree = req.worktree === undefined ? undefined : { name: req.worktree, base: "head" as const };
    const made = worktree ? await this.forkWorktree(cwd, worktree) : undefined;
    const title = forkTitle((info ? titleOf(info) : "") || source?.title || "", req.name);
    const cli = await this.claude();
    const start = source ? undefined : await this.starts.current(sourceId, transcriptPath(sourceId, cwd), settingsMode);
    const s = new BrokerSession(req.id, cwd, [], title);
    this.adopt(s);
    s.start({ fork: { from: sourceId, ...(point?.at ? { at: point.at } : {}) }, ...(worktree ? { worktree } : {}), claudePath: cli.path, env, suggestions: this.vscodeChat().promptSuggestions, ...this.forkSettings(source, start) });
    this.logCli(s.id, cli);
    try {
      await s.started(worktree ? this.timing.worktreeStartMs : FORK_START_MS);
      if (made && (await folderState(made)) === "ok") s.moveTo(made);
      await s.command(`/rename ${title}`, FORK_NAME_MS);
    } catch (e) {
      await s.close("fork_failed");
      if (!transcriptPath(req.id, s.cwd)) {
        for (const d of ["file-history", "session-env"]) fs.rmSync(path.join(paths.claudeConfigDir, d, req.id), { recursive: true, force: true });
        const t = made && (await folderState(made)) === "ok" ? worktreeTarget(made) : undefined;
        // The worktree goes with what git ignores in it, as Claude Code copies some of that in, unless anything changed.
        if (t) await removeWorktree(t, true, { changed: 0, commits: 0 }).catch(() => undefined);
      }
      throw Error(`fork failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    s.builder.seed(await this.written(s));
    s.emit("state");
    this.catalog = undefined;
    this.emit("changed");
    const first = Boolean(req.text || req.blocks?.length);
    if (first) s.send(req.text ?? "", req.blocks);
    return { sessionId: s.id, cwd: s.cwd, title: s.title || title, ...(first ? { sent: true } : {}) };
  }

  // What a fork starts with: the original's permission mode where it can run here, its model, Effort, Ultracode and
  // Thinking as far as this broker knows them, never Fast mode, which holds for one session and costs more.
  private forkSettings(s?: SessionCore, kept: StartSettings = {}): Partial<StartOptions> {
    const from: StartSettings = s
      ? { model: s.model, mode: s.permissionMode as PermissionModeName, effort: s.effort as EffortName, ultracode: s.ultracode, thinking: s.thinking }
      : kept;
    return {
      ...(from.mode && PERMISSION_MODES.includes(from.mode) ? { mode: from.mode } : {}),
      ...(from.model ? { model: from.model } : {}),
      ...(EFFORT_NAMES.has(from.effort) ? { effort: from.effort } : {}),
      ...(from.ultracode ? { ultracode: true } : {}),
      ...(from.thinking === false ? { thinking: false } : {}),
    };
  }

  // The fork as Claude Code wrote it, once its transcript ends with the result of the command that named it.
  private async written(s: BrokerSession): Promise<DisplayItem[]> {
    const until = Date.now() + FORK_WRITTEN_MS;
    for (;;) {
      const items = await loadHistory(s.id, s.cwd).catch(() => []);
      if (items.at(-1)?.kind === "command" || Date.now() >= until) return items;
      await sleep(100);
    }
  }

  // In place where this broker runs the session. A session VS Code or another program runs keeps its conversation: the
  // rewind opens a new session at the message instead, and rewinds the code through VS Code when asked to.
  async rewindConversation(sessionId: string, args: Record<string, unknown>): Promise<RewindConversationResult> {
    if (args.choice !== "both" && args.choice !== "conversation") throw Error("invalid request");
    const id = typeof args.userMessageId === "string" ? args.userMessageId : "";
    const files = args.choice === "both";
    const s = this.controlled(sessionId);
    if (this.temps.has(sessionId) && !(s instanceof BrokerSession && !s.closed)) throw Error("not for a temporary session that is not running");
    if (s instanceof BrokerSession && !s.closed) {
      try {
        return { mode: "in_place", ...(await s.rewindConversation(id, args.lastSeen, files)) };
      } catch (e) {
        if (!(e instanceof Error) || !UNSUPPORTED.test(e.message)) throw e;
        const r = await this.rewindByFork(sessionId, id, args.forkId, files);
        return r.mode === "forked" ? { ...r, fallback: true } : r;
      }
    }
    if (!s || s.closed) {
      const other = liveProcesses({ fresh: true }).find((l) => l.sessionId === sessionId);
      if (!other) throw Error("session is not running here");
      if (files) throw Error(`cannot rewind files while open in ${other.host}`);
    }
    return this.rewindByFork(sessionId, id, args.forkId, files);
  }

  private async rewindByFork(sessionId: string, messageId: string, forkId: unknown, files: boolean): Promise<RewindConversationResult> {
    if (typeof forkId !== "string") throw Error("invalid request");
    const s = this.controlled(sessionId);
    const items = s && !s.closed ? s.builder.items : await loadHistory(sessionId, await this.cwdOf(sessionId));
    const message = items.find((i) => i.kind === "user" && i.id === messageId);
    if (message?.kind !== "user") throw Error("unknown message");
    const r = await this.fork(sessionId, { id: forkId, before: messageId });
    const restored = files && s && !s.closed ? await s.rewind(messageId, false).catch(failed) : undefined;
    const done = { prefill: message.text, ...(restored ? { files: restored } : {}) };
    return "draft" in r ? { mode: "draft", cwd: r.draft.cwd, ...done } : { mode: "forked", sessionId: r.sessionId, ...done };
  }

  // How the Claude Code processes this broker starts sign in, and whether one may start now.
  brokerSessions(): BrokerSessionsInfo {
    const mode = brokerSessionsOf(this.cfg);
    return { mode, ready: mode === "subscription" || (mode === "apiKey" && Boolean(this.apiKey())) };
  }

  // What a Claude Code process this broker starts adds to its environment to sign in. Fails with BROKER_SESSIONS_OFF
  // when brokerSessions is "off", or "apiKey" without a key. The key reaches the process and nothing else.
  private launchEnv(): LaunchEnv {
    const mode = brokerSessionsOf(this.cfg);
    if (mode === "subscription") return {};
    if (mode === "off") throw Error(BROKER_SESSIONS_OFF);
    const key = this.apiKey();
    if (!key) throw Error(`${BROKER_SESSIONS_OFF}: no API key`);
    return { ANTHROPIC_API_KEY: key, CLAUDE_CODE_OAUTH_TOKEN: undefined };
  }

  // The same for a probe, which is left out when no process may start.
  private probeEnv(): LaunchEnv | undefined {
    try {
      return this.launchEnv();
    } catch {
      return undefined;
    }
  }

  // The Claude Code to start now; the ones running sessions use stay.
  private claude(): Promise<CliChoice> {
    return this.cli.choose([...this.owned.values()].map((s) => s.claudePath));
  }

  private logCli(sessionId: string, c: CliChoice): void {
    const from = c.from ? ` from ${c.from}` : "";
    this.cliLog(`ccrc: session ${sessionId} starts Claude Code ${c.version ?? "(version unknown)"} (${c.source}) ${c.path ?? "bundled with the Agent SDK"}${from}`);
  }

  // A message from here brings an archived session back to the list.
  async send(sessionId: string, text: string, blocks?: ContentBlock[]): Promise<void> {
    if (this.claiming.has(sessionId)) throw Error("session is opening in VS Code");
    const running = this.controlled(sessionId);
    const s = running ?? (await this.activate(sessionId));
    s.send(text, blocks);
    if (this.sentAgain(s, text.trim(), blocks?.length ?? 0) && running) this.emit("attached", sessionId);
    await this.broughtBack(sessionId);
  }

  // A message sent again takes one note that it was not received with it; true when the conversation held one.
  private sentAgain(s: SessionCore, text: string, attachments: number): boolean {
    const items = s.builder.items;
    const at = items.findIndex((i) => i.kind === "note" && i.code === "unsent" && (i.text ?? "") === text && (text !== "" || (i.attachments ?? 0) === attachments));
    if (at < 0) return false;
    s.builder.seed(items.filter((_, n) => n !== at));
    return true;
  }

  private async broughtBack(sessionId: string): Promise<void> {
    if (!(await this.markArchived(sessionId, false))) return;
    this.audit?.log("archive", { sessionId, archived: false, by: "send" });
    this.emit("changed");
  }

  // Text to a session open in a program this broker cannot drive, through its inbox socket, as Claude Code's other
  // sessions send one; like a message from here it brings an archived session back to the list. The id it gives the
  // message, which the transcript keeps with it.
  async sendToInbox(sessionId: string, text: string, lang: Lang = "ko"): Promise<string> {
    const l = this.controlled(sessionId) ? undefined : liveProcesses({ fresh: true }).find((p) => p.sessionId === sessionId);
    if (!l) throw Error("session is not open elsewhere");
    const socket = inboxOf(l);
    if (!socket) throw Error("session takes no messages");
    const token = await inboxToken(paths.claudeSessionsDir, l.pid, l.procStart);
    const msgId = randomUUID();
    try {
      await postToInbox(socket, [...(token ? [JSON.stringify({ type: "auth", token })] : []), inboxLine(sessionId, text, msgId, lang)]);
    } catch (e) {
      throw Error(`inbox send failed: ${(e as NodeJS.ErrnoException).code ?? (e instanceof Error ? e.message : String(e))}`);
    }
    await this.broughtBack(sessionId);
    return msgId;
  }

  // Names a session where Claude Code keeps names. A process this broker drives saves the name itself; a session
  // without one gets the rows Claude Code writes, never while a program this broker cannot drive has it open.
  async rename(sessionId: string, raw: string): Promise<{ title: string }> {
    const title = cleanTitle(raw);
    if (!title) throw Error("title must be non-empty");
    await this.starting.get(sessionId)?.catch(() => {});
    if (this.claiming.has(sessionId)) throw Error("session is opening in VS Code");
    const running = await this.running(sessionId);
    if (running) return this.renameRunning(running, title);
    const temp = this.temps.get(sessionId);
    const cwd = temp ? temp.cwd : (await this.info(sessionId))?.cwd;
    const file = cwd ? transcriptPath(sessionId, cwd) : undefined;
    if (!file) throw Error("unknown session");
    // Checked again after the last wait, then written without one, so no start here comes in between.
    const now = this.controlled(sessionId);
    if (now && !now.closed) return this.renameRunning(now, title);
    if (this.starting.has(sessionId) || this.claiming.has(sessionId)) throw Error("session is starting");
    const other = liveProcesses({ fresh: true }).find((l) => l.sessionId === sessionId);
    if (other) throw Error(`cannot rename while open in ${other.host}`);
    writeTitle(file, sessionId, title);
    this.catalog = undefined;
    this.emit("changed");
    await this.restate(sessionId).catch(() => {});
    return { title };
  }

  private async renameRunning(s: SessionCore, title: string): Promise<{ title: string }> {
    await s.rename(title);
    this.catalog = undefined;
    this.emit("changed");
    return { title: s.title || title };
  }

  // The session's process here, once one that is closing has ended.
  private async running(sessionId: string): Promise<SessionCore | undefined> {
    const until = Date.now() + CLOSING_WAIT_MS;
    let s = this.controlled(sessionId);
    while (s?.closed && Date.now() < until) {
      await sleep(250);
      s = this.controlled(sessionId);
    }
    return s?.closed ? undefined : s;
  }

  async setArchived(sessionId: string, on: boolean): Promise<{ archived: boolean }> {
    if (!this.controlled(sessionId) && !(await this.info(sessionId))) throw Error("unknown session");
    if (await this.markArchived(sessionId, on)) this.emit("changed");
    return { archived: on };
  }

  // ccrc's own mark, and for a session VS Code archived while vscodeArchive is on, whether it is brought back here.
  // Whether either changed.
  private async markArchived(sessionId: string, on: boolean): Promise<boolean> {
    const own = this.archive.set(sessionId, on);
    const shown = on ? this.vscodeArchive.setShown(sessionId, false) : Boolean((await this.vscodeHidden())?.has(sessionId)) && this.vscodeArchive.setShown(sessionId, true);
    return own || shown;
  }

  // The sessions VS Code archived, while vscodeArchive is on.
  private async vscodeHidden(): Promise<Set<string> | undefined> {
    return this.cfg.vscodeArchive ? this.vscodeArchive.hidden() : undefined;
  }

  private archived(sessionId: string, hidden?: Set<string>): { archived?: true; vscodeArchived?: true } {
    const vscode = hidden?.has(sessionId) ? { vscodeArchived: true as const } : {};
    return this.archive.has(sessionId) || (vscode.vscodeArchived && !this.vscodeArchive.shown(sessionId)) ? { archived: true, ...vscode } : vscode;
  }

  vscodeArchiveOn(): boolean {
    return this.cfg.vscodeArchive === true;
  }

  vscodeChat(): VscodeChat {
    return vscodeChat(paths.vscodeUserDir);
  }

  // fileRoots as folders, without the entries left out (fileRootUnused), judged again each time.
  fileRoots(): string[] {
    return [...new Set((this.cfg.fileRoots ?? []).filter((r) => !fileRootUnused(r)).map((r) => fileRootPath(r)!))];
  }

  // The folders new sessions may start in.
  roots(): string[] {
    return [...this.cfg.roots];
  }

  fileRootEntries(): string[] {
    return this.cfg.fileRoots ?? [];
  }

  // fileRoots as a phone added or removed one; the config file is written by the caller.
  setFileRoots(entries: string[]): void {
    this.cfg.fileRoots = entries;
    this.emit("options_changed");
  }

  // vscodeArchive as the remote user turned it on or off; the config file is written by the caller.
  setVscodeArchive(on: boolean): void {
    if (Boolean(this.cfg.vscodeArchive) === on) return;
    this.cfg.vscodeArchive = on;
    this.emit("changed");
    this.emit("options_changed");
  }

  async setUnread(sessionId: string, on: boolean): Promise<{ unread: boolean }> {
    if (!this.controlled(sessionId) && !(await this.info(sessionId))) throw Error("unknown session");
    if (on) this.markUnread(sessionId);
    else this.markRead(sessionId);
    return { unread: on };
  }

  async setMuted(sessionId: string, on: boolean): Promise<{ muted: boolean }> {
    if (!this.controlled(sessionId) && !(await this.info(sessionId))) throw Error("unknown session");
    if (this.muted.set(sessionId, on)) {
      for (const link of this.pushLinks.keys()) this.tellPush(link);
      this.emit("changed");
    }
    return { muted: on };
  }

  private marks(sessionId: string): { unread?: true; muted?: true } {
    return { ...(this.unread.has(sessionId) ? { unread: true } : {}), ...(this.muted.has(sessionId) ? { muted: true } : {}) };
  }

  async setHidden(sessionId: string, on: boolean): Promise<{ hidden: boolean }> {
    if (!this.controlled(sessionId) && !(await this.info(sessionId))) throw Error("unknown session");
    if (this.hidden.set(sessionId, on)) this.emit("changed");
    return { hidden: on };
  }

  // A folder's mark holds for every session grouped under it, those to come too; one no session is in can only be cleared.
  async setFolderHidden(folder: string, on: boolean): Promise<{ hidden: boolean }> {
    if (on && !(await this.knownFolder(folder))) throw Error("unknown folder");
    if (this.hiddenFolders.set(folder, on)) this.emit("changed");
    return { hidden: on };
  }

  async setFolderMuted(folder: string, on: boolean): Promise<{ muted: boolean }> {
    if (on && !(await this.knownFolder(folder))) throw Error("unknown folder");
    if (this.mutedFolders.set(folder, on)) {
      for (const link of this.pushLinks.keys()) this.tellPush(link);
      this.emit("changed");
    }
    return { muted: on };
  }

  private async knownFolder(folder: string): Promise<boolean> {
    const isIn = (cwd?: string) => Boolean(cwd) && groupFolder(cwd!) === folder;
    return [...this.owned.values(), ...this.wrapped.values()].some((s) => isIn(s.cwd)) || (await this.infos()).some((i) => isIn(i.cwd));
  }

  private placeMarks(o: SessionSummary): { hidden?: true; folderHidden?: true; folderMuted?: true } {
    const folder = o.cwd ? groupFolder(o.cwd) : undefined;
    return {
      ...(this.hidden.has(o.id) ? { hidden: true } : {}),
      ...(folder && this.hiddenFolders.has(folder) ? { folderHidden: true } : {}),
      ...(folder && this.mutedFolders.has(folder) ? { folderMuted: true } : {}),
    };
  }

  // Sessions whose transcript is gone, as Claude Code removes old ones, leave the archive, the unread, the muted and the
  // hidden ones; a folder's marks go once no session is listed in it.
  pruneArchived(): void {
    const ids = transcriptIds(paths.claudeProjectsDir);
    if (!ids) return;
    this.archive.prune((id) => ids.has(id));
    this.vscodeArchive.prune((id) => ids.has(id));
    this.unread.prune((id) => ids.has(id));
    this.muted.prune((id) => ids.has(id));
    this.hidden.prune((id) => ids.has(id));
    void this.pruneFolders(ids.size > 0).catch(() => {});
  }

  // An empty list beside transcripts on disk is a list that could not be read.
  private async pruneFolders(transcripts: boolean): Promise<void> {
    const infos = await this.infos();
    if (!infos.length && transcripts) return;
    const kept = new Set(infos.map((i) => groupFolder(i.cwd ?? "")));
    this.hiddenFolders.prune((folder) => kept.has(folder));
    this.mutedFolders.prune((folder) => kept.has(folder));
  }

  // The web client's requests about one session (CallMap in protocol.ts); progress hears how a long one goes.
  async call(sessionId: string, op: CallOp, args: Record<string, unknown>, progress?: (p: SideProgress) => void): Promise<unknown> {
    if (op.startsWith("temp_") || (this.temps.has(sessionId) && (TEMP_REFUSED.has(op) || op === "mark_unread"))) return this.tempCall(sessionId, op, args);
    if (this.temps.has(sessionId) && TEMP_RUNNING_ONLY.has(op) && !this.liveSession(sessionId)) throw Error("not for a temporary session that is not running");
    switch (op) {
      case "files": {
        const cwd = await this.cwdOf(sessionId);
        if ((await folderState(cwd)) === "slow") return [];
        return searchFiles(cwd, typeof args.query === "string" ? args.query : "");
      }
      case "commands": {
        const s = this.controlled(sessionId);
        const cwd = await this.cwdOf(sessionId);
        if (s?.commands) rememberCommands(cwd, s.commands);
        return s?.commands ?? lastCommands(cwd);
      }
      case "context":
        return this.get(sessionId).contextDetail(args.summary === true);
      case "usage":
        return this.usage(sessionId);
      case "resume":
        await this.activate(sessionId);
        return {};
      case "mcp_status":
        return this.get(sessionId).mcpStatus();
      case "mcp_toggle":
        return this.get(sessionId).mcpToggle(String(args.server), args.enabled === true);
      case "mcp_reconnect":
        return this.get(sessionId).mcpReconnect(String(args.server));
      case "mcp_authenticate":
        return this.get(sessionId).mcpAuthenticate(String(args.server));
      case "mcp_oauth_callback":
        return this.get(sessionId).mcpOAuthCallback(String(args.server), String(args.url));
      case "rewind":
        return this.get(sessionId).rewind(String(args.userMessageId), args.dryRun !== false);
      case "fork":
        return this.fork(sessionId, {
          id: String(args.id),
          ...(typeof args.before === "string" ? { before: args.before } : {}),
          ...(typeof args.text === "string" ? { text: args.text } : {}),
          ...(typeof args.name === "string" ? { name: args.name } : {}),
        });
      case "rewind_conversation":
        return this.rewindConversation(sessionId, args);
      case "stop_task":
        await this.get(sessionId).stopTask(String(args.taskId));
        return {};
      case "agent_transcript":
        return agentTranscript(sessionId, await this.cwdOf(sessionId), args);
      case "history":
        return historyPage((await this.conversation(sessionId)).items, args);
      case "history_find":
        return { items: historyFind((await this.conversation(sessionId)).items, args.find) };
      case "task_output":
        return this.get(sessionId).taskOutput(String(args.taskId));
      case "background":
        return { backgrounded: await this.get(sessionId).background(String(args.toolUseId)) };
      case "workflow_agents":
        return workflowAgents(sessionId, await this.cwdOf(sessionId), args.runId);
      case "output_style":
        return this.get(sessionId).outputStyleInfo();
      case "set_output_style":
        return this.get(sessionId).setOutputStyle(String(args.style));
      case "unqueue":
        await this.get(sessionId).unqueue(String(args.messageId));
        return {};
      case "rename":
        return this.rename(sessionId, typeof args.title === "string" ? args.title : "");
      case "archive":
        return this.setArchived(sessionId, args.archived === true);
      case "mark_unread":
        return this.setUnread(sessionId, args.unread === true);
      case "mute":
        return this.setMuted(sessionId, args.muted === true);
      case "hide":
        return this.setHidden(sessionId, args.hidden === true);
      case "export":
        return this.exportConversation(sessionId, args);
      case "usage_causes":
        return this.accountCausesFor(await this.cwdOf(sessionId), this.controlled(sessionId));
      case "inbox_send":
        return { msgId: await this.sendToInbox(sessionId, String(args.text), isLang(args.lang) ? args.lang : "ko") };
      case "worktree_status":
        return this.worktreeStatus(sessionId);
      case "worktree_remove":
        return this.worktreeRemove(sessionId, args.discard === true, args.seen as WorktreeSeen | undefined);
      case "git_changes":
        return this.gitChanges(sessionId, typeof args.repo === "string" ? args.repo : "");
      case "agent_changes":
        return agentChanges(sessionId, await this.cwdOf(sessionId));
      case "side_question":
        return this.sideQuestion(sessionId, String(args.question), (args.history as SideTurn[] | undefined) ?? [], progress, typeof args.ask === "string" ? args.ask : undefined);
      case "side_question_wait":
        return this.sideWait(sessionId, String(args.ask), progress);
      case "side_question_cancel":
        await this.get(sessionId).cancelSideQuestion(typeof args.ask === "string" ? args.ask : undefined);
        return {};
      case "fork_git":
        return this.forkGit(sessionId);
    }
  }

  // The session's process answers while it runs; one without a process is started first by the phone, by its own call.
  // ask: the phone's id for the question, which keeps how it ended for a while.
  sideQuestion(sessionId: string, question: string, history: SideTurn[], progress?: (p: SideProgress) => void, ask?: string): Promise<SideAnswer> {
    const s = this.controlled(sessionId);
    if (!s || s.closed) throw Error("session is not running here");
    const done = s.sideQuestion(question, history, progress, ask);
    if (ask && s.sideRunning(ask)) {
      const keep = (end: { answer?: SideAnswer; error?: string }) => {
        const kept = { ask, ...end };
        this.sideEnded.set(sessionId, kept);
        setTimeout(() => this.sideEnded.get(sessionId) === kept && this.sideEnded.delete(sessionId), SIDE_KEEP_MS).unref();
      };
      done.then(
        (answer) => keep({ answer }),
        (e: unknown) => keep({ error: e instanceof Error ? e.message : String(e) }),
      );
    }
    return done;
  }

  // The side question asked with `ask`, for a phone that lost its connection while it waited: waited for again while it
  // runs, else how it ended when that was lately.
  sideWait(sessionId: string, ask: string, progress?: (p: SideProgress) => void): Promise<SideAnswer> {
    const running = this.controlled(sessionId)?.sideWait(ask, progress);
    if (running) return running;
    const end = this.sideEnded.get(sessionId);
    if (end?.ask !== ask) return Promise.reject(Error("side question gone"));
    return end.answer ? Promise.resolve(end.answer) : Promise.reject(Error(end.error ?? "side question gone"));
  }

  // A running process works out its folder's git changes under Claude Code's own read rules; ccrc does it with git for a
  // session without one, when the process cannot answer, and for repo, a repository the Git tab lists under the folder.
  async gitChanges(sessionId: string, repo = ""): Promise<GitChanges> {
    const s = this.controlled(sessionId);
    const running = s && !s.closed ? s : undefined;
    const cwd = running?.cwd ?? (await this.cwdOf(sessionId));
    const state = await folderState(cwd);
    if (state === "slow") throw Error("folder is not responding");
    if (state === "missing") throw Error("folder does not exist");
    const roots = [cwd, ...(await additionalDirectoriesOf(claudeSettingsFile(), cwd))];
    const since = async () => (await this.info(sessionId).catch(() => undefined))?.createdAt;
    if (repo) {
      if (this.isTemp(sessionId)) throw Error("temp_session");
      const dir = await repoDir(cwd, repo);
      if (!dir) throw Error("unknown_repo");
      return brokerChanges(dir, roots, await since(), true);
    }
    const asked = running?.workspaceDiff();
    const answered = asked && (await asked.then((r) => claudeChanges(r, cwd, roots)).catch(() => undefined));
    if (answered) return answered;
    return brokerChanges(cwd, roots, await since());
  }

  // The worktree Claude Code made for the session, as its transcript records it or its folder shows.
  private async worktreeOfSession(sessionId: string): Promise<WorktreeTarget> {
    const cwd = await this.cwdOf(sessionId);
    const file = transcriptPath(sessionId, cwd);
    const t = worktreeTarget(cwd, file ? await worktreeState(file) : undefined);
    if (!t) throw Error("not a worktree session");
    return t;
  }

  // Where a process works in the worktree: this session's, or any other session's, here or elsewhere.
  private worktreeUser(sessionId: string, dir: string): string | undefined {
    const inside = (cwd?: string) => Boolean(cwd) && (cwd === dir || cwd!.startsWith(dir + "/"));
    if (this.starting.has(sessionId) || this.claiming.has(sessionId)) return "ccrc";
    for (const s of [...this.owned.values(), ...this.wrapped.values()]) if (!s.closed && (s.id === sessionId || inside(s.cwd))) return s.host;
    return liveProcesses({ fresh: true }).find((l) => l.sessionId === sessionId || inside(l.cwd))?.host;
  }

  async worktreeStatus(sessionId: string): Promise<WorktreeStatus> {
    const t = await this.worktreeOfSession(sessionId);
    const st = await worktreeStatus(t);
    const running = this.worktreeUser(sessionId, t.path);
    return running ? { ...st, running } : st;
  }

  // Only by the user's hand, and never while a process works in the worktree.
  async worktreeRemove(sessionId: string, discard: boolean, seen?: WorktreeSeen): Promise<WorktreeRemoved> {
    const t = await this.worktreeOfSession(sessionId);
    const running = this.worktreeUser(sessionId, t.path);
    if (running) throw Error(`worktree is in use in ${running}`);
    const done = await removeWorktree(t, discard, seen);
    this.catalog = undefined;
    this.emit("changed");
    await this.restate(sessionId).catch(() => {});
    return done;
  }

  // The new-session screen's calls about a folder resolveFolder allowed. `indexed` hears of a file listing made for it.
  async folderCall(dir: string, op: FolderOp, args: Record<string, unknown>, indexed?: (files: number) => void): Promise<unknown> {
    switch (op) {
      case "files":
        return searchFiles(dir, typeof args.query === "string" ? args.query : "", indexed);
      case "commands":
        return lastCommands(dir);
      case "usage":
        return this.accountUsageFor(dir);
      case "usage_causes":
        return this.accountCausesFor(dir);
      case "git":
        return gitFolderInfo(dir);
    }
  }

  // Plan limits belong to the account, so a session without a process gets them without being resumed.
  private async usage(sessionId: string): Promise<UsageInfo> {
    const s = this.controlled(sessionId);
    if (s && !s.closed) {
      try {
        return await s.usage();
      } catch {}
    }
    return this.accountUsageFor(await this.cwdOf(sessionId), s);
  }

  private accountUsageFor(cwd: string, skip?: SessionCore): Promise<UsageInfo> {
    const kept = this.accountUsage;
    if (kept && Date.now() - kept.at < USAGE_KEEP_MS) return kept.value;
    const value = this.freshAccountUsage(cwd, skip);
    const entry = { at: Date.now(), value };
    this.accountUsage = entry;
    // An answer without limits may come from a process that could not sign in, so it is not kept.
    const forget = () => {
      if (this.accountUsage === entry) this.accountUsage = undefined;
    };
    value.then((u) => u.limits.length || forget(), forget);
    return value;
  }

  // Any running process answers for the account; the session totals it adds are its own, so they are left out.
  private async freshAccountUsage(cwd: string, skip?: SessionCore): Promise<UsageInfo> {
    for (const s of [...this.owned.values(), ...this.wrapped.values()]) {
      if (s === skip || s.closed) continue;
      try {
        return { limits: (await s.usage()).limits };
      } catch {}
    }
    const env = this.probeEnv();
    if (!env) return { limits: [] };
    return this.usageProbe(probeDir(cwd), (await this.claude()).path, env);
  }

  // What the usage went to is read from every transcript of the machine, so any process answers it alike: the session's
  // own first, then any running one, else one started for the question. An answer without causes is not kept.
  private accountCausesFor(cwd: string, first?: SessionCore): Promise<UsageCauses> {
    const kept = this.accountCauses;
    if (kept && Date.now() - kept.at < CAUSES_KEEP_MS) return kept.value;
    const value = this.freshCauses(cwd, first);
    const entry = { at: Date.now(), value };
    this.accountCauses = entry;
    const forget = () => {
      if (this.accountCauses === entry) this.accountCauses = undefined;
    };
    value.then((c) => c.none && forget(), forget);
    return value;
  }

  private async freshCauses(cwd: string, first?: SessionCore): Promise<UsageCauses> {
    for (const s of new Set([first, ...this.owned.values(), ...this.wrapped.values()])) {
      if (!s || s.closed) continue;
      try {
        return await s.usageCauses();
      } catch {}
    }
    return this.causesProbe(probeDir(cwd), (await this.claude()).path, this.launchEnv());
  }

  // The conversation as Claude Code keeps it in the transcript, whether a process runs it or not.
  async exportConversation(sessionId: string, args: Record<string, unknown>): Promise<ExportInfo> {
    if (this.temps.has(sessionId)) throw Error("not for a temporary session");
    const cwd = await this.cwdOf(sessionId);
    const items = await loadHistory(sessionId, cwd);
    if (!items.length) throw Error("nothing to export");
    const info = await this.info(sessionId).catch(() => undefined);
    const title = this.controlled(sessionId)?.title || (info ? titleOf(info) : "");
    return exportMarkdown(items, { title, cwd, sessionId, at: new Date(), tz: timeZone(args.tz), tools: args.tools !== false, ...(isLang(args.lang) ? { lang: args.lang } : {}) });
  }

  // What reading a linked file needs: the folder the session started in, the one it last worked in,
  // its running Claude Code process if there is one, and the file roots every session may read. A temporary session
  // reads only its own folders and those it was given, and once stopped its tried-out folders as their layers show them.
  async fileAccess(sessionId: string): Promise<{ start: string; latest?: string; session?: SessionCore; fileRoots: string[]; own?: string[]; layers?: Layer[] }> {
    const temp = this.temps.get(sessionId);
    if (temp) {
      const session = this.liveSession(sessionId);
      return { start: temp.cwd, session, own: [temp.cwd, ...temp.dirs], fileRoots: [temp.work, ...temp.rules.folders.map((f) => f.path)], ...(session ? {} : { layers: temp.layers }) };
    }
    const start = await this.cwdOf(sessionId);
    const latest = await lastCwd(sessionId, start);
    return { start, latest: latest !== start ? latest : undefined, session: this.liveSession(sessionId), fileRoots: this.fileRoots() };
  }

  liveSession(sessionId: string): SessionCore | undefined {
    const s = this.controlled(sessionId);
    return s && !s.closed ? s : undefined;
  }

  // The transcript of a known session, where the images of its messages are read from.
  async transcriptFile(sessionId: string): Promise<string | undefined> {
    return transcriptPath(sessionId, await this.cwdOf(sessionId));
  }

  // Where the pictures of a tool call's result are read from: the session's transcript, or that of its subagent `agent`.
  async toolTranscript(sessionId: string, agent?: string): Promise<string | undefined> {
    const cwd = await this.cwdOf(sessionId);
    return agent ? (await agentFile(sessionId, cwd, { agentId: agent }))?.file : transcriptPath(sessionId, cwd);
  }

  // A SendUserFile call of the session as Claude Code reported it, found by its id: in the conversation a process here
  // runs, in the session's transcript, or in the transcript of the subagent `agent` that made it. Never by a path.
  async sentCall(sessionId: string, call: string, agent?: string): Promise<SentCall | undefined> {
    const cwd = await this.cwdOf(sessionId);
    if (agent) return sentCall(await agentItem(sessionId, cwd, agent, call).catch(() => undefined));
    const s = this.controlled(sessionId);
    const live = s && sentCall(s.builder.items.find((i) => i.id === call));
    return live ?? this.sent.find(sessionId, call, async () => transcriptPath(sessionId, cwd));
  }

  private async cwdOf(sessionId: string): Promise<string> {
    const cwd = this.controlled(sessionId)?.cwd ?? this.temps.get(sessionId)?.cwd ?? (await this.info(sessionId))?.cwd;
    if (!cwd) throw Error("unknown session");
    return cwd;
  }

  pendingRequest(sessionId: string, requestId: string): PendingRequest | undefined {
    return this.controlled(sessionId)?.pending.get(requestId)?.request;
  }

  answer(sessionId: string, requestId: string, answer: Parameters<SessionCore["answer"]>[1]): Promise<void> {
    return this.get(sessionId).answer(requestId, answer);
  }

  interrupt(sessionId: string): Promise<void> {
    return this.get(sessionId).interrupt();
  }

  // Model, mode, effort and ultracode change a running session at once, and a temporary one goes on with them once
  // resumed; a session without a process keeps them for when the broker next starts it.
  async setMode(sessionId: string, mode: PermissionModeName): Promise<void> {
    const s = this.controlled(sessionId);
    if (s) {
      await s.setMode(mode);
      // Kept here too, as VS Code may close the session before a turn runs in it.
      if (this.wrapped.get(sessionId) === s) this.starts.set(sessionId, { ...this.starts.get(sessionId), mode }, tabOf(s));
      return;
    }
    if (!PERMISSION_MODES.includes(mode)) throw Error(`mode ${mode} is not available remotely`);
    return this.setStart(sessionId, { mode });
  }

  async setModel(sessionId: string, model: string): Promise<void> {
    const s = this.controlled(sessionId);
    if (s) return this.keepTemp(s.setModel(model), sessionId, { model });
    if (!MODEL_NAME.test(model) || (this.models.length && !this.models.some((m) => m.value === model))) throw Error("unknown model");
    return this.setStart(sessionId, { model });
  }

  setEffort(sessionId: string, effort: EffortName): Promise<void> {
    const s = this.controlled(sessionId);
    return s ? this.keepTemp(s.setEffort(effort), sessionId, { effort }) : this.setStart(sessionId, { effort });
  }

  setUltracode(sessionId: string, on: boolean): Promise<void> {
    const s = this.controlled(sessionId);
    return s ? this.keepTemp(s.setUltracode(on), sessionId, { ultracode: on }) : this.setStart(sessionId, { ultracode: on });
  }

  setFast(sessionId: string, on: boolean): Promise<void> {
    const s = this.controlled(sessionId);
    return s ? this.keepTemp(s.setFast(on), sessionId, { fast: on }) : this.setStart(sessionId, { fast: on });
  }

  setThinking(sessionId: string, on: boolean): Promise<void> {
    const s = this.controlled(sessionId);
    return s ? this.keepTemp(s.setThinking(on), sessionId, { thinking: on }) : this.setStart(sessionId, { thinking: on });
  }

  private async keepTemp(changed: Promise<void>, sessionId: string, change: StartSettings): Promise<void> {
    await changed;
    const e = this.temps.get(sessionId);
    if (e) this.temps.keepStart(e, change);
  }

  // Not for a stopped temporary session: it goes on with what it last ran with, which only its own folder keeps.
  private async setStart(sessionId: string, change: StartSettings): Promise<void> {
    if (this.starting.has(sessionId)) throw Error("session is starting");
    if (this.temps.has(sessionId)) throw Error("a stopped temporary session changes these once it goes on");
    const info = await this.info(sessionId);
    if (!info?.cwd) throw Error("unknown session");
    await this.starts.current(sessionId, transcriptPath(sessionId, info.cwd), settingsMode);
    const other = liveProcesses({ fresh: true }).find((l) => l.sessionId === sessionId);
    if (other) throw Error(`session is open in ${other.host}`);
    if (this.controlled(sessionId)) throw Error("session started meanwhile");
    const next: StartSettings = { ...this.starts.get(sessionId), ...change };
    if (!next.ultracode) delete next.ultracode;
    if (!next.fast) delete next.fast;
    if (next.thinking !== false) delete next.thinking;
    this.starts.set(sessionId, next);
    await this.restate(sessionId);
  }

  startSettings(sessionId: string): StartSettings | undefined {
    return this.starts.get(sessionId);
  }

  // A session goes on in the permission mode it last ran in. One VS Code ran keeps its mode when the broker runs its turn
  // on, or when the user's settings start in another; one it only opened goes on as it did before, or in the mode it is
  // in last once one was chosen for it here.
  private keepStart(s: SessionCore, reason: string, ran: boolean): StartSettings | undefined {
    if (this.temps.has(s.id)) return undefined;
    const chosen = this.starts.chosenIn(s.id, tabOf(s));
    if (s instanceof BrokerSession) this.starts.set(s.id, s.goesOnWith());
    else if (ran || chosen) {
      const mode = PERMISSION_MODES.find((m) => m === s.permissionMode);
      this.starts.dropMode(s.id, ran);
      if (mode && (reason === "vscode_left" || chosen || mode !== settingsMode())) this.starts.set(s.id, { ...this.starts.get(s.id), mode }, tabOf(s));
    }
    return reason === "handed_off" ? undefined : this.starts.get(s.id);
  }

  // A broker that is killed closes no session, so what a running one goes on with is kept as it changes, and anew as a turn
  // has `ended`: one that ran after it was kept counts as another program's.
  private keepRunning(s: BrokerSession, ended = false): void {
    const start = s.goesOnWith();
    const kept = this.starts.get(s.id);
    if (!s.tempMark && !s.closed && ((ended && kept) || JSON.stringify(start) !== JSON.stringify(kept ?? {}))) this.starts.set(s.id, start);
  }

  async release(sessionId: string): Promise<void> {
    if (this.wrapped.has(sessionId)) throw Error("session runs in VS Code");
    await this.owned.get(sessionId)?.close("released");
  }

  async closeAll(): Promise<void> {
    clearInterval(this.sweeper);
    clearInterval(this.tempWatch);
    this.outside.stop();
    for (const timer of this.finding.values()) clearTimeout(timer);
    this.finding.clear();
    for (const id of [...this.left.keys()]) this.cancelLeft(id);
    await Promise.all([...this.owned.values()].map((s) => s.close("shutdown")));
  }

  // A conversation process VS Code started, connected through its wrapper. The session it runs is
  // known from the launch arguments or from the first line that names it; what the wrapper reports
  // before that is kept and replayed in order.
  attachLink(link: Link): void {
    let session: WrappedSession | undefined;
    let claiming = false;
    // The session a launch claimed and, once it started on a copy instead, who kept the original.
    let claimed: string | undefined;
    let copyHolder: string | undefined;
    let early: { from: "out" | "in" | "settled" | "held"; v: unknown; at: string }[] = [];
    const bind = (id: string) => {
      if (session?.id === id || !link.usable) return;
      session?.end("switched");
      const cwd = link.hello?.cwd ?? "";
      const s = new WrappedSession(link, id, cwd);
      s.reachable = () => this.remoteReachable();
      s.watched = () => this.remoteWatching();
      if (copyHolder !== undefined && id !== claimed) {
        s.copyHolder = copyHolder;
        copyHolder = undefined;
      }
      session = s;
      const prev = this.wrapped.get(id);
      this.wrapped.set(id, s);
      prev?.end("replaced");
      this.cancelLeft(id);
      // Phone messages the broker's process never took in stay, as not sent, in the phone's view of the tab it handed the
      // session to.
      const ended = this.ended.get(id);
      const unsent = ended?.reason === "handed_off" ? ended.unsent : [];
      this.adopt(s, ended?.reason === "handed_off");
      // Whether its folder mutes it is known from here on, also for a session the broker has not listed yet.
      this.tellPush(link);
      for (const h of early) {
        guarded(lineKind(h.from, h.v), () => {
          if (h.from === "out") s.onOut(h.v as Record<string, unknown>, h.at);
          else if (h.from === "in") s.onIn(h.v as Record<string, unknown>);
          else if (h.from === "held") s.onHeld(h.v);
          else s.onSettled(h.v);
        });
      }
      early = [];
      this.audit?.log("attach", { sessionId: id, wpid: link.hello?.wpid });
      void this.attachReads
        .run(id, () => loadHistory(id, cwd))
        .catch(() => [])
        .then((history) => {
          s.seed(unsent.length ? [...history, ...unsent] : history);
          this.seedGauge(s);
          this.seedCache(s);
          if (this.current(s)) this.emit("attached", id);
        })
        .catch((e: unknown) => console.error(`ccrc: attaching ${id} failed: ${e instanceof Error ? e.message : String(e)}`));
    };
    const keep = (from: "out" | "in" | "settled" | "held", v: unknown) => {
      if (early.length < EARLY_LINES_MAX) early.push({ from, v, at: new Date().toISOString() });
    };
    link.on("hello", (h: Hello) => {
      if (Array.isArray(h.caps) && h.caps.includes("claude_push")) {
        this.pushLinks.set(link, "");
        this.tellPush(link);
      }
      if (!h.claim) {
        if (link.sessionId) bind(link.sessionId);
        return;
      }
      const id = h.claim;
      claiming = true;
      claimed = id;
      this.claiming.add(id);
      void this.claim(id, link)
        .catch((): Claim => ({ fork: false }))
        .then(({ fork, holder, title, notice, continue: cut }) => {
          try {
            link.send({ t: "claim_ok", ...(fork ? { fork: true } : {}), ...(title ? { title } : {}), ...(notice ? { notice } : {}), ...(cut ? { continue: true } : {}) });
            if (fork) {
              link.sessionId = undefined;
              copyHolder = holder ?? "";
            } else if (link.sessionId) bind(link.sessionId);
          } finally {
            claiming = false;
            this.claiming.delete(id);
          }
        })
        .catch((e: unknown) => console.error(`ccrc: opening ${id} in VS Code failed: ${e instanceof Error ? e.message : String(e)}`));
    });
    link.on("session", (id: string) => {
      if (!claiming) bind(id);
      this.tellPush(link);
    });
    link.on("out", (m: Record<string, unknown>) => (session ? session.onOut(m) : keep("out", m)));
    link.on("in", (m: Record<string, unknown>) => (session ? session.onIn(m) : keep("in", m)));
    link.on("settled", (id: unknown) => (session ? session.onSettled(id) : keep("settled", id)));
    link.on("held", (id: unknown) => (session ? session.onHeld(id) : keep("held", id)));
    link.on("rejected", (id: unknown, reason: unknown) => session?.onRejected(id, reason));
    link.on("exit", (code: unknown, signal: unknown, hostLeft: unknown, running: unknown) => {
      const s = session;
      if (!s) return;
      const goOn = hostLeft === true && running === true && !link.handedOver && this.continueAfterVscode() && this.brokerSessions().ready;
      s.exited(code, signal, hostLeft, running, goOn);
      if (goOn && s.closedReason === "vscode_left") this.continueLater(s.id);
    });
    link.on("close", () => {
      this.pushLinks.delete(link);
      session?.end("vscode_closed");
    });
    link.on("ask_working", () => link.send({ t: "working", sessions: this.working() }));
  }

  // The sessions this broker runs that are at work: a restart of the broker stops them.
  working(): WorkingSession[] {
    return [...this.owned.values()]
      .filter((s) => !s.closed && (s.busy || s.pending.size > 0 || s.tasks.running() || s.scheduledUntil > Date.now()))
      .map((s) => ({
        id: s.id,
        ...(s.title ? { title: s.title } : {}),
        cwd: s.cwd,
        busy: s.busy,
        requests: s.pending.size,
        tasks: s.tasks.values().filter((t) => t.status === "running").length,
      }));
  }

  // Lets a VS Code launch that resumes `sessionId` start: the broker's own process for it is handed over (handOff), a VS
  // Code tab it rests in hands it over at once (handOver), and any other process that holds it gets a moment to end. If
  // one still holds it, VS Code starts on a copy instead, so two processes never write the same session. A wrapper that
  // can show it gets told which happened, and names its copy. A turn the broker cut, or was about to run on after VS Code
  // left it (continueLater), goes on in the launch.
  private async claim(sessionId: string, link: Link): Promise<Claim> {
    await this.starting.get(sessionId)?.catch(() => {});
    const left = this.cancelLeft(sessionId);
    const s = this.owned.get(sessionId);
    let cut = false;
    if (s) {
      const how = await this.handOff(s, link);
      if (how === "copy") {
        this.audit?.log("handoff", { sessionId, to: "VS Code", forked: true, heldBy: s.host, busy: true });
        return { fork: true, holder: s.host, ...(this.notices(link) ? await this.copyNotice(sessionId, s.host, true, true) : {}) };
      }
      if (!link.usable) {
        // VS Code left before it had the session: a turn the broker's process gave up goes on as one VS Code left.
        if (how === "cut" && this.continueAfterVscode()) this.continueLater(sessionId);
        return { fork: false };
      }
      cut = how === "cut";
      this.audit?.log("handoff", { sessionId, to: "VS Code", ...(cut ? { continued: true } : {}) });
    }
    const asked = await this.handOver(sessionId, link);
    const until = Date.now() + this.timing.handoffOtherMs;
    let told = asked?.handedOver === true;
    for (;;) {
      const moved = asked?.handedOver === true;
      const holder = liveProcesses({ fresh: true }).find((l) => l.sessionId === sessionId) ?? this.openedIn(sessionId, link);
      if (!holder && !moved) {
        if (cut) return { fork: false, continue: true, ...(this.notices(link) ? { notice: HOLD_TEXT[this.lang()].continued } : {}) };
        return left && this.continues(link) ? { fork: false, continue: true } : { fork: false };
      }
      if (!holder) {
        this.audit?.log("handoff", { sessionId, to: "VS Code", moved: true, from: "VS Code" });
        return { fork: false, ...(this.notices(link) ? { notice: HOLD_TEXT[this.lang()].moved } : {}) };
      }
      if (Date.now() >= until) {
        const answering = holder.status === "busy";
        this.audit?.log("handoff", { sessionId, to: "VS Code", forked: true, heldBy: holder.host, ...(answering ? { busy: true } : {}) });
        return { fork: true, holder: holder.host, ...(this.notices(link) ? await this.copyNotice(sessionId, holder.host, answering) : {}) };
      }
      if (!told) link.send({ t: "claim_wait", ms: this.timing.handoffOtherMs + 2000 });
      told = true;
      await sleep(250);
    }
  }

  // Gives the session up between tool calls: running ones get handoffToolMs to end, the next is held back (parking) for the
  // next process to call again, as it writes an answer or asks a request again. "copy" (a call still running, long work:
  // TaskBook.long) and "gone" (VS Code left first) let the held calls go on here. An old wrapper gets a stop.
  private async handOff(s: BrokerSession, link: Link): Promise<"done" | "cut" | "copy" | "gone"> {
    if (!this.continues(link)) {
      link.send({ t: "claim_wait", ms: this.timing.handoffTurnMs + 12_000 });
      if (!(await s.idle(this.timing.handoffTurnMs))) await s.interrupt().catch(() => {});
      await s.close("handed_off");
      return "done";
    }
    link.send({ t: "claim_wait", ms: this.timing.handoffToolMs + 12_000 });
    const until = Date.now() + this.timing.handoffToolMs;
    let work = s.handoffWork();
    for (;;) {
      s.parking = work !== "long";
      if ((work !== "tool" && work !== "long") || s.closed || !link.usable || Date.now() >= until) break;
      await sleep(200);
      work = s.handoffWork();
    }
    if (s.closed) return "done";
    if (work === "tool" || work === "long" || !link.usable) {
      s.unpark();
      return link.usable ? "copy" : "gone";
    }
    const cut = work !== "none";
    if (cut) {
      try {
        this.turns.handed(s.id);
      } catch {}
    }
    await s.close("handed_off", cut);
    return cut ? "cut" : "done";
  }

  // VS Code left in the middle of a turn of the session. Unless a VS Code process opens the session meanwhile, or a phone
  // message starts it here first (activate), the broker runs the turn on after leftWaitMs.
  private continueLater(sessionId: string): void {
    this.cancelLeft(sessionId);
    const timer = setTimeout(() => {
      this.left.delete(sessionId);
      void this.continueLeft(sessionId);
    }, this.timing.leftWaitMs);
    timer.unref();
    this.left.set(sessionId, timer);
  }

  // Whether a continuation was waiting.
  private cancelLeft(sessionId: string): boolean {
    const timer = this.left.get(sessionId);
    if (!timer) return false;
    clearTimeout(timer);
    this.left.delete(sessionId);
    return true;
  }

  // A turn that cannot run here, as one that ran too often or a process that holds the session, ends as closed in VS Code.
  private async continueLeft(sessionId: string): Promise<void> {
    if (this.controlled(sessionId) || this.claiming.has(sessionId) || this.starting.has(sessionId)) return;
    try {
      await this.activate(sessionId, true);
    } catch (e) {
      console.error(`ccrc: continuing ${sessionId} failed: ${e instanceof Error ? e.message : String(e)}`);
      const ended = this.ended.get(sessionId);
      if (ended?.reason !== "vscode_left") return;
      ended.reason = "vscode_closed";
      await this.restate(sessionId).catch(() => {});
    }
  }

  private takeTurn(sessionId: string): boolean {
    try {
      return this.turns.take(sessionId);
    } catch {
      return false;
    }
  }

  continueAfterVscode(): boolean {
    return this.cfg.continueAfterVscode !== false;
  }

  // continueAfterVscode as the remote user turned it on or off; the config file is written by the caller.
  setContinueAfterVscode(on: boolean): void {
    if (this.continueAfterVscode() === on) return;
    this.cfg.continueAfterVscode = on;
    this.emit("options_changed");
  }

  // The tab the session rests in, the only process holding it, ends its Claude Code for the new one when its wrapper can.
  // Gives the asked tab's link: its handedOver tells whether the tab did, even when it answered after the wait.
  private async handOver(sessionId: string, link: Link): Promise<Link | undefined> {
    const holders = liveProcesses({ fresh: true }).filter((l) => l.sessionId === sessionId);
    const w = this.wrapped.get(sessionId);
    if (holders.length !== 1 || !w?.restsIn(holders[0])) return undefined;
    link.send({ t: "claim_wait", ms: this.timing.handOverAskMs + this.timing.handoffOtherMs + 2000 });
    await w.handOver(HOLD_TEXT[this.lang()].stopped, this.timing.handOverAskMs);
    return w.link;
  }

  // Another tab the broker let start on the session holds it before its Claude Code shows in the session registry.
  private openedIn(sessionId: string, link: Link): { host: string; status?: string } | undefined {
    const w = this.wrapped.get(sessionId);
    return w && w.link !== link && w.link.usable && !w.closed ? { host: w.host, status: w.busy ? "busy" : undefined } : undefined;
  }

  private lang(): Lang {
    try {
      return this.holdLang();
    } catch {
      return envLang(process.env);
    }
  }

  private notices(link: Link): boolean {
    return Array.isArray(link.hello?.caps) && link.hello.caps.includes("claim_notice");
  }

  private continues(link: Link): boolean {
    return Array.isArray(link.hello?.caps) && link.hello.caps.includes("claim_continue");
  }

  // long: the broker keeps the original for work it would lose (handOff).
  private async copyNotice(sessionId: string, host: string, answering: boolean, long = false): Promise<{ title?: string; notice: string }> {
    const lang = this.lang();
    const words = HOLD_TEXT[lang];
    const info = await this.info(sessionId).catch(() => undefined);
    const title = copyTitle((info ? titleOf(info) : "") || this.controlled(sessionId)?.title || "", lang);
    return { ...(title ? { title } : {}), notice: long ? words.long : words.copy(words.holder[holderKind(host)], answering) };
  }

  // Closes processes nobody is looking at once they have been idle for a while.
  private async sweep(): Promise<void> {
    const limit = this.cfg.sessionIdleMinutes * 60_000;
    for (const s of this.owned.values()) {
      if (s.id === this.viewed || s.busy || s.pending.size || s.tasks.running() || s.scheduledUntil > Date.now()) continue;
      if (Date.now() - s.lastActivity > limit) await s.close("idle");
    }
    for (const [id, e] of this.ended) if (Date.now() - e.at > (e.reason === "crashed" ? CRASHED_KEEP_MS : ENDED_KEEP_MS)) this.ended.delete(id);
  }

  // handedOff: VS Code takes the session from a process here, and with its first turn all that was kept of that one goes.
  private adopt(s: SessionCore, handedOff = false): void {
    if (s instanceof BrokerSession) {
      this.owned.set(s.id, s);
      s.pushNotice = (toolUseId, message) => this.claudeNotice?.(s.id, toolUseId, message);
    }
    this.ended.delete(s.id);
    const send = (msg: ServerMsg) => {
      if (this.current(s)) this.emit("event", s.id, msg);
    };
    s.on("item", (item: DisplayItem) => send({ t: "item", sessionId: s.id, item, prev: s.builder.prevId(item.id) }));
    s.on("stream", (text: string, thinking: boolean) => send({ t: "stream", sessionId: s.id, text, thinking }));
    s.on("pending_add", (request: PendingRequest) => {
      send({ t: "pending_add", sessionId: s.id, request });
      this.emit("changed");
    });
    s.on("pending_remove", (requestId: string) => {
      send({ t: "pending_remove", sessionId: s.id, requestId });
      this.emit("changed");
    });
    let ran = false;
    s.on("state", () => {
      if (s.busy && !ran) {
        ran = true;
        if (handedOff) this.starts.delete(s.id);
        else if (!(s instanceof BrokerSession)) this.starts.dropMode(s.id);
      }
      if (s instanceof BrokerSession) this.keepRunning(s);
      send({ t: "state", sessionId: s.id, state: s.state() });
    });
    // A temporary session's window is learned for its model only, never under its id.
    s.on("window", (model: string | undefined, w: ContextWindow) => this.windows.learn(model, w, this.temps.has(s.id) ? undefined : s.id));
    s.on("models", (models: ModelInfo[]) => this.setModels(models));
    s.on("applied", (model: string, ultracode: boolean) => this.ultracodeModels.learn(model, ultracode));
    s.on("turn_end", (end: TurnEnd) => {
      if (s instanceof BrokerSession && !s.closed) {
        this.keepRunning(s, true);
        try {
          this.turns.completed(s.id);
        } catch {}
      }
      if (this.current(s)) this.emit("turn_end", s.id, end);
    });
    s.on("host_input", (at: number) => {
      if (this.current(s)) this.markRead(s.id, at);
    });
    s.on("copy_started", (holder: string) => {
      if (this.current(s)) this.emit("copy_started", s.id, holder);
    });
    s.on("title", () => {
      this.catalog = undefined;
      this.emit("changed");
    });
    s.on("cwd", () => {
      this.catalog = undefined;
      this.emit("changed");
    });
    s.on("closed", (reason: string) => {
      if (!this.current(s)) return;
      if (this.owned.get(s.id) === s) this.owned.delete(s.id);
      if (this.wrapped.get(s.id) === s) this.wrapped.delete(s.id);
      const unsent = s.builder.items.filter((i) => i.kind === "note" && i.code === "unsent");
      this.ended.set(s.id, { reason, at: Date.now(), unsent });
      this.sent.add(s.id, s.builder.items);
      this.catalog = undefined;
      const start = this.keepStart(s, reason, ran || reason === "vscode_left");
      this.emit("event", s.id, { t: "state", sessionId: s.id, state: { ...s.state(), ...(start ? { start } : {}) } });
      void folderState(s.cwd).then(async (state) => {
        if (state === "missing") await this.restate(s.id).catch(() => {});
      });
      this.emit("changed");
      this.emit("detached", s.id);
      this.outside.soon();
    });
    this.catalog = undefined;
    this.emit("changed");
    this.outside.soon();
  }

  // Temporary sessions (temp-session.ts). main.ts loads those of this boot once the broker starts, each held again to
  // the folders a new one may be given, and has whether they can start here measured.
  async loadTemps(): Promise<void> {
    const known = await this.knownFolders();
    this.temps.load((p) => this.tempFolder(p, known));
    void this.temps.available();
  }

  isTemp(sessionId: string): boolean {
    return this.temps.has(sessionId);
  }

  tempAvailable(fresh = false): Promise<TempAvailability> {
    return this.temps.available(fresh);
  }

  private async knownFolders(): Promise<Set<string>> {
    return new Set((await this.infos().catch(() => [])).map((i) => i.cwd).filter((c): c is string => Boolean(c)));
  }

  // Whether a temporary session's Claude Code may still touch its folders: it runs, starts, or has not yet ended.
  private tempRunning(sessionId: string): boolean {
    const s = this.owned.get(sessionId);
    return this.starting.has(sessionId) || Boolean(s && (!s.closed || !s.exited));
  }

  // A folder a temporary session may be given, or copy files into: one new sessions may start in or a file root, by its
  // real path (on a remote mount, as tempChecks found it or as a session kept it), never the home folder nor one holding
  // or inside Claude Code's, the sign-in's, ccrc's or the temporary sessions' own folders.
  private tempFolder(p: string, known: Set<string>, checked?: Map<string, string | TempError>): string {
    const seen = checked?.get(p);
    if (seen instanceof TempError) throw seen;
    let dir: string;
    if (seen !== undefined || remoteMount(p)) dir = seen ?? path.resolve(p);
    else {
      try {
        dir = fs.realpathSync(p);
      } catch {
        throw new TempError("folder does not exist");
      }
      if (!fs.statSync(dir).isDirectory()) throw new TempError("not a folder");
    }
    const real = (d: string) => {
      if (remoteMount(d)) return d;
      try {
        return fs.realpathSync(d);
      } catch {
        return d;
      }
    };
    const allowed = known.has(dir) || [...this.cfg.roots, ...this.fileRoots()].some((r) => within(dir, real(r)));
    if (!allowed) throw new TempError("folder is not allowed for new sessions");
    const kept = [paths.claudeConfigDir, path.join(paths.home, ".claude"), claudeSignInDir().dir, paths.configDir, paths.stateDir, tempPaths.memory, tempPaths.disk].map(real);
    if (within(real(paths.home), dir) || kept.some((k) => within(k, dir) || within(dir, k)) || isSecretPath(dir)) throw new TempError("folder is not allowed for a temporary session");
    return dir;
  }

  // Starts a temporary session: its folder is laid out, Claude Code starts in it by the rules, and a start that fails
  // leaves nothing behind.
  async createTemp(req: unknown, opts: { model?: string; mode?: PermissionModeName; effort?: EffortName; ultracode?: boolean; fast?: boolean; thinking?: boolean }): Promise<BrokerSession> {
    const env = this.launchEnv();
    const av = await this.temps.available();
    if (!av.sandbox) throw Error(`temporary sessions cannot start here: ${av.why?.sandbox ?? ""}`);
    const known = await this.knownFolders();
    const asked = (req as { folders?: unknown } | null)?.folders;
    const checked = await tempChecks(Array.isArray(asked) ? asked.map((f) => (f as { path?: unknown } | null)?.path) : []);
    const rules = tempRules(req, (p) => this.tempFolder(p, known, checked));
    if (rules.folders.some((f) => f.mode === "tryout") && !av.tryout) throw Error(`folders cannot be tried out here: ${av.why?.tryout ?? ""}`);
    const hidden = await gitHiddenFolders(rules);
    const memory = rules.memory === "copy" ? await remoteMemory(rules.folders) : undefined;
    const instructions = rules.memory === "copy" ? await remoteInstructions(rules.folders) : undefined;
    const cli = await this.claude();
    const start = { ...opts, mode: opts.mode ?? TEMP_MODE };
    const e = this.temps.make(randomUUID(), hidden.length ? { ...rules, gitHidden: hidden } : rules, start, memory, instructions);
    let s: BrokerSession;
    try {
      s = this.startTemp(e, { ...start, claudePath: cli.path, env });
    } catch (err) {
      this.temps.erase(e.id);
      throw err;
    }
    if (memory && [...memory.values()].includes("slow")) {
      const item = s.builder.note("memory", undefined, new Date().toISOString());
      if (item) s.emit("item", item);
    }
    this.logCli(s.id, cli);
    try {
      await s.started(TEMP_START_MS);
    } catch (err) {
      await s.close("failed");
      this.temps.erase(e.id);
      this.emit("changed");
      throw err;
    }
    return s;
  }

  private startTemp(e: TempEntry, opts: StartOptions, history: DisplayItem[] = [], title?: string): BrokerSession {
    const l = this.temps.launch(e);
    const s = new BrokerSession(e.id, l.cwd, history, title);
    s.tempMark = () => this.temps.mark(e.id);
    // The mode it runs in, however that changed, is the mode it goes on with.
    s.on("state", () => {
      const mode = PERMISSION_MODES.find((m) => m === s.permissionMode);
      if (mode && this.controlled(e.id) === s) this.temps.keepStart(e, { mode });
    });
    this.adopt(s);
    s.start({
      ...opts,
      env: { ...opts.env, ...l.env },
      suggestions: this.vscodeChat().promptSuggestions,
      isolated: { settings: l.settings, mcpServers: l.mcpServers, dirs: l.dirs, ...(l.wrap ? { wrap: l.wrap } : {}), refuse: l.refuse },
    });
    return s;
  }

  // A stopped temporary session goes on from its own transcript, by the same rules and with the settings it last had.
  private async resumeTemp(e: TempEntry): Promise<SessionCore> {
    const env = this.launchEnv();
    const remote = e.rules.folders.filter((f) => remoteMount(f.path));
    if ((await Promise.all(remote.map((f) => folderState(f.path)))).includes("slow")) throw new TempError("folder is not responding");
    const history = await loadHistory(e.id, e.cwd).catch(() => []);
    const cli = await this.claude();
    const now = this.controlled(e.id);
    if (now) return now;
    const s = this.startTemp(e, { resume: true, ...e.start, mode: e.start?.mode ?? TEMP_MODE, claudePath: cli.path, env }, [...history, ...(this.ended.get(e.id)?.unsent ?? [])]);
    this.logCli(s.id, cli);
    return s;
  }

  private async tempIdle(sessionId: string): Promise<{ items: DisplayItem[]; state: LiveState }> {
    const e = this.temps.get(sessionId)!;
    const items = await loadHistory(sessionId, e.cwd).catch(() => []);
    const unsent = this.ended.get(sessionId)?.unsent ?? [];
    const temp = this.temps.mark(sessionId);
    return { items: unsent.length ? [...items, ...unsent] : items, state: { sessionId, cwd: e.cwd, state: "inactive", busy: false, ...(temp ? { temp } : {}), ...(e.start ? { start: e.start } : {}) } };
  }

  // A temporary session's unread mark is kept only with it; true when the session is one.
  private tempUnread(sessionId: string, on: boolean): boolean {
    const e = this.temps.get(sessionId);
    if (!e) return false;
    if (Boolean(e.unread) !== on) {
      e.unread = on;
      this.emit("changed");
    }
    return true;
  }

  // Running ones get their mark; stopped ones of this boot are listed without a process. None is hidden or archived, and
  // each is named as its own transcript names it.
  private async tempListed(out: SessionSummary[]): Promise<void> {
    const listed = new Set(out.map((o) => o.id));
    for (const e of this.temps.all()) {
      if (listed.has(e.id)) continue;
      const file = transcriptPath(e.id, e.cwd);
      const at = file ? fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs : undefined;
      out.push({ id: e.id, title: "", cwd: e.cwd, lastModified: Math.round(at ?? e.createdAt), createdAt: e.createdAt, state: "inactive" });
    }
    await Promise.all(
      out.map(async (o) => {
        const e = this.temps.get(o.id);
        const temp = this.temps.mark(o.id);
        if (!e || !temp) return;
        for (const k of ["hidden", "folderHidden", "archived", "vscodeArchived", "folderMissing"] as const) delete o[k];
        o.temp = temp;
        if (e.unread) o.unread = true;
        if (!o.title) o.title = await this.tempTitle(e);
      }),
    );
  }

  // A temporary session's name, from its transcript, read again only when the transcript changed.
  private async tempTitle(e: TempEntry): Promise<string> {
    const file = transcriptPath(e.id, e.cwd);
    const at = file ? fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs : undefined;
    if (!file || at === undefined) return "";
    const had = this.tempTitles.get(e.id);
    if (had?.at === at) return had.title;
    const title = await transcriptTitle(e.id, e.cwd).catch(() => "");
    this.tempTitles.set(e.id, { at, title });
    return title;
  }

  // Stops the session; erase takes its folder, layers and transcript with it.
  private async endTemp(sessionId: string, erase: boolean): Promise<{ erased: boolean }> {
    await this.owned.get(sessionId)?.close("temp_end");
    if (erase) {
      this.temps.erase(sessionId);
      this.ended.delete(sessionId);
      this.tempTitles.delete(sessionId);
    }
    this.emit("changed");
    return { erased: erase };
  }

  // The layer asked for. What reads or writes its folder does so with synchronous calls, so the folder has to answer
  // first, and so has a remote mount inside it that the session changed something under.
  private async tempLayer(e: TempEntry, n: unknown): Promise<Layer> {
    const l = typeof n === "number" ? e.layers[n] : undefined;
    if (!l) throw Error("invalid request");
    const inside = remoteUnder(l.folder).filter((at) => fs.existsSync(path.join(l.upper, path.relative(l.folder, at))));
    if ((await Promise.all([l.folder, ...inside].map((p) => folderState(p)))).includes("slow")) throw Error("folder is not responding");
    return l;
  }

  private async tempCall(sessionId: string, op: CallOp, args: Record<string, unknown>): Promise<unknown> {
    const e = this.temps.get(sessionId);
    if (!e) throw Error("not a temporary session");
    if (TEMP_REFUSED.has(op)) throw Error("not for a temporary session");
    const named = (v: unknown): string[] => {
      if (!Array.isArray(v) || !v.length || v.length > TEMP_COPY_MAX || v.some((p) => typeof p !== "string")) throw Error("invalid request");
      return v as string[];
    };
    if (TEMP_TAKES.has(op) && this.tempRunning(sessionId)) throw Error("stop the temporary session first");
    switch (op) {
      case "mark_unread":
        if (typeof args.unread !== "boolean") throw Error("invalid request");
        this.tempUnread(sessionId, args.unread);
        return { unread: args.unread };
      case "temp_info":
        return this.temps.info(e, Boolean(this.liveSession(sessionId)));
      case "temp_end":
        if (args.erase !== undefined && typeof args.erase !== "boolean") throw Error("invalid request");
        return this.endTemp(sessionId, args.erase ?? e.rules.erase === "end");
      case "temp_files":
        return listFiles(e.work);
      case "temp_copy": {
        if (typeof args.to !== "string" || args.to.length > 4096 || (args.overwrite !== undefined && typeof args.overwrite !== "boolean")) throw Error("invalid request");
        return copyOut(e.work, named(args.paths), this.tempFolder(args.to, await this.knownFolders(), await tempChecks([args.to])), args.overwrite === true);
      }
      case "temp_changes": {
        const layers = await Promise.all(e.layers.map((l) => this.tempLayer(e, l.n)));
        const all = await Promise.all(layers.map((l) => layerChanges(l, this.temps.since(e, l.n))));
        return { changes: all.flatMap((c) => c.changes), ...(all.some((c) => c.truncated) ? { truncated: true } : {}) };
      }
      case "temp_diff": {
        const rel = safeRelative(args.path);
        if (!rel) throw Error("invalid request");
        const l = await this.tempLayer(e, args.layer);
        return layerDiff(l, rel, this.temps.since(e, l.n));
      }
      case "temp_apply": {
        if (args.force !== undefined && typeof args.force !== "boolean") throw Error("invalid request");
        const l = await this.tempLayer(e, args.layer);
        return applyLayer(l, named(args.paths), this.temps.since(e, l.n), args.force === true, (rel, at) => this.temps.applied(e, l.n, rel, at));
      }
      case "temp_patch":
        return layerPatch(await this.tempLayer(e, args.layer), named(args.paths));
      default:
        throw Error("unknown request");
    }
  }

  // A running temporary session that outgrew its space, or whose place is nearly full, has its turn stopped and says so
  // in its mark until it shrinks. Each folder is measured in a child process, one measure at a time.
  private watchTemps(): void {
    for (const e of this.temps.all()) {
      const s = this.owned.get(e.id);
      if (!s || s.closed || this.tempMeasuring.has(e.id)) continue;
      this.tempMeasuring.add(e.id);
      void this.temps
        .usage(e)
        .then((u) => {
          const full = Boolean(u.over) || u.used > e.limit || freeBytes(e.root) < TEMP_FREE_LEAST;
          if (full === Boolean(e.full) || s.closed) return;
          e.full = full;
          if (full && s.busy) void s.interrupt().catch(() => {});
          s.emit("state");
          this.emit("changed");
        })
        .finally(() => this.tempMeasuring.delete(e.id));
    }
  }
}

function startOptions(start?: StartSettings): Partial<StartOptions> {
  if (!start) return {};
  const later = start.effort || start.ultracode ? { effort: start.effort, ultracode: start.ultracode } : undefined;
  return { model: start.model, mode: start.mode, ...(later ? { later } : {}), ...(start.fast ? { fast: true } : {}), ...(start.thinking === false ? { thinking: false } : {}) };
}

// The wrapper process a VS Code session runs under, the same one over a new link or a new broker.
function tabOf(s: SessionCore): number | undefined {
  return s instanceof WrappedSession ? s.link.hello?.wpid : undefined;
}

// The permission mode the user's settings start Claude Code in, or nothing when they cannot be read.
function settingsMode(): unknown {
  try {
    return new ClaudeSettings().read().values["permissions.defaultMode"] ?? "default";
  } catch {
    return undefined;
  }
}

// The model the user's settings start Claude Code with.
function settingsModel(): string | undefined {
  try {
    const v = (JSON.parse(fs.readFileSync(claudeSettingsFile(), "utf8")) as { model?: unknown }).model;
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}

const modelsFile = () => path.join(paths.stateDir, "models.json");

// Claude Code lists this from 2.1.300 on; the SDK does not declare it.
function thinkingOffOf(m: ModelInfo): boolean | undefined {
  const v = (m as { supportsThinkingOff?: unknown }).supportsThinkingOff;
  return typeof v === "boolean" ? v : undefined;
}

function modelOptions(list: unknown): ModelOption[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((m): m is ModelInfo => m !== null && typeof m === "object" && typeof m.value === "string" && m.value !== "")
    .map((m) => ({
      value: m.value,
      resolved: typeof m.resolvedModel === "string" ? m.resolvedModel : undefined,
      label: typeof m.displayName === "string" && m.displayName ? m.displayName : m.value,
      description: typeof m.description === "string" ? m.description : undefined,
      efforts: Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels : undefined,
      ...(m.supportsFastMode === true ? { fast: true } : {}),
      ...(thinkingOffOf(m) === undefined ? {} : { thinkingOff: thinkingOffOf(m) }),
    }));
}

// The model list kept from the last broker run.
function loadModels(): ModelOption[] {
  try {
    return modelOptions(JSON.parse(fs.readFileSync(modelsFile(), "utf8")));
  } catch {
    return [];
  }
}
