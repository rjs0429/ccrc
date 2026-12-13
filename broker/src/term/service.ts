import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import type { WebSocket } from "ws";
import type { HealthInfo } from "../admin-protocol.ts";
import type { Audit } from "../audit.ts";
import type { Config } from "../config.ts";
import { LOCAL_DEVICE } from "../devices.ts";
import type { Leases } from "../lease.ts";
import { DEFAULT_STEP_UP_MINUTES, type Passkeys } from "../passkeys.ts";
import { HostUnavailable, type HostAnswer, type TermClient } from "./client.ts";
import {
  TERM_CAPS,
  TERM_CLOSE,
  TERM_COLS_MAX,
  TERM_ID,
  TERM_IDLE_HOURS,
  TERM_INPUT_MAX,
  TERM_MAX,
  TERM_NAME_MAX,
  TERM_ROWS_MAX,
  TERM_SCROLLBACK,
  type HostEvent,
  type HostRequest,
  type TermHostInfo,
  type TermInfo,
  type TermOverview,
  type TermServerMsg,
  type TermsView,
} from "./protocol.ts";

const PING_MS = 30_000;
const DENIED_LOG_MS = 60_000;
const ATTACH_LOG_MS = 600_000;
const SEEN_MAX = 256;
// Output a connection may leave unsent before it is closed with TERM_CLOSE.behind. Replays queued for compression count
// at their full size, so it sits above the replays of TERM_MAX terminals of the largest size with a colour pair in
// every cell.
const BUFFER_MAX = 128 * 1024 * 1024;

export interface TermWindow {
  id?: string;
  device: string;
}

export interface TermServiceDeps {
  client: TermClient;
  leases: Leases;
  passkeys?: Passkeys;
  audit: Audit;
  // The window in use: the page's name for itself and its device (Hub.activeWindow).
  window: () => TermWindow | undefined;
  config: () => Pick<Config, "allowedDevices" | "terminal" | "terminalDevices" | "terminalIdleHours">;
  // What the window in use is to hear of the terminals, each time that changes and when a window becomes the one in use.
  counted?: (o: TermOverview) => void;
  // The ccrc the broker runs, which a host of another version is told apart from.
  version?: () => string | undefined;
  bufferMax?: number;
}

// Why a request may not use terminals: the setting is off, the device is not one terminalDevices lets in, the request
// is not from the window in use, or a remote device's passkey confirmation is older than stepUpMinutes.
export type TermRefusal = "off" | "device" | "window" | "step_up";

const CLOSE_FOR: Record<TermRefusal, number> = { off: TERM_CLOSE.off, device: TERM_CLOSE.device, window: TERM_CLOSE.notWindow, step_up: TERM_CLOSE.stepUp };

interface Socket {
  client: string;
  device: string;
  token: string;
  window: string;
  attached: Set<string>;
  alive: boolean;
}

type Asked = Exclude<HostRequest, { t: "detach" | "input" | "resize" | "ack" | "config" }> extends infer R ? (R extends unknown ? Omit<R, "rid"> : never) : never;

const whole = (v: unknown, min: number, max: number): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;

export function termSize(m: Record<string, unknown>): { cols: number; rows: number } | undefined {
  return whole(m.cols, 2, TERM_COLS_MAX) && whole(m.rows, 1, TERM_ROWS_MAX) ? { cols: m.cols, rows: m.rows } : undefined;
}

export const termNameOk = (v: unknown): v is string => typeof v === "string" && v.length <= TERM_NAME_MAX && !/[\u0000-\u001f\u007f]/.test(v);

// npm installs node-pty's binary only for the platform it runs on, and none for a platform node-pty has no build for.
function ptyInstalled(): boolean {
  try {
    createRequire(import.meta.url).resolve(`@lydell/node-pty-${process.platform}-${process.arch}`);
    return true;
  } catch {
    return false;
  }
}

