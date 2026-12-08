import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { after, test } from "node:test";
import Fastify from "fastify";

// Transcripts are read from ~/.claude, so the test runs against an empty home of its own.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-home-"));
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
after(() => fs.rmSync(home, { recursive: true, force: true }));

const { SessionSearch, parseRows, rowMessages } = await import("../src/sessions/search.ts");
const { loadHistory, projectDirName } = await import("../src/sessions/history.ts");
const PROJECTS = path.join(home, ".claude", "projects");
const { registerSearch } = await import("../src/routes/search.ts");
type Summary = import("../src/protocol.ts").SessionSummary;
type Parsed = import("../src/sessions/search.ts").Parsed;

const cwd = path.join(home, "ws");
let n = 0;
const sid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

function row(sessionId: string, type: "user" | "assistant", content: unknown, extra: Record<string, unknown> = {}, minute = 0): string {
  const uuid = `${sessionId.slice(-4)}-${type}-${++n}`;
  const message = type === "user" ? { role: "user", content } : { role: "assistant", model: "claude-haiku", content };
  const base = { parentUuid: null, isSidechain: false, userType: "external", cwd, sessionId, version: "2.1.296" };
  return JSON.stringify({ ...base, type, uuid, timestamp: new Date(Date.UTC(2026, 9, 14, 1, minute)).toISOString(), message, ...extra });
}

