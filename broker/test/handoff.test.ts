import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { tempDir } from "./helpers.ts";

// The manager reads ~/.claude and starts the fake CLI, which records what it was asked and how it ended.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-home-"));
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
process.env.CCRC_STATE_DIR = path.join(home, "state");
process.env.CCRC_CONFIG_DIR = path.join(home, "config");
const requests = path.join(home, "requests.jsonl");
process.env.FAKE_REQUESTS = requests;
fs.mkdirSync(path.join(home, ".claude", "sessions"), { recursive: true });

const { LineSplitter, parseLine } = await import("../src/link/lines.ts");
const { LinkServer } = await import("../src/link/server.ts");
const { SessionManager } = await import("../src/sessions/manager.ts");
const { projectDirName } = await import("../src/sessions/history.ts");
const { HOLD_TEXT } = await import("../src/wrapper/hold.ts");
type Config = import("../src/config.ts").Config;
type Msg = Record<string, unknown>;

const FAKE = new URL("./fixtures/fake-claude.mjs", import.meta.url).pathname;
const cwd = path.join(home, "work");
fs.mkdirSync(cwd, { recursive: true });
const CAPS = ["fast_mode", "thinking", "hand_over", "claim_notice", "claim_continue"];

class FakeWrapper {
  sock: net.Socket;
  frames: Msg[] = [];

  constructor(sock: net.Socket) {
    this.sock = sock;
    const split = new LineSplitter((line) => {
      const f = parseLine(line);
      if (f) this.frames.push(f);
    });
    sock.on("data", (c: Buffer) => split.push(c));
    sock.on("error", () => {});
  }

  send(frame: Msg): void {
    this.sock.write(JSON.stringify(frame) + "\n");
  }

  async wait(pred: (f: Msg) => boolean, label: string, ms = 5000): Promise<Msg> {
    await until(() => this.frames.some(pred), label, ms);
    return this.frames.find(pred)!;
  }
}

const servers: InstanceType<typeof LinkServer>[] = [];
const managers: InstanceType<typeof SessionManager>[] = [];
after(async () => {
  for (const m of managers) await m.closeAll();
  for (const s of servers) await s.close();
  fs.rmSync(home, { recursive: true, force: true });
});

