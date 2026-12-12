import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// The manager reads ~/.claude, so the test runs against an empty home of its own.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-home-"));
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
process.env.CCRC_STATE_DIR = path.join(home, "state");
fs.mkdirSync(path.join(home, ".claude", "sessions"), { recursive: true });
after(() => fs.rmSync(home, { recursive: true, force: true }));

const { SessionManager } = await import("../src/sessions/manager.ts");
const { projectDirName } = await import("../src/sessions/history.ts");
const { Hub } = await import("../src/hub.ts");
const { Uploads } = await import("../src/uploads.ts");
type Leases = import("../src/lease.ts").Leases;
type Audit = import("../src/audit.ts").Audit;
type ServerMsg = import("../src/protocol.ts").ServerMsg;

const KEPT = "3c4d5e6f-7081-4293-a4b5-c6d7e8f90a1b";
const DELETED = "4d5e6f70-8192-43a4-b5c6-d7e8f90a1b2c";
const NEVER = "5e6f7081-92a3-44b5-86d7-e8f90a1b2c3d";
const work = path.join(home, "work");
const FAKE = new URL("./fixtures/fake-claude.mjs", import.meta.url).pathname;
const config = { host: "127.0.0.1", port: 0, allowedDevices: [], allowLocal: true, claudePath: FAKE, roots: [], leaseIdleMinutes: 1, sessionIdleMinutes: 1 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(work, { recursive: true });

function writeTranscript(sessionId: string, text: string): string {
  const dir = path.join(home, ".claude", "projects", projectDirName(work));
  fs.mkdirSync(dir, { recursive: true });
  const row = { sessionId, cwd: work, isSidechain: false, userType: "external", version: "2.1.346", type: "user", uuid: `${sessionId.slice(0, 8)}-0000-4000-8000-000000000001`, parentUuid: null };
  const file = path.join(dir, `${sessionId}.jsonl`);
  fs.writeFileSync(file, JSON.stringify({ ...row, timestamp: "2026-12-12T03:00:01.000Z", message: { role: "user", content: text } }) + "\n");
  return file;
}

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

test("a session listed before its transcript was deleted is unknown, as one never listed is, and leaves the list", async (t) => {
  const manager = new SessionManager(config);
  manager.windowProbe = async () => undefined;
  t.after(() => manager.closeAll());
  writeTranscript(KEPT, "kept");
  const file = writeTranscript(DELETED, "to be deleted");
  assert.deepEqual((await manager.list()).map((s) => s.id).sort(), [KEPT, DELETED].sort());
  fs.rmSync(file);
  await assert.rejects(manager.snapshot(DELETED), { message: "unknown session" });
  await assert.rejects(manager.snapshot(NEVER), { message: "unknown session" });
  assert.equal((await manager.snapshot(KEPT)).items.find((i) => i.kind === "user")?.text, "kept");
  assert.deepEqual((await manager.list()).map((s) => s.id), [KEPT]);
});

test("a phone that opens a deleted session hears it is unknown, about that session", async (t) => {
  const manager = new SessionManager(config);
  manager.windowProbe = async () => undefined;
  const leases = Object.assign(new EventEmitter(), { validate: () => true }) as unknown as Leases;
  const audit = { log: () => {} } as unknown as Audit;
  const hub = new Hub(manager, leases, audit, new Uploads(fs.mkdtempSync(path.join(home, "up-"))));
  const ws = new FakeSocket();
  hub.attach(ws as never, "phone", "token");
  t.after(async () => {
    hub.close();
    await manager.closeAll();
  });
  const file = writeTranscript(DELETED, "to be deleted");
  assert.ok((await manager.list()).some((s) => s.id === DELETED));
  fs.rmSync(file);
  ws.emit("message", JSON.stringify({ t: "view", sessionId: DELETED }));
  for (let i = 0; i < 100 && !ws.sent.some((m) => m.t === "error"); i++) await sleep(20);
  assert.deepEqual(
    ws.sent.filter((m) => m.t === "error" || m.t === "snapshot").map((m) => (m.t === "error" ? { t: m.t, message: m.message, sessionId: m.sessionId } : { t: m.t })),
    [{ t: "error", message: "unknown session", sessionId: DELETED }],
  );
});
