import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { Hub } from "../src/hub.ts";
import type { SessionSummary } from "../src/protocol.ts";
import type { Subscription } from "../src/push/subscriptions.ts";
import type { PushPayload, PushPrefs } from "../src/push/types.ts";
import type { SessionManager as Manager } from "../src/sessions/manager.ts";
import type { OutsideWaitInfo } from "../src/sessions/outside.ts";
import { tempDir } from "./helpers.ts";

// Registry files and transcripts are read from a home of this file's own.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-outside-"));
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
const sessionsDir = path.join(home, ".claude", "sessions");
fs.mkdirSync(sessionsDir, { recursive: true });
after(() => fs.rmSync(home, { recursive: true, force: true }));

const { liveProcesses, startTime } = await import("../src/sessions/live.ts");
const { OutsideWaits } = await import("../src/sessions/outside.ts");
const { SessionManager } = await import("../src/sessions/manager.ts");
const { projectDirName } = await import("../src/sessions/history.ts");
const { LinkServer } = await import("../src/link/server.ts");
const { Notifier } = await import("../src/push/rules.ts");
const { settled } = await import("../src/push/attention.ts");
const { DEFAULT_PREFS } = await import("../src/push/types.ts");

const A = "11111111-2222-4333-8444-555555555555";
const B = "22222222-3333-4444-8555-666666666666";
const C = "33333333-4444-4555-8666-777777777777";
const ENDPOINT = "https://web.push.apple.com/device";
const NOW = 1_792_627_200_000;
const procStart = startTime(process.pid)!;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, label: string, ms = 4000) => {
  for (let waited = 0; waited < ms && !fn(); waited += 20) await sleep(20);
  assert.ok(fn(), label);
};

// A registry file of a Claude Code process that holds `sessionId`: this test process, in a terminal unless `more` says
// otherwise.
function register(sessionId: string, more: Record<string, unknown> = {}, dir = sessionsDir): () => void {
  const file = path.join(dir, `${sessionId.slice(0, 8)}.json`);
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, sessionId, cwd: home, procStart, entrypoint: "cli", kind: "interactive", ...more }));
  return () => fs.rmSync(file, { force: true });
}

const waiting = (waitingFor: unknown, at = 1) => ({ status: "waiting", waitingFor, statusUpdatedAt: at });

function transcript(sessionId: string, text: string): void {
  const dir = path.join(home, ".claude", "projects", projectDirName(home));
  fs.mkdirSync(dir, { recursive: true });
  const row = { sessionId, cwd: home, type: "user", uuid: `${sessionId.slice(0, 8)}-0000-4000-8000-000000000001`, parentUuid: null, timestamp: "2026-12-06T03:00:00Z" };
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), JSON.stringify({ ...row, message: { role: "user", content: text } }) + "\n");
}

test("a registry file tells what a waiting session waits for; a menu open there, a status without it, or of another shape, counts as none", () => {
  const dir = tempDir("ccrc-registry-");
  const cases: [Record<string, unknown>, { status?: string; waitingFor?: string; statusAt?: number }][] = [
    [waiting("permission prompt", 7), { status: "waiting", waitingFor: "permission", statusAt: 7 }],
    [waiting("worker request"), { status: "waiting", waitingFor: "permission", statusAt: 1 }],
    [waiting("sandbox request"), { status: "waiting", waitingFor: "permission", statusAt: 1 }],
    [waiting("input needed"), { status: "waiting", waitingFor: "input", statusAt: 1 }],
    [waiting("dialog open"), { status: "waiting", statusAt: 1 }],
    [waiting("goal proposal"), { status: "waiting", waitingFor: "dialog", statusAt: 1 }],
    [waiting("a word from a later Claude Code"), { status: "waiting", waitingFor: "other", statusAt: 1 }],
    [{ status: "waiting" }, {}],
    [{ status: "waiting", waitingFor: 3 }, {}],
    [{ status: "waiting", waitingFor: { kind: "permission" } }, {}],
    [{ status: { now: "waiting" }, waitingFor: "permission prompt" }, {}],
    [{ status: "busy", statusUpdatedAt: "soon" }, { status: "busy" }],
    [{ status: "idle", waitingFor: "permission prompt" }, { status: "idle" }],
    [{}, {}],
  ];
  const ids = cases.map((_, n) => `${String(n).padStart(8, "0")}-1111-4222-8333-444444444444`);
  cases.forEach(([fields], n) => register(ids[n], fields, dir));
  const found = new Map(liveProcesses({ dir }).map((l) => [l.sessionId, l]));
  cases.forEach(([fields, want], n) => {
    const l = found.get(ids[n]);
    assert.ok(l, JSON.stringify(fields));
    assert.deepEqual({ status: l.status, waitingFor: l.waitingFor, statusAt: l.statusAt }, { status: undefined, waitingFor: undefined, statusAt: undefined, ...want }, JSON.stringify(fields));
  });
});