async function until(fn: () => boolean, label: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const recorded = (): Msg[] =>
  fs.existsSync(requests)
    ? fs
        .readFileSync(requests, "utf8")
        .split("\n")
        .slice(0, -1)
        .map((l) => JSON.parse(l) as Msg)
    : [];

async function setup(more: Partial<Config> = {}) {
  fs.rmSync(requests, { force: true });
  const cfg: Config = { host: "127.0.0.1", port: 0, allowedDevices: [], allowLocal: true, claudePath: FAKE, roots: [cwd], leaseIdleMinutes: 1, sessionIdleMinutes: 1, ...more };
  const logged: Msg[] = [];
  const audit = { log: (event: string, detail: Msg) => logged.push({ event, ...detail }) } as unknown as import("../src/audit.ts").Audit;
  const m = new SessionManager(cfg, audit, { handoffTurnMs: 200, handoffToolMs: 600, handoffOtherMs: 300, leftWaitMs: 400 });
  managers.push(m);
  m.holdLang = () => "ko";
  m.modelProbe = async () => [];
  m.windowProbe = async () => undefined;
  m.usageProbe = async () => ({ limits: [] });
  const server = new LinkServer(path.join(tempDir("ccrc-link-"), "link.sock"));
  servers.push(server);
  server.on("link", (link) => m.attachLink(link));
  await server.listen();
  const connect = async (hello: Msg) => {
    const sock = net.createConnection(server.socketPath);
    await new Promise((r) => sock.once("connect", r));
    const w = new FakeWrapper(sock);
    w.send({ t: "hello", v: 1, wpid: 1, cwd, args: [], caps: CAPS, ...hello });
    return w;
  };
  return { m, cfg, logged, connect };
}

// A phone session whose fake Claude Code has been told `text`.
async function phoneTurn(m: InstanceType<typeof SessionManager>, text: string) {
  const s = await m.create(cwd, {});
  await s.started(5000);
  await m.send(s.id, text);
  await until(() => s.busy, "the turn runs");
  return s;
}

const endedBy = () => recorded().find((r) => r.ended);
const startsOf = (id: string) => recorded().filter((r) => Array.isArray(r.args) && (r.args as string[]).some((a) => a.includes(id)));

test("a phone turn opened in VS Code goes on there: the broker's process ends by SIGTERM with its input open, and claim_ok says to continue", async () => {
  const { m, logged, connect } = await setup();
  const s = await phoneTurn(m, "HOLD");
  const w = await connect({ sessionId: s.id, claim: s.id });
  assert.equal((await w.wait((f) => f.t === "claim_wait", "told to wait")).ms, 600 + 12_000);
  const ok = await w.wait((f) => f.t === "claim_ok", "hand-over answer");
  assert.deepEqual([ok.fork, ok.continue, ok.notice], [undefined, true, HOLD_TEXT.ko.continued]);
  assert.deepEqual(endedBy(), { ended: "SIGTERM", inputOpen: true });
  assert.ok(!recorded().some((r) => (r.request as Msg | undefined)?.subtype === "interrupt"), "not stopped");
  assert.equal(s.closedReason, "handed_off");
  assert.ok(logged.some((l) => l.event === "handoff" && l.continued === true));
  assert.equal(m.turns.take(s.id), true, "the cut turn is noted for the wrapper to take");
});

test("a resting phone session is closed as before, with nothing to continue", async () => {
  const { m, connect } = await setup();
  const s = await phoneTurn(m, "hi");
  await until(() => !s.busy, "the turn ends");
  const w = await connect({ sessionId: s.id, claim: s.id });
  const ok = await w.wait((f) => f.t === "claim_ok", "hand-over answer");
  assert.deepEqual([ok.fork, ok.continue, ok.notice], [undefined, undefined, undefined]);
  assert.equal(endedBy(), undefined, "its input closed");
  assert.equal(m.turns.take(s.id), false);
});

test("a permission prompt waiting on the phone is handed over unanswered, for VS Code's Claude Code to ask again", async () => {
  const { m, connect } = await setup();
  const s = await phoneTurn(m, "ASK");
  await until(() => s.pending.size === 1, "the prompt");
  const w = await connect({ sessionId: s.id, claim: s.id });
  const ok = await w.wait((f) => f.t === "claim_ok", "hand-over answer");
  assert.equal(ok.continue, true);
  assert.deepEqual(endedBy(), { ended: "SIGTERM", inputOpen: true });
  assert.ok(!recorded().some((r) => r.permAnswer), "the prompt was not denied");
});

test("a tool call that ends within the wait is not cut: the next one waits at its hook until the process ends, for VS Code to call again", async () => {
  const { m, logged, connect } = await setup();
  const ends: string[] = [];
  m.on("turn_end", (id: string) => ends.push(id));
  const s = await phoneTurn(m, "STEPS");
  await until(() => s.calls.size === 1, "the first call");
  const w = await connect({ sessionId: s.id, claim: s.id });
  const ok = await w.wait((f) => f.t === "claim_ok", "hand-over answer");
  assert.deepEqual([ok.fork, ok.continue, ok.notice], [undefined, true, HOLD_TEXT.ko.continued]);
  const rec = recorded();
  assert.ok(rec.some((r) => r.ran === "toolu_s1"));
  assert.ok(!rec.some((r) => r.ran === "toolu_s2"), "the second call did not start here");
  assert.deepEqual(endedBy(), { ended: "SIGTERM", inputOpen: true });
  assert.equal(s.closedReason, "handed_off");
  assert.deepEqual(ends, [], "no turn end");
  assert.ok(logged.some((l) => l.event === "handoff" && l.continued === true));
  assert.equal(m.turns.take(s.id), true);
});

test("a tool call still running after the wait keeps the phone's process, and VS Code opens a copy", async () => {
  const { m, connect } = await setup();
  const s = await phoneTurn(m, "FGBASH");
  await until(() => s.calls.size === 1, "the call");
  const t0 = Date.now();
  const w = await connect({ sessionId: s.id, claim: s.id });
  const ok = await w.wait((f) => f.t === "claim_ok", "hand-over answer");
  assert.ok(Date.now() - t0 >= 550, `answered after ${Date.now() - t0} ms`);
  assert.deepEqual([ok.fork, ok.continue, ok.notice], [true, undefined, HOLD_TEXT.ko.long]);
  assert.equal(endedBy(), undefined, "not cut");
  assert.equal(s.closed, false);
  assert.equal(s.parking, false, "its next call starts again");
});

test("the calls of one message wait behind the first one held back, and none of them starts here", async () => {
  const { m, connect } = await setup();
  const s = await phoneTurn(m, "PAIR");
  await until(() => s.calls.size === 1, "the first call");
  const w = await connect({ sessionId: s.id, claim: s.id });
  const ok = await w.wait((f) => f.t === "claim_ok", "hand-over answer");
  assert.deepEqual([ok.fork, ok.continue], [undefined, true]);
  assert.ok(recorded().some((r) => r.ran === "toolu_p0"));
  assert.ok(!recorded().some((r) => r.ran === "toolu_p1" || r.ran === "toolu_p2"), "neither started here");
  assert.deepEqual(endedBy(), { ended: "SIGTERM", inputOpen: true });
});

test("a call held back while another still runs after the wait starts on the phone, and VS Code opens a copy", async () => {
  const { m, connect } = await setup();
  process.env.FAKE_STEP_MS = "1500";
  const s = await phoneTurn(m, "TWO").finally(() => delete process.env.FAKE_STEP_MS);
  await until(() => recorded().some((r) => r.ran === "toolu_t1"), "the first call runs");
  const w = await connect({ sessionId: s.id, claim: s.id });
  const ok = await w.wait((f) => f.t === "claim_ok", "hand-over answer");
  assert.deepEqual([ok.fork, ok.continue, ok.notice], [true, undefined, HOLD_TEXT.ko.long]);
  assert.equal(endedBy(), undefined, "not cut");
  await until(() => !s.busy, "the turn ends on the phone", 5000);
  assert.ok(recorded().some((r) => r.ran === "toolu_t2"), "the held call ran here");
  assert.equal(s.parking, false);
});

test("VS Code leaving while a call is held back lets it start on the phone", async () => {
  const { m, connect } = await setup();
  process.env.FAKE_STEP_MS = "1500";
  const s = await phoneTurn(m, "TWO").finally(() => delete process.env.FAKE_STEP_MS);
  await until(() => recorded().some((r) => r.ran === "toolu_t1"), "the first call runs");
  const w = await connect({ sessionId: s.id, claim: s.id });
  await until(() => s.calls.size === 2, "the second call comes");
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(!recorded().some((r) => r.ran === "toolu_t2"), "held back");
  w.sock.destroy();
  await until(() => !s.busy, "the turn ends on the phone", 5000);
  assert.equal(s.closed, false);
  assert.ok(recorded().some((r) => r.ran === "toolu_t2"), "the held call ran here");
  assert.equal(endedBy(), undefined);
});

test("a phone message is refused while the session opens in VS Code, and VS Code leaving meanwhile leaves the turn on the phone", async () => {
  const { m, connect } = await setup();
  process.env.FAKE_STEP_MS = "1500";
  const s = await phoneTurn(m, "STEPS").finally(() => delete process.env.FAKE_STEP_MS);
  await until(() => s.calls.size === 1, "the first call");
  const w = await connect({ sessionId: s.id, claim: s.id });
  await w.wait((f) => f.t === "claim_wait", "told to wait");
  await assert.rejects(m.send(s.id, "and this"), /session is opening in VS Code/);
  w.sock.destroy();
  await until(() => !s.busy, "the turn ends on the phone", 5000);
  assert.equal(s.closed, false);
  assert.ok(recorded().some((r) => r.ran === "toolu_s2"), "the second call ran here");
  assert.equal(endedBy(), undefined);
});


test("long work keeps the phone's process, and VS Code opens a copy that says why", async () => {
  const { m, logged, connect } = await setup();
  const s = await phoneTurn(m, "BGIDLE");
  await until(() => !s.busy && s.tasks.long(), "the turn ends with a background task");
  const w = await connect({ sessionId: s.id, claim: s.id });
  const ok = await w.wait((f) => f.t === "claim_ok", "hand-over answer");
  assert.deepEqual([ok.fork, ok.continue, ok.notice], [true, undefined, HOLD_TEXT.ko.long]);
  assert.equal(s.closed, false);
  assert.equal(m.isControlled(s.id), true);
  assert.equal(endedBy(), undefined);
  assert.ok(logged.some((l) => l.event === "handoff" && l.forked === true && l.busy === true));
});

test("a wrapper that cannot continue a turn gets it stopped after the wait, as before", async () => {
  const { m, connect } = await setup();
  const s = await phoneTurn(m, "HOLD");
  const w = await connect({ sessionId: s.id, claim: s.id, caps: ["hand_over", "claim_notice"] });
  assert.equal((await w.wait((f) => f.t === "claim_wait", "told to wait")).ms, 200 + 12_000);
  const ok = await w.wait((f) => f.t === "claim_ok", "hand-over answer");
  assert.equal(ok.continue, undefined);
  assert.ok(recorded().some((r) => (r.request as Msg | undefined)?.subtype === "interrupt"));
});

test("phone messages Claude Code had not taken in stay in the conversation VS Code goes on with", async () => {
  const { m, connect } = await setup();
  const s = await phoneTurn(m, "HOLD");
  await m.send(s.id, "and then this");
  await until(() => s.queue.size === 1, "the message is held");
  const w = await connect({ sessionId: s.id, claim: s.id });
  await w.wait((f) => f.t === "claim_ok", "hand-over answer");
  w.send({ t: "out", m: { type: "system", subtype: "init", session_id: s.id } });
  await until(() => m.isControlled(s.id), "VS Code's process is attached");
  const notes = async () => (await m.snapshot(s.id)).items.filter((i) => i.kind === "note" && i.code === "unsent");
  for (let i = 0; i < 100 && !(await notes()).length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal((await notes()).length, 1);
  await m.send(s.id, "and then this");
  assert.equal((await notes()).length, 0, "sent again, it is no longer one");
});

test("phone messages Claude Code had not taken in stay when the session starts again, and each one sent again takes its own away", async () => {
  const { m } = await setup();
  const s = await phoneTurn(m, "HOLD");
  transcript(s.id);
  const photo = [{ type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } }];
  for (const text of ["one", "two", "two"]) await m.send(s.id, text);
  await m.send(s.id, "", photo);
  await until(() => s.queue.size === 4, "the messages are held");
  const readAnew: string[] = [];
  m.on("attached", (id: string) => readAnew.push(id));
  const notes = async () => (await m.snapshot(s.id)).items.flatMap((i) => (i.kind === "note" && i.code === "unsent" ? [i.text ?? `${i.attachments} attached`] : []));
  await s.close("crashed");
  assert.deepEqual(await notes(), ["one", "two", "two", "1 attached"]);

  await m.send(s.id, " two\n");
  assert.deepEqual(await notes(), ["one", "two", "1 attached"], "one of two alike goes with the message that starts the session");
  assert.deepEqual(readAnew, []);
  await m.send(s.id, "another");
  await m.send(s.id, "", [...photo, ...photo]);
  assert.deepEqual([await notes(), readAnew], [["one", "two", "1 attached"], []], "other messages leave them");
  await m.send(s.id, "", photo);
  await m.send(s.id, "one");
  assert.deepEqual([await notes(), readAnew], [["two"], [s.id, s.id]], "the phone reads the conversation of a running session again");

  const again = (m as unknown as { owned: Map<string, typeof s> }).owned.get(s.id)!;
  await until(() => !again.busy && again.queue.size === 0, "the messages are taken in");
  await again.close("idle");
  assert.deepEqual(await notes(), ["two"], "and the rest is there once it ended");
});

// The transcript the broker needs to resume the session.
function transcript(id: string): void {
  const dir = path.join(home, ".claude", "projects", projectDirName(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const row = { sessionId: id, cwd, type: "user", uuid: `${id.slice(0, 8)}-0000-4000-8000-000000000001`, parentUuid: null, timestamp: "2026-11-30T03:00:00Z" };
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), JSON.stringify({ ...row, message: { role: "user", content: "고치기" } }) + "\n");
}

// A session VS Code runs, whose transcript lets the broker resume it, and the wrapper's note that its turn was cut.
async function vscodeTurn(t: Awaited<ReturnType<typeof setup>>, id: string, running = true, permissionMode?: string) {
  transcript(id);
  const w = await t.connect({ sessionId: id });
  w.send({ t: "out", m: { type: "system", subtype: "init", session_id: id, permissionMode } });
  await until(() => t.m.isControlled(id), "VS Code's session is attached");
  if (running) t.m.turns.cut(id, 1);
  return {
    w,
    leave: () => {
      w.send({ t: "exit", code: null, signal: "SIGTERM", hostLeft: true, running });
      w.sock.end();
    },
  };
}

const later = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a turn VS Code left goes on in the broker once no VS Code opens the session within the wait", async () => {
  const t = await setup();
  const id = "1a2b3c4d-0000-4000-8000-00000000000a";
  const v = await vscodeTurn(t, id);
  v.leave();
  await until(() => !t.m.isControlled(id), "VS Code's session ends");
  const snap = await t.m.snapshot(id);
  assert.equal(snap.state.closedReason, "vscode_left");
  await until(() => startsOf(id).length === 1, "the broker resumes the session", 3000);
  assert.equal((startsOf(id)[0].env as Msg).CLAUDE_CODE_RESUME_INTERRUPTED_TURN, "1");
  await until(() => t.m.isControlled(id), "the broker runs it");
  assert.ok((await t.m.snapshot(id)).items.some((i) => i.kind === "note" && i.code === "continued"));
  assert.ok(t.logged.some((l) => l.event === "continue" && l.sessionId === id));
});

