import { useSyncExternalStore } from "react";
import {
  BUILD_META,
  MAX_TEXT,
  MAX_WS_BYTES,
  PAGE_CAPS,
  type CallMap,
  type CallOp,
  type ClientMsg,
  type FileChange,
  type FolderOp,
  type DisplayItem,
  type HistoryPage,
  type LiveState,
  type PendingRequest,
  type ServerMsg,
  type SessionSummary,
  type SnapshotGap,
} from "../../broker/src/protocol.ts";
import type { TermOverview } from "../../broker/src/term/protocol.ts";
import { api, ApiError, onPasskeyDue, type Me, type Options } from "./api.ts";
import { num } from "./i18n/format.ts";
import { t } from "./i18n/index.ts";
import { errorText } from "./labels.ts";
import { isIos, lastTap, recentRequest, syncAttention, syncPushLang } from "./push.ts";
import { joined, placed, streamed, streamText, trimmed, type Streamed } from "./chatItems.ts";
import { listen, nav, onNavNote, parseRoute, type NavNote, type Route, type SettingsPage, type SettingsPart } from "./nav.ts";
import { copyLoggedOut, copyLogin, copyPasskeyDue, copySignedIn, flushContact, keepCopy, noteHeard, noteLost, noteSent } from "./offline.ts";
import { bindSent } from "./sentPreviews.ts";
import { note } from "./trail.ts";

export type { Route, SettingsPage, SettingsPart } from "./nav.ts";
export type Conn = "idle" | "connecting" | "ready" | "conflict" | "taken" | "offline";

export interface Chat {
  sessionId: string;
  loaded: boolean;
  items: DisplayItem[];
  pending: PendingRequest[];
  state?: LiveState;
  // When the state arrived, so a running task's time counts on from the broker's measure.
  stateAt?: number;
  hasMore: boolean;
  gap?: SnapshotGap;
  // The agent and to-do calls of the parts not loaded, in order, the last `earlierInGap` of them from the gap.
  earlier?: DisplayItem[];
  earlierInGap?: number;
  // The number of the snapshot that set the items, counted over all chats.
  snaps?: number;
  // A part being loaded, or the one that could not be.
  loading?: "earlier" | "gap";
  failed?: "earlier" | "gap";
  // An item to scroll to once it has arrived, as a search result asks; `earlier` when it was said before a compaction.
  focus?: string;
  focusEarlier?: boolean;
  // A request card to show once the session has arrived.
  focusRequest?: string;
}

export interface AppState {
  me?: Me;
  // Why the page shows the phone's copy of recent conversations, not knowing its login yet: the broker did not answer,
  // does not let this device in, or does not know yet the name the page came by. reaching: /api/me is being asked.
  offline?: "unreachable" | "denied" | "host";
  reaching?: boolean;
  route: Route;
  sessions?: SessionSummary[];
  options?: Options;
  conn: Conn;
  loggedOutReason?: string;
  chat?: Chat;
  // What Claude is writing in the chat, apart from it so that only what shows it draws again as it grows.
  streaming?: { sessionId: string; stream: Streamed };
  toast?: { text: string; at: number; action?: ToastAction };
  // Text another part of the app asks the composer to add (for example a comment on a changed line), or to hold in place
  // of what it has.
  insert?: { text: string; at: number; replace?: boolean };
  // A new session asked for from here and not yet started or refused.
  starting?: string;
  // Messages sent from here the broker has not yet said it took (sendMessage).
  sending?: Outgoing[];
  // The queued messages being taken back (takeBack), by id.
  takingBack?: string[];
  // The build the broker serves when it is not this page's: a reload brings it.
  newBuild?: string;
  // What the broker last told of the terminals; kept while the connection is down.
  terminals?: TermOverview;
}

export interface Outgoing {
  id: string;
  sessionId: string;
  text: string;
  attachments: string[];
  at: number;
}

type Listener = () => void;
// Server messages only fill a chat that exists, so a chat route always has one.
function emptyChat(route: Route): Chat | undefined {
  return route.name === "chat" ? { sessionId: route.sessionId, loaded: false, items: [], pending: [], hasMore: false } : undefined;
}
const startRoute = parseRoute();
let state: AppState = { route: startRoute, conn: "idle", chat: emptyChat(startRoute) };
const listeners = new Set<Listener>();

export function getState(): AppState {
  return state;
}

// The stream goes with the chat it came in, when another chat or the same one loading again takes its place.
function setState(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)): void {
  const chat = state.chat;
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  if (state.chat !== chat) {
    copySoon();
    const s = state.streaming;
    if (s && (state.chat?.sessionId !== s.sessionId || (chat?.loaded && !state.chat?.loaded))) state = { ...state, streaming: undefined };
  }
  for (const l of listeners) l();
}

// The chat on screen goes into the phone's copy a moment after it changes, and at once when the page leaves it or
// goes to the background.
const COPY_MS = 2000;
let copyTimer: number | undefined;

function copySoon(): void {
  if (copyTimer === undefined && state.chat?.loaded) copyTimer = window.setTimeout(copyNow, COPY_MS);
}

function copyNow(): void {
  clearTimeout(copyTimer);
  copyTimer = undefined;
  const c = state.chat;
  if (c?.loaded) void keepCopy(c, state.sessions?.find((s) => s.id === c.sessionId));
}

