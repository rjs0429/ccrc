import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { tempDir } from "./helpers.ts";

// "fat", "smb" and "ntfs" are listed as vfat, cifs and ntfs3 mounts, file systems that also open a file by its short
// 8.3 name; such a name is made here as a file of its own. "ext" is listed as no such mount.
const home = fs.realpathSync(tempDir("ccrc-short-names-"));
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

const MOUNTED: [string, string, string][] = [
  ["fat", "vfat", "/dev/sdb1"],
  ["smb", "cifs", "//host-a/share"],
  ["ntfs", "ntfs3", "/dev/sdc1"],
];
const FILES: Record<string, string> = {
  ".claude/settings.json": "{}\n",
  "CLAUDE~1/SETTIN~1.JSO": "{}\n",
  "GIT~1/config": "[core]\n",
  "APP~1.COD": "{}\n",
  "ENV~1": "KEY=1\n",
  "C2B3D4~X": "samba\n",
  "notes.txt": "notes\n",
  "a~1-is-a-long-name.txt": "long\n",
  "~notes.txt": "tilde first\n",
};
const proj = (root: string) => path.join(home, root, "proj");
for (const root of [...MOUNTED.map(([r]) => r), "ext"]) {
  for (const [rel, body] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(proj(root), rel)), { recursive: true });
    fs.writeFileSync(path.join(proj(root), rel), body);
  }
}

const fsx = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
const readFileSync = fsx.readFileSync!;
fsx.readFileSync = (...a: unknown[]) => {
  const out = readFileSync(...a);
  if (a[0] !== "/proc/self/mountinfo") return out;
  const lines = MOUNTED.map(([root, type, from], i) => `${9500 + i} 1 0:${95 + i} / ${path.join(home, root)} rw,relatime shared:1 - ${type} ${from} rw\n`).join("");
  return typeof out === "string" ? out + lines : Buffer.concat([out as Buffer, Buffer.from(lines)]);
};

const { isSecretPath } = await import("../src/sessions/secret-paths.ts");
const { EditError, openText, writeRefusal } = await import("../src/sessions/file-write.ts");
const { ReadError, readDirect } = await import("../src/sessions/file-read.ts");
const { guardOf, makeItem, renameItem } = await import("../src/sessions/file-items.ts");
const { accessOf } = await import("../src/file-scope.ts");

const SHORT = ["ENV~1", "CLAUDE~1/SETTIN~1.JSO", "claude~1/settin~1.jso", "CLAUDE~1/SETTIN~2.JSO", "GIT~1/config", "GIT~1./config", "git~1/hooks/pre-co~1", "APP~1.COD", "app~1.cod.", "C2B3D4~X"];

test("a part shaped as a short 8.3 name on FAT, SMB or NTFS is a secret, whatever it stands for, and only there", () => {
  for (const [root] of MOUNTED) {
    for (const rel of SHORT) {
      assert.equal(isSecretPath(path.join(proj(root), rel)), true, `${root}: ${rel}`);
      assert.equal(writeRefusal(path.join(proj(root), rel)), "secret", `${root}: ${rel}`);
    }
    for (const rel of ["notes.txt", "a~1-is-a-long-name.txt", "~notes.txt", "CLAUDE/SETTINGS.JSO"]) {
      assert.equal(isSecretPath(path.join(proj(root), rel)), false, `${root}: ${rel}`);
      if (root !== "smb") assert.equal(writeRefusal(path.join(proj(root), rel)), undefined, `${root}: ${rel}`);
    }
  }
  for (const rel of SHORT) assert.equal(isSecretPath(path.join(proj("ext"), rel)), false, `ext: ${rel}`);
  assert.equal(writeRefusal(path.join(proj("ext"), "APP~1.COD")), undefined);
  assert.equal(isSecretPath(path.join(home, "fat")), false, "the mount point itself");
});

test("the editor and the viewer refuse a short name on FAT, and open it elsewhere", async () => {
  const a = (root: string) => accessOf({ own: [proj(root)], near: [], files: [], bases: [proj(root)] }, [], undefined);
  for (const rel of ["APP~1.COD", "CLAUDE~1/SETTIN~1.JSO", "ENV~1"]) {
    await assert.rejects(openText(a("fat"), path.join(proj("fat"), rel)), (e: unknown) => e instanceof EditError && e.code === "denied", rel);
    await assert.rejects(readDirect(path.join(proj("fat"), rel), [proj("fat")], 100), (e: unknown) => e instanceof ReadError && e.code === "denied", rel);
  }
  assert.equal((await openText(a("fat"), path.join(proj("fat"), "notes.txt"))).text, "notes\n");
  assert.equal((await openText(a("ext"), path.join(proj("ext"), "APP~1.COD"))).text, "{}\n");
  assert.equal((await readDirect(path.join(proj("ext"), "CLAUDE~1", "SETTIN~1.JSO"), [proj("ext")], 100)).data.toString(), "{}\n");
});

test("a thing made or renamed on FAT is not given a short name", async () => {
  const a = (root: string) => accessOf({ own: [proj(root)], near: [], files: [], bases: [proj(root)] }, [], undefined);
  const refused = (e: unknown) => e instanceof EditError && e.code === "read_only" && e.reason === "secret";
  await assert.rejects(makeItem(await guardOf(a("fat"), []), path.join(proj("fat"), "CLAUDE~1"), "SETTIN~3.JSO", "file"), refused);
  await assert.rejects(renameItem(await guardOf(a("fat"), []), path.join(proj("fat"), "notes.txt"), "GIT~2"), refused);
  assert.equal(fs.existsSync(path.join(proj("fat"), "notes.txt")), true);
  await makeItem(await guardOf(a("ext"), []), proj("ext"), "SETTIN~3.JSO", "file");
  assert.equal(fs.existsSync(path.join(proj("ext"), "SETTIN~3.JSO")), true);
});
