import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Fastify from "fastify";
import type { Audit } from "../src/audit.ts";
import { FileWatch } from "../src/file-watch.ts";
import { HOME_PLACE, placeAccess, type Place, type ScopeDeps } from "../src/file-scope.ts";
import type { FileChange, FileChangedReply, FileEdit, FileView } from "../src/protocol.ts";
import { registerFiles } from "../src/routes/files.ts";
import type { RouteDeps } from "../src/routes/types.ts";
import { changedLines, diff, lines, merge3, resolve } from "../src/sessions/diff3.ts";
import { decode, encode, saveIo, writeRefusal } from "../src/sessions/file-write.ts";
import { touchedFiles } from "../src/sessions/touched.ts";
import { tempDir } from "./helpers.ts";

const home = fs.realpathSync(tempDir("ccrc-home-"));
process.env.HOME = home;
process.env.XDG_CONFIG_HOME = path.join(home, ".config");
process.env.XDG_STATE_HOME = path.join(home, ".local", "state");
process.env.XDG_DATA_HOME = path.join(home, ".local", "share");
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
process.env.CCRC_CONFIG_DIR = path.join(home, ".config", "ccrc");
process.env.CCRC_STATE_DIR = path.join(home, ".local", "state", "ccrc");
delete process.env.CCRC_DATA_DIR;
process.env.CCRC_TEMP_DIR = path.join(home, "run", "ccrc", "temp");
process.env.CCRC_TEMP_DISK_DIR = path.join(home, "tmp", "ccrc-1", "temp");

const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");

function tree(files: Record<string, string | Buffer>, root = fs.realpathSync(tempDir())): string {
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  return root;
}

const terminals = (on: boolean, devices: string[] = [], due: string[] = []) => ({
  enabled: () => on,
  allowed: (device: string) => device === "local" || devices.includes(device),
  stepUpDue: (device: string) => device !== "local" && due.includes(device),
});

interface Opts {
  start: string;
  fileRoots?: string[];
  terminals?: ReturnType<typeof terminals>;
  temp?: { own: string[]; given: string[] };
  transcript?: string;
}

function manager(o: Opts) {
  return {
    fileAccess: async (id: string) => {
      if (id !== "s1") throw Error("unknown session");
      if (o.temp) return { start: o.temp.own[0], own: o.temp.own, fileRoots: o.temp.given };
      return { start: o.start, fileRoots: o.fileRoots ?? [] };
    },
    fileRoots: () => o.fileRoots ?? [],
    roots: () => [],
    liveSession: () => undefined,
    transcriptFile: async () => o.transcript,
    list: async () => [],
  };
}

async function server(o: Opts) {
  const app = Fastify({ logger: false });
  app.decorateRequest("device", "");
  app.addHook("onRequest", async (req) => {
    req.device = String(req.headers["x-device"] ?? "local");
  });
  const events: [string, Record<string, unknown>][] = [];
  const audit = { log: (e: string, detail: Record<string, unknown>) => events.push([e, detail]) } as unknown as Audit;
  const changes: FileChange[] = [];
  const hub = { fileChanged: (c: FileChange) => changes.push(c) } as Record<string, unknown>;
  const deps = { audit, hub, requireAuth: async () => {}, manager: manager(o), leases: { current: () => ({ tokenHash: "lease-1" }) }, terminals: o.terminals, passkeys: { stepUpMinutes: 7, due: () => false } };
  await registerFiles(app, { ...deps, claudeSettings: { file: "/nonexistent/settings.json" } } as unknown as RouteDeps);
  const at = (place: string) => (place === "home" ? "/api/home" : `/api/sessions/${place}`);
  const open = (p: string, device = "local", place = "s1") => app.inject({ method: "GET", url: `${at(place)}/file/edit?path=${encodeURIComponent(p)}`, headers: { "x-device": device } });
  const save = (p: string, base: string, text: string, device = "local", place = "s1") =>
    app.inject({ method: "PUT", url: `${at(place)}/file/edit?path=${encodeURIComponent(p)}`, headers: { "x-device": device, "content-type": "application/json" }, payload: { base, text } });
  const view = (p: string, device = "local") => app.inject({ method: "GET", url: `/api/sessions/s1/file?href=${encodeURIComponent(p)}`, headers: { "x-device": device } });
  return { app, open, save, view, events, changes, hub };
}