function subscribe(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useApp<T>(select: (s: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}

// A button on a toast, for what the user may want to do next.
export interface ToastAction {
  label: string;
  run: () => void;
}

export function toast(text: string, action?: ToastAction): void {
  setState({ toast: { text, at: Date.now(), ...(action ? { action } : {}) } });
}

// Whether the screen is this conversation's; what comes late leaves any other screen as it is.
export function inChat(sessionId: string): boolean {
  return state.route.name === "chat" && state.route.sessionId === sessionId;
}

export function composerInsert(text: string, replace = false): void {
  setState({ insert: { text, at: Date.now(), ...(replace ? { replace } : {}) } });
}

// Settings opened by a "/" command stand over the screen it was typed in, which the back returns to.
export function openSettingsFrom(page: SettingsPage, part?: SettingsPart): void {
  nav.open({ name: "settings", page, ...(part ? { part } : {}) });
}

// The items the chat on screen reads, the top one first; none while it shows the end of the conversation.
let readNow: (() => string[] | undefined) | undefined;

export function onReading(fn: () => string[] | undefined): () => void {
  readNow = fn;
  return () => {
    if (readNow === fn) readNow = undefined;
  };
}

function reading(chat?: Chat): string[] | undefined {
  const ids = chat?.loaded && !chat.focus ? readNow?.() : undefined;
  return ids?.length ? ids : undefined;
}

// Asking again for the chat it shows, the phone keeps the part it holds and names the items it reads there.
function viewMsg(): ClientMsg {
  const sessionId = state.route.name === "chat" ? state.route.sessionId : null;
  const chat = sessionId && state.chat?.sessionId === sessionId ? state.chat : undefined;
  const from = chat?.loaded && !chat.focus ? chat.items[0]?.id : undefined;
  const keep = reading(chat);
  if (sessionId) note("view", keep?.length ?? 0);
  return { t: "view", sessionId, ...(chat?.focus ? { focus: chat.focus } : {}), ...(from ? { from } : {}), ...(keep ? { keep } : {}) };
}

const SNAPSHOT_WAIT_MS = 10_000;

// Asks again for the chat on screen, once connected again when the connection is down; done when its next snapshot has
// come, or after SNAPSHOT_WAIT_MS.
export function refreshChat(): Promise<void> {
  const sessionId = state.chat?.sessionId;
  const snaps = state.chat?.snaps;
  if (!send(viewMsg())) reconnect();
  return new Promise((done) => {
    const check = () => {
      if (state.chat?.sessionId === sessionId && state.chat?.snaps === snaps) return;
      clearTimeout(timer);
      listeners.delete(check);
      done();
    };
    const timer = window.setTimeout(() => {
      listeners.delete(check);
      done();
    }, SNAPSHOT_WAIT_MS);
    listeners.add(check);
  });
}

// Opens a session at one of its items.
export function openAt(sessionId: string, itemId?: string, earlier?: boolean): void {
  setState({ chat: { sessionId, loaded: false, items: [], pending: [], hasMore: false, focus: itemId, ...(earlier ? { focusEarlier: true } : {}) } });
  nav.open({ name: "chat", sessionId });
}

export function focusDone(sessionId: string): void {
  updateChat(sessionId, () => ({ focus: undefined, focusEarlier: undefined }));
}

export function requestShown(sessionId: string): void {
  updateChat(sessionId, () => ({ focusRequest: undefined }));
}

// Opens a session at a request waiting for an answer, right over home whatever was open.
export function openRequest(sessionId: string, requestId: string): void {
  if (state.chat?.sessionId === sessionId) updateChat(sessionId, () => ({ focusRequest: requestId }));
  else setState({ chat: { sessionId, loaded: false, items: [], pending: [], hasMore: false, focusRequest: requestId } });
  nav.top({ name: "chat", sessionId });
}

const SHOWN_REQUEST_KEY = "ccrc.shownRequest";
// How long a notification's tap may come before or after the app comes to the front and still count for it.
const TAP_WAIT_MS = 1500;
const started = Date.now();

function shownRequest(): string | null {
  try {
    return localStorage.getItem(SHOWN_REQUEST_KEY);
  } catch {
    return null;
  }
}

// iOS can bring the app to the front from a notification without going where it points. Coming to the front shortly
// after a request's notification, the app goes to that request itself, once per request, unless a tap took it
// somewhere else or the user moved meanwhile; never from a new session's draft. Without a tap, a conversation read away
// from its end stays and the request is pointed out.
async function toNotifiedRequest(front: number): Promise<void> {
  if (!isIos() || !state.me?.loggedIn) return;
  const hash = location.hash;
  const r = await recentRequest().catch(() => undefined);
  if (!r || shownRequest() === r.requestId) return;
  await new Promise((done) => setTimeout(done, front + TAP_WAIT_MS - Date.now()));
  if (shownRequest() === r.requestId || state.route.name === "new") return;
  const tap = lastTap();
  const tapped = tap && tap.at >= front - TAP_WAIT_MS ? tap.hash : undefined;
  if (tapped === undefined && location.hash !== hash) return;
  try {
    localStorage.setItem(SHOWN_REQUEST_KEY, r.requestId);
  } catch {}
  if (tapped !== undefined && tapped !== `#/s/${r.sessionId}`) return;
  if (tapped === undefined && reading(state.chat)) toast(t("답할 요청이 있습니다"), { label: t("보기"), run: () => openRequest(r.sessionId, r.requestId) });
  else openRequest(r.sessionId, r.requestId);
}

function onRoute(): void {
  if (copyTimer !== undefined) copyNow();
  const route = parseRoute();
  setState({ route });
  const viewing = route.name === "chat" ? route.sessionId : null;
  if (viewing && state.chat?.sessionId !== viewing) {
    setState({ chat: { sessionId: viewing, loaded: false, items: [], pending: [], hasMore: false } });
  }
  if (!viewing) setState({ chat: undefined });
  send(viewMsg());
  if (state.me?.loggedIn && (route.name === "home" || route.name === "new")) void refreshSessions();
  badgeSoon();
}
listen(onRoute);

// The app icon's number is asked for a moment after something changed, once the broker has taken the new view, which
// counts as opening that session; the notifications that no longer count close with it, and those of the session the
// app shows. One iOS would not close yet is tried again once it may be, while the app stays in front.
const BADGE_MS = 500;
let badgeTimer: number | undefined;
let againTimer: number | undefined;

function badgeSoon(): void {
  if (!state.me?.loggedIn) return;
  clearTimeout(badgeTimer);
  badgeTimer = window.setTimeout(() => void syncBadge(), BADGE_MS);
}

async function syncBadge(): Promise<void> {
  clearTimeout(againTimer);
  if (!state.me?.loggedIn) return;
  const viewing = document.visibilityState === "visible" && state.conn === "ready" && state.route.name === "chat" ? state.route.sessionId : undefined;
  const wait = await syncAttention(viewing).catch(() => 0);
  clearTimeout(againTimer);
  if (wait > 0 && document.visibilityState === "visible" && state.me?.loggedIn) againTimer = window.setTimeout(() => void syncBadge(), wait);
}

// Lists asked for close together may answer out of order: an answer older than the one shown is dropped, and only the
// latest request's failure is told.
let listAsked = 0;
let listShown = 0;
const listHooks = new Set<(sessions: SessionSummary[]) => void>();

// Called with each list of the broker's the page shows.
export function onSessions(fn: (sessions: SessionSummary[]) => void): () => void {
  listHooks.add(fn);
  return () => listHooks.delete(fn);
}

export async function refreshSessions(): Promise<void> {
  const n = ++listAsked;
  try {
    const sessions = await api.sessions();
    if (n < listShown) return;
    listShown = n;
    setState({ sessions });
    for (const fn of listHooks) fn(sessions);
  } catch (e) {
    if (n === listAsked) handleApiError(e);
  }
}

// Changes a session of the list at once, ahead of the broker's next list.
export function patchSession(sessionId: string, patch: Partial<SessionSummary>): void {
  setState((s) => (s.sessions ? { sessions: s.sessions.map((x) => (x.id === sessionId ? { ...x, ...patch } : x)) } : {}));
}

let optionsAsked = 0;
let optionsShown = 0;

export async function refreshOptions(): Promise<void> {
  const n = ++optionsAsked;
  try {
    const options = await api.options();
    if (n < optionsShown) return;
    optionsShown = n;
    setState({ options });
  } catch (e) {
    if (n === optionsAsked) handleApiError(e);
  }
}

// A request the network failed while the connection is down says nothing the banner does not.
function handleApiError(e: unknown): void {
  if (e instanceof ApiError && e.status === 401) {
    loggedOut("expired");
    return;
  }
  if (!(e instanceof ApiError) && state.conn !== "ready") return;
  toast(errorText(e instanceof Error ? e.message : String(e)));
}

// The broker may be off as the page opens. After ME_SLOW_MS the page shows the phone's copy, and the answer takes over
// when it comes; an attempt is given up after ME_GIVE_UP_MS and made again after the next of ME_RETRY_MS. A new attempt
// replaces one under way, which may hang on a connection the network dropped.
const ME_SLOW_MS = 2500;
const ME_GIVE_UP_MS = 15_000;
const ME_RETRY_MS = [2000, 4000, 8000, 15_000];
let meTries = 0;
let meTimer: number | undefined;
let meAsk: AbortController | undefined;

export async function loadMe(): Promise<void> {
  meAsk?.abort();
  const ctl = (meAsk = new AbortController());
  clearTimeout(meTimer);
  setState({ reaching: true });
  const slow = window.setTimeout(() => !state.me && setState({ offline: state.offline ?? "unreachable" }), ME_SLOW_MS);
  const giveUp = window.setTimeout(() => ctl.abort(), ME_GIVE_UP_MS);
  try {
    const me = await api.me(ctl.signal);
    if (ctl !== meAsk) return;
    meTries = 0;
    copyLogin(me);
    setState({ me, offline: undefined });
    if (me.loggedIn && !me.passkey) startSession();
  } catch (e) {
    if (ctl !== meAsk) return;
    if (e instanceof ApiError && e.status === 403 && !unknownHost(e)) return denied();
    if (!state.me) setState({ offline: unknownHost(e) ? "host" : "unreachable" });
    meTimer = window.setTimeout(() => void loadMe(), ME_RETRY_MS[Math.min(meTries++, ME_RETRY_MS.length - 1)]);
  } finally {
    clearTimeout(slow);
    clearTimeout(giveUp);
    if (ctl === meAsk) {
      meAsk = undefined;
      setState({ reaching: false });
    }
  }
}

let readyBefore = false;

export function startSession(): void {
  readyBefore = false;
  setState((s) => ({ me: s.me ? { ...s.me, loggedIn: true, passkey: undefined } : s.me, loggedOutReason: undefined }));
  connect();
  void refreshSessions();
  void refreshOptions();
  void toNotifiedRequest(started);
  void syncPushLang().catch(() => {});
  if (!copySignedIn()) void api.me().then(meAgain, () => {});
}

// What /api/me says once more, after a login or a new password: the phone's copy goes by it.
export function meAgain(me: Me): void {
  copyLogin(me);
  if (me.loggedIn) setState((s) => ({ me: s.me?.loggedIn ? { ...s.me, ...me } : s.me }));
}

// The login holds but a passkey has to confirm it: the page shows nothing else until it does (startSession).
export function passkeyNeeded(): void {
  copyPasskeyDue();
  clearTimeout(retryTimer);
  const ws = socket;
  socket = undefined;
  ws?.close();
  settleCalls();
  endFollows();
  setState((s) => ({ me: s.me ? { ...s.me, loggedIn: true, passkey: "due" } : { configured: true, loggedIn: true, device: "", passkey: "due" }, conn: "idle" }));
}
onPasskeyDue(passkeyNeeded);

export function loggedOut(reason: string): void {
  socket?.close();
  socket = undefined;
  clearTimeout(copyTimer);
  copyTimer = undefined;
  unheard = cutOff = [];
  copyLoggedOut();
  setState((s) => ({ me: s.me ? { ...s.me, loggedIn: false } : s.me, conn: "idle", loggedOutReason: reason, chat: emptyChat(s.route), sending: undefined }));
}

// The broker does not let this device in: what the phone kept goes, and the page asks again now and then.
function denied(): void {
  clearTimeout(retryTimer);
  const ws = socket;
  socket = undefined;
  ws?.close();
  settleCalls();
  endFollows();
  clearTimeout(copyTimer);
  copyTimer = undefined;
  copyLoggedOut();
  setState((s) => ({ me: undefined, offline: "denied", conn: "idle", chat: emptyChat(s.route), sending: undefined }));
  clearTimeout(meTimer);
  meTimer = window.setTimeout(() => void loadMe(), ME_RETRY_MS.at(-1));
}

// A dropped connection that does not come back may mean the login or the device is no longer let in.
let probing = false;
async function probe(): Promise<void> {
  if (probing || !state.me) return;
  probing = true;
  try {
    if (!(await api.me()).loggedIn && state.me?.loggedIn) loggedOut("expired");
  } catch (e) {
    if (e instanceof ApiError && e.status === 403 && !unknownHost(e) && state.me) denied();
  } finally {
    probing = false;
  }
}

// The broker does not take the name the page came by as this machine's, as before tailscale tells it a new name: it may
// soon, so the page asks again as it does when the broker does not answer.
const unknownHost = (e: unknown): boolean => e instanceof ApiError && e.status === 403 && e.body.error === "unknown_host";

// What a screen pulled to refresh asks for again: the login while it is unknown, else the connection, the sessions, the
// options and the app icon's number.
export function refreshAll(): Promise<void> {
  if (!state.me) {
    meTries = 0;
    return loadMe();
  }
  reconnect();
  badgeSoon();
  return state.me.loggedIn ? Promise.all([refreshSessions(), refreshOptions()]).then(() => {}) : Promise.resolve();
}

// Tries the broker again at once: the login while it is unknown, else the connection, or asks whether the one it has
// still carries anything.
export function reconnect(): void {
  if (!state.me) {
    meTries = 0;
    void loadMe();
  } else if (state.conn === "offline") {
    retry = 0;
    connect();
  } else checkAlive();
}

let socket: WebSocket | undefined;
let retry = 0;
let retryTimer: number | undefined;

// Whether the message went out; nothing is kept for a later connection.
export function send(msg: ClientMsg): boolean {
  if (socket?.readyState !== WebSocket.OPEN || state.conn !== "ready") return false;
  socket.send(JSON.stringify(msg));
  noteSent();
  return true;
}

function newId(): string {
  return typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

// What the broker said it does beyond older brokers, at the last ready.
let caps = new Set<string>();

// What the conversation list tells of moving by itself, for the broker's log: to a broker that logs it, at most once
// every DIAG_EVERY_MS.
export type ListMoved = Omit<Extract<ClientMsg, { t: "diag"; what: "list_moved" }>, "t" | "what">;
const DIAG_EVERY_MS = 30_000;
let diagAt = -Infinity;

export function listMoved(report: ListMoved): void {
  const now = performance.now();
  if (!caps.has("diag") || now - diagAt < DIAG_EVERY_MS) return;
  if (send({ t: "diag", what: "list_moved", ...report })) diagAt = now;
}

// The same for the field typed into going out of view with the keyboard up.
export type FieldHidden = Omit<Extract<ClientMsg, { t: "diag"; what: "field_hidden" }>, "t" | "what">;
let fieldAt = -Infinity;

export function fieldHidden(report: FieldHidden): void {
  const now = performance.now();
  if (!caps.has("diag") || now - fieldAt < DIAG_EVERY_MS) return;
  if (send({ t: "diag", what: "field_hidden", ...report })) fieldAt = now;
}

// The same for the history around a notification's tap, for each moment of it apart; a report made before the broker
// is connected waits for it.
const navHeld = new Map<NavNote["why"], NavNote>();
const navAt = new Map<NavNote["why"], number>();

function sendNav(): void {
  if (!caps.has("diag")) return;
  for (const [why, n] of navHeld) {
    const now = performance.now();
    if (now - (navAt.get(why) ?? -Infinity) < DIAG_EVERY_MS) navHeld.delete(why);
    else if (send({ t: "diag", what: "nav", ...n })) {
      navAt.set(why, now);
      navHeld.delete(why);
    }
  }
}

onNavNote((n) => {
  navHeld.set(n.why, n);
  sendNav();
});

// The broker keeps a message's id this long; one unheard of for longer goes back to its composer.
const SEND_KEEP_MS = 10 * 60_000;
const sentHooks = new Set<(o: Outgoing) => void>();

// Called when the broker took a message sendMessage kept.
export function onSent(fn: (o: Outgoing) => void): () => void {
  sentHooks.add(fn);
  return () => sentHooks.delete(fn);
}

// Messages this page sent that wait in the queue of a session this broker runs, as they stood when the connection
// dropped. A broker that starts anew has no queue: those its first snapshot neither queues nor shows go back to the
// composer (onReturned). A session in VS Code keeps its queue.
type Queued = NonNullable<LiveState["queued"]>[number];
const queuedAtLoss = new Map<string, { at: number; queued: Queued[] }>();
const sentTexts: { sessionId: string; text: string }[] = [];
const SENT_TEXTS_KEPT = 50;
const returnHooks = new Set<(sessionId: string, queued: Queued[]) => void>();

export function onReturned(fn: (sessionId: string, queued: Queued[]) => void): () => void {
  returnHooks.add(fn);
  return () => returnHooks.delete(fn);
}

function keepQueued(): void {
  const c = state.chat;
  if (c?.state?.state !== "owned" || queuedAtLoss.has(c.sessionId)) return;
  const mine = (c.state.queued ?? []).filter((q) => q.from === "remote" && sentTexts.some((s) => s.sessionId === c.sessionId && s.text === q.text));
  if (mine.length) queuedAtLoss.set(c.sessionId, { at: Date.now(), queued: mine });
}

function returnQueued(sessionId: string, items: DisplayItem[], live: LiveState): void {
  const kept = queuedAtLoss.get(sessionId);
  if (!kept) return;
  queuedAtLoss.delete(sessionId);
  if (live.state === "owned" || Date.now() - kept.at > SEND_KEEP_MS) return;
  const seen = new Set([...(live.queued ?? []), ...items].map((i) => i.id));
  const shown = new Set(items.map((i) => (i.kind === "user" ? i.text : undefined)));
  const back = kept.queued.filter((q) => !state.takingBack?.includes(q.id) && !seen.has(q.id) && !seen.has(`unsent-${q.id}`) && !shown.has(q.text));
  if (back.length) for (const fn of returnHooks) fn(sessionId, back);
}

function sendMsg(o: Omit<Outgoing, "at" | "id"> & { id?: string }): ClientMsg {
  return { t: "send", sessionId: o.sessionId, text: o.text, ...(o.attachments.length ? { attachments: o.attachments } : {}), ...(o.id ? { id: o.id } : {}) };
}

const tooLong = () => t("메시지가 너무 깁니다 ({n}자까지). 긴 내용은 파일로 첨부하세요", { n: num(MAX_TEXT) });

// Why a message is not sent: its text is longer than the broker takes.
export function tooLongText(text: string): string | undefined {
  return text.length > MAX_TEXT ? tooLong() : undefined;
}

// Sends a message to a session: false when it could not go, true when it went to a broker that does not confirm, else
// its id, kept in `sending` until the broker took it; it goes again with the same id after each reconnect.
export function sendMessage(sessionId: string, text: string, attachments: string[]): boolean | string {
  if (!caps.has("sent")) return send(sendMsg({ sessionId, text, attachments }));
  if (state.sending?.some((o) => o.sessionId === sessionId)) return false;
  const o: Outgoing = { id: newId(), sessionId, text, attachments, at: Date.now() };
  if (!send(sendMsg(o))) return false;
  setState((s) => ({ sending: [...(s.sending ?? []), o] }));
  checkAlive();
  return o.id;
}

// The page stops sending a message it has not heard of; it may have reached its session all the same.
export function cancelSend(id: string): void {
  settle(id, false);
}

function settle(id: string, took: boolean): void {
  const o = state.sending?.find((x) => x.id === id);
  if (!o) return;
  setState((s) => ({ sending: s.sending?.filter((x) => x.id !== id) }));
  if (!took) return;
  sentTexts.push({ sessionId: o.sessionId, text: o.text });
  if (sentTexts.length > SENT_TEXTS_KEPT) sentTexts.shift();
  for (const fn of sentHooks) fn(o);
  // A message that came back before the broker's word gets the images the hooks kept of it.
  const c = state.chat;
  if (c?.sessionId === o.sessionId) for (const item of [...(c.state?.queued ?? []), ...c.items.slice(-20).reverse()]) bindSent(o.sessionId, item);
}

// After a reconnect the messages not heard of go again; without a broker that confirms them, or once it may have
// forgotten their ids, they go back to their composers.
function sendAgain(): void {
  const now = Date.now();
  for (const o of state.sending ?? []) {
    if (caps.has("sent") && now - o.at < SEND_KEEP_MS) send(sendMsg(o));
    else {
      settle(o.id, false);
      toast(t("보냈는지 확인하지 못했습니다. 대화를 보고 다시 보내세요"));
    }
  }
}

// Answers and stops with no word yet that the broker heard them: a pong to a ping sent after them. Those a connection
// ends with (cutOff) wait UNHEARD_KEEP_MS for the next snapshot of their session: an answer goes again when its request
// still waits there; a stop, which could end another turn by then, is only told.
interface Unheard {
  msg: Extract<ClientMsg, { t: "answer" | "interrupt" }>;
  at: number;
  ping: number;
}
const UNHEARD_KEEP_MS = 60_000;
let unheard: Unheard[] = [];
let cutOff: Unheard[] = [];
let pings = 0;
let pongs = 0;

const recent = (u: Unheard) => Date.now() - u.at < UNHEARD_KEEP_MS;

// Sends an answer or a stop; false when it could not go. Either way an earlier answer to the same request does not go
// again, nor, after a stop, any earlier answer of its session.
export function sendSure(msg: Unheard["msg"], at = Date.now()): boolean {
  const other = (u: Unheard) => u.msg.t !== "answer" || u.msg.sessionId !== msg.sessionId || (msg.t === "answer" && u.msg.requestId !== msg.requestId);
  unheard = unheard.filter(other);
  cutOff = cutOff.filter(other);
  if (!send(msg)) return false;
  unheard.push({ msg, at, ping: pings + 1 });
  checkAlive();
  return true;
}

function sendCutOff(sessionId: string, pending: PendingRequest[], live: LiveState): void {
  const mine = cutOff.filter((u) => u.msg.sessionId === sessionId && recent(u));
  cutOff = cutOff.filter((u) => u.msg.sessionId !== sessionId);
  for (const { msg, at } of mine) if (msg.t === "answer" && pending.some((p) => p.id === msg.requestId)) sendSure(msg, at);
  if (live.busy && mine.some((u) => u.msg.t === "interrupt")) toast(t("중지 요청이 전달되지 않았을 수 있습니다. 계속 실행 중이면 다시 중지하세요"));
}

// The page asks whether its connection still carries anything as it comes to the front or sends, and every PING_MS while
// it shows if the broker names caps (it does not count pings as activity). No word in PONG_WAIT_MS connects again, as
// does a connection the broker has not taken in CONNECT_WAIT_MS.
const PING_MS = 20_000;
const PONG_WAIT_MS = 5000;
const CONNECT_WAIT_MS = 10_000;
// A network slow enough to hold back one message that long gets twice the wait next time, up to PONG_WAIT_MAX_MS, until
// an answer comes within PONG_WAIT_MS again; a new connection is asked at once while the wait is longer.
const PONG_WAIT_MAX_MS = 20_000;
let pongWait = PONG_WAIT_MS;
let pongAsked = 0;
// The page's name for itself and the number of its latest connection: the broker lets a later connection of the same
// page take the place of an earlier one instead of asking which window to use.
export const WINDOW = newId();
let connections = 0;
let heardAt = 0;
let pongTimer: number | undefined;
let connectTimer: number | undefined;

// A wait that ends LATE_MS past its time comes from a page too busy to read its messages (a long render): the answer may
// be waiting behind it, so it is looked for once more LOOK_AGAIN_MS later.
const LATE_MS = 1000;
const LOOK_AGAIN_MS = 250;

function checkAlive(): void {
  const ws = socket;
  if (!ws || ws.readyState !== WebSocket.OPEN || state.conn !== "ready" || pongTimer !== undefined) return;
  const asked = (pongAsked = Date.now());
  const wait = pongWait;
  ws.send(JSON.stringify({ t: "ping" } satisfies ClientMsg));
  pings++;
  note("ping");
  const due = (again: boolean) => {
    pongTimer = undefined;
    if (heardAt > asked) return;
    if (!again && Date.now() - asked > wait + LATE_MS) {
      note("pong-late");
      pongTimer = window.setTimeout(() => due(true), LOOK_AGAIN_MS);
      return;
    }
    pongWait = Math.min(pongWait * 2, PONG_WAIT_MAX_MS);
    lost(ws);
  };
  pongTimer = window.setTimeout(() => due(false), wait);
}

window.setInterval(() => document.visibilityState === "visible" && caps.size > 0 && checkAlive(), PING_MS);

// A message larger than the broker takes closes the connection with TOO_BIG: it is not sent again, and stays in its
// composer saying why. Anything else that large (an answer) is only said to be too large.
const TOO_BIG = 1009;

function dropTooBig(): void {
  const big = (msg: ClientMsg) => new Blob([JSON.stringify(msg)]).size > MAX_WS_BYTES;
  unheard = unheard.filter((u) => !big(u.msg));
  let dropped = false;
  for (const o of state.sending ?? []) {
    if (big(sendMsg(o))) {
      settle(o.id, false);
      dropped = true;
    }
  }
  if (startingSent && big(startingSent.msg)) {
    startDone();
    dropped = true;
  }
  toast(dropped ? tooLong() : t("보낸 내용이 너무 커서 보내지 못했습니다"));
}

// The connection closed, or stopped carrying anything: what waited on it fails, and the page connects again unless the
// broker said why it ended it.
function lost(ws: WebSocket, code?: number): void {
  if (ws !== socket) return;
  socket = undefined;
  ws.onmessage = ws.onclose = null;
  ws.close();
  clearTimeout(connectTimer);
  clearTimeout(pongTimer);
  pongTimer = undefined;
  noteLost();
  note("reconnect", code ?? 0);
  settleCalls();
  endFollows();
  if (code === 4001) {
    if (state.loggedOutReason !== "not_allowed") return loggedOut(state.loggedOutReason ?? "expired");
    // The device that logged in may be this phone under an earlier name, so whether it may still come in is asked at once.
    denied();
    return void loadMe();
  }
  if (code === 4003) return passkeyNeeded();
  if (code === 4000) return setState({ conn: "taken" });
  if (code === TOO_BIG) dropTooBig();
  keepQueued();
  setState({ conn: "offline" });
  retryTimer = window.setTimeout(connect, Math.min(1000 * 2 ** retry++, 15000));
  void probe();
}

const CALL_TIMEOUT_MS = 30_000;
let callSeq = 0;
export type CallProgress = Omit<Extract<ServerMsg, { t: "call_progress" }>, "t" | "id">;
const calls = new Map<number, { resolve: (data: unknown) => void; reject: (e: Error) => void; timer: number; progress?: (p: CallProgress) => void }>();

// Asks the broker something about a session; rejects with the broker's error message. progress hears how a long call goes.
export function call<K extends CallOp>(
  sessionId: string,
  op: K,
  args?: CallMap[K]["args"],
  ms = CALL_TIMEOUT_MS,
  progress?: (p: CallProgress) => void,
): Promise<CallMap[K]["data"]> {
  return ask((id) => ({ t: "call", id, sessionId, op, args: args ?? {} }), ms, progress) as Promise<CallMap[K]["data"]>;
}

// Asks about a folder no session runs in yet, for the new-session screen.
export function callFolder<K extends FolderOp>(cwd: string, op: K, args?: CallMap[K]["args"], ms = CALL_TIMEOUT_MS): Promise<CallMap[K]["data"]> {
  return ask((id) => ({ t: "call", id, cwd, op, args: args ?? {} }), ms) as Promise<CallMap[K]["data"]>;
}

function ask(msg: (id: number) => ClientMsg, ms: number, progress?: (p: CallProgress) => void): Promise<unknown> {
  if (socket?.readyState !== WebSocket.OPEN || state.conn !== "ready") return Promise.reject(Error("not connected"));
  const id = ++callSeq;
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      calls.delete(id);
      reject(Error("no answer"));
    }, ms);
    calls.set(id, { resolve, reject, timer, ...(progress ? { progress } : {}) });
    socket!.send(JSON.stringify(msg(id)));
    noteSent();
  });
}

