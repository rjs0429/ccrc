import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import type { Audit } from "../src/audit.ts";
import type { GitCommitView, GitFileChange, GitLog, GitRepos } from "../src/protocol.ts";
import { registerGit } from "../src/routes/git.ts";
import type { RouteDeps } from "../src/routes/types.ts";
import { brokerChanges } from "../src/sessions/git-changes.ts";
import { gitCommit, gitCommitFile, gitLog, gitState } from "../src/sessions/git-graph.ts";
import { gitRepos, repoDir } from "../src/sessions/git-repos.ts";
import { tempDir } from "./helpers.ts";

let tick = 1_700_000_000;
const sh = (cwd: string, ...args: string[]) => {
  tick += 60;
  const date = `${tick} +0000`;
  return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "protocol.file.allow=always", "-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
};
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const commit = (dir: string, file: string, text: string, message: string) => {
  write(path.join(dir, file), text);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", message);
  return sh(dir, "rev-parse", "HEAD").trim();
};
// A repository with one commit at dir, made with its folders.
const repo = (dir: string, branch = "main") => {
  fs.mkdirSync(dir, { recursive: true });
  sh(dir, "init", "-q", "-b", branch);
  return commit(dir, "readme.txt", `${path.basename(dir)}\n`, `start ${path.basename(dir)}`);
};
const listed = (g: GitRepos) => g.repos.map((r) => [r.path, r.kind, r.branch ?? r.head ?? "", r.session === true]);

test("the look finds repositories four folders down by depth and path, never in dot folders, node_modules, secret folders or links", async () => {
  const ws = fs.realpathSync(tempDir("ccrc-repos-"));
  const out = fs.realpathSync(tempDir("ccrc-repos-out-"));
  repo(path.join(ws, "a"));
  const lib = repo(path.join(ws, "a", "vendor", "lib"));
  sh(path.join(ws, "a", "vendor", "lib"), "checkout", "-q", "--detach", lib);
  repo(path.join(ws, "b", "c", "d", "e"), "dev");
  repo(path.join(ws, "b", "c", "d", "e", "f"));
  for (const hidden of [".hidden/r", "node_modules/pkg", "credentials/r", "src/.cache/r"]) repo(path.join(ws, hidden));
  repo(path.join(out, "far"));
  fs.symlinkSync(path.join(ws, "a"), path.join(ws, "link-a"));
  fs.symlinkSync(path.join(out, "far"), path.join(ws, "link-far"));
  fs.symlinkSync(out, path.join(ws, "b", "link-out"));
  const g = await gitRepos(ws);
  assert.deepEqual(listed(g), [
    ["a", "repo", "main", false],
    ["a/vendor/lib", "repo", lib.slice(0, 7), false],
    ["b/c/d/e", "repo", "dev", false],
  ]);
  assert.equal(g.more, undefined);
  assert.deepEqual(
    g.repos.map((r) => r.name),
    ["a", "lib", "e"],
  );
});

test("kinds: a submodule, a linked worktree and a repository of its own; the session's own comes first and once, also from a folder below its top", async () => {
  const top = fs.realpathSync(tempDir("ccrc-repos-top-"));
  const other = fs.realpathSync(tempDir("ccrc-repos-other-"));
  repo(other);
  repo(top);
  sh(top, "submodule", "add", "-q", other, "mods/sub");
  sh(top, "commit", "-q", "-m", "add sub");
  sh(top, "worktree", "add", "-q", "-b", "feature", "wt/feature");
  repo(path.join(top, "vendor", "own"));
  const name = path.basename(top);
  assert.deepEqual(listed(await gitRepos(top)), [
    ["", "repo", "main", true],
    ["mods/sub", "submodule", "main", false],
    ["vendor/own", "repo", "main", false],
    ["wt/feature", "worktree", "feature", false],
  ]);
  assert.equal((await gitRepos(top)).repos[0]!.name, name);
  const below = await gitRepos(path.join(top, "vendor"));
  assert.deepEqual(listed(below), [
    ["", "repo", "main", true],
    ["own", "repo", "main", false],
  ]);
  assert.equal(below.repos[0]!.name, name, "the session's repository is the one around its folder");
  assert.deepEqual(listed(await gitRepos(path.join(top, "wt", "feature"))), [["", "worktree", "feature", true]]);
  assert.deepEqual(listed(await gitRepos(path.join(top, "mods", "sub"))), [["", "submodule", "main", true]]);

  const worktrees = (log: GitLog) => log.commits.flatMap((c) => (c.refs ?? []).filter((r) => r.kind === "worktree").map((r) => r.name));
  assert.deepEqual(worktrees(await gitLog(top)), ["feature"]);
  assert.deepEqual(worktrees(await gitLog(path.join(top, "mods", "sub"), { exact: true })), [], "a submodule's git folder is no worktree");
});