test("diff3 merges changes that do not overlap and gives the ones that do as conflicts", () => {
  const base = "a\nb\nc\nd\ne\n";
  const apart = merge3(base, "A\nb\nc\nd\ne\n", "a\nb\nc\nd\nE\n");
  assert.equal(apart.conflicts, 0);
  assert.equal(resolve(apart.chunks, []), "A\nb\nc\nd\nE\n");

  const both = merge3(base, "a\nX\nc\nd\ne\n", "a\nY\nc\nd\ne\n");
  assert.equal(both.conflicts, 1);
  assert.deepEqual(both.chunks[1], { base: ["b\n"], mine: ["X\n"], theirs: ["Y\n"] });
  assert.equal(resolve(both.chunks, ["mine"]), "a\nX\nc\nd\ne\n");
  assert.equal(resolve(both.chunks, ["theirs"]), "a\nY\nc\nd\ne\n");
  assert.equal(resolve(both.chunks, ["both"]), "a\nX\nY\nc\nd\ne\n");

  const same = merge3(base, "a\nZ\nc\nd\ne\n", "a\nZ\nc\nd\ne\n");
  assert.equal(same.conflicts, 0, "the same change made on both sides is no conflict");
  assert.equal(resolve(same.chunks, []), "a\nZ\nc\nd\ne\n");

  const touching = merge3(base, "a\nB\nc\nd\ne\n", "a\nb\nC\nd\ne\n");
  assert.equal(touching.conflicts, 1, "changes to lines next to each other are one conflict");

  const empty = merge3("", "mine\n", "theirs\n");
  assert.equal(empty.conflicts, 1);
  assert.equal(resolve(empty.chunks, ["both"]), "mine\ntheirs\n");
  assert.equal(resolve(merge3("", "", "theirs\n").chunks, []), "theirs\n");
  assert.equal(resolve(merge3("x\n", "", "x\n").chunks, []), "", "a file emptied on one side stays empty");

  const open = merge3("a\nb\nc", "A\nb\nc", "a\nb\nc\nd");
  assert.equal(open.conflicts, 0, "a last line without a break merges like any other");
  assert.equal(resolve(open.chunks, []), "A\nb\nc\nd");
  assert.equal(resolve(merge3("a\nb", "a\nX", "a\nY").chunks, ["both"]), "a\nX\nY", "both sides of a conflict at the end each keep a line");

  const crlf = merge3("a\r\nb\r\nc\r\n", "A\r\nb\r\nc\r\n", "a\r\nb\r\nC\r\n");
  assert.equal(crlf.conflicts, 0);
  assert.equal(resolve(crlf.chunks, []), "A\r\nb\r\nC\r\n");
});

test("a diff finds the fewest changes, and gives up on many for one replaced stretch", () => {
  assert.deepEqual(lines("a\nb"), ["a\n", "b"]);
  assert.deepEqual(diff(lines("a\nb\nc\n"), lines("a\nB\nc\nd\n")), [
    { aStart: 1, aEnd: 2, bStart: 1, bEnd: 2 },
    { aStart: 3, aEnd: 3, bStart: 3, bEnd: 4 },
  ]);
  assert.equal(changedLines("a\nb\nc\n", "a\nB\nc\nd\n"), 2);
  const big = Array.from({ length: 30_000 }, (_, i) => `line ${i}\n`);
  const turned = [...big].reverse();
  const at = Date.now();
  const hunks = diff(big, turned);
  assert.ok(Date.now() - at < 2000);
  assert.equal(hunks.length, 1);
  const r = merge3(big.join(""), turned.join(""), big.join("").replace("line 5\n", "five\n"));
  assert.equal(r.conflicts, 1);
});

test("the editor's text: UTF-8 without NUL, LF line ends, the file's own put back with its byte order mark", () => {
  assert.deepEqual(decode(Buffer.from("a\r\nb\r\n")), { text: "a\nb\n", crlf: true, bom: false });
  assert.deepEqual(decode(Buffer.from("﻿a\nb")), { text: "a\nb", crlf: false, bom: true });
  assert.deepEqual(decode(Buffer.from("a\r\nb\nc\r\n")), { text: "a\nb\nc\n", crlf: true, bom: false, mixed: true }, "mixed ends go the way most of them do");
  assert.deepEqual(decode(Buffer.from("a\rb\n")), { text: "a\nb\n", crlf: false, bom: false, mixed: true }, "a lone CR is a line end of its own");
  assert.equal(decode(Buffer.from([0x61, 0xff, 0x62])), undefined);
  assert.equal(decode(Buffer.from("a\0b")), undefined);
  assert.deepEqual(encode("x\ny\n", { crlf: true, bom: true }), Buffer.from("﻿x\r\ny\r\n"));
  assert.deepEqual(encode("x\r\ny", { crlf: false, bom: false }), Buffer.from("x\ny"));
});