const START_WAIT_MS = 60_000;
// A start in a new worktree also waits for Claude Code to make it, and a temporary session for its folder and sandbox,
// which the broker allows a minute.
const WORKTREE_START_WAIT_MS = 90_000;
type NewSessionMsg = Extract<ClientMsg, { t: "new_session" }>;
type Start = { id: string; msg: NewSessionMsg };
// The new session being started from here, by the draftId the broker answers with. It outlasts a reconnect,
// which asks for it again; the broker starts a draftId once. The last one that went unanswered is kept, so a late
// answer still clears its draft and starting the same draft again names the same start.
let startingSent: (Start & { timer: number }) | undefined;
let unanswered: Start | undefined;
let draftStarted: ((sessionId: string, text: string) => void) | undefined;

// Called when the new session asked for from here has started, before the chat opens.
export function onDraftStarted(fn: (sessionId: string, text: string) => void): void {
  draftStarted = fn;
}

let draftFailed: ((message: string, start: NewSessionMsg) => boolean) | undefined;

// Called when the broker refused the new session asked for from here; true when the caller shows why itself.
export function onDraftFailed(fn: typeof draftFailed): void {
  draftFailed = fn;
}

function startDone(): void {
  if (startingSent) clearTimeout(startingSent.timer);
  startingSent = undefined;
  setState({ starting: undefined });
}

