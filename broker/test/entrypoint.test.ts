import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// The manager reads ~/.claude and starts the fake CLI, which records its environment.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-home-"));
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
process.env.CCRC_STATE_DIR = path.join(home, "state");
const requests = path.join(home, "requests.jsonl");
process.env.FAKE_REQUESTS = requests;
delete process.env.CLAUDE_CODE_ENTRYPOINT;
delete process.env.CLAUDE_AGENT_SDK_CLIENT_APP;
delete process.env.CLAUDE_CODE_ARTIFACT;
delete process.env.CLAUDE_CODE_SEND_FEEDBACK;
fs.mkdirSync(path.join(home, ".claude", "sessions"), { recursive: true });

const { SessionManager } = await import("../src/sessions/manager.ts");
const { projectDirName } = await import("../src/sessions/history.ts");
const { liveProcesses, startTime } = await import("../src/sessions/live.ts");
const { probeModels } = await import("../src/sessions/broker-session.ts");
const { ENTRYPOINT, retagLine, retagTranscripts, sessionEnv } = await import("../src/sessions/entrypoint.ts");

const cwd = path.join(home, "work");
const projectDir = path.join(home, ".claude", "projects", projectDirName(cwd));
const FAKE = new URL("./fixtures/fake-claude.mjs", import.meta.url).pathname;
const config = { host: "127.0.0.1", port: 0, allowedDevices: [], allowLocal: true, claudePath: FAKE, roots: [cwd], leaseIdleMinutes: 1, sessionIdleMinutes: 1 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(projectDir, { recursive: true });
fs.mkdirSync(cwd, { recursive: true });

after(() => fs.rmSync(home, { recursive: true, force: true }));

// VS Code's session list (extension 2.1.296) drops a transcript when the first "entrypoint" in its first 64 KiB,
// or else the last one in its last 64 KiB, is an SDK one, or when its first row with a parentUuid is a daemon's.
const SDK = new Set(["sdk-cli", "sdk-ts", "sdk-py"]);
const WINDOW = 65536;
function fieldAt(text: string, key: string, last: boolean): string | undefined {
  let found: string | undefined;
  let foundAt = -1;
  for (const p of [`"${key}":"`, `"${key}": "`]) {
    for (let at = text.indexOf(p); at >= 0; at = last ? text.indexOf(p, at + 1) : -1) {
      let end = at + p.length;
      while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      if (end >= text.length) break;
      if (!last) return text.slice(at + p.length, end);
      if (at > foundAt) (found = text.slice(at + p.length, end)), (foundAt = at);
    }
  }
  return found;
}
function listedInVsCode(file: string): boolean {
  const buf = fs.readFileSync(file);
  const head = buf.subarray(0, WINDOW).toString("utf8");
  const tail = buf.subarray(Math.max(0, buf.length - WINDOW)).toString("utf8");
  const entry = fieldAt(head, "entrypoint", false) ?? fieldAt(tail, "entrypoint", true);
  if (entry && SDK.has(entry)) return false;
  const first = head.split("\n").find((l) => l.includes('"parentUuid":')) ?? head;
  const kind = fieldAt(first, "sessionKind", false);
  return kind !== "daemon" && kind !== "daemon-worker";
}

const recorded = (): Record<string, unknown>[] =>
  fs.existsSync(requests)
    ? fs
        .readFileSync(requests, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Record<string, unknown>)
    : [];

async function startedEnv(flag: string, id: string): Promise<Record<string, unknown> | undefined> {
  const find = () => recorded().find((r) => Array.isArray(r.args) && (r.args as string[]).some((a, i, all) => a === `${flag}=${id}` || (a === flag && all[i + 1] === id)));
  for (let i = 0; i < 150 && !find(); i++) await sleep(20);
  return find()?.env as Record<string, unknown> | undefined;
}

function writeTranscript(sessionId: string, rows: Record<string, unknown>[]): string {
  const file = path.join(projectDir, `${sessionId}.jsonl`);
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", { mode: 0o600 });
  return file;
}

function sdkRows(sessionId: string): Record<string, unknown>[] {
  const base = { sessionId, cwd, isSidechain: false, userType: "external", entrypoint: "sdk-ts", version: "2.1.296" };
  return [
    { type: "queue-operation", operation: "enqueue", timestamp: "2026-10-14T03:00:00.000Z", sessionId },
    { ...base, parentUuid: null, type: "user", uuid: "u1", timestamp: "2026-10-14T03:00:01.000Z", message: { role: "user", content: 'say "entrypoint":"sdk-ts"' } },
    {
      ...base,
      parentUuid: "u1",
      type: "user",
      uuid: "u2",
      timestamp: "2026-10-14T03:00:02.000Z",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] },
      toolUseResult: { entrypoint: "sdk-ts", stdout: "ok" },
    },
    { ...base, parentUuid: "u2", type: "assistant", uuid: "a1", timestamp: "2026-10-14T03:00:03.000Z", message: { role: "assistant", content: [{ type: "text", text: "x".repeat(70_000) }] } },
    { type: "ai-title", aiTitle: "a title", sessionId },
  ];
}

