import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-home-"));
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
after(() => fs.rmSync(home, { recursive: true, force: true }));

const { SessionSearch } = await import("../src/sessions/search.ts");
const { projectDirName } = await import("../src/sessions/history.ts");
type Summary = import("../src/protocol.ts").SessionSummary;

const root = path.join(home, ".claude", "projects");
const cwd = path.join(home, "ws");
let n = 0;
const asRoot = process.getuid?.() === 0;

function row(sessionId: string, type: "user" | "assistant", text: string): string {
  const uuid = `${sessionId.slice(-4)}-${type}-${++n}`;
  const message = type === "user" ? { role: "user", content: text } : { role: "assistant", model: "claude-haiku", content: [{ type: "text", text }] };
  return JSON.stringify({ parentUuid: null, isSidechain: false, userType: "external", cwd, sessionId, version: "2.1.337", type, uuid, timestamp: new Date(Date.UTC(2026, 11, 1, 1, n % 60)).toISOString(), message });
}

// Transcripts each with a word of their own, older first, in a projects folder and an index file of the test's own.
function transcripts(count: number, o: { temp?: boolean[] } = {}) {
  const base = fs.mkdtempSync(path.join(home, "case-"));
  const projects = path.join(base, "projects");
  const dir = path.join(projects, projectDirName(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const sessions: Summary[] = [];
  const files: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
    const file = path.join(dir, `${id}.jsonl`);
    fs.writeFileSync(file, [row(id, "user", `question word-${i}`), row(id, "assistant", `answer about word-${i}`)].join("\n") + "\n");
    const at = new Date(Date.UTC(2026, 11, 1, 0, i));
    fs.utimesSync(file, at, at);
    sessions.push({ id, title: `title ${i}`, cwd, lastModified: at.getTime(), state: "inactive", ...(o.temp?.[i] ? { temp: { chip: "isolated" } as Summary["temp"] } : {}) });
    files.push(file);
  }
  return { projects, sessions, files, indexFile: path.join(base, "state", "search", "index.jsonl") };
}

// The bytes read through fs.promises.open, by file, until the returned function is called.
function reads(): () => Map<string, number> {
  const got = new Map<string, number>();
  const open = fs.promises.open;
  fs.promises.open = (async (file: fs.PathLike, ...rest: unknown[]) => {
    const fh = await (open as (...a: unknown[]) => Promise<fs.promises.FileHandle>)(file, ...rest);
    const read = fh.read.bind(fh);
    fh.read = (async (...a: unknown[]) => {
      const r = await (read as (...b: unknown[]) => Promise<{ bytesRead: number }>)(...a);
      got.set(String(file), (got.get(String(file)) ?? 0) + r.bytesRead);
      return r;
    }) as typeof fh.read;
    return fh;
  }) as typeof fs.promises.open;
  return () => {
    fs.promises.open = open;
    return got;
  };
}

const lines = (file: string) => fs.readFileSync(file, "utf8").trimEnd().split("\n");
const ids = (r: { results: { id: string }[] }) => r.results.map((x) => x.id);

test("a saved index answers the next start without reading the transcripts", { skip: asRoot }, async () => {
  const { projects, sessions, files, indexFile } = transcripts(3);
  const a = new SessionSearch({ warmGapMs: 0 }, projects, indexFile);
  await a.prewarm(sessions);
  await a.save();
  for (const f of files) fs.chmodSync(f, 0o000);
  try {
    const done = reads();
    const b = new SessionSearch({ warmGapMs: 0 }, projects, indexFile);
    await b.load();
    const r = await b.search("word-1", sessions);
    await b.prewarm(sessions);
    const read = done();
    assert.deepEqual(ids(r), [sessions[1].id]);
    assert.equal(r.pending, 0);
    assert.equal(r.results[0].snippets.length, 2);
    assert.deepEqual([...read.keys()].filter((f) => files.includes(f)), [], "no transcript is opened");
  } finally {
    for (const f of files) fs.chmodSync(f, 0o600);
  }
});

test("a transcript grown since the save is read from where the save stopped", async () => {
  const { projects, sessions, files, indexFile } = transcripts(2);
  const a = new SessionSearch({ warmGapMs: 0 }, projects, indexFile);
  await a.prewarm(sessions);
  await a.save();
  const before = fs.statSync(files[0]).size;
  const added = row(sessions[0].id, "assistant", "a later reply with fresh-word") + "\n";
  fs.appendFileSync(files[0], added);
  const done = reads();
  const b = new SessionSearch({ warmGapMs: 0 }, projects, indexFile);
  const r = await b.search("fresh-word", sessions);
  const read = done();
  assert.deepEqual(ids(r), [sessions[0].id]);
  assert.ok((await b.search("word-0", sessions)).total === 1, "what was saved is still found");
  assert.equal(read.get(files[0]), Math.min(256, before + added.length) + added.length, "the first bytes, to tell it was appended to, and what was added");
  assert.equal(read.get(files[1]), undefined);
});

test("an index of another format or limits is read from the transcripts again, then saved anew", async () => {
  const { projects, sessions, indexFile } = transcripts(2);
  const a = new SessionSearch({ warmGapMs: 0 }, projects, indexFile);
  await a.prewarm(sessions);
  await a.save();
  const saved = lines(indexFile);
  for (const head of [JSON.stringify({ ...JSON.parse(saved[0]), v: 0 }), JSON.stringify({ ...JSON.parse(saved[0]), transcriptChars: 10 })]) {
    fs.writeFileSync(indexFile, [head, ...saved.slice(1)].join("\n") + "\n");
    const done = reads();
    const b = new SessionSearch({ warmGapMs: 0 }, projects, indexFile);
    assert.deepEqual(ids(await b.search("word-1", sessions)), [sessions[1].id]);
    assert.equal(done().size, 2, "both transcripts are read");
    await b.save();
    assert.equal(lines(indexFile)[0], saved[0]);
  }
});

test("a cut or wrong line, and the line of a transcript gone, are left out; the gone one leaves the next save", async () => {
  const { projects, sessions, files, indexFile } = transcripts(3);
  const a = new SessionSearch({ warmGapMs: 0 }, projects, indexFile);
  await a.prewarm(sessions);
  await a.save();
  const [head, ...entries] = lines(indexFile);
  assert.equal(entries.length, 3);
  // Newest first: sessions 2, 1, 0.
  fs.writeFileSync(indexFile, [head, entries[0].slice(0, 40), JSON.stringify({ f: files[1], text: 5 }), entries[2], "[1]"].join("\n") + "\n");
  fs.rmSync(files[0]);
  const done = reads();
  const b = new SessionSearch({ warmGapMs: 0 }, projects, indexFile);
  const r = await b.search("word", sessions);
  const read = done();
  assert.deepEqual(ids(r).sort(), [sessions[1].id, sessions[2].id].sort());
  assert.deepEqual([...read.keys()].sort(), [files[1], files[2]].sort(), "the two left out are read again");
  await b.save();
  const after = lines(indexFile).slice(1).map((l) => JSON.parse(l).f);
  assert.deepEqual(after, [files[2], files[1]]);
});

test("a transcript removed since the last save leaves the index at the next save, with nothing else changed", async () => {
  const { projects, sessions, files, indexFile } = transcripts(2);
  const a = new SessionSearch({ warmGapMs: 0 }, projects, indexFile);
  await a.prewarm(sessions);
  await a.save();
  fs.rmSync(files[1]);
  await a.save();
  assert.deepEqual(
    lines(indexFile)
      .slice(1)
      .map((l) => JSON.parse(l).f),
    [files[0]],
  );
  assert.doesNotMatch(fs.readFileSync(indexFile, "utf8"), /word-1/);
});

test("warming drops the sessions no longer searched, and a temporary session's text never reaches the index", async () => {
  const { projects, sessions, indexFile } = transcripts(3, { temp: [false, false, true] });
  const a = new SessionSearch({ warmGapMs: 0 }, projects, indexFile);
  await a.prewarm(sessions);
  assert.equal((await a.search("word-2", sessions)).total, 0, "a temporary session is not searched");
  await a.save();
  assert.doesNotMatch(fs.readFileSync(indexFile, "utf8"), /word-2/);
  await a.prewarm([sessions[0]]);
  await a.save();
  assert.doesNotMatch(fs.readFileSync(indexFile, "utf8"), /word-1/, "a session hidden since goes");
  assert.match(fs.readFileSync(indexFile, "utf8"), /word-0/);
});

test("an empty list, or a projects folder that cannot be read for a while, drops nothing from the index", async () => {
  const { projects, sessions, files, indexFile } = transcripts(2);
  const a = new SessionSearch({ warmGapMs: 0 }, projects, indexFile);
  await a.prewarm(sessions);
  await a.save();
  const saved = fs.readFileSync(indexFile, "utf8");
  await a.prewarm([]);
  assert.equal((await a.search("word", [])).total, 0);
  fs.renameSync(projects, `${projects}.away`);
  await a.prewarm(sessions);
  await a.search("word", sessions);
  fs.renameSync(`${projects}.away`, projects);
  assert.equal(a.stats.transcripts, 2);
  await a.save();
  assert.equal(fs.readFileSync(indexFile, "utf8"), saved, "the saved index is left as it was");
  const done = reads();
  assert.equal((await a.search("word", sessions)).total, 2);
  assert.deepEqual([...done().keys()].filter((f) => files.includes(f)), [], "no transcript is read again");
});

test("the index is this user's alone, in a folder of its own, and written only when it changed", async () => {
  const { projects, sessions, indexFile } = transcripts(1);
  const a = new SessionSearch({ warmGapMs: 0 }, projects, indexFile);
  await a.save();
  assert.equal(fs.existsSync(indexFile), false, "nothing read, nothing written");
  await a.prewarm(sessions);
  await a.save();
  assert.equal(path.basename(path.dirname(indexFile)), "search");
  assert.equal(fs.statSync(indexFile).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(indexFile)).mode & 0o777, 0o700);
  const at = fs.statSync(indexFile).mtimeMs;
  await new Promise((r) => setTimeout(r, 20));
  await a.prewarm(sessions);
  await a.save();
  assert.equal(fs.statSync(indexFile).mtimeMs, at, "unchanged, not written again");
  assert.deepEqual(
    fs.readdirSync(path.dirname(indexFile)).filter((x) => x.endsWith(".tmp")),
    [],
  );
});

