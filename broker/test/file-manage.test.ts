import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Fastify from "fastify";
import type { Audit } from "../src/audit.ts";
import type { FileWatch } from "../src/file-watch.ts";
import type { FileChange, FileEdit, FileVersions, FolderListing, ItemDone, TrashItem, TrashList } from "../src/protocol.ts";
import { registerFiles } from "../src/routes/files.ts";
import type { RouteDeps } from "../src/routes/types.ts";
import { FileHistory, fileHistory, headVersion } from "../src/sessions/file-history.ts";
import { nameProblem, newNameProblem } from "../src/sessions/item-name.ts";
import { Trash, moveNew, trash } from "../src/sessions/trash.ts";
import { SAFE, gitEnv } from "../src/sessions/worktrees.ts";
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

const DAY = 86_400_000;
const SID = "00000000-0000-4000-8000-000000000001";
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const state = () => process.env.CCRC_STATE_DIR!;

function tree(files: Record<string, string | Buffer>, root = fs.realpathSync(tempDir())): string {
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    if (rel.endsWith("/")) fs.mkdirSync(path.join(root, rel), { recursive: true });
    else fs.writeFileSync(path.join(root, rel), body);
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
  roots?: string[];
  terminals?: ReturnType<typeof terminals>;
  temp?: { own: string[]; given: string[] };
}

