import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { LineSplitter, parseLine } from "../link/lines.ts";
import { isPrivateDir } from "../link/protocol.ts";
import { paths, termSocketPath } from "../paths.ts";
import { hostEnv } from "./env.ts";
import { TERM_PROTO, type HostEvent, type HostRequest, type TermHostInfo } from "./protocol.ts";
import { HOST_ARG, readTermHostState } from "./state.ts";

const HELLO_WAIT_MS = 3000;
const START_WAIT_MS = 10_000;
const REQUEST_MS = 10_000;
const LOG_MAX = 1024 * 1024;

export type Hello = Extract<HostEvent, { t: "hello" }>;
export type HostAnswer = Extract<HostEvent, { t: "re" }>;
type Told = Extract<HostRequest, { t: "detach" | "input" | "resize" | "ack" | "config" }>;
type Asked = Exclude<HostRequest, Told> extends infer R ? (R extends unknown ? Omit<R, "rid"> : never) : never;

export class HostUnavailable extends Error {}

export interface TermClientOptions {
  socket?: string;
  stateFile?: string;
  logFile?: string;
  unit?: string;
  // systemd: in a scope of its own (`systemd-run --user --scope`), as a plain child when that fails; direct: as a plain
  // child; none: never started here.
  launch?: "systemd" | "direct" | "none";
  node?: string;
  entry?: string;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
}