function startTimedOut(): void {
  unanswered = startingSent;
  startDone();
}

const sameStart = (a: NewSessionMsg, b: NewSessionMsg) => JSON.stringify({ ...a, draftId: "" }) === JSON.stringify({ ...b, draftId: "" });

// Starts a new session; false when it could not be asked for. session_started or an error with the same
// draftId ends the wait.
export function startNewSession(start: Omit<NewSessionMsg, "draftId">): boolean {
  if (state.starting) return false;
  const fresh = `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const msg: NewSessionMsg = { ...start, draftId: fresh };
  if (unanswered && sameStart(unanswered.msg, msg)) msg.draftId = unanswered.id;
  if (!send(msg)) return false;
  unanswered = undefined;
  startingSent = { id: msg.draftId!, msg, timer: window.setTimeout(startTimedOut, msg.worktree || msg.temp ? WORKTREE_START_WAIT_MS : START_WAIT_MS) };
  setState({ starting: msg.draftId });
  return true;
}

const connectedHooks = new Set<() => void>();

// Called each time the connection to the broker is ready, after a reconnect too.
export function onConnected(fn: () => void): () => void {
  connectedHooks.add(fn);
  return () => connectedHooks.delete(fn);
}

// Resolves the next time the connection to the broker is ready.
function reconnected(): Promise<void> {
  return new Promise((done) => {
    const off = onConnected(() => {
      off();
      done();
    });
  });
}

// Takes back a queued message: done once it is the phone's again, undefined while it is already being taken back. An
// answer that did not come is asked for again, on the next connection when this one is lost.
export function takeBack(sessionId: string, messageId: string): Promise<void> | undefined {
  if (state.takingBack?.includes(messageId)) return undefined;
  setState((s) => ({ takingBack: [...(s.takingBack ?? []), messageId] }));
  return askBack(sessionId, messageId).finally(() => setState((s) => ({ takingBack: s.takingBack?.filter((id) => id !== messageId) })));
}

async function askBack(sessionId: string, messageId: string): Promise<void> {
  const chat = () => (state.chat?.sessionId === sessionId ? state.chat.state : undefined);
  const owned = chat()?.state === "owned";
  let again = false;
  let waited = false;
  for (;;) {
    let why: string;
    try {
      await call(sessionId, "unqueue", { messageId });
      return;
    } catch (e) {
      why = (e as Error).message;
    }
    // A broker that started anew forgot what became of the message, and a session it ran ended with its queue: the
    // message is the phone's unless the conversation or the queue has it.
    if (again && (why === "message is no longer queued" || (owned && why === "session is not running here"))) {
      try {
        const { items } = await call(sessionId, "history_find", { find: "users" });
        if ([...items, ...(chat()?.queued ?? [])].some((i) => i.id === messageId)) throw Error(why);
        return;
      } catch (e) {
        why = (e as Error).message;
        if (why === "unknown session") return;
      }
    }
    if (why === "not connected") await reconnected();
    else if (why !== "no answer" || waited) throw Error(why);
    else waited = true;
    again = true;
  }
}

const fileHooks = new Set<(c: FileChange) => void>();

// Called when a file this window edits changed on the laptop.
export function onFileChanged(fn: (c: FileChange) => void): () => void {
  fileHooks.add(fn);
  return () => fileHooks.delete(fn);
}

function settleCalls(): void {
  for (const c of calls.values()) {
    clearTimeout(c.timer);
    c.reject(Error("not connected"));
  }
  calls.clear();
}

// What the page follows of the session it shows, by the ids it gave the broker: changes as they come, and the end of
// the broker's watch, which a lost connection also is.
type FollowMsg = Extract<ServerMsg, { t: "follow" }>;
export interface Follower {
  change: (m: FollowMsg) => void;
  end: () => void;
}
const followers = new Map<string, Follower>();
let followSeq = 0;

export function follower(f: Follower): { id: string; off: () => void } {
  const id = `f${++followSeq}`;
  followers.set(id, f);
  return { id, off: () => followers.delete(id) };
}

export function unfollow(id: string): void {
  followers.delete(id);
  send({ t: "unfollow", id });
}

export function following(id: string): boolean {
  return followers.has(id);
}

function endFollows(): void {
  const all = [...followers.values()];
  followers.clear();
  for (const f of all) f.end();
}

// A take-over the broker does not answer in time goes on a new connection.
export function takeWindow(): void {
  const ws = socket;
  if (state.conn === "conflict" && ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ t: "take_window" } satisfies ClientMsg));
    clearTimeout(connectTimer);
    connectTimer = window.setTimeout(() => lost(ws), CONNECT_WAIT_MS);
  } else if (state.conn === "taken" || state.conn === "offline" || state.conn === "conflict") connect();
}

export function connect(): void {
  if (!state.me?.loggedIn || state.me.passkey) return;
  clearTimeout(retryTimer);
  clearTimeout(connectTimer);
  clearTimeout(pongTimer);
  pongTimer = undefined;
  const old = socket;
  if (old) {
    old.onmessage = old.onclose = null;
    old.close();
  }
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?w=${WINDOW}&n=${++connections}&c=${PAGE_CAPS.join(",")}`);
  socket = ws;
  cutOff = [...cutOff, ...unheard].filter(recent);
  unheard = [];
  pings = pongs = 0;
  noteSent();
  // While it tries again after a drop, the page stays offline, so what shows does not flicker with each try.
  setState({ conn: state.conn === "offline" ? "offline" : "connecting" });
  connectTimer = window.setTimeout(() => lost(ws), CONNECT_WAIT_MS);
  ws.onmessage = (e) => {
    if (ws !== socket) return;
    heardAt = Date.now();
    if (pongTimer !== undefined && heardAt - pongAsked < PONG_WAIT_MS) pongWait = PONG_WAIT_MS;
    clearTimeout(pongTimer);
    pongTimer = undefined;
    noteHeard();
    onServer(JSON.parse(String(e.data)) as ServerMsg);
  };
  ws.onclose = (e) => lost(ws, e.code);
}