function manager(o: Opts) {
  return {
    fileAccess: async (id: string) => {
      if (id !== SID) throw Error("unknown session");
      if (o.temp) return { start: o.temp.own[0], own: o.temp.own, fileRoots: o.temp.given };
      return { start: o.start, fileRoots: o.fileRoots ?? [] };
    },
    fileRoots: () => o.fileRoots ?? [],
    roots: () => o.roots ?? [],
    liveSession: () => undefined,
    transcriptFile: async () => undefined,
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
  const at = (place: string) => (place === "home" ? "/api/home" : `/api/sessions/${SID}`);
  const send = (method: "GET" | "POST" | "PUT", url: string, device: string, payload?: object) =>
    app.inject({ method, url, headers: { "x-device": device, ...(payload ? { "content-type": "application/json" } : {}) }, ...(payload ? { payload } : {}) });
  const q = (p: string) => encodeURIComponent(p);
  return {
    app,
    events,
    changes,
    watch: () => hub.files as FileWatch,
    make: (folder: string, name: string, kind = "file", device = "local", place = "s1") => send("POST", `${at(place)}/files/new`, device, { folder, name, kind }),
    rename: (p: string, name: string, device = "local", place = "s1") => send("POST", `${at(place)}/files/rename`, device, { path: p, name }),
    item: (p: string, device = "local", place = "s1") => send("GET", `${at(place)}/files/item?path=${q(p)}`, device),
    del: (p: string, device = "local", place = "s1") => send("POST", `${at(place)}/files/delete`, device, { path: p }),
    trashList: (device = "local", place = "s1", home = false) => send("GET", `${at(place)}/files/trash${home ? "?home=1" : ""}`, device),
    restore: (id: string, device = "local", place = "s1") => send("POST", `${at(place)}/files/restore`, device, { id }),
    list: (p: string, device = "local", place = "s1") => send("GET", `${at(place)}/files/list?path=${q(p)}`, device),
    open: (p: string, device = "local", place = "s1") => send("GET", `${at(place)}/file/edit?path=${q(p)}`, device),
    save: (p: string, base: string, text: string, why?: string, device = "local", place = "s1") =>
      send("PUT", `${at(place)}/file/edit?path=${q(p)}`, device, { base, text, ...(why ? { why } : {}) }),
    history: (p: string, device = "local", place = "s1") => send("GET", `${at(place)}/file/history?path=${q(p)}`, device),
    version: (p: string, id: string, device = "local", place = "s1") => send("GET", `${at(place)}/file/history/version?path=${q(p)}&id=${q(id)}`, device),
    putBack: (p: string, id: string, base: string, device = "local", place = "s1") => send("POST", `${at(place)}/file/history/restore`, device, { path: p, id, base }),
  };
}

type Server = Awaited<ReturnType<typeof server>>;

async function saved(s: Server, p: string, text: string, why?: string): Promise<void> {
  const e = (await s.open(p)).json() as FileEdit;
  const r = await s.save(p, e.base.sha256, text, why);
  assert.equal(r.statusCode, 200, r.body);
}

// The fields an audit line of these events may hold: never a file's text.
const LOGGED = new Set(["device", "sessionId", "home", "path", "to", "kind", "size", "files", "folders", "outcome", "reason", "list", "entries", "trash", "history", "version", "edit", "via"]);
function noContent(events: [string, Record<string, unknown>][], words: string[]): void {
  for (const [e, detail] of events) {
    if (!["file_create", "file_rename", "file_delete", "file_restore", "file_read", "file_save"].includes(e)) continue;
    for (const k of Object.keys(detail)) assert.ok(LOGGED.has(k), `${e} logs ${k}`);
    for (const w of words) assert.ok(!JSON.stringify(detail).includes(w), `${e} logs no text`);
  }
}

test("a name: not empty, no slash or NUL, not . or .., at most 255 bytes", () => {
  assert.equal(nameProblem("a.txt"), undefined);
  assert.equal(nameProblem(""), "empty");
  assert.equal(nameProblem("a/b"), "slash");
  assert.equal(nameProblem("a\0b"), "slash");
  assert.equal(nameProblem("."), "dots");
  assert.equal(nameProblem(".."), "dots");
  assert.equal(nameProblem("x".repeat(255)), undefined);
  assert.equal(nameProblem("x".repeat(256)), "long");
  assert.equal(nameProblem("가".repeat(85)), undefined);
  assert.equal(nameProblem("가".repeat(86)), "long", "a name is counted in UTF-8 bytes");
});

test("a new name holds no control character, line separator or mark turning text's direction; a name already there is deleted, brought back and renamed", async () => {
  const odd = "tab\there.txt";
  const start = tree({ "keep.txt": "k", [odd]: "t" });
  const s = await server({ start });
  for (const c of ["\t", "\n", "\r", "\u{1b}", "\u{7f}", "\u{85}", "\u{2028}", "\u{2029}", "\u{202e}", "\u{2066}", "\u{2069}"]) {
    const name = `a${c}txt.exe`;
    assert.equal(newNameProblem(name), "unseen", JSON.stringify(c));
    assert.equal((await s.make(start, name)).statusCode, 400, JSON.stringify(c));
    assert.equal((await s.rename(path.join(start, "keep.txt"), name)).statusCode, 400, JSON.stringify(c));
  }
  assert.deepEqual(fs.readdirSync(start).sort(), ["keep.txt", odd].sort());
  assert.equal(newNameProblem("새 파일 (1).md"), undefined);

  const gone = await s.del(path.join(start, odd));
  assert.equal(gone.statusCode, 200, gone.body);
  const back = await s.restore((gone.json() as ItemDone).id!);
  assert.deepEqual(back.json() as ItemDone, { path: path.join(start, odd), name: odd });
  assert.equal((await s.rename(path.join(start, odd), "plain.txt")).statusCode, 200);
  assert.equal(fs.readFileSync(path.join(start, "plain.txt"), "utf8"), "t");
});

test("new files and folders are made empty in a folder that opens, never over something there", async () => {
  const start = tree({ "a.txt": "keep\n", "sub/": "" });
  const s = await server({ start });
  const umask = process.umask();

  const made = await s.make(start, "새 파일.md");
  assert.equal(made.statusCode, 200, made.body);
  assert.deepEqual(made.json() as ItemDone, { path: path.join(start, "새 파일.md"), name: "새 파일.md" });
  const st = fs.statSync(path.join(start, "새 파일.md"));
  assert.equal(st.size, 0);
  assert.equal(st.mode & 0o777, 0o666 & ~umask, "the umask decides the permissions");
  assert.equal((await s.make(path.join(start, "sub"), "d", "folder")).statusCode, 200);
  assert.equal(fs.statSync(path.join(start, "sub", "d")).mode & 0o777, 0o777 & ~umask);

  assert.deepEqual((await s.make(start, "a.txt")).json(), { error: "exists" });
  assert.equal(fs.readFileSync(path.join(start, "a.txt"), "utf8"), "keep\n");
  assert.equal((await s.make(start, "sub", "folder")).statusCode, 409);
  for (const bad of ["", "a/b", ".", "..", "x".repeat(256), "a\0b"]) assert.equal((await s.make(start, bad)).statusCode, 400, JSON.stringify(bad));
  assert.equal((await s.make(start, "x", "pipe")).statusCode, 400);

  assert.deepEqual((await s.make(start, ".env")).json(), { error: "read_only", reason: "secret" });
  assert.deepEqual((await s.make(start, ".ENV.local")).json(), { error: "read_only", reason: "secret" }, "case does not hide a secret name");
  assert.deepEqual((await s.make(start, ".ssh", "folder")).json(), { error: "read_only", reason: "secret" }, "a folder whose files would all be secret");
  assert.deepEqual((await s.make(start, ".git", "folder")).json(), { error: "read_only", reason: "git" });
  assert.deepEqual((await s.make(start, ".GIT", "folder")).json(), { error: "read_only", reason: "git" });
  assert.deepEqual((await s.make(start, "x.code-workspace")).json(), { error: "read_only", reason: "vscode" });
  fs.mkdirSync(path.join(start, ".vscode"));
  fs.mkdirSync(path.join(start, ".claude"));
  assert.deepEqual((await s.make(path.join(start, ".vscode"), "settings.json")).json(), { error: "read_only", reason: "vscode" });
  assert.deepEqual((await s.make(path.join(start, ".claude"), "settings.local.json")).json(), { error: "read_only", reason: "claude" });
  assert.equal((await s.make(path.join(start, ".claude"), "commands", "folder")).statusCode, 200, "the rest of a project's .claude is the project's");

  const outside = tree({ "o.txt": "o" });
  assert.deepEqual((await s.make(outside, "x")).json(), { error: "denied" });
  assert.deepEqual((await s.make(path.join(start, "..", path.basename(outside)), "x")).json(), { error: "denied" }, "a path with .. is taken where it leads");
  assert.deepEqual((await s.make(path.join(start, "gone"), "x")).json(), { error: "not_found" });
  fs.symlinkSync(outside, path.join(start, "away"));
  assert.deepEqual((await s.make(path.join(start, "away"), "x")).json(), { error: "denied" }, "a folder is where its links lead");
  assert.ok(!fs.existsSync(path.join(outside, "x")));

  fs.chmodSync(path.join(start, "sub"), 0o555);
  try {
    assert.deepEqual((await s.make(path.join(start, "sub"), "y")).json(), { error: "read_only", reason: "permission" });
  } finally {
    fs.chmodSync(path.join(start, "sub"), 0o755);
  }
  const temp = await server({ start, temp: { own: [start], given: [] } });
  assert.deepEqual((await temp.make(start, "t.txt")).json(), { error: "read_only", reason: "temp" });
  assert.ok(s.events.some(([e, d]) => e === "file_create" && d.outcome === "ok" && d.kind === "folder"));
  noContent(s.events, ["keep"]);
});

test("a rename stays in its folder, checks both names, never replaces, and takes the history and the edit watch along", async () => {
  const start = tree({ "a.txt": "one\n", "keep.txt": "k\n", "d/b.txt": "two\n", ".env": "SECRET=1\n", "cfg/.claude/settings.json": "{}", "deep/x/.git/HEAD": "ref", "sec/.env": "S=1" });
  const s = await server({ start });
  const a = path.join(start, "a.txt");
  await saved(s, a, "one more\n");
  await saved(s, path.join(start, "d", "b.txt"), "two more\n");

  const e = (await s.open(a)).json() as FileEdit;
  await s.watch().set([{ path: a, sha256: e.base.sha256, sessionId: SID }], "local");
  const r = await s.rename(a, "c.txt");
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json() as ItemDone, { path: path.join(start, "c.txt"), name: "c.txt" });
  assert.ok(!fs.existsSync(a));
  assert.equal(fs.readFileSync(path.join(start, "c.txt"), "utf8"), "one more\n");
  assert.deepEqual(s.changes.at(-1), { sessionId: SID, path: a, gone: true }, "a window editing it hears at once");
  s.watch().clear();
  const h = (await s.history(path.join(start, "c.txt"))).json() as FileVersions;
  assert.equal(h.versions.length, 1, "the history moved to the new name");
  assert.equal((await s.version(path.join(start, "c.txt"), h.versions[0].id)).json().text, "one\n");

  assert.deepEqual((await s.rename(path.join(start, "c.txt"), "keep.txt")).json(), { error: "exists" });
  assert.equal(fs.readFileSync(path.join(start, "keep.txt"), "utf8"), "k\n");
  assert.equal((await s.rename(path.join(start, "c.txt"), "c.txt")).statusCode, 400);
  assert.equal((await s.rename(path.join(start, "c.txt"), "../c.txt")).statusCode, 400);
  assert.deepEqual((await s.rename(path.join(start, "c.txt"), ".env.local")).json(), { error: "read_only", reason: "secret" }, "a name that would be secret");
  assert.deepEqual((await s.rename(path.join(start, ".env"), "env.txt")).json(), { error: "denied" }, "a secret is refused as a thing outside is");
  assert.ok(fs.existsSync(path.join(start, ".env")));
  assert.deepEqual((await s.rename(path.join(start, "c.txt"), "x.code-workspace")).json(), { error: "read_only", reason: "vscode" });

  assert.equal((await s.rename(path.join(start, "d"), "e")).statusCode, 200);
  const moved = (await s.history(path.join(start, "e", "b.txt"))).json() as FileVersions;
  assert.equal(moved.versions.length, 1, "the files of a folder take their history along");
  assert.deepEqual((await s.rename(path.join(start, "cfg"), "conf")).json(), { error: "read_only", reason: "claude" }, "a folder holding Claude Code's settings");
  assert.deepEqual((await s.rename(path.join(start, "deep"), "deeper")).json(), { error: "read_only", reason: "git" }, "a folder holding a repository");
  assert.deepEqual((await s.rename(path.join(start, "sec"), "sec2")).json(), { error: "read_only", reason: "secret" }, "a folder holding a secret");
  fs.mkdirSync(path.join(start, "vs"));
  fs.writeFileSync(path.join(start, "vs", "settings.json"), "{}");
  assert.deepEqual((await s.rename(path.join(start, "vs"), ".vscode")).json(), { error: "read_only", reason: "vscode" }, "a name that makes VS Code's settings of what it holds");
  assert.deepEqual((await s.rename(path.join(start, "deep", "x", ".git"), "git")).json(), { error: "read_only", reason: "git" });
  assert.deepEqual((await s.rename(path.join(start, "deep", "x"), "y")).json(), { error: "read_only", reason: "repo" });

  const outside = tree({ "o/f.txt": "o" });
  fs.symlinkSync(path.join(outside, "o"), path.join(start, "lnk"));
  assert.equal((await s.rename(path.join(start, "lnk"), "lnk2")).statusCode, 200, "a link renames as itself");
  assert.ok(fs.lstatSync(path.join(start, "lnk2")).isSymbolicLink());
  assert.ok(fs.existsSync(path.join(outside, "o", "f.txt")));
  assert.deepEqual((await s.rename(path.join(start, "lnk2", "f.txt"), "g.txt")).json(), { error: "denied" }, "a thing whose folder leads outside");
  assert.deepEqual((await s.rename(path.join(outside, "o", "f.txt"), "g.txt")).json(), { error: "denied" });
  noContent(s.events, ["one", "two"]);
});

