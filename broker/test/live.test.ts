import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { liveProcesses, startTime } from "../src/sessions/live.ts";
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

test("a registry file that cannot be read for a while reads as before", { skip: process.getuid?.() === 0 }, (t) => {
  const dir = tempDir("ccrc-live-");
  const file = path.join(dir, "a.json");
  fs.writeFileSync(file, entry(A));
  assert.equal(liveProcesses({ dir }).length, 1);
  fs.chmodSync(file, 0);
  t.after(() => fs.chmodSync(file, 0o600));
  assert.deepEqual(ids(dir), [[A, "waiting", "permission"]]);
});
