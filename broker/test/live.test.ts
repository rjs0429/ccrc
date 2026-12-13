import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { liveProcesses, startTime, terminalOf } from "../src/sessions/live.ts";
import { tempDir } from "./helpers.ts";

const A = "11111111-2222-4333-8444-555555555555";
const B = "22222222-3333-4444-8555-666666666666";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A registry file as Claude Code writes it, of this test process unless `pid` says otherwise.
function entry(sessionId: string, pid = process.pid, more: Record<string, unknown> = {}): string {
  return JSON.stringify({ pid, sessionId, cwd: "/home/user/app", procStart: startTime(pid), entrypoint: "cli", status: "waiting", waitingFor: "permission prompt", ...more });
}

const ids = (dir: string) =>
  liveProcesses({ dir })
    .map((l) => [l.sessionId, l.status, l.waitingFor])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));

test("a registry file caught half written reads as it did before, until it is whole again", () => {
  const dir = tempDir("ccrc-live-");
  const file = path.join(dir, "a.json");
  fs.writeFileSync(file, entry(A));
  fs.writeFileSync(path.join(dir, "b.json"), entry(B, process.pid, { status: "busy" }));
  assert.deepEqual(ids(dir), [
    [A, "waiting", "permission"],
    [B, "busy", undefined],
  ]);
  const whole = entry(A, process.pid, { status: "idle" });
  for (const part of ["", whole.slice(0, 20), whole.slice(0, -1)]) {
    fs.writeFileSync(file, part);
    assert.deepEqual(ids(dir), [
      [A, "waiting", "permission"],
      [B, "busy", undefined],
    ], JSON.stringify(part));
  }
  fs.writeFileSync(file, whole);
  assert.deepEqual(ids(dir)[0], [A, "idle", undefined]);
});

test("a registry file that goes away takes what it said with it", () => {
  const dir = tempDir("ccrc-live-");
  const file = path.join(dir, "a.json");
  fs.writeFileSync(file, entry(A));
  assert.equal(liveProcesses({ dir }).length, 1);
  fs.rmSync(file);
  assert.equal(liveProcesses({ dir }).length, 0);
  fs.writeFileSync(file, "{");
  assert.equal(liveProcesses({ dir }).length, 0);
});

test("a whole file of no running process, or of another shape, also ends what the file said before", () => {
  const dir = tempDir("ccrc-live-");
  const file = path.join(dir, "a.json");
  for (const other of [entry(A, process.pid, { procStart: "1" }), JSON.stringify({ sessionId: A }), "null"]) {
    fs.writeFileSync(file, entry(A));
    assert.equal(liveProcesses({ dir }).length, 1);
    fs.writeFileSync(file, other);
    assert.equal(liveProcesses({ dir }).length, 0, other);
    fs.writeFileSync(file, "{");
    assert.equal(liveProcesses({ dir }).length, 0, other);
  }
});

test("what a half-written file said before holds only while its process runs", async (t) => {
  const child = spawn("sleep", ["30"], { stdio: "ignore" });
  t.after(() => child.kill("SIGKILL"));
  for (let waited = 0; waited < 4000 && startTime(child.pid!) === undefined; waited += 20) await sleep(20);
  const dir = tempDir("ccrc-live-");
  const file = path.join(dir, "child.json");
  fs.writeFileSync(file, entry(A, child.pid!));
  assert.deepEqual(liveProcesses({ dir }).map((l) => l.pid), [child.pid]);
  fs.writeFileSync(file, "");
  assert.deepEqual(liveProcesses({ dir }).map((l) => l.pid), [child.pid]);
  const gone = new Promise((r) => child.once("exit", r));
  child.kill("SIGKILL");
  await gone;
  assert.equal(liveProcesses({ dir }).length, 0);
});

test("a file of a process that ended is read again only once it changes; a running one's is read each time", (t) => {
  const dir = tempDir("ccrc-live-");
  const file = path.join(dir, "a.json");
  const self = `/proc/${process.pid}/stat`;
  fs.writeFileSync(file, entry(A, process.pid, { procStart: "1" }));
  const running = entry(A, process.pid, { status: "busy" });
  const opens = t.mock.method(fs, "openSync");
  const reads = t.mock.method(fs, "readFileSync");
  const readsOf = (f: string) => [...opens.mock.calls, ...reads.mock.calls].filter((c) => c.arguments[0] === f).length;
  for (let i = 0; i < 3; i++) assert.equal(liveProcesses({ dir }).length, 0);
  assert.deepEqual([readsOf(file), readsOf(self)], [1, 1], "the ended file once");
  // A new process with the same pid writes the file again.
  fs.writeFileSync(file, running);
  for (let i = 0; i < 3; i++) assert.deepEqual(ids(dir), [[A, "busy", undefined]]);
  assert.deepEqual([readsOf(file), readsOf(self)], [4, 4], "the running file each time");
  fs.writeFileSync(file, entry(B, 2 ** 22 + 1));
  for (let i = 0; i < 2; i++) assert.equal(liveProcesses({ dir }).length, 0);
  assert.equal(readsOf(file), 5, "a pid no process has");
});