test("the look keeps to 4,000 folders read and 100 repositories, and says when it stopped short", async () => {
  const wide = fs.realpathSync(tempDir("ccrc-repos-wide-"));
  for (let i = 0; i < 4100; i++) fs.mkdirSync(path.join(wide, `d${String(i).padStart(4, "0")}`));
  write(path.join(wide, "d0000", ".git", "HEAD"), "ref: refs/heads/first\n");
  write(path.join(wide, "d4099", ".git", "HEAD"), "ref: refs/heads/last\n");
  const w = await gitRepos(wide);
  assert.deepEqual(listed(w), [["d0000", "repo", "first", false]]);
  assert.equal(w.more, true);

  const many = fs.realpathSync(tempDir("ccrc-repos-many-"));
  for (let i = 0; i < 105; i++) write(path.join(many, `r${String(i).padStart(3, "0")}`, ".git", "HEAD"), `${"0123456789abcdef".repeat(2)}01234567\n`);
  const m = await gitRepos(many);
  assert.equal(m.repos.length, 100);
  assert.equal(m.repos[99]!.path, "r099");
  assert.equal(m.repos[0]!.head, "0123456");
  assert.equal(m.more, true);
});

test("a wide folder does not use up the look before its siblings' repositories", async () => {
  const ws = fs.realpathSync(tempDir("ccrc-repos-fair-"));
  for (let i = 0; i < 4100; i++) fs.mkdirSync(path.join(ws, "data", `r${String(i).padStart(4, "0")}`), { recursive: true });
  write(path.join(ws, "src", "lib", ".git", "HEAD"), "ref: refs/heads/main\n");
  const r = await gitRepos(ws);
  assert.deepEqual(r.repos.map((x) => x.path), ["src/lib"]);
  assert.equal(r.more, true);
});

test("the folders of a wide one do not take every turn from a sibling's second subfolder a depth further down", async () => {
  const ws = fs.realpathSync(tempDir("ccrc-repos-fair-down-"));
  for (let i = 0; i < 2600; i++) for (const sub of ["a", "b"]) fs.mkdirSync(path.join(ws, "data", `d${String(i).padStart(4, "0")}`, sub), { recursive: true });
  fs.mkdirSync(path.join(ws, "src", "pkg", "a"), { recursive: true });
  write(path.join(ws, "src", "pkg", "b", ".git", "HEAD"), "ref: refs/heads/main\n");
  const r = await gitRepos(ws);
  assert.deepEqual(r.repos.map((x) => x.path), ["src/pkg/b"]);
  assert.equal(r.more, true);
});