function send(ws: WebSocket, msg: TermServerMsg): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

// Whether `key` was not noted within `ms`, noting it now if so.
function once(seen: Map<string, number>, key: string, ms: number): boolean {
  const now = Date.now();
  if (now - (seen.get(key) ?? -Infinity) < ms) return false;
  if (seen.size >= SEEN_MAX) for (const [k, at] of seen) if (now - at >= ms) seen.delete(k);
  seen.set(key, now);
  return true;
}

// The broker's terminals: who may use them and the windows' /ws/term connections, whose frames go to the host and whose
// output comes back by the client name each connection gets. A window losing its place, its login or the setting only
// loses the connection; the terminals stay with the host.
export class TermService {
  private d: TermServiceDeps;
  private sockets = new Map<WebSocket, Socket>();
  private denied = new Map<string, number>();
  private attachLogged = new Map<string, number>();
  // The terminals as the host last listed them, and what the window in use last heard of them.
  private listed: TermInfo[] = [];
  private told?: string;
  private pinger: NodeJS.Timeout;

  constructor(d: TermServiceDeps) {
    this.d = d;
    d.client.on("event", (e: HostEvent) => this.hostEvent(e));
    d.client.on("up", () => {
      d.client.send({ t: "config", idleHours: this.idleHours() });
      if (d.client.compatible) void d.client.request({ t: "list" }).then((a) => this.setListed(a.terminals ?? []), () => undefined);
    });
    d.client.on("down", () => this.hostDown());
    d.leases.on("revoked", () => this.closeAll(TERM_CLOSE.login, "lease revoked"));
    this.pinger = setInterval(() => this.ping(), PING_MS);
    this.pinger.unref();
  }

  get client(): TermClient {
    return this.d.client;
  }

  enabled(): boolean {
    return this.d.config().terminal === true;
  }

  // This machine always may; another device while allowedDevices names it and terminalDevices is unset or names it too.
  allowed(device: string): boolean {
    const c = this.d.config();
    const named = (list: string[]) => list.some((n) => n.toLowerCase() === device);
    return device === LOCAL_DEVICE || (named(c.allowedDevices) && (!c.terminalDevices || named(c.terminalDevices)));
  }

  idleHours(): number {
    return this.d.config().terminalIdleHours ?? TERM_IDLE_HOURS;
  }

  stepUpDue(device: string): boolean {
    return this.d.passkeys ? this.d.passkeys.stepUpDue(this.d.leases.current(), device) : device !== LOCAL_DEVICE;
  }

  // The first reason a request of `device` from page `window` may not use terminals, recorded when there is one.
  refusal(device: string, window: unknown, stepUp: boolean, op: string): TermRefusal | undefined {
    const w = this.d.window();
    const inUse = Boolean(w?.id) && w!.id === window && w!.device === device;
    const why: TermRefusal | undefined = !this.enabled() ? "off" : !this.allowed(device) ? "device" : !inUse ? "window" : stepUp && this.stepUpDue(device) ? "step_up" : undefined;
    if (why) this.denied_(device, why, op);
    return why;
  }

  denied_(device: string, reason: TermRefusal, op: string): void {
    if (once(this.denied, `${device} ${reason} ${op}`, DENIED_LOG_MS)) this.d.audit.log("terminal_denied", { device, reason, op });
  }

  // Whether the host lists a terminal of this id.
  has(id: string): boolean {
    return this.listed.some((t) => t.id === id);
  }

  // The folder the host last listed a terminal in, where its shell starts again.
  cwdOf(id: string): string | undefined {
    return this.listed.find((t) => t.id === id)?.cwd;
  }

  private host(): TermHostInfo | undefined {
    const h = this.d.client.info();
    const version = this.d.version?.();
    return h?.version && version && h.version !== version ? { ...h, stale: true } : h;
  }

