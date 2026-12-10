import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import type { Audit } from "../src/audit.ts";
import type { GitCommitView, GitFileChange, GitLog } from "../src/protocol.ts";
import { registerGit } from "../src/routes/git.ts";
import type { RouteDeps } from "../src/routes/types.ts";
import { brokerChanges } from "../src/sessions/git-changes.ts";
import { gitCommit, gitCommitFile, gitLog, gitState, parseLog } from "../src/sessions/git-graph.ts";
import { git } from "../src/sessions/worktrees.ts";
import { tempDir } from "./helpers.ts";

let tick = 1_700_000_000;
const sh = (cwd: string, ...args: string[]) => {
  tick += 60;
  const date = `${tick} +0000`;
  return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", "-C", cwd, ...args], {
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
const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag} ${i + 1}`).join("\n") + "\n";
const subjects = (g: GitLog) => g.commits.map((c) => c.subject);
const refsOf = (g: GitLog, subject: string) => g.commits.find((c) => c.subject === subject)?.refs ?? [];

// main: base → one → merge(side) → two; side: s1 → s2 from one; an annotated and a light tag; origin with main as
// upstream and a branch only it has.
function repo() {
  const dir = fs.realpathSync(tempDir("ccrc-graph-"));
  const origin = fs.realpathSync(tempDir("ccrc-graph-origin-"));
  sh(origin, "init", "-q", "--bare", "-b", "main");
  sh(dir, "init", "-q", "-b", "main");
  const base = commit(dir, "a.txt", lines(5, "a"), "base");
  sh(dir, "tag", "-a", "v1", "-m", "first release");
  const one = commit(dir, "a.txt", lines(6, "a"), "one");
  sh(dir, "checkout", "-q", "-b", "side");
  const s1 = commit(dir, "side.txt", "side\n", "s1");
  const s2 = commit(dir, "side.txt", "side 2\n", "s2");
  sh(dir, "checkout", "-q", "main");
  commit(dir, "b.txt", "b\n", "main after one");
  sh(dir, "merge", "-q", "--no-ff", "-m", "merge side", "side");
  const merge = sh(dir, "rev-parse", "HEAD").trim();
  sh(dir, "tag", "light");
  sh(dir, "remote", "add", "origin", origin);
  sh(dir, "push", "-q", "-u", "origin", "main");
  sh(dir, "checkout", "-q", "-b", "gone", base);
  commit(dir, "gone.txt", "only on origin\n", "remote only");
  sh(dir, "push", "-q", "origin", "gone");
  sh(dir, "checkout", "-q", "main");
  sh(dir, "branch", "-q", "-D", "gone");
  const two = commit(dir, "c.txt", "c\n", "two");
  return { dir, origin, base, one, s1, s2, merge, two };
}

test("outside a repository the graph says so", async () => {
  const plain = tempDir("ccrc-plain-");
  assert.deepEqual(await gitLog(plain), { state: "none", commits: [] });
  assert.deepEqual(await gitState(plain), { state: "none" });
  assert.equal(await gitCommit(plain, "abcd", [plain]), undefined);
});

test("a repository with no commit yet has an empty graph and its uncommitted files", async () => {
  const dir = fs.realpathSync(tempDir("ccrc-graph-new-"));
  sh(dir, "init", "-q", "-b", "main");
  write(`${dir}/new.txt`, "x\n");
  const g = await gitLog(dir);
  assert.equal(g.state, "ok");
  assert.deepEqual(g.commits, []);
  assert.equal(g.uncommitted, 1);
  assert.equal(g.head, undefined);
  assert.equal(g.branch, "main");
});

test("the graph runs from the local branches and upstreams in topological order, with their names", async () => {
  const r = repo();
  const g = await gitLog(r.dir);
  assert.equal(g.state, "ok");
  assert.equal(g.head, r.two);
  assert.equal(g.branch, "main");
  assert.equal(g.worktree, undefined);
  assert.equal(g.uncommitted, 0);
  assert.equal(g.more, undefined);
  assert.equal(g.remotes, 1, "origin/gone is left out");
  assert.ok(!subjects(g).includes("remote only"));
  const at = new Map(g.commits.map((c, i) => [c.sha, i]));
  for (const c of g.commits) for (const p of c.parents) if (at.has(p)) assert.ok(at.get(p)! > at.get(c.sha)!, "a parent comes after its children");
  assert.deepEqual(new Set(subjects(g)), new Set(["base", "one", "s1", "s2", "main after one", "merge side", "two"]));
  assert.deepEqual(g.commits.find((c) => c.sha === r.merge)?.parents.length, 2);
  assert.deepEqual(refsOf(g, "two"), [{ kind: "branch", name: "main", current: true }]);
  assert.deepEqual(refsOf(g, "merge side"), [
    { kind: "remote", name: "origin/main" },
    { kind: "tag", name: "light" },
  ]);
  assert.deepEqual(refsOf(g, "s2"), [{ kind: "branch", name: "side" }]);
  assert.deepEqual(refsOf(g, "base"), [{ kind: "tag", name: "v1" }], "an annotated tag names the commit it points at");
  const c = g.commits.find((x) => x.subject === "two")!;
  assert.equal(c.author, "Test");
  assert.ok(Math.abs(c.at - tick * 1000) < 3600_000);

  const all = await gitLog(r.dir, { remote: true });
  assert.ok(subjects(all).includes("remote only"));
  assert.deepEqual(refsOf(all, "remote only"), [{ kind: "remote", name: "origin/gone" }]);
  assert.equal(all.key, g.key, "the key is the repository's, not the page's");

  assert.deepEqual([g.ahead, g.behind], [1, 0], "main has the commit two, which origin/main lacks");
  assert.equal((await gitLog(r.dir, { skip: 1 })).ahead, undefined, "the first page only");
  sh(r.dir, "update-ref", "refs/remotes/origin/main", r.s2);
  const apart = await gitLog(r.dir);
  assert.deepEqual([apart.ahead, apart.behind], [3, 0], "s2 is merged into main: two, merge side and main after one are main's alone");
  sh(r.dir, "checkout", "-q", "side");
  const side = await gitLog(r.dir);
  assert.deepEqual([side.branch, side.ahead, side.behind], ["side", undefined, undefined], "a branch with no upstream");
  sh(r.dir, "checkout", "-q", "main");
});

test("git that runs past its time is stopped and marked late, which an output too large is not", async () => {
  const dir = fs.realpathSync(tempDir("ccrc-graph-late-"));
  sh(dir, "init", "-q", "-b", "main");
  const late = await git(dir, ["hash-object", "--stdin"], 300);
  assert.deepEqual([late.code, late.late], [-1, true], "git waits for input that never comes");
  write(`${dir}/big.bin`, "x".repeat(17 << 20));
  sh(dir, "add", "big.bin");
  const full = await git(dir, ["cat-file", "blob", ":big.bin"], 5000);
  assert.deepEqual([full.code, full.late], [-1, undefined]);
});

test("pages follow on from each other while nothing moves, and the key moves with a commit", async () => {
  const r = repo();
  const whole = await gitLog(r.dir);
  const first = await gitLog(r.dir, { limit: 3 });
  const second = await gitLog(r.dir, { skip: 3, limit: 3 });
  const third = await gitLog(r.dir, { skip: 6, limit: 3 });
  assert.equal(first.more, true);
  assert.equal(second.more, true);
  assert.equal(third.more, undefined);
  assert.equal(second.uncommitted, undefined, "only the first page counts the uncommitted files");
  assert.deepEqual([...first.commits, ...second.commits, ...third.commits].map((c) => c.sha), whole.commits.map((c) => c.sha));
  assert.equal(first.key, third.key);
  const before = await gitState(r.dir);
  assert.equal(before.key, whole.key);
  write(`${r.dir}/c.txt`, "changed\n");
  const dirty = await gitState(r.dir);
  assert.equal(dirty.key, whole.key, "an uncommitted change moves no ref");
  assert.equal(dirty.uncommitted, 1);
  commit(r.dir, "c.txt", "changed\n", "three");
  assert.notEqual((await gitState(r.dir)).key, whole.key);
  sh(r.dir, "tag", "v2");
  const tagged = await gitState(r.dir);
  sh(r.dir, "branch", "later");
  assert.notEqual((await gitState(r.dir)).key, tagged.key);
});

test("a linked worktree shows the common graph, marks itself and names the other worktrees' HEADs", async () => {
  const r = repo();
  const wt = path.join(fs.realpathSync(tempDir("ccrc-graph-wt-")), "feature-wt");
  sh(r.dir, "worktree", "add", "-q", "-b", "feature", wt, r.one);
  const f = commit(wt, "f.txt", "f\n", "feature work");
  const detached = path.join(path.dirname(wt), "look");
  sh(r.dir, "worktree", "add", "-q", "--detach", detached, r.s1);
  const g = await gitLog(path.join(wt));
  assert.equal(g.worktree, "feature-wt");
  assert.equal(g.branch, "feature");
  assert.equal(g.head, f);
  assert.deepEqual(refsOf(g, "feature work"), [{ kind: "branch", name: "feature", current: true }]);
  assert.deepEqual(refsOf(g, "two"), [
    { kind: "branch", name: "main" },
    { kind: "worktree", name: path.basename(r.dir) },
  ]);
  assert.deepEqual(refsOf(g, "s1"), [{ kind: "worktree", name: "look" }]);
  const main = await gitLog(r.dir);
  assert.deepEqual(new Set(subjects(main)), new Set(subjects(g)), "every worktree sees the same graph");
  assert.deepEqual(refsOf(main, "feature work"), [
    { kind: "branch", name: "feature" },
    { kind: "worktree", name: "feature-wt" },
  ]);
  const seen = await gitLog(detached);
  assert.equal(seen.branch, undefined);
  assert.deepEqual(refsOf(seen, "s1")[0], { kind: "head", name: "HEAD", current: true }, "a detached HEAD of the session's own");
  fs.rmSync(detached, { recursive: true, force: true });
  assert.ok(!(await gitLog(r.dir)).commits.some((c) => c.refs?.some((x) => x.name === "look")), "a worktree whose folder is gone names nothing");
});

test("a commit shows its message, parents and files against its first parent; a root against the empty tree", async () => {
  const r = repo();
  const merge = (await gitCommit(r.dir, r.merge, [r.dir])) as GitCommitView;
  assert.equal(merge.sha, r.merge);
  assert.equal(merge.parents.length, 2);
  assert.equal(merge.message, "merge side");
  assert.deepEqual(
    merge.files.map((f) => [f.path, f.status, f.added, f.removed]),
    [["side.txt", "added", 1, 0]],
    "a merge brings in the side's changes against main",
  );
  assert.deepEqual(merge.refs, [
    { kind: "remote", name: "origin/main" },
    { kind: "tag", name: "light" },
  ]);
  const root = (await gitCommit(r.dir, r.base.slice(0, 7), [r.dir])) as GitCommitView;
  assert.equal(root.sha, r.base, "a short sha names its commit");
  assert.deepEqual(root.parents, []);
  assert.deepEqual(root.files.map((f) => [f.path, f.status, f.added]), [["a.txt", "added", 5]]);
  assert.equal(root.committer, undefined, "author and committer the same");
  const one = (await gitCommitFile(r.dir, r.one, 0, [r.dir])) as GitFileChange;
  assert.deepEqual(one.hunks?.[0].lines.filter((l) => l[0] !== " "), ["+a 6"]);
  const rootFile = (await gitCommitFile(r.dir, r.base, 0, [r.dir])) as GitFileChange;
  assert.equal(rootFile.hunks?.[0].lines.length, 5);
});

test("key and token files never list; files outside the session's folders list without their lines", async () => {
  const dir = fs.realpathSync(tempDir("ccrc-graph-secret-"));
  sh(dir, "init", "-q", "-b", "main");
  write(`${dir}/.env`, "TOKEN=1\n");
  write(`${dir}/deploy/id_ed25519`, "key\n");
  write(`${dir}/app/main.ts`, "export {};\n");
  write(`${dir}/docs/readme.md`, "read me\n");
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "secrets and all");
  const sha = sh(dir, "rev-parse", "HEAD").trim();
  const v = (await gitCommit(`${dir}/app`, sha, [`${dir}/app`])) as GitCommitView;
  assert.deepEqual(v.files.map((f) => [f.path, Boolean(f.hidden)]), [
    ["app/main.ts", false],
    ["docs/readme.md", true],
  ]);
  assert.equal(v.secret, 2);
  assert.deepEqual(v.stats, { files: 2, added: 2, removed: 0 });
  const shown = (await gitCommitFile(`${dir}/app`, sha, 0, [`${dir}/app`])) as GitFileChange;
  assert.ok(shown.hunks?.length);
  const outside = (await gitCommitFile(`${dir}/app`, sha, 1, [`${dir}/app`])) as GitFileChange;
  assert.equal(outside.hidden, true);
  assert.equal(outside.hunks, undefined);
  assert.equal(await gitCommitFile(`${dir}/app`, sha, 2, [`${dir}/app`]), undefined, "nothing past the list: a secret file has no number");
  const all = (await gitCommit(dir, sha, [dir])) as GitCommitView;
  assert.deepEqual(all.files.map((f) => f.path), ["app/main.ts", "docs/readme.md"]);
});

test("a name that is not a commit's, or only a branch's, finds nothing", async () => {
  const r = repo();
  sh(r.dir, "branch", "beef", r.base);
  assert.equal(await gitCommit(r.dir, "beef", [r.dir]), undefined, "a branch named like a sha is not taken for one");
  assert.equal(await gitCommit(r.dir, "0".repeat(40), [r.dir]), undefined);
  assert.equal(await gitCommit(r.dir, "HEAD", [r.dir]), undefined);
  assert.equal(await gitCommit(r.dir, "--output=x", [r.dir]), undefined);
  const tree = sh(r.dir, "rev-parse", `${r.base}^{tree}`).trim();
  assert.equal(await gitCommit(r.dir, tree, [r.dir]), undefined, "a tree is not a commit");
  assert.equal(await gitCommitFile(r.dir, r.one, 9, [r.dir]), undefined);
});

test("long messages, subjects and diffs are held to their bounds", async () => {
  const dir = fs.realpathSync(tempDir("ccrc-graph-big-"));
  sh(dir, "init", "-q", "-b", "main");
  write(`${dir}/big.txt`, lines(30_000, "big"));
  write(`${dir}/mid.txt`, lines(1000, "mid"));
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", `${"s".repeat(400)}\n\n${"body ".repeat(5000)}`);
  const sha = sh(dir, "rev-parse", "HEAD").trim();
  const g = await gitLog(dir);
  assert.equal(g.commits[0].subject, `${"s".repeat(298)}..`, "git cuts the subject to its columns");
  const v = (await gitCommit(dir, sha, [dir])) as GitCommitView;
  assert.equal(v.cut, true);
  assert.equal(v.message.length, 20_000);
  const big = (await gitCommitFile(dir, sha, 0, [dir])) as GitFileChange;
  assert.equal(big.large, true);
  assert.equal(big.hunks, undefined);
  const mid = (await gitCommitFile(dir, sha, 1, [dir])) as GitFileChange;
  assert.equal(mid.hunks?.reduce((n, h) => n + h.lines.length, 0), 400);
  assert.equal(mid.cut, 600);
});

test("git log's lines: odd names and subjects stay text, a line that is not a commit is passed over", () => {
  const sha = "a".repeat(40);
  const p = "b".repeat(40);
  const RLO = String.fromCodePoint(0x202e);
  const out = [`${sha}\0${p} ${"c".repeat(64)}\x001700000000\0A\x1fB${RLO}C\0fix\r it\0more`, "not a commit", `${p}\0\0x\0\0`].join("\n");
  assert.deepEqual(parseLog(out), [
    { sha, parents: [p, "c".repeat(64)], subject: "fix it more", author: `A\x1fB${RLO}C`, at: 1_700_000_000_000 },
    { sha: p, parents: [], subject: "", author: "", at: 0 },
  ]);
});

test("a repository's own config runs nothing: filter drivers, hooks, fsmonitor, diff programs, git in a submodule", async () => {
  const dir = fs.realpathSync(tempDir("ccrc-graph-hostile-"));
  const out = fs.realpathSync(tempDir("ccrc-graph-marks-"));
  const sub = fs.realpathSync(tempDir("ccrc-graph-sub-"));
  const marks = `${out}/marks`;
  const run = (name: string) => `${out}/mark.sh ${name}`;
  fs.writeFileSync(`${out}/mark.sh`, `#!/bin/sh\necho "$1" >> ${marks}\nexec cat\n`, { mode: 0o755 });
  sh(sub, "init", "-q", "-b", "main");
  const s1 = commit(sub, "s.txt", "one\n", "s1");
  commit(sub, "s.txt", "two\n", "s2");
  sh(dir, "init", "-q", "-b", "main");
  write(`${dir}/.gitattributes`, "* filter=evil diff=evil\n");
  commit(dir, "a.txt", "a\n", "root");
  sh(dir, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "sub");
  sh(`${dir}/sub`, "checkout", "-q", s1);
  sh(dir, "add", "sub");
  sh(dir, "commit", "-q", "-m", "sub at s1");
  sh(`${dir}/sub`, "checkout", "-q", "main");
  sh(dir, "add", "sub");
  sh(dir, "commit", "-q", "-m", "sub at s2");
  const config = [
    `[core]\n\tfsmonitor = ${run("fsmonitor")}\n\thooksPath = ${out}\n\tpager = ${run("pager")}`,
    `[diff]\n\texternal = ${run("external")}\n\tsubmodule = diff`,
    `[diff "evil"]\n\tcommand = ${run("diff-command")}\n\ttextconv = ${run("textconv")}`,
    `[filter "evil"]\n\tclean = ${run("clean")}\n\tprocess = ${run("process")}\n\trequired = true`,
    `[filter "evil2"]\n\tclean = ${run("info-clean")}`,
  ];
  fs.appendFileSync(`${dir}/.git/config`, `${config.join("\n")}\n`);
  fs.writeFileSync(`${dir}/.git/info/attributes`, "*.txt filter=evil2\n");
  fs.appendFileSync(`${dir}/.git/modules/sub/config`, `[diff]\n\texternal = ${run("sub-external")}\n[filter "subevil"]\n\tclean = ${run("sub-clean")}\n`);
  fs.writeFileSync(`${dir}/sub/.gitattributes`, "* filter=subevil\n");
  fs.writeFileSync(`${out}/post-index-change`, `#!/bin/sh\n${run("hook")}\n`, { mode: 0o755 });
  // the same content with new times: git reads the files again
  const touch = (at: string) => {
    for (const f of ["a.txt", ".gitattributes", "sub/s.txt"]) fs.utimesSync(`${dir}/${f}`, new Date(at), new Date(at));
  };
  touch("2001-01-01T00:00:00Z");

  const g = await gitLog(dir);
  assert.equal(g.uncommitted, 0);
  assert.equal((await gitState(dir)).uncommitted, 0);
  for (const c of g.commits) {
    const v = (await gitCommit(dir, c.sha, [dir])) as GitCommitView;
    for (let n = 0; n < v.files.length; n++) await gitCommitFile(dir, c.sha, n, [dir]);
  }
  const moved = (await gitCommitFile(dir, g.commits[0].sha, 0, [dir])) as GitFileChange;
  assert.equal(moved.path, "sub");
  assert.ok(moved.hunks?.[0].lines.some((l) => l.startsWith("+Subproject commit ")));
  const changes = await brokerChanges(dir, [dir]);
  assert.equal(changes.state, "ok");
  assert.deepEqual(changes.files, []);
  assert.equal(fs.existsSync(marks) ? fs.readFileSync(marks, "utf8") : "", "");
  // git diff keeps the times it saw in the index
  touch("2002-01-01T00:00:00Z");
  for (const d of [dir, `${dir}/sub`]) {
    try {
      execFileSync("git", ["-C", d, "status", "--porcelain"], { stdio: "ignore", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
    } catch {}
  }
  assert.match(fs.readFileSync(marks, "utf8"), /process/, "plain git status runs them");
  assert.match(fs.readFileSync(marks, "utf8"), /sub-clean/, "and the submodule's in it");
});

