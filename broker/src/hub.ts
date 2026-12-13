import type { WebSocket } from "ws";
import type { Audit } from "./audit.ts";
import { isLang } from "./lang.ts";
import type { Leases } from "./lease.ts";
import { PASSKEY_CLOSE } from "./passkeys.ts";
import { missedNotes, phoneNotes } from "./phone-notes.ts";
import {
  CALL_OPS,
  FOLDER_OPS,
  MAX_TEXT,
  PERMISSION_MODES,
  PHONE_CAPS,
  QUESTION_MAX,
  SIDE_THREAD_BYTES,
  type Answer,
  type CallOp,
  type ClientMsg,
  type EffortName,
  type ExportInfo,
  type FileChange,
  type GitChanges,
  type HistoryPage,
  type ServerMsg,
  type SideTurn,
  type SnapshotPart,
  type WorktreeChoice,
  type WorktreeRemoved,
} from "./protocol.ts";
import { RemoteActivity } from "./remote-activity.ts";
import { messageBlocks } from "./sessions/attachments.ts";
import type { ContentBlock, SideProgress } from "./sessions/core.ts";
import { tooDeep } from "./sessions/file-read.ts";
import { Follows } from "./sessions/follow.ts";
import type { SessionManager } from "./sessions/manager.ts";
import { HISTORY_CHANGED } from "./sessions/pages.ts";
import { StreamAdds } from "./stream-adds.ts";
import type { TermOverview } from "./term/protocol.ts";
import { cleanTitle } from "./titles.ts";
import type { Uploads } from "./uploads.ts";
import { WORKTREE_NAME_MAX } from "./worktree-names.ts";

const PING_MS = 30_000;
const CHANGED_DEBOUNCE_MS = 300;
const EFFORTS: EffortName[] = ["low", "medium", "high", "xhigh", "max"];
// The files one message carries, as the phone caps them; all of them together are held to the uploads' bytes per message.
export const MAX_ATTACHMENTS = 50;
const ELICIT_ACTIONS = new Set<unknown>(["accept", "decline", "cancel"]);
const DIALOG_CHOICE = /^[a-z_]{1,32}$/;
// Calls that change something are recorded in the audit log.
export const CHANGING_CALLS = new Set<CallOp>(["mcp_toggle", "mcp_reconnect", "rewind", "stop_task", "resume", "set_output_style", "unqueue", "rename", "archive"]);
CHANGING_CALLS.add("background");
// Of an MCP sign-in only the server is recorded: the address it ended on carries its authorization code.
CHANGING_CALLS.add("mcp_authenticate").add("mcp_oauth_callback");
// Of a temporary session's end, copy and apply only that they happened: no paths.
CHANGING_CALLS.add("temp_end").add("temp_copy").add("temp_apply");
// The longest session name taken as typed; it is then cut to the length Claude Code keeps.
const TITLE_ARG_MAX = 2000;
// A repository the Git tab lists, by its path from the session's folder; the log keeps its start.
const REPO_ARG_MAX = 4096;
const REPO_LOGGED_MAX = 1024;
// A folder call refused for a folder is recorded once in this long.
const DENIED_LOG_MS = 60_000;
const DENIED_KEEP = 100;
const DRAFT_ID = /^[A-Za-z0-9-]{1,64}$/;
// A start asked for again with the same draftId in this long gets the session already started; a message sent again with
// the same id, the answer of the first.
const DRAFT_KEEP_MS = 10 * 60_000;
const SENDS_KEPT = 500;
// A side question's thread, as the wrapper takes it, and the phone's id for the question.
const ANSWER_MAX = 100_000;
const THREAD_MAX = 20;
const ASK_ID = /^[A-Za-z0-9-]{1,64}$/;
// The most items a view names as the ones the phone reads.
const KEEP_MAX = 8;

function sideTurns(v: unknown): SideTurn[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > THREAD_MAX) throw Error("invalid request");
  const turns = v.map((t) => {
    const o = t as Partial<SideTurn> | null;
    if (!o || typeof o !== "object" || typeof o.answer !== "string" || o.answer.length > ANSWER_MAX) throw Error("invalid request");
    if (o.notice !== undefined && (typeof o.notice !== "string" || o.notice.length > QUESTION_MAX)) throw Error("invalid request");
    return { question: str(o.question, QUESTION_MAX), answer: o.answer, ...(o.notice ? { notice: o.notice } : {}) };
  });
  const size = turns.reduce((n, t) => n + Buffer.byteLength(t.question) + Buffer.byteLength(t.answer) + Buffer.byteLength(t.notice ?? ""), 0);
  if (size > SIDE_THREAD_BYTES) throw Error("invalid request");
  return turns;
}

function keepIds(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > KEEP_MAX) throw Error("invalid request");
  return v.map((id) => str(id, 128));
}

function askId(v: unknown, optional = false): { ask?: string } {
  if (v === undefined && optional) return {};
  if (typeof v !== "string" || !ASK_ID.test(v)) throw Error("invalid request");
  return { ask: v };
}

function send(ws: WebSocket, msg: ServerMsg): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function str(v: unknown, max = 200): string {
  if (typeof v !== "string" || !v || v.length > max) throw Error("invalid request");
  return v;
}

function worktreeArg(v: unknown): WorktreeChoice {
  const w = v as Partial<WorktreeChoice> | null;
  if (!w || typeof w !== "object" || (w.base !== "fresh" && w.base !== "head")) throw Error("invalid request");
  return { name: str(w.name, WORKTREE_NAME_MAX), base: w.base };
}