// The broker's side of the terminal host: one connection, made when first needed. The host is started when a terminal
// is to be opened and none answers. Emits "up" once a host greets, "event" (HostEvent, answers aside) and "down" when
// the connection ends.
export class TermClient extends EventEmitter {
  hello?: Hello;
  private o: Required<Omit<TermClientOptions, "log">> & Pick<TermClientOptions, "log">;
  private sock?: net.Socket;
  private connecting?: Promise<boolean>;
  private starting?: Promise<void>;
  private rid = 0;
  private waiting = new Map<number, { resolve: (a: HostAnswer) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

  constructor(o: TermClientOptions = {}) {
    super();
    this.o = {
      socket: termSocketPath(),
      stateFile: paths.termHostFile,
      logFile: paths.termHostLog,
      unit: paths.termUnit,
      launch: "systemd",
      node: process.execPath,
      entry: path.join(paths.codeRoot, "broker", "src", "term", "main.ts"),
      env: process.env,
      ...o,
    };
  }

  get up(): boolean {
    return Boolean(this.sock && this.hello);
  }

  // Whether the host speaks this broker's protocol; one that does not only takes quit.
  get compatible(): boolean {
    return this.hello?.proto === TERM_PROTO;
  }

  info(): TermHostInfo | undefined {
    const h = this.hello;
    if (!h) return undefined;
    const s = readTermHostState(this.o.stateFile);
    return { pid: h.pid, ...(h.version ? { version: h.version } : {}), proto: h.proto, scope: Boolean(s?.pid === h.pid && s.unit) };
  }

  // Connects to the host, starting one first when `start` and none answers.
  async ensure(start: boolean): Promise<boolean> {
    if (this.up) return true;
    if (await this.connect()) return true;
    if (!start || this.o.launch === "none") return false;
    this.starting ??= this.launch().finally(() => (this.starting = undefined));
    await this.starting;
    return this.up;
  }

  request(r: Asked, ms = REQUEST_MS): Promise<HostAnswer> {
    const sock = this.sock;
    if (!sock || !this.hello || (!this.compatible && r.t !== "quit")) return Promise.reject(new HostUnavailable("the terminal host is not reachable"));
    const rid = ++this.rid;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(rid);
        reject(new HostUnavailable("the terminal host did not answer"));
      }, ms);
      this.waiting.set(rid, { resolve, reject, timer });
      sock.write(JSON.stringify({ ...r, rid }) + "\n");
    });
  }

  send(r: Told): void {
    if (this.sock && this.compatible) this.sock.write(JSON.stringify(r) + "\n");
  }

  // Asks the host to hang up every terminal and end, and waits until it has.
  async quit(by: string): Promise<void> {
    if (!(await this.ensure(false))) return;
    const gone = new Promise<void>((resolve) => this.once("down", resolve));
    await this.request({ t: "quit", by }).catch(() => undefined);
    await Promise.race([gone, new Promise((r) => setTimeout(r, START_WAIT_MS))]);
  }

  close(): void {
    this.sock?.destroy();
  }

  private connect(): Promise<boolean> {
    this.connecting ??= this.connectOnce().finally(() => (this.connecting = undefined));
    return this.connecting;
  }

  // Only a socket in a folder of this user's alone is taken for the host.
  private connectOnce(): Promise<boolean> {
    if (!isPrivateDir(path.dirname(this.o.socket))) return Promise.resolve(false);
    return new Promise((resolve) => {
      const sock = net.createConnection(this.o.socket);
      let greeted = false;
      const timer = setTimeout(() => sock.destroy(), HELLO_WAIT_MS);
      const split = new LineSplitter((line) => {
        const m = parseLine(line);
        if (!m) return;
        if (greeted) return this.onLine(m);
        if (m.t !== "hello" || !Number.isSafeInteger(m.proto) || !Number.isSafeInteger(m.pid)) return void sock.destroy();
        greeted = true;
        clearTimeout(timer);
        this.sock = sock;
        this.hello = m as unknown as Hello;
        resolve(true);
        this.emit("up", this.hello);
      });
      sock.on("data", (chunk: Buffer) => split.push(chunk));
      sock.on("error", () => {});
      sock.on("close", () => {
        clearTimeout(timer);
        resolve(false);
        if (this.sock !== sock) return;
        this.sock = undefined;
        this.hello = undefined;
        for (const w of this.waiting.values()) {
          clearTimeout(w.timer);
          w.reject(new HostUnavailable("the terminal host went away"));
        }
        this.waiting.clear();
        this.emit("down");
      });
    });
  }

  private onLine(m: Record<string, unknown>): void {
    if (m.t !== "re") return void this.emit("event", m as unknown as HostEvent);
    const w = typeof m.rid === "number" ? this.waiting.get(m.rid) : undefined;
    if (!w) return;
    this.waiting.delete(m.rid as number);
    clearTimeout(w.timer);
    w.resolve(m as unknown as HostAnswer);
  }

  // The host runs as `<node> <entry> term-host`, in a systemd scope named <unit>-<suffix> so that restarting the
  // broker's service leaves it; its output goes to term-host.log.
  private async launch(): Promise<void> {
    const log = this.openLog();
    const env = { ...hostEnv(this.o.env), CCRC_TERM_SOCKET: this.o.socket, CCRC_TERM_UNIT: this.o.unit };
    const argv = [this.o.entry, HOST_ARG];
    const start = (cmd: string, args: string[]): { child: ChildProcess; failed: Promise<boolean> } => {
      const child = spawn(cmd, args, { detached: true, stdio: ["ignore", log, log], env, cwd: os.homedir() });
      const failed = new Promise<boolean>((resolve) => {
        child.once("error", () => resolve(true));
        child.once("exit", (code) => resolve(code !== 0));
      });
      child.unref();
      return { child, failed };
    };
    try {
      if (this.o.launch === "systemd") {
        const unit = `${this.o.unit}-${randomBytes(3).toString("hex")}`;
        const run = start("systemd-run", ["--user", "--scope", "--collect", "--quiet", `--unit=${unit}`, "--", this.o.node, ...argv]);
        if (await this.waitUp(run.failed)) return;
        this.o.log?.(`ccrc: systemd-run did not start the terminal host (${this.o.logFile}); it runs in the broker's own group now and stops with it`);
      }
      await this.waitUp(start(this.o.node, argv).failed);
    } finally {
      fs.closeSync(log);
    }
  }

  // Whether a host answers within START_WAIT_MS, looking until the process that should become it fails.
  private async waitUp(failed: Promise<boolean>): Promise<boolean> {
    let gaveUp = false;
    void failed.then((f) => (gaveUp ||= f));
    const until = Date.now() + START_WAIT_MS;
    while (Date.now() < until) {
      if (await this.connect()) return true;
      if (gaveUp) return false;
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  }

  private openLog(): number {
    fs.mkdirSync(path.dirname(this.o.logFile), { recursive: true, mode: 0o700 });
    try {
      if (fs.statSync(this.o.logFile).size > LOG_MAX) fs.renameSync(this.o.logFile, `${this.o.logFile}.1`);
    } catch {}
    return fs.openSync(this.o.logFile, "a", 0o600);
  }
}