test("a save that cannot be written leaves the last index, and the next save writes it", async () => {
  const { projects, sessions, files, indexFile } = transcripts(2);
  const a = new SessionSearch({ warmGapMs: 0 }, projects, indexFile);
  await a.prewarm(sessions);
  await a.save();
  const before = fs.readFileSync(indexFile, "utf8");
  fs.appendFileSync(files[0], row(sessions[0].id, "user", "more words") + "\n");
  await a.search("more", sessions);
  // A folder where the save's own file goes: the write fails as on a full disk.
  const blocked = `${indexFile}.${process.pid}.tmp`;
  fs.mkdirSync(blocked);
  await a.save();
  assert.equal(fs.readFileSync(indexFile, "utf8"), before);
  fs.rmdirSync(blocked);
  await a.save();
  assert.match(fs.readFileSync(indexFile, "utf8"), /more words/);
  assert.deepEqual(fs.readdirSync(path.dirname(indexFile)), ["index.jsonl"]);
});

test("the index is read newest first up to the total and no further", async () => {
  const { projects, sessions, indexFile } = transcripts(3);
  const a = new SessionSearch({ warmGapMs: 0 }, projects, indexFile);
  await a.prewarm(sessions);
  await a.save();
  const one = lines(indexFile)
    .slice(1)
    .map((l) => JSON.parse(l).text.length as number);
  const b = new SessionSearch({ warmGapMs: 0, totalChars: one[0] + one[1] }, projects, indexFile);
  await b.load();
  assert.deepEqual(b.stats, { transcripts: 2, chars: one[0] + one[1] });
});