// The broker's view, with a wrapper link VS Code tabs come in through.
async function managerSetup(t: { after: (fn: () => unknown) => void }) {
  const manager = new SessionManager({ host: "127.0.0.1", port: 0, allowedDevices: [], allowLocal: true, roots: [], leaseIdleMinutes: 1, sessionIdleMinutes: 1 });
  manager.windowProbe = async () => undefined;
  const server = new LinkServer(path.join(tempDir("ccrc-link-"), "link.sock"));
  server.on("link", (link) => manager.attachLink(link));
  await server.listen();
  const events: [string, OutsideWaitInfo | undefined][] = [];
  manager.on("outside_wait", (id: string, wait?: OutsideWaitInfo) => events.push([id, wait]));
  let changed = 0;
  manager.on("changed", () => changed++);
  t.after(async () => {
    await manager.closeAll();
    await server.close();
  });
  // A VS Code tab that takes the session over through its wrapper.
  const tab = async (sessionId: string) => {
    const sock = net.createConnection(server.socketPath);
    await new Promise((r) => sock.once("connect", r));
    sock.write(JSON.stringify({ t: "hello", v: 1, wpid: 1, cwd: home, args: [], sessionId, caps: [] }) + "\n");
    sock.write(JSON.stringify({ t: "spawned", cpid: process.pid }) + "\n");
    await until(() => manager.isControlled(sessionId), "the tab attached");
    return sock;
  };
  return { manager, events, changed: () => changed, tab };
}

test("a terminal session waiting shows in the list, the badge's sessions and its conversation until it stops", async (t) => {
  transcript(A, "Fix the invoice export");
  transcript(B, "Write the release notes");
  const { manager } = await managerSetup(t);
  const stopA = register(A, waiting("permission prompt"));
  const stopB = register(B, { status: "busy" });
  try {
    await until(() => liveProcesses({ fresh: true }).length === 2, "both registered");
    const list = await manager.list();
    const a = list.find((s) => s.id === A)!;
    const b = list.find((s) => s.id === B)!;
    assert.deepEqual([a.state, a.host, a.liveStatus, a.waitingFor, a.busy], ["live", "Terminal", "waiting", "permission", false]);
    assert.deepEqual([b.state, b.liveStatus, b.waitingFor, b.busy], ["live", "busy", undefined, true]);
    assert.deepEqual(manager.waitingSessions(), [A]);
    assert.equal(manager.outsideWait(A)?.what, "permission");
    assert.equal((await manager.snapshot(A)).state.waitingFor, "permission", "the conversation says what it waits for");
    assert.equal((await manager.snapshot(B)).state.waitingFor, undefined);

    register(A, { status: "busy", statusUpdatedAt: 2 });
    assert.equal(manager.outsideWait(A, true), undefined, "read anew, not as last read");
    liveProcesses({ fresh: true });
    assert.deepEqual(manager.waitingSessions(), []);
    assert.equal((await manager.list()).find((s) => s.id === A)?.waitingFor, undefined);
    assert.equal((await manager.snapshot(A)).state.waitingFor, undefined);

    register(A, waiting("dialog open", 3));
    liveProcesses({ fresh: true });
    const menu = (await manager.list()).find((s) => s.id === A)!;
    assert.deepEqual([menu.liveStatus, menu.waitingFor, menu.busy], ["waiting", undefined, false], "a menu open at the terminal is no wait");
    assert.deepEqual(manager.waitingSessions(), []);
    assert.equal((await manager.snapshot(A)).state.waitingFor, undefined);
  } finally {
    stopA();
    stopB();
  }
});

