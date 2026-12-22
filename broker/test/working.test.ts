import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { tempDir } from "./helpers.ts";

// The manager reads ~/.claude and starts the fake CLI.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-home-"));
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
process.env.CCRC_STATE_DIR = path.join(home, "state");
process.env.CCRC_CONFIG_DIR = path.join(home, "config");
process.env.CLAUDE_CODE_OAUTH_TOKEN = "oauth-from-the-service";
fs.mkdirSync(path.join(home, ".claude", "sessions"), { recursive: true });

const { BrokerSession } = await import("../src/sessions/broker-session.ts");
const { SessionManager } = await import("../src/sessions/manager.ts");
const { LinkServer } = await import("../src/link/server.ts");
const { askWorking, workingLines } = await import("../src/link/working.ts");

const cwd = path.join(home, "work");
fs.mkdirSync(cwd, { recursive: true });
const FAKE = new URL("./fixtures/fake-claude.mjs", import.meta.url).pathname;
const config = { host: "127.0.0.1", port: 0, allowedDevices: [], allowLocal: true, claudePath: FAKE, roots: [cwd], leaseIdleMinutes: 1, sessionIdleMinutes: 1, brokerSessions: "subscription" as const };

const servers: InstanceType<typeof LinkServer>[] = [];
const managers: InstanceType<typeof SessionManager>[] = [];
after(async () => {
  for (const m of managers) await m.closeAll();
  for (const s of servers) await s.close();
  fs.rmSync(home, { recursive: true, force: true });
});