test("a look serves its folder for 30 seconds and a fresh one sees again; a repository goes only by a path the look listed", async (t) => {
  const ws = fs.realpathSync(tempDir("ccrc-repos-keep-"));
  const out = fs.realpathSync(tempDir("ccrc-repos-keep-out-"));
  repo(path.join(ws, "a"));
  repo(path.join(out, "far"));
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  assert.deepEqual(listed(await gitRepos(ws)), [["a", "repo", "main", false]]);
  repo(path.join(ws, "b"));
  assert.deepEqual(listed(await gitRepos(ws)), [["a", "repo", "main", false]], "kept");
  t.mock.timers.tick(31_000);
  assert.deepEqual(listed(await gitRepos(ws)), [
    ["a", "repo", "main", false],
    ["b", "repo", "main", false],
  ]);
  repo(path.join(ws, "c"));
  assert.equal((await gitRepos(ws, true)).repos.length, 3, "fresh");
  t.mock.timers.reset();

  assert.equal(await repoDir(ws, "a"), path.join(ws, "a"));
  for (const bad of ["", ".", "..", "../keep-out", out, path.join(out, "far"), "a/..", "./a", "a/", "a/readme.txt", "A"]) assert.equal(await repoDir(ws, bad), undefined, bad);
  repo(path.join(ws, "late"));
  assert.equal(await repoDir(ws, "late"), path.join(ws, "late"), "one look more finds a repository made since");
  fs.renameSync(path.join(ws, "a"), path.join(ws, "a-moved"));
  fs.symlinkSync(path.join(out, "far"), path.join(ws, "a"));
  assert.equal(await repoDir(ws, "a"), undefined, "a link put in its place since the look");
});

// A session whose folder (ws) is in no repository, with app and lib/inner under it, and a link to a repository outside.
async function routes() {
  const ws = fs.realpathSync(tempDir("ccrc-repos-routes-"));
  const out = fs.realpathSync(tempDir("ccrc-repos-routes-out-"));
  const app = path.join(ws, "app");
  const first = repo(app);
  const second = commit(app, "src/main.ts", "export const a = 1;\n", "add main");
  repo(path.join(ws, "lib", "inner"));
  repo(path.join(out, "far"));
  fs.symlinkSync(path.join(out, "far"), path.join(ws, "far"));
  const top = fs.realpathSync(tempDir("ccrc-repos-routes-top-"));
  repo(top);
  write(path.join(top, "broken", ".git", "HEAD"), "ref: refs/heads/main\n");
  const server = Fastify({ logger: false });
  server.decorateRequest("device", "");
  server.addHook("onRequest", async (req) => {
    req.device = "phone";
  });
  const logged: [string, Record<string, unknown>][] = [];
  const audit = { log: (e: string, detail: Record<string, unknown>) => logged.push([e, detail]) } as unknown as Audit;
  const requireAuth = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.authorization !== "ok") return reply.code(401).send({ error: "unauthorized" });
  };
  const folders: Record<string, string> = { s1: ws, s2: top };
  const manager = {
    isTemp: (id: string) => id === "temp",
    sessionCwd: async (id: string) => folders[id] ?? Promise.reject(Error("unknown session")),
  };
  await registerGit(server, { audit, requireAuth, manager, claudeSettings: { file: "/nonexistent/settings.json" } } as unknown as RouteDeps);
  const get = async (url: string, auth = "ok") => {
    const res = await server.inject({ method: "GET", url, headers: { authorization: auth } });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  };
  return { ws, out, app, first, second, top, server, logged, get };
}