test("the routes take a session's id, never a path, and refuse what does not fit", async () => {
  const r = repo();
  const app = Fastify({ logger: false });
  app.decorateRequest("device", "");
  app.addHook("onRequest", async (req) => {
    req.device = "phone";
  });
  const logged: [string, Record<string, unknown>][] = [];
  const audit = { log: (e: string, detail: Record<string, unknown>) => logged.push([e, detail]) } as unknown as Audit;
  const requireAuth = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.authorization !== "ok") return reply.code(401).send({ error: "unauthorized" });
  };
  const folders: Record<string, string> = { s1: r.dir, gone: `${r.dir}/missing` };
  const manager = {
    isTemp: (id: string) => id === "temp",
    sessionCwd: async (id: string) => folders[id] ?? Promise.reject(Error("unknown session")),
  };
  await registerGit(app, { audit, requireAuth, manager, claudeSettings: { file: "/nonexistent/settings.json" } } as unknown as RouteDeps);
  const get = async (url: string, auth = "ok") => {
    const res = await app.inject({ method: "GET", url, headers: { authorization: auth } });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  };
  assert.equal((await get("/api/sessions/s1/git/log", "no")).status, 401);
  const log = await get("/api/sessions/s1/git/log?limit=2");
  assert.equal(log.status, 200);
  assert.equal((log.body.commits as unknown[]).length, 2);
  assert.equal(log.body.more, true);
  assert.equal((await get("/api/sessions/s1/git/log?remote=1&skip=2")).status, 200);
  for (const bad of ["skip=-1", "limit=0", "limit=x", "remote=yes"]) assert.equal((await get(`/api/sessions/s1/git/log?${bad}`)).status, 400, bad);
  assert.deepEqual(await get("/api/sessions/nobody/git/log"), { status: 404, body: { error: "unknown_session" } });
  assert.deepEqual(await get("/api/sessions/gone/git/state"), { status: 404, body: { error: "folder_missing" } });
  assert.deepEqual(await get("/api/sessions/temp/git/log"), { status: 409, body: { error: "temp_session" } });
  assert.equal((await get("/api/sessions/s1/git/state")).body.key, log.body.key);
  for (const bad of ["xyz", "abc", "a".repeat(65), "HEAD", "main"]) assert.equal((await get(`/api/sessions/s1/git/commits/${bad}`)).status, 400, bad);
  assert.equal((await get(`/api/sessions/s1/git/commits/${"0".repeat(40)}`)).status, 404);
  const view = await get(`/api/sessions/s1/git/commits/${r.one}`);
  assert.equal(view.body.message, "one");
  assert.equal(logged.length, 0, "a commit's view is not a read of its files");
  const file = await get(`/api/sessions/s1/git/commits/${r.one}/files/0`);
  assert.equal(file.body.path, "a.txt");
  assert.deepEqual(logged, [["git_diff", { device: "phone", sessionId: "s1", commit: r.one.slice(0, 12), path: "a.txt", outcome: "ok" }]]);
  assert.equal((await get(`/api/sessions/s1/git/commits/${r.one}/files/x`)).status, 400);
  assert.equal((await get(`/api/sessions/s1/git/commits/${r.one}/files/7`)).status, 404);
  await app.close();
});