test("a terminal session started in a ccrc terminal names it in the list and its conversation while the host holds it", async (t) => {
  transcript(C, "Tidy the logs");
  const { manager } = await managerSetup(t);
  const child = spawn("sleep", ["30"], { stdio: "ignore", env: { PATH: process.env.PATH, CCRC_TERMINAL: "0123456789ab" } });
  t.after(() => child.kill("SIGKILL"));
  await until(() => startTime(child.pid!) !== undefined, "the child started");
  const stop = register(C, { pid: child.pid, procStart: startTime(child.pid!), ...waiting("permission prompt") });
  try {
    await until(() => liveProcesses({ fresh: true }).some((l) => l.sessionId === C), "registered");
    const named = async () => [(await manager.list()).find((s) => s.id === C)?.terminal, (await manager.snapshot(C)).state.terminal];
    assert.deepEqual(await named(), [undefined, undefined], "not while the host holds no terminal of that id");
    manager.knownTerminal = (id) => id === "0123456789ab";
    assert.deepEqual(await named(), ["0123456789ab", "0123456789ab"]);
  } finally {
    stop();
  }
});

test("following the registry folder tells when a session starts, waits anew and stops waiting, and leaves the others out", async (t) => {
  transcript(C, "Tidy the build");
  const { manager, events, changed } = await managerSetup(t);
  const stop = register(C, { status: "busy" });
  try {
    manager.watchOutside();
    await sleep(100);
    assert.equal(events.length, 0, "nothing waits");
    register(C, waiting("permission prompt", 10));
    await until(() => events.length === 1, "told it waits");
    assert.deepEqual(events[0], [C, { what: "permission", host: "Terminal", background: false, key: `${process.pid} permission 10` }]);
    assert.ok(changed() > 0, "the list changed");
    register(C, waiting("permission prompt", 10));
    await sleep(500);
    assert.deepEqual(events.map(([, w]) => w?.what), ["permission"], "the same wait is told once");
    register(C, waiting("goal proposal", 11));
    await until(() => events.length === 2, "a new wait");
    assert.equal(events[1][1]?.what, "dialog");
    register(C, { status: "waiting", statusUpdatedAt: 12 });
    await until(() => events.length === 3, "a wait that no longer says what for ends it");
    assert.deepEqual(events[2], [C, undefined]);
    register(C, waiting("input needed", 13));
    await until(() => events.length === 4, "waits again");
    register(C, waiting("dialog open", 14));
    await until(() => events.length === 5, "a menu opened there, as /model, is no wait");
    assert.deepEqual(events[4], [C, undefined]);
    assert.deepEqual(manager.waitingSessions(), []);
    register(C, waiting("input needed", 15));
    await until(() => events.length === 6, "waits once more");
    register(C, { status: "idle", statusUpdatedAt: 16 });
    await until(() => events.length === 7, "answered");
    register(C, { ...waiting("input needed", 17), kind: "bg" });
    await until(() => events.length === 8, "a background session");
    assert.deepEqual(events[7][1], { what: "input", host: "Background", background: true, key: `${process.pid} input 17` });
  } finally {
    stop();
  }
  await until(() => events.length === 9, "its process ended");
  assert.deepEqual(events[8], [C, undefined]);
});

