import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { afterEach, test } from "node:test";
import WebSocket from "ws";
import { Audit } from "../src/audit.ts";
import { setCredentials } from "../src/auth.ts";
import type { Config } from "../src/config.ts";
import { applyConfig } from "../src/config-watch.ts";
import { DeviceGate } from "../src/devices.ts";
import { Doctor } from "../src/doctor.ts";
import type { Hub } from "../src/hub.ts";
import { Leases } from "../src/lease.ts";
import type { Passkeys } from "../src/passkeys.ts";
import { Push } from "../src/push/index.ts";
import { buildServer } from "../src/server.ts";
import type { SessionManager } from "../src/sessions/manager.ts";
import { TermClient } from "../src/term/client.ts";
import { TermHost } from "../src/term/host.ts";
import { TERM_CLOSE, type TermInfo, type TermOverview, type TermServerMsg, type TermsView } from "../src/term/protocol.ts";
import { TermService, type TermWindow } from "../src/term/service.ts";
import { Uploads } from "../src/uploads.ts";
import { tempDir, tempStore } from "./helpers.ts";

const HOST = "laptop.example.ts.net";
const ORIGIN = `https://${HOST}`;
const PHONE = { origin: ORIGIN, "x-forwarded-host": HOST, "x-forwarded-for": "100.64.0.2" };
const TABLET = { origin: ORIGIN, "x-forwarded-host": HOST, "x-forwarded-for": "100.64.0.3" };
const PASSWORD = "correct horse battery";
const W1 = "page-aaaa1111";
const W2 = "page-bbbb2222";

const BUFFER_MAX = 4 * 1024 * 1024;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(what: () => boolean, label: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw Error(`timed out waiting for ${label}`);
    await sleep(20);
  }
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
});

