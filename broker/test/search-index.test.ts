import assert from "node:assert/strict";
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