test("a terminal session that starts waiting before its transcript is listed changes the list again once it is", async (t) => {
  const D = "44444444-5555-4666-8777-888888888888";
  const { manager, events, changed } = await managerSetup(t);
  assert.equal((await manager.list()).some((s) => s.id === D), false);
  const stop = register(D, waiting("permission prompt", 40));
  try {
    manager.watchOutside();
    await until(() => events.some(([id, w]) => id === D && w), "told it waits");
    assert.equal((await manager.list()).some((s) => s.id === D), false, "no transcript yet");
    const before = changed();
    transcript(D, "Rename the exports");
    await until(() => changed() > before, "the list changes once the transcript is there", 5000);
    assert.equal((await manager.list()).find((s) => s.id === D)?.waitingFor, "permission");
  } finally {
    stop();
  }
});

test("a session a VS Code tab takes over leaves the waits at once; the wait in its terminal is the tab's to show", async (t) => {
  transcript(B, "Write the release notes");
  const { manager, events, tab } = await managerSetup(t);
  const stop = register(B, waiting("permission prompt", 20));
  try {
    manager.watchOutside();
    await until(() => events.length === 1, "told it waits");
    const sock = await tab(B);
    await until(() => events.length === 2, "taken over");
    assert.deepEqual(events[1], [B, undefined]);
    assert.deepEqual(manager.waitingSessions(), []);
    assert.equal(manager.outsideWait(B), undefined);
    assert.equal((await manager.list()).find((s) => s.id === B)?.waitingFor, undefined);
    sock.destroy();
    await until(() => !manager.isControlled(B), "the tab let go");
    await until(() => events.length === 3, "waits in the terminal again");
    assert.equal(events[2][1]?.what, "permission");
  } finally {
    stop();
  }
});

test("a process that ends without removing its file stops waiting at the next look", async (t) => {
  const child = spawn("sleep", ["30"], { stdio: "ignore" });
  t.after(() => child.kill("SIGKILL"));
  await until(() => startTime(child.pid!) !== undefined, "the child runs");
  const file = path.join(sessionsDir, "child.json");
  fs.writeFileSync(file, JSON.stringify({ pid: child.pid, sessionId: A, cwd: home, procStart: startTime(child.pid!), entrypoint: "cli", ...waiting("permission prompt") }));
  t.after(() => fs.rmSync(file, { force: true }));
  const seen: [string, OutsideWaitInfo | undefined][] = [];
  let skip = false;
  const waits = new OutsideWaits(
    () => skip,
    (id, wait) => seen.push([id, wait]),
    { lookMs: 10, pollMs: 50 },
  );
  t.after(() => waits.stop());
  waits.start();
  assert.deepEqual(seen.map(([id, w]) => [id, w?.what]), [[A, "permission"]]);
  child.kill("SIGKILL");
  await until(() => seen.length === 2, "the poll found it gone");
  assert.deepEqual(seen[1], [A, undefined]);
  skip = true;
  register(A, waiting("input needed"));
  await sleep(150);
  assert.equal(seen.length, 2, "a session skipped is not told");
  assert.equal(waits.now(true).size, 0);
  register(A, { status: "idle" });
});

test("a wait in VS Code is told only once a wrapper had time to come back to a broker that started anew", async (t) => {
  t.after(register(B, { ...waiting("permission prompt", 30), entrypoint: "claude-vscode" }));
  const seen: [string, OutsideWaitInfo | undefined][] = [];
  const waits = new OutsideWaits(
    () => false,
    (id, wait) => seen.push([id, wait]),
    { lookMs: 10, pollMs: 40, graceMs: 200 },
  );
  t.after(() => waits.stop());
  waits.start();
  assert.equal(waits.now(true).get(B)?.host, "VS Code", "the list shows it waiting");
  await sleep(100);
  assert.equal(seen.length, 0, "not told within the grace");
  await until(() => seen.length === 1, "told after it");
  assert.deepEqual(seen[0], [B, { what: "permission", host: "VS Code", background: false, key: `${process.pid} permission 30` }]);
});

