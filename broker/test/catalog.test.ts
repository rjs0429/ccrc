import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// The SDK reads ~/.claude, so the catalog and listSessions() run against an empty home of their own.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-home-"));
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
process.env.CCRC_STATE_DIR = path.join(home, "state");
after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

const sdk = await import("@anthropic-ai/claude-agent-sdk");
const { SessionCatalog } = await import("../src/sessions/catalog.ts");
const { projectDirName } = await import("../src/sessions/history.ts");
const { writeTitle } = await import("../src/sessions/custom-title.ts");
type Info = import("@anthropic-ai/claude-agent-sdk").SDKSessionInfo;

const projects = path.join(home, ".claude", "projects");
let n = 0;
const nextId = () => `ca7a1060-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const uuid = () => `ca7a1060-1111-4000-8000-${String(++n).padStart(12, "0")}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function user(sessionId: string, cwd: string, text: string, parentUuid: string | null = null) {
  return { parentUuid, isSidechain: false, type: "user", message: { role: "user", content: text }, uuid: uuid(), timestamp: new Date().toISOString(), userType: "external", cwd, sessionId, version: "2.1.337", gitBranch: "main" };
}

function assistant(sessionId: string, cwd: string, text: string, parentUuid: string) {
  return {
    parentUuid,
    isSidechain: false,
    type: "assistant",
    message: { role: "assistant", model: "claude-haiku", content: [{ type: "text", text }], stop_reason: "end_turn" },
    uuid: uuid(),
    timestamp: new Date().toISOString(),
    userType: "external",
    cwd,
    sessionId,
  };
}