  async view(device: string): Promise<TermsView> {
    if (!this.enabled()) return { enabled: false };
    if (!this.allowed(device)) return { enabled: true, allowed: false };
    const c = this.d.client;
    const up = await c.ensure(false);
    const terminals = up && c.compatible ? ((await c.request({ t: "list" }).catch(() => undefined))?.terminals ?? []) : [];
    const host = this.host();
    return {
      enabled: true,
      allowed: true,
      stepUp: { due: this.stepUpDue(device), minutes: this.d.passkeys?.stepUpMinutes ?? DEFAULT_STEP_UP_MINUTES },
      max: TERM_MAX,
      idleHours: this.idleHours(),
      ...(host ? { host } : {}),
      terminals,
    };
  }

  async health(): Promise<NonNullable<HealthInfo["terminal"]>> {
    const pty = ptyInstalled();
    if (!this.enabled()) return { on: false, pty };
    const c = this.d.client;
    const up = await c.ensure(false);
    const host = this.host();
    const count = up && c.compatible ? (await c.request({ t: "list" }).catch(() => undefined))?.terminals?.length : undefined;
    return { on: true, pty, ...(host ? { host: { ...host, ...(count !== undefined ? { count } : {}) } } : {}) };
  }

  // A request to the host, started first when `start`. Throws HostUnavailable when no host answers or it speaks
  // another protocol.
  async ask(r: Asked, start: boolean): Promise<HostAnswer> {
    if (!(await this.d.client.ensure(start)) || !this.d.client.compatible) throw new HostUnavailable("no terminal host");
    return this.d.client.request(r);
  }

  // A window's /ws/term connection: kept while its login holds without a passkey confirmation due, terminals stay on
  // for its device and it stays the window in use. A remote device opens it only within stepUpMinutes of a passkey.
  open(ws: WebSocket, device: string, token: string | undefined, window: unknown): void {
    if (!token || !this.d.leases.validate(token)) return ws.close(TERM_CLOSE.login, "unauthorized");
    if (this.d.passkeys?.due(this.d.leases.current(), device)) return ws.close(TERM_CLOSE.passkey, "passkey required");
    const why = this.refusal(device, window, true, "connect");
    if (why) return ws.close(CLOSE_FOR[why], why);
    const s: Socket = { client: randomBytes(8).toString("hex"), device, token, window: window as string, attached: new Set(), alive: true };
    this.sockets.set(ws, s);
    ws.on("pong", () => (s.alive = true));
    ws.on("message", (data) => void this.message(ws, s, String(data)).catch(() => undefined));
    ws.on("close", () => this.closed(ws, s));
    void this.ready(ws);
  }

  // The window in use changed: connections of any other window close, and it hears of the terminals.
  windowChanged(): void {
    const w = this.d.window();
    if (!w) return;
    for (const [ws, s] of this.sockets) if (s.window !== w.id || s.device !== w.device) ws.close(TERM_CLOSE.windowTaken, "window taken");
    this.tell(true);
  }

  // Turning terminals off closes every connection and ends the host with its terminals.
  async configChanged(changed: string[]): Promise<void> {
    this.tell();
    if (!this.enabled()) {
      this.closeAll(TERM_CLOSE.off, "terminal off");
      if (changed.includes("terminal")) await this.d.client.quit("off");
      return;
    }
    for (const [ws, s] of this.sockets) if (!this.allowed(s.device)) ws.close(TERM_CLOSE.device, "device");
    if (changed.includes("terminalIdleHours")) this.d.client.send({ t: "config", idleHours: this.idleHours() });
  }

  // At start: a host left running while terminals were turned off ends; one left running otherwise is taken up again. A
  // host this broker's state folder does not record was started by another ccrc on the same socket and is left alone.
  async start(): Promise<void> {
    if (this.enabled()) await this.d.client.ensure(false);
    else if (this.d.client.recorded) await this.d.client.quit("off");
  }