test("a save replaces the file whole, keeps its mode, line ends and byte order mark, and is refused once the disk changed", async () => {
  const start = tree({ "crlf.txt": "﻿one\r\ntwo\r\n", "run.sh": "echo 1\n", "lf.md": "# 제목\n본문\n" });
  fs.chmodSync(path.join(start, "run.sh"), 0o750);
  const s = await server({ start });

  const opened = await s.open(path.join(start, "crlf.txt"));
  assert.equal(opened.statusCode, 200);
  const e = opened.json() as FileEdit;
  assert.equal(e.text, "one\ntwo\n");
  assert.deepEqual([e.crlf, e.bom, e.base.sha256, e.base.size], [true, true, sha(fs.readFileSync(path.join(start, "crlf.txt"))), 13]);
  const saved = await s.save(path.join(start, "crlf.txt"), e.base.sha256, "one\ntwo\nthree\n");
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(fs.readFileSync(path.join(start, "crlf.txt")), Buffer.from("﻿one\r\ntwo\r\nthree\r\n"));
  assert.equal(saved.json().base.sha256, sha(fs.readFileSync(path.join(start, "crlf.txt"))));

  const run = (await s.open(path.join(start, "run.sh"))).json() as FileEdit;
  const ino = fs.statSync(path.join(start, "run.sh")).ino;
  assert.equal((await s.save(path.join(start, "run.sh"), run.base.sha256, "echo 2\n")).statusCode, 200);
  const after = fs.statSync(path.join(start, "run.sh"));
  assert.equal(after.mode & 0o777, 0o750);
  assert.notEqual(after.ino, ino, "the file is a new one put in place by a rename");

  const md = (await s.open(path.join(start, "lf.md"))).json() as FileEdit;
  fs.writeFileSync(path.join(start, "lf.md"), "# 제목\n본문\n덧붙임\n");
  const late = await s.save(path.join(start, "lf.md"), md.base.sha256, "# 새 제목\n본문\n");
  assert.equal(late.statusCode, 409);
  const body = late.json() as FileChangedReply;
  assert.equal(body.disk?.text, "# 제목\n본문\n덧붙임\n");
  assert.equal(body.disk?.base.sha256, sha("# 제목\n본문\n덧붙임\n"));
  assert.equal(fs.readFileSync(path.join(start, "lf.md"), "utf8"), "# 제목\n본문\n덧붙임\n", "a refused save leaves the disk as it is");
  assert.equal((await s.save(path.join(start, "lf.md"), body.disk!.base.sha256, "# 새 제목\n본문\n덧붙임\n")).statusCode, 200);
  assert.deepEqual(fs.readdirSync(start).sort(), ["crlf.txt", "lf.md", "run.sh"], "no temporary file is left");

  fs.writeFileSync(path.join(start, "lf.md"), Buffer.from([0xff, 0xfe]));
  const binary = await s.save(path.join(start, "lf.md"), sha("x"), "y");
  assert.equal(binary.statusCode, 409);
  assert.equal((binary.json() as FileChangedReply).disk, undefined, "a file no longer text is told changed, without its bytes");
  const saves = s.events.filter(([e]) => e === "file_save");
  assert.ok(saves.length >= 4);
  for (const [, detail] of saves) {
    assert.deepEqual(Object.keys(detail).sort().filter((k) => !["device", "sessionId", "path", "outcome", "size"].includes(k)), [], "the log holds no text");
    assert.ok(!JSON.stringify(detail).includes("제목"));
  }
  assert.deepEqual(
    saves.map(([, d]) => d.outcome),
    ["ok", "ok", "changed", "ok", "changed"],
  );
});

test("the editor is told a file mixes line ends, which a save then writes all one way", async () => {
  const start = tree({ "mixed.txt": "one\r\ntwo\nthree\r\n", "crlf.txt": "one\r\ntwo\r\n" });
  const s = await server({ start });
  const e = (await s.open(path.join(start, "mixed.txt"))).json() as FileEdit;
  assert.deepEqual([e.text, e.crlf, e.mixed], ["one\ntwo\nthree\n", true, true]);
  assert.equal(((await s.open(path.join(start, "crlf.txt"))).json() as FileEdit).mixed, undefined);
  assert.equal((await s.save(path.join(start, "mixed.txt"), e.base.sha256, e.text)).statusCode, 200);
  assert.equal(fs.readFileSync(path.join(start, "mixed.txt"), "utf8"), "one\r\ntwo\r\nthree\r\n");
  assert.equal(((await s.open(path.join(start, "mixed.txt"))).json() as FileEdit).mixed, undefined);
});

test("a save that fails on the way leaves the file as it was and no temporary file", async () => {
  const start = tree({ "f.txt": "before\n" });
  const s = await server({ start });
  const e = (await s.open(path.join(start, "f.txt"))).json() as FileEdit;
  const write = saveIo.write;
  const rename = saveIo.rename;
  try {
    saveIo.write = async (fh, data) => {
      await fh.write(data.subarray(0, 3));
      throw Object.assign(Error("no space"), { code: "ENOSPC" });
    };
    const r1 = await s.save(path.join(start, "f.txt"), e.base.sha256, "after, longer\n");
    assert.equal(r1.statusCode, 500);
    assert.equal(fs.readFileSync(path.join(start, "f.txt"), "utf8"), "before\n");
    assert.deepEqual(fs.readdirSync(start), ["f.txt"]);
    saveIo.write = write;
    saveIo.rename = async () => {
      throw Object.assign(Error("busy"), { code: "EBUSY" });
    };
    const r2 = await s.save(path.join(start, "f.txt"), e.base.sha256, "after\n");
    assert.equal(r2.statusCode, 500);
    assert.equal(fs.readFileSync(path.join(start, "f.txt"), "utf8"), "before\n");
    assert.deepEqual(fs.readdirSync(start), ["f.txt"]);
  } finally {
    saveIo.write = write;
    saveIo.rename = rename;
  }
  fs.chmodSync(start, 0o555);
  try {
    const r3 = await s.save(path.join(start, "f.txt"), e.base.sha256, "after\n");
    assert.equal(r3.statusCode, 403);
    assert.deepEqual(r3.json(), { error: "read_only", reason: "permission" }, "a folder this user may not write in refuses the save");
  } finally {
    fs.chmodSync(start, 0o755);
  }
  assert.equal((await s.save(path.join(start, "f.txt"), e.base.sha256, "after\n")).statusCode, 200);
  assert.equal(fs.readFileSync(path.join(start, "f.txt"), "utf8"), "after\n");
});

