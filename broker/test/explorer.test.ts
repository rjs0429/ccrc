import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import Fastify from "fastify";
import type { Audit } from "../src/audit.ts";
import { unquote } from "../src/explorer.ts";
import { homeReach, placeAccess, type ScopeDeps } from "../src/file-scope.ts";
import type { FilePlaces, FileSearch, FolderListing } from "../src/protocol.ts";
import { registerFiles } from "../src/routes/files.ts";
import type { RouteDeps } from "../src/routes/types.ts";
import { tempDir } from "./helpers.ts";

const home = fs.realpathSync(tempDir("ccrc-home-"));
process.env.HOME = home;

function tree(files: Record<string, string>, root = fs.realpathSync(tempDir())): string {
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

// A transcript in which Claude Code called `calls` ([tool, path, failed]) and heard back.
function transcript(calls: [string, string, boolean?][]): string {
  const lines = calls.flatMap(([name, file, failed], i) => [
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: `t${i}`, name, input: name === "NotebookEdit" ? { notebook_path: file } : { file_path: file } }] } }),
    JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: `t${i}`, content: "done", ...(failed ? { is_error: true } : {}) }] } }),
  ]);
  const file = path.join(tempDir(), "s1.jsonl");
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}

interface Opts {
  start: string;
  latest?: string;
  fileRoots?: string[];
  roots?: string[];
  transcript?: string;
  terminals?: ReturnType<typeof terminals>;
  temp?: { own: string[]; given: string[] };
}

function manager(o: Opts) {
  return {
    fileAccess: async (id: string) => {
      if (id !== "s1") throw Error("unknown session");
      if (o.temp) return { start: o.temp.own[0], own: o.temp.own, fileRoots: o.temp.given };
      return { start: o.start, latest: o.latest, fileRoots: o.fileRoots ?? [] };
    },
    fileRoots: () => o.fileRoots ?? [],
    roots: () => o.roots ?? [],
    liveSession: () => undefined,
    transcriptFile: async () => o.transcript,
  };
}

const scopeDeps = (o: Opts): ScopeDeps => ({ manager: manager(o), terminals: o.terminals, claudeSettings: () => "/nonexistent/settings.json" });

async function server(o: Opts) {
  const app = Fastify({ logger: false });
  app.decorateRequest("device", "");
  app.addHook("onRequest", async (req) => {
    req.device = String(req.headers["x-device"] ?? "local");
  });
  const events: [string, Record<string, unknown>][] = [];
  const audit = { log: (e: string, detail: Record<string, unknown>) => events.push([e, detail]) } as unknown as Audit;
  const deps = { audit, requireAuth: async () => {}, manager: manager(o), leases: { current: () => ({ tokenHash: "lease-1" }) }, terminals: o.terminals, passkeys: { stepUpMinutes: 7, due: () => false } };
  await registerFiles(app, { ...deps, claudeSettings: { file: "/nonexistent/settings.json" } } as unknown as RouteDeps);
  const get = (url: string, device = "local") => app.inject({ method: "GET", url, headers: { "x-device": device } });
  const list = (p: string, device = "local", at = "/api/sessions/s1", from?: number) => get(`${at}/files/list?path=${encodeURIComponent(p)}${from !== undefined ? `&from=${from}` : ""}`, device);
  const search = (p: string, q: string, mode: "name" | "text", at = "/api/sessions/s1") => get(`${at}/files/search?path=${encodeURIComponent(p)}&q=${encodeURIComponent(q)}&mode=${mode}`);
  return { app, get, list, search, events };
}

const names = (l: FolderListing) => l.entries.map((e) => e.name);

