import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// Two Claude Code memory folders here are listed as sshfs mounts: every file call under the one of "dead" hangs, a
// synchronous one noted and held for HOLD_MS, an asynchronous one never answering; the one of "live" answers.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-temp-memory-")));
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
process.env.CCRC_STATE_DIR = path.join(home, "state");
process.env.CCRC_CONFIG_DIR = path.join(home, "config");
process.env.CCRC_TEMP_DIR = path.join(home, "run", "temp");
process.env.CCRC_TEMP_DISK_DIR = path.join(home, "disk", "temp");
fs.mkdirSync(path.join(home, "run"), { mode: 0o700 });
fs.mkdirSync(path.join(home, "disk"), { mode: 0o700 });
after(() => fs.rmSync(home, { recursive: true, force: true }));

const { projectDirName } = await import("../src/sessions/history.ts");
const deadProj = path.join(home, "work", "dead");
const liveProj = path.join(home, "work", "live");
const memoryOf = (p: string) => path.join(home, ".claude", "projects", projectDirName(p), "memory");
const deadMemory = memoryOf(deadProj);
const liveMemory = memoryOf(liveProj);
for (const d of [deadProj, liveProj, deadMemory, liveMemory]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(deadMemory, "MEMORY.md"), "- [a](a.md)\n");
fs.writeFileSync(path.join(deadMemory, "a.md"), "DEAD-MEMORY\n");
fs.writeFileSync(path.join(liveMemory, "MEMORY.md"), "- [b](b.md)\n");
fs.writeFileSync(path.join(liveMemory, "b.md"), "LIVE-MEMORY\n");
fs.symlinkSync(path.join(home, "work"), path.join(liveMemory, "away.md"));

const HOLD_MS = 500;
const held: string[] = [];
const onDead = (a: unknown) => typeof a === "string" && (a === deadMemory || a.startsWith(`${deadMemory}/`));
const mounted = [deadMemory, liveMemory].map((at, i) => `${9400 + i} 1 0:${94 + i} / ${at} rw,relatime shared:1 - fuse.sshfs host-a:/srv rw\n`).join("");
const fsx = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
for (const name of ["readFileSync", "readdirSync", "statSync", "lstatSync", "realpathSync", "openSync", "existsSync"]) {
  const orig = fsx[name]!;
  fsx[name] = (...a: unknown[]) => {
    if (onDead(a[0])) {
      held.push(`${name} ${String(a[0])}`);
      const until = Date.now() + HOLD_MS;
      while (Date.now() < until);
    }
    const out = orig(...a);
    if (name !== "readFileSync" || a[0] !== "/proc/self/mountinfo") return out;
    return typeof out === "string" ? out + mounted : Buffer.concat([out as Buffer, Buffer.from(mounted)]);
  };
}
const fsp = fs.promises as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
for (const name of ["realpath", "readdir", "stat", "lstat", "open", "readFile"]) {
  const orig = fsp[name]!;
  fsp[name] = (...a: unknown[]) => (onDead(a[0]) ? new Promise(() => {}) : orig(...a));
}

const { TempSessions, remoteMemory, tempRules } = await import("../src/sessions/temp-session.ts");

test("a temporary session's memory folders on a mount are read off the main thread, and one that does not answer is left out", async () => {
  const rules = tempRules({ chip: "memory", folders: [{ path: deadProj, mode: "read" }, { path: liveProj, mode: "read" }] }, (p) => p);
  const at = Date.now();
  const read = await remoteMemory(rules.folders);
  assert.ok(Date.now() - at < 2500, `the memory was read in ${Date.now() - at} ms`);
  assert.equal(read.get(deadMemory), "slow");
  const live = read.get(liveMemory);
  assert.ok(live && live !== "slow");
  assert.deepEqual(live.files.map((f) => f.name).sort(), ["MEMORY.md", "b.md"], "regular files only, a link not followed");
  const temps = new TempSessions(() => "boot-1");
  const e = temps.make("7e7e7e7e-0000-4000-8000-0000000000c1", rules, undefined, read);
  const copied = path.join(e.claude, "projects", projectDirName(e.cwd), "memory");
  assert.equal(fs.readFileSync(path.join(copied, "b.md"), "utf8"), "LIVE-MEMORY\n");
  assert.equal(fs.readFileSync(path.join(copied, "MEMORY.md"), "utf8"), "- [b](b.md)\n");
  assert.ok(!fs.existsSync(path.join(copied, "a.md")), "nothing of the folder that does not answer");
  assert.deepEqual(held, [], "no synchronous call reached the memory folder that does not answer");
  temps.erase(e.id);
});