// iOS suspends pages in the background; reconnect as soon as the page is visible again, or check that the connection
// still carries anything, and load a new build the broker serves.
document.addEventListener("visibilitychange", () => {
  send({ t: "visibility", visible: document.visibilityState === "visible" });
  if (document.visibilityState === "visible") {
    frontAt = Date.now();
    if (reloadIfIdle()) return;
    reconnect();
    badgeSoon();
    void toNotifiedRequest(Date.now());
  }
  if (document.visibilityState === "hidden") {
    clearTimeout(againTimer);
    clearTimeout(pongTimer);
    pongTimer = undefined;
    leaving();
  }
});
window.addEventListener("pagehide", leaving);
window.addEventListener("online", reconnect);

function leaving(): void {
  if (copyTimer !== undefined) copyNow();
  flushContact();
}

// The page's build, named in its index.html; ready names the broker's. When they differ the page loads again as it
// comes to the front, or as it learns of it just after, once per build and only while nothing would be lost; until
// then a band offers it.
const PAGE_BUILD = document.querySelector<HTMLMetaElement>(`meta[name="${BUILD_META}"]`)?.content || undefined;
const RELOADED_KEY = "ccrc.reloadedFor";
const FRONT_FRESH_MS = 15_000;
let frontAt = Date.now();
const reloadHolds = new Set<() => boolean>();