  close(): void {
    clearInterval(this.pinger);
    this.closeAll(1001, "shutdown");
    this.d.client.close();
  }

  private async ready(ws: WebSocket): Promise<void> {
    const c = this.d.client;
    const up = (await c.ensure(false)) && c.compatible;
    const terminals = up ? ((await c.request({ t: "list" }).catch(() => undefined))?.terminals ?? []) : [];
    send(ws, { t: "ready", caps: up && c.hello ? c.hello.caps : [...TERM_CAPS], terminals });
  }

  // Whether the connection may go on; one that may not is closed with the code that says why. While no window is in
  // use (its /ws reconnecting), the connections stay.
  private still(ws: WebSocket, s: Socket, touch: boolean): boolean {
    const now = Date.now();
    const w = this.d.window();
    const code = !this.d.leases.validate(s.token, now, touch)
      ? TERM_CLOSE.login
      : this.d.passkeys?.due(this.d.leases.current(now), s.device)
        ? TERM_CLOSE.passkey
        : !this.enabled()
          ? TERM_CLOSE.off
          : !this.allowed(s.device)
            ? TERM_CLOSE.device
            : w && (w.id !== s.window || w.device !== s.device)
              ? TERM_CLOSE.windowTaken
              : undefined;
    if (code !== undefined) ws.close(code, "closed");
    return code === undefined;
  }

  private async message(ws: WebSocket, s: Socket, data: string): Promise<void> {
    let m: Record<string, unknown>;
    try {
      const v: unknown = JSON.parse(data);
      if (v === null || typeof v !== "object" || Array.isArray(v)) return;
      m = v as Record<string, unknown>;
    } catch {
      return;
    }
    if (!this.still(ws, s, m.t !== "ack" && m.t !== "ping")) return;
    const id = typeof m.id === "string" && TERM_ID.test(m.id) ? m.id : undefined;
    const c = this.d.client;
    switch (m.t) {
      case "ping":
        return send(ws, { t: "pong" });
      case "attach": {
        const size = termSize(m);
        if (!id || !size) return send(ws, { t: "error", ...(id ? { id } : {}), error: "invalid" });
        const a = await this.ask({ t: "attach", id, client: s.client, ...size, device: s.device }, false).catch(() => undefined);
        if (!a) return send(ws, { t: "error", id, error: "host_unavailable" });
        if (a.error) return send(ws, { t: "error", id, error: a.error });
        if (!this.sockets.has(ws)) return c.send({ t: "detach", id, client: s.client });
        s.attached.add(id);
        if (once(this.attachLogged, `${s.device} ${id}`, ATTACH_LOG_MS)) this.d.audit.log("terminal_attach", { device: s.device, id });
        return;
      }
      case "detach":
        if (id && s.attached.delete(id)) c.send({ t: "detach", id, client: s.client });
        return;
      case "input":
        if (!id || typeof m.data !== "string" || m.data.length > TERM_INPUT_MAX) return send(ws, { t: "error", ...(id ? { id } : {}), error: "invalid" });
        if (!s.attached.has(id)) return send(ws, { t: "error", id, error: "not_attached" });
        return c.send({ t: "input", id, data: m.data });
      case "resize": {
        const size = termSize(m);
        if (id && size && s.attached.has(id)) c.send({ t: "resize", id, ...size });
        return;
      }
      case "ack":
        if (id && s.attached.has(id) && whole(m.chars, 1, Number.MAX_SAFE_INTEGER)) c.send({ t: "ack", id, client: s.client, chars: m.chars });
        return;
      case "history": {
        const rid = whole(m.rid, 0, Number.MAX_SAFE_INTEGER) ? m.rid : undefined;
        if (rid === undefined || !id || !whole(m.lines, 1, TERM_SCROLLBACK + TERM_ROWS_MAX)) return send(ws, { t: "error", ...(id ? { id } : {}), ...(rid !== undefined ? { rid } : {}), error: "invalid" });
        if (!s.attached.has(id)) return send(ws, { t: "error", id, rid, error: "not_attached" });
        const a = await this.ask({ t: "history", id, lines: m.lines }, false).catch(() => undefined);
        if (!a) return send(ws, { t: "error", id, rid, error: "host_unavailable" });
        if (!a.history) return send(ws, { t: "error", id, rid, error: a.error ?? "invalid" });
        send(ws, { t: "history", rid, id, ...a.history });
        if (ws.bufferedAmount > (this.d.bufferMax ?? BUFFER_MAX)) {
          ws.close(TERM_CLOSE.behind, "behind");
          this.closed(ws, s);
        }
        return;
      }
    }
  }