test("a rename tells the windows editing that very file, or a file in that very folder, not one whose name differs only in case", async () => {
  const start = tree({ "a.txt": "small\n", "A.txt": "big\n", "D/x.txt": "x\n", "d/y.txt": "y\n" });
  const s = await server({ start });
  const watched = [path.join(start, "a.txt"), path.join(start, "d", "y.txt")];
  const files = [];
  for (const p of watched) files.push({ path: p, sha256: ((await s.open(p)).json() as FileEdit).base.sha256, sessionId: SID });
  await s.watch().set(files, "local");
  const before = s.changes.length;
  assert.equal((await s.rename(path.join(start, "A.txt"), "B.txt")).statusCode, 200);
  assert.equal((await s.rename(path.join(start, "D"), "E")).statusCode, 200);
  assert.deepEqual(s.changes.slice(before), []);
  assert.equal((await s.rename(path.join(start, "d"), "f")).statusCode, 200);
  assert.deepEqual(s.changes.slice(before), [{ sessionId: SID, path: watched[1], gone: true }]);
  s.watch().clear();
});

test("links named as a repository or a settings folder stay, and settings a link leads to are not made", async () => {
  const start = tree({ "conf/settings.json": "{}", "proj/.vscode/": "", "pkg/sub/a.txt": "a", "staging/settings.json": "{}", "conf_d/y.json": "{}", "real/.claude/": "" });
  const s = await server({ start });
  fs.symlinkSync(path.join(start, "conf"), path.join(start, "lnk"));
  assert.deepEqual((await s.rename(path.join(start, "lnk"), ".claude")).json(), { error: "read_only", reason: "claude" });
  assert.deepEqual((await s.rename(path.join(start, "lnk"), ".VSCode")).json(), { error: "read_only", reason: "vscode" });
  assert.deepEqual((await s.rename(path.join(start, "lnk"), ".git")).json(), { error: "read_only", reason: "git" });
  fs.symlinkSync(path.join(start, "conf"), path.join(start, "proj", ".claude"));
  assert.deepEqual((await s.del(path.join(start, "proj", ".claude"))).json(), { error: "read_only", reason: "claude" });
  assert.deepEqual((await s.rename(path.join(start, "proj", ".claude"), "c")).json(), { error: "read_only", reason: "claude" });
  assert.deepEqual((await s.del(path.join(start, "proj"))).json(), { error: "read_only", reason: "claude" }, "a folder holding such a link");
  fs.symlinkSync("../../conf", path.join(start, "pkg", "sub", ".vscode"));
  assert.deepEqual((await s.del(path.join(start, "pkg"))).json(), { error: "read_only", reason: "vscode" });
  const fixed = Object.fromEntries(((await s.list(path.join(start, "proj"))).json() as FolderListing).entries.map((x) => [x.name, x.fixed === true]));
  assert.deepEqual(fixed, { ".claude": true, ".vscode": false });

  fs.symlinkSync("conf_c", path.join(start, ".claude"));
  assert.deepEqual((await s.make(start, "conf_c", "folder")).json(), { error: "read_only", reason: "claude" }, "the folder a dangling link names");
  assert.deepEqual((await s.rename(path.join(start, "staging"), "conf_c")).json(), { error: "read_only", reason: "claude" });
  fs.mkdirSync(path.join(start, "conf_c"));
  assert.deepEqual((await s.make(path.join(start, "conf_c"), "settings.json")).json(), { error: "read_only", reason: "claude" });
  assert.equal((await s.make(path.join(start, "conf_c"), "notes.txt")).statusCode, 200);
  fs.symlinkSync("../../conf_d/x.json", path.join(start, "real", ".claude", "settings.json"));
  const s2 = await server({ start: path.join(start, "real"), fileRoots: [start] });
  assert.deepEqual((await s2.make(path.join(start, "conf_d"), "x.json")).json(), { error: "read_only", reason: "claude" }, "the file a dangling link names");
  assert.deepEqual((await s2.rename(path.join(start, "conf_d", "y.json"), "x.json")).json(), { error: "read_only", reason: "claude" });
  assert.ok(!fs.existsSync(path.join(start, "conf_d", "x.json")) && !fs.existsSync(path.join(start, "conf_c", "settings.json")));

  fs.symlinkSync("loop", path.join(start, "real", "loop"));
  fs.symlinkSync("loop/settings.json", path.join(start, "real", ".vscode"));
  assert.deepEqual((await s2.make(path.join(start, "real"), "n.txt")).json(), { error: "read_only", reason: "vscode" }, "links that never end refuse the folder");
});

test("names a file system that folds case would take for a settings file, a repository or a secret are refused", async () => {
  const start = tree({ ".claude/": "", ".vscode/notes.json": "{}", "conf/settings.json": "{}", "free/a.txt": "a" });
  const s = await server({ start });
  const refused = { error: "read_only" };
  assert.deepEqual((await s.make(path.join(start, ".claude"), "ſettings.local.json")).json(), { ...refused, reason: "claude" });
  assert.deepEqual((await s.make(path.join(start, ".claude"), "settings.local.json.")).json(), { ...refused, reason: "claude" });
  assert.deepEqual((await s.make(start, "app.code-workſpace")).json(), { ...refused, reason: "vscode" });
  assert.deepEqual((await s.make(start, ".gi‍t", "folder")).json(), { ...refused, reason: "git" });
  assert.deepEqual((await s.make(start, ".ẞh", "folder")).json(), { ...refused, reason: "secret" });
  assert.deepEqual((await s.rename(path.join(start, ".vscode", "notes.json"), "ſettings.json")).json(), { ...refused, reason: "vscode" });
  fs.symlinkSync(path.join(start, "conf"), path.join(start, "lnk"));
  assert.deepEqual((await s.rename(path.join(start, "lnk"), ".c​laude")).json(), { ...refused, reason: "claude" }, "a link named as a settings folder");
  fs.symlinkSync("../conf", path.join(start, "free", ".vſcode"));
  assert.deepEqual((await s.del(path.join(start, "free"))).json(), { ...refused, reason: "vscode" }, "a folder holding such a link");
  for (const name of ["ſtory.md", "straße.md", "Ｓettings.json"]) assert.equal((await s.make(path.join(start, ".claude"), name)).statusCode, 200, name);
  assert.deepEqual(fs.readdirSync(path.join(start, ".vscode")), ["notes.json"]);
});

test("a move never replaces: a file by a hard link a taken name refuses, a folder into one made under the name", async () => {
  const d = tree({ "a.txt": "a", "b.txt": "b", "f/x.txt": "x", "e/": "", "g/y.txt": "y" });
  const ino = fs.statSync(path.join(d, "a.txt")).ino;
  await assert.rejects(moveNew(path.join(d, "a.txt"), path.join(d, "b.txt"), false), { code: "EEXIST" });
  await assert.rejects(moveNew(path.join(d, "f"), path.join(d, "e"), true), { code: "EEXIST" }, "not even an empty folder");
  await assert.rejects(moveNew(path.join(d, "f"), path.join(d, "g"), true), { code: "EEXIST" });
  assert.deepEqual(
    ["a.txt", "b.txt", "f/x.txt", "g/y.txt"].map((f) => fs.readFileSync(path.join(d, f), "utf8")),
    ["a", "b", "x", "y"],
  );
  await moveNew(path.join(d, "a.txt"), path.join(d, "c.txt"), false);
  assert.equal(fs.statSync(path.join(d, "c.txt")).ino, ino);
  assert.equal(fs.statSync(path.join(d, "c.txt")).nlink, 1);
  assert.ok(!fs.existsSync(path.join(d, "a.txt")));
  await moveNew(path.join(d, "f"), path.join(d, "h"), true);
  assert.equal(fs.readFileSync(path.join(d, "h", "x.txt"), "utf8"), "x");
  fs.symlinkSync("nowhere", path.join(d, "l"));
  await moveNew(path.join(d, "l"), path.join(d, "m"), false);
  assert.equal(fs.readlinkSync(path.join(d, "m")), "nowhere", "a link moves as itself");

  const promises = fs.promises as unknown as Record<string, unknown>;
  const link = fs.promises.link;
  promises.link = async (from: string, to: string) => {
    await link(from, to);
    fs.writeFileSync(path.join(d, "saved.tmp"), "saved meanwhile");
    fs.renameSync(path.join(d, "saved.tmp"), from);
  };
  try {
    await moveNew(path.join(d, "b.txt"), path.join(d, "n.txt"), false);
  } finally {
    promises.link = link;
  }
  assert.equal(fs.readFileSync(path.join(d, "b.txt"), "utf8"), "saved meanwhile", "a file saved over the old name stays");
  assert.equal(fs.readFileSync(path.join(d, "n.txt"), "utf8"), "b");
});

