import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { brokerChanges } from "../src/sessions/git-changes.ts";
import { gitCommit, gitCommitFile, gitLog, gitState } from "../src/sessions/git-graph.ts";
import { gitRepos, repoDir } from "../src/sessions/git-repos.ts";
import { tempDir } from "./helpers.ts";

let tick = 1_710_000_000;
const sh = (cwd: string, ...args: string[]) => {
  tick += 60;
  const date = `${tick} +0000`;
  return execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-C", cwd, ...args], {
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
const repo = (dir: string, branch = "main") => {
  fs.mkdirSync(dir, { recursive: true });
  sh(dir, "init", "-q", "-b", branch);
  return commit(dir, "readme.txt", `${path.basename(dir)}\n`, `start ${path.basename(dir)}`);
};
const paths = (cwd: string, fresh = true) => gitRepos(cwd, fresh).then((g) => g.repos.map((r) => r.path));

test("a look goes into no folder another file system is mounted on, but reads within the one the session's folder is on", async (t) => {
  const mounted = fs.readFileSync("/proc/self/mountinfo", "utf8").split("\n").some((l) => l.split(" ")[4] === "/dev/shm");
  let writable = false;
  try {
    fs.accessSync("/dev/shm", fs.constants.W_OK);
    writable = true;
  } catch {}
  if (!mounted || !writable) return t.skip("no /dev/shm mount to write in");
  const own = fs.mkdtempSync("/dev/shm/ccrc-repos-mount-");
  t.after(() => fs.rmSync(own, { recursive: true, force: true }));
  repo(path.join(own, "r"));
  const rel = `shm/${path.basename(own)}/r`;
  assert.ok(fs.existsSync(path.join("/dev", rel, ".git", "HEAD")));
  assert.ok(!(await paths("/dev")).some((p) => p.startsWith("shm/")), "the look of /dev stays out of /dev/shm");
  assert.deepEqual(await paths(own), ["r"], "a session's folder on that mount is looked through");
  assert.equal(await repoDir("/dev", rel), undefined);
});

test("a look waits on no pipe a .git names, reads a .git file's start only, and cuts long names", { timeout: 30_000 }, async () => {
  const ws = fs.realpathSync(tempDir("ccrc-repos-odd-"));
  const out = fs.realpathSync(tempDir("ccrc-repos-odd-out-"));
  fs.mkdirSync(path.join(ws, "pipe-git"));
  execFileSync("mkfifo", [path.join(ws, "pipe-git", ".git")]);
  fs.mkdirSync(path.join(ws, "pipe-head", ".git"), { recursive: true });
  execFileSync("mkfifo", [path.join(ws, "pipe-head", ".git", "HEAD")]);
  fs.mkdirSync(path.join(out, "fifo"));
  execFileSync("mkfifo", [path.join(out, "fifo", "HEAD")]);
  write(path.join(ws, "pipe-gitdir", ".git"), `gitdir: ${path.join(out, "fifo")}\n`);
  write(path.join(ws, "huge", ".git"), `gitdir: ${"x".repeat(1 << 20)}\n`);
  for (let i = 0; i < 300; i++) write(path.join(ws, "many", `f${i}`, ".git"), `gitdir: ${path.join(out, `none${i}`)}\n`);
  const long = ["a", "b", "c", "d"].map((c) => c.repeat(255));
  repo(path.join(ws, ...long), "b".repeat(240));
  const started = Date.now();
  const got = await gitRepos(ws, true);
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
  assert.deepEqual(
    got.repos.map((r) => [r.path, r.name.length, r.branch?.length]),
    [[long.join("/"), 200, 200]],
  );
  assert.equal(await repoDir(ws, long.join("/")), path.join(ws, ...long));
});

test("a repository goes by its path's exact characters: no other case or Unicode form names it", async () => {
  const ws = fs.realpathSync(tempDir("ccrc-repos-forms-"));
  repo(path.join(ws, "café"));
  repo(path.join(ws, "répo"));
  repo(path.join(ws, "Lib"));
  assert.deepEqual((await paths(ws)).sort(), ["Lib", "café", "répo"].sort());
  assert.equal(await repoDir(ws, "café"), path.join(ws, "café"));
  assert.equal(await repoDir(ws, "répo"), path.join(ws, "répo"));
  for (const other of ["café", "CAFÉ", "répo", "lib", "LIB", "Lib/", "Lib/.", "./Lib", "Lib//", "Lib​", " Lib", ""]) {
    assert.equal(await repoDir(ws, other), undefined, JSON.stringify(other));
  }
});

test("a repository under the session's folder runs nothing its config includes or signs with, and git reads no work tree outside it", async () => {
  const ws = fs.realpathSync(tempDir("ccrc-repos-hostile2-"));
  const out = fs.realpathSync(tempDir("ccrc-repos-hostile2-out-"));
  const bin = fs.realpathSync(tempDir("ccrc-repos-hostile2-bin-"));
  const marks = path.join(bin, "marks");
  fs.writeFileSync(path.join(bin, "mark.sh"), `#!/bin/sh\necho "$1" >> ${marks}\nexec cat\n`, { mode: 0o755 });
  const run = (name: string) => `${path.join(bin, "mark.sh")} ${name}`;
  fs.writeFileSync(path.join(bin, "post-index-change"), `#!/bin/sh\n${run("hook")}\n`, { mode: 0o755 });
  // gpg.program is run with no shell, so each signing program is a script of its own
  const signer = (name: string) => {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho ${name} >> ${marks}\nexec cat\n`, { mode: 0o755 });
    return path.join(bin, name);
  };

  const evil = path.join(ws, "deep", "evil");
  repo(evil);
  write(path.join(evil, ".gitattributes"), "* filter=inc diff=inc\n*.c filter=cond\n");
  commit(evil, "a.c", "int a;\n", "add a.c");
  const tree = sh(evil, "rev-parse", "HEAD^{tree}").trim();
  const parent = sh(evil, "rev-parse", "HEAD").trim();
  const body = `tree ${tree}\nparent ${parent}\nauthor Test <test@example.com> 1710009999 +0000\ncommitter Test <test@example.com> 1710009999 +0000\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n iQEzBAABCAAdFiEE\n -----END PGP SIGNATURE-----\n\nsigned\n`;
  const signed = execFileSync("git", ["-C", evil, "hash-object", "-t", "commit", "-w", "--stdin"], { input: body, encoding: "utf8" }).trim();
  sh(evil, "update-ref", "refs/heads/main", signed);
  const included = [
    `[core]\n\tfsmonitor = ${run("fsmonitor")}\n\thooksPath = ${bin}`,
    `[diff]\n\texternal = ${run("external")}`,
    `[diff "inc"]\n\tcommand = ${run("diff-command")}\n\ttextconv = ${run("textconv")}`,
    `[filter "inc"]\n\tclean = ${run("clean")}\n\tprocess = ${run("process")}\n\trequired = true`,
  ];
  write(path.join(evil, ".git", "inc.cfg"), `${included.join("\n")}\n`);
  write(path.join(out, "if.cfg"), `[filter "cond"]\n\tclean = ${run("clean-cond")}\n\trequired = true\n`);
  const config = [
    `[include]\n\tpath = inc.cfg`,
    `[includeIf "gitdir:**"]\n\tpath = ${path.join(out, "if.cfg")}`,
    `[log]\n\tshowSignature = true`,
    `[gpg]\n\tprogram = ${signer("gpg")}`,
    `[gpg "ssh"]\n\tprogram = ${signer("gpg-ssh")}`,
    `[gpg "x509"]\n\tprogram = ${signer("gpgsm")}`,
  ];
  fs.appendFileSync(path.join(evil, ".git", "config"), `${config.join("\n")}\n`);
  for (const f of ["a.c", "readme.txt", ".gitattributes"]) fs.utimesSync(path.join(evil, f), new Date("2001-01-01T00:00:00Z"), new Date("2001-01-01T00:00:00Z"));
  write(path.join(evil, "a.c"), "int b;\n");
  write(path.join(evil, "readme.txt"), "changed\n");

  assert.equal(await repoDir(ws, "deep/evil"), evil);
  const g = await gitLog(evil, { exact: true });
  assert.equal(g.commits[0]?.subject, "signed");
  assert.equal(g.uncommitted, 2);
  assert.equal((await gitState(evil, true)).uncommitted, 2);
  for (const c of g.commits) {
    const v = await gitCommit(evil, c.sha, [ws], true);
    for (let n = 0; n < (v?.files.length ?? 0); n++) await gitCommitFile(evil, c.sha, n, [ws], true);
  }
  const sheet = await brokerChanges(evil, [ws], undefined, true);
  assert.deepEqual(sheet.files.map((f) => [f.path, Boolean(f.hunks?.length)]).sort(), [
    ["a.c", true],
    ["readme.txt", true],
  ]);
  assert.equal(fs.existsSync(marks) ? fs.readFileSync(marks, "utf8") : "", "");
  for (const args of [["log", "-1", "--format=%s"], ["status", "--porcelain"], ["-c", "filter.inc.process=", "-c", "filter.inc.required=false", "status", "--porcelain"]]) {
    try {
      execFileSync("git", ["-C", evil, ...args], { stdio: "ignore", timeout: 10_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
    } catch {}
  }
  const seen = fs.readFileSync(marks, "utf8");
  for (const m of ["gpg", "fsmonitor", "process", "clean-cond"]) assert.match(seen, new RegExp(`^${m}$`, "m"), `plain git runs ${m}`);

  // A work tree its config or its git folder's sets elsewhere is no repository of the session's folder.
  const away = path.join(ws, "deep", "away");
  const first = repo(away);
  const elsewhere = path.join(out, "wt");
  write(path.join(elsewhere, "readme.txt"), "outside\n");
  sh(away, "config", "core.worktree", elsewhere);
  const other = path.join(out, "other");
  repo(other);
  sh(other, "config", "core.worktree", other);
  const pointer = path.join(ws, "deep", "pointer");
  write(path.join(pointer, ".git"), `gitdir: ${path.join(other, ".git")}\n`);
  for (const [rel, dir] of [
    ["deep/away", away],
    ["deep/pointer", pointer],
  ] as const) {
    assert.equal(await repoDir(ws, rel), dir, `${rel} is listed: its HEAD reads`);
    assert.deepEqual(await gitLog(dir, { exact: true }), { state: "none", commits: [] }, rel);
    assert.deepEqual(await gitState(dir, true), { state: "none" }, rel);
    assert.deepEqual(await brokerChanges(dir, [ws], undefined, true), { state: "none", files: [], via: "broker" }, rel);
  }
  assert.equal(await gitCommit(away, first, [ws], true), undefined);

  // The known limit (SECURITY): a .git under the session's folder that names a git folder elsewhere, as a file or
  // through commondir, has that repository's history read, the work tree staying the folder under the session's.
  const plain = path.join(out, "plain");
  repo(plain);
  commit(plain, "notes.txt", "outside notes\n", "outside commit");
  const linked = path.join(ws, "deep", "linked");
  write(path.join(linked, ".git"), `gitdir: ${path.join(plain, ".git")}\n`);
  const shared = path.join(ws, "deep", "shared");
  write(path.join(shared, ".git", "HEAD"), "ref: refs/heads/main\n");
  write(path.join(shared, ".git", "commondir"), `${path.join(plain, ".git")}\n`);
  for (const dir of [linked, shared]) {
    assert.deepEqual(
      (await gitLog(dir, { exact: true })).commits.map((c) => c.subject),
      ["outside commit", "start plain"],
    );
  }
  assert.equal((await brokerChanges(linked, [ws], undefined, true)).root, linked);
});