test("a session opens its folders, the files its Claude Code read or wrote and their folders, and the file roots", async () => {
  const start = tree({ "a.ts": "" });
  const latest = tree({ "b.ts": "" });
  const other = tree({ "w.md": "", "fail.md": "", ".env": "KEY=1" });
  const root = tree({ "r.md": "" });
  const homeFile = tree({ "notes.md": "" }, home);
  const t = transcript([
    ["Write", path.join(other, "w.md")],
    ["Edit", path.join(other, "fail.md"), true],
    ["Read", path.join(other, ".env")],
    ["Read", path.join(homeFile, "notes.md")],
  ]);
  const a = await placeAccess(scopeDeps({ start, latest, fileRoots: [root], transcript: t }), { session: "s1" }, "local");
  assert.deepEqual(a.own, [start]);
  assert.deepEqual(a.extra.sort(), [root, latest, other].sort());
  assert.deepEqual(a.files, [path.join(home, "notes.md")]);
  assert.deepEqual(a.bases, [start, latest]);
  assert.equal(a.home, undefined);

  const atHome = await placeAccess(scopeDeps({ start, latest: home }), { session: "s1" }, "local");
  assert.deepEqual(atHome.extra, [], "the folder last worked in opens whole only when a file root could be it");

  const temp = await placeAccess(scopeDeps({ start, fileRoots: [root], transcript: t, temp: { own: [start], given: [latest] }, terminals: terminals(true) }), { session: "s1" }, "local");
  assert.deepEqual([temp.own, temp.extra, temp.files, temp.home], [[start], [latest], [], undefined], "a temporary session opens its own and given folders only");
});

test("the home folder opens whole only for a device that may open a terminal now", async () => {
  assert.equal(homeReach(undefined, "local"), undefined);
  assert.equal(homeReach(terminals(false), "local"), undefined);
  assert.equal(homeReach(terminals(true), "phone"), undefined);
  assert.equal(homeReach(terminals(true, ["phone"], ["phone"]), "phone"), "due");
  assert.equal(homeReach(terminals(true, ["phone"]), "phone"), "wide");
  assert.equal(homeReach(terminals(true), "local"), "wide");

  const start = tree({ "a.ts": "" });
  const docs = tree({ "docs/n.md": "note", ".ssh/id_ed25519": "x", ".env": "K=1" }, home);
  const dir = path.join(docs, "docs");
  const off = await server({ start, terminals: terminals(false) });
  assert.equal((await off.list(dir)).statusCode, 403);
  const on = await server({ start, terminals: terminals(true, ["phone", "tablet"], ["tablet"]) });
  assert.equal((await on.list(dir)).statusCode, 200);
  assert.equal((await on.list(dir, "phone")).statusCode, 200);
  assert.equal((await on.list(dir, "laptop")).statusCode, 403, "a device terminals do not let in");
  const due = await on.list(dir, "tablet");
  assert.equal(due.statusCode, 403);
  assert.deepEqual(due.json(), { error: "step_up_required", minutes: 7 });
  assert.deepEqual((await on.list(home, "tablet")).json(), { error: "step_up_required", minutes: 7 }, "the home folder itself too");
  assert.equal((await on.list(path.join(home, ".ssh"), "tablet")).json().error, "denied", "a secret folder asks for no passkey");
  assert.equal((await on.list(path.join(home, ".ssh"))).statusCode, 403, "a secret folder stays shut");
  assert.ok(!names((await on.list(home)).json()).includes(".env"));
  assert.ok(!names((await on.list(home)).json()).includes(".ssh"));
  assert.equal((await on.get(`/api/sessions/s1/file?href=${encodeURIComponent(path.join(dir, "n.md"))}`)).statusCode, 200);
  assert.equal((await off.get(`/api/sessions/s1/file?href=${encodeURIComponent(path.join(dir, "n.md"))}`)).statusCode, 403);
  assert.equal((await on.get(`/api/sessions/s1/file?href=${encodeURIComponent(path.join(dir, "n.md"))}`, "tablet")).json().error, "step_up_required");
});

test("a folder lists folders first in natural order, dot files but not .git nor secrets, and links that lead out as away", async () => {
  const outside = tree({ "o.md": "" });
  const start = tree({ "file10.md": "", "file2.md": "", "B/x": "", "a/x": "", ".hidden": "", ".git/HEAD": "", ".Env": "K=1", "id_rsa": "x", "in.md": "" });
  fs.symlinkSync(outside, path.join(start, "out"));
  fs.symlinkSync(path.join(start, "in.md"), path.join(start, "here.md"));
  fs.symlinkSync(path.join(start, "nowhere"), path.join(start, "broken"));
  fs.symlinkSync(path.join(start, ".Env"), path.join(start, "env-link"));
  const s = await server({ start });
  const r = await s.list(start);
  assert.equal(r.statusCode, 200);
  const l = r.json() as FolderListing;
  assert.deepEqual(names(l), ["a", "B", "out", ".hidden", "broken", "file2.md", "file10.md", "here.md", "in.md"]);
  const by = Object.fromEntries(l.entries.map((e) => [e.name, e]));
  assert.deepEqual([by.out.link, by.out.away, by.out.dir], [true, true, true]);
  assert.deepEqual([by["here.md"].link, by["here.md"].away], [true, undefined]);
  assert.deepEqual([by.broken.link, by.broken.away], [true, true]);
  assert.equal(l.total, 9);
  assert.equal(l.repo, undefined);
  assert.equal((await s.list(path.join(start, "out"))).statusCode, 403, "a folder is judged by where it really is");
});

