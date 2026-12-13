import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// "dead" is listed as an sshfs mount that stops answering, outside the session's folder: a file opened on it never
// opens. A linked worktree under the session's folder names its git folder there.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-repos-dead-")));
const dead = path.join(home, "dead");
const cwd = path.join(home, "work");
const sh = (dir: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-C", dir, ...args], { encoding: "utf8" });
fs.mkdirSync(path.join(cwd, "a"), { recursive: true });
sh(path.join(cwd, "a"), "init", "-q", "-b", "main");
fs.writeFileSync(path.join(cwd, "a", "readme.txt"), "a\n");
sh(path.join(cwd, "a"), "add", "-A");
sh(path.join(cwd, "a"), "commit", "-q", "-m", "a");
const gitDir = path.join(dead, "main", ".git", "worktrees", "b");
fs.mkdirSync(gitDir, { recursive: true });
fs.writeFileSync(path.join(gitDir, "HEAD"), "ref: refs/heads/b\n");
fs.mkdirSync(path.join(cwd, "b"));
fs.writeFileSync(path.join(cwd, "b", ".git"), `gitdir: ${gitDir}\n`);

const opened: string[] = [];
const restore: (() => void)[] = [];
const mounted = `9800 1 0:98 / ${dead} rw,nosuid,nodev,relatime shared:9800 - fuse.sshfs host-a:/srv rw,user_id=1000,group_id=1000\n`;
const onDead = (p: unknown) => typeof p === "string" && (p === dead || p.startsWith(`${dead}/`));
const fsx = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
const readFileSync = fsx.readFileSync!;
fsx.readFileSync = Object.assign((...a: unknown[]) => {
  const out = readFileSync(...a);
  if (a[0] !== "/proc/self/mountinfo") return out;
  return typeof out === "string" ? out + mounted : Buffer.concat([out as Buffer, Buffer.from(mounted)]);
}, readFileSync);
restore.push(() => (fsx.readFileSync = readFileSync));
const fsp = fs.promises as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
for (const name of ["open", "readFile", "stat", "lstat", "readdir", "realpath"]) {
  const orig = fsp[name]!;
  fsp[name] = Object.assign((...a: unknown[]) => {
    if (!onDead(a[0])) return orig(...a);
    opened.push(`${name} ${String(a[0])}`);
    return new Promise(() => {});
  }, orig);
  restore.push(() => (fsp[name] = orig));
}

after(() => {
  for (const r of restore.reverse()) r();
  fs.rmSync(home, { recursive: true, force: true });
});

const { gitRepos } = await import("../src/sessions/git-repos.ts");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const within = <T>(p: Promise<T>, ms = 4000): Promise<T> => Promise.race([p, sleep(ms).then(() => Promise.reject(Error(`no answer in ${ms} ms`)))]);

test("a look ends though a .git file names a git folder on a mount that stops answering, which it does not list", async () => {
  let at = Date.now();
  const first = await within(gitRepos(cwd, true));
  const took = Date.now() - at;
  assert.deepEqual(first.repos.map((r) => [r.path, r.kind, r.branch]), [["a", "repo", "main"]]);
  assert.ok(took < 2500, `the look took ${took} ms`);
  assert.deepEqual(opened, [`open ${path.join(gitDir, "HEAD")}`], "the HEAD on the mount is opened once");
  at = Date.now();
  const again = await within(gitRepos(cwd, true));
  assert.deepEqual(again.repos.map((r) => r.path), ["a"]);
  assert.ok(Date.now() - at < 500, `a look once the mount was slow took ${Date.now() - at} ms`);
  assert.equal(opened.length, 1, "nothing more waits on the mount");
});