  private closed(ws: WebSocket, s: Socket): void {
    this.sockets.delete(ws);
    for (const id of s.attached) this.d.client.send({ t: "detach", id, client: s.client });
    s.attached.clear();
  }

  private bySocketClient(client: string): [WebSocket, Socket] | undefined {
    for (const entry of this.sockets) if (entry[1].client === client) return entry;
    return undefined;
  }

  private hostEvent(e: HostEvent): void {
    switch (e.t) {
      case "list":
        for (const ws of this.sockets.keys()) send(ws, { t: "list", terminals: e.terminals });
        this.setListed(e.terminals);
        return;
      case "replay":
      case "data":
      case "detached": {
        const found = this.bySocketClient(e.client);
        if (!found) {
          if (e.t !== "detached") this.d.client.send({ t: "detach", id: e.id, client: e.client });
          return;
        }
        const [ws, s] = found;
        if (e.t === "detached") {
          s.attached.delete(e.id);
          return send(ws, { t: "detached", id: e.id });
        }
        if (e.t === "replay") send(ws, { t: "replay", id: e.id, data: e.data, cols: e.cols, rows: e.rows });
        else send(ws, { t: "data", id: e.id, data: e.data });
        if (ws.bufferedAmount > (this.d.bufferMax ?? BUFFER_MAX)) {
          ws.close(TERM_CLOSE.behind, "behind");
          this.closed(ws, s);
        }
        return;
      }
      case "exit":
        for (const ws of this.sockets.keys()) send(ws, { t: "exit", id: e.id, code: e.code, ...(e.signal ? { signal: e.signal } : {}) });
        return;
    }
  }

  private hostDown(): void {
    for (const [ws, s] of this.sockets) {
      s.attached.clear();
      send(ws, { t: "host_down" });
    }
    this.setListed([]);
  }

  private setListed(terminals: TermInfo[]): void {
    this.listed = terminals;
    this.tell();
  }

  // What the window in use is told: where each terminal was opened only while terminals are on for its device.
  private overview(device: string): TermOverview {
    const on = this.enabled();
    const allowed = on && this.allowed(device);
    if (!allowed) return { count: 0, running: 0, on, allowed };
    const terminals = this.listed.map((t) => ({ startCwd: t.startCwd, ...(t.session ? { session: t.session } : {}), running: !t.exit }));
    return { count: terminals.length, running: terminals.filter((t) => t.running).length, on, allowed, terminals };
  }

  // Tells the window in use of the terminals when that differs from what it heard last, or `again` as it becomes the one.
  private tell(again = false): void {
    const w = this.d.window();
    if (!w) return;
    const o = this.overview(w.device);
    const key = JSON.stringify(o);
    if (!again && key === this.told) return;
    this.told = key;
    this.d.counted?.(o);
  }

  private closeAll(code: number, reason: string): void {
    for (const ws of [...this.sockets.keys()]) ws.close(code, reason);
  }

  private ping(): void {
    for (const [ws, s] of this.sockets) {
      if (!s.alive) {
        ws.terminate();
        continue;
      }
      if (!this.still(ws, s, false)) continue;
      s.alive = false;
      ws.ping();
    }
  }
}