function startFlag(m: SessionManager, sessionId: string): { start?: true } {
  return m.isControlled(sessionId) ? {} : { start: true };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sid(v: unknown): string {
  const s = str(v, 64);
  if (!UUID.test(s)) throw Error("invalid request");
  return s;
}

// A page's name for itself and the number of its connection, from /ws?w=&n=.
export interface WindowTag {
  id: string;
  seq: number;
}

// Exactly one browser window drives the broker at a time. A second window with the same login
// waits until its user chooses to take over, which disconnects the first window. A page that connects again replaces
// the connection it had at once, whether that one still answers or not; a connection numbered before its latest is late
// and goes.
export class Hub {
  private manager: SessionManager;
  private leases: Leases;
  private audit: Audit;
  private uploads: Uploads;
  private visible = true;
  private activity: RemoteActivity;
  private active?: WebSocket;
  private device = "";
  private standby = new Map<WebSocket, string>();
  private tokens = new WeakMap<WebSocket, string>();
  private viewing: string | null = null;
  private viewSeq = 0;
  private focus?: string;
  // The first item the phone holds of the viewed session, which a snapshot sent again keeps holding from.
  private from?: string;
  private unwatch?: () => void;
  // For a session followed through its transcript: the items sent for it by id, as JSON, and the first item of the part
  // the phone holds to the end, in which an item it was not sent is new.
  private shown = new Map<string, string>();
  private tail?: string;
  private changedTimer?: NodeJS.Timeout;
  private pinger: NodeJS.Timeout;
  // Set once the broker shuts down; a page that connects after that is turned away to wait for the next broker.
  private closing = false;
  private alive = new WeakSet<WebSocket>();
  private deniedLogged = new Map<string, number>();
  private drafts = new Map<string, { at: number; started: Promise<string> }>();
  private sends = new Map<string, { at: number; done: Promise<void> }>();
  // Uploads made again for a temporary session's message, which go once sent or when the session ends.
  private tempUploads = new Map<string, Set<string>>();
  private windows = new WeakMap<WebSocket, WindowTag>();
  // What each page said it does (PAGE_CAPS), and the stream text the window in use was sent.
  private pageCaps = new WeakMap<WebSocket, ReadonlySet<string>>();
  private adds = new StreamAdds();
  // What the window follows of the session it shows, sent to it as it changes.
  private follows: Follows;
  private notePhone = phoneNotes();
  private noteMissed = missedNotes();
  // Whether a passkey has to confirm the login of a window on this device before it is answered again.
  passkeyDue?: (device: string) => boolean;
  // The build of the web app served now, told to each window as it becomes the one in use.
  webBuild?: () => string | undefined;
  // Called each time a window becomes the one in use.
  windowChanged?: () => void;
  // The files the window in use edits, watched while it is in front (file-watch.ts).
  files?: { set(files: unknown, device: string): Promise<void>; clear(): void; pause(): void; resume(): void };

  constructor(manager: SessionManager, leases: Leases, audit: Audit, uploads: Uploads, activity = new RemoteActivity()) {
    this.manager = manager;
    this.leases = leases;
    this.audit = audit;
    this.uploads = uploads;
    this.activity = activity;
    this.follows = new Follows({
      cwdOf: (id) => manager.sessionCwd(id),
      session: (id) => manager.controlledSession(id),
      push: (sessionId, msg) => {
        if (this.active && sessionId === this.viewing) send(this.active, msg);
      },
    });
    manager.on("event", (sessionId: string, msg: ServerMsg) => {
      if (!this.active || sessionId !== this.viewing) return;
      const out = msg.t === "stream" && "text" in msg && this.pageCaps.get(this.active)?.has("stream_add") ? this.adds.next(msg) : msg;
      if (out) send(this.active, out);
    });
    manager.on("changed", () => this.changed());
    manager.on("options_changed", () => {
      if (this.active) send(this.active, { t: "options_changed" });
    });
    for (const ev of ["attached", "detached"]) {
      manager.on(ev, (sessionId: string) => {
        if (this.active && sessionId === this.viewing) void this.setView(sessionId).catch(() => {});
      });
    }
    leases.on("revoked", (reason: string) => this.revokeAll(reason));
    this.pinger = setInterval(() => this.ping(), PING_MS);
    this.pinger.unref();
  }

  attach(ws: WebSocket, device: string, token: string, tag?: WindowTag, caps: readonly string[] = []): void {
    if (this.closing) {
      ws.close(1012, "restarting");
      return;
    }
    const earlier = tag ? [this.active, ...this.standby.keys()].filter((o): o is WebSocket => o !== undefined && this.windows.get(o)?.id === tag.id) : [];
    if (tag && earlier.some((o) => this.windows.get(o)!.seq >= tag.seq)) {
      ws.terminate();
      return;
    }
    if (tag) this.windows.set(ws, tag);
    this.pageCaps.set(ws, new Set(caps));
    const replaced = this.active !== undefined && earlier.includes(this.active);
    for (const o of earlier) {
      this.standby.delete(o);
      o.terminate();
    }
    this.tokens.set(ws, token);
    this.alive.add(ws);
    ws.on("pong", () => this.alive.add(ws));
    ws.on("message", (data) => void this.onMessage(ws, String(data)));
    ws.on("close", () => {
      this.standby.delete(ws);
      if (ws === this.active) {
        this.active = undefined;
        this.files?.clear();
        void this.setView(null).catch(() => {});
      }
    });
    if (!this.active || replaced) this.activate(ws, device);
    else {
      this.standby.set(ws, device);
      send(ws, { t: "window_conflict" });
    }
  }

  get connected(): boolean {
    return Boolean(this.active);
  }

  // The window in use: the name its page gave itself in /ws?w=, if any, and its device.
  activeWindow(): { id?: string; device: string } | undefined {
    if (!this.active) return undefined;
    const id = this.windows.get(this.active)?.id;
    return { ...(id ? { id } : {}), device: this.device };
  }

  terminalsChanged(o: TermOverview): void {
    if (this.active) send(this.active, { t: "terminals_changed", ...o });
  }

  fileChanged(c: FileChange): void {
    if (this.active) send(this.active, { t: "file_changed", ...c });
  }

  // Whether the remote user has this session in front of them right now.
  isWatching(sessionId: string): boolean {
    return Boolean(this.active) && this.visible && this.viewing === sessionId;
  }

  // When the remote user last sent a message to the session, started it or answered one of its requests.
  remoteActivity(sessionId: string): number | undefined {
    return this.activity.get(sessionId);
  }

  // Every way the remote user starts or continues a session's work calls this, so the end of that work is theirs to hear of.
  noteRemoteActivity(sessionId: string): void {
    this.activity.note(sessionId);
  }

  close(): void {
    this.closing = true;
    this.follows.stopAll();
    this.files?.clear();
    clearInterval(this.pinger);
    for (const ws of [this.active, ...this.standby.keys()]) ws?.close(1001, "shutdown");
  }

  private activate(ws: WebSocket, device: string): void {
    this.follows.stopAll();
    this.files?.clear();
    this.adds.reset();
    this.active = ws;
    this.device = device;
    this.visible = true;
    this.tellViewed();
    const build = this.webBuild?.();
    send(ws, { t: "ready", caps: PHONE_CAPS, ...(build ? { build } : {}) });
    this.windowChanged?.();
  }

  private tellViewed(): void {
    this.manager.setViewed(this.viewing, this.viewing !== null && this.isWatching(this.viewing));
  }

  private deviceOf(ws: WebSocket): string {
    return ws === this.active ? this.device : (this.standby.get(ws) ?? "");
  }

  // A window whose login a passkey has to confirm again is closed with the code that says so, idle or not.
  private confirmDue(ws: WebSocket): boolean {
    if (!this.passkeyDue?.(this.deviceOf(ws))) return false;
    ws.close(PASSKEY_CLOSE, "passkey required");
    return true;
  }

  // A window that sends nothing is checked here too, its login first, then its passkey.
  private ping(): void {
    for (const ws of [this.active, ...this.standby.keys()]) {
      if (!ws) continue;
      if (!this.alive.has(ws)) {
        ws.terminate();
        continue;
      }
      if (!this.leases.validate(this.tokens.get(ws), Date.now(), false)) {
        send(ws, { t: "lease_revoked", reason: "expired" });
        ws.close(4001, "lease expired");
        continue;
      }
      if (this.confirmDue(ws)) continue;
      this.alive.delete(ws);
      ws.ping();
    }
  }

  private changed(): void {
    if (this.changedTimer) return;
    this.changedTimer = setTimeout(() => {
      this.changedTimer = undefined;
      if (this.active) send(this.active, { t: "sessions_changed" });
    }, CHANGED_DEBOUNCE_MS);
  }

  // What /api/me tells of the login changed while the broker runs: its password, how long it lasts idle, or when a
  // passkey next confirms it. Each window asks again, and the phone's copy goes by the answer.
  loginChanged(): void {
    for (const ws of [this.active, ...this.standby.keys()]) if (ws) send(ws, { t: "login_changed" });
  }

  private revokeAll(reason: string): void {
    for (const ws of [this.active, ...this.standby.keys()]) {
      if (!ws) continue;
      send(ws, { t: "lease_revoked", reason });
      ws.close(4001, "lease revoked");
    }
  }

  private async onMessage(ws: WebSocket, data: string): Promise<void> {
    let msg: ClientMsg;
    try {
      msg = JSON.parse(data) as ClientMsg;
    } catch {
      return;
    }
    // A page asks whether its connection still carries anything; that is not the user's activity.
    const ping = msg.t === "ping";
    if (!this.leases.validate(this.tokens.get(ws), Date.now(), !ping)) {
      send(ws, { t: "lease_revoked", reason: "expired" });
      ws.close(4001, "lease expired");
      return;
    }
    if (this.confirmDue(ws)) return;
    if (ping) {
      send(ws, { t: "pong" });
      return;
    }
    if (ws !== this.active) {
      const device = this.standby.get(ws);
      if (msg.t !== "take_window" || device === undefined) return;
      const previous = this.active;
      this.standby.delete(ws);
      if (previous) {
        send(previous, { t: "window_taken" });
        previous.close(4000, "window taken");
      }
      this.audit.log("window_taken", { device });
      this.activate(ws, device);
      return;
    }
    const sessionId = "sessionId" in msg && typeof msg.sessionId === "string" ? msg.sessionId : undefined;
    const draftId = msg.t === "new_session" && typeof msg.draftId === "string" && DRAFT_ID.test(msg.draftId) ? msg.draftId : undefined;
    const sendId = msg.t === "send" && typeof msg.id === "string" && DRAFT_ID.test(msg.id) ? msg.id : undefined;
    try {
      await this.dispatch(msg, ws);
    } catch (e) {
      send(ws, { t: "error", message: e instanceof Error ? e.message : String(e), sessionId, ...(draftId ? { draftId } : {}), ...(sendId ? { sendId } : {}) });
    }
  }

  private async startSession(msg: Extract<ClientMsg, { t: "new_session" }>, ids: string[], text: string, device: string): Promise<string> {
    const blocks = ids.length ? await this.uploads.blocks(ids.map((a) => str(a, 64))) : undefined;
    if (msg.temp !== undefined) return this.startTemp(msg, blocks, text, device, ids.map((a) => str(a, 64)));
    const worktree = msg.worktree === undefined ? undefined : worktreeArg(msg.worktree);
    const s = await this.manager.create(str(msg.cwd, 4096), {
      model: msg.model === undefined ? undefined : str(msg.model),
      mode: msg.mode,
      effort: msg.effort,
      ultracode: msg.ultracode === true,
      fast: msg.fast === true,
      ...(msg.thinking === false ? { thinking: false } : {}),
      ...(worktree ? { worktree } : {}),
    });
    this.audit.log("new_session", {
      device,
      sessionId: s.id,
      cwd: s.cwd,
      ...(worktree ? { worktree } : {}),
      ...(msg.ultracode ? { ultracode: true } : {}),
      ...(msg.fast ? { fast: true } : {}),
      ...(msg.thinking === false ? { thinking: false } : {}),
      ...(ids.length ? { attachments: ids.length } : {}),
    });
    this.noteRemoteActivity(s.id);
    s.send(text, blocks);
    return s.id;
  }

  // A temporary session is logged with its chip and nothing of its folders. What it was sent leaves the uploads at once.
  private async startTemp(msg: Extract<ClientMsg, { t: "new_session" }>, blocks: ContentBlock[] | undefined, text: string, device: string, ids: string[]): Promise<string> {
    const attachments = ids.length;
    if (msg.worktree !== undefined) throw Error("invalid request");
    const s = await this.manager.createTemp(msg.temp, {
      model: msg.model === undefined ? undefined : str(msg.model),
      mode: msg.mode,
      effort: msg.effort,
      ultracode: msg.ultracode === true,
      fast: msg.fast === true,
      ...(msg.thinking === false ? { thinking: false } : {}),
    });
    this.audit.log("new_session", { device, sessionId: s.id, temp: msg.temp?.chip, ...(attachments ? { attachments } : {}) });
    this.noteRemoteActivity(s.id);
    s.send(text, blocks);
    await this.uploads.take(ids);
    return s.id;
  }

  private async deliver(sessionId: string, text: string, ids: unknown[], device: string): Promise<void> {
    const named = ids.map((a) => str(a, 64));
    const blocks = ids.length ? await this.uploads.blocks(named) : undefined;
    const wasControlled = this.manager.isControlled(sessionId);
    this.audit.log("send", { device, sessionId, chars: text.length, ...(ids.length ? { attachments: ids.length } : {}) });
    this.noteRemoteActivity(sessionId);
    await this.manager.send(sessionId, text, blocks);
    if (named.length && this.manager.isTemp(sessionId)) {
      await this.uploads.take(named);
      for (const id of named) this.tempUploads.get(sessionId)?.delete(id);
    }
    if (!wasControlled && this.viewing === sessionId) await this.setView(sessionId);
    this.changed();
  }

  // What was uploaded again for a temporary session and not sent goes when it ends.
  private async takeTempUploads(sessionId: string): Promise<void> {
    const kept = this.tempUploads.get(sessionId);
    this.tempUploads.delete(sessionId);
    if (kept?.size) await this.uploads.take([...kept]);
  }

  // A message that failed is forgotten, so the page may send it again.
  private keepSend(sendId: string, done: Promise<void>): void {
    const now = Date.now();
    for (const [k, s] of this.sends) {
      if (now - s.at <= DRAFT_KEEP_MS && this.sends.size < SENDS_KEPT) break;
      this.sends.delete(k);
    }
    this.sends.set(sendId, { at: now, done });
    done.catch(() => {
      if (this.sends.get(sendId)?.done === done) this.sends.delete(sendId);
    });
  }

  private async dispatch(msg: ClientMsg, ws: WebSocket): Promise<void> {
    const m = this.manager;
    const device = this.device;
    switch (msg.t) {
      case "view": {
        if (msg.focus !== undefined) str(msg.focus, 128);
        if (msg.from !== undefined) str(msg.from, 128);
        const keep = msg.keep === undefined ? undefined : keepIds(msg.keep);
        await this.setView(msg.sessionId === null ? null : sid(msg.sessionId), msg.focus, msg.from ?? null, keep);
        return;
      }
      case "visibility":
        this.visible = msg.visible === true;
        this.tellViewed();
        if (this.visible && this.viewing) this.manager.markSeen(this.viewing);
        if (this.visible) this.files?.resume();
        else this.files?.pause();
        return;
      case "watch_files":
        await this.files?.set(msg.files, device);
        return;
      case "call":
        await this.call(msg, ws);
        return;
      case "unfollow":
        this.follows.stop(str(msg.id, 64));
        return;
      case "stream_whole":
        if (sid(msg.sessionId) === this.viewing) this.adds.reset();
        return;
      case "diag":
        this.notePhone(msg);
        return;
      // A message the page names comes again after each reconnect until it hears sent; the first one is the one taken.
      case "send": {
        const id = sid(msg.sessionId);
        const ids = msg.attachments === undefined ? [] : msg.attachments;
        if (!Array.isArray(ids) || ids.length > MAX_ATTACHMENTS) throw Error("invalid request");
        if (msg.id !== undefined && (typeof msg.id !== "string" || !DRAFT_ID.test(msg.id))) throw Error("invalid request");
        const text = ids.length && msg.text === "" ? "" : str(msg.text, MAX_TEXT);
        const sendId = msg.id;
        let done = sendId === undefined ? undefined : this.sends.get(sendId)?.done;
        if (!done) {
          done = this.deliver(id, text, ids, device);
          if (sendId !== undefined) this.keepSend(sendId, done);
        }
        await done;
        if (sendId !== undefined) send(ws, { t: "sent", id: sendId });
        return;
      }
      // The attachments are checked before the session is made, so a bad one starts nothing.
      case "new_session": {
        const ids = msg.attachments === undefined ? [] : msg.attachments;
        if (!Array.isArray(ids) || ids.length > MAX_ATTACHMENTS) throw Error("invalid request");
        const text = ids.length && msg.text === "" ? "" : str(msg.text, MAX_TEXT);
        if (msg.mode !== undefined && !PERMISSION_MODES.includes(msg.mode)) throw Error("invalid mode");
        if (msg.effort !== undefined && !EFFORTS.includes(msg.effort)) throw Error("invalid effort");
        if (msg.ultracode !== undefined && typeof msg.ultracode !== "boolean") throw Error("invalid ultracode");
        if ((msg.fast !== undefined && typeof msg.fast !== "boolean") || (msg.thinking !== undefined && typeof msg.thinking !== "boolean")) throw Error("invalid request");
        if (msg.draftId !== undefined && (typeof msg.draftId !== "string" || !DRAFT_ID.test(msg.draftId))) throw Error("invalid request");
        if (msg.worktree !== undefined) worktreeArg(msg.worktree);
        const draftId = msg.draftId;
        const now = Date.now();
        for (const [k, d] of this.drafts) if (now - d.at > DRAFT_KEEP_MS) this.drafts.delete(k);
        // The phone asks again after a reconnect; the start it already asked for is not run twice.
        let started = draftId ? this.drafts.get(draftId)?.started : undefined;
        if (!started) {
          started = this.startSession(msg, ids, text, device);
          if (draftId) {
            this.drafts.set(draftId, { at: now, started });
            started.catch(() => this.drafts.delete(draftId));
          }
        }
        const id = await started;
        if (this.active) send(this.active, { t: "session_started", sessionId: id, ...(draftId ? { draftId } : {}) });
        await this.setView(id);
        return;
      }
      case "answer": {
        const answer = msg.answer as Answer;
        const id = sid(msg.sessionId);
        const requestId = str(msg.requestId);
        // Of an MCP input answer only the server and the action are recorded, never what was filled in.
        const detail =
          answer?.kind === "elicitation"
            ? { action: ELICIT_ACTIONS.has(answer.action) ? answer.action : "invalid", server: m.pendingRequest(id, requestId)?.elicitation?.server }
            : answer?.kind === "dialog"
              ? { dialog: m.pendingRequest(id, requestId)?.toolName, choice: typeof answer.choice === "string" && DIALOG_CHOICE.test(answer.choice) ? answer.choice : "invalid" }
              : { decision: answer && "decision" in answer ? answer.decision : undefined };
        this.audit.log("answer", { device, sessionId: id, kind: answer?.kind, ...detail });
        this.noteRemoteActivity(id);
        await m.answer(id, requestId, answer);
        return;
      }
      case "interrupt":
        this.audit.log("interrupt", { device, sessionId: msg.sessionId });
        await m.interrupt(sid(msg.sessionId));
        return;
      // A session without a process keeps these for its next start here ("start" in the record).
      case "set_mode": {
        if (!PERMISSION_MODES.includes(msg.mode)) throw Error("invalid mode");
        const id = sid(msg.sessionId);
        this.audit.log("set_mode", { device, sessionId: id, mode: msg.mode, ...startFlag(m, id) });
        await m.setMode(id, msg.mode);
        return;
      }
      case "set_model": {
        const id = sid(msg.sessionId);
        const model = str(msg.model);
        this.audit.log("set_model", { device, sessionId: id, model, ...startFlag(m, id) });
        await m.setModel(id, model);
        return;
      }
      case "set_effort": {
        if (!EFFORTS.includes(msg.effort)) throw Error("invalid effort");
        const id = sid(msg.sessionId);
        this.audit.log("set_effort", { device, sessionId: id, effort: msg.effort, ...startFlag(m, id) });
        await m.setEffort(id, msg.effort);
        return;
      }
      case "set_ultracode": {
        if (typeof msg.on !== "boolean") throw Error("invalid ultracode");
        const id = sid(msg.sessionId);
        this.audit.log("set_ultracode", { device, sessionId: id, on: msg.on, ...startFlag(m, id) });
        await m.setUltracode(id, msg.on);
        return;
      }
      case "set_fast":
      case "set_thinking": {
        if (typeof msg.on !== "boolean") throw Error("invalid request");
        const id = sid(msg.sessionId);
        this.audit.log(msg.t, { device, sessionId: id, on: msg.on, ...startFlag(m, id) });
        await (msg.t === "set_fast" ? m.setFast(id, msg.on) : m.setThinking(id, msg.on));
        return;
      }
      case "release":
        this.audit.log("release", { device, sessionId: msg.sessionId });
        await m.release(sid(msg.sessionId));
        return;
      default:
        throw Error("unknown request");
    }
  }

  // A call answers with call_result whether it succeeds or not, to the window that asked: call ids are
  // numbered per page, so another window may be waiting on the same id.
  private async call(msg: Extract<ClientMsg, { t: "call" }>, ws: WebSocket): Promise<void> {
    const id = msg.id;
    if (typeof id !== "number") throw Error("invalid request");
    const reply = (r: { ok: boolean; data?: unknown; error?: string }) => {
      if (ws === this.active) send(ws, { t: "call_result", id, ...r });
    };
    try {
      if (!("sessionId" in msg) && "cwd" in msg) {
        reply({ ok: true, data: await this.folderCall(msg) });
        return;
      }
      const sessionId = sid(msg.sessionId);
      if (!CALL_OPS.includes(msg.op)) throw Error("unknown request");
      const args = msg.args && typeof msg.args === "object" && !Array.isArray(msg.args) ? msg.args : {};
      if (msg.op === "set_output_style") str(args.style);
      if (msg.op === "rename") str(args.title, TITLE_ARG_MAX);
      if (msg.op === "archive" && typeof args.archived !== "boolean") throw Error("invalid request");
      if (msg.op === "mark_unread" && typeof args.unread !== "boolean") throw Error("invalid request");
      if (msg.op === "mute" && typeof args.muted !== "boolean") throw Error("invalid request");
      if (msg.op === "hide" && typeof args.hidden !== "boolean") throw Error("invalid request");
      if (msg.op === "export" && ((args.tools !== undefined && typeof args.tools !== "boolean") || (args.tz !== undefined && typeof args.tz !== "string"))) throw Error("invalid request");
      if (msg.op === "export" && args.lang !== undefined && !isLang(args.lang)) throw Error("invalid request");
      if (msg.op === "git_changes" && args.repo !== undefined && args.repo !== "") str(args.repo, REPO_ARG_MAX);
      if (msg.op === "fork") {
        reply({ ok: true, data: await this.fork(sessionId, args) });
        return;
      }
      if (msg.op === "rewind_conversation") {
        reply({ ok: true, data: await this.rewindConversation(sessionId, args) });
        return;
      }
      if (msg.op === "history") {
        reply({ ok: true, data: await this.history(sessionId, args) });
        return;
      }
      // What the window follows goes to it only while it shows that session.
      if (msg.op === "follow") {
        if (sessionId !== this.viewing) throw Error("session is not shown");
        reply({ ok: true, data: await this.follows.start(sessionId, args) });
        return;
      }
      // Of a side question only its length and its thread's are recorded; its answer comes after progress lines, also
      // when it is waited for again.
      if (msg.op === "side_question" || msg.op === "side_question_wait") {
        const progress = (p: SideProgress) => {
          if (ws === this.active) send(ws, { t: "call_progress", id, ...p });
        };
        if (msg.op === "side_question_wait") {
          reply({ ok: true, data: await this.manager.call(sessionId, "side_question_wait", askId(args.ask), progress) });
          return;
        }
        const question = str(args.question, QUESTION_MAX);
        const history = sideTurns(args.history);
        const ask = askId(args.ask, true);
        this.audit.log("side_question", { device: this.device, sessionId, chars: question.length, ...(history.length ? { thread: history.length } : {}) });
        reply({ ok: true, data: await this.manager.call(sessionId, "side_question", { question, history, ...ask }, progress) });
        return;
      }
      if (msg.op === "side_question_cancel") {
        reply({ ok: true, data: await this.manager.call(sessionId, "side_question_cancel", askId(args.ask, true)) });
        return;
      }
      if (msg.op === "reattach") {
        reply({ ok: true, data: await this.reattach(sessionId, sid(args.messageId)) });
        return;
      }
      if (msg.op === "inbox_send") {
        const text = str(args.text, MAX_TEXT);
        if (args.lang !== undefined && !isLang(args.lang)) throw Error("invalid request");
        this.audit.log("send", { device: this.device, sessionId, chars: text.length, via: "inbox" });
        reply({ ok: true, data: await this.manager.call(sessionId, "inbox_send", { text, ...(isLang(args.lang) ? { lang: args.lang } : {}) }) });
        return;
      }
      if (CHANGING_CALLS.has(msg.op) && !(msg.op === "rewind" && args.dryRun !== false)) {
        const detail = Object.fromEntries(
          Object.entries(args).filter(([k, v]) => ["server", "enabled", "taskId", "userMessageId", "style", "messageId", "toolUseId"].includes(k) && (typeof v === "string" || typeof v === "boolean")),
        );
        // Of a new name only its length is recorded.
        const own = msg.op === "rename" ? { chars: [...cleanTitle(String(args.title))].length } : msg.op === "archive" ? { archived: args.archived } : {};
        this.audit.log("call", { device: this.device, sessionId, op: msg.op, ...detail, ...own });
      }
      // Opening the subagents' changes is recorded; following them while the sheet stays open is not.
      if (msg.op === "agent_changes" && args.follow !== true) this.audit.log("agent_changes", { device: this.device, sessionId });
      // Opening a subagent's transcript is recorded; following it as it grows and paging back are not.
      if (msg.op === "agent_transcript" && args.before === undefined && args.after === undefined) {
        const ids = Object.entries(args).filter(([k, v]) => (k === "agentId" || k === "toolUseId") && typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v));
        this.audit.log("agent_transcript", { device: this.device, sessionId, ...Object.fromEntries(ids) });
      }
      const data = await this.manager.call(sessionId, msg.op, args);
      // Reading the folder's git changes is recorded with who read them and how many files they named.
      if (msg.op === "git_changes") {
        const g = data as GitChanges;
        const repo = typeof args.repo === "string" && args.repo ? { repo: args.repo.slice(0, REPO_LOGGED_MAX) } : {};
        this.audit.log("git_changes", { device: this.device, sessionId, ...repo, via: g.via, state: g.state, files: g.files.length });
      }
      if (msg.op === "export") {
        const x = data as ExportInfo;
        this.audit.log("export", { device: this.device, sessionId, messages: x.messages, chars: x.text.length });
      }
      // A worktree removal is recorded once done, with what went with it.
      if (msg.op === "worktree_remove") {
        const w = data as WorktreeRemoved;
        this.audit.log("worktree_remove", { device: this.device, sessionId, path: w.path, discarded: w.discarded, ...(w.ignoredFiles ? { ignoredFiles: w.ignoredFiles } : {}), ...(w.branchKept ? { branchKept: w.branch } : {}) });
      }
      if (msg.op === "resume") {
        if (this.viewing === sessionId) await this.setView(sessionId);
        this.changed();
      }
      if (msg.op === "temp_end") await this.takeTempUploads(sessionId);
      reply({ ok: true, data });
    } catch (e) {
      reply({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  // A fork given a first message runs it at once, which counts as the remote user's work. It is logged as what came of it:
  // one from the conversation's first message is only a new session's draft, nothing copied, made or sent.
  private async fork(sessionId: string, args: Record<string, unknown>): Promise<unknown> {
    const ids = args.attachments === undefined ? [] : args.attachments;
    if (!Array.isArray(ids) || ids.length > MAX_ATTACHMENTS || (args.text !== undefined && typeof args.text !== "string")) throw Error("invalid request");
    const text = args.text ? str(args.text, MAX_TEXT) : "";
    const forkId = sid(args.id);
    const before = args.before === undefined ? undefined : sid(args.before);
    const name = args.name === undefined ? undefined : str(args.name, TITLE_ARG_MAX);
    const w = args.worktree as { name?: unknown } | undefined;
    if (w !== undefined && (!w || typeof w !== "object")) throw Error("invalid request");
    const worktree = w ? str(w.name, WORKTREE_NAME_MAX) : undefined;
    const blocks = ids.length ? await this.uploads.blocks(ids.map((a) => str(a, 64))) : undefined;
    if (text || blocks) this.noteRemoteActivity(forkId);
    const r = await this.manager.fork(sessionId, { id: forkId, before, text, blocks, name, worktree });
    this.audit.log("fork", {
      device: this.device,
      sessionId,
      ...(before ? { before } : {}),
      ...("draft" in r
        ? { draft: true }
        : { forkId, ...(text ? { chars: text.length } : {}), ...(ids.length ? { attachments: ids.length } : {}), ...(worktree ? { worktree } : {}) }),
    });
    this.changed();
    return r;
  }

  // The images and documents a user message carried, read from the session's transcript and kept as uploads again.
  private async reattach(sessionId: string, messageId: string): Promise<unknown> {
    const file = await this.manager.transcriptFile(sessionId);
    const blocks = file ? await messageBlocks(file, messageId.toLowerCase()) : undefined;
    if (!blocks) return { files: [], gone: true };
    const files = await this.uploads.again(blocks, MAX_ATTACHMENTS);
    if (this.manager.isTemp(sessionId)) {
      const kept = this.tempUploads.get(sessionId) ?? new Set<string>();
      for (const f of files) if ("upload" in f) kept.add(f.upload.id);
      this.tempUploads.set(sessionId, kept);
    }
    const made = files.filter((f) => "upload" in f).length;
    if (made) this.audit.log("reattach", { device: this.device, sessionId, messageId, files: made });
    return { files };
  }

  // A rewind in place gives the window that shows the session the conversation as it now stands.
  private async rewindConversation(sessionId: string, args: Record<string, unknown>): Promise<unknown> {
    const userMessageId = sid(args.userMessageId);
    const r = await this.manager.rewindConversation(sessionId, args);
    this.audit.log("rewind_conversation", {
      device: this.device,
      sessionId,
      userMessageId,
      choice: args.choice,
      mode: r.mode,
      ...(r.mode === "forked" ? { forkId: r.sessionId, ...(r.fallback ? { fallback: true } : {}) } : {}),
      ...(r.files ? { files: r.files.canRewind } : {}),
    });
    if (r.mode === "in_place" && this.viewing === sessionId) await this.setView(sessionId);
    this.changed();
    return r;
  }

  // A call about a folder no session runs in yet goes only to a folder a new session may start in. A listing
  // made for it is recorded, and so is a refusal; the queries are not. A folder's mark, which reads no file, goes to
  // a folder sessions are listed in.
  private async folderCall(msg: Extract<ClientMsg, { t: "call"; cwd: string }>): Promise<unknown> {
    if (!FOLDER_OPS.includes(msg.op)) throw Error("unknown request");
    const cwd = str(msg.cwd, 4096);
    const args = msg.args && typeof msg.args === "object" && !Array.isArray(msg.args) ? msg.args : {};
    if (msg.op === "hide") {
      if (typeof args.hidden !== "boolean") throw Error("invalid request");
      return this.manager.setFolderHidden(cwd, args.hidden);
    }
    if (msg.op === "mute") {
      if (typeof args.muted !== "boolean") throw Error("invalid request");
      return this.manager.setFolderMuted(cwd, args.muted);
    }
    if (tooDeep(cwd)) throw Error("invalid request");
    let dir: string;
    try {
      dir = await this.manager.resolveFolder(cwd);
    } catch (e) {
      this.folderDenied(cwd);
      throw e;
    }
    const device = this.device;
    return this.manager.folderCall(dir, msg.op, args, (files) => this.audit.log("folder_index", { device, cwd: dir, files }));
  }

  private folderDenied(cwd: string): void {
    const now = Date.now();
    if (now - (this.deniedLogged.get(cwd) ?? 0) < DENIED_LOG_MS) return;
    this.deniedLogged.delete(cwd);
    this.deniedLogged.set(cwd, now);
    for (const old of [...this.deniedLogged.keys()].slice(0, -DENIED_KEEP)) this.deniedLogged.delete(old);
    this.audit.log("folder_denied", { device: this.device, cwd });
  }

  // A page of the conversation the phone asked for, which it holds from then on.
  private async history(sessionId: string, args: Record<string, unknown>): Promise<HistoryPage> {
    for (const k of ["before", "after", "until"]) if (args[k] !== undefined) str(args[k], 128);
    let page: HistoryPage;
    try {
      page = (await this.manager.call(sessionId, "history", args)) as HistoryPage;
    } catch (e) {
      if (e instanceof Error && e.message === HISTORY_CHANGED) {
        const items = await this.manager.conversation(sessionId).then((c) => c.items.length, () => -1);
        this.noteMissed(sessionId, items);
      }
      throw e;
    }
    if (sessionId === this.viewing) {
      if (args.before !== undefined && page.items.length) this.from = page.items[0].id;
      if (!this.manager.isControlled(sessionId)) for (const i of page.items) this.shown.set(i.id, JSON.stringify(i));
    }
    return page;
  }

  // Each view change gets a number; work for an older view is dropped when it finishes. A session
  // without a process the broker drives is followed through its transcript. A view of the same session asked for again
  // keeps the part the phone holds; `from` null asks for the latest part. `keep` shapes this snapshot only: the phone
  // names what it reads each time it asks.
  private async setView(sessionId: string | null, focus?: string, from?: string | null, keep?: string[]): Promise<void> {
    const seq = ++this.viewSeq;
    const same = sessionId === this.viewing;
    if (focus || !same) this.focus = focus;
    if (from !== undefined || !same) this.from = from ?? undefined;
    // What the phone followed belongs to the session it showed.
    if (!same || !sessionId) this.follows.stopAll();
    if (!same) this.adds.reset();
    this.unwatch?.();
    this.unwatch = undefined;
    this.viewing = sessionId;
    this.tellViewed();
    if (!sessionId) return;
    if (this.active && this.visible) this.manager.markSeen(sessionId);
    const controlled = this.manager.isControlled(sessionId);
    const snap = await this.manager.snapshot(sessionId, { focus: this.focus, from: this.from, ...(keep?.length ? { keep } : {}) });
    if (seq !== this.viewSeq || !this.active) return;
    if (!controlled && this.manager.isControlled(sessionId)) return;
    this.sent(snap);
    send(this.active, { t: "snapshot", sessionId, ...snap });
    if (!controlled) this.unwatch = this.manager.watch(sessionId, () => this.pushChanges(sessionId, seq).catch(() => {}));
  }

  // A snapshot clears the stream the page shows.
  private sent(snap: SnapshotPart): void {
    this.adds.reset();
    this.from = snap.items[0]?.id;
    this.shown = new Map([...snap.items, ...(snap.earlier ?? [])].map((i) => [i.id, JSON.stringify(i)]));
    this.tail = snap.gap?.before ?? this.from;
  }

  // Sends the items that changed since they were sent and the new ones in the part the phone holds to the end, each with
  // the item before it; a conversation that no longer has an item the phone holds gets a new snapshot.
  private async pushChanges(sessionId: string, seq: number): Promise<void> {
    const { items, state } = await this.manager.conversation(sessionId);
    if (seq !== this.viewSeq || !this.active || this.manager.isControlled(sessionId)) return;
    const at = new Map(items.map((i, n) => [i.id, n]));
    const tail = this.tail === undefined ? 0 : at.get(this.tail);
    if (tail === undefined || [...this.shown.keys()].some((id) => !at.has(id))) {
      const snap = await this.manager.snapshot(sessionId, { focus: this.focus, from: this.from });
      if (seq !== this.viewSeq || !this.active || this.manager.isControlled(sessionId)) return;
      this.sent(snap);
      send(this.active, { t: "snapshot", sessionId, ...snap });
      return;
    }
    items.forEach((item, n) => {
      if (n < tail && !this.shown.has(item.id)) return;
      const json = JSON.stringify(item);
      if (this.shown.get(item.id) === json) return;
      this.shown.set(item.id, json);
      send(this.active!, { t: "item", sessionId, item, prev: n > 0 ? items[n - 1].id : null });
    });
    if (state) send(this.active, { t: "state", sessionId, state });
  }
}