const until = async (fn: () => boolean, label: string) => {
  for (let i = 0; i < 250 && !fn(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(fn(), label);
};

async function broker() {
  const m = new SessionManager(config);
  m.modelProbe = async () => [];
  m.windowProbe = async () => undefined;
  managers.push(m);
  const server = new LinkServer(path.join(tempDir("ccrc-link-"), "link.sock"));
  servers.push(server);
  server.on("link", (link) => m.attachLink(link));
  await server.listen();
  return { m, socket: server.socketPath };
}

test("a command on this machine learns which broker sessions are at work: answering, waiting for an answer, or running a task", async () => {
  const { m, socket } = await broker();
  assert.deepEqual(await askWorking(socket), []);

  const resting = await m.create(cwd, {});
  resting.send("hello");
  await until(() => resting.builder.items.some((i) => i.kind === "assistant"), "the first turn ends");
  await until(() => !resting.busy, "it rests");
  const holding = await m.create(cwd, {});
  holding.send("HOLD");
  await until(() => holding.busy, "a turn under way");
  const asking = await m.create(cwd, {});
  asking.send("ASK");
  await until(() => asking.pending.size === 1, "a permission request");
  const background = await m.create(cwd, {});
  background.send("BGIDLE");
  await until(() => !background.busy && background.tasks.running(), "a task left running in the background");

  const working = await askWorking(socket);
  assert.ok(working);
  const byId = new Map(working.map((s) => [s.id, s]));
  assert.equal(byId.has(resting.id), false, "a resting session is not at work");
  assert.deepEqual(byId.get(holding.id), { id: holding.id, ...(holding.title ? { title: holding.title } : {}), cwd, busy: true, requests: 0, tasks: 0 });
  assert.equal(byId.get(asking.id)?.requests, 1);
  assert.equal(byId.get(background.id)?.tasks, 1);
  assert.equal(working.length, 3);
});

test("a session with a job scheduled in it is at work and is not closed as idle until the job no longer counts", async (t) => {
  const { m, socket } = await broker();
  const s = await m.create(cwd, {});
  s.send("CRON");
  await until(() => s.builder.items.some((i) => i.kind === "assistant"), "the turn that schedules ends");
  await until(() => !s.busy, "it rests");
  assert.deepEqual(await askWorking(socket), [{ id: s.id, ...(s.title ? { title: s.title } : {}), cwd, busy: false, requests: 0, tasks: 0 }]);
  const sweep = async () => {
    s.lastActivity = Date.now() - 3600_000;
    await (m as unknown as { sweep(): Promise<void> }).sweep();
  };
  await sweep();
  assert.equal(s.closed, false);
  t.mock.timers.enable({ apis: ["Date"], now: s.scheduledUntil });
  assert.deepEqual(m.working(), []);
  await sweep();
  t.mock.timers.reset();
  assert.equal(s.closedReason, "idle");
});

test("scheduled jobs count from their result on, until they ran, were deleted or run out", (t) => {
  const start = Date.parse("2026-12-20T03:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const WEEK = 7 * 24 * 3600;
  const session = () => {
    const s = new BrokerSession("6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d", cwd);
    const on = (m: object) => (s as unknown as { onMessage(m: object): void }).onMessage(m);
    let n = 0;
    return {
      until: () => (s.scheduledUntil ? (s.scheduledUntil - start) / 1000 : 0),
      call: (name: string, input: object, content: string, more: object = {}, error = false, parent_tool_use_id: string | null = null) => {
        const id = `toolu_${++n}`;
        on({ type: "assistant", parent_tool_use_id, message: { content: [{ type: "tool_use", id, name, input }] } });
        on({ type: "user", parent_tool_use_id, message: { content: [{ type: "tool_result", tool_use_id: id, content, ...(error ? { is_error: true } : {}) }] }, ...more });
      },
      ran: (wakeup_source: string) => on({ type: "command_lifecycle", state: "started", command_uuid: "c1", wakeup_source }),
    };
  };
  const at = (s: number) => start + s * 1000;

  const wake = session();
  wake.call("ScheduleWakeup", { delaySeconds: 900, prompt: "/loop" }, "Next wakeup scheduled", { tool_use_result: { scheduledFor: at(960) } });
  assert.equal(wake.until(), 1020, "a minute past the time Claude Code tells");
  t.mock.timers.setTime(at(960));
  wake.ran("loop_wakeup");
  assert.equal(wake.until(), 0, "it ran");
  t.mock.timers.setTime(start);
  wake.call("ScheduleWakeup", { delaySeconds: 1200 }, "Next wakeup scheduled");
  assert.equal(wake.until(), 1260, "without a time told, the delay asked for");
  wake.call("ScheduleWakeup", { delaySeconds: 90_000 }, "Next wakeup scheduled");
  assert.equal(wake.until(), 3660, "which Claude Code keeps within an hour");
  wake.call("ScheduleWakeup", { stop: true }, "Loop stopped", { tool_use_result: { scheduledFor: 0, stopped: true } });
  assert.equal(wake.until(), 0);
  wake.call("ScheduleWakeup", { delaySeconds: 600 }, "The loop has run its longest", { tool_use_result: { scheduledFor: 0 } });
  assert.equal(wake.until(), 0, "nothing was scheduled");

  const cron = session();
  cron.call("CronCreate", { cron: "*/5 * * * *", prompt: "check" }, "Invalid cron", {}, true);
  assert.equal(cron.until(), 0, "a call that failed");
  cron.call("CronCreate", { cron: "*/5 * * * *", prompt: "check" }, "Scheduled recurring job a1b2c3d4 (Every 5 minutes).", {}, false, "toolu_agent");
  assert.equal(cron.until(), WEEK, "one a subagent made");
  cron.ran("schedule_wakeup");
  assert.equal(cron.until(), WEEK, "a repeating job goes on");
  cron.call("CronDelete", { id: "ffffffff" }, "No such job", {}, true);
  assert.equal(cron.until(), WEEK);
  cron.call("CronDelete", { id: "a1b2c3d4" }, "Cancelled job a1b2c3d4.");
  assert.equal(cron.until(), 0);

  const once = session();
  once.call("CronCreate", { cron: "30 3 20 12 *", prompt: "check", recurring: false }, "Scheduled one-shot task 0a0b0c0d", { tool_use_result: { id: "0a0b0c0d", recurring: false, nextFireAt: at(1800) } });
  once.call("CronCreate", { cron: "0 9 20 12 *", prompt: "check", recurring: false }, "Scheduled one-shot task 1a1b1c1d", { tool_use_result: { id: "1a1b1c1d", recurring: false, nextFireAt: at(21_600) } });
  t.mock.timers.setTime(at(1800));
  once.ran("schedule_wakeup");
  assert.equal(once.until(), WEEK, "the later one still waits");
  t.mock.timers.setTime(at(21_600));
  once.ran("schedule_wakeup");
  assert.equal(once.until(), 0);
  t.mock.timers.setTime(start);
  once.call("CronCreate", { cron: "30 3 20 12 *", prompt: "check", recurring: false }, "Scheduled one-shot task 2a2b2c2d");
  once.ran("schedule_wakeup");
  assert.equal(once.until(), 0, "one whose time was never told");
});

test("the jobs Claude Code lists as a turn ends count, and only those", async () => {
  const { m } = await broker();
  const s = await m.create(cwd, {});
  let turns = 0;
  const jobs = async (...crons: object[]) => {
    s.send(`JOBS ${JSON.stringify(crons)}`);
    turns++;
    await until(() => s.builder.items.filter((i) => i.kind === "assistant").length === turns && !s.busy, "the turn ends");
    return s.scheduledUntil;
  };
  const now = Date.now();
  const DAY = 24 * 3600_000;
  assert.ok((await jobs({ id: "a1b2c3d4", recurring: true, next_fire_at: now + 3600_000 })) >= now + 7 * DAY, "one a resumed session took up");
  assert.equal(await jobs({ id: "a1b2c3d4", recurring: true, next_fire_at: now + 20 * DAY }), now + 20 * DAY + 60_000, "until it is next due");
  assert.equal(await jobs({ id: "0a0b0c0d", recurring: false, loop: true, next_fire_at: now + 900_000 }), now + 960_000, "a wakeup");
  assert.equal(await jobs(), 0);
});

test("a broker that does not know the question, or a socket nobody listens on, gives no answer", async () => {
  const silent = new LinkServer(path.join(tempDir("ccrc-link-"), "link.sock"));
  servers.push(silent);
  await silent.listen();
  const started = Date.now();
  assert.equal(await askWorking(silent.socketPath, 200), undefined);
  assert.ok(Date.now() - started < 2000);
  assert.equal(await askWorking(path.join(tempDir(), "none.sock")), undefined);
});

test("a wrapper's link does not answer the question once it has said hello", async () => {
  const { socket } = await broker();
  const sock = net.createConnection(socket);
  await new Promise((r) => sock.once("connect", r));
  let data = "";
  sock.on("data", (c: Buffer) => (data += c.toString("utf8")));
  sock.write(JSON.stringify({ t: "hello", v: 1, wpid: 990003, cwd, args: [] }) + "\n");
  sock.write(JSON.stringify({ t: "ask_working" }) + "\n");
  await new Promise((r) => setTimeout(r, 200));
  assert.doesNotMatch(data, /"working"/);
  sock.destroy();
});

test("each session at work reads as one line: its name or the start of its id, its folder, and what it is doing", () => {
  assert.deepEqual(
    workingLines([
      { id: "0b7cf2a4-2f5e-4c39-9a51-3f1c2a9d8e11", title: "Release notes", cwd: "/home/user/app", busy: true, requests: 2, tasks: 1 },
      { id: "5f0e8a43-6a8b-4a0f-9f6e-2b7d7c1e9a10", cwd: "/home/user/api", busy: false, requests: 0, tasks: 3 },
    ]),
    ["  - Release notes (/home/user/app): answering, waiting for 2 answers, 1 task running", "  - 5f0e8a43 (/home/user/api): 3 tasks running"],
  );
});