const modeOf = (r?: Msg) => (r?.args as string[] | undefined)?.map((a, i, all) => (a === "--permission-mode" ? all[i + 1] : a.startsWith("--permission-mode=") ? a.slice(18) : undefined)).find(Boolean);

test("a session VS Code ran keeps its permission mode when the broker runs its turn on, or when the settings start in another", async (c) => {
  const settings = path.join(home, ".claude", "settings.json");
  c.after(() => fs.rmSync(settings, { force: true }));
  const t = await setup();
  const cases: [boolean, string, string | undefined, string | undefined][] = [
    [true, "plan", undefined, "plan"],
    [true, "default", undefined, "default"],
    [true, "default", "acceptEdits", "default"],
    [true, "bypassPermissions", undefined, undefined],
    [true, "dontAsk", "plan", undefined],
    [false, "plan", undefined, "plan"],
    [false, "plan", "plan", undefined],
    [false, "default", undefined, undefined],
    [false, "default", "acceptEdits", "default"],
    [false, "acceptEdits", "plan", "acceptEdits"],
    [false, "auto", "bypassPermissions", "auto"],
    [false, "bypassPermissions", undefined, undefined],
    [false, "dontAsk", "plan", undefined],
  ];
  for (const [i, [left, mode, usual, want]] of cases.entries()) {
    const name = `${left ? "left" : "closed"} in ${mode}, settings ${usual ?? "without one"}`;
    fs.writeFileSync(settings, JSON.stringify(usual ? { permissions: { defaultMode: usual } } : {}));
    const id = `2b3c4d5e-0000-4000-8000-0000000000${(16 + i).toString(16)}`;
    transcript(id);
    await t.m.setMode(id, "acceptEdits");
    await t.m.setThinking(id, false);
    const v = await vscodeTurn(t, id, left, mode);
    await until(() => t.m.startSettings(id) === undefined, `${name}: the phone's go once VS Code has the session`);
    for (let n = 0; n < 100 && (await t.m.snapshot(id)).state.permissionMode !== mode; n++) await later(20);
    v.leave();
    await until(() => !t.m.isControlled(id), "VS Code's session ends");
    assert.deepEqual(t.m.startSettings(id), want && { mode: want }, name);
  }
  const first = "2b3c4d5e-0000-4000-8000-000000000010";
  await until(() => startsOf(first).length === 1, "the broker resumes the first", 3000);
  assert.equal(modeOf(startsOf(first)[0]), "plan");
});