test("every broker start path runs Claude Code with the broker's entrypoint; a probe keeps the SDK's", async () => {
  const S = "7a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d";
  const U = "8b2c3d4e-5f6a-4b7c-9d8e-9f0a1b2c3d4e";
  writeTranscript(S, sdkRows(S));
  writeTranscript(U, sdkRows(U));
  const manager = new SessionManager(config);
  manager.windowProbe = async () => undefined;
  try {
    const own = { CLAUDE_CODE_ENTRYPOINT: ENTRYPOINT, CLAUDE_AGENT_SDK_CLIENT_APP: ENTRYPOINT, CLAUDE_CODE_ARTIFACT: "0", CLAUDE_CODE_SEND_FEEDBACK: "0" };
    const created = await manager.create(cwd, {});
    assert.deepEqual(await startedEnv("--session-id", created.id), own, "new session");
    await manager.send(S, "hello");
    assert.deepEqual(await startedEnv("--resume", S), own, "resume");
    await manager.setEffort(U, "max");
    await manager.send(U, "hello");
    assert.deepEqual(await startedEnv("--resume", U), own, "start settings");
  } finally {
    await manager.closeAll();
  }
  const args = recorded().flatMap((r) => (Array.isArray(r.args) ? (r.args as string[]) : []));
  assert.ok(args.length > 0);
  assert.deepEqual(
    args.filter((a) => /^--(allowedTools|disallowedTools|tools)(=|$)/.test(a)),
    [],
    "no tool lists on the command line",
  );
  fs.rmSync(requests, { force: true });
  const models = await probeModels(cwd, FAKE);
  assert.ok(models.length > 0);
  const probe = recorded().find((r) => r.args)?.env as Record<string, unknown>;
  assert.equal(probe.CLAUDE_CODE_ENTRYPOINT, "sdk-ts", "a probe writes no transcript");
  assert.equal(probe.CLAUDE_AGENT_SDK_CLIENT_APP, undefined);
});

test("the session environment replaces an inherited entrypoint and keeps an explicit artifact or feedback choice", () => {
  const env = sessionEnv({ PATH: "/bin", CLAUDE_CODE_ENTRYPOINT: "claude-vscode", CLAUDE_CODE_ARTIFACT: "1" });
  assert.deepEqual(env, {
    PATH: "/bin",
    CLAUDE_CODE_ENTRYPOINT: ENTRYPOINT,
    CLAUDE_AGENT_SDK_CLIENT_APP: ENTRYPOINT,
    CLAUDE_CODE_ARTIFACT: "1",
    CLAUDE_CODE_SEND_FEEDBACK: "0",
    CLAUDE_CODE_ATTACHMENTS_BY_PATH: "1",
  });
});