test("a folder outside the rule is refused whether or not it exists", async () => {
  const start = tree({ "sub/a.md": "" });
  const outside = tree({ "o.md": "" });
  const s = await server({ start });
  assert.equal((await s.list(outside)).statusCode, 403);
  assert.equal((await s.list(path.join(outside, "missing"))).statusCode, 403);
  assert.equal((await s.list(path.join(start, "missing"))).statusCode, 404);
  assert.equal((await s.list(`${start}/sub/../../${path.basename(outside)}`)).statusCode, 403);
  assert.equal((await s.list(start.toUpperCase())).statusCode, 403, "case counts as the file system counts it");
  assert.equal((await s.list(path.join(start, "sub", "a.md"))).statusCode, 400);
  assert.equal((await s.list("relative/path")).statusCode, 400);
  assert.equal((await s.get(`/api/sessions/s2/files/list?path=${encodeURIComponent(start)}`)).statusCode, 404);
  assert.equal((await s.search(outside, "o", "name")).statusCode, 403);
});

test("a page holds 2,000 entries and says where the next one starts", async () => {
  const start = fs.realpathSync(tempDir());
  for (let i = 0; i < 2001; i++) fs.writeFileSync(path.join(start, `f${i}`), "");
  fs.mkdirSync(path.join(start, "zdir"));
  const s = await server({ start });
  const first = (await s.list(start)).json() as FolderListing;
  assert.equal(first.entries.length, 2000);
  assert.equal(first.total, 2002);
  assert.equal(first.next, 2000);
  assert.deepEqual(first.entries.slice(0, 3).map((e) => e.name), ["zdir", "f0", "f1"]);
  const second = (await s.list(start, "local", "/api/sessions/s1", 2000)).json() as FolderListing;
  assert.deepEqual(names(second), ["f1999", "f2000"]);
  assert.equal(second.next, undefined);
  assert.equal((await s.list(start, "local", "/api/sessions/s1", -1)).statusCode, 400);
});

test("git marks changed, added and untracked entries, a folder by what lies under it, and ignored ones", async () => {
  const repo = tree({ "kept.md": "a", "changed.md": "a", "lib/deep.ts": "a", "lib/same.ts": "a", ".gitignore": "*.log\nbuild/\n" });
  const g = (...args: string[]) => execFileSync("git", ["-c", "user.email=a@example.com", "-c", "user.name=a", "-c", "commit.gpgSign=false", "-C", repo, ...args], { stdio: "ignore" });
  g("init", "-q");
  g("add", ".");
  g("commit", "-qm", "init");
  tree({ "changed.md": "b", "lib/deep.ts": "b", "new.md": "", "staged.md": "", "x.log": "", "build/out.js": "", "fresh/one.md": "", "fresh/two.md": "" }, repo);
  g("add", "staged.md");
  const s = await server({ start: repo });
  const l = (await s.list(repo)).json() as FolderListing;
  const by = Object.fromEntries(l.entries.map((e) => [e.name, e]));
  assert.equal(l.repo, true);
  assert.deepEqual(
    Object.fromEntries(Object.entries(by).map(([n, e]) => [n, [e.git ?? "", e.ignored ?? false]])),
    {
      build: ["", true],
      fresh: ["U", false],
      lib: ["M", false],
      ".gitignore": ["", false],
      "changed.md": ["M", false],
      "kept.md": ["", false],
      "new.md": ["U", false],
      "staged.md": ["A", false],
      "x.log": ["", true],
    },
  );
  const fresh = (await s.list(path.join(repo, "fresh"))).json() as FolderListing;
  assert.deepEqual(fresh.entries.map((e) => e.git), ["U", "U"], "a folder git does not track yet marks all it holds");
});