test("a rename or a new file whose folder is moved into a place the phone never writes is refused", async () => {
  const start = tree({ "conf/x.json": "{}\n" });
  const s = await server({ start });
  const conf = path.join(start, "conf");
  const claude = path.join(start, ".claude");
  const promises = fs.promises as unknown as Record<string, unknown>;
  const lstat = fs.promises.lstat;
  const access = fs.promises.access;
  let moved = false;
  const move = () => {
    if (moved) return;
    moved = true;
    fs.renameSync(conf, claude);
    fs.mkdirSync(conf);
  };
  promises.lstat = (async (p: string, ...rest: unknown[]) => {
    if (/^\/proc\/self\/fd\/\d+\/x\.json$/.test(p)) move();
    return (lstat as (...a: unknown[]) => unknown)(p, ...rest);
  }) as unknown;
  try {
    assert.deepEqual((await s.rename(path.join(conf, "x.json"), "settings.json")).json(), { error: "denied" });
  } finally {
    promises.lstat = lstat;
  }
  assert.deepEqual(fs.readdirSync(claude), ["x.json"]);
  fs.rmSync(conf, { recursive: true });
  fs.renameSync(claude, conf);
  moved = false;
  promises.access = (async (p: string, ...rest: unknown[]) => {
    if (p === conf) move();
    return (access as (...a: unknown[]) => unknown)(p, ...rest);
  }) as unknown;
  try {
    assert.deepEqual((await s.make(conf, "settings.json")).json(), { error: "denied" });
  } finally {
    promises.access = access;
  }
  assert.deepEqual(fs.readdirSync(claude), ["x.json"]);
});

test("a move that finds another move took the file first fails and leaves no second name", async () => {
  const d = tree({ "a.txt": "a" });
  const promises = fs.promises as unknown as Record<string, unknown>;
  const link = fs.promises.link;
  promises.link = async (from: string, to: string) => {
    await link(from, to);
    fs.renameSync(from, path.join(d, "other.txt"));
  };
  try {
    await assert.rejects(moveNew(path.join(d, "a.txt"), path.join(d, "b.txt"), false), { code: "ENOENT" });
  } finally {
    promises.link = link;
  }
  assert.deepEqual(fs.readdirSync(d), ["other.txt"]);
  assert.equal(fs.statSync(path.join(d, "other.txt")).nlink, 1);

  fs.writeFileSync(path.join(d, "c.txt"), "c");
  const names = Array.from({ length: 20 }, (_, i) => path.join(d, `c${i}.txt`));
  const moves = await Promise.allSettled(names.map((to) => moveNew(path.join(d, "c.txt"), to, false)));
  assert.equal(moves.filter((m) => m.status === "fulfilled").length, 1, "one of twenty moves at once");
  const left = names.filter((n) => fs.existsSync(n));
  assert.equal(left.length, 1);
  assert.equal(fs.statSync(left[0]).nlink, 1);
  assert.ok(!fs.existsSync(path.join(d, "c.txt")));
});

test("the folders files open from, those holding them, and the home folder stay as they are", async () => {
  const top = tree({ "work/a/b/f.txt": "f", "work/other/g.txt": "g", "work/repo/.git/HEAD": "ref", "work/repo/r.txt": "r" });
  const work = path.join(top, "work");
  const s = await server({ start: path.join(work, "a", "b"), fileRoots: [work] });
  assert.deepEqual((await s.rename(path.join(work, "a", "b"), "c")).json(), { error: "read_only", reason: "root" }, "the session's folder");
  assert.deepEqual((await s.rename(path.join(work, "a"), "c")).json(), { error: "read_only", reason: "root" }, "a folder holding it");
  assert.deepEqual((await s.del(path.join(work, "a"))).json(), { error: "read_only", reason: "root" });
  assert.deepEqual((await s.rename(work, "w")).json(), { error: "denied" }, "a file root, whose folder is outside");
  assert.deepEqual((await s.del(path.join(work, "repo"))).json(), { error: "read_only", reason: "repo" });
  assert.equal((await s.rename(path.join(work, "repo", "r.txt"), "s.txt")).statusCode, 200, "a file in a repository renames");
  assert.equal((await s.rename(path.join(work, "other"), "others")).statusCode, 200);
  assert.ok(fs.existsSync(path.join(work, "a", "b", "f.txt")));
  fs.mkdirSync(path.join(work, "A"));
  assert.deepEqual((await s.del(path.join(work, "A"))).json(), { error: "read_only", reason: "root" }, "a name that folds to a kept folder's");
  fs.rmdirSync(path.join(work, "A"));

  const nfc = "작업";
  const uni = tree({ [`${nfc}/s/f.txt`]: "f" });
  fs.mkdirSync(path.join(uni, nfc.normalize("NFD")));
  const u = await server({ start: path.join(uni, nfc, "s"), fileRoots: [uni] });
  assert.deepEqual((await u.rename(path.join(uni, nfc.normalize("NFD")), "x")).json(), { error: "read_only", reason: "root" }, "the decomposed form of a kept folder's name");
  assert.deepEqual((await u.make(uni, ".ENV".normalize("NFD"))).json(), { error: "read_only", reason: "secret" });

  const list = (await s.list(work)).json() as FolderListing;
  assert.equal(list.make, true);
  const fixed = Object.fromEntries(list.entries.map((x) => [x.name, x.fixed === true]));
  assert.deepEqual(fixed, { a: true, others: false, repo: true }, "the explorer offers no rename or delete for what stays");
  const temp = await server({ start: work, temp: { own: [work], given: [] } });
  const tl = (await temp.list(work)).json() as FolderListing;
  assert.equal(tl.make, undefined);
  assert.ok(tl.entries.every((x) => x.fixed));
});

test("a deletion moves the thing into the trash, and bringing it back takes a free name and makes its folder again", async () => {
  const start = tree({ "f.txt": "hello", "d/x.txt": "1", "d/y/z.txt": "2", "keep/k.txt": "k" });
  const s = await server({ start });
  assert.deepEqual((await s.item(path.join(start, "d"))).json(), { kind: "folder", files: 2, folders: 1 });
  assert.deepEqual((await s.item(path.join(start, "f.txt"))).json(), { kind: "file" });

  const gone = await s.del(path.join(start, "f.txt"), "phone-1");
  assert.equal(gone.statusCode, 200, gone.body);
  const id = (gone.json() as ItemDone).id!;
  assert.ok(!fs.existsSync(path.join(start, "f.txt")));
  const box = path.join(state(), "trash");
  assert.equal(fs.statSync(box).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(box, id)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(box, id, "meta.json")).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(path.join(box, id, "item"), "utf8"), "hello");
  const meta = JSON.parse(fs.readFileSync(path.join(box, id, "meta.json"), "utf8"));
  assert.deepEqual({ ...meta, at: 0 }, { path: path.join(start, "f.txt"), kind: "file", size: 5, device: "phone-1", at: 0 });

  const folder = (await s.del(path.join(start, "d"))).json() as ItemDone;
  const listed = (await s.trashList()).json() as TrashList;
  assert.deepEqual(
    listed.items.map((i) => [i.path, i.kind, i.size, i.files, i.folders]),
    [
      [path.join(start, "d"), "folder", undefined, 2, 1],
      [path.join(start, "f.txt"), "file", 5, undefined, undefined],
    ],
    "newest first",
  );

  fs.writeFileSync(path.join(start, "f.txt"), "new one");
  const back = await s.restore(id);
  assert.equal(back.statusCode, 200, back.body);
  assert.deepEqual(back.json() as ItemDone, { path: path.join(start, "f (2).txt"), name: "f (2).txt" }, "a taken name is never replaced");
  assert.equal(fs.readFileSync(path.join(start, "f.txt"), "utf8"), "new one");
  assert.equal(fs.readFileSync(path.join(start, "f (2).txt"), "utf8"), "hello");
  assert.ok(!fs.existsSync(path.join(box, id)));
  assert.equal((await s.restore(id)).statusCode, 404);

  const z = (await s.del(path.join(start, "keep", "k.txt"))).json() as ItemDone;
  fs.rmSync(path.join(start, "keep"), { recursive: true });
  assert.equal((await s.restore(z.id!)).statusCode, 200);
  assert.equal(fs.readFileSync(path.join(start, "keep", "k.txt"), "utf8"), "k", "a folder gone since is made again");
  assert.equal((await s.restore(folder.id!)).statusCode, 200);
  assert.equal(fs.readFileSync(path.join(start, "d", "y", "z.txt"), "utf8"), "2");
  assert.deepEqual(((await s.trashList()).json() as TrashList).items, []);

  assert.equal((await s.restore("nope")).statusCode, 400);
  assert.equal((await s.restore("abcdef-00000000")).statusCode, 404);
  assert.ok(s.events.some(([e, d]) => e === "file_restore" && d.to === path.join(start, "f (2).txt")));
  noContent(s.events, ["hello", "new one"]);
});

