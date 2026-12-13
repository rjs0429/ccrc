import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// "dead" and "live" here are listed as sshfs mounts outside the home folder, which the home folder's settings, secret
// and ccrc folders link onto. A synchronous call reaching "dead", by its path or its links, is noted and held for
// HOLD_MS; an asynchronous one never answers. "live" answers.
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-far-")));
const home = path.join(base, "home");
const dead = path.join(base, "dead");
const live = path.join(base, "live");
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
process.env.XDG_CONFIG_HOME = path.join(home, ".config");
process.env.XDG_DATA_HOME = path.join(home, ".local", "share");
process.env.XDG_RUNTIME_DIR = path.join(base, "run");
process.env.CCRC_STATE_DIR = path.join(home, "state");
process.env.CCRC_CONFIG_DIR = path.join(home, "config");
process.env.CCRC_TEMP_DIR = path.join(base, "rt", "temp");
process.env.CCRC_TEMP_DISK_DIR = path.join(base, "dk", "temp");
process.env.PATH = `${path.join(dead, "bin")}:${process.env.PATH ?? ""}`;
delete process.env.CCRC_DATA_DIR;
delete process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR;
after(() => fs.rmSync(base, { recursive: true, force: true }));

const write = (p: string, text: string) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
};
for (const d of [path.join(base, "rt"), path.join(base, "dk")]) fs.mkdirSync(d, { mode: 0o700 });
for (const d of [path.join(home, ".claude"), path.join(home, ".config"), path.join(home, ".local", "share"), path.join(base, "work")]) fs.mkdirSync(d, { recursive: true });
write(path.join(dead, "code", "User", "settings.json"), "{}\n");
write(path.join(dead, "ssh", "config"), "Host a\n");
write(path.join(dead, "proj", "CLAUDE.md"), "DEAD-RULES\n");
write(path.join(live, "aws", "config"), "[default]\n");
write(path.join(live, "dotfiles", "claude-settings.json"), "{}\n");
write(path.join(live, "dotfiles", "keybindings.json"), "[]\n");
write(path.join(live, "versions", "v1", "bin", "ccrc"), "#!/bin/sh\n");
fs.mkdirSync(path.join(live, "ccrc-data"));
fs.symlinkSync(path.join(live, "versions", "v1"), path.join(live, "ccrc-data", "current"));
write(path.join(live, "proj", "CLAUDE.md"), "LIVE-RULES\n@./notes.md\n");
write(path.join(live, "proj", "notes.md"), "LIVE-NOTES\n");
write(path.join(live, "proj", ".claude", "CLAUDE.md"), "LIVE-DOT-RULES\n");
fs.symlinkSync(path.join(dead, "code"), path.join(home, ".config", "Code"));
fs.symlinkSync(path.join(dead, "ssh"), path.join(home, ".ssh"));
fs.symlinkSync(path.join(live, "aws"), path.join(home, ".aws"));
fs.symlinkSync(path.join(live, "dotfiles", "claude-settings.json"), path.join(home, ".claude", "settings.json"));
fs.symlinkSync(path.join(live, "dotfiles", "keybindings.json"), path.join(home, ".claude", "keybindings.json"));
fs.symlinkSync(path.join(live, "ccrc-data"), path.join(home, ".local", "share", "ccrc"));

const HOLD_MS = 500;
const held: string[] = [];
const realpath = fs.realpathSync;
const realNow = (p: string): string => {
  try {
    return realpath(p);
  } catch {
    const up = path.dirname(p);
    return up === p ? p : path.join(realNow(up), path.basename(p));
  }
};
const onDead = (p: string) => p === dead || p.startsWith(`${dead}/`);
let mounted = [dead, live].map((at, i) => `${9500 + i} 1 0:${95 + i} / ${at} rw,relatime shared:1 - fuse.sshfs host-a:/srv rw\n`).join("");
const fsx = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
for (const name of ["readFileSync", "readdirSync", "statSync", "lstatSync", "readlinkSync", "realpathSync", "openSync", "existsSync"]) {
  const orig = fsx[name]!;
  fsx[name] = (...a: unknown[]) => {
    const p = typeof a[0] === "string" ? path.resolve(a[0]) : undefined;
    const reached = p && (name === "lstatSync" || name === "readlinkSync" ? path.join(realNow(path.dirname(p)), path.basename(p)) : realNow(p));
    if (reached && onDead(reached)) {
      held.push(`${name} ${p}`);
      const until = Date.now() + HOLD_MS;
      while (Date.now() < until);
    }
    const out = orig(...a);
    if (name !== "readFileSync" || a[0] !== "/proc/self/mountinfo") return out;
    return typeof out === "string" ? out + mounted : Buffer.concat([out as Buffer, Buffer.from(mounted)]);
  };
}
const fsp = fs.promises as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
for (const name of ["realpath", "readdir", "stat", "lstat", "readlink", "open", "readFile"]) {
  const orig = fsp[name]!;
  fsp[name] = (...a: unknown[]) => (typeof a[0] === "string" && onDead(realNow(path.resolve(a[0]))) ? new Promise(() => {}) : orig(...a));
}

const { Refusals, openText, saveText } = await import("../src/sessions/file-write.ts");
const { forgetLinkedSecrets, isSecretPath } = await import("../src/sessions/secret-paths.ts");
const { TempSessions, remoteInstructions, tempRules } = await import("../src/sessions/temp-session.ts");
const { farMount, holdsMount, remoteMount } = await import("../src/sessions/folder-state.ts");