// The notifier against a manager of sessions open elsewhere: what each waits for, as the registry says now.
class FakeManager extends EventEmitter {
  sessions: SessionSummary[] = [];
  muted = new Set<string>();
  waits = new Map<string, OutsideWaitInfo>();
  claudeNotice?: unknown;
  isMuted = (id: string) => this.muted.has(id);
  markUnread(): void {}
  unreadSessions = (): string[] => [];
  list = async () => this.sessions;
  waitingSessions = () => [...this.waits.keys()];
  pendingRequest = () => undefined;
  outsideWait = (id: string) => this.waits.get(id);
  wait(id: string, w: Partial<OutsideWaitInfo> = {}): OutsideWaitInfo {
    const info: OutsideWaitInfo = { what: "permission", host: "Terminal", background: false, key: `k${this.waits.size}${Date.now()}`, ...w };
    this.waits.set(id, info);
    this.emit("outside_wait", id, info);
    return info;
  }
  stop(id: string): void {
    this.waits.delete(id);
    this.emit("outside_wait", id);
  }
}

// Delays are short: a delay of 30 s waits 60 ms here, a broker session's request 10 ms.
function pushSetup(prefs: Partial<PushPrefs> = {}, more: Partial<PushPrefs>[] = []) {
  const manager = new FakeManager();
  manager.sessions = [{ id: A, title: "Fix the invoice export", cwd: "/home/u/billing-api", lastModified: 0, state: "live", host: "Terminal" }];
  const hub = { watching: false, isWatching: () => hub.watching, remoteActivity: () => undefined };
  const sub = (p: Partial<PushPrefs>, n: number): Subscription => ({ endpoint: `${ENDPOINT}${n || ""}`, keys: { p256dh: "", auth: "" }, device: `phone${n}`, createdAt: 0, prefs: { ...DEFAULT_PREFS, ...p } });
  const subs = [prefs, ...more].map(sub);
  const sent: { endpoint: string; payload: PushPayload; urgency: string }[] = [];
  const notifier = new Notifier(manager as unknown as Manager, hub as unknown as Hub, {
    subscriptions: () => subs,
    deliver: (s, payload, urgency) => sent.push({ endpoint: s.endpoint, payload, urgency }),
    timing: { ownedMs: 10, secondMs: 2, recheckMs: 20, doneMs: 15, retryMs: [10], recentMs: 150 },
    log: () => {},
    now: () => NOW,
  });
  return { manager, hub, sent, notifier, bodies: () => sent.map((s) => s.payload.body) };
}

test("a terminal session's wait is told after the device's delay, with the badge; one answered there first is not", async () => {
  const { manager, sent, notifier, bodies } = pushSetup({ vscodeDelaySec: 30 });
  manager.wait(A);
  await sleep(30);
  manager.stop(A);
  await sleep(80);
  assert.equal(sent.length, 0, "answered at the terminal within the delay");
  manager.wait(A);
  await sleep(30);
  assert.equal(sent.length, 0, "still within the delay");
  await sleep(70);
  assert.deepEqual(sent, [
    {
      endpoint: ENDPOINT,
      urgency: "high",
      payload: { title: "Fix the invoice export", body: "터미널에서 답변 · 권한 요청", tag: `${A}:outside`, data: { url: `/#/s/${A}`, at: NOW }, badge: 1, attention: { at: NOW, unseen: [], waiting: [A] } },
    },
  ]);
  manager.stop(A);
  const now = notifier.attention();
  assert.deepEqual(now, { badge: 0, at: NOW, unseen: [], waiting: [] });
  const shown = { tag: sent[0].payload.tag, data: { ...sent[0].payload.data, at: NOW - 1 } };
  assert.equal(settled(shown, [shown], now), true, "the phone closes it once the session stops waiting");
  assert.equal(settled(shown, [shown], { ...now, waiting: [A] }), false, "and keeps it while it waits");
  await sleep(100);
  assert.deepEqual(bodies(), ["터미널에서 답변 · 권한 요청"], "told once");
  notifier.close();
});