test("Claude may send files by path unless the environment turns it off or already says how", () => {
  assert.equal(sessionEnv({ PATH: "/bin" }).CLAUDE_CODE_ATTACHMENTS_BY_PATH, "1");
  const off = sessionEnv({ PATH: "/bin", CCRC_SEND_FILES: "0" });
  assert.ok(!("CLAUDE_CODE_ATTACHMENTS_BY_PATH" in off), "CCRC_SEND_FILES=0 turns it off");
  assert.equal(sessionEnv({ CLAUDE_CODE_ATTACHMENTS_BY_PATH: "" }).CLAUDE_CODE_ATTACHMENTS_BY_PATH, "", "a value already set stays");
  assert.equal(sessionEnv({ CCRC_SEND_FILES: "1" }).CLAUDE_CODE_ATTACHMENTS_BY_PATH, "1");
});

test("a row's own entrypoint is retagged, not one inside its content", () => {
  const row = { type: "user", toolUseResult: { entrypoint: "sdk-ts" }, entrypoint: "sdk-ts", message: { content: '"entrypoint":"sdk-ts"' } };
  const next = retagLine(JSON.stringify(row));
  assert.deepEqual(JSON.parse(next!), { ...row, entrypoint: ENTRYPOINT });
  assert.equal(retagLine(JSON.stringify({ type: "user", entrypoint: "claude-vscode" })), undefined);
  assert.equal(retagLine(JSON.stringify({ type: "ai-title", nested: { entrypoint: "sdk-ts" } })), undefined);
  assert.equal(retagLine('{"entrypoint":"sdk-ts",'), undefined);
});