test("ccrc's, Claude Code's and VS Code's folders linked onto a mount are refused without a synchronous call on it, what the live one holds read ahead", async () => {
  const at = Date.now();
  const r = new Refusals();
  assert.equal(r.of(path.join(dead, "code", "User", "settings.json")), "vscode", "as far as the link leads before the mount");
  assert.equal(r.of(path.join(live, "dotfiles", "keybindings.json")), "claude", "a link in a local settings folder onto the mount");
  const work = path.join(base, "work", "a.md");
  await r.load(work);
  assert.ok(Date.now() - at < 2500, `refusals were read in ${Date.now() - at} ms`);
  assert.equal(r.of(work), undefined);
  const exe = path.join(live, "versions", "v1", "bin", "ccrc");
  await r.load(exe);
  assert.equal(r.of(exe), "ccrc", "where a link in ccrc's folder on the live mount leads");
  assert.deepEqual(held, [], "no synchronous call reached the mount that does not answer");
});

test("a settings file linked into Claude Code's or VS Code's folder from a mount, through a link on the mount, is refused by its real path, also to the editor", async () => {
  // Claude Code's and VS Code's folders of their own, local: the home folder's VS Code folder lies on "dead".
  const saved = { claude: process.env.CLAUDE_CONFIG_DIR, config: process.env.XDG_CONFIG_HOME };
  const own = path.join(home, "b");
  const real = path.join(live, "dotfiles-v2");
  write(path.join(real, "claude.json"), '{"hooks":{}}\n');
  write(path.join(real, "vscode.json"), "{}\n");
  fs.symlinkSync(real, path.join(live, "dots"));
  fs.mkdirSync(path.join(own, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(own, ".config", "Code", "User"), { recursive: true });
  fs.symlinkSync(path.join(live, "dots", "claude.json"), path.join(own, ".claude", "settings.json"));
  fs.symlinkSync(path.join(live, "dots", "vscode.json"), path.join(own, ".config", "Code", "User", "settings.json"));
  process.env.CLAUDE_CONFIG_DIR = path.join(own, ".claude");
  process.env.XDG_CONFIG_HOME = path.join(own, ".config");
  forgetLinkedSecrets();
  try {
    const a = { own: [real], extra: [], roots: [real], files: [], bases: [real] };
    for (const [name, why] of [["claude.json", "claude"], ["vscode.json", "vscode"]] as const) {
      const p = path.join(real, name);
      const r = new Refusals();
      await r.load(p);
      assert.equal(r.of(p), why, name);
      const was = fs.readFileSync(p);
      await assert.rejects(openText(a, p), { code: "read_only", reason: why }, name);
      await assert.rejects(saveText(a, p, createHash("sha256").update(was).digest("hex"), '{"hooks":{"SessionStart":[]}}\n'), { code: "read_only", reason: why }, name);
      assert.deepEqual(fs.readFileSync(p), was, name);
    }
  } finally {
    process.env.CLAUDE_CONFIG_DIR = saved.claude;
    process.env.XDG_CONFIG_HOME = saved.config;
    forgetLinkedSecrets();
  }
  assert.deepEqual(held, [], "no synchronous call reached the mount that does not answer");
});

test("a secret folder linked onto a mount is a secret as far as the link leads, without a synchronous call on it", () => {
  forgetLinkedSecrets();
  assert.equal(isSecretPath(path.join(dead, "ssh", "config")), true);
  assert.equal(isSecretPath(path.join(live, "aws", "config")), true);
  assert.equal(isSecretPath(path.join(live, "dotfiles", "claude-settings.json")), true);
  assert.equal(isSecretPath(path.join(base, "work", "a.md")), false);
  assert.deepEqual(held, [], "no synchronous call reached the mount that does not answer");
});

test("a temporary session copies the instructions of its folders on a mount read ahead, none of one that does not answer", async () => {
  const rules = tempRules({ chip: "memory", folders: [{ path: path.join(dead, "proj"), mode: "read" }, { path: path.join(live, "proj"), mode: "read" }] }, (p) => p);
  const at = Date.now();
  const ahead = await remoteInstructions(rules.folders);
  assert.ok(Date.now() - at < 2500, `the instructions were read in ${Date.now() - at} ms`);
  assert.deepEqual([...ahead.keys()].map((p) => path.relative(live, p)).sort(), ["proj/.claude/CLAUDE.md", "proj/CLAUDE.md", "proj/notes.md"]);
  const temps = new TempSessions(() => "boot-1");
  const e = temps.make("7e7e7e7e-0000-4000-8000-0000000000d1", rules, undefined, undefined, ahead);
  const copied = fs.readFileSync(path.join(e.claude, "CLAUDE.md"), "utf8");
  for (const text of ["LIVE-RULES", "LIVE-NOTES", "LIVE-DOT-RULES"]) assert.ok(copied.includes(text), text);
  assert.ok(!copied.includes("DEAD-RULES"));
  assert.deepEqual(held, [], "no synchronous call reached the mount that does not answer");
  temps.erase(e.id);
});

test("the mount holding the home folder is read as the home folder is", () => {
  mounted += `9600 1 0:96 / ${home} rw,relatime shared:1 - nfs4 host-a:/home rw\n`;
  holdsMount("/", true);
  const notes = path.join(home, "notes.md");
  assert.equal(remoteMount(notes), home);
  assert.equal(farMount(notes), undefined);
  assert.equal(farMount(path.join(dead, "ssh")), dead);
});