test("past the total, the transcripts changed longest ago are found by title alone, read again once changed or with room", async () => {
  const { projects, sessions, files } = transcripts(4);
  const full = new SessionSearch({ warmGapMs: 0 }, projects);
  await full.prewarm(sessions);
  const a = new SessionSearch({ warmGapMs: 0, totalChars: (full.stats.chars / 4) * 2 }, projects);
  await a.search("word", sessions);
  assert.equal(a.stats.transcripts, 2);
  const read = (done: () => Map<string, number>) => [...done().keys()].filter((f) => files.includes(f));
  let done = reads();
  assert.deepEqual(ids(await a.search("word", sessions)), [sessions[3].id, sessions[2].id]);
  assert.deepEqual(ids(await a.search("title 0", sessions)), [sessions[0].id]);
  assert.deepEqual(read(done), [], "no transcript is read again");
  const now = new Date();
  fs.utimesSync(files[1], now, now);
  done = reads();
  assert.deepEqual(ids(await a.search("word-1", sessions)), [sessions[1].id]);
  assert.deepEqual(read(done), [files[1]], "a changed one is read again");
  const shown = sessions.slice(0, 3);
  await a.search("word", shown);
  done = reads();
  assert.deepEqual(ids(await a.search("word", shown)), [sessions[2].id, sessions[1].id]);
  assert.deepEqual(read(done), [files[2]], "one is read again once a hidden session leaves room");
});