test("the trash and the history show only what the place's rule opens now", async () => {
  const mine = tree({ "m.txt": "m\n" });
  const theirs = tree({ "t.txt": "t\n" });
  const a = await server({ start: mine });
  const b = await server({ start: theirs });
  await saved(b, path.join(theirs, "t.txt"), "t2\n");
  const tid = ((await b.del(path.join(theirs, "t.txt"))).json() as ItemDone).id!;
  const mid = ((await a.del(path.join(mine, "m.txt"))).json() as ItemDone).id!;
  const seen = ((await a.trashList()).json() as TrashList).items.map((i: TrashItem) => i.id);
  assert.ok(seen.includes(mid));
  assert.ok(!seen.includes(tid), "what was deleted elsewhere does not show, not even its name");
  assert.deepEqual((await a.restore(tid)).json(), { error: "denied" });
  assert.ok(fs.existsSync(path.join(state(), "trash", tid, "item")));
  assert.equal((await b.restore(tid)).statusCode, 200);
  assert.deepEqual((await a.history(path.join(theirs, "t.txt"))).json(), { error: "denied" });
  assert.equal(((await b.history(path.join(theirs, "t.txt"))).json() as FileVersions).versions.length, 1, "a deleted file's history stays");
  assert.equal((await a.restore(mid)).statusCode, 200);
});

test("the home folder manages files on the terms it opens on: a remote device confirms its passkey first", async () => {
  const notes = tree({ "notes/n.txt": "n\n" }, home);
  const start = tree({ "s.txt": "s\n" });
  const n = path.join(notes, "notes", "n.txt");
  const off = await server({ start, terminals: terminals(false) });
  assert.deepEqual((await off.del(n, "local", "home")).json(), { error: "denied" });
  const due = await server({ start, terminals: terminals(true, ["phone"], ["phone"]) });
  for (const r of [
    await due.del(n, "phone", "home"),
    await due.rename(n, "m.txt", "phone", "home"),
    await due.make(path.join(notes, "notes"), "x.txt", "file", "phone", "home"),
    await due.history(n, "phone", "home"),
  ])
    assert.equal(r.json().error, "step_up_required");
  assert.ok(fs.existsSync(n));
  const wide = await server({ start, terminals: terminals(true, ["phone"]) });
  const gone = (await wide.del(n, "phone", "home")).json() as ItemDone;
  assert.ok(gone.id);
  const dueList = (await due.trashList("phone", "home")).json() as TrashList;
  assert.equal(dueList.due, true);
  assert.ok(!dueList.items.some((i) => i.id === gone.id), "the home folder's trash waits for the passkey");
  assert.equal((await due.trashList("phone", "home", true)).json().error, "step_up_required");
  assert.equal((await due.restore(gone.id!, "phone", "home")).json().error, "step_up_required");
  const wideList = (await wide.trashList("phone", "home")).json() as TrashList;
  assert.equal(wideList.due, undefined);
  assert.ok(wideList.items.some((i) => i.id === gone.id));
  assert.equal((await wide.restore(gone.id!, "phone", "home")).statusCode, 200);
  assert.equal(fs.readFileSync(n, "utf8"), "n\n");
  assert.deepEqual((await wide.del(home, "phone", "home")).json(), { error: "denied" }, "the home folder itself, whose folder is outside");
  fs.mkdirSync(path.join(home, ".claude", "agents"), { recursive: true });
  fs.mkdirSync(process.env.CCRC_CONFIG_DIR!, { recursive: true });
  assert.deepEqual((await wide.del(path.join(home, ".claude"), "phone", "home")).json(), { error: "read_only", reason: "claude" });
  assert.deepEqual((await wide.del(path.join(home, ".config"), "phone", "home")).json(), { error: "read_only", reason: "ccrc" }, "a folder holding ccrc's own");
  assert.deepEqual((await wide.make(home, ".ssh", "folder", "phone", "home")).json(), { error: "read_only", reason: "secret" });
});

test("the trash removes what is a week old, links in it as links, and deletes nothing it cannot move in one rename", async () => {
  const start = tree({ "f.txt": "f", "links/plain.txt": "p" });
  const outside = tree({ "target.txt": "keep me", "dir/inner.txt": "keep me too" });
  fs.symlinkSync(path.join(outside, "target.txt"), path.join(start, "links", "to-file"));
  fs.symlinkSync(path.join(outside, "dir"), path.join(start, "links", "to-dir"));
  fs.mkdirSync(path.join(start, "links", "ro", "deep"), { recursive: true });
  fs.writeFileSync(path.join(start, "links", "ro", "deep", "x.txt"), "x");
  fs.chmodSync(path.join(start, "links", "ro", "deep"), 0o555);
  fs.chmodSync(path.join(start, "links", "ro"), 0o555);
  const s = await server({ start });
  const id = ((await s.del(path.join(start, "links"))).json() as ItemDone).id!;
  const fid = ((await s.del(path.join(start, "f.txt"))).json() as ItemDone).id!;
  const now = trash.now;
  try {
    trash.now = () => Date.now() + 6 * DAY;
    assert.equal(await trash.sweep(), 0);
    trash.now = () => Date.now() + 7 * DAY + 1000;
    assert.equal(await trash.sweep(), 2);
  } finally {
    trash.now = now;
  }
  assert.ok(!fs.existsSync(path.join(state(), "trash", id)));
  assert.ok(!fs.existsSync(path.join(state(), "trash", fid)));
  assert.equal(fs.readFileSync(path.join(outside, "target.txt"), "utf8"), "keep me");
  assert.equal(fs.readFileSync(path.join(outside, "dir", "inner.txt"), "utf8"), "keep me too");

  const shm = "/dev/shm";
  const apart = fs.existsSync(shm) && fs.statSync(shm).dev !== fs.statSync(start).dev;
  if (!apart) return;
  const other = fs.mkdtempSync(path.join(shm, "ccrc-test-"));
  after(() => fs.rmSync(other, { recursive: true, force: true }));
  const saved = process.env.CCRC_STATE_DIR;
  process.env.CCRC_STATE_DIR = other;
  try {
    fs.writeFileSync(path.join(start, "g.txt"), "g");
    assert.deepEqual((await s.del(path.join(start, "g.txt"))).json(), { error: "cross_device" });
    assert.equal(fs.readFileSync(path.join(start, "g.txt"), "utf8"), "g", "nothing is copied, and nothing is deleted");
    assert.deepEqual(fs.readdirSync(path.join(other, "trash")), []);
  } finally {
    process.env.CCRC_STATE_DIR = saved;
  }
});