// A part of the app that holds work a reload would lose says so while it does.
export function holdReload(fn: () => boolean): () => void {
  reloadHolds.add(fn);
  return () => reloadHolds.delete(fn);
}

function learnBuild(build?: string): void {
  const other = build && PAGE_BUILD && build !== PAGE_BUILD ? build : undefined;
  if (other !== state.newBuild) setState({ newBuild: other });
  if (other && Date.now() - frontAt < FRONT_FRESH_MS) reloadIfIdle();
}

function idle(): boolean {
  if (state.conn !== "ready" || state.sending?.length || state.takingBack?.length || state.starting || cutOff.some(recent)) return false;
  const el = document.activeElement;
  if (el instanceof HTMLElement && (el.isContentEditable || el.matches("textarea, select, input:not([type=checkbox]):not([type=radio])"))) return false;
  return !document.querySelector('[role="dialog"]') && ![...reloadHolds].some((fn) => fn());
}

function reloadIfIdle(): boolean {
  const build = state.newBuild;
  let tried: string | null = null;
  try {
    tried = sessionStorage.getItem(RELOADED_KEY);
  } catch {}
  if (!build || tried === build || !idle()) return false;
  reloadApp();
  return true;
}

export function reloadApp(): void {
  try {
    if (state.newBuild) sessionStorage.setItem(RELOADED_KEY, state.newBuild);
  } catch {}
  location.reload();
}