test("a background session's wait goes almost at once, a muted session's too", async () => {
  const { manager, sent, notifier, bodies } = pushSetup({ vscodeDelaySec: 120 });
  manager.muted.add(A);
  manager.wait(A, { host: "Background", background: true, what: "input" });
  await sleep(40);
  assert.deepEqual(bodies(), ["claude agents에서 답변 · 입력 요청"]);
  assert.equal(sent[0].urgency, "high");
  notifier.close();
});

test("a wait the user is looking at is told once they look away; a new wait takes the place of one about to go", async () => {
  const { manager, hub, sent, notifier, bodies } = pushSetup({ vscodeDelaySec: 0 });
  hub.watching = true;
  manager.wait(A);
  await sleep(60);
  assert.equal(sent.length, 0, "the phone shows the session");
  hub.watching = false;
  await sleep(40);
  assert.deepEqual(bodies(), ["터미널에서 답변 · 권한 요청"]);
  const s = pushSetup({ vscodeDelaySec: 30 });
  s.manager.wait(A);
  await sleep(30);
  s.manager.wait(A, { what: "dialog" });
  await sleep(40);
  assert.equal(s.sent.length, 0, "the delay starts again with the new wait");
  await sleep(50);
  assert.deepEqual(s.bodies(), ["터미널에서 답변 · 확인 요청"]);
  s.manager.waits.set(A, { ...s.manager.waits.get(A)!, key: "gone by" });
  s.manager.emit("outside_wait", A, { what: "permission", host: "Terminal", background: false, key: "an old look" });
  await sleep(100);
  assert.equal(s.sent.length, 1, "a wait the registry no longer shows is not told");
  notifier.close();
  s.notifier.close();
});

test("the text names where to answer and what waits in each device's language, or says only that it waits", async () => {
  const { manager, notifier, sent } = pushSetup({ vscodeDelaySec: 0 }, [{ vscodeDelaySec: 0, lang: "en" }]);
  const told = async (w: Partial<OutsideWaitInfo>) => {
    sent.length = 0;
    manager.wait(A, w);
    await sleep(40);
    manager.stop(A);
    return sent.map((s) => s.payload.body);
  };
  assert.deepEqual(await told({}), ["터미널에서 답변 · 권한 요청", "Answer in the terminal · Waiting for your permission"]);
  assert.deepEqual(await told({ host: "VS Code", what: "input" }), ["VS Code에서 답변 · 입력 요청", "Answer in VS Code · Waiting for your input"]);
  assert.deepEqual(await told({ host: "SDK", what: "dialog" }), ["열린 곳에서 답변 · 확인 요청", "Answer where it's open · Waiting for your confirmation"]);
  assert.deepEqual(await told({ host: "Background", background: true, what: "other" }), ["claude agents에서 답변 · 답을 기다립니다", "Answer in claude agents · Waiting for your answer"]);
  notifier.close();
});

test("the app finds the session a wait's notification told of while it still waits, as it finds a request", async () => {
  const { manager, notifier } = pushSetup({ vscodeDelaySec: 0 });
  const wait = manager.wait(A);
  await sleep(40);
  assert.deepEqual(notifier.recent(ENDPOINT), { sessionId: A, requestId: `outside ${wait.key}` });
  manager.stop(A);
  assert.equal(notifier.recent(ENDPOINT), undefined, "not once it stopped waiting");
  manager.wait(A, { key: "a later wait" });
  assert.equal(notifier.recent(ENDPOINT), undefined, "nor for a later wait not told yet");
  notifier.close();
});

test("closing the notifier stops a wait about to be told", async () => {
  const { manager, sent, notifier } = pushSetup({ vscodeDelaySec: 30 });
  manager.wait(A);
  await sleep(10);
  notifier.close();
  await sleep(100);
  assert.equal(sent.length, 0);
  assert.equal(manager.listenerCount("outside_wait"), 0);
});
