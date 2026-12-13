import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// "nas" is listed as an sshfs mount; once `down`, a call on it never answers. A file root on it is a link there that
// leads back to a local folder.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-guard-")));
process.env.HOME = home;
process.env.XDG_CONFIG_HOME = path.join(home, ".config");
process.env.XDG_STATE_HOME = path.join(home, ".local", "state");
process.env.XDG_DATA_HOME = path.join(home, ".local", "share");
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
for (const k of ["CCRC_CONFIG_DIR", "CCRC_STATE_DIR", "CCRC_DATA_DIR"]) delete process.env[k];
const nas = path.join(home, "nas");
const work = path.join(home, "work");
for (const d of [nas, path.join(work, "proj"), path.join(work, "other")]) fs.mkdirSync(d, { recursive: true });
fs.symlinkSync(path.join(work, "proj"), path.join(nas, "proj"));
fs.mkdirSync(path.join(nas, "later"));

let down = false;
const restore: (() => void)[] = [];
const mounted = `9810 1 0:98 / ${nas} rw,nosuid,nodev,relatime shared:9810 - fuse.sshfs host-a:/srv rw,user_id=1000,group_id=1000\n`;
const onNas = (p: unknown) => typeof p === "string" && (p === nas || p.startsWith(`${nas}/`));
const fsx = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
const readFileSync = fsx.readFileSync!;
fsx.readFileSync = Object.assign((...a: unknown[]) => {
  const out = readFileSync(...a);
  if (a[0] !== "/proc/self/mountinfo") return out;
  return typeof out === "string" ? out + mounted : Buffer.concat([out as Buffer, Buffer.from(mounted)]);
}, readFileSync);
restore.push(() => (fsx.readFileSync = readFileSync));
const fsp = fs.promises as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
for (const name of ["open", "readFile", "stat", "lstat", "readdir", "realpath", "access"]) {
  const orig = fsp[name]!;
  fsp[name] = Object.assign((...a: unknown[]) => (down && onNas(a[0]) ? new Promise(() => {}) : orig(...a)), orig);
  restore.push(() => (fsp[name] = orig));
}

after(() => {
  for (const r of restore.reverse()) r();
  fs.rmSync(home, { recursive: true, force: true });
});

const { accessOf } = await import("../src/file-scope.ts");
const { guardOf, surveyItem } = await import("../src/sessions/file-items.ts");

test("a kept folder on a mount that stops answering is kept by the real path last found, and one never found closes", async () => {
  const a = accessOf({ own: [work], near: [], files: [], bases: [work] }, [], undefined);
  const root = path.join(nas, "proj");
  assert.equal((await guardOf(a, [root])).unsure, undefined);
  down = true;
  const g = await guardOf(a, [root]);
  assert.equal(g.unsure, undefined, "the folder found before keeps the request sure");
  await assert.rejects(surveyItem(g, path.join(work, "proj")), { code: "read_only", reason: "root" }, "where it was found stays");
  assert.deepEqual(await surveyItem(g, path.join(work, "other")), { kind: "folder", files: 0, folders: 0 });
  const never = await guardOf(a, [root, path.join(nas, "later")]);
  assert.equal(never.unsure, true);
  await assert.rejects(surveyItem(never, path.join(work, "other")), { code: "path_slow" });
});