// A part of the app whose code did not come may be of a build the broker no longer serves: the page asks it now.
window.addEventListener("vite:preloadError", reconnect);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// A thought or reply that ended leaves with the next item or state of its session (settles), or after this long.
const ENDED_THOUGHT_MS = 1000;

function updateChat(sessionId: string, fn: (c: Chat) => Partial<Chat> | undefined, settles = false): void {
  setState((s) => {
    if (!s.chat || s.chat.sessionId !== sessionId) return {};
    const patch = fn(s.chat);
    const ended = settles && s.streaming?.sessionId === sessionId && s.streaming.stream.ended ? { streaming: undefined } : {};
    return patch ? { chat: { ...s.chat, ...patch }, ...ended } : ended;
  });
}

// The page does not show the text a stream message adds to: the broker sends the next one whole, asked once until it does.
let wholeAsked: string | undefined;

function onStream(msg: Extract<ServerMsg, { t: "stream" }>): void {
  if (state.chat?.sessionId !== msg.sessionId) return;
  const cur = state.streaming?.sessionId === msg.sessionId ? state.streaming.stream : undefined;
  const text = streamText(cur, msg);
  if (text === undefined) {
    if (wholeAsked !== msg.sessionId && send({ t: "stream_whole", sessionId: msg.sessionId })) wholeAsked = msg.sessionId;
    return;
  }
  if ("text" in msg) wholeAsked = undefined;
  const stream = streamed(cur, text, msg.thinking);
  if (stream === cur) return;
  setState({ streaming: stream && { sessionId: msg.sessionId, stream } });
  if (stream?.ended) setTimeout(() => state.streaming?.stream === stream && setState({ streaming: undefined }), ENDED_THOUGHT_MS);
}

const HISTORY_CHANGED = "history_changed";
let snapshots = 0;
// A snapshot that holds none of the items the phone reads is asked for again with them, once, before it is taken.
let askedAgain = false;
// A loaded part that may not go in yet (canJoin said no): it stays loading until joinParked puts it in.
let parked: { sessionId: string; snaps?: number; part: "earlier" | "gap"; page: HistoryPage } | undefined;

// Loads the page before the first item the chat holds, or the next part of its gap. canJoin, asked as the part comes,
// may keep it out until joinParked.
export async function loadMore(sessionId: string, part: "earlier" | "gap", canJoin?: () => boolean): Promise<void> {
  const c = state.chat;
  if (!c || c.sessionId !== sessionId || !c.loaded || c.loading) return;
  const gapAt = c.gap ? c.items.findIndex((i) => i.id === c.gap!.before) : -1;
  const first = c.items[0]?.id;
  if (part === "earlier" ? !c.hasMore || !first : gapAt < 1) return;
  const snaps = c.snaps;
  const args = part === "earlier" ? { before: first! } : { after: c.items[gapAt - 1].id, until: c.gap!.before };
  updateChat(sessionId, () => ({ loading: part, failed: undefined }));
  note(part === "earlier" ? "history" : "history-gap");
  try {
    const page = await call(sessionId, "history", args);
    if (state.chat?.sessionId === sessionId && state.chat.snaps === snaps && canJoin && !canJoin()) {
      parked = { sessionId, snaps, part, page };
      note("park", page.items.length);
      return;
    }
    updateChat(sessionId, (c) => (c.snaps !== snaps ? { loading: undefined } : { loading: undefined, ...joined(c, part, page) }));
  } catch (e) {
    updateChat(sessionId, () => ({ loading: undefined, failed: part }));
    const changed = e instanceof Error && e.message === HISTORY_CHANGED;
    note(changed ? "history-changed" : "history-fail");
    // The phone asks for what it holds again, from its first item and the items it reads.
    if (changed && state.chat?.sessionId === sessionId && state.route.name === "chat" && state.route.sessionId === sessionId) send(viewMsg());
  }
}

// Puts in the part loadMore kept out; false when none waits for this chat.
export function joinParked(sessionId: string): boolean {
  const p = parked;
  if (p?.sessionId !== sessionId) return false;
  parked = undefined;
  updateChat(sessionId, (c) => (c.snaps === p.snaps && c.loading === p.part ? { loading: undefined, ...joined(c, p.part, p.page) } : undefined));
  return true;
}

export const parkedFor = (sessionId: string): boolean => parked?.sessionId === sessionId;