function write(sessionId: string, lines: string[], dir = projectDirName(cwd)): string {
  const file = path.join(PROJECTS, dir, `${sessionId}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => l + "\n").join(""));
  return file;
}

function summary(id: string, title: string, lastModified: number): Summary {
  return { id, title, cwd, lastModified, state: "inactive" };
}

test("only typed user text and assistant text are searched", async () => {
  const id = sid();
  write(id, [
    row(id, "user", "배포 스크립트를 고쳐 줘"),
    row(id, "assistant", [{ type: "thinking", thinking: "zebra thinking" }]),
    row(id, "assistant", [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "echo zebra-input" } }]),
    row(id, "user", [{ type: "tool_result", tool_use_id: "t1", content: "zebra-output" }], { toolUseResult: { stdout: "zebra-output" } }),
    row(id, "user", [{ type: "text", text: "<system-reminder>zebra context</system-reminder>" }]),
    row(id, "user", "<command-name>/zebra</command-name>"),
    row(id, "user", "zebra meta", { isMeta: true }),
    row(id, "assistant", [{ type: "text", text: "스크립트의 경로 문제를 고쳤습니다." }]),
    JSON.stringify({ type: "system", subtype: "local_command", content: "zebra system", uuid: "s1", timestamp: "2026-10-14T01:00:00Z" }),
  ]);
  const s = new SessionSearch();
  const list = [summary(id, "배포", 1)];
  assert.equal((await s.search("zebra", list)).total, 0);
  const r = await s.search("경로", list);
  assert.equal(r.total, 1);
  assert.equal(r.results[0].snippets[0].role, "assistant");
  assert.equal((await s.search("스크립트", list)).results[0].hits, 2);
});

test("snippet item ids are the ids the chat view gives those messages", async () => {
  const id = sid();
  const u = row(id, "user", [{ type: "text", text: "찾을 질문 하나" }]);
  const a = row(id, "assistant", [{ type: "text", text: "찾을 대답 하나" }], { parentUuid: JSON.parse(u).uuid });
  write(id, [u, a]);
  const items = await loadHistory(id, cwd);
  const r = await new SessionSearch().search("찾을", [summary(id, "", 1)]);
  const ids = r.results[0].snippets.map((x) => x.itemId).sort();
  assert.deepEqual(ids, items.filter((i) => i.kind === "user" || i.kind === "assistant").map((i) => i.id).sort());
});

test("a message sent mid-turn is found under the chat view's id, and a row written again counts once", async () => {
  const id = sid();
  const u = row(id, "user", "alpha 질문");
  const a = row(id, "assistant", [{ type: "text", text: "alpha 대답" }], { parentUuid: JSON.parse(u).uuid });
  const q = JSON.stringify({
    parentUuid: JSON.parse(a).uuid,
    isSidechain: false,
    type: "attachment",
    uuid: "queued-row",
    timestamp: "2026-10-14T01:00:00Z",
    sessionId: id,
    cwd,
    attachment: { type: "queued_command", prompt: [{ type: "text", text: "alpha 중간에 보낸 말" }], source_uuid: "queued-src", commandMode: "prompt", origin: { kind: "human" } },
  });
  const b = row(id, "assistant", [{ type: "text", text: "끝" }], { parentUuid: "queued-row" });
  write(id, [u, a, q, b, u, a]);
  const items = await loadHistory(id, cwd);
  const r = await new SessionSearch().search("alpha", [summary(id, "", 1)]);
  assert.equal(r.results[0].hits, 3);
  const ids = r.results[0].snippets.map((x) => x.itemId);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes("queued-src"));
  for (const itemId of ids) assert.ok(items.some((i) => i.id === itemId), itemId);
});

test("messages before the last compaction are flagged, except those it kept", async () => {
  const id = sid();
  const u1 = row(id, "user", "beta old question");
  const a1 = row(id, "assistant", [{ type: "text", text: "beta old answer" }]);
  const a2 = row(id, "assistant", [{ type: "text", text: "beta kept answer" }]);
  const kept = JSON.parse(a2).uuid;
  const boundary = JSON.stringify({ parentUuid: null, logicalParentUuid: kept, type: "system", subtype: "compact_boundary", uuid: "cb-1", timestamp: "2026-10-14T01:00:00Z", compactMetadata: { preservedMessages: { allUuids: [kept] } } });
  const u2 = row(id, "user", "beta new question");
  const file = write(id, [u1, a1, a2]);
  const s = new SessionSearch();
  const list = [summary(id, "", 1)];
  const flags = async () => Object.fromEntries((await s.search("beta", list)).results[0].snippets.map((x) => [x.text, Boolean(x.earlier)]));
  assert.deepEqual(await flags(), { "beta old question": false, "beta old answer": false, "beta kept answer": false });
  fs.appendFileSync(file, [boundary, row(id, "user", "summary beta", { isCompactSummary: true }), u2].map((l) => l + "\n").join(""));
  assert.deepEqual(await flags(), { "beta new question": false, "beta kept answer": false, "beta old answer": true });
  assert.deepEqual(await new SessionSearch().search("beta", list).then((r) => r.results[0].snippets.map((x) => Boolean(x.earlier))), [false, false, true]);
});

test("a transcript that cannot be read does not keep the search pending", async () => {
  const id = sid();
  fs.mkdirSync(path.join(PROJECTS, projectDirName(cwd), `${id}.jsonl`), { recursive: true });
  const r = await new SessionSearch().search("gamma", [summary(id, "gamma title", 1)]);
  assert.equal(r.pending, 0);
  assert.equal(r.total, 1);
});

test("title matches come first, then content matches by recency", async () => {
  const [a, b, c, d] = [sid(), sid(), sid(), sid()];
  write(a, [row(a, "user", "kiwi in an old message")]);
  write(b, [row(b, "user", "nothing here")]);
  write(c, [row(c, "user", "kiwi again, newer")]);
  write(d, [row(d, "user", "nothing either")]);
  const list = [summary(a, "first", 10), summary(b, "Kiwi plans", 5), summary(c, "third", 30), summary(d, "unrelated", 40)];
  const r = await new SessionSearch().search("KIWI", list);
  assert.deepEqual(
    r.results.map((x) => x.id),
    [b, c, a],
  );
  assert.equal(r.results[0].titleMatch, true);
  assert.deepEqual(r.results[0].titleMarks, [[0, 4]]);
});

test("an archived session is found with its mark, by the name it was given", async () => {
  const [a, b] = [sid(), sid()];
  write(a, [row(a, "user", "처음 질문")]);
  write(b, [row(b, "user", "다른 질문")]);
  const list = [{ ...summary(a, "새로 붙인 이름표", 2), archived: true }, summary(b, "이름표 없음", 1)];
  const r = await new SessionSearch().search("이름표", list);
  assert.deepEqual(
    r.results.map((x) => [x.id, x.archived]),
    [
      [a, true],
      [b, undefined],
    ],
  );
});

test("every word must appear, in the title or the conversation; Korean in any normal form matches", async () => {
  const [a, b] = [sid(), sid()];
  write(a, [row(a, "user", "휴대폰에서 검색"), row(a, "assistant", [{ type: "text", text: "Index ready" }])]);
  write(b, [row(b, "user", "휴대폰 화면만")]);
  const list = [summary(a, "세션 하나", 2), summary(b, "검색 세션", 1)];
  const s = new SessionSearch();
  assert.deepEqual(
    (await s.search("휴대폰 검색", list)).results.map((x) => x.id),
    [a, b],
  );
  assert.deepEqual(
    (await s.search("검색 index", list)).results.map((x) => x.id),
    [a],
  );
  assert.equal((await s.search("휴대폰 없는말", list)).total, 0);
  assert.equal((await s.search("휴대폰".normalize("NFD"), list)).total, 2);
  assert.deepEqual(await s.search("   ", list), { results: [], total: 0, pending: 0 });
});

test("a changed transcript is read again; an unchanged one is not", async () => {
  const id = sid();
  const file = write(id, [row(id, "user", "alpha first")]);
  const s = new SessionSearch();
  const list = [summary(id, "", 1)];
  assert.equal((await s.search("alpha", list)).total, 1);
  fs.appendFileSync(file, row(id, "assistant", [{ type: "text", text: "bravo appended" }]) + "\n");
  assert.equal((await s.search("bravo", list)).total, 1);
  assert.equal((await s.search("alpha", list)).total, 1);
  // Same size and time: the index keeps what it read.
  const st = fs.statSync(file);
  const same = fs.readFileSync(file, "utf8").replace("bravo", "delta");
  fs.writeFileSync(file, same);
  fs.utimesSync(file, st.atime, st.mtime);
  assert.equal((await s.search("delta", list)).total, 0);
  // Rewritten from the start: the old text is gone.
  write(id, [row(id, "user", "charlie only")]);
  assert.equal((await s.search("alpha", list)).total, 0);
  assert.equal((await s.search("charlie", list)).total, 1);
  // A partly written last line is read once it is complete.
  const line = row(id, "user", "echo split line");
  fs.appendFileSync(file, line.slice(0, 20));
  assert.equal((await s.search("echo", list)).total, 0);
  fs.appendFileSync(file, line.slice(20) + "\n");
  assert.equal((await s.search("echo", list)).total, 1);
});

test("snippets stay short, marks fall inside them, and cuts are flagged", async () => {
  const id = sid();
  const long = `${"앞".repeat(300)} needle ${"뒤".repeat(300)} 😀needle`;
  write(id, [row(id, "assistant", [{ type: "text", text: long }])]);
  const r = await new SessionSearch().search("needle", [summary(id, "", 1)]);
  const sn = r.results[0].snippets[0];
  assert.ok(sn.text.length <= 140);
  assert.ok(sn.cutStart && sn.cutEnd);
  assert.equal(sn.marks.length, 1);
  for (const [a, b] of sn.marks) assert.equal(sn.text.slice(a, b), "needle");
  assert.doesNotMatch(sn.text, /\n/);
  const many = sid();
  write(many, Array.from({ length: 10 }, (_, i) => row(many, "user", `needle ${i}`, {}, i)));
  const m = (await new SessionSearch().search("needle", [summary(many, "", 1)])).results[0];
  assert.equal(m.hits, 10);
  assert.equal(m.snippets.length, 3);
  assert.deepEqual(
    m.snippets.map((x) => x.text),
    ["needle 9", "needle 8", "needle 7"],
  );
});

test("results, words, query length and kept text are bounded", async () => {
  const list: Summary[] = [];
  for (let i = 0; i < 60; i++) {
    const id = sid();
    write(id, [row(id, "user", `common word ${i}`)]);
    list.push(summary(id, "", i));
  }
  const s = new SessionSearch();
  const r = await s.search("common", list);
  assert.equal(r.results.length, 30);
  assert.equal(r.total, 60);
  assert.equal((await s.search("common", list, 500)).results.length, 50);
  assert.equal((await s.search("common", list, 5)).results.length, 5);
  // Words past the eighth and text past the length limit are left out.
  const words = sid();
  write(words, [row(words, "user", "w1 w2 w3 w4 w5 w6 w7 w8")]);
  const w = [summary(words, "", 1)];
  assert.equal((await s.search("w1 zzz", w)).total, 0);
  assert.equal((await s.search("w1 w2 w3 w4 w5 w6 w7 w8 zzz", w)).total, 1);
  assert.equal((await s.search(`w1 ${" ".repeat(200)}zzz`, w)).total, 1);

  const id = sid();
  write(id, Array.from({ length: 20 }, (_, i) => row(id, "user", `msg${i} ${"x".repeat(90)}`, {}, i)));
  const small = new SessionSearch({ transcriptChars: 500, messageChars: 50 });
  const one = [summary(id, "", 1)];
  assert.equal((await small.search("msg19", one)).total, 1);
  assert.equal((await small.search("msg5", one)).total, 0);
  assert.ok(small.stats.chars <= 500);

  const tiny = new SessionSearch({ totalChars: 2000 });
  await tiny.search("common", list);
  assert.ok(tiny.stats.chars <= 2000);
});

test("a search past its time budget answers on titles and reads the rest afterwards", async () => {
  const [a, b] = [sid(), sid()];
  write(a, [row(a, "user", "lima content")]);
  write(b, [row(b, "user", "lima content too")]);
  const list = [summary(a, "lima title", 2), summary(b, "other", 1)];
  const s = new SessionSearch({ budgetMs: -1 });
  const first = await s.search("lima", list);
  assert.equal(first.pending, 2);
  assert.deepEqual(
    first.results.map((x) => x.id),
    [a],
  );
  for (let i = 0; i < 50 && s.stats.transcripts < 2; i++) await new Promise((r) => setTimeout(r, 10));
  const second = await s.search("lima", list);
  assert.equal(second.pending, 0);
  assert.equal(second.total, 2);
});

test("warming reads transcripts newest first ahead of any search and stops at the kept total", async () => {
  const ids = [sid(), sid(), sid()];
  // Text much longer than the rest of a row, so the room below fits two files whatever the length of the temp path.
  const files = ids.map((id, i) => write(id, [row(id, "user", `mike warm ${i} ${"x".repeat(3000)}`)]));
  const list = ids.map((id, i) => summary(id, "other", i + 1));
  const s = new SessionSearch({ budgetMs: -1, warmGapMs: 5 });
  await s.prewarm(list);
  assert.equal(s.stats.transcripts, 3);
  const r = await s.search("mike", list);
  assert.equal(r.pending, 0, "nothing is left for after the search");
  assert.equal(r.total, 3);

  const room = fs.statSync(files[2]).size + fs.statSync(files[1]).size + 10;
  const small = new SessionSearch({ budgetMs: -1, warmGapMs: 0, totalChars: room });
  await small.prewarm(list);
  assert.equal(small.stats.transcripts, 2, "warming pushes nothing out of the index");
  const kept = await small.search("mike", list);
  assert.deepEqual(kept.results.map((x) => x.id).sort(), [ids[1], ids[2]].sort(), "the newest are read first");
});

test("the route needs a session, checks the query and keeps it out of the log", async () => {
  const id = sid();
  write(id, [row(id, "user", "secretword in a message")]);
  const logged: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      logged.push(String(chunk));
      cb();
    },
  });
  const app = Fastify({ logger: { level: "info", stream } });
  const deps = {
    manager: { list: async () => [summary(id, "", 1)] },
    requireAuth: async (req: { headers: Record<string, unknown> }, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
      if (req.headers.authorization !== "ok") return reply.code(401).send({ error: "unauthorized" });
    },
  };
  await registerSearch(app, deps as never);
  const post = (payload: unknown, auth = "ok") => app.inject({ method: "POST", url: "/api/search", headers: { authorization: auth }, payload: payload as object });
  assert.equal((await post({ q: "secretword" }, "no")).statusCode, 401);
  assert.equal((await post({ q: 5 })).statusCode, 400);
  assert.equal((await post({ q: "x".repeat(201) })).statusCode, 400);
  assert.equal((await post({ q: "a", limit: "9" })).statusCode, 400);
  const ok = await post({ q: "secretword" });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().total, 1);
  assert.ok(logged.length > 0);
  assert.ok(logged.every((l) => !l.includes("secretword")));
  await app.close();
});

test("a message off the current conversation opens with the text of its own branch", async () => {
  const id = sid();
  const r = (uuid: string, parentUuid: string | null, type: "user" | "assistant", text: string, minute: number) =>
    row(id, type, type === "user" ? text : [{ type: "text", text }], { uuid, parentUuid }, minute);
  write(id, [
    r("u1", null, "user", "plan the export", 1),
    r("a1", "u1", "assistant", "here is a plan", 2),
    r("u2-old", "a1", "user", "use csv", 3),
    r("a2-old", "u2-old", "assistant", "csv it is", 4),
    r("u3-old", "a2-old", "user", "add a header row", 5),
    r("u2-new", "a1", "user", "use parquet", 6),
    r("a2-new", "u2-new", "assistant", "parquet it is", 7),
  ]);
  const app = Fastify();
  const deps = {
    manager: { list: async () => [summary(id, "", 1)] },
    requireAuth: async (req: { headers: Record<string, unknown> }, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
      if (req.headers.authorization !== "ok") return reply.code(401).send({ error: "unauthorized" });
    },
  };
  await registerSearch(app, deps as never);
  const post = (payload: unknown, auth = "ok") => app.inject({ method: "POST", url: "/api/thread", headers: { authorization: auth }, payload: payload as object });
  const shape = (t: { messages: { id: string; shared?: boolean }[]; focus: string; rewound: boolean }) => ({
    ids: t.messages.map((m) => `${m.shared ? "=" : ""}${m.id}`),
    focus: t.focus,
    rewound: t.rewound,
  });

  const old = await post({ sessionId: id, itemId: "u3-old" });
  assert.equal(old.statusCode, 200);
  assert.deepEqual(shape(old.json()), { ids: ["=u1", "=a1:0", "u2-old", "a2-old:0", "u3-old"], focus: "u3-old", rewound: true });
  assert.equal(old.json().messages[3].text, "csv it is");
  assert.deepEqual(shape((await post({ sessionId: id, itemId: "a2-old:0" })).json()), { ids: ["=u1", "=a1:0", "u2-old", "a2-old:0", "u3-old"], focus: "a2-old:0", rewound: true });
  assert.deepEqual(shape((await post({ sessionId: id, itemId: "u2-new" })).json()), { ids: ["=u1", "=a1:0", "=u2-new", "=a2-new:0"], focus: "u2-new", rewound: false });

  assert.equal((await post({ sessionId: id, itemId: "u3-old" }, "no")).statusCode, 401);
  assert.equal((await post({ sessionId: "../x", itemId: "u3-old" })).statusCode, 400);
  assert.equal((await post({ sessionId: id, itemId: "x".repeat(129) })).statusCode, 400);
  assert.equal((await post({ sessionId: id, itemId: "missing" })).statusCode, 404);
  assert.equal((await post({ sessionId: sid(), itemId: "u3-old" })).statusCode, 404);
  await app.close();
});

// The text parser the byte test stands in front of: every line naming a user, assistant or queued row or a compaction,
// without a tool result, goes to JSON.parse.
function parseText(text: string, out: Parsed[]): void {
  for (const line of text.split("\n")) {
    const boundary = line.includes('"subtype":"compact_boundary"');
    if (!boundary && !line.includes('"type":"user"') && !line.includes('"type":"assistant"') && !line.includes('"type":"queued_command"')) continue;
    if (line.includes('"toolUseResult":')) continue;
    try {
      const e = JSON.parse(line);
      if (e.type === "system" && e.subtype === "compact_boundary") {
        const kept = e.compactMetadata?.preservedMessages?.allUuids;
        out.push({ kept: new Set(Array.isArray(kept) ? kept.filter((u: unknown): u is string => typeof u === "string") : []) });
      } else out.push(...rowMessages(e, 16_000));
    } catch {}
  }
}

function bothParsed(buf: Buffer): { bytes: Parsed[]; text: Parsed[] } {
  const bytes: Parsed[] = [];
  const text: Parsed[] = [];
  parseRows(buf, 16_000, bytes);
  parseText(buf.toString("utf8"), text);
  return { bytes, text };
}

function queuedRow(sessionId: string, prompt: unknown, extra: Record<string, unknown> = {}): string {
  const uuid = `queued-${++n}`;
  return JSON.stringify({ type: "attachment", uuid, timestamp: "2026-10-14T01:00:00Z", sessionId, attachment: { type: "queued_command", prompt, source_uuid: `src-${uuid}`, ...extra } });
}

test("the byte test passes every line the text parser indexes", () => {
  const id = sid();
  const u = (content: unknown, extra = {}) => row(id, "user", content, extra);
  const a = (content: unknown, extra = {}) => row(id, "assistant", content, extra);
  const lines = [
    u("plain question"),
    u([{ type: "text", text: "block question" }, { type: "image", source: { type: "base64", data: "" } }]),
    u([{ type: "tool_result", tool_use_id: "t1", content: "out" }], { toolUseResult: { stdout: "out" } }),
    u([{ type: "tool_result", tool_use_id: "t2", content: "a result without its field" }]),
    u('a message quoting "toolUseResult": and "type":"assistant"'),
    u("summary", { isCompactSummary: true }),
    u("meta", { isMeta: true }),
    u("side", { isSidechain: true }),
    a([{ type: "text", text: "answer" }]),
    a([{ type: "thinking", thinking: "thinks of text, unquoted" }]),
    a([{ type: "tool_use", id: "t3", name: "Bash", input: { command: 'echo "text"' } }]),
    a([{ type: "tool_use", id: "t4", name: "Type", input: { text: "typed" } }]),
    a([{ type: "text", text: "failed" }], { isApiErrorMessage: true }),
    a([{ type: "text", text: "   " }, { type: "tool_use", id: "t5", name: "Read", input: {} }, { type: "text", text: "second block" }]),
    a([{ type: "text", text: "spaced block" }]).replace('{"type":"text","text":"spaced block"}', '{"type": "text", "text" : "spaced block"}'),
    queuedRow(id, "queued words"),
    queuedRow(id, [{ type: "text", text: "queued block" }]),
    queuedRow(id, "queued meta", { isMeta: true }),
    queuedRow(id, "forwarded", { forwardedIntent: "x" }),
    JSON.stringify({ type: "system", subtype: "compact_boundary", uuid: "cb", compactMetadata: { preservedMessages: { allUuids: ["k1", 2, "k2"] } } }),
    JSON.stringify({ type: "system", subtype: "local_command", content: '"type":"user"', uuid: "s1" }),
    JSON.stringify({ type: "progress", uuid: "p1", data: { message: { type: "assistant", message: { content: [{ type: "text", text: "progress text" }] } } } }),
    '{"type":"user","uuid":"broken","message":{"content":"text"',
    "",
    u("한국어 질문과 😀 그림 글자"),
    u("windows line end") + "\r",
  ];
  const plain = bothParsed(Buffer.from(lines.join("\n") + "\n"));
  assert.deepEqual(plain.bytes, plain.text);
  assert.equal(plain.bytes.length, 11);
  // Bytes that are not UTF-8, inside a message and just before a line's end.
  const [head, tail] = u("bad bytes here").split("bytes");
  const bad = Buffer.concat([Buffer.from(head), Buffer.from([0xff, 0xe2, 0x82]), Buffer.from(tail + "\n" + u("next")), Buffer.from([0xe2, 0x82, 0x0a]), Buffer.from(u("after"))]);
  const mixed = bothParsed(bad);
  assert.deepEqual(mixed.bytes, mixed.text);
  assert.equal(mixed.bytes.length, 2);
});

test("the byte test and the text parser agree on generated transcripts", () => {
  let seed = 20261208;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
  const words = ["text", '"text"', '"type":"text"', '"toolUseResult":', '"type":"user"', '"type":"assistant"', '"subtype":"compact_boundary"', "한글", "😀", "\\", '"', "\n", "\u0000", "\u001b[31m", "\ud800", "plain", " "];
  const say = () => Array.from({ length: 1 + Math.floor(rand() * 6) }, () => pick(words)).join(pick(["", " "]));
  const block = () =>
    pick([
      () => ({ type: "text", text: say() }),
      () => ({ type: "thinking", thinking: say() }),
      () => ({ type: "tool_use", id: "t", name: "Tool", input: rand() < 0.5 ? { text: say() } : { command: say() } }),
      () => ({ type: "tool_result", tool_use_id: "t", content: say() }),
      () => ({ type: "image", source: {} }),
    ])();
  const content = () => (rand() < 0.4 ? say() : Array.from({ length: Math.floor(rand() * 4) }, block));
  const flags = () => Object.fromEntries((["isMeta", "isSidechain", "isCompactSummary", "isApiErrorMessage"] as const).filter(() => rand() < 0.1).map((k) => [k, true]));
  const id = sid();
  const one = (): string => {
    const extra = { ...flags(), ...(rand() < 0.15 ? { toolUseResult: { stdout: say() } } : {}), ...(rand() < 0.2 ? { uuid: undefined } : {}) };
    const json = pick([
      () => row(id, pick(["user", "assistant"]), content(), extra),
      () => queuedRow(id, content(), rand() < 0.2 ? { isMeta: true } : {}),
      () => JSON.stringify({ type: "system", subtype: pick(["compact_boundary", "local_command"]), uuid: `s${++n}`, content: say(), compactMetadata: { preservedMessages: { allUuids: [say()] } } }),
      () => JSON.stringify({ type: pick(["progress", "summary", "custom-title", "file-history-snapshot"]), uuid: `o${++n}`, summary: say(), data: { message: { type: "assistant", content: [block()] } } }),
    ])();
    const spaced = rand() < 0.1 ? json.replace(/":/g, '": ') : json;
    return rand() < 0.05 ? spaced.slice(0, Math.floor(rand() * spaced.length)) : spaced;
  };
  let indexed = 0;
  for (let round = 0; round < 40; round++) {
    const parts: Buffer[] = [];
    for (let i = 0; i < 100; i++) {
      const line = Buffer.from(one() + "\n");
      if (rand() < 0.05) line[Math.floor(rand() * (line.length - 1))] = pick([0xff, 0xc3, 0xe2, 0x80]);
      parts.push(line);
    }
    const { bytes, text } = bothParsed(Buffer.concat(parts));
    assert.deepEqual(bytes, text, `round ${round}`);
    indexed += bytes.length;
  }
  assert.ok(indexed > 500, `indexed ${indexed}`);
});

type EntryShape = { text: string; ids: string[]; offset: number };
const entryOf = (s: InstanceType<typeof SessionSearch>, file: string) => (s as unknown as { entries: Map<string, EntryShape> }).entries.get(file);

test("a transcript read in chunks, and read again as it grows, indexes what one read of all of it does", async () => {
  const CHUNK = 1 << 20;
  const make = () => {
    const id = sid();
    const lines: string[] = [];
    const size = () => Buffer.byteLength(lines.map((l) => l + "\n").join(""));
    // A tool result sized so the next line's first character starts `before` bytes ahead of the chunk's end.
    const fill = (edge: number, next: string, char: string, before: number) => {
      const bare = row(id, "user", [{ type: "tool_result", tool_use_id: "t", content: "" }], { toolUseResult: { stdout: "" } });
      const at = Buffer.from(next).indexOf(Buffer.from(char));
      lines.push(bare.replace('"content":""', `"content":"${"x".repeat(edge - before - at - size() - Buffer.byteLength(bare) - 1)}"`));
      lines.push(next);
    };
    lines.push(row(id, "user", "첫 질문"));
    fill(CHUNK, row(id, "user", "경계를 넘는 말"), "경", 1);
    fill(2 * CHUNK, row(id, "assistant", [{ type: "text", text: "😀 그림 글자가 걸친 대답" }]), "😀", 2);
    lines.push(row(id, "user", `긴 말 ${"가".repeat(400_000)}`));
    lines.push(row(id, "assistant", [{ type: "text", text: "끝 대답" }]));
    return { id, lines };
  };
  const one = make();
  const two = make();
  const last = row(one.id, "user", "마지막에 쓰는 줄");
  const files = [write(one.id, one.lines), write(two.id, two.lines)];
  fs.appendFileSync(files[0], last.slice(0, 30));
  const expected = (file: string) => {
    const text = fs.readFileSync(file, "utf8");
    const messages: Parsed[] = [];
    parseText(text.slice(0, text.lastIndexOf("\n")), messages);
    const kept = messages.filter((m): m is Exclude<Parsed, { kept: Set<string> }> => !("kept" in m));
    return { text: kept.map((m) => m.text).join("\u0000"), ids: kept.map((m) => m.id), offset: Buffer.byteLength(text.slice(0, text.lastIndexOf("\n") + 1)) };
  };
  // Two files read at once, each in several chunks.
  const s = new SessionSearch();
  const other = new SessionSearch();
  await Promise.all([s.search("경계를", [summary(one.id, "", 2)]), other.search("경계를", [summary(two.id, "", 1)])]);
  for (const [search, file] of [[s, files[0]], [other, files[1]]] as const) {
    const got = entryOf(search, file)!;
    assert.deepEqual({ text: got.text, ids: got.ids, offset: got.offset }, expected(file));
    assert.equal(got.ids.length, 5);
  }
  assert.ok((await s.search("😀 걸친", [summary(one.id, "", 2)])).total === 1);
  // Appended: the rest of the last line and a line across the next chunk edge.
  fs.appendFileSync(files[0], last.slice(30) + "\n" + row(one.id, "assistant", [{ type: "text", text: `덧붙인 ${"나".repeat(400_000)}` }]) + "\n");
  assert.equal((await s.search("마지막에", [summary(one.id, "", 2)])).total, 1);
  const fresh = new SessionSearch();
  await fresh.search("마지막에", [summary(one.id, "", 2)]);
  assert.deepEqual(entryOf(s, files[0]), entryOf(fresh, files[0]));
  assert.deepEqual(entryOf(fresh, files[0])!.ids, expected(files[0]).ids);
});