// A broker of terminals as `ccrc serve` makes it, its host in this process, a phone and a tablet in its tailnet. The
// window in use and whether a passkey confirmation is due are set by the test.
async function setup(o: Partial<Pick<Config, "terminal" | "terminalDevices" | "allowedDevices">> = {}) {
  const dir = tempDir("ccrc-t-");
  const home = path.join(dir, "h");
  fs.mkdirSync(home);
  const socket = path.join(dir, "run", "term.sock");
  const stateFile = path.join(dir, "term-host.json");
  const auditFile = path.join(dir, "audit.jsonl");
  const audit = new Audit(auditFile);
  const host = new TermHost({ socket, stateFile, audit, version: "0.9.1", env: { PATH: process.env.PATH, HOME: home, PS1: "$ " }, shell: { file: "/bin/bash", args: ["--noprofile", "--norc"] } });
  await host.listen();
  const config = { allowedDevices: ["phone", "tablet"], terminal: true, ...o } as Pick<Config, "allowedDevices" | "terminal" | "terminalDevices" | "terminalIdleHours">;
  const store = tempStore();
  const leases = new Leases(store, 60);
  const window: { current?: TermWindow } = { current: { id: W1, device: "phone" } };
  const stepUp = { due: false };
  const passkeys = { stepUpDue: (_lease: unknown, device: string) => device !== "local" && stepUp.due, due: () => false, stepUpMinutes: 15 } as unknown as Passkeys;
  const client = new TermClient({ socket, stateFile, launch: "none" });
  const heard: TermOverview[] = [];
  const version = { current: undefined as string | undefined };
  const terminals = new TermService({ client, leases, passkeys, audit, window: () => window.current, config: () => config, counted: (o) => heard.push(o), version: () => version.current, bufferMax: BUFFER_MAX });
  const status = async () => ({
    Peer: {
      a: { DNSName: "phone.example.ts.net.", TailscaleIPs: ["100.64.0.2"] },
      b: { DNSName: "tablet.example.ts.net.", TailscaleIPs: ["100.64.0.3"] },
      c: { DNSName: "local.example.ts.net.", TailscaleIPs: ["100.64.0.9"] },
    },
  });
  const app = await buildServer({
    store,
    leases,
    gate: new DeviceGate(config.allowedDevices, true, status),
    audit,
    manager: { list: async () => [] } as unknown as SessionManager,
    hub: { attach() {} } as unknown as Hub,
    uploads: new Uploads(tempDir()),
    push: new Push(tempDir()),
    doctor: new Doctor(),
    webDir: tempDir(),
    logLevel: "silent",
    terminals,
  });
  await setCredentials(store, "owner", PASSWORD);
  cleanups.push(async () => {
    terminals.close();
    await app.close();
    await host.quit("test");
  });
  const login = async (headers: Record<string, string>) => {
    const res = await app.inject({ method: "POST", url: "/api/login", headers, payload: { id: "owner", password: PASSWORD, takeover: true } });
    assert.equal(res.statusCode, 200);
    return { ...headers, cookie: String(res.headers["set-cookie"] ?? "").split(";")[0] };
  };
  const post = async (headers: Record<string, string>, url: string, payload: Record<string, unknown> = {}) => {
    const res = await app.inject({ method: "POST", url, headers, payload });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  };
  const audits = () =>
    fs
      .readFileSync(auditFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  return { app, host, client, terminals, config, leases, window, stepUp, login, post, audits, auditFile, stateFile, heard, version };
}

const SIZE = { cols: 80, rows: 24 };

test("terminals are off until this machine turns them on, and no phone API turns them on", async () => {
  const t = await setup({ terminal: undefined });
  const ph = await t.login(PHONE);
  assert.deepEqual((await t.app.inject({ method: "GET", url: "/api/terminals", headers: ph })).json(), { enabled: false });
  assert.deepEqual(await t.post(ph, "/api/terminals", { w: W1, ...SIZE }), { status: 403, body: { error: "terminal_off" } });
  assert.deepEqual(await t.post(ph, "/api/terminals/ready", { w: W1 }), { status: 403, body: { error: "terminal_off" } });
  for (const url of ["/api/options/terminal", "/api/terminals/on", "/api/config"]) assert.equal((await t.post(ph, url, { on: true })).status, 404, url);
  assert.equal(t.config.terminal, undefined);
  assert.equal(await t.client.ensure(false), true);
  assert.equal((await t.client.request({ t: "list" })).terminals?.length, 0, "nothing was opened");
});

test("with terminals off, a broker that starts ends the host its state folder records and leaves another ccrc's", async () => {
  const t = await setup({ terminal: false });
  const record = fs.readFileSync(t.stateFile);
  fs.rmSync(t.stateFile);
  await t.terminals.start();
  assert.equal(await t.client.ensure(false), true, "a host on the socket that this broker did not start runs on");
  fs.writeFileSync(t.stateFile, record);
  await t.terminals.start();
  assert.equal(await t.client.ensure(false), false, "the host this broker started ended");
});

test("a remote device opens a terminal or starts its shell again only within stepUpMinutes of a passkey; this machine never needs one", async () => {
  const t = await setup();
  const ph = await t.login(PHONE);
  t.stepUp.due = true;
  assert.deepEqual(await t.post(ph, "/api/terminals", { w: W1, ...SIZE }), { status: 403, body: { error: "step_up_required", minutes: 15 } });
  assert.deepEqual(await t.post(ph, "/api/terminals/ready", { w: W1 }), { status: 403, body: { error: "step_up_required", minutes: 15 } });
  const view = (await t.app.inject({ method: "GET", url: "/api/terminals", headers: ph })).json();
  assert.deepEqual([view.enabled, view.allowed, view.stepUp, view.max, view.terminals], [true, true, { due: true, minutes: 15 }, 8, []]);
  t.stepUp.due = false;
  const made = await t.post(ph, "/api/terminals", { w: W1, ...SIZE, name: "build" });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const id = (made.body.terminal as { id: string }).id;
  t.stepUp.due = true;
  assert.equal((await t.post(ph, `/api/terminals/${id}/rename`, { w: W1, name: "tests" })).status, 200, "renaming needs none");
  assert.equal((await t.post(ph, `/api/terminals/${id}/restart`, { w: W1, ...SIZE })).status, 403);
  assert.equal((await t.post(ph, `/api/terminals/${id}/close`, { w: W1 })).status, 200, "closing needs none");
  assert.equal((await t.post(ph, "/api/terminals/0123456789ab/close", { w: W1 })).status, 404);
  t.window.current = { id: W2, device: "local" };
  const local = await t.login({ origin: "http://localhost:80" });
  assert.equal((await t.post(local, "/api/terminals", { w: W2, ...SIZE })).status, 200, "this machine with a passkey due");
  assert.deepEqual(
    t.audits()
      .filter((a) => a.event === "terminal_open")
      .map((a) => a.device),
    ["phone", "local"],
  );
});

test("only the window in use changes terminals, on a device terminalDevices lets in, and a refusal is logged once a minute", async () => {
  const t = await setup({ terminalDevices: ["phone"] });
  const ph = await t.login(PHONE);
  assert.deepEqual(await t.post(ph, "/api/terminals", SIZE), { status: 409, body: { error: "not_window" } });
  assert.deepEqual(await t.post(ph, "/api/terminals", { w: W2, ...SIZE }), { status: 409, body: { error: "not_window" } });
  const tab = await t.login(TABLET);
  t.window.current = { id: W1, device: "tablet" };
  assert.deepEqual(await t.post(tab, "/api/terminals", { w: W1, ...SIZE }), { status: 403, body: { error: "terminal_device" } });
  assert.deepEqual((await t.app.inject({ method: "GET", url: "/api/terminals", headers: tab })).json(), { enabled: true, allowed: false });
  t.config.terminalDevices = undefined;
  assert.equal((await t.post(tab, "/api/terminals", { w: W1, ...SIZE })).status, 200, "unset: every allowed device");
  t.config.allowedDevices = ["phone"];
  assert.deepEqual(await t.post(tab, "/api/terminals", { w: W1, ...SIZE }), { status: 403, body: { error: "terminal_device" } });
  assert.deepEqual(
    t.audits()
      .filter((a) => a.event === "terminal_denied")
      .map((a) => [a.device, a.reason, a.op]),
    [
      ["phone", "window", "create"],
      ["tablet", "device", "create"],
    ],
  );
});

interface Conn {
  ws: WebSocket;
  frames: TermServerMsg[];
  text: string;
  closed?: number;
}

async function connect(port: number, headers: Record<string, string>, w: string): Promise<Conn> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/term?w=${w}`, { headers });
  const c: Conn = { ws, frames: [], text: "" };
  ws.on("message", (data) => {
    const m = JSON.parse(String(data)) as TermServerMsg;
    c.frames.push(m);
    if (m.t === "replay" || m.t === "data") {
      c.text += m.data;
      if (m.t === "data") ws.send(JSON.stringify({ t: "ack", id: m.id, chars: m.data.length }));
    }
  });
  ws.on("close", (code) => (c.closed = code));
  ws.on("error", () => {});
  await new Promise<void>((resolve) => {
    ws.once("open", () => resolve());
    ws.once("close", () => resolve());
    ws.once("unexpected-response", (_req, res) => {
      c.closed = res.statusCode;
      resolve();
    });
  });
  return c;
}

const sendTo = (c: Conn, m: Record<string, unknown>) => c.ws.send(JSON.stringify(m));

// The code a connection is closed with, or the HTTP status its upgrade is refused with.
async function refusedWith(port: number, headers: Record<string, string>, w: string): Promise<number> {
  const c = await connect(port, headers, w);
  await until(() => c.closed !== undefined, "the refusal");
  return c.closed!;
}

test("/ws/term: only for the window in use with a recent passkey; losing the window or the login closes the connection, not the terminal", async () => {
  const t = await setup();
  await t.app.listen({ host: "127.0.0.1", port: 0 });
  const port = (t.app.server.address() as { port: number }).port;
  const ph = await t.login(PHONE);
  const made = await t.post(ph, "/api/terminals", { w: W1, ...SIZE });
  const id = (made.body.terminal as { id: string }).id;

  assert.equal(await refusedWith(port, { ...ph, origin: "https://evil.example" }, W1), 403, "another site");
  const { cookie: _, ...noLogin } = ph;
  assert.equal(await refusedWith(port, noLogin, W1), TERM_CLOSE.login);
  assert.equal(await refusedWith(port, ph, W2), TERM_CLOSE.notWindow);
  t.stepUp.due = true;
  assert.equal(await refusedWith(port, ph, W1), TERM_CLOSE.stepUp);
  t.stepUp.due = false;
  t.config.terminalDevices = ["tablet"];
  assert.equal(await refusedWith(port, ph, W1), TERM_CLOSE.device);
  t.config.terminalDevices = undefined;
  t.config.terminal = false;
  assert.equal(await refusedWith(port, ph, W1), TERM_CLOSE.off);
  t.config.terminal = true;

  const a = await connect(port, ph, W1);
  assert.equal(a.closed, undefined);
  await until(() => a.frames.some((f) => f.t === "ready"), "ready");
  sendTo(a, { t: "attach", id, ...SIZE });
  await until(() => a.frames.some((f) => f.t === "replay"), "the replay");
  sendTo(a, { t: "input", id, data: "echo HELLO-$((40+2))\r" });
  await until(() => a.text.includes("HELLO-42"), "the output");
  sendTo(a, { t: "input", id: "0123456789ab", data: "x" });
  await until(() => a.frames.some((f) => f.t === "error" && f.error === "not_attached"), "a terminal not attached");

  t.window.current = { id: W2, device: "phone" };
  t.terminals.windowChanged();
  await until(() => a.closed !== undefined, "the window taken");
  assert.equal(a.closed, TERM_CLOSE.windowTaken);
  const b = await connect(port, ph, W2);
  await until(() => b.frames.some((f) => f.t === "ready"), "ready again");
  assert.deepEqual(
    (b.frames.find((f) => f.t === "ready") as { terminals: { id: string }[] }).terminals.map((x) => x.id),
    [id],
    "the terminal lives on",
  );
  sendTo(b, { t: "attach", id, ...SIZE });
  await until(() => b.text.includes("HELLO-42"), "the screen as it was");
  for (let i = 0; i < 30; i++) sendTo(b, { t: "attach", id, ...SIZE });
  sendTo(b, { t: "history", rid: 7, id, lines: 10 });
  await until(() => b.frames.some((f) => f.t === "history" && f.rid === 7), "the attaches answered before the history");

  t.leases.revoke("logout");
  await until(() => b.closed !== undefined, "the login ended");
  assert.equal(b.closed, TERM_CLOSE.login);
  assert.equal((await t.client.request({ t: "list" })).terminals?.length, 1, "the terminal still lives");
  assert.deepEqual(
    t.audits()
      .filter((x) => x.event === "terminal_attach")
      .map((x) => [x.device, x.id]),
    [["phone", id]],
    "once for a device and terminal in ten minutes, whatever the connections and attaches",
  );
  assert.ok(!fs.readFileSync(t.auditFile, "utf8").includes("HELLO"), "no terminal content in the audit log");
});

test("a window that leaves its output unread while it acknowledges it is closed with 1013 once the broker holds more than its limit", async () => {
  const t = await setup();
  await t.app.listen({ host: "127.0.0.1", port: 0 });
  const port = (t.app.server.address() as { port: number }).port;
  const ph = await t.login(PHONE);
  const id = ((await t.post(ph, "/api/terminals", { w: W1, ...SIZE })).body.terminal as TermInfo).id;
  const a = await connect(port, ph, W1);
  await until(() => a.frames.some((f) => f.t === "ready"), "ready");
  sendTo(a, { t: "attach", id, ...SIZE });
  await until(() => a.frames.some((f) => f.t === "replay"), "the replay");
  const sockets = (t.terminals as unknown as { sockets: Map<{ bufferedAmount: number }, unknown> }).sockets;
  const raw = (a.ws as unknown as { _socket: { pause(): void; resume(): void } })._socket;
  raw.pause();
  sendTo(a, { t: "input", id, data: "base64 /dev/urandom\r" });
  let most = 0;
  const watch = setInterval(() => {
    for (const ws of sockets.keys()) most = Math.max(most, ws.bufferedAmount);
    sendTo(a, { t: "ack", id, chars: 1e12 });
  }, 10);
  try {
    await until(() => sockets.size === 0, "the connection let go", 20_000);
  } finally {
    clearInterval(watch);
  }
  t.client.send({ t: "input", id, data: "\x03" });
  raw.resume();
  await until(() => a.closed !== undefined, "the close read", 20_000);
  assert.equal(a.closed, TERM_CLOSE.behind);
  assert.ok(most > BUFFER_MAX / 2 && most < BUFFER_MAX + 1024 * 1024, `${most} bytes held`);
  assert.equal((await t.client.request({ t: "list" })).terminals?.[0].attached, false, "the host sends it nothing more");
});

// A window's /ws/term that never reads: all the broker sends it stays in its buffer.
class Unread extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  frames: TermServerMsg[] = [];
  closedWith?: number;
  send(data: string): void {
    this.bufferedAmount += Buffer.byteLength(data);
    this.frames.push(JSON.parse(data) as TermServerMsg);
  }
  close(code: number): void {
    this.closedWith ??= code;
    this.readyState = 2;
  }
  ping(): void {}
  terminate(): void {}
}

test("a window that leaves its replays unread while it attaches again and again is closed with 1013 once the broker holds more than its limit", async () => {
  const t = await setup();
  const ph = await t.login(PHONE);
  const big = { cols: 500, rows: 300 };
  const id = ((await t.post(ph, "/api/terminals", { w: W1, ...big })).body.terminal as TermInfo).id;
  t.client.send({ t: "input", id, data: "head -c 1200000 /dev/urandom | base64 -w 499; echo FILLED-$((2+2))\r" });
  const tail = async () => (await t.client.request({ t: "history", id, lines: 3 })).history?.text ?? "";
  for (let end = Date.now() + 20_000; !(await tail()).includes("FILLED-4"); await sleep(100)) if (Date.now() > end) throw Error("timed out filling the screen");
  const w = new Unread();
  t.terminals.open(w as unknown as WebSocket, "phone", ph.cookie.slice(ph.cookie.indexOf("=") + 1), W1);
  await until(() => w.frames.some((f) => f.t === "ready"), "ready");
  const replays = () => w.frames.filter((f) => f.t === "replay").length;
  for (let i = 0; i < 40 && w.closedWith === undefined; i++) {
    const before = replays();
    w.emit("message", JSON.stringify({ t: "attach", id, ...big }));
    await until(() => replays() > before || w.closedWith !== undefined, "the replay");
  }
  const one = (w.frames.find((f) => f.t === "replay") as { data: string }).data.length;
  assert.ok(one > 100_000, `${one} characters in a replay`);
  assert.equal(w.closedWith, TERM_CLOSE.behind, `${replays()} replays, ${w.bufferedAmount} bytes held`);
  assert.ok(w.bufferedAmount > BUFFER_MAX && w.bufferedAmount < BUFFER_MAX + 2 * one, `${w.bufferedAmount} bytes held`);
  let attached = true;
  for (let end = Date.now() + 5000; attached && Date.now() < end; await sleep(50)) attached = Boolean((await t.client.request({ t: "list" })).terminals?.[0].attached);
  assert.equal(attached, false, "the host sends it nothing more");
});

test("a window that leaves the past lines it asks for unread while it asks again and again is closed with 1013 once the broker holds more than its limit", async () => {
  const t = await setup();
  const ph = await t.login(PHONE);
  const big = { cols: 500, rows: 300 };
  const id = ((await t.post(ph, "/api/terminals", { w: W1, ...big })).body.terminal as TermInfo).id;
  t.client.send({ t: "input", id, data: "head -c 1200000 /dev/urandom | base64 -w 499; echo FILLED-$((2+2))\r" });
  const tail = async () => (await t.client.request({ t: "history", id, lines: 3 })).history?.text ?? "";
  for (let end = Date.now() + 20_000; !(await tail()).includes("FILLED-4"); await sleep(100)) if (Date.now() > end) throw Error("timed out filling the screen");
  const w = new Unread();
  t.terminals.open(w as unknown as WebSocket, "phone", ph.cookie.slice(ph.cookie.indexOf("=") + 1), W1);
  await until(() => w.frames.some((f) => f.t === "ready"), "ready");
  w.emit("message", JSON.stringify({ t: "attach", id, ...big }));
  await until(() => w.frames.some((f) => f.t === "replay"), "the replay");
  const answers = () => w.frames.filter((f) => f.t === "history").length;
  for (let i = 0; i < 20 && w.closedWith === undefined; i++) {
    const before = answers();
    w.emit("message", JSON.stringify({ t: "history", rid: i + 1, id, lines: 5300 }));
    await until(() => answers() > before || w.closedWith !== undefined, "the answer");
  }
  const one = (w.frames.find((f) => f.t === "history") as { text: string }).text.length;
  assert.ok(one > 1_000_000, `${one} characters in an answer`);
  assert.equal(w.closedWith, TERM_CLOSE.behind, `${answers()} answers, ${w.bufferedAmount} bytes held`);
  assert.ok(w.bufferedAmount > BUFFER_MAX && w.bufferedAmount < BUFFER_MAX + 2 * one, `${w.bufferedAmount} bytes held`);
  let attached = true;
  for (let end = Date.now() + 5000; attached && Date.now() < end; await sleep(50)) attached = Boolean((await t.client.request({ t: "list" })).terminals?.[0].attached);
  assert.equal(attached, false, "the host sends it nothing more");
});

test("a terminal keeps the folder it was opened in and the conversation it was opened from, wherever its shell goes", async () => {
  const t = await setup();
  await t.app.listen({ host: "127.0.0.1", port: 0 });
  const port = (t.app.server.address() as { port: number }).port;
  const ph = await t.login(PHONE);
  const session = "0f8fad5b-d9cb-469f-a165-70867728950e";
  for (const bad of ["not-a-session", 42, `${session}x`]) assert.deepEqual(await t.post(ph, "/api/terminals", { w: W1, ...SIZE, session: bad }), { status: 400, body: { error: "invalid" } });
  const dir = fs.realpathSync(tempDir("ccrc-cwd-"));
  const made = await t.post(ph, "/api/terminals", { w: W1, ...SIZE, cwd: dir, session: session.toUpperCase() });
  const term = made.body.terminal as TermInfo;
  assert.deepEqual([term.startCwd, term.cwd, term.session], [dir, dir, session]);
  const plain = (await t.post(ph, "/api/terminals", { w: W1, ...SIZE })).body.terminal as TermInfo;
  assert.equal(plain.session, undefined);

  const a = await connect(port, ph, W1);
  await until(() => a.frames.some((f) => f.t === "ready"), "ready");
  sendTo(a, { t: "attach", id: term.id, ...SIZE });
  await until(() => a.frames.some((f) => f.t === "replay"), "the replay");
  sendTo(a, { t: "input", id: term.id, data: "cd /\r" });
  const listed = () => a.frames.filter((f) => f.t === "list").at(-1) as { terminals: TermInfo[] } | undefined;
  await until(() => listed()?.terminals.find((x) => x.id === term.id)?.cwd === "/", "the list after cd", 2000);
  const view = (await t.app.inject({ method: "GET", url: "/api/terminals", headers: ph })).json() as TermsView;
  const now = view.terminals!.find((x) => x.id === term.id)!;
  assert.deepEqual([now.startCwd, now.cwd, now.session], [dir, "/", session]);
});

test("the window in use hears of the terminals and where each was opened, also the moment it becomes the one", async () => {
  const t = await setup();
  const ph = await t.login(PHONE);
  const session = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const dir = fs.realpathSync(tempDir("ccrc-cwd-"));
  const first = (await t.post(ph, "/api/terminals", { w: W1, ...SIZE, cwd: dir, session })).body.terminal as TermInfo;
  const plain = (await t.post(ph, "/api/terminals", { w: W1, ...SIZE })).body.terminal as TermInfo;
  const last = () => t.heard.at(-1);
  const place = (o: TermOverview | undefined, start: string) => o?.terminals?.find((x) => x.startCwd === start);
  await until(() => last()?.running === 2, "two running");
  assert.deepEqual({ ...last(), terminals: undefined }, { count: 2, running: 2, on: true, allowed: true, terminals: undefined });
  assert.deepEqual(place(last(), dir), { startCwd: dir, session, running: true });
  assert.deepEqual(place(last(), plain.startCwd), { startCwd: plain.startCwd, running: true });
  t.client.send({ t: "input", id: first.id, data: "exit\r" });
  await until(() => last()?.running === 1, "one ended");
  assert.deepEqual([last()?.count, place(last(), dir)?.running], [2, false]);
  assert.ok(t.terminals.has(first.id) && t.terminals.has(plain.id) && !t.terminals.has("0123456789ab"));

  const told = t.heard.length;
  t.window.current = { id: W2, device: "phone" };
  t.terminals.windowChanged();
  assert.equal(t.heard.length, told + 1, "at once, unchanged as it is");
  assert.deepEqual(t.heard.at(-1), t.heard.at(-2));
  await t.terminals.configChanged([]);
  assert.equal(t.heard.length, told + 1, "nothing new: nothing told");

  t.config.terminalDevices = ["tablet"];
  await t.terminals.configChanged(["terminalDevices"]);
  assert.deepEqual(last(), { count: 0, running: 0, on: true, allowed: false }, "a device not let in hears of none");
  t.config.terminalDevices = undefined;
  t.config.terminal = false;
  await t.terminals.configChanged([]);
  assert.deepEqual(last(), { count: 0, running: 0, on: false, allowed: false });
});

test("a host running another version than the broker's is told as stale, in the list and on the status screen", async () => {
  const t = await setup();
  const ph = await t.login(PHONE);
  await t.post(ph, "/api/terminals", { w: W1, ...SIZE });
  const view = async () => ((await t.app.inject({ method: "GET", url: "/api/terminals", headers: ph })).json() as TermsView).host;
  t.version.current = "0.9.1";
  assert.equal((await view())?.version, "0.9.1");
  assert.equal((await view())?.stale, undefined);
  assert.equal((await t.terminals.health()).host?.stale, undefined);
  t.version.current = "0.10.0";
  assert.equal((await view())?.stale, true);
  assert.deepEqual([(await t.terminals.health()).host?.stale, (await t.terminals.health()).host?.count], [true, 1]);
  t.version.current = undefined;
  assert.equal((await view())?.stale, undefined, "unknown when the broker's own version is");
});

test("a tailnet machine named local gets nothing, even with allowedDevices naming it and a phone's login", async () => {
  const t = await setup({ allowedDevices: ["phone", "tablet", "local"], terminalDevices: ["phone"] });
  await t.app.listen({ host: "127.0.0.1", port: 0 });
  const port = (t.app.server.address() as { port: number }).port;
  const named = { origin: ORIGIN, "x-forwarded-host": HOST, "x-forwarded-for": "100.64.0.9" };
  const login = await t.app.inject({ method: "POST", url: "/api/login", headers: named, payload: { id: "owner", password: PASSWORD, takeover: true } });
  assert.equal(login.statusCode, 403);
  const ph = await t.login(PHONE);
  const borrowed = { ...named, cookie: ph.cookie };
  for (const [method, url] of [
    ["GET", "/api/me"],
    ["GET", "/api/terminals"],
    ["POST", "/api/terminals/ready"],
    ["POST", "/api/terminals"],
  ] as const) {
    const res = await t.app.inject({ method, url, headers: borrowed, ...(method === "POST" ? { payload: { w: W1, ...SIZE } } : {}) });
    assert.equal(res.statusCode, 403, url);
  }
  assert.equal(await refusedWith(port, borrowed, W1), 403);
  assert.deepEqual(
    t.audits()
      .filter((a) => String(a.event).startsWith("terminal_") || a.event === "device_denied")
      .map((a) => [a.event, a.ip]),
    [["device_denied", "100.64.0.9"]],
    "one line a minute for the address",
  );
});

test("turning terminals off while the broker runs closes every connection and hangs up every terminal", async () => {
  const t = await setup();
  await t.app.listen({ host: "127.0.0.1", port: 0 });
  const port = (t.app.server.address() as { port: number }).port;
  const ph = await t.login(PHONE);
  await t.post(ph, "/api/terminals", { w: W1, ...SIZE });
  const a = await connect(port, ph, W1);
  await until(() => a.frames.some((f) => f.t === "ready"), "ready");
  const live = t.config as Config;
  const { applied, restart } = applyConfig(live, { ...live, terminal: false, terminalDevices: [], terminalIdleHours: 2 });
  assert.deepEqual([applied, restart], [["terminal", "terminalDevices", "terminalIdleHours"], []]);
  await t.terminals.configChanged(applied);
  await until(() => a.closed !== undefined, "the connection closed");
  assert.equal(a.closed, TERM_CLOSE.off);
  await t.host.closed;
  assert.deepEqual(
    t.audits()
      .filter((x) => x.event === "terminal_close")
      .map((x) => x.by),
    ["off"],
  );
});