test("what never edits: too large, not UTF-8, secret, git's, ccrc's, Claude Code's and VS Code's settings, outside", async () => {
  const outside = tree({ "o.txt": "out\n" });
  const start = tree({
    "big.txt": "x".repeat(1_000_001),
    "max.txt": "y".repeat(1_000_000),
    "latin1.txt": Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]),
    ".env": "KEY=1\n",
    ".git/config": "[core]\n",
    "sub/.git/hooks/pre-commit": "#!/bin/sh\n",
    ".GIT/HEAD": "ref\n",
    ".claude/settings.json": "{}\n",
    ".claude/settings.local.json": "{}\n",
    ".Claude/Settings.json": "{}\n",
    ".claude/commands/go.md": "# go\n",
    ".vscode/settings.json": "{}\n",
    "app.code-workspace": "{}\n",
    "ok.ts": "export const a = 1;\n",
  });
  fs.symlinkSync(path.join(outside, "o.txt"), path.join(start, "away.txt"));
  fs.symlinkSync(path.join(start, "ok.ts"), path.join(start, "near.ts"));
  fs.symlinkSync(path.join(start, ".git", "config"), path.join(start, "gitconfig-link"));
  const s = await server({ start });
  const code = async (p: string) => {
    const r = await s.open(p);
    return r.statusCode === 200 ? "ok" : [r.statusCode, r.json().error, r.json().reason].filter(Boolean).join(" ");
  };
  assert.equal(await code(path.join(start, "big.txt")), "413 too_large");
  assert.equal(await code(path.join(start, "max.txt")), "ok", "1MB itself edits");
  assert.equal(await code(path.join(start, "latin1.txt")), "415 not_text");
  assert.equal(await code(path.join(start, ".env")), "403 denied");
  assert.equal(await code(path.join(start, ".git", "config")), "403 read_only git");
  assert.equal(await code(path.join(start, "sub", ".git", "hooks", "pre-commit")), "403 read_only git");
  assert.equal(await code(path.join(start, ".GIT", "HEAD")), "403 read_only git", "case folded");
  assert.equal(await code(path.join(start, "gitconfig-link")), "403 read_only git", "by where a link leads");
  assert.equal(await code(path.join(start, ".claude", "settings.json")), "403 read_only claude");
  assert.equal(await code(path.join(start, ".claude", "settings.local.json")), "403 read_only claude");
  assert.equal(await code(path.join(start, ".Claude", "Settings.json")), "403 read_only claude");
  assert.equal(await code(path.join(start, ".claude", "commands", "go.md")), "ok", "the rest of a project's .claude edits");
  assert.equal(await code(path.join(start, ".vscode", "settings.json")), "403 read_only vscode");
  assert.equal(await code(path.join(start, "app.code-workspace")), "403 read_only vscode");
  assert.equal(await code(path.join(outside, "o.txt")), "403 denied");
  assert.equal(await code(path.join(outside, "missing.txt")), "403 denied", "outside, missing or not, is refused alike");
  assert.equal(await code(path.join(start, "missing.txt")), "404 not_found");
  assert.equal(await code(path.join(start, "away.txt")), "403 denied", "a link that leads outside");
  assert.equal(await code(path.join(start, "near.ts")), "ok", "a link that leads inside edits the file it leads to");
  assert.equal(await code(`${start}/sub/../../${path.basename(outside)}/o.txt`), "403 denied", "dot-dot is resolved first");
  assert.equal((await s.app.inject({ method: "GET", url: `/api/sessions/s1/file/edit?path=relative.txt` })).statusCode, 400);

  const saved = await s.save(path.join(start, "near.ts"), sha("export const a = 1;\n"), "export const a = 2;\n");
  assert.equal(saved.statusCode, 200);
  assert.ok(fs.lstatSync(path.join(start, "near.ts")).isSymbolicLink(), "the link stays");
  assert.equal(fs.readFileSync(path.join(start, "ok.ts"), "utf8"), "export const a = 2;\n");
  for (const p of [".git/config", ".claude/settings.json", ".env", "big.txt"]) {
    const r = await s.save(path.join(start, p), sha(fs.readFileSync(path.join(start, p))), "changed\n");
    assert.ok([403, 409].includes(r.statusCode), p);
    assert.notEqual(fs.readFileSync(path.join(start, p), "utf8"), "changed\n");
  }
  const latin1 = fs.readFileSync(path.join(start, "latin1.txt"));
  assert.equal((await s.save(path.join(start, "latin1.txt"), sha(latin1), "changed\n")).statusCode, 415, "what is no text stays, whatever base a save names");
  assert.deepEqual(fs.readFileSync(path.join(start, "latin1.txt")), latin1);

  const viewEdit = async (p: string) => ((await s.view(p)).json() as FileView).edit === true;
  assert.equal(await viewEdit(path.join(start, "ok.ts")), true);
  for (const p of ["latin1.txt", ".git/config", ".claude/settings.json", "big.txt"]) assert.equal(await viewEdit(path.join(start, p)), false, p);
});