test("a session VS Code opened without running it goes on as it did on the phone", async () => {
  const t = await setup();
  const id = "2b3c4d5e-0000-4000-8000-000000000020";
  transcript(id);
  await t.m.setMode(id, "plan");
  await t.m.setThinking(id, false);
  await t.m.setEffort(id, "low");
  const w = await t.connect({ sessionId: id });
  await until(() => t.m.isControlled(id), "VS Code's session is attached");
  w.send({ t: "out", m: { type: "control_response", response: { subtype: "success", request_id: "init-1", response: { models: [], current_permission_mode: "acceptEdits" } } } });
  for (let i = 0; i < 100 && (await t.m.snapshot(id)).state.permissionMode !== "acceptEdits"; i++) await later(20);
  assert.equal((await t.m.snapshot(id)).state.permissionMode, "acceptEdits", "VS Code opened it in a mode of its own");
  assert.deepEqual(new SessionManager(t.cfg).startSettings(id), { mode: "plan", effort: "low", thinking: false }, "a broker that starts meanwhile knows them too");
  w.send({ t: "exit", code: 0, signal: null, hostLeft: true, running: false });
  w.sock.end();
  await until(() => !t.m.isControlled(id), "VS Code's session ends");
  assert.deepEqual(t.m.startSettings(id), { mode: "plan", effort: "low", thinking: false });
});

