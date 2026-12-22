import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal, type IMarker } from "@xterm/xterm";
import { useSyncExternalStore } from "react";
import { CountClamp } from "../../../../broker/src/term/clamp.ts";
import { TERM_CLOSE, TERM_MAX, TERM_SCROLLBACK, TERM_SESSION, type TermHistory, type TermHostInfo, type TermInfo, type TermServerMsg, type TermsView } from "../../../../broker/src/term/protocol.ts";
import { ApiError, request } from "../../api.ts";
import { getState, onConnected, WINDOW } from "../../state.ts";
import type { ToolPlace } from "../frame/toolTabs.ts";
import { isStepUp } from "../StepUp.tsx";
import { ofSession } from "./count.ts";
import { historyHtml, rowsText, type LineLike } from "./html.ts";
import { fileHref, fileLinksOn, isWebUrl, osc52Text } from "./links.ts";
import { afterKey, asksSecret, backoff, onTermData, pasteData, TermLink, withMods, type Mod } from "./model.ts";
import { onPicked, takePicked } from "./pick.ts";
import { palette, termTheme } from "./theme.ts";

// connecting: the first connection; again: connecting again after one was ready or failed; step_up: a passkey
// confirmation is due first; off, device: the laptop's setting does not let this device use terminals; elsewhere:
// another window uses them; login: the login ended; passkey: the login waits for its passkey's confirmation; down: no
// connection for now, tried again later.
export type Phase = "idle" | "connecting" | "ready" | "again" | "step_up" | "off" | "device" | "elsewhere" | "login" | "passkey" | "down";

export interface TermState {
  phase: Phase;
  terminals: TermInfo[];
  // Once known: a list came on this connection or an earlier one.
  listed: boolean;
  selected?: string;
  host?: TermHostInfo;
  max: number;
  // The host ended with every terminal it held.
  hostGone: boolean;
  // The screen shows the alternate screen (vim, less), and the text before the cursor asks for a secret.
  altScreen: boolean;
  secret: boolean;
  // Typing goes to the screen itself, not the input line.
  direct: boolean;
  ctrl: Mod;
  altKey: Mod;
  // Text a program sent to put on the clipboard, until copied or dismissed.
  clip?: string;
}

let state: TermState = { phase: "idle", terminals: [], listed: false, max: TERM_MAX, hostGone: false, altScreen: false, secret: false, direct: false, ctrl: "off", altKey: "off" };
const listeners = new Set<() => void>();

function set(patch: Partial<TermState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

export const termState = (): TermState => state;

export function useTerm<T>(select: (s: TermState) => T): T {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => select(state),
  );
}

// What this device keeps: the text size and whether the terminal is dark whatever the app's theme.
const PREFS_KEY = "ccrc.terminal";
export const FONT_MIN = 9;
export const FONT_MAX = 22;
export interface Prefs {
  font: number;
  dark: boolean;
}
const coarse = () => matchMedia("(pointer: coarse)").matches;

function readPrefs(): Prefs {
  try {
    const v = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<Prefs>;
    const font = typeof v.font === "number" && v.font >= FONT_MIN && v.font <= FONT_MAX ? v.font : coarse() ? 12.5 : 13;
    return { font, dark: v.dark === true };
  } catch {
    return { font: coarse() ? 12.5 : 13, dark: false };
  }
}

let prefs = readPrefs();
const prefListeners = new Set<() => void>();

export function setPrefs(patch: Partial<Prefs>): void {
  prefs = { ...prefs, ...patch };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {}
  for (const l of prefListeners) l();
  applyLook();
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (l) => (prefListeners.add(l), () => prefListeners.delete(l)),
    () => prefs,
  );
}

const darkQuery = matchMedia("(prefers-color-scheme: dark)");
export const looksDark = (): boolean => prefs.dark || darkQuery.matches;
darkQuery.addEventListener("change", () => {
  applyLook();
  for (const l of prefListeners) l();
});