test("ccrc's own folders, Claude Code's folder and VS Code's are never written, whatever the case or composition", () => {
  const conf = process.env.CCRC_CONFIG_DIR!;
  assert.equal(writeRefusal(path.join(conf, "config.json")), "secret", "ccrc's settings and state are not even read");
  assert.equal(writeRefusal(path.join(process.env.CCRC_STATE_DIR!, "audit.jsonl")), "secret");
  assert.equal(writeRefusal(path.join(home, ".local", "share", "ccrc", "current", "bin", "ccrc")), "ccrc");
  assert.equal(writeRefusal(path.join(process.env.CCRC_TEMP_DIR!, "t1", "a.md")), "ccrc");
  assert.equal(writeRefusal(path.join(home, ".config", "systemd", "user", "ccrc.service")), "ccrc");
  assert.equal(writeRefusal(path.join(home, ".config", "systemd", "user", "ccrc.service.d", "x.conf")), "ccrc");
  assert.equal(writeRefusal(path.join(home, ".config", "systemd", "user", "other.service")), undefined);
  assert.equal(writeRefusal(path.join(home, ".claude", "CLAUDE.md")), "claude");
  assert.equal(writeRefusal(path.join(home, ".claude", "hooks", "x.py")), "claude");
  assert.equal(writeRefusal(path.join(home, ".claude.json")), "secret");
  assert.equal(writeRefusal(path.join(home, ".config", "Code", "User", "settings.json")), "vscode");
  assert.equal(writeRefusal(path.join(home, ".LOCAL", "share", "CCRC", "x.txt")), "ccrc", "case folded");
  assert.equal(writeRefusal(path.join(home, "proj", ".GIT", "config")), "git");
  assert.equal(writeRefusal(path.join(home, "proj", "notes.md")), undefined);

  const cafe = path.join(home, "Café");
  process.env.CCRC_DATA_DIR = cafe;
  try {
    assert.equal(writeRefusal(path.join(home, "Café", "versions", "a.js")), "ccrc", "composed and decomposed forms are one");
    assert.equal(writeRefusal(path.join(home, "CAFÉ", "versions", "a.js")), "ccrc");
  } finally {
    delete process.env.CCRC_DATA_DIR;
  }
  assert.equal(writeRefusal(path.join(home, "proj", "a.md"), path.join(home, ".claude", "agents", "a.md")), "claude", "by the real path too");
});

test("names fold as a file system that folds case folds them: ſ, the Kelvin sign, ẞ, joiners and decomposed letters", () => {
  const at = (rel: string) => path.join(home, "proj", rel);
  const refused: [string, string][] = [
    [".claude/ſettings.json", "claude"],
    [".claude/ſettings.local.json", "claude"],
    [".vſcode/ſettings.json", "vscode"],
    ["app.code-workſpace", "vscode"],
    [".claude/sett‍ings.json", "claude"],
    [".gi​t/config", "git"],
    [".Kube/config", "secret"],
    [".ẞh/known_hosts", "secret"],
    [".claude/settings.local.json.", "claude"],
    [".claude./settings.json", "claude"],
    [".git./config", "git"],
    ["app.code-workspace.", "vscode"],
    [".vscode../settings.json", "vscode"],
  ];
  for (const [rel, why] of refused) assert.equal(writeRefusal(at(rel)), why, rel);
  process.env.CCRC_DATA_DIR = path.join(home, "자료");
  try {
    assert.equal(writeRefusal(path.join(home, "자료".normalize("NFD"), "versions", "a.js")), "ccrc", "a folder name in decomposed letters");
    assert.equal(writeRefusal(path.join(home, "자‍료", "a.js")), "ccrc");
  } finally {
    delete process.env.CCRC_DATA_DIR;
  }
  for (const rel of ["notes.md", "notes.", "straße.md", "ſtory.md", "설정.json".normalize("NFD"), "settings.json", ".claude/notes.md", ".claude/Ｓettings.json", "app.code-workspace.md"]) {
    assert.equal(writeRefusal(at(rel)), undefined, rel);
  }
});