test("a file whose process could not be looked up is read again the next time", (t) => {
  const dir = tempDir("ccrc-live-");
  fs.writeFileSync(path.join(dir, "a.json"), entry(A));
  const self = `/proc/${process.pid}/stat`;
  const real = fs.readFileSync;
  let fail = true;
  t.mock.method(fs, "readFileSync", (...args: Parameters<typeof fs.readFileSync>) => {
    if (fail && args[0] === self) {
      fail = false;
      throw Object.assign(new Error("too many open files"), { code: "EMFILE" });
    }
    return real(...args);
  });
  assert.equal(liveProcesses({ dir }).length, 0);
  assert.deepEqual(ids(dir), [[A, "waiting", "permission"]]);
});

test("a registry file that cannot be read for a while reads as before", { skip: process.getuid?.() === 0 }, (t) => {
  const dir = tempDir("ccrc-live-");
  const file = path.join(dir, "a.json");
  fs.writeFileSync(file, entry(A));
  assert.equal(liveProcesses({ dir }).length, 1);
  fs.chmodSync(file, 0);
  t.after(() => fs.chmodSync(file, 0o600));
  assert.deepEqual(ids(dir), [[A, "waiting", "permission"]]);
});

test("a FIFO named like a registry file is passed over at once, the files beside it read", (t) => {
  const dir = tempDir("ccrc-live-");
  fs.writeFileSync(path.join(dir, "a.json"), entry(A));
  const fifo = path.join(dir, "b.json");
  assert.equal(spawnSync("mkfifo", [fifo]).status, 0);
  // A writer late enough that a read waiting on the FIFO shows in the time it takes.
  const writer = spawn("sh", ["-c", `sleep 1.5; exec 3>"${fifo}"; echo '{}' >&3`], { stdio: "ignore" });
  t.after(() => writer.kill("SIGKILL"));
  const started = Date.now();
  assert.deepEqual(ids(dir), [[A, "waiting", "permission"]]);
  assert.ok(Date.now() - started < 1000, `${Date.now() - started} ms`);
});

test("the ccrc terminal of a process is the first CCRC_TERMINAL entry of its environment, and only a terminal id", () => {
  const dir = tempDir("ccrc-env-");
  const env = (name: string, ...entries: string[]) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, entries.join("\0"));
    return file;
  };
  assert.equal(terminalOf(0, env("plain", "PATH=/usr/bin", "CCRC_TERMINAL=0123456789ab", "HOME=/home/user", "")), "0123456789ab");
  assert.equal(terminalOf(0, env("first", "CCRC_TERMINAL=0123456789ab", "CCRC_TERMINAL=ba9876543210", "")), "0123456789ab");
  assert.equal(terminalOf(0, env("last", "A=1", "CCRC_TERMINAL=0123456789ab")), "0123456789ab", "the last entry without its NUL");
  assert.equal(terminalOf(0, env("inside", "X=CCRC_TERMINAL=0123456789ab", "CCRC_TERMINALS=0123456789ab", "")), undefined, "only an entry of that name");
  for (const bad of ["", "0123456789AB", "0123456789abc", "../../etc", "0123456789ab\n"]) {
    assert.equal(terminalOf(0, env("bad", "CCRC_TERMINAL=" + bad, "")), undefined, JSON.stringify(bad));
  }
  fs.writeFileSync(path.join(dir, "broken"), Buffer.from([0xff, 0x00, 0x43, 0x43, 0x52, 0xfe, 0x00]));
  assert.equal(terminalOf(0, path.join(dir, "broken")), undefined);
  assert.equal(terminalOf(0, path.join(dir, "missing")), undefined);
  assert.equal(terminalOf(2 ** 31), undefined, "a pid no process has");
});

test("a terminal session's process names the ccrc terminal it was started in, and nothing else of its environment", async (t) => {
  const child = spawn("sleep", ["30"], { stdio: "ignore", env: { PATH: process.env.PATH, CCRC_TERMINAL: "0123456789ab", SECRET_VALUE: "s3cr3t-in-env" } });
  t.after(() => child.kill("SIGKILL"));
  for (let waited = 0; waited < 4000 && startTime(child.pid!) === undefined; waited += 20) await sleep(20);
  const dir = tempDir("ccrc-live-");
  fs.writeFileSync(path.join(dir, "cli.json"), entry(A, child.pid!));
  fs.writeFileSync(path.join(dir, "vscode.json"), entry(B, child.pid!, { entrypoint: "claude-vscode" }));
  const found = liveProcesses({ dir });
  assert.deepEqual(found.map((l) => [l.sessionId, l.terminal]).sort(), [[A, "0123456789ab"], [B, undefined]]);
  assert.ok(!JSON.stringify(found).includes("s3cr3t"));
});
