import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn as spawnPty, type IPty } from "@lydell/node-pty";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import xterm, { type Terminal } from "@xterm/headless";
import { Audit } from "../audit.ts";
import { writeFileAtomic } from "../config.ts";
import { brokerVersion } from "../install.ts";
import { LineSplitter, parseLine } from "../link/lines.ts";
import { isPrivateDir } from "../link/protocol.ts";
import { paths, termSocketPath } from "../paths.ts";
import { watchProcessErrors } from "../process-errors.ts";
import { termScope } from "../service-cgroup.ts";
import { CountClamp } from "./clamp.ts";
import { loginShell, shellEnv } from "./env.ts";
import {
  TERM_CAPS,
  TERM_COLS_MAX,
  TERM_HIGH_CHARS,
  TERM_IDLE_HOURS,
  TERM_INPUT_MAX,
  TERM_LOW_CHARS,
  TERM_MAX,
  TERM_NAME_MAX,
  TERM_PROTO,
  TERM_REPLAY_LINES,
  TERM_ROWS_MAX,
  TERM_SCROLLBACK,
  TERM_SESSION,
  type HostEvent,
  type TermError,
  type TermExit,
  type TermHistory,
  type TermInfo,
} from "./protocol.ts";
import { readTermHostState, type TermHostState } from "./state.ts";

const LINE_MAX = 1024 * 1024;
const LIST_DELAY_MS = 50;
const LOOK_MS = 300;
const CLIENT = /^[A-Za-z0-9_-]{1,64}$/;
const OSC_PATH_MAX = 4096;
// The state a new shell starts in, below the rows of the one before: the normal screen at its cursor, no mouse reports
// and, by a soft reset, every other mode off. CAN ends a sequence left open.
const FRESH = "\x18\x1b7\x1b[?1049l\x1b[?1000l\x1b[?1006l\x1b[!p";
const MOUSE_REPORTS: Record<string, string> = { SGR: "\x1b[?1006h", SGR_PIXELS: "\x1b[?1016h" };

interface Size {
  cols: number;
  rows: number;
}

const whole = (v: unknown, min: number, max: number): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;

function sizeOf(m: Record<string, unknown>): Size | undefined {
  return whole(m.cols, 2, TERM_COLS_MAX) && whole(m.rows, 1, TERM_ROWS_MAX) ? { cols: m.cols, rows: m.rows } : undefined;
}

const nameOk = (v: unknown): v is string => typeof v === "string" && v.length <= TERM_NAME_MAX && !/[\u0000-\u001f\u007f]/.test(v);

// The host's output goes to term-host.log, each line starting with the time and the host's pid.
const stamped = (line: string) => `${new Date().toISOString()} [${process.pid}] ${line}`;