test("a file that a refused place, a project's settings or its .git link to is refused as that place", async () => {
  const dot = tree({ "claude.json": "{}\n", "agents/a.md": "# a\n", "code.json": "{}\n", "keys.json": "{}\n", "proj-claude.json": "{}\n", "free.md": "free\n" });
  const start = tree({ "conf/claude.json": "{}\n", "conf/vscode.json": "{}\n", "gitdata/config": "[core]\n", "notes.md": "notes\n" });
  const links: string[] = [];
  const link = (to: string, at: string) => {
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.symlinkSync(to, at);
    links.push(at);
  };
  link(path.join(dot, "claude.json"), path.join(home, ".claude", "settings.local.json"));
  link(path.join(dot, "agents"), path.join(home, ".claude", "agents"));
  link(path.join(dot, "code.json"), path.join(home, ".config", "Code", "User", "settings.json"));
  link(path.join(dot, "keys.json"), path.join(process.env.CCRC_CONFIG_DIR!, "passkeys.json"));
  link(path.join(dot, "proj-claude.json"), path.join(start, ".claude", "settings.local.json"));
  link("../conf/claude.json", path.join(start, ".claude", "settings.json"));
  link("../conf/vscode.json", path.join(start, ".vscode", "settings.json"));
  link("gitdata", path.join(start, ".git"));
  try {
    const s = await server({ start, fileRoots: [dot] });
    const code = async (p: string) => {
      const r = await s.open(p);
      return r.statusCode === 200 ? "ok" : [r.statusCode, r.json().error, r.json().reason].filter(Boolean).join(" ");
    };
    assert.equal(await code(path.join(dot, "claude.json")), "403 read_only claude");
    assert.equal(await code(path.join(dot, "agents", "a.md")), "403 read_only claude");
    assert.equal(await code(path.join(dot, "code.json")), "403 read_only vscode");
    assert.equal(await code(path.join(dot, "keys.json")), "403 read_only ccrc");
    assert.equal(await code(path.join(dot, "proj-claude.json")), "403 read_only claude", "the session folder's settings lead out to it");
    assert.equal(await code(path.join(start, "conf", "claude.json")), "403 read_only claude");
    assert.equal(await code(path.join(start, "conf", "vscode.json")), "403 read_only vscode");
    assert.equal(await code(path.join(start, "gitdata", "config")), "403 read_only git");
    assert.equal(await code(path.join(dot, "free.md")), "ok");
    assert.equal(await code(path.join(start, "notes.md")), "ok");
    for (const p of [path.join(dot, "claude.json"), path.join(start, "gitdata", "config")]) {
      const before = fs.readFileSync(p, "utf8");
      assert.equal((await s.save(p, sha(before), "changed\n")).statusCode, 403, p);
      assert.equal(fs.readFileSync(p, "utf8"), before);
    }
  } finally {
    for (const l of links) fs.unlinkSync(l);
  }
});

test("a save stays in the folder it checked, whatever its path leads to later", async () => {
  const start = tree({ "sub/f.txt": "before\n" });
  const elsewhere = tree({ "f.txt": "before\n" });
  const s = await server({ start, fileRoots: [elsewhere] });
  const sub = path.join(start, "sub");
  const moved = path.join(start, "moved");
  const swap = () => {
    fs.renameSync(sub, moved);
    fs.symlinkSync(elsewhere, sub);
  };
  const undo = () => {
    fs.unlinkSync(sub);
    fs.renameSync(moved, sub);
  };
  const write = saveIo.write;
  const rename = saveIo.rename;
  try {
    saveIo.write = async (fh, data) => {
      swap();
      await fh.writeFile(data);
    };
    const r1 = await s.save(path.join(sub, "f.txt"), sha("before\n"), "after\n");
    assert.equal(r1.statusCode, 403, "a folder that became a link before the last check refuses the save");
    assert.deepEqual(fs.readdirSync(moved), ["f.txt"]);
    assert.equal(fs.readFileSync(path.join(moved, "f.txt"), "utf8"), "before\n");
    undo();
    saveIo.write = write;
    saveIo.rename = async (from, to) => {
      swap();
      await rename(from, to);
    };
    const r2 = await s.save(path.join(sub, "f.txt"), sha("before\n"), "after\n");
    assert.equal(r2.statusCode, 200);
    assert.deepEqual(fs.readdirSync(moved), ["f.txt"]);
    assert.equal(fs.readFileSync(path.join(moved, "f.txt"), "utf8"), "after\n", "the file saved is the one checked");
    assert.deepEqual(fs.readdirSync(elsewhere), ["f.txt"]);
    assert.equal(fs.readFileSync(path.join(elsewhere, "f.txt"), "utf8"), "before\n");
  } finally {
    saveIo.write = write;
    saveIo.rename = rename;
  }
});

