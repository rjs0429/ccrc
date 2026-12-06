import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import Fastify from "fastify";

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

test("a folder's mark goes once no session is listed in it, and stays while one is", async (t) => {
  const keep = path.join(home, "work", "keep");
  const gone = path.join(home, "work", "gone");
  const [k, g] = [nextId(), nextId()];
  transcript(k, keep);
  const file = transcript(g, gone);
  const { ask } = setup(t);
  await ask({ cwd: keep }, "hide", { hidden: true });
  await ask({ cwd: gone }, "hide", { hidden: true });
  assert.deepEqual(Object.keys(saved("hidden-folders.json")).sort(), [gone, keep].sort());
  fs.rmSync(file);
  const { manager } = setup(t);
  manager.pruneArchived();
  await until(() => !(gone in saved("hidden-folders.json")), "the folder without sessions leaves");
  assert.ok(keep in saved("hidden-folders.json"));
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