test("a permission mode chosen on the phone for a session resting in VS Code holds when VS Code closes without a turn", async () => {
  const t = await setup();
  const id = "2b3c4d5e-0000-4000-8000-000000000021";
  transcript(id);
  const w = await t.connect({ sessionId: id });
  await until(() => t.m.isControlled(id), "VS Code's session is attached");
  const set = t.m.setMode(id, "plan");
  const asked = await w.wait((f) => f.t === "to_cli" && ((f.m as Msg).request as Msg | undefined)?.subtype === "set_permission_mode", "the request");
  w.send({ t: "reply", m: { type: "control_response", response: { subtype: "success", request_id: (asked.m as Msg).request_id, response: { mode: "plan" } } } });
  await set;
  w.send({ t: "exit", code: 0, signal: null, hostLeft: false, running: false });
  w.sock.end();
  await until(() => !t.m.isControlled(id), "VS Code's session ends");
  assert.deepEqual(t.m.startSettings(id), { mode: "plan" });
});

test("a permission mode VS Code changes to after one chosen on the phone holds, without a turn too", async () => {
  const t = await setup();
  const id = "2b3c4d5e-0000-4000-8000-000000000022";
  transcript(id);
  const w = await t.connect({ sessionId: id });
  await until(() => t.m.isControlled(id), "VS Code's session is attached");
  const set = t.m.setMode(id, "acceptEdits");
  const asked = await w.wait((f) => f.t === "to_cli" && ((f.m as Msg).request as Msg | undefined)?.subtype === "set_permission_mode", "the request");
  w.send({ t: "reply", m: { type: "control_response", response: { subtype: "success", request_id: (asked.m as Msg).request_id, response: { mode: "acceptEdits" } } } });
  await set;
  w.send({ t: "out", m: { type: "system", subtype: "status", status: null, permissionMode: "plan" } });
  w.send({ t: "exit", code: 0, signal: null, hostLeft: false, running: false });
  w.sock.end();
  await until(() => !t.m.isControlled(id), "VS Code's session ends");
  assert.deepEqual(t.m.startSettings(id), { mode: "plan" });
});