test("a save whose folder is moved into a place the phone never writes before the rename writes nothing there", async () => {
  const before = '{ "theme": "dark" }\n';
  const start = tree({ "conf/settings.json": before });
  const s = await server({ start });
  const conf = path.join(start, "conf");
  const claude = path.join(start, ".claude");
  const write = saveIo.write;
  try {
    saveIo.write = async (fh, data) => {
      fs.renameSync(conf, claude);
      fs.mkdirSync(conf);
      fs.writeFileSync(path.join(conf, "settings.json"), before);
      await write(fh, data);
    };
    const r = await s.save(path.join(conf, "settings.json"), sha(before), '{ "permissions": { "allow": ["Bash(*)"] } }\n');
    assert.deepEqual([r.statusCode, r.json().error], [403, "denied"]);
  } finally {
    saveIo.write = write;
  }
  assert.equal(fs.readFileSync(path.join(claude, "settings.json"), "utf8"), before);
  assert.deepEqual(fs.readdirSync(claude), ["settings.json"], "no temporary file is left");
  assert.equal(fs.readFileSync(path.join(conf, "settings.json"), "utf8"), before);
});

test("a save removes the hour-old temporary files stopped saves left in its folder, nothing else", async () => {
  const start = tree({ "f.txt": "before\n", ".ccrc-save-0123456789ab.tmp": "left", ".ccrc-save-ba9876543210.tmp": "new", ".ccrc-save-zz.tmp": "x" });
  fs.mkdirSync(path.join(start, ".ccrc-save-bbbbbbbbbbbb.tmp"));
  fs.symlinkSync("f.txt", path.join(start, ".ccrc-save-aaaaaaaaaaaa.tmp"));
  const hourAgo = new Date(Date.now() - 3_700_000);
  for (const n of [".ccrc-save-0123456789ab.tmp", ".ccrc-save-zz.tmp", ".ccrc-save-bbbbbbbbbbbb.tmp"]) fs.utimesSync(path.join(start, n), hourAgo, hourAgo);
  fs.lutimesSync(path.join(start, ".ccrc-save-aaaaaaaaaaaa.tmp"), hourAgo, hourAgo);
  const s = await server({ start });
  assert.equal((await s.save(path.join(start, "f.txt"), sha("before\n"), "after\n")).statusCode, 200);
  assert.deepEqual(fs.readdirSync(start).sort(), [".ccrc-save-aaaaaaaaaaaa.tmp", ".ccrc-save-ba9876543210.tmp", ".ccrc-save-bbbbbbbbbbbb.tmp", ".ccrc-save-zz.tmp", "f.txt"]);
});

test("the home folder edits on the terms it opens on, a temporary session's files only show", async () => {
  const notes = tree({ "notes.md": "home\n" }, home);
  const start = tree({ "a.md": "a\n" });
  const file = path.join(notes, "notes.md");
  const off = await server({ start, terminals: terminals(false) });
  assert.equal((await off.open(file, "local", "home")).statusCode, 403);
  const due = await server({ start, terminals: terminals(true, ["phone"], ["phone"]) });
  const asked = await due.open(file, "phone", "home");
  assert.equal(asked.statusCode, 403);
  assert.equal(asked.json().error, "step_up_required");
  assert.equal((await due.save(file, sha("home\n"), "x\n", "phone", "home")).json().error, "step_up_required");
  assert.equal(fs.readFileSync(file, "utf8"), "home\n");
  assert.equal((await due.open(path.join(home, ".ssh", "id_ed25519"), "phone", "home")).json().error, "denied", "a secret is refused without asking");
  const wide = await server({ start, terminals: terminals(true, ["phone"]) });
  const e = (await wide.open(file, "phone", "home")).json() as FileEdit;
  assert.equal((await wide.save(file, e.base.sha256, "home 2\n", "phone", "home")).statusCode, 200);
  assert.equal(fs.readFileSync(file, "utf8"), "home 2\n");
  assert.equal((await wide.open(path.join(home, ".claude", "settings.json"), "phone", "home")).json().error, "denied");
  fs.mkdirSync(path.join(home, ".claude", "agents"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "agents", "a.md"), "# a\n");
  assert.deepEqual((await wide.open(path.join(home, ".claude", "agents", "a.md"), "phone", "home")).json(), { error: "read_only", reason: "claude" });
  fs.mkdirSync(process.env.CCRC_CONFIG_DIR!, { recursive: true });
  fs.writeFileSync(path.join(process.env.CCRC_CONFIG_DIR!, "notes.txt"), "n\n");
  assert.deepEqual((await wide.open(path.join(process.env.CCRC_CONFIG_DIR!, "notes.txt"), "phone", "home")).json().error, "denied", "ccrc's folders are secret to read, refused to write");

  const temp = await server({ start, temp: { own: [start], given: [] } });
  assert.deepEqual((await temp.open(path.join(start, "a.md"))).json(), { error: "read_only", reason: "temp" });
  assert.deepEqual((await temp.save(path.join(start, "a.md"), sha("a\n"), "b\n")).json(), { error: "read_only", reason: "temp" });
  assert.equal(fs.readFileSync(path.join(start, "a.md"), "utf8"), "a\n");
});