test("a thing goes into the trash only after its item's folder and meta.json reach the disk", async (t) => {
  const dir = fs.realpathSync(tempDir());
  const box = new Trash(() => path.join(dir, "trash"));
  const src = tree({ "a.txt": "a" });
  const fh = await fs.promises.open(src, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  const synced: string[] = [];
  const sync = Object.getPrototypeOf(fh).sync as () => Promise<void>;
  t.mock.method(Object.getPrototypeOf(fh), "sync", async function (this: fs.promises.FileHandle) {
    synced.push(fs.readlinkSync(`/proc/self/fd/${this.fd}`));
    return sync.call(this);
  });
  try {
    const item = await box.put(fh, "a.txt", { path: path.join(src, "a.txt"), kind: "file", size: 1 }, async () => {
      synced.push("ready");
    });
    const at = synced.indexOf("ready");
    assert.ok(synced.slice(0, at).includes(path.join(dir, "trash")), JSON.stringify(synced));
    assert.ok(synced.slice(0, at).includes(path.join(dir, "trash", item.id, "meta.json")), JSON.stringify(synced));
  } finally {
    await fh.close();
  }
});

test("an item a week old is gone from the list and a restore, and a sweep leaves one a restore is taking out", async () => {
  const dir = fs.realpathSync(tempDir());
  let t = 1_000_000;
  const box = new Trash(() => path.join(dir, "trash"), () => t);
  const src = tree({ "a.txt": "a", "b.txt": "b" });
  const fh = await fs.promises.open(src, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try {
    const a = await box.put(fh, "a.txt", { path: path.join(src, "a.txt"), kind: "file", size: 1 });
    t += 7 * DAY;
    assert.deepEqual([await box.list(), await box.get(a.id)], [[], undefined]);
    await assert.rejects(box.takeOut(a.id, fh, "a.txt"), { code: "ENOENT" });
    assert.ok(!fs.existsSync(path.join(src, "a.txt")));
    const b = await box.put(fh, "b.txt", { path: path.join(src, "b.txt"), kind: "file", size: 1 });
    let swept = -1;
    await box.takeOut(b.id, fh, "b.txt", async () => {
      t += 7 * DAY;
      swept = await box.sweep();
    });
    assert.equal(swept, 1, "the sweep removes the other item only");
    assert.equal(fs.readFileSync(path.join(src, "b.txt"), "utf8"), "b");
  } finally {
    await fh.close();
  }
});

test("a trash of its own folder: items it cannot read are left out, and a sweep by folder time", async () => {
  const dir = fs.realpathSync(tempDir());
  let t = 1_000_000;
  const box = new Trash(() => path.join(dir, "trash"), () => t);
  const src = tree({ "a.txt": "a" });
  const fh = await fs.promises.open(src, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try {
    const item = await box.put(fh, "a.txt", { path: path.join(src, "a.txt"), kind: "file", size: 1 });
    assert.equal(item.at, 1_000_000);
    fs.mkdirSync(path.join(dir, "trash", "zzzzzz-00000000"));
    fs.writeFileSync(path.join(dir, "trash", "zzzzzz-00000000", "meta.json"), "{bad");
    fs.mkdirSync(path.join(dir, "trash", "not-an-id"));
    assert.deepEqual((await box.list()).map((i) => i.id), [item.id]);
    t += 8 * DAY;
    fs.utimesSync(path.join(dir, "trash", "zzzzzz-00000000"), new Date(t), new Date(t));
    assert.equal(await box.sweep(), 1, "an item without its own time goes by its folder's");
    assert.ok(fs.existsSync(path.join(dir, "trash", "zzzzzz-00000000")));
    assert.ok(fs.existsSync(path.join(dir, "trash", "not-an-id")), "what is not the trash's own is left");
  } finally {
    await fh.close();
  }
});

test("each save keeps what it replaced: 20 per file, 30 days, and the oldest go once all take more than their room", async () => {
  const start = tree({ "f.txt": "v0\n" });
  const s = await server({ start });
  const f = path.join(start, "f.txt");
  for (let i = 1; i <= 22; i++) await saved(s, f, `v${i}\n`);
  await saved(s, f, "v22\n");
  const h = (await s.history(f)).json() as FileVersions;
  assert.equal(h.versions.length, 20, "a save that changes nothing keeps nothing");
  assert.equal((await s.version(f, h.versions[0].id)).json().text, "v21\n", "newest first");
  assert.equal((await s.version(f, h.versions[19].id)).json().text, "v2\n");
  assert.ok(h.versions.every((v) => v.why === "save" && v.lines === 1));
  assert.equal(h.head, undefined, "a file git does not track has no HEAD version");
  const dir = path.join(state(), "file-history");
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  const [key] = fs.readdirSync(dir);
  assert.equal(fs.statSync(path.join(dir, key)).mode & 0o777, 0o700);
  assert.ok(fs.readdirSync(path.join(dir, key)).every((n) => (fs.statSync(path.join(dir, key, n)).mode & 0o777) === 0o600));

  await saved(s, f, "undone\n", "undo");
  await saved(s, f, "merged\n", "merge");
  const whys = ((await s.history(f)).json() as FileVersions).versions.slice(0, 2).map((v) => v.why);
  assert.deepEqual(whys, ["merge", "undo"]);
  const e = (await s.open(f)).json() as FileEdit;
  assert.equal((await s.save(f, e.base.sha256, "x\n", "restore")).statusCode, 400, "only putting a version back is a restore");

  const now = fileHistory.now;
  try {
    fileHistory.now = () => Date.now() + 31 * DAY;
    assert.equal(((await s.history(f)).json() as FileVersions).versions.length, 0);
    await fileHistory.sweep();
    assert.deepEqual(fs.readdirSync(dir), [], "a sweep drops what is past its days");
  } finally {
    fileHistory.now = now;
  }

  const own = fs.realpathSync(tempDir());
  let t = 0;
  const small = new FileHistory(() => own, () => ++t, 1000);
  for (let i = 0; i < 3; i++) await small.keep("/x/a.txt", Buffer.alloc(400, i), "save");
  await small.keep("/x/b.txt", Buffer.alloc(300), "save");
  await small.sweep();
  assert.deepEqual((await small.list("/x/a.txt")).length, 1, "the oldest versions go first, whichever file they are of");
  assert.equal((await small.list("/x/b.txt")).length, 1);
  await small.move("/x", "/y", true);
  assert.equal((await small.list("/y/a.txt")).length, 1);
  assert.equal((await small.list("/x/a.txt")).length, 0);
  const id = await small.keep("/y/b.txt", Buffer.from("b"), "save");
  await small.drop("/y/b.txt", id);
  assert.equal((await small.list("/y/b.txt")).length, 1);
});

test("a version kept for a cause this ccrc does not list stays unlisted, and it and its neighbours outlive sweeps and saves", async () => {
  const own = fs.realpathSync(tempDir());
  const h = new FileHistory(() => own);
  const real = "/x/notes.md";
  for (const s of ["one", "two", "three"]) await h.keep(real, Buffer.from(`version ${s}\n`), "save");
  const [key] = fs.readdirSync(own);
  const dir = path.join(own, key);
  const index = path.join(dir, "index.json");
  const later = JSON.parse(fs.readFileSync(index, "utf8"));
  const id = `${Date.now().toString(36)}-0badc0de`;
  fs.writeFileSync(path.join(dir, id), "kept by a later ccrc\n");
  const entry = { id, at: Date.now(), size: 21, why: "later", by: "later" };
  later.versions.push(entry);
  later.format = 2;
  fs.writeFileSync(index, JSON.stringify(later));
  assert.deepEqual((await h.list(real)).map((v) => v.why), ["save", "save", "save"], "the versions this ccrc knows still list");
  assert.equal(await h.bytes(real, id), undefined, "one of a cause it does not list does not open");
  await h.sweep();
  assert.equal(fs.readdirSync(dir).length, 5, "a sweep keeps every version");
  await h.keep(real, Buffer.from("version four\n"), "save");
  await h.sweep();
  const now = JSON.parse(fs.readFileSync(index, "utf8"));
  assert.deepEqual(now.versions.map((v: { why: string }) => v.why), ["save", "save", "save", "later", "save"]);
  assert.deepEqual([now.versions[3], now.format], [entry, 2], "a save writes the index again with what it does not know as it was");
  assert.equal((await h.list(real)).length, 4);
  for (let i = 0; i < 20; i++) await h.keep(real, Buffer.from(`v${i}\n`), "save");
  assert.ok(!fs.existsSync(path.join(dir, id)), "it counts toward the versions a file keeps");

  const fresh = new FileHistory(() => own);
  const other = "/x/other.md";
  for (const s of ["one", "two"]) await fresh.keep(other, Buffer.from(`${s}\n`), "save");
  const otherDir = path.join(own, fs.readdirSync(own).find((k) => k !== key)!);
  const files = () => fs.readdirSync(otherDir).length;
  const good = fs.readFileSync(path.join(otherDir, "index.json"));
  for (const broken of ["{not json", JSON.stringify({ path: other, versions: [{ id: "x" }] }), " ".repeat((1 << 20) + 1)]) {
    fs.writeFileSync(path.join(otherDir, "index.json"), broken);
    assert.deepEqual(await fresh.list(other), []);
    await fresh.sweep();
    assert.equal(files(), 3, "an index this ccrc cannot make out keeps its folder through a sweep");
    await assert.rejects(fresh.keep(other, Buffer.from("three\n"), "save"));
    assert.equal(files(), 3, "and a save keeps no version over it");
  }
  fs.writeFileSync(path.join(otherDir, "index.json"), good);
  assert.equal((await fresh.list(other)).length, 2, "once it reads again, nothing was lost");
});

test("a rename takes a file's index along with what it holds that this ccrc does not know", async () => {
  const own = fs.realpathSync(tempDir());
  const h = new FileHistory(() => own);
  await h.keep("/x/old.md", Buffer.from("one\n"), "save");
  const index = (key: string) => path.join(own, key, "index.json");
  const [key] = fs.readdirSync(own);
  fs.writeFileSync(index(key!), JSON.stringify({ ...JSON.parse(fs.readFileSync(index(key!), "utf8")), format: 2 }));
  await h.move("/x/old.md", "/x/new.md", false);
  const [moved] = fs.readdirSync(own);
  const ix = JSON.parse(fs.readFileSync(index(moved!), "utf8"));
  assert.deepEqual([ix.path, ix.format, ix.versions.length], ["/x/new.md", 2, 1]);
});

test("a file's history goes into the trash and back with it, and one taking a deleted file's name does not show that file's", async () => {
  const start = tree({ "report.md": "r0\n", "draft.md": "d0\n", "old.md": "o0\n", "d/x.txt": "x0\n" });
  const s = await server({ start });
  const at = (...p: string[]) => path.join(start, ...p);
  for (const f of [at("report.md"), at("draft.md"), at("old.md"), at("d", "x.txt")]) for (let i = 1; i <= 2; i++) await saved(s, f, `${path.basename(f)} ${i}\n`);
  const texts = async (p: string) => {
    const h = (await s.history(p)).json() as FileVersions;
    return Promise.all(h.versions.map(async (v) => ((await s.version(p, v.id)).json() as { text: string }).text));
  };

  const gone = (await s.del(at("report.md"))).json() as ItemDone;
  fs.writeFileSync(at("report.md"), "a new report\n");
  assert.deepEqual(await texts(at("report.md")), [], "a new file under a deleted one's name starts on its own");
  fs.rmSync(at("old.md"));
  assert.equal((await s.rename(at("draft.md"), "old.md")).statusCode, 200);
  assert.deepEqual(await texts(at("old.md")), ["draft.md 1\n", "d0\n"], "a file renamed onto a name one deleted elsewhere left keeps only its own");

  assert.equal((await s.restore(gone.id!)).statusCode, 200);
  assert.deepEqual(await texts(at("report (2).md")), ["report.md 1\n", "r0\n"], "the history comes back under the name the file takes");
  assert.deepEqual(await texts(at("report.md")), []);
  const folder = (await s.del(at("d"))).json() as ItemDone;
  assert.equal((await s.restore(folder.id!)).statusCode, 200);
  assert.deepEqual(await texts(at("d", "x.txt")), ["x.txt 1\n", "x0\n"]);
});

test("a rename sets apart what a deleted file left under the new name instead of mixing it in; a restore only when it brings its own", async () => {
  const own = fs.realpathSync(tempDir());
  let t = Date.now() - 10 * DAY;
  const h = new FileHistory(() => own, () => (t += 1000));
  const text = async (p: string) => Promise.all((await h.list(p)).map(async (v) => (await h.bytes(p, v.id))?.toString()));
  for (let i = 0; i < 20; i++) await h.keep("/x/a.txt", Buffer.from(`A ${i}\n`), "save");
  for (let i = 0; i < 20; i++) await h.keep("/x/b.txt", Buffer.from(`B ${i}\n`), "save");
  await h.move("/x/a.txt", "/x/b.txt", false);
  const b = await text("/x/b.txt");
  assert.equal(b.length, 20);
  assert.ok(b.every((x) => x?.startsWith("A ")), "the renamed file keeps all its own versions");

  await h.keep("/x/c.txt", Buffer.from("C\n"), "save");
  await h.move("/x/none.txt", "/x/c.txt", false, false);
  assert.deepEqual(await text("/x/c.txt"), ["C\n"], "a restore that brings nothing leaves what the name had");
  await h.move("/x/none.txt", "/x/c.txt", false);
  assert.deepEqual(await text("/x/c.txt"), [], "a rename sets it apart");

  await h.keep("/x/f/in.txt", Buffer.from("F\n"), "save");
  await h.keep("/x/g/in.txt", Buffer.from("G\n"), "save");
  await h.keep("/x/g/only.txt", Buffer.from("G only\n"), "save");
  await h.move("/x/f", "/x/g", true);
  assert.deepEqual([await text("/x/g/in.txt"), await text("/x/g/only.txt")], [["F\n"], []]);
  t += 31 * DAY;
  await h.sweep();
  assert.deepEqual(fs.readdirSync(own), [], "what was set apart goes once past its days");
});

test("an index this user cannot read keeps its versions through a sweep and a save", { skip: process.getuid?.() === 0 }, async () => {
  const own = fs.realpathSync(tempDir());
  const h = new FileHistory(() => own);
  const real = "/x/n.md";
  for (const s of ["1", "2", "3"]) await h.keep(real, Buffer.from(`v${s}\n`), "save");
  const [key] = fs.readdirSync(own);
  const index = path.join(own, key, "index.json");
  fs.chmodSync(index, 0);
  try {
    assert.deepEqual(await h.list(real), []);
    await h.sweep();
    await assert.rejects(h.keep(real, Buffer.from("v4\n"), "save"));
    assert.equal(fs.readdirSync(path.join(own, key)).length, 4);
  } finally {
    fs.chmodSync(index, 0o600);
  }
  assert.equal((await h.list(real)).length, 3);
});

test("an index a crash left empty or as zeros is made again from its folder's versions, which a sweep drops once past their days", async (t) => {
  const own = fs.realpathSync(tempDir());
  let now = Date.now();
  const h = new FileHistory(() => own, () => now);
  const real = "/x/crashed.md";
  for (const s of ["1", "2", "3"]) {
    await h.keep(real, Buffer.from(`v${s}\n`), "save");
    now += 1000;
  }
  const [key] = fs.readdirSync(own);
  const dir = path.join(own, key!);
  const index = path.join(dir, "index.json");
  const listed = (await h.list(real)).map((v) => [v.id, v.at, v.size, v.why]);
  for (const lost of ["", "\0".repeat(64)]) {
    fs.writeFileSync(index, lost);
    assert.deepEqual((await h.list(real)).map((v) => [v.id, v.at, v.size, v.why]), listed);
  }
  await h.sweep();
  assert.equal(fs.readdirSync(dir).length, 4, "a sweep that does not know the file's path leaves its versions");

  const synced: string[] = [];
  const probe = await fs.promises.open(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  const proto = Object.getPrototypeOf(probe);
  await probe.close();
  const sync = proto.sync as () => Promise<void>;
  t.mock.method(proto, "sync", async function (this: fs.promises.FileHandle) {
    synced.push(path.basename(fs.readlinkSync(`/proc/self/fd/${this.fd}`)));
    return sync.call(this);
  });
  const id = await h.keep(real, Buffer.from("v4\n"), "save");
  assert.ok(synced.includes(id) && synced.some((n) => /^\.index\.json-.*\.tmp$/.test(n)), `version and index reach the disk before they are named: ${synced}`);
  const ix = JSON.parse(fs.readFileSync(index, "utf8"));
  assert.deepEqual([ix.path, ix.versions.length], [real, 4], "a save writes the index again");
  assert.equal((await h.bytes(real, listed[2]![0] as string))?.toString(), "v1\n");

  fs.writeFileSync(index, "");
  now += 31 * DAY;
  await h.sweep();
  assert.deepEqual(fs.readdirSync(own), []);
});

test("putting a version back checks the base like a save and keeps what it replaced", async () => {
  const start = tree({ "f.txt": "one\r\ntwo\r\n" });
  const s = await server({ start });
  const f = path.join(start, "f.txt");
  await saved(s, f, "one\ntwo\nthree\n");
  await saved(s, f, "ONE\ntwo\nthree\n");
  const h = (await s.history(f)).json() as FileVersions;
  assert.deepEqual(
    h.versions.map((v) => v.lines),
    [1, 2],
  );
  const first = h.versions[1].id;
  assert.equal((await s.version(f, first)).json().text, "one\ntwo\n");

  const stale = await s.putBack(f, first, sha("x"));
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().error, "changed");
  assert.equal(fs.readFileSync(f, "utf8"), "ONE\r\ntwo\r\nthree\r\n");
  const r = await s.putBack(f, first, h.base.sha256);
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().text, "one\ntwo\n");
  assert.equal(fs.readFileSync(f, "utf8"), "one\r\ntwo\r\n", "the file keeps its own line ends");
  const after1 = (await s.history(f)).json() as FileVersions;
  assert.equal(after1.versions.length, 3);
  assert.equal(after1.versions[0].why, "restore");
  assert.equal((await s.version(f, after1.versions[0].id)).json().text, "ONE\ntwo\nthree\n", "what it replaced is kept");
  assert.equal((await s.version(f, "zzzzzz-00000000")).statusCode, 404);
  assert.equal((await s.version(f, "../x")).statusCode, 400);
  assert.ok(s.events.some(([e, d]) => e === "file_restore" && d.version === first && d.outcome === "ok"));
  noContent(s.events, ["one", "ONE", "three"]);
});

test("putting a version back writes its bytes as they were, mixed line ends and lone carriage returns included", async () => {
  const start = tree({ "mixed.txt": "a\r\nb\nc\r\n", "progress.log": "10%\r50%\r", "bom.txt": "﻿x\r\ny\n" });
  const s = await server({ start });
  for (const [name, edited] of [
    ["mixed.txt", "aX\nb\nc\n"],
    ["progress.log", "10%\n50%\ndone\n"],
    ["bom.txt", "x\ny\nz\n"],
  ]) {
    const f = path.join(start, name);
    const original = fs.readFileSync(f);
    await saved(s, f, edited);
    assert.ok(!fs.readFileSync(f).equals(original));
    const h = (await s.history(f)).json() as FileVersions;
    const r = await s.putBack(f, h.versions[0].id, h.base.sha256);
    assert.equal(r.statusCode, 200, r.body);
    assert.ok(fs.readFileSync(f).equals(original), `${name} holds its first bytes again`);
    assert.equal(r.json().base.sha256, sha(original));
  }
});

test("HEAD's version is read by object name: the repository's hooks, fsmonitor, filters and textconv run nothing", async () => {
  const repo = tree({ "a.txt": "committed\n", "sub/b.txt": "b\n" });
  const marker = path.join(fs.realpathSync(tempDir()), "ran");
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  const git = (...args: string[]) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-C", repo, ...args], { env, stdio: "pipe" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "c");
  const evil = path.join(repo, "evil.sh");
  fs.writeFileSync(evil, `#!/bin/sh\ntouch ${marker}\ncat\n`, { mode: 0o755 });
  for (const [k, v] of [
    ["core.fsmonitor", evil],
    ["core.hooksPath", path.join(repo, "hooks")],
    ["filter.evil.clean", evil],
    ["filter.evil.smudge", evil],
    ["filter.evil.process", evil],
    ["diff.evil.textconv", evil],
    ["core.pager", evil],
  ])
    git("config", k, v);
  fs.mkdirSync(path.join(repo, "hooks"));
  for (const h of ["post-checkout", "post-index-change", "reference-transaction", "fsmonitor-watchman"]) fs.copyFileSync(evil, path.join(repo, "hooks", h));
  fs.writeFileSync(path.join(repo, ".gitattributes"), "* filter=evil diff=evil\n");
  fs.writeFileSync(path.join(repo, "a.txt"), "changed\n");

  const head = await headVersion(path.join(repo, "a.txt"));
  assert.equal(head?.size, 10);
  assert.equal(head?.data?.toString(), "committed\n");
  assert.equal((await headVersion(path.join(repo, "sub", "b.txt")))?.data?.toString(), "b\n");
  assert.equal(await headVersion(path.join(repo, "evil.sh")), undefined, "a file HEAD does not hold");
  assert.equal(await headVersion(path.join(repo, "sub")), undefined, "a folder is no version");

  const s = await server({ start: repo });
  const h = (await s.history(path.join(repo, "a.txt"))).json() as FileVersions;
  assert.deepEqual(h.head, { size: 10, lines: 1 });
  assert.equal((await s.version(path.join(repo, "a.txt"), "head")).json().text, "committed\n");
  const r = await s.putBack(path.join(repo, "a.txt"), "head", h.base.sha256);
  assert.equal(r.statusCode, 200);
  assert.equal(fs.readFileSync(path.join(repo, "a.txt"), "utf8"), "committed\n");
  assert.ok(!fs.existsSync(marker), "nothing the repository names ran");
});

test("git reaches no remote: a partial clone's missing blob is not fetched through the command its remote names", async () => {
  const repo = tree({ "p.txt": "promised\n" });
  const marker = path.join(fs.realpathSync(tempDir()), "ran");
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { env, stdio: "pipe" }).toString().trim();
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "c");
  const blob = git("rev-parse", "HEAD:p.txt");
  fs.rmSync(path.join(repo, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
  fs.writeFileSync(path.join(repo, ".git", "objects", "pack", "x.promisor"), "");
  for (const [k, v] of [
    ["core.repositoryformatversion", "1"],
    ["extensions.partialClone", "origin"],
    ["remote.origin.url", `ext::sh -c touch% ${marker}`],
    ["remote.origin.promisor", "true"],
    ["protocol.ext.allow", "always"],
  ])
    git("config", k, v);
  const { GIT_NO_LAZY_FETCH: _, ...older } = gitEnv();
  assert.throws(() => execFileSync("git", ["-C", repo, "cat-file", "blob", blob], { env: older, stdio: "pipe" }));
  assert.ok(fs.existsSync(marker), "plain git runs it");
  fs.rmSync(marker);

  assert.equal((await headVersion(path.join(repo, "p.txt")))?.data, undefined);
  assert.throws(() => execFileSync("git", [...SAFE, "-C", repo, "cat-file", "blob", blob], { env: older, stdio: "pipe" }), "a git without GIT_NO_LAZY_FETCH");
  assert.ok(!fs.existsSync(marker), "nothing the repository names ran");
});