test("the routes take a repository the look of the session's folder lists, and nothing else", async () => {
  const r = await routes();
  const q = (repo: string) => `repo=${encodeURIComponent(repo)}`;
  assert.equal((await r.get("/api/sessions/s1/git/repos", "no")).status, 401);
  const repos = await r.get("/api/sessions/s1/git/repos");
  assert.deepEqual(listed(repos.body as unknown as GitRepos), [
    ["app", "repo", "main", false],
    ["lib/inner", "repo", "main", false],
  ]);
  assert.equal((await r.get("/api/sessions/s1/git/repos?fresh=1")).status, 200);
  assert.equal((await r.get("/api/sessions/s1/git/repos?fresh=yes")).status, 400);
  assert.deepEqual(await r.get("/api/sessions/temp/git/repos"), { status: 409, body: { error: "temp_session" } });

  assert.deepEqual((await r.get("/api/sessions/s1/git/log")).body, { state: "none", commits: [] }, "the session's folder is in no repository");
  const log = (await r.get(`/api/sessions/s1/git/log?${q("app")}`)).body as unknown as GitLog;
  assert.equal(log.state, "ok");
  assert.equal(log.branch, "main");
  assert.deepEqual(
    log.commits.map((c) => c.subject),
    ["add main", "start app"],
  );
  assert.equal(((await r.get(`/api/sessions/s1/git/state?${q("app")}`)).body as { key?: string }).key, log.key);
  const view = (await r.get(`/api/sessions/s1/git/commits/${r.second}?${q("app")}`)).body as unknown as GitCommitView;
  assert.deepEqual(
    view.files.map((f) => [f.path, Boolean(f.hidden)]),
    [["src/main.ts", false]],
    "a file of a repository under the session's folder is in the session's folder",
  );
  const file = (await r.get(`/api/sessions/s1/git/commits/${r.second}/files/0?${q("app")}`)).body as unknown as GitFileChange;
  assert.ok(file.hunks?.[0]?.lines.includes("+export const a = 1;"));
  assert.deepEqual(r.logged, [["git_diff", { device: "phone", sessionId: "s1", repo: "app", commit: r.second.slice(0, 12), path: "src/main.ts", outcome: "ok" }]]);
  assert.equal((await r.get(`/api/sessions/s1/git/commits/${r.second}?${q("lib/inner")}`)).status, 404, "a commit of another repository is not found");

  for (const bad of ["far", "../", "..", `../${path.basename(r.out)}/far`, path.join(r.out, "far"), r.app, "app/..", "app/.", "./app", "app/", "lib", "nope"]) {
    for (const url of ["log", "state", `commits/${r.second}`, `commits/${r.second}/files/0`]) {
      assert.deepEqual(await r.get(`/api/sessions/s1/git/${url}?${q(bad)}`), { status: 404, body: { error: "unknown_repo" } }, `${url} ${bad}`);
    }
  }
  for (const bad of ["repo=a%00b", "repo=app&repo=lib%2Finner", `repo=${"a".repeat(4097)}`]) assert.equal((await r.get(`/api/sessions/s1/git/log?${bad}`)).status, 400, bad);
  assert.equal(r.logged.length, 1);

  repo(path.join(r.ws, "made-later"));
  assert.equal((await r.get(`/api/sessions/s1/git/log?${q("made-later")}`)).status, 200, "one look more finds a repository made since the last");

  // A folder with a .git that git does not take for a repository does not stand for the one around it.
  assert.deepEqual(listed((await r.get("/api/sessions/s2/git/repos")).body as unknown as GitRepos), [
    ["", "repo", "main", true],
    ["broken", "repo", "main", false],
  ]);
  assert.deepEqual((await r.get(`/api/sessions/s2/git/log?${q("broken")}`)).body, { state: "none", commits: [] });
  assert.deepEqual((await r.get(`/api/sessions/s2/git/state?${q("broken")}`)).body, { state: "none" });
  assert.equal((await brokerChanges(path.join(r.top, "broken"), [r.top])).root, r.top, "git takes the repository around it");
  assert.deepEqual(await brokerChanges(path.join(r.top, "broken"), [r.top], undefined, true), { state: "none", files: [], via: "broker" });
  await r.server.close();
});

test("git cuts a long subject and author to their columns, and parseLog takes the padding off", async () => {
  const dir = fs.realpathSync(tempDir("ccrc-repos-long-"));
  repo(dir);
  const long = `${"word ".repeat(400)}end`;
  write(path.join(dir, "x.txt"), "x\n");
  sh(dir, "add", "-A");
  sh(dir, "-c", `user.name=${"n".repeat(300)}`, "commit", "-q", "-m", long);
  const g = await gitLog(dir);
  const [top, below] = g.commits;
  assert.equal(top!.subject.length, 300);
  assert.ok(top!.subject.endsWith(".."), "git marks the cut");
  assert.ok(long.startsWith(top!.subject.slice(0, 298)));
  assert.equal(top!.author, `${"n".repeat(198)}..`);
  assert.equal(below!.subject, `start ${path.basename(dir)}`, "a short subject loses the padding");
  assert.equal(below!.author, "Test");
});