// A conversation of a question and an answer in the folder of `cwd`, or the folder named `dir`.
function session(cwd: string, text: string, o: { id?: string; dir?: string } = {}): { id: string; file: string } {
  const id = o.id ?? nextId();
  const dir = path.join(projects, o.dir ?? projectDirName(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const q = user(id, cwd, text);
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, [q, assistant(id, cwd, "네", q.uuid)].map((r) => JSON.stringify(r) + "\n").join(""));
  return { id, file };
}

const append = (file: string, rows: unknown[]) => fs.appendFileSync(file, rows.map((r) => JSON.stringify(r) + "\n").join(""));

// The SDK as the catalog calls it, counting the calls and how many are in flight at once.
function counted(delayMs = 0) {
  const calls = { list: 0, info: [] as string[], busy: 0, most: 0 };
  const track = async <T>(fn: () => Promise<T>): Promise<T> => {
    calls.most = Math.max(calls.most, ++calls.busy);
    try {
      if (delayMs) await sleep(delayMs);
      return await fn();
    } finally {
      calls.busy--;
    }
  };
  return {
    calls,
    sdk: {
      listSessions: () => track(() => ((calls.list += 1), sdk.listSessions())),
      getSessionInfo: (id: string) => track(() => (calls.info.push(id), sdk.getSessionInfo(id))),
    },
  };
}

async function same(catalog: InstanceType<typeof SessionCatalog>, what: string): Promise<Info[]> {
  const got = await catalog.read();
  assert.deepEqual(got, await sdk.listSessions(), what);
  return got;
}

const work = path.join(home, "work");
const lib = path.join(home, "lib");

test("a read lists what listSessions() does, and asks again only about transcripts that changed", async () => {
  const made = [session(work, "첫 질문"), session(work, "둘째 질문"), session(lib, "셋째 질문"), session(lib, "넷째 질문")];
  const { calls, sdk: spy } = counted();
  const catalog = new SessionCatalog({ sdk: spy });
  assert.equal((await same(catalog, "first read")).length, 4);
  assert.equal(calls.list, 1);
  await same(catalog, "nothing changed");
  assert.deepEqual([calls.list, calls.info], [1, []], "an unchanged list asks nothing");
  // Claude Code in a terminal writes on to a session.
  const [, two] = made;
  const q = user(two.id, work, "이어서 묻는 말");
  append(two.file, [q, assistant(two.id, work, "이어서 답한 말", q.uuid)]);
  const after = await same(catalog, "after a terminal wrote on");
  assert.deepEqual([calls.list, calls.info], [1, [two.id]]);
  assert.equal(after[0].sessionId, two.id, "the session written to comes first");
  // A row half written.
  fs.appendFileSync(two.file, JSON.stringify(user(two.id, work, "반쯤")).slice(0, 40));
  await same(catalog, "a row half written");
  assert.deepEqual([calls.list, calls.info.length], [1, 2]);
  assert.equal(calls.most, 1, "one call at a time");
});

test("a session made, removed, renamed or archived reads as listSessions() says", async () => {
  const a = session(work, "이름 바꿀 세션");
  const b = session(work, "지울 세션");
  const c = session(lib, "보관할 세션");
  const { calls, sdk: spy } = counted();
  const catalog = new SessionCatalog({ sdk: spy });
  await same(catalog, "first read");
  const d = session(lib, "새 세션");
  assert.ok((await same(catalog, "a new session")).some((i) => i.sessionId === d.id));
  assert.equal(calls.list, 2, "a new transcript lists all again");
  fs.rmSync(b.file);
  assert.ok(!(await same(catalog, "a removed session")).some((i) => i.sessionId === b.id));
  assert.equal(calls.list, 3, "a removed transcript lists all again");

  writeTitle(a.file, a.id, "새 이름");
  assert.equal((await same(catalog, "renamed here")).find((i) => i.sessionId === a.id)?.customTitle, "새 이름");
  assert.equal(calls.list, 3);
  // The name file beside the transcript alone, as Claude Code keeps it.
  fs.mkdirSync(path.join(path.dirname(d.file), d.id), { recursive: true });
  fs.writeFileSync(path.join(path.dirname(d.file), d.id, "custom-title.json"), JSON.stringify({ customTitle: "옆 파일 이름" }));
  assert.equal((await same(catalog, "named by the file beside it")).find((i) => i.sessionId === d.id)?.customTitle, "옆 파일 이름");

  await sdk.archiveSession(c.id);
  assert.equal((await same(catalog, "archived")).find((i) => i.sessionId === c.id)?.archived, true);
  await sdk.unarchiveSession(c.id);
  assert.equal((await same(catalog, "archived no more")).find((i) => i.sessionId === c.id)?.archived, false);
  assert.equal(calls.list, 3, "names and archive marks are read session by session");
  assert.deepEqual(calls.info, [a.id, d.id, c.id, c.id]);
});

test("a session in two folders is listed as listSessions() picks it", async () => {
  const id = nextId();
  const old = session(work, "예전 폴더의 기록", { id, dir: "-elsewhere-old" });
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(old.file, past, past);
  const now = session(lib, "지금 폴더의 기록", { id });
  const { calls, sdk: spy } = counted();
  const catalog = new SessionCatalog({ sdk: spy });
  assert.equal((await same(catalog, "first read")).filter((i) => i.sessionId === id).length, 1);
  append(old.file, [user(id, work, "예전 폴더에 덧붙임")]);
  await same(catalog, "the other copy written to");
  append(now.file, [user(id, lib, "지금 폴더에 덧붙임")]);
  await same(catalog, "this copy written to");
  assert.equal(calls.list, 3, "each change to a session in two folders lists all again");
  assert.deepEqual(calls.info, []);
});

test("a transcript that continued in another session leaves the list as listSessions() says", async () => {
  const a = session(work, "옮겨 간 세션");
  const b = session(work, "옮겨 받은 세션");
  const { calls, sdk: spy } = counted();
  const catalog = new SessionCatalog({ sdk: spy });
  assert.ok((await same(catalog, "first read")).some((i) => i.sessionId === a.id));
  append(a.file, [{ type: "continued-in", timestamp: new Date().toISOString(), sessionId: a.id, continuedInSessionId: b.id }]);
  assert.ok(!(await same(catalog, "continued in another")).some((i) => i.sessionId === a.id), "listSessions() leaves it out");
  assert.equal(calls.list, 2);
  const q = user(a.id, work, "다시 이어서");
  append(a.file, [q, assistant(a.id, work, "다시 답함", q.uuid)]);
  assert.ok((await same(catalog, "written on after it")).some((i) => i.sessionId === a.id));
  assert.equal(calls.list, 3);
  fs.rmSync(a.file);
  await same(catalog, "the first gone");
});

test("a transcript that continued in a session with no message yet leaves the list once that session has one", async () => {
  const a = session(work, "넘겨 준 세션");
  const b = nextId();
  const bFile = path.join(projects, projectDirName(work), `${b}.jsonl`);
  fs.writeFileSync(bFile, JSON.stringify({ type: "custom-title", customTitle: "넘겨 받은 세션", sessionId: b }) + "\n");
  append(a.file, [{ type: "continued-in", timestamp: new Date().toISOString(), sessionId: a.id, continuedInSessionId: b }]);
  const { calls, sdk: spy } = counted();
  const catalog = new SessionCatalog({ sdk: spy });
  const first = await same(catalog, "first read");
  assert.ok(first.some((i) => i.sessionId === a.id) && first.some((i) => i.sessionId === b), "both listed while the second names no parent");
  const q = user(b, work, "넘겨 받아 이어서");
  append(bFile, [q]);
  assert.ok(!(await same(catalog, "the second's first message")).some((i) => i.sessionId === a.id), "listSessions() leaves the first out");
  assert.equal(calls.list, 2);
  append(bFile, [assistant(b, work, "답함", q.uuid)]);
  await same(catalog, "the second written on");
  assert.deepEqual([calls.list, calls.info], [2, [b]], "later rows of the second are asked about one by one");
});

test("a read lists all again after the interval, and on a rewritten or unlisted transcript", async () => {
  let clock = 1_000_000;
  const a = session(work, "다시 쓸 세션");
  const { calls, sdk: spy } = counted();
  const catalog = new SessionCatalog({ sdk: spy, fullMs: 60_000, now: () => clock });
  await same(catalog, "first read");
  clock += 59_000;
  await same(catalog, "within the interval");
  assert.equal(calls.list, 1);
  clock += 1000;
  await same(catalog, "at the interval");
  assert.equal(calls.list, 2);
  // Rewritten in place of the old file, as a retag does, keeping its time.
  const st = fs.statSync(a.file);
  const text = fs.readFileSync(a.file, "utf8").replace("다시 쓸 세션", "다시 쓴 세션");
  fs.writeFileSync(`${a.file}.tmp`, text);
  fs.utimesSync(`${a.file}.tmp`, st.atime, st.mtime);
  fs.renameSync(`${a.file}.tmp`, a.file);
  assert.equal((await same(catalog, "rewritten")).find((i) => i.sessionId === a.id)?.firstPrompt, "다시 쓴 세션");
  assert.equal(calls.list, 3);
  // A transcript with no message is not listed, until one is written.
  const quiet = nextId();
  const file = path.join(projects, projectDirName(work), `${quiet}.jsonl`);
  fs.writeFileSync(file, JSON.stringify({ type: "queue-operation", operation: "enqueue", timestamp: new Date().toISOString(), sessionId: quiet }) + "\n");
  assert.ok(!(await same(catalog, "not listed")).some((i) => i.sessionId === quiet));
  append(file, [user(quiet, work, "이제 말함")]);
  assert.ok((await same(catalog, "listed once written to")).some((i) => i.sessionId === quiet));
  assert.equal(calls.list, 5);
});

test("a projects folder with a link in it is listed whole each time", async () => {
  session(work, "링크 옆 세션");
  const linked = fs.mkdtempSync(path.join(home, "linked-"));
  fs.symlinkSync(linked, path.join(projects, "-linked"));
  try {
    const { calls, sdk: spy } = counted();
    const catalog = new SessionCatalog({ sdk: spy });
    await same(catalog, "first read");
    await same(catalog, "again");
    assert.equal(calls.list, 2);
  } finally {
    fs.rmSync(path.join(projects, "-linked"));
  }
});

test("reads wait for each other, and each sees what was written before it started", async () => {
  const a = session(work, "기다리는 세션");
  const { sdk: spy, calls } = counted(50);
  const catalog = new SessionCatalog({ sdk: spy });
  await same(catalog, "first read");
  append(a.file, [user(a.id, work, "첫 덧붙임")]);
  const first = catalog.read();
  await sleep(10);
  append(a.file, [user(a.id, work, "둘째 덧붙임")]);
  const second = catalog.read();
  await first;
  assert.deepEqual(await second, await sdk.listSessions());
  assert.equal(calls.most, 1);
  assert.equal(calls.info.length, 2);
});