test("transcripts of stopped sessions the broker created are retagged once, after a backup; others are left alone", () => {
  const A = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
  const B = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
  const C = "3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f";
  const D = "4d5e6f7a-8b9c-4d0e-9f2a-3b4c5d6e7f8a";
  const E = "5e6f7a8b-9c0d-4e1f-8a3b-4c5d6e7f8a9b";
  const auditFile = path.join(home, "state", "audit.jsonl");
  const backupDir = path.join(home, "state", "backup");
  fs.mkdirSync(path.dirname(auditFile), { recursive: true });
  const events = [
    { event: "login", device: "phone" },
    ...[A, B, D, E].map((sessionId) => ({ event: "new_session", device: "phone", sessionId, cwd })),
    { event: "send", sessionId: C, chars: 5 },
  ];
  const rows = events.map((e) => JSON.stringify({ ts: "2026-10-14T03:00:00.000Z", ...e }));
  // A's start is in the file the log rotated to.
  fs.writeFileSync(`${auditFile}.1`, rows.slice(0, 2).join("\n") + "\n");
  fs.writeFileSync(auditFile, rows.slice(2).join("\n") + "\n");
  const files = Object.fromEntries([A, B, C, E].map((id) => [id, writeTranscript(id, sdkRows(id))]));
  const past = new Date("2026-10-10T00:00:00.000Z");
  for (const f of Object.values(files)) fs.utimesSync(f, past, past);
  const original = Object.fromEntries(Object.entries(files).map(([id, f]) => [id, fs.readFileSync(f)]));
  for (const f of Object.values(files)) assert.equal(listedInVsCode(f), false);
  // B is held by a running Claude Code process.
  fs.writeFileSync(path.join(home, ".claude", "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: B, cwd, procStart: startTime(process.pid), entrypoint: "claude-vscode" }));
  // E's transcript grows while it is being rewritten.
  let eChecks = 0;
  const running = (id: string) => {
    if (id === E && ++eChecks === 2) fs.appendFileSync(files[E], JSON.stringify({ type: "last-prompt", sessionId: E }) + "\n");
    return liveProcesses({ fresh: true }).some((l) => l.sessionId === id);
  };

  const done = retagTranscripts({ auditFile, backupDir, running });
  assert.deepEqual(
    done.map((r) => r.file),
    [files[A]],
  );
  assert.deepEqual(fs.readFileSync(done[0].backup), original[A], "the backup holds the original bytes");
  assert.equal(path.dirname(done[0].backup), backupDir);
  const before = original[A].toString("utf8").split("\n");
  const now = fs.readFileSync(files[A], "utf8").split("\n");
  assert.equal(now.length, before.length);
  for (let i = 0; i < now.length; i++) {
    if (!before[i]) continue;
    const was = JSON.parse(before[i]);
    assert.deepEqual(JSON.parse(now[i]), was.entrypoint === "sdk-ts" ? { ...was, entrypoint: ENTRYPOINT } : was);
  }
  assert.ok(now.join("\n").includes('"toolUseResult":{"entrypoint":"sdk-ts"'), "content keeps its own fields");
  assert.equal(listedInVsCode(files[A]), true);
  const stat = fs.statSync(files[A]);
  assert.equal(stat.mtimeMs, past.getTime(), "the session keeps its place in the list");
  assert.equal(stat.mode & 0o777, 0o600);

  assert.deepEqual(fs.readFileSync(files[B]), original[B], "a running session is left alone");
  assert.deepEqual(fs.readFileSync(files[C]), original[C], "a session the broker did not create is left alone");
  assert.equal(listedInVsCode(files[E]), false, "a transcript that changed meanwhile is left alone");
  assert.ok(fs.readFileSync(files[E], "utf8").startsWith(original[E].toString("utf8")));
  assert.deepEqual(fs.readdirSync(backupDir), [path.basename(done[0].backup)]);
  assert.deepEqual(
    fs.readdirSync(projectDir).filter((n) => n.includes(".tmp")),
    [],
  );

  const retagged = fs.readFileSync(files[A]);
  assert.deepEqual(
    retagTranscripts({ auditFile, backupDir, running }).map((r) => r.file),
    [files[E]],
    "the next start retags what was left because it changed",
  );
  assert.deepEqual(fs.readFileSync(files[A]), retagged, "a retagged transcript is not touched again");
  assert.equal(fs.readdirSync(backupDir).length, 2);
  assert.deepEqual(retagTranscripts({ auditFile, backupDir, running }), []);
  fs.rmSync(path.join(home, ".claude", "sessions", `${process.pid}.json`));
});

test("only a transcript with a row to retag is checked for a running process", () => {
  const F = "6f7a8b9c-0d1e-4f2a-9b3c-5d6e7f8a9b0c";
  const G = "7a8b9c0d-1e2f-4a3b-8c4d-6e7f8a9b0c1d";
  const H = "8b9c0d1e-2f3a-4b4c-9d5e-7f8a9b0c1d2e";
  const auditFile = path.join(home, "state", "audit-asked.jsonl");
  const backupDir = path.join(home, "state", "backup-asked");
  fs.mkdirSync(path.dirname(auditFile), { recursive: true });
  fs.writeFileSync(auditFile, [F, G, H].map((sessionId) => JSON.stringify({ ts: "2026-10-14T03:00:00.000Z", event: "new_session", device: "phone", sessionId, cwd })).join("\n") + "\n");
  const own = (id: string) => sdkRows(id).map((r) => ("entrypoint" in r ? { ...r, entrypoint: ENTRYPOINT } : r));
  // F names no SDK entrypoint; G only inside a tool result, which is not a row's own.
  const files = {
    [F]: writeTranscript(F, own(F).map(({ toolUseResult: _, ...r }) => r)),
    [G]: writeTranscript(G, own(G)),
    [H]: writeTranscript(H, sdkRows(H)),
  };
  const original = Object.fromEntries(Object.entries(files).map(([id, f]) => [id, fs.readFileSync(f)]));
  assert.ok(original[G].includes('"entrypoint":"sdk-ts"'));
  const asked: string[] = [];
  const done = retagTranscripts({ auditFile, backupDir, running: (id) => (asked.push(id), false) });
  assert.deepEqual(
    done.map((r) => r.file),
    [files[H]],
  );
  assert.deepEqual(asked, [H, H], "asked before writing and again before the copy takes the transcript's place");
  assert.deepEqual(fs.readFileSync(files[F]), original[F]);
  assert.deepEqual(fs.readFileSync(files[G]), original[G]);
  assert.equal(listedInVsCode(files[H]), true);
});

// The paths fs.readFileSync reads whole until the returned function is called, which gives them and stops.
function wholeReads(): () => string[] {
  const read: string[] = [];
  const original = fs.readFileSync;
  fs.readFileSync = ((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
    read.push(String(file));
    return (original as (...a: unknown[]) => unknown)(file, ...rest);
  }) as typeof fs.readFileSync;
  return () => {
    fs.readFileSync = original;
    return read.filter((f) => f.endsWith(".jsonl") && f.startsWith(projectDir));
  };
}

test("a transcript is read whole only when its start or end names the SDK entrypoint, as VS Code looks there alone", () => {
  const I = "9c0d1e2f-3a4b-4c5d-8e6f-8a9b0c1d2e3f";
  const J = "0d1e2f3a-4b5c-4d6e-9f7a-9b0c1d2e3f4a";
  const auditFile = path.join(home, "state", "audit-ends.jsonl");
  const backupDir = path.join(home, "state", "backup-ends");
  fs.mkdirSync(path.dirname(auditFile), { recursive: true });
  fs.writeFileSync(auditFile, [I, J].map((sessionId) => JSON.stringify({ ts: "2026-10-14T03:00:00.000Z", event: "new_session", device: "phone", sessionId, cwd })).join("\n") + "\n");
  // I names the SDK entrypoint only in a row between two longer than the window: VS Code lists it already.
  const [queued, u1, , a1, title] = sdkRows(I).map((r) => ("entrypoint" in r ? { ...r, entrypoint: ENTRYPOINT } : r));
  const between = { ...u1, uuid: "u3", parentUuid: "a1", entrypoint: "sdk-ts" };
  const files = {
    [I]: writeTranscript(I, [queued, u1, a1, between, { ...a1, uuid: "a2", parentUuid: "u3" }, title]),
    [J]: writeTranscript(
      J,
      sdkRows(J).map(({ toolUseResult: _, ...r }) => r),
    ),
  };
  assert.ok(fs.statSync(files[I]).size > 2 * WINDOW);
  assert.equal(listedInVsCode(files[I]), true);
  const original = fs.readFileSync(files[I]);

  let reads = wholeReads();
  assert.deepEqual(
    retagTranscripts({ auditFile, backupDir, running: () => false }).map((r) => r.file),
    [files[J]],
  );
  assert.deepEqual(reads(), [files[J]], "I is read at its ends alone");
  assert.deepEqual(fs.readFileSync(files[I]), original);
  reads = wholeReads();
  assert.deepEqual(retagTranscripts({ auditFile, backupDir, running: () => false }), []);
  assert.deepEqual(reads(), [], "a retagged transcript is not read whole again");
});

test("ccrc migrate retags and says so, leaving the transcripts out of the files a rollback puts back", () => {
  const K = "1e2f3a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b";
  const state = path.join(home, "state-migrate");
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, "audit.jsonl"), JSON.stringify({ ts: "2026-10-14T03:00:00.000Z", event: "new_session", device: "phone", sessionId: K, cwd }) + "\n");
  const file = writeTranscript(K, sdkRows(K));
  const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude"), CCRC_CONFIG_DIR: path.join(home, "config-migrate"), CCRC_STATE_DIR: state, CCRC_DATA_DIR: path.join(home, "data") };
  const r = spawnSync(process.execPath, [new URL("../src/main.ts", import.meta.url).pathname, "migrate", "--json"], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split("\n").at(-1)!) as { changed: string[]; message: string };
  assert.deepEqual(out.changed, []);
  assert.match(out.message, new RegExp(`^No config yet at .*; the broker makes one when it starts\\. 1 transcript of broker sessions before 0\\.5 now lists in VS Code \\(originals in ${path.join(state, "backup")}\\)\\.$`));
  assert.equal(listedInVsCode(file), true);
  const again = spawnSync(process.execPath, [new URL("../src/main.ts", import.meta.url).pathname, "migrate"], { env, encoding: "utf8" });
  assert.equal(again.stdout.trim(), `No config yet at ${path.join(home, "config-migrate", "config.json")}; the broker makes one when it starts.`);
});
