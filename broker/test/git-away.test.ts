import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { tempDir } from "./helpers.ts";

// A git repository whose work tree holds "mnt", a folder nothing tracks, and "data", a tracked one, both listed as sshfs
// mounts: git run on the whole work tree for the Git tab and the change sheet leaves them out. The changes are written
// well after since, as file times come from a coarse clock that can trail Date.now().
const repo = fs.realpathSync(tempDir("ccrc-git-away-"));
const sh = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-C", repo, ...args], { encoding: "utf8" });
const write = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), text);
};
sh("init", "-q", "-b", "main");
for (const [rel, text] of [["a.txt", "a\n"], ["data/t.txt", "t\n"], ["sub/s.txt", "s\n"], ["w[ab].txt", "glob\n"], ["wa.txt", "plain\n"]]) write(rel, text);
sh("add", "-A");
sh("commit", "-q", "-m", "base");
fs.mkdirSync(path.join(repo, "mnt"));
const since = Date.now();
await new Promise((r) => setTimeout(r, 30));
write("a.txt", "a changed\n");
write("data/t.txt", "t changed on the mount\n");
write("w[ab].txt", "glob changed\n");
write("mnt/inside.txt", "on the mount\n");
write("new.txt", "new\n");

const fsx = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
const readFileSync = fsx.readFileSync!;
fsx.readFileSync = Object.assign((...a: unknown[]) => {
  const out = readFileSync(...a);
  if (a[0] !== "/proc/self/mountinfo") return out;
  const lines = ["mnt", "data"].map((d, i) => `${9900 + i} 1 0:${99 + i} / ${path.join(repo, d)} rw,nosuid,nodev,relatime shared:1 - fuse.sshfs host-a:/srv rw,user_id=1000,group_id=1000\n`).join("");
  return typeof out === "string" ? out + lines : Buffer.concat([out as Buffer, Buffer.from(lines)]);
}, readFileSync);

const { uncommitted } = await import("../src/sessions/worktrees.ts");
const { gitState } = await import("../src/sessions/git-graph.ts");
const { brokerChanges } = await import("../src/sessions/git-changes.ts");

test("the uncommitted count leaves the remote mounts in the work tree out, also from a folder below its top", async () => {
  assert.equal(await uncommitted(repo), 3, "a.txt, w[ab].txt and new.txt");
  assert.equal(await uncommitted(path.join(repo, "sub")), 3);
  assert.equal((await gitState(repo)).uncommitted, 3, "the Git tab's count");
});

test("the change sheet lists and shows no file on a remote mount in the work tree, and a name with glob characters by itself", async () => {
  const g = await brokerChanges(repo, [repo], since);
  assert.deepEqual(
    g.files.map((f) => [f.path, f.status, Boolean(f.untracked)]),
    [
      ["a.txt", "modified", false],
      ["w[ab].txt", "modified", false],
      ["new.txt", "added", true],
    ],
  );
  assert.deepEqual(g.stats, { files: 3, added: 2, removed: 2 });
  assert.deepEqual(
    g.files.find((f) => f.path === "w[ab].txt")?.hunks?.flatMap((h) => h.lines),
    ["-glob", "+glob changed"],
  );
});