// The index's version and a digest of the entry a transcript of every kind of row gives: change how an entry's text is
// taken (search.ts, or typedText in items.ts) and this fails until INDEX_VERSION is raised and both are pinned anew.
const PINNED = { v: 1, digest: "6735d98b8cd144ea4412d79e1a87e62b7b09bb1c890cab3e6c85ac25ece8d0b1" };

test("an index entry's text is taken as INDEX_VERSION says", async () => {
  const id = "00000000-0000-4000-8000-0000000007f7";
  const base = { parentUuid: null, isSidechain: false, userType: "external", cwd, sessionId: id, version: "2.1.337" };
  const at = (m: number) => new Date(Date.UTC(2026, 11, 1, 2, m)).toISOString();
  const u = (uuid: string, m: number, content: unknown, extra = {}) => JSON.stringify({ ...base, type: "user", uuid, timestamp: at(m), message: { role: "user", content }, ...extra });
  const a = (uuid: string, m: number, content: unknown, extra = {}) =>
    JSON.stringify({ ...base, type: "assistant", uuid, timestamp: at(m), message: { role: "assistant", model: "claude-haiku", content }, ...extra });
  const q = (uuid: string, m: number, prompt: unknown, extra = {}) =>
    JSON.stringify({ ...base, type: "attachment", uuid, timestamp: at(m), attachment: { type: "queued_command", prompt, source_uuid: `${uuid}-src`, ...extra } });
  const rows = [
    u("u01", 0, "the first question, cut by the transcript's total"),
    u("u02", 1, "plain question about a café\tand a tab"),
    u("u03", 2, [{ type: "text", text: "block question" }, { type: "image", source: { type: "base64", data: "" } }, { type: "text", text: "second block" }]),
    a("a04", 3, [{ type: "text", text: "first answer" }, { type: "tool_use", id: "t1", name: "Bash", input: { command: "echo hidden" } }, { type: "text", text: "after the tool" }]),
    u("u05", 4, [{ type: "tool_result", tool_use_id: "t1", content: "hidden output" }], { toolUseResult: { stdout: "hidden output" } }),
    JSON.stringify({ type: "system", subtype: "compact_boundary", uuid: "cb6", timestamp: at(5), compactMetadata: { preservedMessages: { allUuids: ["u03"] } } }),
    u("u07", 6, "summary of what came before", { isCompactSummary: true }),
    u("u08", 7, "<system-reminder>context</system-reminder>"),
    u("u09", 8, "<command-name>/model</command-name><command-args>haiku</command-args>"),
    u("u10", 9, "<local-command-stdout>set</local-command-stdout>"),
    u("u11", 10, "[Request interrupted by user]"),
    u("u12", 11, "<task-notification>done</task-notification>"),
    u("u13", 12, 'Sent by another session\n<cross-session-message from-name="x">\nhi\n</cross-session-message>'),
    u("u14", 13, "meta", { isMeta: true }),
    u("u15", 14, "side", { isSidechain: true }),
    a("a16", 15, [{ type: "thinking", thinking: "hidden thinking" }]),
    a("a17", 16, [{ type: "text", text: "failed" }], { isApiErrorMessage: true }),
    q("q18", 17, "queued words"),
    q("q19", 18, [{ type: "text", text: "queued block" }]),
    q("q20", 19, "forwarded", { forwardedIntent: "x" }),
    u("u21", 20, "a long message ".repeat(8)),
    a("a04", 21, [{ type: "text", text: "first answer, written again" }]),
    a("a22", 22, [{ type: "text", text: "the last answer" }]),
  ];
  const projects = path.join(home, "pinned", "projects");
  const file = path.join(projects, projectDirName(cwd), `${id}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.join("\n") + "\n");
  const indexFile = path.join(home, "pinned", "state", "index.jsonl");
  const s = new SessionSearch({ messageChars: 40, transcriptChars: 200, warmGapMs: 0 }, projects, indexFile);
  await s.prewarm([{ id, title: "pinned", cwd, lastModified: 1, state: "inactive" }]);
  await s.save();
  const [head, line] = lines(indexFile);
  const { text, starts, ids, roles, ats, earlier } = JSON.parse(line!);
  const digest = createHash("sha256").update(JSON.stringify({ text, starts, ids, roles, ats, earlier })).digest("hex");
  assert.ok(!ids.includes("u01") && ids.includes("u21"), "the transcript's total cuts the first message of the fixture alone");
  assert.deepEqual({ v: JSON.parse(head!).v, digest }, PINNED, "an entry holds other text now: raise INDEX_VERSION in search.ts, then pin it and the digest here");
});