test("a mode chosen on the phone stays chosen where it is the settings' own, and leaves Thinking off as it was chosen", async () => {
  const id = "2b3c4d5e-0000-4000-8000-000000000025";
  transcript(id);
  const before = await setup();
  await before.m.setThinking(id, false);
  const first = await before.connect({ sessionId: id, wpid: 41 });
  await until(() => before.m.isControlled(id), "VS Code's session is attached");
  const set = before.m.setMode(id, "default");
  const asked = await first.wait((f) => f.t === "to_cli" && ((f.m as Msg).request as Msg | undefined)?.subtype === "set_permission_mode", "the request");
  first.send({ t: "reply", m: { type: "control_response", response: { subtype: "success", request_id: (asked.m as Msg).request_id, response: { mode: "default" } } } });
  await set;
  fs.writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify({ permissions: { defaultMode: "default" } }));
  first.sock.destroy();
  await until(() => !before.m.isControlled(id), "the link is lost");
  const t = await setup();
  const w = await t.connect({ sessionId: id, wpid: 41 });
  await until(() => t.m.isControlled(id), "VS Code's session is attached");
  w.send({ t: "in", m: { type: "control_request", request_id: "h1", request: { subtype: "set_permission_mode", mode: "plan" } } });
  w.send({ t: "exit", code: 0, signal: null, hostLeft: false, running: false });
  w.sock.end();
  await until(() => !t.m.isControlled(id), "VS Code's session ends");
  fs.rmSync(path.join(home, ".claude", "settings.json"));
  assert.deepEqual(t.m.startSettings(id), { thinking: false, mode: "plan" });
});

