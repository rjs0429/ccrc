import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// "nas" is listed as an sshfs mount. Once `down`, a call under it, or through the worktree's link onto it, never
// answers, as on a mount whose server stopped.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-wtmount-")));
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
const nas = path.join(home, "nas");
fs.mkdirSync(path.join(nas, "assets"), { recursive: true });

let down = false;
const restore: (() => void)[] = [];
const mounted = `9811 1 0:99 / ${nas} rw,nosuid,nodev,relatime shared:9811 - fuse.sshfs host-a:/srv rw,user_id=1000,group_id=1000\n`;
const fsx = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
const readFileSync = fsx.readFileSync!;
fsx.readFileSync = Object.assign((...a: unknown[]) => {
  const out = readFileSync(...a);
  if (a[0] !== "/proc/self/mountinfo") return out;
  return typeof out === "string" ? out + mounted : Buffer.concat([out as Buffer, Buffer.from(mounted)]);
}, readFileSync);
restore.push(() => (fsx.readFileSync = readFileSync));
const onNas = (p: unknown) => {
  const s = typeof p === "string" ? p : Buffer.isBuffer(p) ? p.toString() : "";
  return s === nas || s.startsWith(`${nas}/`) || s.includes("/worktrees/big/assets/");
};
const fsp = fs.promises as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
for (const name of ["open", "readFile", "stat", "lstat", "readlink", "readdir", "realpath", "access"]) {
  const orig = fsp[name]!;
  fsp[name] = Object.assign((...a: unknown[]) => (down && onNas(a[0]) ? new Promise(() => {}) : orig(...a)), orig);
  restore.push(() => (fsp[name] = orig));
}

after(() => {
  for (const r of restore.reverse()) r();
  fs.rmSync(home, { recursive: true, force: true });
});

const names = await import("../src/worktree-names.ts");
const { worktreeStatus, worktreeTarget } = await import("../src/sessions/worktrees.ts");

const git = (dir: string, ...args: string[]) => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", "-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

test("files git passes over that a link takes onto a mount that stops answering count as changed, without waiting on it", async () => {
  const root = path.join(home, "repo");
  fs.mkdirSync(path.join(root, "assets"), { recursive: true });
  git(root, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(root, ".gitignore"), ".claude/worktrees/\n");
  for (let i = 0; i < 20; i++) {
    for (const d of [path.join(root, "assets"), path.join(nas, "assets")]) fs.writeFileSync(path.join(d, `a${i}.bin`), `asset ${i}\n`);
  }
  git(root, "add", ".");
  git(root, "commit", "-qm", "init");
  const at = names.worktreePath(root, "big");
  git(root, "worktree", "add", "-q", "--no-track", "-B", names.worktreeBranch("big"), at, "HEAD");
  git(at, "update-index", "--skip-worktree", ...fs.readdirSync(path.join(at, "assets")).map((f) => `assets/${f}`));
  fs.rmSync(path.join(at, "assets"), { recursive: true });
  fs.symlinkSync(path.join(nas, "assets"), path.join(at, "assets"));
  const t = worktreeTarget(at)!;
  assert.equal((await worktreeStatus(t)).changed, 1, "the same bytes on the mount: only the link itself, which git lists");
  down = true;
  let timer: NodeJS.Timeout | undefined;
  const st = await Promise.race([worktreeStatus(t), new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), 10_000)))]);
  clearTimeout(timer);
  assert.ok(st, "the status comes while the mount does not answer");
  assert.equal(st.changed, 21, "the files on the mount that does not answer count");
});