test("a repository under the session's folder runs nothing of its own config: filter drivers, hooks, fsmonitor, diff programs, a promisor remote", async () => {
  const ws = fs.realpathSync(tempDir("ccrc-repos-hostile-"));
  const marks = path.join(fs.realpathSync(tempDir("ccrc-repos-marks-")), "marks");
  const run = (name: string) => `${path.dirname(marks)}/mark.sh ${name}`;
  fs.writeFileSync(`${path.dirname(marks)}/mark.sh`, `#!/bin/sh\necho "$1" >> ${marks}\nexec cat\n`, { mode: 0o755 });
  // a remote program gets no input before it answers: this one leaves at once
  fs.writeFileSync(`${path.dirname(marks)}/quit.sh`, `#!/bin/sh\necho "$1" >> ${marks}\nexit 1\n`, { mode: 0o755 });
  const evil = path.join(ws, "deep", "evil");
  repo(evil);
  write(path.join(evil, ".gitattributes"), "* filter=evil diff=evil\n");
  const changed = commit(evil, "a.txt", "a\n", "a");
  const gone = commit(evil, "gone.txt", "only here\n", "gone");
  const blob = sh(evil, "rev-parse", `${gone}:gone.txt`).trim();
  fs.rmSync(path.join(evil, ".git", "objects", blob.slice(0, 2), blob.slice(2)));
  const config = [
    `[core]\n\trepositoryformatversion = 1\n\tfsmonitor = ${run("fsmonitor")}\n\thooksPath = ${path.dirname(marks)}\n\tpager = ${run("pager")}`,
    `[extensions]\n\tpartialClone = origin`,
    `[remote "origin"]\n\turl = ext::${path.dirname(marks)}/quit.sh ext-remote\n\tpromisor = true`,
    `[protocol]\n\tallow = always`,
    `[diff]\n\texternal = ${run("external")}`,
    `[diff "evil"]\n\tcommand = ${run("diff-command")}\n\ttextconv = ${run("textconv")}`,
    `[filter "evil"]\n\tclean = ${run("clean")}\n\tprocess = ${run("process")}\n\trequired = true`,
  ];
  fs.appendFileSync(path.join(evil, ".git", "config"), `${config.join("\n")}\n`);
  fs.writeFileSync(path.join(path.dirname(marks), "post-index-change"), `#!/bin/sh\n${run("hook")}\n`, { mode: 0o755 });
  for (const f of ["a.txt", ".gitattributes", "readme.txt"]) fs.utimesSync(path.join(evil, f), new Date("2001-01-01T00:00:00Z"), new Date("2001-01-01T00:00:00Z"));
  write(path.join(evil, "a.txt"), "a changed\n");

  assert.equal(await repoDir(ws, "deep/evil"), evil);
  const g = await gitLog(evil, { exact: true });
  assert.equal(g.uncommitted, 1);
  assert.equal((await gitState(evil, true)).uncommitted, 1);
  for (const c of g.commits) {
    const v = await gitCommit(evil, c.sha, [ws], true).catch(() => undefined);
    for (let n = 0; n < (v?.files.length ?? 1); n++) await gitCommitFile(evil, c.sha, n, [ws], true).catch(() => undefined);
  }
  assert.ok((await gitCommit(evil, changed, [ws], true))?.files.length, "a commit whose blobs are all here lists its files");
  await assert.rejects(gitCommit(evil, gone, [ws], true), "the missing blob is not fetched");
  const sheet = await brokerChanges(evil, [ws]);
  assert.deepEqual(
    sheet.files.map((f) => [f.path, Boolean(f.hunks?.length)]),
    [["a.txt", true]],
  );
  assert.equal(fs.existsSync(marks) ? fs.readFileSync(marks, "utf8") : "", "");
  // the same repository with plain git: its config is live
  for (const args of [["show", gone, "--", "gone.txt"], ["status", "--porcelain"]]) {
    try {
      execFileSync("git", ["-C", evil, ...args], { stdio: "ignore", timeout: 10_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
    } catch {}
  }
  const seen = fs.readFileSync(marks, "utf8");
  assert.match(seen, /ext-remote/, "plain git asks the promisor remote");
  assert.match(seen, /fsmonitor/, "and runs the fsmonitor command");
});