test("so it does over a lost link and a new broker, and another VS Code tab that only opens the session changes nothing", async () => {
  const id = "2b3c4d5e-0000-4000-8000-000000000023";
  transcript(id);
  const before = await setup();
  const first = await before.connect({ sessionId: id, wpid: 41 });
  await until(() => before.m.isControlled(id), "VS Code's session is attached");
  const set = before.m.setMode(id, "acceptEdits");
  const asked = await first.wait((f) => f.t === "to_cli" && ((f.m as Msg).request as Msg | undefined)?.subtype === "set_permission_mode", "the request");
  first.send({ t: "reply", m: { type: "control_response", response: { subtype: "success", request_id: (asked.m as Msg).request_id, response: { mode: "acceptEdits" } } } });
  await set;
  first.sock.destroy();
  await until(() => !before.m.isControlled(id), "the link is lost");
  const t = await setup();
  const visit = async (wpid: number, permissionMode: string) => {
    const w = await t.connect({ sessionId: id, wpid });
    await until(() => t.m.isControlled(id), "VS Code's session is attached");
    w.send({ t: "out", m: { type: "system", subtype: "status", status: null, permissionMode } });
    w.send({ t: "exit", code: 0, signal: null, hostLeft: false, running: false });
    w.sock.end();
    await until(() => !t.m.isControlled(id), "VS Code's session ends");
    return t.m.startSettings(id);
  };
  assert.deepEqual(await visit(41, "plan"), { mode: "plan" });
  assert.deepEqual(await visit(42, "acceptEdits"), { mode: "plan" });
});

test("a VS Code tab that ran here and closes before a new broker has read its conversation goes on in the permission mode it tells", async () => {
  const id = "2b3c4d5e-0000-4000-8000-000000000024";
  const init = (permissionMode: string) => ({ t: "out", m: { type: "system", subtype: "init", session_id: id, permissionMode } });
  const gone = (m: InstanceType<typeof SessionManager>) => until(() => !m.isControlled(id), "VS Code's session ends");
  transcript(id);
  const before = await setup();
  const first = await before.connect({ sessionId: id, wpid: 41 });
  first.send(init("plan"));
  for (let i = 0; i < 250 && !(await before.m.snapshot(id)).state.busy; i++) await later(20);
  first.sock.destroy();
  await gone(before.m);
  const t = await setup();
  const reads = (t.m as unknown as { attachReads: { run: (key: string, job: () => Promise<unknown>) => Promise<unknown> } }).attachReads;
  let read = () => {};
  const held = new Promise<void>((r) => (read = r));
  let done: Promise<unknown> = Promise.resolve();
  const run = reads.run.bind(reads);
  reads.run = (key, job) => (done = held.then(() => run(key, job)));
  const again = await t.connect({ sessionId: id, wpid: 41 });
  await until(() => t.m.isControlled(id), "VS Code's session is attached");
  again.send(init("plan"));
  again.send({ t: "in", m: { type: "control_request", request_id: "h1", request: { subtype: "set_permission_mode", mode: "acceptEdits" } } });
  again.send({ t: "exit", code: 0, signal: null, hostLeft: false, running: false });
  again.sock.end();
  await gone(t.m);
  assert.deepEqual(t.m.startSettings(id), { mode: "acceptEdits" });
  read();
  await done;
  await later(20);
  assert.deepEqual(t.m.startSettings(id), { mode: "acceptEdits" });
});