export function useLooksDark(): boolean {
  return useSyncExternalStore(
    (l) => (prefListeners.add(l), () => prefListeners.delete(l)),
    looksDark,
  );
}

// What the window remembers while it runs: the input line's text of each terminal and the lines sent from it.
export const drafts = new Map<string, string>();
export const sentLines: string[] = [];
const SENT_MAX = 100;
export function noteSent(line: string): void {
  if (!line.trim() || sentLines.at(-1) === line) return;
  sentLines.push(line);
  if (sentLines.length > SENT_MAX) sentLines.shift();
}

// The screen: one xterm, which shows the terminal selected while a tab body holds it.
interface Screen {
  term: Terminal;
  fit: FitAddon;
  box: HTMLDivElement;
  opened: boolean;
  // The row the cursor was on when Enter was last sent, from which "copy the last output" starts.
  enter?: IMarker;
  counts: CountClamp;
}
let screen: Screen | undefined;
let replaying = false;
let opener: ((href: string, base?: string, from?: string) => void) | null = null;

function openWeb(uri: string): void {
  if (isWebUrl(uri)) window.open(uri, "_blank", "noopener,noreferrer");
}

function makeScreen(): Screen {
  const term = new Terminal({
    allowProposedApi: true,
    fontFamily: 'ui-monospace, "SF Mono", Menlo, "D2Coding", monospace',
    fontSize: prefs.font,
    theme: termTheme(looksDark()),
    scrollback: 1000,
    cursorBlink: false,
    linkHandler: { activate: (_e, uri) => openWeb(uri), allowNonHttpProtocols: false },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = "11";
  term.loadAddon(new WebLinksAddon((_e, uri) => openWeb(uri)));
  term.registerLinkProvider({
    provideLinks: (y, done) => {
      const cwd = state.terminals.find((x) => x.id === state.selected)?.cwd;
      if (!opener || !cwd) return done(undefined);
      const links = fileLinksOn(term.buffer.active, y, term.cols).map((l) => ({
        range: l.range,
        text: l.text,
        activate: () => {
          // The keyboard leaves the terminal: beside the screen for its tab, where Escape stays the panel's.
          const tab = term.element?.closest("[data-tool-panel]")?.querySelector<HTMLElement>('[data-tool-tab="terminal"]');
          if (tab) tab.focus();
          else term.blur();
          opener?.(fileHref(l.path, l.line), cwd, "terminal");
        },
      }));
      done(links.length ? links : undefined);
    },
  });
  term.parser.registerOscHandler(52, (data) => {
    const text = osc52Text(data);
    if (text) set({ clip: text });
    return true;
  });
  onTermData(
    term,
    (d) => {
      if (!replaying) type(d);
    },
    (d) => {
      if (!replaying) link.input(d);
    },
  );
  term.onBinary((d) => {
    if (!replaying) link.input(d);
  });
  // The alternate screen takes the keyboard from the input line before the line goes away.
  term.buffer.onBufferChange((b) => {
    const alt = b.type === "alternate";
    const fromLine = alt && document.activeElement instanceof HTMLElement && document.activeElement.matches("[data-term-input]");
    set({ altScreen: alt });
    if (fromLine) term.focus();
  });
  term.onWriteParsed(checkSecret);
  const box = document.createElement("div");
  // A browser moves a touch to a field near it, and the textarea sits where the cursor is: a finger goes through it
  // unless it has the keyboard, when a long press there offers to paste.
  box.className = "h-full w-full pointer-coarse:[&_textarea:not(:focus)]:pointer-events-none";
  // A paste into the screen goes through paste() as the key bar's does, never the xterm's own.
  box.addEventListener(
    "paste",
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      const text = e.clipboardData?.getData("text/plain");
      if (text) paste(text);
    },
    true,
  );
  // xterm looks for links again once the pointer moves to another row, which a finger does not: unless a program takes
  // the mouse, the pointer goes to the far edge and out before each touch.
  box.addEventListener(
    "pointerdown",
    (e) => {
      const el = box.querySelector(".xterm-screen");
      if (e.pointerType === "mouse" || !el || term.modes.mouseTrackingMode !== "none") return;
      const r = el.getBoundingClientRect();
      const clientY = e.clientY < (r.top + r.bottom) / 2 ? r.bottom - 1 : r.top + 1;
      el.dispatchEvent(new MouseEvent("mousemove", { clientX: r.right - 1, clientY }));
      el.dispatchEvent(new MouseEvent("mouseleave"));
    },
    true,
  );
  return { term, fit, box, opened: false, counts: new CountClamp() };
}

function checkSecret(): void {
  const b = screen?.term.buffer.active;
  if (!b) return;
  const before = b.getLine(b.baseY + b.cursorY)?.translateToString(true, 0, b.cursorX) ?? "";
  const secret = b.type === "normal" && asksSecret(before);
  if (secret !== state.secret) set({ secret });
}

function applyLook(): void {
  if (!screen) return;
  screen.term.options.theme = termTheme(looksDark());
  if (screen.term.options.fontSize !== prefs.font) {
    screen.term.options.fontSize = prefs.font;
    fitSoon(0);
  }
}

// Puts the screen in `container` while it is on the page, opening the xterm there the first time.
export function mountScreen(container: HTMLElement): () => void {
  screen ??= makeScreen();
  const s = screen;
  container.appendChild(s.box);
  if (!s.opened) {
    s.term.open(s.box);
    s.opened = true;
    for (const [k, v] of Object.entries({ enterkeyhint: "send", autocapitalize: "off", autocomplete: "off", autocorrect: "off", spellcheck: "false" })) s.term.textarea?.setAttribute(k, v);
  }
  applyLook();
  const ro = new ResizeObserver(() => fitSoon());
  ro.observe(container);
  fitSoon(0);
  return () => {
    ro.disconnect();
    s.box.remove();
  };
}

export const screenTerm = (): Terminal | undefined => screen?.term;

let fitTimer: number | undefined;
// The keyboard coming and going resizes the screen several times; it is fitted once it settles.
export function fitSoon(ms = 100): void {
  clearTimeout(fitTimer);
  fitTimer = window.setTimeout(fitNow, ms);
}

function fitNow(): void {
  const s = screen;
  if (!s?.opened || !visible || !s.box.isConnected || s.box.clientWidth === 0 || s.box.clientHeight === 0) return;
  const d = s.fit.proposeDimensions();
  if (!d || !Number.isFinite(d.cols) || !Number.isFinite(d.rows)) return;
  const cols = Math.max(2, d.cols);
  const rows = Math.max(1, d.rows);
  if (cols !== s.term.cols || rows !== s.term.rows) s.term.resize(cols, rows);
  link.resize(cols, rows);
}

function size(): { cols: number; rows: number } {
  return { cols: screen?.term.cols ?? 80, rows: screen?.term.rows ?? 24 };
}

const link = new TermLink({
  send: (m) => {
    if (live && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
  },
  replay: (_id, data, cols, rows, done) => {
    const s = screen;
    if (!s) return done();
    replaying = true;
    // The screen starts over after the output still queued for it, a sequence that output left open cut by CAN:
    // xterm's reset keeps both.
    s.term.write(s.counts.pass("\x18", rows, cols), () => {
      s.enter?.dispose();
      s.enter = undefined;
      s.term.reset();
      s.term.resize(cols, rows);
    });
    s.term.write(s.counts.pass(data, rows, cols), () => {
      replaying = false;
      fitNow();
      checkSecret();
      done();
    });
  },
  write: (_id, data, done) => {
    if (screen) screen.term.write(screen.counts.pass(data, screen.term.rows, screen.term.cols), done);
    else done();
  },
});

// Typed or sent text: ctrl and alt held on the key bar apply to it.
export function type(data: string): void {
  const out = withMods(data, state.ctrl !== "off", state.altKey !== "off");
  if (state.ctrl === "once" || state.altKey === "once") set({ ctrl: afterKey(state.ctrl), altKey: afterKey(state.altKey) });
  send(out);
}

// The user's text for the terminal, as it is. Enter marks where "copy the last output" starts, and a program's
// clipboard text waiting for Copy goes away.
export function send(data: string): boolean {
  if (!link.input(data)) return false;
  if (screen && /\r$/.test(data)) {
    screen.enter?.dispose();
    screen.enter = screen.term.registerMarker(0);
  }
  if (state.clip !== undefined) set({ clip: undefined });
  return true;
}

export const takesPaste = (): boolean => screen?.term.modes.bracketedPasteMode ?? false;

export function paste(text: string): boolean {
  if (!send(pasteData(text, takesPaste()))) return false;
  screen?.term.scrollToBottom();
  return true;
}

export const setMods = (patch: Partial<Pick<TermState, "ctrl" | "altKey">>): void => set(patch);
export const setDirect = (direct: boolean): void => set({ direct });
export const dropClip = (): void => set({ clip: undefined });

// The output since Enter was last sent, else what the screen shows.
export function lastOutput(): string {
  const s = screen;
  if (!s) return "";
  const b = s.term.buffer.active;
  const end = b.baseY + b.cursorY;
  const from = s.enter && !s.enter.isDisposed && s.enter.line >= 0 ? s.enter.line + 1 : b.baseY;
  const lines: LineLike[] = [];
  for (let y = from; y < end; y++) {
    const l = b.getLine(y);
    if (l) lines.push(l as unknown as LineLike);
  }
  return rowsText(lines).replace(/\n+$/, "");
}

// The connection: open while the app shows once a terminal tab showed, so a connection made stays usable past the
// passkey confirmation's age; made again once the window is in use and no confirmation is due (the tab asks for it).
// Nothing goes on it before its ready, and the waits before connecting again grow until one has stayed up STEADY_MS.
let ws: WebSocket | undefined;
let live = false;
let wanted = false;
let tries = 0;
let retryTimer: number | undefined;
let pingTimer: number | undefined;
let steadyTimer: number | undefined;
const STEADY_MS = 60_000;

export function connect(): void {
  wanted = true;
  if (ws || state.phase === "connecting" || state.phase === "again") return;
  void start();
}

async function start(): Promise<void> {
  clearTimeout(retryTimer);
  if (!wanted || ws || document.visibilityState === "hidden") return;
  const app = getState();
  const phase = state.listed || state.phase === "ready" || state.phase === "again" || state.phase === "down" ? "again" : "connecting";
  if (!app.me?.loggedIn || app.conn !== "ready") return set({ phase });
  set({ phase });
  try {
    await request("POST", "/api/terminals/ready", { w: WINDOW });
  } catch (e) {
    if (isStepUp(e)) return set({ phase: "step_up" });
    const code = e instanceof ApiError ? e.body.error : undefined;
    if (code === "terminal_off") return set({ phase: "off" });
    if (code === "terminal_device") return set({ phase: "device" });
    if (code === "not_window") return notWindow();
    return later();
  }
  if (ws || !wanted) return;
  const sock = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/term?w=${encodeURIComponent(WINDOW)}`);
  ws = sock;
  sock.onmessage = (e) => {
    if (ws === sock) onFrame(JSON.parse(String(e.data)) as TermServerMsg);
  };
  sock.onclose = (e) => {
    if (ws !== sock) return;
    ws = undefined;
    live = false;
    clearInterval(pingTimer);
    clearTimeout(steadyTimer);
    link.reset();
    closed(e.code);
  };
}

function later(): void {
  set({ phase: "down" });
  clearTimeout(retryTimer);
  retryTimer = window.setTimeout(() => void start(), backoff(tries++));
}

function closed(code: number): void {
  switch (code) {
    case TERM_CLOSE.stepUp:
      return set({ phase: "step_up" });
    case TERM_CLOSE.off:
      return set({ phase: "off" });
    case TERM_CLOSE.device:
      return set({ phase: "device" });
    case TERM_CLOSE.notWindow:
      return notWindow();
    case TERM_CLOSE.windowTaken:
      return set({ phase: "elsewhere" });
    case TERM_CLOSE.login:
      return set({ phase: "login" });
    case TERM_CLOSE.passkey:
      return set({ phase: "passkey" });
    default:
      return later();
  }
}

// Not the window in use: another window has it while the app's own connection says so; else that connection has not
// come back yet, and the terminal tries again as after a drop.
function notWindow(): void {
  const conn = getState().conn;
  if (conn === "conflict" || conn === "taken") set({ phase: "elsewhere" });
  else later();
}

// Asks the passkey's confirmation where it is due (useStepUp), then connects.
export async function readyAgain(): Promise<void> {
  await request("POST", "/api/terminals/ready", { w: WINDOW });
  set({ phase: "idle" });
  tries = 0;
  void start();
}

onConnected(() => {
  if (wanted && !ws && state.phase !== "step_up") {
    tries = 0;
    void start();
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !wanted) return;
  if (ws) ping();
  else if (state.phase !== "step_up") {
    tries = 0;
    void start();
  }
});

// A connection that does not answer a ping soon after the app comes back is dropped and made again.
function ping(): void {
  const sock = ws;
  if (sock?.readyState !== WebSocket.OPEN) return;
  sock.send(JSON.stringify({ t: "ping" }));
  clearTimeout(pingTimer);
  pingTimer = window.setTimeout(() => {
    if (ws === sock) sock.close();
  }, 5000);
}

function onFrame(m: TermServerMsg): void {
  switch (m.t) {
    case "ready":
      live = true;
      clearTimeout(steadyTimer);
      steadyTimer = window.setTimeout(() => (tries = 0), STEADY_MS);
      link.reset();
      set({ phase: "ready", terminals: m.terminals, listed: true, hostGone: false });
      void refreshView();
      choose();
      link.resume();
      return;
    case "list":
      set({ terminals: m.terminals, listed: true, hostGone: false });
      if (state.selected && !m.terminals.some((x) => x.id === state.selected)) choose();
      return;
    case "history": {
      const p = historyAsked.get(m.rid);
      historyAsked.delete(m.rid);
      p?.resolve(m);
      return;
    }
    case "error":
      if (m.rid !== undefined) {
        historyAsked.get(m.rid)?.reject(Error(m.error));
        historyAsked.delete(m.rid);
      }
      link.frame(m);
      return;
    case "exit":
      set({ terminals: state.terminals.map((x) => (x.id === m.id ? { ...x, exit: { code: m.code, ...(m.signal !== undefined ? { signal: m.signal } : {}), at: Date.now() } } : x)) });
      return;
    case "host_down":
      link.reset();
      set({ terminals: [], hostGone: true, host: undefined });
      void refreshView();
      return;
    case "pong":
      clearTimeout(pingTimer);
      return;
    default:
      link.frame(m);
  }
}

// The host's version and the most terminals there may be, which the connection does not tell.
export async function refreshView(): Promise<void> {
  try {
    const v = await request<TermsView>("GET", "/api/terminals");
    set({ host: v.host, max: v.max ?? TERM_MAX, ...(v.terminals && !ws ? { terminals: v.terminals } : {}) });
  } catch {}
}

// Which terminal shows: one a card picked, else the one shown before when it belongs where the tools are, else the
// latest used of those that belong there.
let place: ToolPlace | undefined;
let visible = false;
// The place the selection was made at: the selection stays while the tools show there again.
let chosenAt: string | undefined;

const belongs = (x: TermInfo, p: ToolPlace | undefined) => !p || p.kind === "home" || ofSession(x, p.sessionId, p.cwd);

export function placeOrder(list: TermInfo[], p: ToolPlace | undefined): TermInfo[] {
  return [...list].sort((a, b) => Number(belongs(b, p)) - Number(belongs(a, p)) || Number(!b.exit) - Number(!a.exit) || b.activeAt - a.activeAt);
}

function choose(): void {
  const key = JSON.stringify(place ?? null);
  const list = state.terminals;
  const picked = takePicked();
  const cur = list.find((x) => x.id === state.selected);
  let id: string | undefined;
  if (picked && list.some((x) => x.id === picked)) id = picked;
  else if (cur && (key === chosenAt || belongs(cur, place))) id = cur.id;
  else id = placeOrder(list, place).find((x) => belongs(x, place))?.id;
  chosenAt = key;
  if (id !== state.selected) set({ selected: id, altScreen: false, secret: false });
  sync();
}

function sync(): void {
  link.show(visible ? state.selected : undefined);
}

// A tab body shows at `p`; what it returns is called when it hides. The terminal it shows is attached only meanwhile.
export function showing(p: ToolPlace): () => void {
  place = p;
  visible = true;
  fitNow();
  connect();
  choose();
  const off = onPicked(() => choose());
  return () => {
    off();
    visible = false;
    sync();
  };
}

export function select(id: string): void {
  chosenAt = JSON.stringify(place ?? null);
  if (id !== state.selected) set({ selected: id, altScreen: false, secret: false });
  sync();
}

export function setOpener(fn: typeof opener): void {
  opener = fn;
}

// Requests. Each throws the broker's refusal (ApiError), step_up_required included, for the screen to handle.
export async function createTerminal(p: ToolPlace): Promise<TermInfo> {
  const at = p.kind === "chat" && p.cwd ? { cwd: p.cwd, ...(TERM_SESSION.test(p.sessionId) ? { session: p.sessionId } : {}) } : {};
  const r = await request<{ terminal: TermInfo }>("POST", "/api/terminals", { w: WINDOW, ...size(), ...at });
  set({ terminals: [...state.terminals.filter((x) => x.id !== r.terminal.id), r.terminal], hostGone: false });
  select(r.terminal.id);
  connect();
  return r.terminal;
}

export async function restartTerminal(id: string): Promise<void> {
  await request("POST", `/api/terminals/${id}/restart`, { w: WINDOW, ...size() });
  if (state.selected === id) {
    link.show(undefined);
    sync();
  }
}

export async function closeTerminal(id: string): Promise<void> {
  await request("POST", `/api/terminals/${id}/close`, { w: WINDOW });
}

// The terminal's past rows kept on the laptop, as HTML for the history view at the screen's width.
const historyAsked = new Map<number, { resolve: (h: TermHistory) => void; reject: (e: Error) => void }>();
let rid = 0;
export const HISTORY_LINES = TERM_SCROLLBACK + 300;

export function readHistory(): Promise<{ html: string; more: boolean }> {
  const cols = screen?.term.cols ?? 80;
  return new Promise<TermHistory>((resolve, reject) => {
    const n = ++rid;
    if (!link.history(n, HISTORY_LINES)) return reject(Error("not_attached"));
    historyAsked.set(n, { resolve, reject });
  }).then(
    (h) =>
      new Promise((resolve) => {
        const t = new Terminal({ cols, rows: 1, scrollback: HISTORY_LINES + 10, allowProposedApi: true });
        t.loadAddon(new Unicode11Addon());
        t.unicode.activeVersion = "11";
        t.write(h.text, () => {
          const b = t.buffer.normal;
          const lines: LineLike[] = [];
          for (let y = 0; y < b.length; y++) {
            const l = b.getLine(y);
            if (l) lines.push(l as unknown as LineLike);
          }
          while (lines.length && !lines.at(-1)!.translateToString(true)) lines.pop();
          const html = historyHtml(lines, palette(termTheme(looksDark())));
          t.dispose();
          resolve({ html, more: h.more });
        });
      }),
  );
}

