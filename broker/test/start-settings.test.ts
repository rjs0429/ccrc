import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// The manager reads ~/.claude and starts the fake CLI, which records what it was asked.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-home-"));
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
process.env.CCRC_STATE_DIR = path.join(home, "state");
const requests = path.join(home, "requests.jsonl");
process.env.FAKE_REQUESTS = requests;
fs.mkdirSync(path.join(home, ".claude", "sessions"), { recursive: true });

const { SessionManager } = await import("../src/sessions/manager.ts");
const { projectDirName } = await import("../src/sessions/history.ts");
const { Hub } = await import("../src/hub.ts");
const { Uploads } = await import("../src/uploads.ts");
type Audit = import("../src/audit.ts").Audit;
type Leases = import("../src/lease.ts").Leases;
type ServerMsg = import("../src/protocol.ts").ServerMsg;

const S = "3b9e2f10-4c5d-4e6f-8a7b-9c0d1e2f3a4b";
const T = "4c0f3a21-5d6e-4f70-9b8c-0d1e2f3a4b5c";
const U = "5d1a4b32-6e7f-4081-8c9d-1e2f3a4b5c6d";
const cwd = path.join(home, "work");
const FAKE = new URL("./fixtures/fake-claude.mjs", import.meta.url).pathname;
const config = { host: "127.0.0.1", port: 0, allowedDevices: [], allowLocal: true, claudePath: FAKE, roots: [], leaseIdleMinutes: 1, sessionIdleMinutes: 1 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function writeTranscript(sessionId: string, model: string): void {
  const dir = path.join(home, ".claude", "projects", projectDirName(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const base = { sessionId, cwd, isSidechain: false, userType: "external", version: "2.1.296", gitBranch: "main" };
  const rows = [
    { ...base, type: "user", uuid: `${sessionId.slice(0, 8)}-0000-4000-8000-000000000001`, parentUuid: null, timestamp: "2026-10-14T03:00:01.000Z", message: { role: "user", content: "hello" } },
    {
      ...base,
      type: "assistant",
      uuid: `${sessionId.slice(0, 8)}-0000-4000-8000-000000000002`,
      parentUuid: `${sessionId.slice(0, 8)}-0000-4000-8000-000000000001`,
      timestamp: "2026-10-14T03:00:02.000Z",
      message: { id: "msg_1", role: "assistant", model, type: "message", content: [{ type: "text", text: "hi" }], usage: { input_tokens: 7000, cache_read_input_tokens: 50_000, output_tokens: 0 } },
    },
  ];
  fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

fs.mkdirSync(cwd, { recursive: true });
writeTranscript(S, "claude-test-1");
writeTranscript(T, "claude-test-2");
writeTranscript(U, "claude-test-1");

after(() => fs.rmSync(home, { recursive: true, force: true }));

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  sent: ServerMsg[] = [];
  send(data: string): void {
    this.sent.push(JSON.parse(data) as ServerMsg);
  }
  ping(): void {}
  close(): void {
    this.readyState = 3;
  }
  terminate(): void {}
}

const recorded = (): Record<string, unknown>[] =>
  fs.existsSync(requests)
    ? fs
        .readFileSync(requests, "utf8")
        .split("\n")
        .slice(0, -1)
        .map((l) => JSON.parse(l) as Record<string, unknown>)
    : [];

test("choices for a stopped session are kept, shown, audited and applied when the broker starts it", async (t) => {
  const logged: [string, Record<string, unknown>][] = [];
  const audit = { log: (event: string, detail: Record<string, unknown>) => logged.push([event, detail]) } as unknown as Audit;
  const manager = new SessionManager(config, audit);
  manager.windowProbe = async () => ({ max: 100_000, autoCompactAt: 67_000 });
  const leases = Object.assign(new EventEmitter(), { validate: () => true }) as unknown as Leases;
  const hub = new Hub(manager, leases, audit, new Uploads(fs.mkdtempSync(path.join(home, "up-"))));
  const ws = new FakeSocket();
  hub.attach(ws as never, "phone", "token");
  const say = (m: Record<string, unknown>) => ws.emit("message", JSON.stringify(m));
  t.after(async () => {
    say({ t: "view", sessionId: null });
    hub.close();
    await manager.closeAll();
  });

  say({ t: "view", sessionId: S });
  say({ t: "set_model", sessionId: S, model: "sonnet" });
  say({ t: "set_mode", sessionId: S, mode: "plan" });
  say({ t: "set_effort", sessionId: S, effort: "high" });
  say({ t: "set_ultracode", sessionId: S, on: true });
  say({ t: "set_mode", sessionId: S, mode: "bypassPermissions" });
  say({ t: "set_model", sessionId: S, model: "--dangerously-skip-permissions" });
  for (let i = 0; i < 100 && manager.startSettings(S)?.ultracode !== true; i++) await sleep(20);
  await sleep(100);

  assert.deepEqual(manager.startSettings(S), { model: "sonnet", mode: "plan", effort: "high", ultracode: true });
  const errors = ws.sent.filter((m) => m.t === "error").map((m) => (m as { message: string }).message);
  assert.deepEqual(errors.sort(), ["invalid mode", "unknown model"]);
  await assert.rejects(manager.setMode(S, "bypassPermissions" as never), /not available remotely/);
  assert.deepEqual(
    logged.filter(([e]) => e.startsWith("set_")).map(([e, d]) => [e, d.start]),
    [
      ["set_model", true],
      ["set_mode", true],
      ["set_effort", true],
      ["set_ultracode", true],
      ["set_model", true],
    ],
  );
  const shown = ws.sent.filter((m): m is Extract<ServerMsg, { t: "state" }> => m.t === "state" && m.sessionId === S).at(-1);
  assert.deepEqual(shown?.state.start, { model: "sonnet", mode: "plan", effort: "high", ultracode: true });
  assert.equal(shown?.state.state, "inactive");

  await manager.call(S, "resume", {});
  for (let i = 0; i < 150 && !recorded().some((r) => (r.request as { subtype?: string })?.subtype === "apply_flag_settings"); i++) await sleep(20);
  const args = recorded().find((r) => r.args)?.args as string[];
  const flag = (name: string) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  assert.equal(flag("--model"), "sonnet");
  assert.equal(flag("--permission-mode"), "plan");
  assert.equal(flag("--resume"), S);
  assert.equal(flag("--effort"), undefined, "effort goes as a control request once Claude Code runs");
  const flags = recorded()
    .map((r) => r.request as { subtype?: string; settings?: unknown } | undefined)
    .filter((r) => r?.subtype === "apply_flag_settings");
  assert.deepEqual(flags.map((r) => r!.settings), [{ effortLevel: "high", ultracode: true }]);
  assert.deepEqual([manager.startSettings(S)?.model, manager.startSettings(S)?.mode], [undefined, "plan"], "what it runs with stays, the model to its transcript");
  assert.deepEqual(logged.find(([e]) => e === "start_settings")?.[1], { sessionId: S, model: "sonnet", mode: "plan", effort: "high", ultracode: true });
  const snap = await manager.snapshot(S);
  assert.equal(snap.state.state, "owned");
  assert.equal(snap.state.start, undefined);
  assert.equal(snap.state.permissionMode, "plan");

  say({ t: "set_effort", sessionId: S, effort: "low" });
  await sleep(200);
  assert.equal(logged.at(-1)?.[1].start, undefined, "a running session changes at once");
});

test("choices for a stopped session survive a broker restart and are used by the next broker", async (t) => {
  const W = "7f3c6d54-8091-42a3-8ebf-3a4b5c6d7e8f";
  writeTranscript(W, "claude-test-1");
  const first = new SessionManager(config);
  first.windowProbe = async () => undefined;
  await first.setMode(W, "acceptEdits");
  await first.setEffort(W, "low");
  await first.closeAll();
  const next = new SessionManager(config);
  next.windowProbe = async () => undefined;
  t.after(() => next.closeAll());
  assert.deepEqual(next.startSettings(W), { mode: "acceptEdits", effort: "low" });
  assert.deepEqual((await next.snapshot(W)).state.start, { mode: "acceptEdits", effort: "low" });
  fs.rmSync(requests, { force: true });
  await next.call(W, "resume", {});
  for (let i = 0; i < 150 && !recorded().some((r) => (r.request as { subtype?: string })?.subtype === "apply_flag_settings"); i++) await sleep(20);
  const args = recorded().find((r) => r.args)?.args as string[];
  assert.ok(args.includes("--permission-mode=acceptEdits") || args[args.indexOf("--permission-mode") + 1] === "acceptEdits");
  await next.setMode(W, "plan");
  await sleep(50);
  const killed = new SessionManager(config);
  t.after(() => killed.closeAll());
  assert.deepEqual(killed.startSettings(W), { mode: "plan", effort: "low" }, "a broker that was killed closed nothing");
});

test("a session keeps the permission mode it last ran in and what was chosen for it here, however its process ends", async (t) => {
  type Session = Awaited<ReturnType<InstanceType<typeof SessionManager>["create"]>>;
  type Start = NonNullable<Parameters<InstanceType<typeof SessionManager>["create"]>[1]>;
  // As Claude Code reports a mode it changed to itself.
  const report = (s: Session, permissionMode: string) => (s as unknown as { onMessage(m: unknown): void }).onMessage({ type: "system", subtype: "status", permissionMode });
  const cases: [string, Start, ((s: Session) => unknown) | undefined, string, unknown][] = [
    ["nothing chosen: the settings say how it starts", {}, undefined, "idle", undefined],
    ["started in a mode", { mode: "plan" }, undefined, "idle", { mode: "plan" }],
    ["a mode chosen since", {}, (s) => s.setMode("plan"), "released", { mode: "plan" }],
    ["back to the settings' mode by choice", { mode: "acceptEdits" }, (s) => s.setMode("default"), "shutdown", { mode: "default" }],
    ["a mode Claude Code went into", {}, (s) => report(s, "plan"), "idle", { mode: "plan" }],
    ["a mode it left again", {}, (s) => (report(s, "plan"), report(s, "default")), "idle", undefined],
    ["a mode the broker does not start in", { mode: "plan" }, (s) => report(s, "bypassPermissions"), "idle", undefined],
    ["the same, chosen first here", {}, async (s) => (await s.setMode("plan"), await sleep(200), report(s, "dontAsk")), "idle", undefined],
    ["Effort, Ultracode and Thinking, not the model or Fast mode", { model: "sonnet", effort: "high", ultracode: true, fast: true, thinking: false }, undefined, "idle", { effort: "high", ultracode: true, thinking: false }],
    ["an Ultracode the model does not offer", { model: "claude-no-ultracode-1", effort: "low", ultracode: true }, async (s) => { for (let i = 0; i < 250 && s.ultracodeAvailable !== false; i++) await sleep(20); }, "idle", { effort: "low" }],
    ["the same changed since", { effort: "high", ultracode: true, thinking: false }, async (s) => (await s.setEffort("low"), await s.setUltracode(false), await s.setThinking(true), await s.setFast(true)), "idle", { effort: "low" }],
    ["a crash in the middle of a turn", { mode: "acceptEdits" }, (s) => s.send("CRASH"), "crashed", { mode: "acceptEdits" }],
  ];
  const manager = new SessionManager(config);
  manager.windowProbe = async () => undefined;
  t.after(() => manager.closeAll());
  for (const [name, start, act, reason, want] of cases) {
    const s = await manager.create(cwd, start);
    const states: { state: string; start?: unknown }[] = [];
    const listen = (id: string, m: ServerMsg) => id === s.id && m.t === "state" && states.push(m.state);
    manager.on("event", listen);
    for (let i = 0; i < 250 && s.state().permissionMode !== (start.mode ?? "default"); i++) await sleep(20);
    await s.started(5000);
    await act?.(s);
    if (reason === "crashed") for (let i = 0; i < 250 && !s.closed; i++) await sleep(20);
    else await s.close(reason);
    assert.equal(s.closedReason, reason, name);
    assert.deepEqual(manager.startSettings(s.id), want, name);
    assert.deepEqual([states.at(-1)?.state, states.at(-1)?.start], ["inactive", want], `${name}: the phone is told`);
    manager.off("event", listen);
  }
});

test("a permission mode a session changed to in the middle of a turn holds when the broker is killed after that turn", async (t) => {
  const manager = new SessionManager(config);
  const killed = new SessionManager(config);
  for (const m of [manager, killed]) m.windowProbe = async () => undefined;
  t.after(async () => {
    await manager.closeAll();
    await killed.closeAll();
  });
  const s = await manager.create(cwd, { mode: "plan" });
  await s.started(5000);
  await manager.send(s.id, "HOLD");
  for (let i = 0; i < 250 && !s.busy; i++) await sleep(20);
  await manager.setMode(s.id, "acceptEdits");
  await sleep(5);
  writeTranscript(s.id, "claude-test-1");
  const file = path.join(home, ".claude", "projects", projectDirName(cwd), `${s.id}.jsonl`);
  const [prompt, answer] = fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
  fs.writeFileSync(file, [{ ...prompt, permissionMode: "plan" }, { ...answer, timestamp: new Date().toISOString() }].map((r) => JSON.stringify(r)).join("\n") + "\n");
  await sleep(5);
  await manager.interrupt(s.id);
  for (let i = 0; i < 250 && s.busy; i++) await sleep(20);
  assert.equal(s.busy, false);
  assert.deepEqual((await killed.snapshot(s.id)).state.start, { mode: "acceptEdits" });
});

test("a stopped session that a program elsewhere ran since shows and starts in the mode it ran in there or the settings', whichever is stricter", async (t) => {
  const Y = "9c5d6e76-0b1c-42d3-8e4f-5a6b7c8d9e0f";
  writeTranscript(Y, "claude-test-1");
  const manager = new SessionManager(config);
  manager.windowProbe = async () => undefined;
  const settings = path.join(home, ".claude", "settings.json");
  t.after(async () => {
    fs.rmSync(settings, { force: true });
    await manager.closeAll();
  });
  const file = path.join(home, ".claude", "projects", projectDirName(cwd), `${Y}.jsonl`);
  const row = { sessionId: Y, cwd, type: "user", uuid: "9c5d6e76-0000-4000-8000-000000000003", parentUuid: "9c5d6e76-0000-4000-8000-000000000002" };
  const elsewhere = async (permissionMode: string) => {
    await sleep(5);
    fs.appendFileSync(file, JSON.stringify({ ...row, timestamp: new Date().toISOString(), permissionMode, message: { role: "user", content: "from the terminal" } }) + "\n");
    await sleep(5);
  };
  await manager.setMode(Y, "plan");
  await manager.setEffort(Y, "low");
  assert.deepEqual((await manager.snapshot(Y)).state.start, { mode: "plan", effort: "low" });
  fs.writeFileSync(settings, JSON.stringify({ permissions: { defaultMode: "acceptEdits" } }));
  await elsewhere("default");
  assert.deepEqual((await manager.snapshot(Y)).state.start, { mode: "default", effort: "low" });
  await elsewhere("auto");
  assert.deepEqual((await manager.snapshot(Y)).state.start, { effort: "low" });
  await manager.setEffort(Y, "high");
  assert.deepEqual(manager.startSettings(Y), { effort: "high" });
  fs.rmSync(requests, { force: true });
  await manager.call(Y, "resume", {});
  for (let i = 0; i < 150 && !recorded().some((r) => r.args); i++) await sleep(20);
  const args = recorded().find((r) => r.args)?.args as string[];
  assert.ok(!args.some((a) => a.startsWith("--permission-mode")), JSON.stringify(args));
});

test("choices for a stopped session outlive a start that dies before its first turn", async (t) => {
  const Z = "0d6e7f87-1c2d-43e4-9f50-6b7c8d9e0f1a";
  writeTranscript(Z, "claude-test-1");
  const dead = path.join(home, "dead.mjs");
  fs.writeFileSync(dead, "process.exit(1);\n");
  const chosen = { model: "sonnet", mode: "plan", effort: "low", fast: true, thinking: false };
  const manager = new SessionManager({ ...config, claudePath: dead });
  manager.windowProbe = async () => undefined;
  t.after(() => manager.closeAll());
  await manager.setMode(Z, "plan");
  await manager.setEffort(Z, "low");
  await manager.setFast(Z, true);
  await manager.setThinking(Z, false);
  (manager as unknown as { starts: { set(id: string, start: unknown): void } }).starts.set(Z, chosen);
  await manager.call(Z, "resume", {}).catch(() => {});
  for (let i = 0; i < 250 && manager.isControlled(Z); i++) await sleep(20);
  assert.equal(manager.isControlled(Z), false);
  assert.deepEqual(manager.startSettings(Z), chosen);
});

test("Fast mode and Thinking chosen for a stopped session are kept, audited, given to Claude Code at the start, then changed in place", async (t) => {
  const X = "8b4c5d65-9a0b-41c2-8d3e-4f5a6b7c8d9e";
  writeTranscript(X, "claude-test-1");
  const logged: [string, Record<string, unknown>][] = [];
  const audit = { log: (event: string, detail: Record<string, unknown>) => logged.push([event, detail]) } as unknown as Audit;
  const manager = new SessionManager(config, audit);
  manager.windowProbe = async () => undefined;
  const leases = Object.assign(new EventEmitter(), { validate: () => true }) as unknown as Leases;
  const hub = new Hub(manager, leases, audit, new Uploads(fs.mkdtempSync(path.join(home, "up-"))));
  const ws = new FakeSocket();
  hub.attach(ws as never, "phone", "token");
  const say = (m: Record<string, unknown>) => ws.emit("message", JSON.stringify(m));
  t.after(async () => {
    hub.close();
    await manager.closeAll();
  });
  const settled = async (want: Record<string, unknown>) => {
    for (let i = 0; i < 100 && JSON.stringify(manager.startSettings(X) ?? {}) !== JSON.stringify(want); i++) await sleep(20);
  };
  say({ t: "set_fast", sessionId: X, on: true });
  await settled({ fast: true });
  say({ t: "set_thinking", sessionId: X, on: false });
  await settled({ fast: true, thinking: false });
  say({ t: "set_thinking", sessionId: X, on: true });
  await settled({ fast: true });
  assert.deepEqual(manager.startSettings(X), { fast: true }, "Thinking on is how Claude Code starts anyway");
  say({ t: "set_thinking", sessionId: X, on: false });
  say({ t: "set_fast", sessionId: X, on: "yes" });
  await settled({ fast: true, thinking: false });
  await sleep(50);
  assert.deepEqual(manager.startSettings(X), { fast: true, thinking: false });
  assert.deepEqual(
    ws.sent.filter((m) => m.t === "error").map((m) => (m as { message: string }).message),
    ["invalid request"],
  );
  assert.deepEqual(
    logged.filter(([e]) => e === "set_fast" || e === "set_thinking").map(([e, d]) => [e, d.on, d.start]),
    [
      ["set_fast", true, true],
      ["set_thinking", false, true],
      ["set_thinking", true, true],
      ["set_thinking", false, true],
    ],
  );
  fs.rmSync(requests, { force: true });
  await manager.call(X, "resume", {});
  for (let i = 0; i < 150 && !recorded().some((r) => r.args); i++) await sleep(20);
  const args = recorded().find((r) => r.args)?.args as string[];
  const settings = args[args.indexOf("--settings") + 1] ?? args.find((a) => a.startsWith("--settings="))?.slice(11);
  assert.deepEqual(JSON.parse(settings.trim().startsWith("{") ? settings : fs.readFileSync(settings, "utf8")), { fastMode: true });
  assert.ok(args.includes("--thinking=disabled"), JSON.stringify(args));
  assert.equal(manager.startSettings(X)?.thinking, false);
  assert.deepEqual(logged.find(([e]) => e === "start_settings")?.[1], { sessionId: X, fast: true, thinking: false });
  say({ t: "set_fast", sessionId: X, on: false });
  say({ t: "set_thinking", sessionId: X, on: true });
  const asked = () => recorded().map((r) => r.request as { subtype?: string; settings?: Record<string, unknown>; max_thinking_tokens?: number } | undefined);
  for (let i = 0; i < 150 && !asked().some((r) => r?.subtype === "set_max_thinking_tokens"); i++) await sleep(20);
  assert.ok(asked().some((r) => r?.subtype === "apply_flag_settings" && r.settings?.fastMode === false));
  assert.equal(asked().find((r) => r?.subtype === "set_max_thinking_tokens")?.max_thinking_tokens, 31999);
  assert.equal(logged.at(-1)?.[1].start, undefined, "a running session changes at once");
  let state = (await manager.snapshot(X)).state;
  for (let i = 0; i < 100 && (state.thinking !== true || state.fastWanted !== false); i++) {
    await sleep(20);
    state = (await manager.snapshot(X)).state;
  }
  assert.equal(state.thinking, true);
  assert.equal(state.fastWanted, false);
});

test("a message that starts a session goes out after the effort it starts with is applied", async () => {
  const manager = new SessionManager(config);
  manager.windowProbe = async () => undefined;
  fs.rmSync(requests, { force: true });
  await manager.setEffort(U, "max");
  await manager.send(U, "hello there");
  for (let i = 0; i < 150 && !recorded().some((r) => r.user === "hello there"); i++) await sleep(20);
  const order = recorded()
    .filter((r) => r.user === "hello there" || (r.request as { subtype?: string })?.subtype === "apply_flag_settings")
    .map((r) => (r.user ? "user" : (r.request as { settings?: unknown }).settings));
  assert.deepEqual(order, [{ effortLevel: "max" }, "user"]);
  await manager.closeAll();
});

test("a stopped session's gauge comes from its transcript and the window asked of Claude Code once per model", async () => {
  const manager = new SessionManager(config);
  let probes = 0;
  manager.windowProbe = async (_cwd, model) => (probes++, model === "claude-test-2" ? { max: 100_000, autoCompactAt: 67_000 } : undefined);
  const states: ServerMsg[] = [];
  manager.on("event", (_id: string, m: ServerMsg) => states.push(m));
  const first = await manager.snapshot(T);
  assert.equal(first.state.context, undefined, "the window is not known yet");
  for (let i = 0; i < 50 && !states.length; i++) await sleep(10);
  const later = states.find((m): m is Extract<ServerMsg, { t: "state" }> => m.t === "state");
  assert.deepEqual(later?.state.context, { percent: 57, tokens: 57_000, max: 100_000, autoCompactAt: 67_000, last: true });
  assert.deepEqual((await manager.snapshot(T)).state.context, later?.state.context);
  assert.equal(probes, 1);
  await manager.closeAll();
});

test("a stopped session that never ran here is sized by its 1M window when the transcript or settings show it", async (t) => {
  const [X, Y, Z] = ["8a4d7e65-91a2-43b4-9fc0-4b5c6d7e8f90", "9b5e8f76-a2b3-44c5-a0d1-5c6d7e8f9a01", "ac6f9087-b3c4-45d6-b1e2-6d7e8f9a0b12"];
  const dir = path.join(home, ".claude", "projects", projectDirName(cwd));
  const rows = (id: string, model: string, tokens: number, record?: string) =>
    [
      ...(record ? [{ type: "attachment", sessionId: id, cwd, isSidechain: false, attachment: { type: "model", identity: { modelId: record } } }] : []),
      { type: "user", sessionId: id, cwd, isSidechain: false, uuid: `${id.slice(0, 8)}-0000-4000-8000-000000000001`, parentUuid: null, timestamp: "2026-10-14T03:00:01.000Z", message: { role: "user", content: "hello" } },
      { type: "assistant", sessionId: id, cwd, isSidechain: false, uuid: `${id.slice(0, 8)}-0000-4000-8000-000000000002`, timestamp: "2026-10-14T03:00:02.000Z", message: { id: "m", role: "assistant", model, content: [{ type: "text", text: "hi" }], usage: { input_tokens: tokens, output_tokens: 0 } } },
    ]
      .map((r) => JSON.stringify(r))
      .join("\n") + "\n";
  fs.writeFileSync(path.join(dir, `${X}.jsonl`), rows(X, "claude-wide-1", 50_000, "claude-wide-1[1m]"));
  fs.writeFileSync(path.join(dir, `${Y}.jsonl`), rows(Y, "claude-wide-2", 300_000));
  fs.writeFileSync(path.join(dir, `${Z}.jsonl`), rows(Z, "claude-wide-3", 50_000));
  const settings = path.join(home, ".claude", "settings.json");
  fs.writeFileSync(settings, JSON.stringify({ model: "claude-wide-3[1m]" }));
  t.after(() => fs.rmSync(settings, { force: true }));

  const manager = new SessionManager(config);
  t.after(() => manager.closeAll());
  const asked: string[] = [];
  manager.windowProbe = async (_cwd, model) => (asked.push(model), model.endsWith("[1m]") ? { max: 1_000_000 } : { max: 200_000 });
  const maxOf = async (id: string) => {
    for (let i = 0; i < 100; i++) {
      const c = (await manager.snapshot(id)).state.context;
      if (c) return c.max;
      await sleep(10);
    }
    return undefined;
  };
  assert.equal(await maxOf(X), 1_000_000, "the transcript records the exact model");
  assert.equal(await maxOf(Z), 1_000_000, "the settings start this model with the 1M window");
  let y: number | undefined;
  for (let i = 0; i < 100 && y !== 1_000_000; i++) y = await maxOf(Y);
  assert.equal(y, 1_000_000, "a context larger than the default window was the 1M window");
  assert.deepEqual(asked.sort(), ["claude-wide-1[1m]", "claude-wide-2", "claude-wide-2[1m]", "claude-wide-3[1m]"]);
});

test("a window that could not be asked is asked again a while later", async () => {
  const V = "6e2b5c43-7f80-4192-9dae-2f3a4b5c6d7e";
  writeTranscript(V, "claude-test-3");
  const manager = new SessionManager(config, undefined, { probeRetryMs: 100 });
  const answers: (() => Promise<{ max: number } | undefined>)[] = [
    async () => {
      throw Error("Claude Code did not answer");
    },
    async () => undefined,
    async () => ({ max: 200_000 }),
  ];
  let probes = 0;
  manager.windowProbe = () => answers[probes++]();
  const gaugeOf = async () => (await manager.snapshot(V)).state.context;
  assert.equal(await gaugeOf(), undefined);
  await sleep(20);
  assert.equal(await gaugeOf(), undefined);
  assert.equal(probes, 1, "not asked again at once");
  await sleep(150);
  await gaugeOf();
  await sleep(150);
  await gaugeOf();
  await sleep(20);
  assert.equal(probes, 3);
  assert.equal((await gaugeOf())?.max, 200_000);
  await manager.closeAll();
});

test("the model list is asked of Claude Code once before any session reports it, and kept for the next run", async () => {
  fs.rmSync(path.join(home, "state", "models.json"), { force: true });
  const manager = new SessionManager(config);
  let probes = 0;
  manager.modelProbe = async () => (probes++, [{ value: "default", displayName: "Default", description: "" }, { value: "haiku", displayName: "Haiku", description: "fast", supportedEffortLevels: ["low", "high"] }]);
  const [a, b] = await Promise.all([manager.modelList(), manager.modelList()]);
  assert.equal(probes, 1);
  assert.deepEqual(a, b);
  assert.deepEqual(
    a.map((m) => [m.value, m.label, m.efforts]),
    [
      ["default", "Default", undefined],
      ["haiku", "Haiku", ["low", "high"]],
    ],
  );
  await assert.rejects(manager.setModel(T, "sonnet"), /unknown model/, "a stopped session takes only a model Claude Code offers");
  await manager.setModel(T, "haiku");
  assert.equal(manager.startSettings(T)?.model, "haiku");
  const next = new SessionManager(config);
  next.modelProbe = async () => (probes++, []);
  assert.deepEqual(await next.modelList(), a);
  assert.equal(probes, 1);
  await manager.closeAll();
  await next.closeAll();
});