test("a phone turn handed to a VS Code that leaves before it has the session goes on here in its permission mode", async () => {
  const t = await setup();
  const s = await phoneTurn(t.m, "HOLD");
  transcript(s.id);
  await s.setMode("plan");
  const end = s.close.bind(s);
  s.close = async (...a) => {
    w.sock.destroy();
    await later(100);
    await end(...a);
  };
  const w = await t.connect({ sessionId: s.id, claim: s.id });
  await until(() => startsOf(s.id).length === 2, "the broker runs the turn on");
  assert.equal(modeOf(startsOf(s.id)[1]), "plan");
});

test("VS Code opening the session within the wait runs the turn on itself, and the broker does not", async () => {
  const t = await setup();
  const id = "1a2b3c4d-0000-4000-8000-00000000000b";
  const v = await vscodeTurn(t, id);
  v.leave();
  await until(() => !t.m.isControlled(id), "VS Code's session ends");
  const again = await t.connect({ sessionId: id, claim: id });
  const ok = await again.wait((f) => f.t === "claim_ok", "claim answer");
  assert.deepEqual([ok.continue, ok.notice], [true, undefined]);
  await later(600);
  assert.equal(startsOf(id).length, 0);
});

test("a turn stopped before VS Code closed, or with the setting off, does not go on", async () => {
  const stopped = await setup();
  const a = "1a2b3c4d-0000-4000-8000-00000000000c";
  (await vscodeTurn(stopped, a, false)).leave();
  await until(() => !stopped.m.isControlled(a), "VS Code's session ends");
  assert.equal((await stopped.m.snapshot(a)).state.closedReason, "vscode_closed");

  const off = await setup({ continueAfterVscode: false });
  const b = "1a2b3c4d-0000-4000-8000-00000000000d";
  (await vscodeTurn(off, b)).leave();
  await until(() => !off.m.isControlled(b), "VS Code's session ends");
  assert.equal((await off.m.snapshot(b)).state.closedReason, "vscode_closed");
  await later(600);
  assert.equal(startsOf(a).length + startsOf(b).length, 0);
});

test("a phone message within the wait starts the turn on at once, with the message", async () => {
  const t = await setup();
  const id = "1a2b3c4d-0000-4000-8000-00000000000e";
  (await vscodeTurn(t, id)).leave();
  await until(() => !t.m.isControlled(id), "VS Code's session ends");
  await t.m.send(id, "hi");
  await until(() => recorded().some((r) => r.user === "hi"), "the message reaches Claude Code");
  assert.equal((startsOf(id)[0].env as Msg).CLAUDE_CODE_RESUME_INTERRUPTED_TURN, "1");
  await later(600);
  assert.equal(startsOf(id).length, 1, "started once");
});

test("a turn that ran on too often is not run again, and ends as closed in VS Code", async () => {
  const t = await setup();
  const id = "1a2b3c4d-0000-4000-8000-00000000000f";
  const v = await vscodeTurn(t, id);
  assert.equal(t.m.turns.take(id), true);
  t.m.turns.cut(id, 1);
  assert.equal(t.m.turns.take(id), true);
  t.m.turns.cut(id, 1);
  v.leave();
  await until(() => !t.m.isControlled(id), "VS Code's session ends");
  for (let i = 0; i < 100 && (await t.m.snapshot(id)).state.closedReason !== "vscode_closed"; i++) await later(20);
  assert.equal((await t.m.snapshot(id)).state.closedReason, "vscode_closed");
  assert.equal(t.m.isControlled(id), false);
});