function isFolder(p: string): boolean {
  try {
    return path.isAbsolute(p) && fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function procCwd(pid: number): string | undefined {
  try {
    return fs.readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return undefined;
  }
}

// The folder an OSC 7 sequence names (file://host/path).
function oscPath(data: string): string | undefined {
  if (data.length > OSC_PATH_MAX) return undefined;
  try {
    const u = new URL(data);
    return u.protocol === "file:" ? decodeURIComponent(u.pathname) : undefined;
  } catch {
    return undefined;
  }
}

// Closes a folder of this user's to others through a descriptor that follows no link: a link is left as it is.
function closeFolder(dir: string): void {
  let fd: number | undefined;
  try {
    fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    if (fs.fstatSync(fd).uid === process.getuid?.()) fs.fchmodSync(fd, 0o700);
  } catch {
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// Whether the socket's path holds nothing, or a socket the new one may replace.
function socketOrNone(p: string): boolean {
  try {
    return fs.lstatSync(p).isSocket();
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT";
  }
}

function answers(socket: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createConnection(socket);
    s.once("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.once("error", () => resolve(false));
  });
}

export class HostRunning extends Error {}

// One connection of the broker. A line past LINE_MAX ends it.
class Conn {
  private sock: net.Socket;
  private partial = 0;

  constructor(sock: net.Socket, onLine: (m: Record<string, unknown>) => void, onClose: () => void) {
    this.sock = sock;
    const split = new LineSplitter((line) => {
      const m = parseLine(line);
      if (m) onLine(m);
    });
    sock.on("data", (chunk: Buffer) => {
      const first = chunk.indexOf(10);
      if ((first === -1 ? this.partial + chunk.length : this.partial + first) > LINE_MAX) return void sock.destroy();
      const last = chunk.lastIndexOf(10);
      this.partial = last === -1 ? this.partial + chunk.length : chunk.length - last - 1;
      split.push(chunk);
    });
    sock.on("error", () => {});
    sock.on("close", onClose);
  }

  send(e: HostEvent): void {
    if (!this.sock.destroyed) this.sock.write(JSON.stringify(e) + "\n");
  }

  close(): void {
    this.sock.destroy();
  }
}

interface Inside {
  buffer?: { scrollTop?: unknown; scrollBottom?: unknown };
  coreMouseService?: { activeEncoding?: unknown };
  coreService?: { isCursorHidden?: unknown };
}

// What the serialize addon leaves out of a screen, to go after its text: the scroll region, the cursor's exact place,
// the form of mouse reports and whether the cursor shows. They are read from xterm's inside: "" when it is not as known.
export function leftOut(t: Terminal): string {
  const inside = (t as unknown as { _core?: Inside })._core;
  const { scrollTop: top, scrollBottom: bottom } = inside?.buffer ?? {};
  const form = inside?.coreMouseService?.activeEncoding;
  const hidden = inside?.coreService?.isCursorHidden;
  if (!whole(top, 0, t.rows - 1) || !whole(bottom, top, t.rows - 1) || typeof form !== "string" || typeof hidden !== "boolean") return "";
  const { cursorX, cursorY } = t.buffer.active;
  const origin = t.modes.originMode;
  const region = top > 0 || bottom < t.rows - 1 ? `\x1b[${top + 1};${bottom + 1}r` : "";
  // A row just filled leaves the cursor past the last column, where only the serializer's text puts it. Setting the
  // region or the origin mode moves it to the top.
  const place = cursorX < t.cols || region || origin ? `\x1b[${cursorY - (origin ? top : 0) + 1};${Math.min(cursorX, t.cols - 1) + 1}H` : "";
  return region + place + (MOUSE_REPORTS[form] ?? "") + (hidden ? "\x1b[?25l" : "\x1b[?25h");
}

// The window a terminal shows in. unacked: characters sent and not acknowledged yet; queue: output held while the
// screen is serialized for the window, undefined once it is sent.
interface Attachment {
  conn: Conn;
  client: string;
  unacked: number;
  queue?: string[];
}

class Term {
  readonly id = randomBytes(6).toString("hex");
  readonly head: Terminal;
  readonly ser = new SerializeAddon();
  readonly counts = new CountClamp();
  readonly createdAt = Date.now();
  readonly shell: string;
  readonly startCwd: string;
  readonly session?: string;
  // The folder last seen.
  cwd: string;
  name?: string;
  title?: string;
  oscCwd?: string;
  // The folder and program the last list sent named, and the look at them again a while after output.
  listed?: string;
  look?: NodeJS.Timeout;
  pty?: IPty;
  exit?: TermExit;
  att?: Attachment;
  activeAt = Date.now();
  // The same moment on a clock that stands still while the machine sleeps: idleHours counts on it.
  activeTick = performance.now();
  startedAt = Date.now();
  // Characters written to the headless terminal and not yet taken in by it.
  headPending = 0;
  paused = false;
  bytesIn = 0;
  bytesOut = 0;
  ending?: { by: string; device?: string; timer?: NodeJS.Timeout };

  constructor(cwd: string, shell: string, size: Size, changed: () => void, session?: string) {
    this.cwd = cwd;
    this.startCwd = cwd;
    if (session) this.session = session;
    this.shell = shell;
    this.head = new xterm.Terminal({ cols: size.cols, rows: size.rows, scrollback: TERM_SCROLLBACK, allowProposedApi: true });
    this.head.loadAddon(this.ser);
    // The width of each character as the web app's xterm counts it.
    this.head.loadAddon(new Unicode11Addon());
    this.head.unicode.activeVersion = "11";
    this.head.onTitleChange((title) => {
      const next = title.slice(0, 256) || undefined;
      if (next === this.title) return;
      this.title = next;
      changed();
    });
    this.head.parser.registerOscHandler(7, (data) => {
      const p = oscPath(data);
      if (p && p !== this.oscCwd) {
        this.oscCwd = p;
        changed();
      }
      return true;
    });
  }

  active(): void {
    this.activeAt = Date.now();
    this.activeTick = performance.now();
  }
}

export interface TermHostOptions {
  socket: string;
  stateFile: string;
  audit: Audit;
  env?: NodeJS.ProcessEnv;
  // What a terminal runs: the user's login shell with -l unless given.
  shell?: { file: string; args: string[] };
  idleHours?: number;
  // How long the host waits holding no terminal before it ends, how long a terminal whose shell ended stays listed, how
  // often both are looked at, and how long a closed shell gets before SIGKILL.
  emptyQuitMs?: number;
  endedKeepMs?: number;
  sweepMs?: number;
  killWaitMs?: number;
  version?: string;
  codeRoot?: string;
  // The name the broker gives the host's systemd scope, which ends in -<suffix>.scope.
  unit?: string;
}

// The terminal host: each terminal is a shell in a pseudo-terminal whose output also goes into a headless xterm, so a
// window that attaches gets the screen and recent rows, then the output as it comes. Terminals live on with no window:
// one left idleHours without a window, input or output is hung up, and the host ends a while after it holds none.
export class TermHost {
  readonly closed: Promise<void>;
  private o: TermHostOptions & Required<Pick<TermHostOptions, "emptyQuitMs" | "endedKeepMs" | "sweepMs" | "killWaitMs" | "codeRoot" | "unit">>;
  private shell: { file: string; args: string[] };
  private env: NodeJS.ProcessEnv;
  private terms = new Map<string, Term>();
  private conns = new Set<Conn>();
  private server?: net.Server;
  private idleMs: number;
  private emptyTimer?: NodeJS.Timeout;
  private sweeper?: NodeJS.Timeout;
  private listTimer?: NodeJS.Timeout;
  private stopping = false;
  private quitting?: Promise<void>;
  private done!: () => void;
  private readonly startedAt = Date.now();
  private scope?: string;
  private own?: { dev: number; ino: number };

  constructor(o: TermHostOptions) {
    this.o = { emptyQuitMs: 60_000, endedKeepMs: 3600_000, sweepMs: 60_000, killWaitMs: 3000, codeRoot: paths.codeRoot, unit: paths.termUnit, ...o };
    this.env = o.env ?? process.env;
    this.shell = o.shell ?? { file: loginShell(this.env), args: ["-l"] };
    this.idleMs = (o.idleHours ?? TERM_IDLE_HOURS) * 3600_000;
    this.closed = new Promise((resolve) => (this.done = resolve));
  }

  // Listens on the socket (0600, in a 0700 folder of this user's), unless another host answers on it, and writes the
  // state file. The socket is bound under a name of its own and renamed into place, where only a socket may be, as
  // closing a server unlinks the name it bound; the path and the state file are touched again only while the path
  // leads to this socket.
  async listen(): Promise<void> {
    const dir = path.dirname(this.o.socket);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    closeFolder(dir);
    if (!isPrivateDir(dir)) throw Error(`${dir} must be a folder owned by this user with mode 0700`);
    if (await answers(this.o.socket)) throw new HostRunning(`a terminal host already answers on ${this.o.socket}`);
    if (!socketOrNone(this.o.socket)) throw Error(`${this.o.socket} is there and is not a socket`);
    const bound = `${this.o.socket}.${randomBytes(4).toString("hex")}`;
    const server = net.createServer((sock) => this.connected(sock));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(bound, () => {
        server.off("error", reject);
        resolve();
      });
    });
    fs.chmodSync(bound, 0o600);
    const st = fs.statSync(bound);
    this.own = { dev: st.dev, ino: st.ino };
    fs.renameSync(bound, this.o.socket);
    this.server = server;
    this.scope = termScope(this.o.unit);
    if (this.holdsPath()) writeFileAtomic(this.o.stateFile, JSON.stringify(this.state(), null, 2) + "\n");
    this.sweeper = setInterval(() => this.sweep(), this.o.sweepMs);
    this.checkEmpty();
  }

  private holdsPath(): boolean {
    try {
      const st = fs.statSync(this.o.socket);
      return st.dev === this.own?.dev && st.ino === this.own.ino;
    } catch {
      return false;
    }
  }

  state(): TermHostState {
    return {
      pid: process.pid,
      proto: TERM_PROTO,
      caps: [...TERM_CAPS],
      codeRoot: this.o.codeRoot,
      ...(this.o.version ? { version: this.o.version } : {}),
      socket: this.o.socket,
      ...(this.scope ? { unit: this.scope } : {}),
      startedAt: this.startedAt,
    };
  }

  // Hangs up every terminal, waits for their shells a while, and ends.
  quit(by: string): Promise<void> {
    this.stopping = true;
    this.quitting ??= (async () => {
      clearInterval(this.sweeper);
      clearTimeout(this.emptyTimer);
      for (const t of [...this.terms.values()]) this.kill(t, by);
      const until = Date.now() + this.o.killWaitMs + 1000;
      while ([...this.terms.values()].some((t) => t.pty) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
      clearTimeout(this.listTimer);
      for (const c of this.conns) c.close();
      await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
      if (this.holdsPath()) fs.rmSync(this.o.socket, { force: true });
      if (readTermHostState(this.o.stateFile)?.pid === process.pid) fs.rmSync(this.o.stateFile, { force: true });
      this.done();
    })();
    return this.quitting;
  }

  private connected(sock: net.Socket): void {
    const conn: Conn = new Conn(
      sock,
      (m) => this.handle(conn, m),
      () => this.gone(conn),
    );
    this.conns.add(conn);
    conn.send({ t: "hello", proto: TERM_PROTO, caps: [...TERM_CAPS], pid: process.pid, ...(this.o.version ? { version: this.o.version } : {}), codeRoot: this.o.codeRoot, startedAt: this.startedAt });
  }

  private gone(conn: Conn): void {
    this.conns.delete(conn);
    for (const t of this.terms.values()) if (t.att?.conn === conn) this.detach(t);
  }

  private handle(conn: Conn, m: Record<string, unknown>): void {
    const rid = Number.isSafeInteger(m.rid) ? (m.rid as number) : undefined;
    const reply = (r: { error?: TermError; terminal?: TermInfo; terminals?: TermInfo[]; history?: TermHistory } = {}) => {
      if (rid !== undefined) conn.send({ t: "re", rid, ...r });
    };
    const term = typeof m.id === "string" ? this.terms.get(m.id) : undefined;
    const client = typeof m.client === "string" && CLIENT.test(m.client) ? m.client : undefined;
    const device = typeof m.device === "string" && m.device ? m.device.slice(0, 64) : undefined;
    const size = sizeOf(m);
    const mine = Boolean(term && client && term.att?.conn === conn && term.att.client === client);
    if (this.quitting && m.t !== "list") return reply({ error: "not_found" });
    switch (m.t) {
      case "list":
        return reply({ terminals: this.list() });
      case "create": {
        if (!size || typeof m.cwd !== "string" || !device || (m.name !== undefined && !nameOk(m.name))) return reply({ error: "invalid" });
        if (m.session !== undefined && (typeof m.session !== "string" || !TERM_SESSION.test(m.session))) return reply({ error: "invalid" });
        if (!isFolder(m.cwd)) return reply({ error: "bad_cwd" });
        if (!this.room(1)) return reply({ error: "too_many" });
        const made = this.create(m.cwd, size, device, m.name, m.session);
        return reply(typeof made === "string" ? { error: made } : { terminal: this.info(made) });
      }
      case "attach":
        if (!term) return reply({ error: "not_found" });
        if (!size || !client) return reply({ error: "invalid" });
        this.attach(term, conn, client, size);
        return reply({ terminal: this.info(term) });
      case "detach":
        if (term && mine) this.detach(term);
        return;
      case "input":
        if (term?.pty && typeof m.data === "string" && m.data.length <= TERM_INPUT_MAX) {
          term.pty.write(m.data);
          term.bytesIn += Buffer.byteLength(m.data);
          term.active();
        }
        return;
      case "resize":
        if (term && size) this.resize(term, size);
        return;
      case "ack":
        if (term?.att && mine && whole(m.chars, 1, Number.MAX_SAFE_INTEGER)) {
          term.att.unacked = Math.max(0, term.att.unacked - m.chars);
          this.flow(term);
        }
        return;
      case "kill":
        if (!term) return reply({ error: "not_found" });
        this.kill(term, "user", device);
        return reply({});
      case "rename":
        if (!term) return reply({ error: "not_found" });
        if (!nameOk(m.name)) return reply({ error: "invalid" });
        term.name = m.name || undefined;
        this.listChanged();
        return reply({ terminal: this.info(term) });
      case "restart": {
        if (!term) return reply({ error: "not_found" });
        if (!size || !device) return reply({ error: "invalid" });
        if (term.pty) return reply({ error: "running" });
        if (!this.room(0, term)) return reply({ error: "too_many" });
        // It starts in the folder the list names, the one the broker looked at before asking.
        const listed = this.where(term).cwd;
        const cwd = isFolder(listed) ? listed : os.homedir();
        term.head.resize(size.cols, size.rows);
        if (!this.start(term, size, cwd)) return reply({ error: "spawn_failed" });
        this.show(term, FRESH);
        this.o.audit.log("terminal_open", { device, id: term.id, cwd, shell: term.shell, restart: true });
        this.listChanged();
        return reply({ terminal: this.info(term) });
      }
      case "history": {
        if (!term) return reply({ error: "not_found" });
        if (!whole(m.lines, 1, TERM_SCROLLBACK + TERM_ROWS_MAX)) return reply({ error: "invalid" });
        const want = m.lines;
        term.head.write("", () => {
          const buf = term.head.buffer.normal;
          const lines = Math.min(want, buf.length);
          const start = buf.length - lines;
          const text = lines ? term.ser.serialize({ range: { start, end: buf.length - 1 }, excludeAltBuffer: true, excludeModes: true }) : "";
          reply({ history: { text, lines, more: start > 0 } });
        });
        return;
      }
      case "config":
        if (typeof m.idleHours === "number" && Number.isFinite(m.idleHours) && m.idleHours > 0) this.idleMs = m.idleHours * 3600_000;
        return;
      case "quit":
        reply({});
        void this.quit(typeof m.by === "string" ? m.by.slice(0, 32) : "broker");
        return;
    }
  }

  // Whether `more` terminals fit within TERM_MAX, ended ones counted, after removing as many ended ones as that takes:
  // first those no window shows, each time the one that ended longest ago.
  private room(more: number, keep?: Term): boolean {
    const ended = [...this.terms.values()].filter((t) => !t.pty && t !== keep).sort((a, b) => Number(Boolean(a.att)) - Number(Boolean(b.att)) || (a.exit?.at ?? 0) - (b.exit?.at ?? 0));
    while (this.terms.size + more > TERM_MAX) {
      const t = ended.shift();
      if (!t) return false;
      this.remove(t);
    }
    return true;
  }

  private create(cwd: string, size: Size, device: string, name?: string, session?: string): Term | TermError {
    const term = new Term(cwd, this.shell.file, size, () => this.listChanged(), session);
    term.name = name || undefined;
    if (!this.start(term, size, cwd)) {
      term.head.dispose();
      return "spawn_failed";
    }
    this.terms.set(term.id, term);
    this.o.audit.log("terminal_open", { device, id: term.id, cwd, shell: term.shell });
    this.listChanged();
    this.checkEmpty();
    return term;
  }

  private start(term: Term, size: Size, cwd: string): boolean {
    let p: IPty;
    try {
      p = spawnPty(this.shell.file, this.shell.args, { name: "xterm-256color", cols: size.cols, rows: size.rows, cwd, env: shellEnv(this.env, term.id), encoding: "utf8" });
    } catch (e) {
      console.error(stamped(`term-host: cannot start ${this.shell.file}: ${e instanceof Error ? e.message : String(e)}`));
      return false;
    }
    Object.assign(term, { pty: p, exit: undefined, paused: false, bytesIn: 0, bytesOut: 0, startedAt: Date.now(), cwd, oscCwd: undefined });
    term.active();
    p.onData((d) => this.output(term, p, d));
    p.onExit(({ exitCode, signal }) => this.ended(term, p, exitCode, signal));
    return true;
  }

  // A while after output, the shell's folder and the program in front are looked at again: a shell need not say when
  // they change.
  private output(term: Term, p: IPty, d: string): void {
    if (term.pty !== p) return;
    term.bytesOut += Buffer.byteLength(d);
    term.active();
    term.look ??= setTimeout(() => {
      term.look = undefined;
      if (term.pty && term.listed !== this.listedAs(this.where(term))) this.listChanged();
    }, LOOK_MS);
    this.show(term, d);
  }

  private show(term: Term, d: string): void {
    const out = term.counts.pass(d, term.head.rows, term.head.cols);
    if (!out) return;
    term.headPending += out.length;
    term.head.write(out, () => {
      term.headPending -= out.length;
      this.flow(term);
    });
    const a = term.att;
    if (a?.queue) a.queue.push(out);
    else if (a) this.send(term, a, out);
    this.flow(term);
  }

  private send(term: Term, a: Attachment, d: string): void {
    a.unacked += d.length;
    a.conn.send({ t: "data", id: term.id, client: a.client, data: d });
  }

  // The shell's output stops while the headless terminal or the window lags HIGH characters behind, until both are
  // below LOW again.
  private flow(term: Term): void {
    const p = term.pty;
    if (!p) return;
    const a = term.att;
    const behind = a ? a.unacked + (a.queue?.reduce((n, d) => n + d.length, 0) ?? 0) : 0;
    if (!term.paused && (term.headPending > TERM_HIGH_CHARS || behind > TERM_HIGH_CHARS)) {
      p.pause();
      term.paused = true;
    } else if (term.paused && term.headPending < TERM_LOW_CHARS && behind < TERM_LOW_CHARS) {
      p.resume();
      term.paused = false;
    }
  }

  // The window that attached last is the one the terminal shows in; the one before is told. The size is the window's,
  // and the screen goes to it once the headless terminal took in all output before the attach.
  private attach(term: Term, conn: Conn, client: string, size: Size): void {
    const before = term.att;
    if (before && (before.conn !== conn || before.client !== client)) before.conn.send({ t: "detached", id: term.id, client: before.client });
    const a: Attachment = { conn, client, unacked: 0, queue: [] };
    term.att = a;
    term.active();
    this.resize(term, size);
    term.head.write("", () => {
      if (term.att !== a) return;
      conn.send({ t: "replay", id: term.id, client, data: term.ser.serialize({ scrollback: TERM_REPLAY_LINES }) + leftOut(term.head), cols: term.head.cols, rows: term.head.rows });
      const held = a.queue ?? [];
      a.queue = undefined;
      for (const d of held) this.send(term, a, d);
      this.flow(term);
    });
    this.listChanged();
  }

  private detach(term: Term): void {
    term.att = undefined;
    term.active();
    this.flow(term);
    this.listChanged();
  }

  private resize(term: Term, size: Size): void {
    if (!term.pty || (term.head.cols === size.cols && term.head.rows === size.rows)) return;
    try {
      term.pty.resize(size.cols, size.rows);
    } catch {
      return;
    }
    term.head.resize(size.cols, size.rows);
    this.listChanged();
  }

  // Closing hangs up the shell, which hangs up its jobs; SIGKILL follows when it is still there after killWaitMs. A
  // terminal whose shell already ended just goes.
  private kill(term: Term, by: string, device?: string): void {
    const p = term.pty;
    if (!p) return this.remove(term);
    if (term.ending) return;
    term.ending = { by, ...(device ? { device } : {}) };
    try {
      p.kill("SIGHUP");
    } catch {}
    term.ending.timer = setTimeout(() => {
      try {
        process.kill(p.pid, "SIGKILL");
      } catch {}
    }, this.o.killWaitMs);
  }

  private ended(term: Term, p: IPty, code: number, signal?: number): void {
    if (term.pty !== p) return;
    term.pty = undefined;
    term.paused = false;
    clearTimeout(term.look);
    term.look = undefined;
    const ending = term.ending;
    term.ending = undefined;
    clearTimeout(ending?.timer);
    const sig = signal ? { signal } : {};
    term.exit = { code, ...sig, at: Date.now() };
    this.o.audit.log("terminal_close", {
      ...(ending?.device ? { device: ending.device } : {}),
      id: term.id,
      by: ending?.by ?? "exit",
      exit: code,
      ...sig,
      durationSec: Math.round((Date.now() - term.startedAt) / 1000),
      bytesIn: term.bytesIn,
      bytesOut: term.bytesOut,
    });
    for (const c of this.conns) c.send({ t: "exit", id: term.id, code, ...sig });
    if (ending) this.remove(term);
    else this.listChanged();
  }

  private remove(term: Term): void {
    if (!this.terms.delete(term.id)) return;
    clearTimeout(term.look);
    if (term.att) term.att.conn.send({ t: "detached", id: term.id, client: term.att.client });
    term.att = undefined;
    term.head.dispose();
    this.listChanged();
    this.checkEmpty();
  }

  // The shell's folder and the program in front now. Before the shell has written anything the child may still be
  // between the fork and the exec, in the host's own folder and program, so the folder it was started in stands.
  private where(term: Term): { cwd: string; program?: string } {
    if (term.pty && !term.bytesOut) return { cwd: term.cwd };
    const seen = term.pty ? procCwd(term.pty.pid) : undefined;
    if (seen) term.cwd = seen;
    let program: string | undefined;
    try {
      program = term.pty?.process || undefined;
    } catch {}
    return { cwd: seen ?? term.oscCwd ?? term.cwd, ...(program ? { program } : {}) };
  }

  private listedAs(w: { cwd: string; program?: string }): string {
    return `${w.cwd}\0${w.program ?? ""}`;
  }

  private info(term: Term): TermInfo {
    const w = this.where(term);
    return {
      id: term.id,
      ...(term.name ? { name: term.name } : {}),
      ...(term.title ? { title: term.title } : {}),
      cwd: w.cwd,
      startCwd: term.startCwd,
      ...(term.session ? { session: term.session } : {}),
      shell: term.shell,
      ...(w.program ? { program: w.program } : {}),
      cols: term.head.cols,
      rows: term.head.rows,
      createdAt: term.createdAt,
      activeAt: term.activeAt,
      attached: Boolean(term.att),
      ...(term.exit ? { exit: term.exit } : {}),
    };
  }

  private list(): TermInfo[] {
    return [...this.terms.values()].sort((a, b) => a.createdAt - b.createdAt).map((t) => this.info(t));
  }

  private listChanged(): void {
    if (this.listTimer || this.stopping) return;
    this.listTimer = setTimeout(() => {
      this.listTimer = undefined;
      const terminals = this.list();
      for (const info of terminals) {
        const t = this.terms.get(info.id);
        if (t) t.listed = this.listedAs(info);
      }
      for (const c of this.conns) c.send({ t: "list", terminals });
    }, LIST_DELAY_MS);
  }

  private sweep(): void {
    const tick = performance.now();
    for (const t of [...this.terms.values()]) {
      if (t.att || t.ending) continue;
      if (t.pty && tick - t.activeTick >= this.idleMs) this.kill(t, "idle");
      else if (!t.pty && t.exit && Date.now() - t.exit.at >= this.o.endedKeepMs) this.remove(t);
    }
  }

  private checkEmpty(): void {
    if (this.stopping) return;
    if (this.terms.size) {
      clearTimeout(this.emptyTimer);
      this.emptyTimer = undefined;
      return;
    }
    this.emptyTimer ??= setTimeout(() => {
      this.emptyTimer = undefined;
      if (!this.terms.size) void this.quit("empty");
    }, this.o.emptyQuitMs);
  }
}

// `ccrc term-host`: run by the broker when a window first opens a terminal, in a systemd scope of its own.
export async function runTermHost(): Promise<void> {
  watchProcessErrors(process, (line) => console.error(stamped(line)));
  const socket = termSocketPath();
  const host = new TermHost({ socket, stateFile: paths.termHostFile, audit: new Audit(), version: brokerVersion(), codeRoot: paths.codeRoot, unit: paths.termUnit });
  try {
    await host.listen();
  } catch (e) {
    if (!(e instanceof HostRunning)) throw e;
    console.log(stamped(`term-host: ${e.message}`));
    return;
  }
  const s = host.state();
  console.log(stamped(`term-host: pid ${s.pid} on ${socket}${s.unit ? ` in ${s.unit}` : ""}, ${s.version ?? "unknown version"}`));
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => void host.quit("signal"));
  process.on("SIGHUP", () => {});
  await host.closed;
  process.exit(0);
}