// Drops the part loadMore kept out; it loads again when the list nears it.
export function dropParked(sessionId: string): void {
  const p = parked;
  if (p?.sessionId !== sessionId) return;
  parked = undefined;
  updateChat(sessionId, (c) => (c.loading === p.part ? { loading: undefined } : undefined));
}

// Drops the items before the last `keep` the chat holds, unless a part loads or waits for it; they load again as the
// list nears its top. False when nothing was dropped.
export function trimChat(sessionId: string, keep: number): boolean {
  const c = state.chat;
  if (c?.sessionId !== sessionId || !c.loaded || c.loading || c.focus || parkedFor(sessionId)) return false;
  const patch = trimmed(c, keep);
  if (!patch) return false;
  note("trim", c.items.length - keep);
  updateChat(sessionId, () => ({ ...patch, failed: undefined }));
  return true;
}

function onServer(msg: ServerMsg): void {
  switch (msg.t) {
    case "ready":
      retry = 0;
      clearTimeout(connectTimer);
      caps = new Set(Array.isArray(msg.caps) ? msg.caps : []);
      askedAgain = false;
      note("ready");
      // A new window follows nothing yet.
      endFollows();
      setState({ conn: "ready" });
      // Back after a drop, the login may have changed meanwhile: a new password drops the phone's copy. The list is asked
      // for again too, as its changes meanwhile went unheard.
      if (readyBefore) {
        void api.me().then(meAgain, () => {});
        void refreshSessions();
      }
      readyBefore = true;
      send({ t: "visibility", visible: document.visibilityState === "visible" });
      send(viewMsg());
      if (startingSent) send(startingSent.msg);
      sendAgain();
      sendNav();
      if (pongWait > PONG_WAIT_MS) checkAlive();
      badgeSoon();
      for (const fn of connectedHooks) fn();
      learnBuild(msg.build);
      return;
    case "window_conflict":
      clearTimeout(connectTimer);
      setState({ conn: "conflict" });
      return;
    case "window_taken":
      setState({ conn: "taken" });
      return;
    case "lease_revoked":
      setState({ loggedOutReason: msg.reason });
      return;
    case "snapshot": {
      const keep = state.chat?.sessionId === msg.sessionId && !askedAgain ? reading(state.chat) : undefined;
      if (keep && !msg.items.some((i) => keep.includes(i.id))) {
        askedAgain = true;
        note("keep-miss", msg.items.length);
        if (send(viewMsg())) return;
      }
      askedAgain = false;
      note("snap", msg.items.length);
      if (parked?.sessionId === msg.sessionId) parked = undefined;
      for (const item of [...msg.items, ...(msg.state.queued ?? [])]) bindSent(msg.sessionId, item);
      returnQueued(msg.sessionId, msg.items, msg.state);
      sendCutOff(msg.sessionId, msg.pending, msg.state);
      wholeAsked = undefined;
      setState((s) =>
        s.chat?.sessionId !== msg.sessionId
          ? {}
          : {
              chat: {
                ...s.chat,
                loaded: true,
                items: msg.items,
                pending: msg.pending,
                state: msg.state,
                stateAt: Date.now(),
                hasMore: msg.hasMore,
                gap: msg.gap,
                earlier: msg.earlier,
                earlierInGap: msg.earlierInGap,
                snaps: ++snapshots,
                loading: undefined,
                failed: undefined,
              },
              streaming: undefined,
            },
      );
      return;
    }
    case "item":
      bindSent(msg.sessionId, msg.item);
      updateChat(msg.sessionId, (c) => placed(c, msg.item, msg.prev), true);
      return;
    case "stream":
      onStream(msg);
      return;
    case "pending_add":
      updateChat(msg.sessionId, (c) => ({ pending: [...c.pending.filter((p) => p.id !== msg.request.id), msg.request] }));
      return;
    case "pending_remove":
      updateChat(msg.sessionId, (c) => ({ pending: c.pending.filter((p) => p.id !== msg.requestId) }));
      return;
    case "state":
      for (const q of msg.state.queued ?? []) bindSent(msg.sessionId, q);
      updateChat(msg.sessionId, (c) => (same(c.state, msg.state) ? undefined : { state: msg.state, stateAt: Date.now() }), true);
      if (!state.options?.models.length) void refreshOptions();
      return;
    case "session_started": {
      const started = msg.draftId ? [startingSent, unanswered].find((d) => d?.id === msg.draftId) : undefined;
      if (started) {
        draftStarted?.(msg.sessionId, started.msg.text);
        if (started === unanswered) unanswered = undefined;
        else startDone();
      }
      setState({ chat: { sessionId: msg.sessionId, loaded: false, items: [], pending: [], hasMore: false } });
      // The conversation takes the new-session screen's place; from anywhere else it opens right over home. The list
      // takes the new session at once.
      (state.route.name === "new" ? nav.replace : nav.top)({ name: "chat", sessionId: msg.sessionId });
      void refreshSessions();
      return;
    }
    case "sessions_changed":
      void refreshSessions();
      badgeSoon();
      return;
    case "options_changed":
      void refreshOptions();
      return;
    case "error": {
      // A start refused by the brokerSessions setting means the options this window holds are out of date.
      if (msg.message.startsWith("broker_sessions_off")) void refreshOptions();
      const failed = msg.draftId ? [startingSent, unanswered].find((d) => d?.id === msg.draftId) : undefined;
      if (msg.draftId && msg.draftId === startingSent?.id) startDone();
      if (msg.draftId && msg.draftId === unanswered?.id) unanswered = undefined;
      if (msg.sendId) settle(msg.sendId, false);
      // A conversation opened that the broker does not know, erased or deleted meanwhile, goes home; one loaded stays.
      const c = state.chat;
      if (msg.message === "unknown session" && state.route.name === "chat" && state.route.sessionId === msg.sessionId && c?.sessionId === msg.sessionId && !c.loaded) nav.open({ name: "home" });
      if (!(failed && draftFailed?.(msg.message, failed.msg))) toast(msg.message);
      return;
    }
    case "sent":
      settle(msg.id, true);
      return;
    case "call_result": {
      const c = calls.get(msg.id);
      if (!c) return;
      calls.delete(msg.id);
      clearTimeout(c.timer);
      if (msg.ok) c.resolve(msg.data);
      else c.reject(Error(msg.error ?? "failed"));
      return;
    }
    case "follow":
      followers.get(msg.id)?.change(msg);
      return;
    case "follow_end": {
      const f = followers.get(msg.id);
      followers.delete(msg.id);
      f?.end();
      return;
    }
    case "call_progress": {
      const { t: _t, id, ...p } = msg;
      calls.get(id)?.progress?.(p);
      return;
    }
    case "login_changed":
      void api.me().then(meAgain, () => {});
      return;
    case "terminals_changed": {
      const { t: _t, ...terminals } = msg;
      setState({ terminals });
      return;
    }
    case "file_changed": {
      const { t: _t, ...change } = msg;
      for (const fn of fileHooks) fn(change);
      return;
    }
    case "pong":
      pongs++;
      unheard = unheard.filter((u) => u.ping > pongs);
      if (unheard.length) checkAlive();
      return;
  }
}