function transcript(file: string, calls: [string, string, number][]): void {
  const rows = calls.flatMap(([name, p, at], i) => [
    JSON.stringify({ type: "assistant", timestamp: new Date(at).toISOString(), message: { content: [{ type: "tool_use", id: `w${i}`, name, input: { file_path: p } }] } }),
    JSON.stringify({ type: "user", timestamp: new Date(at).toISOString(), message: { content: [{ type: "tool_result", tool_use_id: `w${i}`, content: "ok" }] } }),
  ]);
  fs.appendFileSync(file, `${rows.join("\n")}\n`);
}

const until = async (ok: () => boolean, ms = 12_000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  return ok();
};

test("a file being edited is watched: a change is told with the lines that differ, and whether Claude Code wrote it", async () => {
  const start = tree({ "w.md": "one\ntwo\nthree\n", "x.md": "x\n" });
  const log = path.join(tempDir(), "s1.jsonl");
  fs.writeFileSync(log, "");
  const deps: ScopeDeps = { manager: manager({ start, transcript: log }), claudeSettings: () => "/nonexistent" };
  const told: FileChange[] = [];
  const watch = new FileWatch({
    access: (place: Place, device: string) => placeAccess(deps, place, device).catch(() => undefined),
    claudeWrote: async (_place, paths, mtime) => {
      for (const p of paths) {
        const at = await touchedFiles.wroteAt(log, p);
        if (at !== undefined && at >= mtime - 2000 && at <= mtime + 10000) return true;
      }
      return false;
    },
    post: (c) => told.push(c),
  });
  const w = path.join(start, "w.md");
  await watch.set([{ sessionId: "00000000-0000-4000-8000-000000000001", path: w, sha256: sha("one\ntwo\nthree\n") }], "local");
  assert.equal(watch.size, 0, "a session not known is not watched");
  const s1Deps: ScopeDeps = { manager: { ...manager({ start, transcript: log }), fileAccess: async () => ({ start, fileRoots: [] }) }, claudeSettings: () => "/nonexistent" };
  let lapsed = false;
  const watch2 = new FileWatch({
    access: (place: Place, device: string) =>
      lapsed ? Promise.resolve({ own: [], extra: [], roots: [], files: [], bases: [] }) : placeAccess(s1Deps, place, device).catch(() => undefined),
    claudeWrote: async (_place, paths, mtime) => {
      for (const p of paths) {
        const at = await touchedFiles.wroteAt(log, p);
        if (at !== undefined && at >= mtime - 2000 && at <= mtime + 10000) return true;
      }
      return false;
    },
    post: (c) => told.push(c),
  });
  const sid = "00000000-0000-4000-8000-000000000001";
  await watch2.set([{ sessionId: sid, path: w, sha256: sha("one\ntwo\nthree\n") }, { sessionId: sid, path: path.join(home, ".ssh", "k"), sha256: sha("") }], "local");
  assert.equal(watch2.size, 1, "only a file the place may edit is watched");
  try {
    fs.writeFileSync(w, "one\nTWO\nthree\nfour\n");
    assert.ok(await until(() => told.length === 1));
    assert.deepEqual({ ...told[0], base: undefined }, { sessionId: sid, path: w, base: undefined, lines: 2 });
    assert.equal(told[0].base?.sha256, sha("one\nTWO\nthree\nfour\n"));

    await new Promise((r) => setTimeout(r, 1100));
    fs.writeFileSync(w, "one\nTWO\nthree\n");
    transcript(log, [["Edit", w, Date.now()]]);
    assert.ok(await until(() => told.length === 2));
    assert.equal(told[1].by, "claude");
    assert.equal(told[1].lines, 1);

    watch2.pause();
    await new Promise((r) => setTimeout(r, 2500));
    fs.writeFileSync(w, "paused\n");
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(told.length, 2, "nothing is polled while the window is away");
    watch2.resume();
    assert.ok(await until(() => told.length === 3));
    assert.equal(told[2].by, undefined);

    lapsed = true;
    fs.writeFileSync(w, "lapsed\n");
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(told.length, 3, "a change the rule no longer opens is not told");
    lapsed = false;

    fs.rmSync(w);
    assert.ok(await until(() => told.length === 4));
    assert.equal(told[3].gone, true);
  } finally {
    watch2.clear();
    watch.clear();
  }
  assert.equal(watch2.size, 0);
  await assert.rejects(watch2.set("x", "local"));
  await assert.rejects(watch2.set([{ path: "rel", sha256: sha("") }], "local"));
  await watch2.set(
    Array.from({ length: 12 }, (_, i) => ({ path: path.join(start, `n${i}.md`), sha256: sha("") })),
    "local",
  );
  assert.ok(watch2.size <= 8);
  watch2.clear();
  void HOME_PLACE;
});