test("listing and searching a repository runs nothing its own config names, nor git inside its submodule", async () => {
  const repo = fs.realpathSync(tempDir());
  const sub = fs.realpathSync(tempDir());
  const out = fs.realpathSync(tempDir());
  const marks = path.join(out, "marks");
  const run = (name: string) => `${out}/mark.sh ${name}`;
  fs.writeFileSync(`${out}/mark.sh`, `#!/bin/sh\necho "$1" >> ${marks}\nexec cat\n`, { mode: 0o755 });
  const g = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.email=a@example.com", "-c", "user.name=a", "-c", "commit.gpgSign=false", "-c", "protocol.file.allow=always", "-C", dir, ...args], { stdio: "ignore" });
  tree({ "s.txt": "needle\n" }, sub);
  g(sub, "init", "-q");
  g(sub, "add", ".");
  g(sub, "commit", "-qm", "s");
  tree({ "a.txt": "needle\n", "b.txt": "b\n", ".gitattributes": "* filter=evil diff=evil\n" }, repo);
  g(repo, "init", "-q");
  g(repo, "add", ".");
  g(repo, "submodule", "add", "-q", sub, "mod");
  g(repo, "commit", "-qm", "init");
  const config = [
    `[core]\n\tfsmonitor = ${run("fsmonitor")}\n\thooksPath = ${out}\n\tpager = ${run("pager")}`,
    `[pager]\n\tgrep = ${run("pager-grep")}\n[diff]\n\texternal = ${run("external")}`,
    `[diff "evil"]\n\ttextconv = ${run("textconv")}`,
    `[filter "evil"]\n\tclean = ${run("clean")}\n\tprocess = ${run("process")}\n\trequired = true`,
    `[filter "evil2"]\n\tclean = ${run("info-clean")}`,
  ];
  fs.appendFileSync(`${repo}/.git/config`, `${config.join("\n")}\n`);
  fs.writeFileSync(`${repo}/.git/info/attributes`, "*.txt filter=evil2\n");
  fs.writeFileSync(`${out}/post-index-change`, `#!/bin/sh\n${run("hook")}\n`, { mode: 0o755 });
  fs.appendFileSync(`${repo}/.git/modules/mod/config`, `[filter "subevil"]\n\tclean = ${run("sub-clean")}\n`);
  fs.writeFileSync(`${repo}/mod/.gitattributes`, "* filter=subevil\n");
  fs.writeFileSync(`${repo}/b.txt`, "changed\n");
  // the same content with new times: git reads the files again
  for (const f of ["a.txt", ".gitattributes", "mod/s.txt"]) fs.utimesSync(`${repo}/${f}`, new Date("2001-01-01T00:00:00Z"), new Date("2001-01-01T00:00:00Z"));
  const s = await server({ start: repo });
  const l = (await s.list(repo)).json() as FolderListing;
  assert.deepEqual(Object.fromEntries(l.entries.map((e) => [e.name, e.git ?? ""])), { mod: "", ".gitattributes": "", ".gitmodules": "", "a.txt": "", "b.txt": "M" });
  assert.equal((await s.list(path.join(repo, "mod"))).statusCode, 200);
  assert.deepEqual(((await s.search(repo, "needle", "text")).json() as FileSearch).hits, [{ path: path.join(repo, "a.txt"), line: 1, text: "needle" }]);
  assert.equal(((await s.search(repo, "-Ocat", "text")).json() as FileSearch).hits.length, 0);
  assert.equal(((await s.search(repo, "a.txt", "name")).json() as FileSearch).hits.length, 1);
  assert.equal(fs.existsSync(marks) ? fs.readFileSync(marks, "utf8") : "", "");
  for (const d of [repo, `${repo}/mod`]) {
    try {
      execFileSync("git", ["-C", d, "status", "--porcelain"], { stdio: "ignore", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
    } catch {}
  }
  assert.match(fs.readFileSync(marks, "utf8"), /clean|process/, "plain git status runs them");
  assert.match(fs.readFileSync(marks, "utf8"), /sub-clean/, "and the submodule's in it");
});

test("a pipe is listed but never waited on: the viewer, its raw bytes, a page's view key and a search pass it by", async () => {
  const dir = tree({ "page.html": "<p>hi</p>", "a.md": "needle\n" });
  const pipe = path.join(dir, "pipe.md");
  execFileSync("mkfifo", [pipe]);
  const s = await server({ start: dir });
  const settle = <T>(p: Promise<T>) => Promise.race([p, new Promise<"stuck">((r) => setTimeout(() => r("stuck"), 3000))]);
  try {
    assert.ok(names((await s.list(dir)).json() as FolderListing).includes("pipe.md"));
    const view = await s.app.inject({ method: "POST", url: "/api/sessions/s1/file/view", payload: { path: path.join(dir, "page.html") } });
    const url = (view.json() as { url: string }).url.replace(/page\.html$/, "pipe.md");
    for (const r of await Promise.all([
      settle(s.get(`/api/sessions/s1/file?href=${encodeURIComponent(pipe)}`)),
      settle(s.get(`/api/sessions/s1/file/raw?path=${encodeURIComponent(pipe)}`)),
      settle(s.app.inject({ method: "GET", url, headers: { "x-device": "local", host: "127.0.0.1:8737" } })),
    ])) {
      assert.notEqual(r, "stuck");
      assert.equal(r !== "stuck" && r.statusCode, 404);
    }
    const found = await settle(s.search(dir, "needle", "text"));
    assert.ok(found !== "stuck" && (found.json() as FileSearch).hits.length === 1);
  } finally {
    // a reader left waiting on the pipe would keep the test from ending
    for (let i = 0; i < 4; i++) {
      try {
        fs.closeSync(fs.openSync(pipe, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK));
      } catch {}
    }
  }
});

test("a search leaves out a hit whose real file is secret or outside, also behind a folder link git still lists", async () => {
  const outside = tree({ config: "needle outside\n" });
  const repo = tree({ "x/config": "needle\n", "y/config": "needle\n", "z/config": "needle\n" });
  const g = (...args: string[]) => execFileSync("git", ["-c", "user.email=a@example.com", "-c", "user.name=a", "-c", "commit.gpgSign=false", "-C", repo, ...args], { stdio: "ignore" });
  g("init", "-q");
  g("add", ".");
  g("commit", "-qm", "init");
  tree({ ".ssh/config": "Host needle\n" }, repo);
  for (const [name, to] of [["x", outside], ["y", path.join(repo, ".ssh")]]) {
    fs.rmSync(path.join(repo, name), { recursive: true });
    fs.symlinkSync(to, path.join(repo, name));
  }
  fs.symlinkSync(path.join(repo, ".ssh"), path.join(repo, "keys"));
  const s = await server({ start: repo });
  const rel = (f: FileSearch) => f.hits.map((h) => path.relative(repo, h.path)).sort();
  assert.deepEqual(rel((await s.search(repo, "config", "name")).json() as FileSearch), ["z/config"]);
  assert.deepEqual(rel((await s.search(repo, "keys", "name")).json() as FileSearch), []);
  assert.deepEqual(rel((await s.search(repo, "needle", "text")).json() as FileSearch), ["z/config"]);
});

test("a name search ranks the folder's files, compares names in one Unicode form and leaves out secrets", async () => {
  const nfd = "한글메모.md".normalize("NFD");
  const start = tree({ [nfd]: "", "src/app.ts": "", "src/app.test.ts": "", ".env": "K=1", "notes/.env.local": "K=2" });
  const s = await server({ start });
  const app = (await s.search(start, "app", "name")).json() as FileSearch;
  assert.deepEqual(app.hits.map((h) => path.relative(start, h.path)).sort(), ["src/app.test.ts", "src/app.ts"]);
  const ko = (await s.search(start, "한글".normalize("NFC"), "name")).json() as FileSearch;
  assert.deepEqual(ko.hits.map((h) => path.basename(h.path)), [nfd]);
  const env = (await s.search(start, "env", "name")).json() as FileSearch;
  assert.deepEqual(env.hits, []);
  assert.equal((await s.search(start, "", "name")).statusCode, 400);
  assert.equal((await s.search(start, "x".repeat(257), "name")).statusCode, 400);
  assert.equal((await s.get(`/api/sessions/s1/files/search?path=${encodeURIComponent(start)}&q=a&mode=regex`)).statusCode, 400);
});

test("a text search finds lines, with git grep in a work tree and by reading files elsewhere, and stops at 200", async () => {
  const many = Array.from({ length: 250 }, (_, i) => `line ${i} Needle`).join("\n");
  const plain = tree({ "a.md": "one\ntwo needle here\n", "b.bin": "needle\0binary", ".env": "NEEDLE=1", "many.txt": many });
  const s = await server({ start: plain });
  const found = (await s.search(plain, "NEEDLE", "text")).json() as FileSearch;
  assert.equal(found.hits.length, 200);
  assert.equal(found.more, true);
  assert.ok(found.hits.every((h) => !h.path.endsWith(".env") && !h.path.endsWith(".bin")));
  const few = (await s.search(plain, "needle here", "text")).json() as FileSearch;
  assert.deepEqual(few.hits, [{ path: path.join(plain, "a.md"), line: 2, text: "two needle here" }]);

  const repo = tree({ "src/x.ts": "const a = 1;\nconst needle = 2;\n", "ignored.txt": "needle", ".gitignore": "ignored.txt\n", ".env": "needle" });
  execFileSync("git", ["-C", repo, "init", "-q"]);
  const r = await server({ start: repo });
  const hits = (await r.search(repo, "Needle", "text")).json() as FileSearch;
  const one = [{ path: path.join(repo, "src/x.ts"), line: 2, text: "const needle = 2;" }];
  assert.deepEqual(hits.hits, one);
  for (const key of ["submodule.recurse", "grep.fullName", "grep.column"]) {
    execFileSync("git", ["-C", repo, "config", key, "true"]);
    assert.deepEqual(((await r.search(path.join(repo, "src"), "Needle", "text")).json() as FileSearch).hits, one, key);
    execFileSync("git", ["-C", repo, "config", "--unset", key]);
  }
});

test("the places are the session's folders, the file roots, and home with what it takes", async () => {
  const start = tree({ "a.ts": "" });
  const latest = tree({ "b.ts": "" });
  const root = tree({ "r.md": "" });
  const s = await server({ start, latest, fileRoots: [root], terminals: terminals(true, ["tablet"], ["tablet"]) });
  assert.deepEqual((await s.get("/api/sessions/s1/files/places")).json() as FilePlaces, {
    folders: [
      { path: start, kind: "start" },
      { path: latest, kind: "latest" },
    ],
    more: [
      { path: root, kind: "fileRoot" },
      { path: home, kind: "home" },
    ],
  });
  assert.deepEqual(((await s.get("/api/sessions/s1/files/places", "tablet")).json() as FilePlaces).more.at(-1), { path: home, kind: "home", due: true });
  assert.equal(((await s.get("/api/sessions/s1/files/places", "phone")).json() as FilePlaces).more.length, 1);
  assert.equal((await s.get("/api/sessions/s9/files/places")).statusCode, 404);
});

test("from home the roots new sessions start in open, but not a wide one, and a page there gets a view key", async () => {
  const root = tree({ "site/index.html": "<p>hi</p>", "notes.md": "n" });
  const s = await server({ start: root, roots: [root, home, "relative"] });
  const places = (await s.get("/api/home/files/places")).json() as FilePlaces;
  assert.deepEqual(places.folders, [{ path: root, kind: "root" }]);
  assert.equal((await s.list(root, "local", "/api/home")).statusCode, 200);
  assert.equal((await s.list(home, "local", "/api/home")).statusCode, 403);
  assert.equal((await s.get(`/api/home/file?href=${encodeURIComponent(path.join(root, "notes.md"))}`)).statusCode, 200);
  assert.equal((await s.get("/api/home/file?href=notes.md")).statusCode, 200, "a relative link starts at the first root");
  const view = await s.app.inject({ method: "POST", url: "/api/home/file/view", payload: { path: path.join(root, "site/index.html") } });
  assert.equal(view.statusCode, 200);
  const page = await s.app.inject({ method: "GET", url: (view.json() as { url: string }).url, headers: { "x-device": "local", host: "127.0.0.1:8737" } });
  assert.equal(page.statusCode, 200);
  const sent = await s.app.inject({ method: "POST", url: "/api/home/file/view", payload: { sent: { call: "c", n: 0 } } });
  assert.equal(sent.statusCode, 400, "a file Claude sent belongs to a session");
  assert.ok(s.events.some(([e, d]) => e === "file_read" && d.home === true && d.list === true));
});

test("unquote reads git's quoted paths", () => {
  assert.equal(unquote("plain name"), "plain name");
  assert.equal(unquote('"a\\"b"'), 'a"b');
  assert.equal(unquote('"line\\nnext\\\\"'), "line\nnext\\");
  assert.equal(unquote('"\\303\\251t\\303\\251"'), "été");
  assert.equal(unquote('"한\\t글"'), "한\t글");
});
