import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import Fastify from "fastify";
import { tempDir } from "./helpers.ts";

// The manager reads ~/.claude and keeps its marks in the state folder of a home of the test's own.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-home-"));
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
process.env.CCRC_STATE_DIR = path.join(home, "state");
fs.mkdirSync(path.join(home, ".claude", "sessions"), { recursive: true });

const { SessionManager } = await import("../src/sessions/manager.ts");
const { projectDirName } = await import("../src/sessions/history.ts");
const { registerSearch } = await import("../src/routes/search.ts");
const { Hub } = await import("../src/hub.ts");
const { Uploads } = await import("../src/uploads.ts");
const { Notifier } = await import("../src/push/rules.ts");
const { DEFAULT_PREFS } = await import("../src/push/types.ts");
const { LinkServer } = await import("../src/link/server.ts");
const { LineSplitter, parseLine } = await import("../src/link/lines.ts");
type Audit = import("../src/audit.ts").Audit;
type Leases = import("../src/lease.ts").Leases;
type ServerMsg = import("../src/protocol.ts").ServerMsg;
type Summary = import("../src/protocol.ts").SessionSummary;

const app = path.join(home, "work", "app");
const lib = path.join(home, "work", "lib");
const tree = path.join(app, ".claude", "worktrees", "feat");
const config = { host: "127.0.0.1", port: 0, allowedDevices: [], allowLocal: true, roots: [path.join(home, "work")], leaseIdleMinutes: 1, sessionIdleMinutes: 1 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const nextId = () => `6e6e6e6e-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const saved = (name: string) => {
  const file = path.join(home, "state", name);
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, number>) : {};
};

after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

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

async function until<T>(fn: () => T | undefined | false, what: string, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw Error(`timed out: ${what}`);
    await sleep(20);
  }
}

// A stopped session's transcript with one exchange, in the project folder of cwd.
function transcript(sessionId: string, cwd: string): string {
  const file = path.join(home, ".claude", "projects", projectDirName(cwd), `${sessionId}.jsonl`);
  const base = { sessionId, cwd, isSidechain: false, userType: "external", version: "2.1.332" };
  const u = `${sessionId.slice(0, 8)}-1111-4000-8000-000000000001`;
  const rows = [
    { ...base, type: "user", uuid: u, parentUuid: null, timestamp: "2026-12-06T01:00:00Z", message: { role: "user", content: "질문" } },
    {
      ...base,
      type: "assistant",
      uuid: `${sessionId.slice(0, 8)}-1111-4000-8000-000000000002`,
      parentUuid: u,
      timestamp: "2026-12-06T01:00:01Z",
      message: { id: "msg_1", role: "assistant", model: "fake", type: "message", content: [{ type: "text", text: "답" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } },
    },
  ];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r) + "\n").join(""));
  return file;
}

function setup(t: { after: (fn: () => unknown) => void }) {
  const logged: [string, Record<string, unknown>][] = [];
  const audit = { log: (event: string, detail: Record<string, unknown>) => logged.push([event, detail]) } as unknown as Audit;
  const manager = new SessionManager(config, audit);
  manager.windowProbe = async () => undefined;
  const leases = Object.assign(new EventEmitter(), { validate: () => true }) as unknown as Leases;
  const hub = new Hub(manager, leases, audit, new Uploads(fs.mkdtempSync(path.join(home, "up-"))));
  const ws = new FakeSocket();
  hub.attach(ws as never, "phone", "token");
  let seq = 0;
  // A call as the phone makes it, about a session or with `cwd` about a folder, answered with its call_result.
  const ask = async (target: { sessionId: string } | { cwd: string }, op: string, args: Record<string, unknown>) => {
    const id = ++seq;
    ws.emit("message", JSON.stringify({ t: "call", id, ...target, op, args }));
    return until(() => ws.sent.find((m): m is Extract<ServerMsg, { t: "call_result" }> => m.t === "call_result" && m.id === id), `${op} answered`);
  };
  let changed = 0;
  manager.on("changed", () => changed++);
  t.after(async () => {
    hub.close();
    await manager.closeAll();
  });
  const marks = async () => Object.fromEntries((await manager.list()).map((s) => [s.id, [s.hidden, s.folderHidden]]));
  return { manager, ask, marks, logged, changed: () => changed };
}

test("the phone hides a session or shows it again, unrecorded; a session whose transcript is gone is forgotten", async (t) => {
  const { manager, ask, marks, logged, changed } = setup(t);
  const sid = nextId();
  const other = nextId();
  const file = transcript(sid, app);
  transcript(other, app);
  const before = changed();
  assert.deepEqual((await ask({ sessionId: sid }, "hide", { hidden: true })).data, { hidden: true });
  assert.deepEqual((await marks())[sid], [true, undefined]);
  assert.deepEqual((await marks())[other], [undefined, undefined], "its folder is not hidden");
  assert.ok(changed() > before, "the list is told");
  assert.ok(sid in saved("hidden.json"), "kept for the next broker");
  assert.equal((await ask({ sessionId: sid }, "hide", { hidden: "yes" })).error, "invalid request");
  assert.equal((await ask({ sessionId: nextId() }, "hide", { hidden: true })).error, "unknown session");
  assert.deepEqual((await ask({ sessionId: sid }, "hide", { hidden: false })).data, { hidden: false });
  assert.deepEqual((await marks())[sid], [undefined, undefined]);
  await ask({ sessionId: sid }, "hide", { hidden: true });
  fs.rmSync(file);
  manager.pruneArchived();
  assert.ok(!(sid in saved("hidden.json")));
  assert.deepEqual(logged, [], "nothing goes to the audit log");
});

test("a hidden folder hides every session grouped under it, a worktree's and those to come too, and only a known one is hidden", async (t) => {
  const { ask, marks, logged } = setup(t);
  const [a, w, l] = [nextId(), nextId(), nextId()];
  transcript(a, app);
  transcript(w, tree);
  transcript(l, lib);
  assert.deepEqual((await ask({ cwd: app }, "hide", { hidden: true })).data, { hidden: true });
  const m = await marks();
  assert.deepEqual([m[a], m[w], m[l]], [
    [undefined, true],
    [undefined, true],
    [undefined, undefined],
  ]);
  assert.deepEqual(Object.keys(saved("hidden-folders.json")), [app]);
  assert.equal((await ask({ cwd: app }, "hide", {})).error, "invalid request");
  assert.equal((await ask({ cwd: path.join(home, "work", "none") }, "hide", { hidden: true })).error, "unknown folder");
  assert.deepEqual((await ask({ cwd: path.join(home, "work", "none") }, "hide", { hidden: false })).data, { hidden: false }, "clearing what is not there");
  assert.equal((await ask({ cwd: tree }, "hide", { hidden: true })).error, "unknown folder", "a worktree goes with its repository");

  // A broker started later reads the mark, also for a session made after it.
  const later = nextId();
  transcript(later, app);
  const next = setup(t);
  assert.deepEqual((await next.marks())[later], [undefined, true]);
  assert.deepEqual((await next.ask({ cwd: app }, "hide", { hidden: false })).data, { hidden: false });
  assert.deepEqual((await next.marks())[later], [undefined, undefined]);
  assert.deepEqual(saved("hidden-folders.json"), {});
  assert.deepEqual([...logged, ...next.logged], [], "nothing goes to the audit log");
});

test("a folder's marks go once no session is listed in it, and stay while one is", async (t) => {
  const keep = path.join(home, "work", "keep");
  const gone = path.join(home, "work", "gone");
  const [k, g] = [nextId(), nextId()];
  transcript(k, keep);
  const file = transcript(g, gone);
  const { ask } = setup(t);
  for (const cwd of [keep, gone]) {
    await ask({ cwd }, "hide", { hidden: true });
    await ask({ cwd }, "mute", { muted: true });
  }
  assert.deepEqual(Object.keys(saved("hidden-folders.json")).sort(), [gone, keep].sort());
  assert.deepEqual(Object.keys(saved("muted-folders.json")).sort(), [gone, keep].sort());
  fs.rmSync(file);
  const { manager } = setup(t);
  manager.pruneArchived();
  await until(() => !(gone in saved("hidden-folders.json")) && !(gone in saved("muted-folders.json")), "the folder without sessions leaves");
  assert.ok(keep in saved("hidden-folders.json") && keep in saved("muted-folders.json"));
});

test("a folder's notifications off mute every session grouped under it, those to come too, beside each session's own mark", async (t) => {
  const { manager, ask, logged } = setup(t);
  const [a, w, l] = [nextId(), nextId(), nextId()];
  transcript(a, app);
  transcript(w, tree);
  transcript(l, lib);
  const flags = async () => Object.fromEntries((await manager.list()).filter((s) => [a, w, l].includes(s.id)).map((s) => [s.id, [s.muted, s.folderMuted]]));
  await manager.list();
  assert.deepEqual((await ask({ cwd: app }, "mute", { muted: true })).data, { muted: true });
  assert.deepEqual(await flags(), { [a]: [undefined, true], [w]: [undefined, true], [l]: [undefined, undefined] });
  assert.deepEqual([manager.isMuted(a), manager.isMuted(w), manager.isMuted(l)], [true, true, false]);
  assert.ok(app in saved("muted-folders.json"), "kept for the next broker");
  assert.equal((await ask({ cwd: app }, "mute", { muted: 1 })).error, "invalid request");
  assert.equal((await ask({ cwd: path.join(home, "work", "none") }, "mute", { muted: true })).error, "unknown folder");

  await ask({ sessionId: a }, "mute", { muted: true });
  assert.deepEqual((await flags())[a], [true, true], "its own mark stands beside the folder's");
  await ask({ cwd: app }, "mute", { muted: false });
  assert.deepEqual(await flags(), { [a]: [true, undefined], [w]: [undefined, undefined], [l]: [undefined, undefined] });
  assert.deepEqual([manager.isMuted(a), manager.isMuted(w)], [true, false], "the folder on again leaves the session's own mark");
  await ask({ sessionId: a }, "mute", { muted: false });

  // A session made after its folder was muted, as a broker started later lists it.
  await ask({ cwd: app }, "mute", { muted: true });
  const later = nextId();
  transcript(later, app);
  const next = setup(t);
  assert.deepEqual((await next.manager.list()).find((s) => s.id === later)?.folderMuted, true);
  assert.equal(next.manager.isMuted(later), true);
  await next.ask({ cwd: app }, "mute", { muted: false });
  assert.deepEqual([...logged, ...next.logged], [], "nothing goes to the audit log");
});

test("Claude's notification from a session of a muted folder goes nowhere, one from another folder goes", async (t) => {
  const { manager, ask } = setup(t);
  const [a, l] = [nextId(), nextId()];
  transcript(a, app);
  transcript(l, lib);
  await manager.list();
  await ask({ cwd: app }, "mute", { muted: true });
  const sub = { endpoint: "https://push.example.com/1", keys: { p256dh: "", auth: "" }, device: "phone", createdAt: 0, prefs: { ...DEFAULT_PREFS } };
  const notifier = new Notifier(manager, { isWatching: () => false, remoteActivity: () => undefined } as never, {
    subscriptions: () => [sub],
    deliver: () => {},
    timing: { ownedMs: 10, secondMs: 2, recheckMs: 20, doneMs: 15, retryMs: [10], recentMs: 150 },
    log: () => {},
  });
  assert.equal(notifier.claudeCall(a, "toolu_l1a", "끝"), "off");
  assert.equal(notifier.claudeCall(l, "toolu_l1b", "끝"), "sent");
  notifier.close();
  await ask({ cwd: app }, "mute", { muted: false });
});

class FakeWrapper {
  frames: Record<string, unknown>[] = [];
  sock: net.Socket;
  constructor(sock: net.Socket) {
    this.sock = sock;
    const split = new LineSplitter((line) => {
      const f = parseLine(line);
      if (f) this.frames.push(f);
    });
    sock.on("data", (c: Buffer) => split.push(c));
  }
  send(frame: Record<string, unknown>): void {
    this.sock.write(JSON.stringify(frame) + "\n");
  }
}

test("a wrapper whose session's folder is muted hears that Claude's notifications reach no device, and again when it is not", async (t) => {
  const { manager, ask } = setup(t);
  const sid = nextId();
  transcript(sid, tree);
  await manager.list();
  const server = new LinkServer(path.join(tempDir("ccrc-link-"), "link.sock"));
  t.after(() => server.close());
  server.on("link", (link) => manager.attachLink(link));
  await server.listen();
  const sock = net.createConnection(server.socketPath);
  await new Promise((r) => sock.once("connect", r));
  t.after(() => sock.destroy());
  const w = new FakeWrapper(sock);
  const pushFrames = () => w.frames.filter((f) => f.t === "claude_push").map((f) => [f.on, f.watching]);
  manager.setClaudePush(true);
  w.send({ t: "hello", v: 1, wpid: 1, cwd: tree, args: ["--resume", sid], sessionId: sid, caps: ["claude_push"] });
  await until(() => pushFrames().length === 1, "told at hello");
  await ask({ cwd: app }, "mute", { muted: true });
  await until(() => pushFrames().length === 2, "told as its folder is muted");
  await ask({ cwd: app }, "mute", { muted: false });
  await until(() => pushFrames().length === 3, "and as it is not");
  assert.deepEqual(pushFrames(), [
    [true, false],
    [false, false],
    [true, false],
  ]);
});

test("a wrapper that says hello before the broker has listed any session still hears its session's folder is muted", async (t) => {
  const first = setup(t);
  const sid = nextId();
  transcript(sid, app);
  await first.ask({ cwd: app }, "mute", { muted: true });
  // A broker just started, as wrappers come back to it: nothing has listed sessions yet.
  const manager = new SessionManager(config);
  manager.windowProbe = async () => undefined;
  t.after(async () => {
    await manager.setFolderMuted(app, false);
    await manager.closeAll();
  });
  const server = new LinkServer(path.join(tempDir("ccrc-link-"), "link.sock"));
  t.after(() => server.close());
  server.on("link", (link) => manager.attachLink(link));
  await server.listen();
  const sock = net.createConnection(server.socketPath);
  await new Promise((r) => sock.once("connect", r));
  t.after(() => sock.destroy());
  const w = new FakeWrapper(sock);
  const lastOn = () => w.frames.filter((f) => f.t === "claude_push").at(-1)?.on;
  manager.setClaudePush(true);
  w.send({ t: "hello", v: 1, wpid: 1, cwd: app, args: ["--resume", sid], sessionId: sid, caps: ["claude_push"] });
  await until(() => lastOn() === false, "told its folder mutes it");
  await manager.setFolderMuted(app, false);
  await until(() => lastOn() === true, "and that it no longer does");
});

test("search leaves hidden sessions out, by themselves or with their folder", async () => {
  const s = (id: string, title: string, extra: Partial<Summary> = {}): Summary => ({ id, title, cwd: app, lastModified: 1, state: "inactive", ...extra });
  const [a, b, c] = [nextId(), nextId(), nextId()];
  const server = Fastify();
  const deps = { manager: { list: async () => [s(a, "찾을 이름 하나"), s(b, "찾을 이름 둘", { hidden: true }), s(c, "찾을 이름 셋", { folderHidden: true })] }, requireAuth: async () => {} };
  await registerSearch(server, deps as never);
  const r = await server.inject({ method: "POST", url: "/api/search", payload: { q: "찾을 이름" } });
  assert.deepEqual(
    (r.json() as { results: { id: string }[] }).results.map((x) => x.id),
    [a],
  );
  await server.close();
});
