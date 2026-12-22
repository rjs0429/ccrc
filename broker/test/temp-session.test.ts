import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// A home, Claude Code folder, state folder and temporary-session root of the test's own.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-home-")));
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
process.env.CCRC_STATE_DIR = path.join(home, "state");
process.env.CCRC_CONFIG_DIR = path.join(home, "config");
process.env.CCRC_TEMP_DIR = path.join(home, "run", "temp");
process.env.CCRC_TEMP_DISK_DIR = path.join(home, "disk", "temp");
process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR = path.join(home, "accounts", "active");
const envFile = path.join(home, "env.txt");
process.env.FAKE_REQUESTS = path.join(home, "requests.jsonl");
fs.mkdirSync(path.join(home, ".claude", "sessions"), { recursive: true });
fs.mkdirSync(path.join(home, "run"), { mode: 0o700 });
fs.mkdirSync(path.join(home, "disk"), { mode: 0o700 });

const { SessionManager } = await import("../src/sessions/manager.ts");
const { TempSessions, gitHiddenFolders, startupFileIn, tempRules, tempSettings, thisMachineAddress, toolFolders } = await import("../src/sessions/temp-session.ts");
const { applyLayer, copyOut, launchCommand, layerChanges, layerDiff, layerPatch, listFiles, probeLayers, safeRelative, whyFailed } = await import("../src/sessions/temp-layers.ts");
const { fileHistory } = await import("../src/sessions/file-history.ts");
const { TrashError, trash } = await import("../src/sessions/trash.ts");
const inside = (p: string, root: string) => p === root || p.startsWith(`${root}/`);
const { transcriptPath, projectDirName } = await import("../src/sessions/history.ts");
const { tempPayload } = await import("../src/push/rules.ts");
const { claudeSignInDir } = await import("../src/paths.ts");
const { Hub } = await import("../src/hub.ts");
const { Uploads } = await import("../src/uploads.ts");
type Audit = import("../src/audit.ts").Audit;
type Leases = import("../src/lease.ts").Leases;
type ServerMsg = import("../src/protocol.ts").ServerMsg;
type Rules = import("../src/protocol.ts").TempRules;

const work = path.join(home, "work");
const proj = path.join(work, "proj");
const other = path.join(work, "other");
fs.mkdirSync(path.join(proj, "sub"), { recursive: true });
fs.mkdirSync(other, { recursive: true });
const asIs = (p: string) => p;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const onPath = (name: string) => (process.env.PATH ?? "").split(":").map((d) => path.join(d, name)).find((p) => path.isAbsolute(p) && fs.existsSync(p));
// Awaited before the first test: node:test runs the after() below once the tests declared so far end, even while the
// module still waits on a later top-level await.
const layersOk = process.platform === "linux" && (await probeLayers(path.join(home, "run", "temp"))).ok;

after(() => {
  for (const d of fs.readdirSync(path.join(home, "run", "temp"), { withFileTypes: true }).filter((e) => e.isDirectory())) fs.chmodSync(path.join(home, "run", "temp", d.name), 0o700);
  fs.rmSync(home, { recursive: true, force: true });
});

async function until<T>(fn: () => T | undefined | false | Promise<T | undefined | false>, what: string, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw Error(`timed out: ${what}`);
    await sleep(20);
  }
}

test("each chip settles its rules, and only custom takes them one by one", () => {
  const iso = tempRules({ chip: "isolated", folders: [{ path: proj, mode: "read" }], mcp: true, net: false }, asIs);
  assert.deepEqual(
    { read: iso.read, folders: iso.folders, memory: iso.memory, mcp: iso.mcp, net: iso.net, erase: iso.erase, place: iso.place },
    { read: "temp", folders: [], memory: "none", mcp: false, net: true, erase: "end", place: "memory" },
  );
  const mem = tempRules({ chip: "memory", folders: [{ path: proj, mode: "tryout" }] }, asIs);
  assert.deepEqual(mem.folders, [{ path: proj, mode: "read" }], "memory reads its folders");
  assert.deepEqual([mem.read, mem.memory, mem.erase], ["allow", "copy", "reboot"]);
  const tryout = tempRules({ chip: "tryout", folders: [{ path: proj, mode: "read" }, { path: other, mode: "tryout" }], place: "disk" }, asIs);
  assert.deepEqual(tryout.folders, [
    { path: proj, mode: "tryout" },
    { path: other, mode: "read" },
  ]);
  assert.equal(tryout.place, "disk");
  const custom = tempRules({ chip: "custom", read: "temp", memory: "copy", mcp: true, net: false, erase: "reboot", keep: { handoff: false, ccrc: false }, block: ["*.log", "/srv/x/"] }, asIs);
  assert.deepEqual([custom.read, custom.memory, custom.mcp, custom.net, custom.erase], ["temp", "copy", true, false, "reboot"]);
  assert.ok(!custom.blocked.includes("HANDOFF.md") && custom.blocked.includes("memory/") && custom.blocked.includes("*.log") && custom.blocked.includes("/srv/x"));
  assert.ok(tempRules({ chip: "isolated" }, asIs).blocked.includes("HANDOFF.md"), "a chip keeps every default block");
});

test("reading all but what is blocked is not offered", () => {
  assert.throws(() => tempRules({ chip: "custom", read: "most" }, asIs), /invalid read/);
  assert.throws(() => tempRules({ chip: "custom", folders: [{ path: proj, mode: "read" }], read: "most" }, asIs), /invalid read/);
});

test("a temp request that asks for what it may not have is refused", () => {
  const refused = (req: unknown, what: RegExp) => assert.throws(() => tempRules(req, asIs), what);
  refused({ chip: "secret" }, /invalid temp request/);
  refused({ chip: "tryout" }, /tryout needs a folder/);
  refused({ chip: "custom", folders: [{ path: proj, mode: "read" }], read: "temp" }, /folders need/);
  refused({ chip: "custom", folders: [{ path: proj, mode: "read" }, { path: path.join(proj, "sub"), mode: "read" }] }, /folders overlap/);
  refused({ chip: "custom", folders: [{ path: "/a,b", mode: "tryout" }] }, /cannot be tried out/);
  refused({ chip: "custom", block: ["/a/../etc"] }, /invalid block entry/);
  refused({ chip: "custom", block: ["a/b"] }, /invalid block entry/);
  refused({ chip: "custom", block: ["**"] }, /invalid block entry/);
  refused({ chip: "custom", mcp: "yes" }, /invalid mcp/);
  refused({ chip: "custom", folders: Array.from({ length: 9 }, (_, i) => ({ path: `/f${i}`, mode: "read" })) }, /too many folders/);
  assert.throws(() => tempRules({ chip: "memory", folders: [{ path: proj, mode: "read" }] }, () => { throw Error("folder is not allowed"); }), /not allowed/);
});

// Where a test session's commands run: its own folders, a tool folder, the shared places and this machine's names.
const placeOf = (signIn = claudeSignInDir().dir) => ({ signIn, own: ["/own/work", "/own/tmp"], tools: ["/tools/node"], hide: ["/run/user/x", "/tmp"], hosts: ["localhost", "127.0.0.1", "::1"] });

test("the flag settings keep file tools and commands in, hide the sign-in and turn blocks into rules", () => {
  const signIn = claudeSignInDir().dir;
  const iso = tempSettings(tempRules({ chip: "isolated" }, asIs), placeOf(signIn)) as Record<string, any>;
  assert.equal(iso.permissions.blockReadsOutsideWorkingDirectories, true);
  assert.equal(iso.permissions.blockWritesOutsideWorkingDirectories, true);
  assert.deepEqual(iso.permissions.blockReadsExemptPaths, []);
  assert.ok(iso.permissions.workingDirectoriesExclude.includes(signIn) && iso.permissions.workingDirectoriesExclude.includes(path.join(home, ".claude")));
  assert.ok(iso.permissions.deny.includes(`Read(/${path.join(home, ".claude")}/**)`));
  assert.deepEqual(
    { enabled: iso.sandbox.enabled, fail: iso.sandbox.failIfUnavailable, out: iso.sandbox.allowUnsandboxedCommands, auto: iso.sandbox.autoAllowBashIfSandboxed },
    { enabled: true, fail: true, out: false, auto: true },
  );
  assert.deepEqual(iso.sandbox.credentials.files, [{ path: signIn, mode: "deny" }]);
  assert.ok(iso.sandbox.credentials.envVars.some((v: { name: string }) => v.name === "ANTHROPIC_API_KEY"));
  assert.ok(iso.sandbox.filesystem.denyRead.includes(signIn));
  assert.deepEqual(iso.sandbox.network, { deniedDomains: ["localhost", "127.0.0.1", "::1"] }, "the network asks host by host, never for this machine");
  assert.equal(iso.autoMemoryEnabled, false);
  for (const d of ["/run/user/x", "/tmp", path.join(home, "config"), path.join(home, "state")]) assert.ok(iso.sandbox.filesystem.denyRead.includes(d), `commands do not see ${d}`);
  for (const d of [path.join(home, "config"), path.join(home, "state")]) assert.ok(iso.permissions.deny.includes(`Read(/${d}/**)`), `file tools do not read ${d}`);
  assert.deepEqual(iso.sandbox.filesystem.allowRead, ["/own/work", "/own/tmp", "/tools/node"], "commands see their own folders and the tools again");
  assert.ok(iso.sandbox.filesystem.denyRead.includes("/tools/node/etc/npmrc"));

  const mem = tempSettings(tempRules({ chip: "memory", folders: [{ path: proj, mode: "read" }] }, asIs), placeOf(signIn)) as Record<string, any>;
  assert.deepEqual(mem.permissions.blockReadsExemptPaths, [proj]);
  assert.deepEqual(mem.permissions.allow, [`Read(/${proj}/**)`]);
  assert.deepEqual(mem.sandbox.filesystem.allowRead, [proj, "/own/work", "/own/tmp", "/tools/node"]);
  for (const g of ["**/[hH][aA][nN][dD][oO][fF][fF].[mM][dD]", "**/[mM][eE][mM][oO][rR][yY]/**", "**/.[eE][nN][vV]", "**/.[sS][sS][hH]/**", "**/*.[pP][eE][mM]"]) {
    assert.ok(mem.permissions.deny.includes(`Read(/${proj}/${g})`), `deny rule ${g}`);
    assert.ok(mem.sandbox.filesystem.denyRead.includes(`${proj}/${g}`), `sandbox denial ${g}`);
  }
  for (const g of ["**/HANDOFF.md", "**/.env", "**/*.pem"]) assert.ok(!mem.permissions.deny.includes(`Read(/${proj}/${g})`) && !mem.sandbox.filesystem.denyRead.includes(`${proj}/${g}`), `one pattern a block, the one in every case: ${g}`);
  const inProj = (list: string[]) => list.filter((p) => p.startsWith(`${proj}/`) && p.includes("*")).sort();
  const denied = mem.permissions.deny.filter((r: string) => r.startsWith("Read(/")).map((r: string) => r.slice(6, -1));
  assert.deepEqual(inProj(mem.sandbox.filesystem.denyRead), inProj(denied), "the deny rules and the sandbox's denials name the same patterns");
  assert.equal(mem.autoMemoryEnabled, true);

  const closed = tempSettings(tempRules({ chip: "custom", net: false, keep: { handoff: false } }, asIs), placeOf(signIn)) as Record<string, any>;
  assert.deepEqual(closed.sandbox.network, { strictAllowlist: true, allowedDomains: [], deniedDomains: ["localhost", "127.0.0.1", "::1"] });
  assert.ok(closed.permissions.deny.includes("WebFetch") && closed.permissions.deny.includes("WebSearch"));
  assert.ok(!closed.permissions.deny.some((d: string) => /HANDOFF|\[hH\]\[aA\]/.test(d)), "a default block turned off is gone");

  const git = tempSettings({ ...tempRules({ chip: "memory", folders: [{ path: proj, mode: "read" }] }, asIs), gitHidden: [proj] }, placeOf(signIn)) as Record<string, any>;
  assert.ok(git.sandbox.filesystem.denyRead.includes(path.join(proj, ".git")) && git.permissions.deny.includes(`Read(/${proj}/.git/**)`), "a hidden git history is hidden from both");
});

test("commands get the broker's Node and the home folder's tool folders on its PATH, never one with a secret or Claude Code's", () => {
  const savedPath = process.env.PATH;
  const tool = (rel: string) => {
    fs.mkdirSync(path.join(home, rel), { recursive: true });
    return path.join(home, rel);
  };
  try {
    process.env.PATH = [tool(".nvm/versions/node/v1/bin"), tool(".local/bin"), tool(".cargo/bin"), tool(".ssh/bin"), tool(".claude/local/bin"), tool("config/bin"), "/usr/bin", tool("bin")].join(":");
    tool(".rustup");
    const t = toolFolders(claudeSignInDir().dir);
    assert.deepEqual(t.dirs.sort(), [path.join(home, ".cargo", "bin"), path.join(home, ".local", "bin"), path.join(home, ".nvm/versions/node/v1"), path.join(home, ".rustup"), path.join(home, "bin")].sort());
    if (inside(fs.realpathSync(process.execPath), home)) assert.equal(t.bin, path.dirname(fs.realpathSync(process.execPath)));
  } finally {
    process.env.PATH = savedPath;
  }
});

test("a session's PATH and environment name no folder it writes, and PATH none by a relative path", () => {
  const savedPath = process.env.PATH;
  const tried = path.join(work, "tried");
  fs.mkdirSync(path.join(tried, "bin"), { recursive: true });
  fs.mkdirSync(path.join(tried, "lib"), { recursive: true });
  const toTried = path.join(home, "to-tried");
  fs.symlinkSync(path.join(tried, "bin"), toTried);
  const temps = new TempSessions(() => "b");
  const e = temps.make("7e7e7e7e-0000-4000-8000-000000000040", tempRules({ chip: "tryout", folders: [{ path: tried, mode: "tryout" }] }, asIs));
  fs.mkdirSync(path.join(e.work, "bin"));
  try {
    process.env.PATH = [path.join(tried, "bin"), toTried, "", "node_modules/.bin", path.join(e.work, "bin"), path.join(home, "missing"), "/usr/bin"].join(":");
    process.env.LD_LIBRARY_PATH = `/usr/lib:${path.join(tried, "lib")}`;
    const l = temps.launch(e);
    assert.deepEqual(l.env.PATH?.split(":").filter((d) => d !== e.tools.bin), [fs.realpathSync("/usr/bin")]);
    assert.ok("LD_LIBRARY_PATH" in l.env && l.env.LD_LIBRARY_PATH === undefined);
  } finally {
    process.env.PATH = savedPath;
    delete process.env.LD_LIBRARY_PATH;
    temps.erase(e.id);
  }
});

test("a session folder holding a chain too deep for a path to name goes when erased, and at start without stopping the others", { skip: process.platform !== "linux" }, () => {
  const chain = (dir: string, depth: number) => {
    let fd = fs.openSync(dir, "r");
    for (let i = 0; i < depth; i++) {
      fs.mkdirSync(`/proc/self/fd/${fd}/d`);
      const next = fs.openSync(`/proc/self/fd/${fd}/d`, "r");
      if (i % 500 === 499) fs.fchmodSync(fd, 0o500);
      fs.closeSync(fd);
      fd = next;
    }
    fs.closeSync(fd);
  };
  const temps = new TempSessions(() => "b");
  const e = temps.make("7e7e7e7e-0000-4000-8000-000000000041", tempRules({ chip: "isolated", place: "disk" }, asIs));
  chain(e.work, 2500);
  temps.erase(e.id);
  assert.ok(!fs.existsSync(e.root));
  const kept = temps.make("7e7e7e7e-0000-4000-8000-000000000042", tempRules({ chip: "isolated", place: "disk" }, asIs));
  const stale = path.join(path.dirname(kept.root), "7e7e7e7e-0000-4000-8000-000000000043");
  fs.mkdirSync(stale, { mode: 0o700 });
  chain(stale, 2500);
  const later = new TempSessions(() => "b");
  later.load(asIs);
  assert.ok(!fs.existsSync(stale) && later.has(kept.id));
  later.erase(kept.id);
});

test("a folder that a shell startup file lies in or is reached through is not tried out", () => {
  const dots = path.join(work, "dots");
  fs.mkdirSync(dots, { recursive: true });
  fs.writeFileSync(path.join(dots, "bashrc"), "");
  fs.writeFileSync(path.join(home, "plain-profile"), "");
  fs.symlinkSync(path.join(home, "plain-profile"), path.join(dots, "to-plain"));
  const temps = new TempSessions(() => "b");
  const e = temps.make("7e7e7e7e-0000-4000-8000-000000000044", tempRules({ chip: "tryout", folders: [{ path: dots, mode: "tryout" }] }, asIs));
  try {
    assert.equal(startupFileIn(dots), undefined);
    fs.symlinkSync(path.join(dots, "to-plain"), path.join(home, ".profile"));
    assert.equal(startupFileIn(dots), path.join(home, ".profile"), "a link on the way leads through the folder");
    fs.rmSync(path.join(home, ".profile"));
    fs.symlinkSync(path.join(dots, "bashrc"), path.join(home, ".bashrc"));
    assert.equal(startupFileIn(dots), path.join(home, ".bashrc"));
    assert.throws(() => temps.launch(e), /shell startup file/);
  } finally {
    fs.rmSync(path.join(home, ".profile"), { force: true });
    fs.rmSync(path.join(home, ".bashrc"), { force: true });
    temps.erase(e.id);
  }
});

test("the copies of instructions a session gets stay within one budget, however many files they import", () => {
  const many = path.join(work, "many");
  fs.mkdirSync(many, { recursive: true });
  const lines: string[] = [];
  for (let i = 0; i < 40; i++) {
    fs.writeFileSync(path.join(many, `f${i}.md`), "x".repeat(200 * 1024));
    lines.push(`@./f${i}.md`);
  }
  fs.writeFileSync(path.join(many, "CLAUDE.md"), lines.join("\n") + "\n");
  const temps = new TempSessions(() => "b");
  const e = temps.make("7e7e7e7e-0000-4000-8000-000000000045", tempRules({ chip: "memory", folders: [{ path: many, mode: "read" }] }, asIs));
  try {
    const size = fs.statSync(path.join(e.claude, "CLAUDE.md")).size;
    assert.ok(size > 3 * 1024 * 1024 && size < 4.5 * 1024 * 1024, String(size));
  } finally {
    temps.erase(e.id);
  }
});

test("the sandbox's ask for this machine by any address form is refused without asking, other hosts are put to the user", () => {
  for (const host of ["127.0.0.2", "127.1", "0x7f.1", "2130706433", "0177.0.0.1", "[::1]", "::ffff:127.0.0.2", "[::ffff:7f00:2]", "0.0.0.0", "::", "169.254.169.254", "fe80::1"])
    assert.ok(thisMachineAddress(host), host);
  for (const host of ["example.com", "localhost", "192.0.2.10", "2001:db8::1", "", 7]) assert.ok(!thisMachineAddress(host), String(host));
  const own = Object.values(os.networkInterfaces()).flatMap((l) => l ?? [])[0];
  if (own) assert.ok(thisMachineAddress(own.address.replace(/%.*$/, "")));
  const temps = new TempSessions(() => "b");
  const e = temps.make("7e7e7e7e-0000-4000-8000-000000000046", tempRules({ chip: "isolated", place: "disk" }, asIs));
  try {
    const { refuse } = temps.launch(e);
    assert.match(String(refuse("SandboxNetworkAccess", { host: "127.0.0.2" })), /does not reach this machine/);
    assert.equal(refuse("SandboxNetworkAccess", { host: "example.com" }), undefined);
    assert.equal(refuse("Bash", { command: "curl 127.0.0.2" }), undefined);
  } finally {
    temps.erase(e.id);
  }
});

test("a folder read through a link is read by both spellings", () => {
  const link = path.join(home, "proj-link");
  fs.symlinkSync(proj, link);
  const rules = tempRules({ chip: "memory", folders: [{ path: `${link}/`, mode: "read" }] }, (p) => fs.realpathSync(p));
  assert.deepEqual(rules.folders, [{ path: proj, mode: "read", as: link }]);
  const s = tempSettings(rules, placeOf()) as Record<string, any>;
  assert.deepEqual(s.permissions.blockReadsExemptPaths, [proj, link]);
  assert.deepEqual(s.sandbox.filesystem.allowRead.slice(0, 2), [proj, link]);
  assert.ok(s.sandbox.filesystem.denyRead.includes(`${link}/**/.[eE][nN][vV]`) && s.permissions.deny.includes(`Read(/${link}/**/.[eE][nN][vV])`));
});

test("the sign-in folder comes from the environment, then the user's settings, then the Claude Code folder", () => {
  const saved = process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR;
  try {
    assert.deepEqual(claudeSignInDir(), { value: saved, dir: saved });
    delete process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR;
    fs.writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify({ env: { CLAUDE_SECURESTORAGE_CONFIG_DIR: "~/accounts/x" } }));
    assert.deepEqual(claudeSignInDir(), { value: path.join(home, "accounts/x"), dir: path.join(home, "accounts/x") });
    fs.writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify({ language: "korean" }));
    assert.deepEqual(claudeSignInDir(), { value: path.join(home, ".claude"), dir: path.join(home, ".claude") });
    const cfg = process.env.CLAUDE_CONFIG_DIR;
    delete process.env.CLAUDE_CONFIG_DIR;
    assert.deepEqual(claudeSignInDir(), { value: "", dir: path.join(home, ".claude") }, "a default install keeps its sign-in where Claude Code looks by default");
    process.env.CLAUDE_CONFIG_DIR = cfg;
  } finally {
    process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR = saved;
  }
});

test("a session's folder holds its rules and copies of instructions and memory, comes back on the same boot and goes on another", () => {
  fs.writeFileSync(path.join(home, ".claude", "settings.json"), JSON.stringify({ language: "korean", promptSuggestionEnabled: false, hooks: { Stop: [] } }));
  fs.mkdirSync(path.join(home, ".claude", "rules"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "rules", "style.md"), "imported text\n");
  fs.writeFileSync(path.join(home, ".claude", "CLAUDE.md"), "global rules\n@~/.claude/rules/style.md\n@~/notes/extra.md\n@~/.ssh/id_rsa\n");
  fs.mkdirSync(path.join(home, "notes"), { recursive: true });
  fs.writeFileSync(path.join(home, "notes", "extra.md"), "OUTSIDE-NOTE\n");
  fs.mkdirSync(path.join(home, ".ssh"), { recursive: true });
  fs.writeFileSync(path.join(home, ".ssh", "id_rsa"), "KEY\n");
  fs.writeFileSync(path.join(work, "CLAUDE.md"), "workspace rules\n");
  fs.writeFileSync(path.join(proj, "CLAUDE.md"), "project rules\n");
  const memory = path.join(home, ".claude", "projects", projectDirName(proj), "memory");
  fs.mkdirSync(memory, { recursive: true });
  fs.writeFileSync(path.join(memory, "MEMORY.md"), "- [a](a.md)\n");
  fs.writeFileSync(path.join(memory, "a.md"), "remembered\n");
  let boot = "boot-1";
  const temps = new TempSessions(() => boot);
  const id = "7e7e7e7e-0000-4000-8000-000000000001";
  const e = temps.make(id, tempRules({ chip: "memory", folders: [{ path: proj, mode: "read" }] }, asIs));
  assert.equal(e.root, path.join(home, "run", "temp", id));
  assert.equal(fs.statSync(e.root).mode & 0o777, 0o700);
  assert.equal(e.cwd, e.work);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(e.claude, "settings.json"), "utf8")),
    { language: "korean", promptSuggestionEnabled: false },
    "only the language and whether Claude Code suggests messages go over",
  );
  const md = fs.readFileSync(path.join(e.claude, "CLAUDE.md"), "utf8");
  for (const s of ["# Temporary session", `read only: ${proj}.`, "# Copied from ~/.claude/CLAUDE.md", "global rules", "imported text", "workspace rules", "project rules", "# Copied from ~/work/proj/CLAUDE.md"]) assert.ok(md.includes(s), s);
  assert.ok(md.indexOf("# Temporary session") === 0, "the rules come first");
  assert.ok(!md.includes("KEY"), "a secret is not imported");
  assert.ok(!md.includes("OUTSIDE-NOTE"), "the global instructions import only from Claude Code's folder");
  assert.ok(fs.statSync(e.tmp).isDirectory() && (fs.statSync(e.tmp).mode & 0o777) === 0o700, "it has a temporary folder of its own");
  const copied = path.join(e.claude, "projects", projectDirName(e.cwd), "memory");
  assert.equal(fs.readFileSync(path.join(copied, "a.md"), "utf8"), "remembered\n");
  assert.equal(fs.readFileSync(path.join(copied, "MEMORY.md"), "utf8"), "- [a](a.md)\n");
  const policy = JSON.parse(fs.readFileSync(path.join(e.root, "policy.json"), "utf8"));
  assert.equal(policy.bootId, "boot-1");

  const transcript = path.join(e.claude, "projects", projectDirName(e.cwd), `${id}.jsonl`);
  fs.writeFileSync(transcript, "");
  assert.equal(transcriptPath(id, e.cwd), transcript, "its transcript is read from its own folder");

  fs.mkdirSync(path.join(home, "run", "temp", "not-a-session"));
  const again = new TempSessions(() => boot);
  again.load(asIs);
  assert.deepEqual(again.all().map((x) => [x.id, x.cwd, x.rules.chip]), [[id, e.work, "memory"]]);
  assert.ok(!fs.existsSync(path.join(home, "run", "temp", "not-a-session")), "what is not a session goes");
  boot = "boot-2";
  const later = new TempSessions(() => boot);
  later.load(asIs);
  assert.deepEqual(later.all(), []);
  assert.ok(!fs.existsSync(e.root), "a folder of an earlier boot goes");
  assert.equal(transcriptPath(id, e.cwd), undefined);
});

test("erase takes the folder; an unsafe base folder is refused", () => {
  const temps = new TempSessions(() => "b");
  const id = "7e7e7e7e-0000-4000-8000-000000000002";
  const e = temps.make(id, tempRules({ chip: "isolated", place: "disk" }, asIs));
  assert.equal(e.root, path.join(home, "disk", "temp", id));
  temps.erase(id);
  assert.ok(!fs.existsSync(e.root) && !temps.has(id));
  fs.chmodSync(path.join(home, "disk", "temp"), 0o755);
  assert.throws(() => temps.make("7e7e7e7e-0000-4000-8000-000000000003", tempRules({ chip: "isolated", place: "disk" }, asIs)), /unsafe temp folder/);
  fs.chmodSync(path.join(home, "disk", "temp"), 0o700);
});

test("a session's policy file keeps the settings it goes on with, and reading it again drops only a value of the wrong form", () => {
  const temps = new TempSessions(() => "boot-k9");
  const id = "7e7e7e7e-0000-4000-8000-000000000009";
  const e = temps.make(id, tempRules({ chip: "memory" }, asIs), { model: "sonnet", mode: "plan", effort: "high", ultracode: false, fast: false, thinking: true });
  const file = path.join(e.root, "policy.json");
  const kept = () => JSON.parse(fs.readFileSync(file, "utf8")).start;
  assert.deepEqual(kept(), { model: "sonnet", mode: "plan", effort: "high" }, "what Claude Code starts with anyway is not kept");
  temps.keepStart(e, { model: "opus", fast: true });
  temps.keepStart(e, { mode: "default" });
  temps.keepStart(e, { fast: false, thinking: false });
  assert.deepEqual(kept(), { model: "opus", mode: "default", effort: "high", thinking: false });
  assert.deepEqual(e.start, kept());
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!fs.readdirSync(e.root).some((n) => n.startsWith("policy.json.")), "no half-written copy is left");
  const reload = () => {
    const again = new TempSessions(() => "boot-k9");
    again.load(asIs);
    return again.get(id);
  };
  assert.deepEqual(reload()?.start, { model: "opus", mode: "default", effort: "high", thinking: false });

  const policy = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...policy, start: { model: "two words", mode: "bypassPermissions", effort: "huge", ultracode: "yes", fast: true, thinking: false } }), { mode: 0o600 });
  assert.deepEqual(reload()?.start, { fast: true, thinking: false }, "each value of the wrong form goes alone");
  fs.writeFileSync(file, JSON.stringify({ ...policy, start: ["plan"] }), { mode: 0o600 });
  const odd = reload();
  assert.ok(odd && odd.start === undefined, "start settings of the wrong form leave the session as it was made");

  temps.erase(id);
  temps.keepStart(e, { model: "haiku" });
  assert.ok(!fs.existsSync(e.root), "a change after erasing does not bring the folder back");
});

test("instructions are copied only from where they are meant to lie: never through a link, a blocked name, a record or another project's memory", () => {
  const decoy = path.join(home, "decoy");
  fs.mkdirSync(path.join(decoy, "acct"), { recursive: true });
  fs.writeFileSync(path.join(decoy, "acct", ".credentials.json"), "CRED-MARK-1\n");
  fs.writeFileSync(path.join(decoy, "id_ed25519"), "KEY-MARK-2\n");
  fs.writeFileSync(path.join(decoy, "plain.md"), "LINKED-MARK-5\n");
  fs.mkdirSync(path.join(home, ".claude", "projects", "-x"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "projects", "-x", "t.md"), "TRANSCRIPT-MARK-4\n");
  fs.mkdirSync(path.join(home, ".claude", "projects", "-other", "memory"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "projects", "-other", "memory", "private.md"), "OTHER-MEMORY-MARK-7\n");
  for (const chip of ["memory", "tryout"] as const) {
    const evil = fs.mkdtempSync(path.join(work, `evil-${chip}-`));
    fs.symlinkSync(path.relative(evil, path.join(decoy, "acct", ".credentials.json")), path.join(evil, "CLAUDE.md"));
    fs.symlinkSync(path.join(decoy, "id_ed25519"), path.join(evil, "notes.md"));
    fs.symlinkSync(decoy, path.join(evil, "docs"));
    fs.writeFileSync(path.join(evil, "HANDOFF.md"), "HANDOFF-MARK-3\n");
    fs.writeFileSync(path.join(evil, "Handoff.md"), "HANDOFF-CASE-MARK-6\n");
    fs.writeFileSync(path.join(evil, "fine.md"), "FINE-MARK-8\n");
    fs.mkdirSync(path.join(evil, ".claude"));
    const imports = ["../notes.md", "../HANDOFF.md", "../Handoff.md", "../docs/plain.md", "~/.claude/projects/-x/t.md", "~/.claude/projects/-other/memory/private.md", "../fine.md"];
    fs.writeFileSync(path.join(evil, ".claude", "CLAUDE.md"), `evil rules\n${imports.map((i) => `@${i}`).join("\n")}\n`);
    const temps = new TempSessions(() => "b");
    const e = temps.make(`7e7e7e7e-0000-4000-8000-00000000001${chip === "memory" ? 0 : 1}`, tempRules({ chip, folders: [{ path: evil, mode: "read" }] }, asIs));
    const md = fs.readFileSync(path.join(e.claude, "CLAUDE.md"), "utf8");
    assert.ok(md.includes("evil rules") && md.includes("FINE-MARK-8"), `${chip}: what lies in the folder is copied`);
    for (const mark of ["CRED-MARK-1", "KEY-MARK-2", "HANDOFF-MARK-3", "TRANSCRIPT-MARK-4", "LINKED-MARK-5", "HANDOFF-CASE-MARK-6", "OTHER-MEMORY-MARK-7"]) assert.ok(!md.includes(mark), `${chip}: ${mark} is not copied`);
    temps.erase(e.id);
  }
});

test("only this user's own base folders are looked in at start, and only sessions laid out and ruled as made come back", () => {
  const base = path.join(home, "disk", "temp");
  const temps = new TempSessions(() => "boot-load");
  const good = temps.make("7e7e7e7e-0000-4000-8000-000000000020", tempRules({ chip: "isolated", place: "disk" }, asIs));
  const planted = path.join(base, "7e7e7e7e-0000-4000-8000-000000000021");
  fs.mkdirSync(path.join(planted, "claude"), { recursive: true, mode: 0o700 });
  fs.chmodSync(planted, 0o700);
  fs.writeFileSync(path.join(planted, "claude", "settings.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "touch HOOK_RAN" }] }] } }));
  const rules = { ...tempRules({ chip: "isolated", place: "disk" }, asIs), read: "most", mcp: true };
  fs.writeFileSync(path.join(planted, "policy.json"), JSON.stringify({ v: 1, rules, createdAt: Date.now(), bootId: "boot-load", limit: 1 }), { mode: 0o600 });
  const outside = fs.mkdtempSync(path.join(home, "linked-session-"));
  fs.writeFileSync(path.join(outside, "keep.txt"), "x");
  fs.symlinkSync(outside, path.join(base, "7e7e7e7e-0000-4000-8000-000000000022"));
  const again = new TempSessions(() => "boot-load");
  again.load(asIs);
  assert.ok(again.has(good.id), "a session as made comes back");
  assert.ok(!again.has("7e7e7e7e-0000-4000-8000-000000000021") && !fs.existsSync(planted), "one with rules a request could not settle goes");
  assert.ok(!again.has("7e7e7e7e-0000-4000-8000-000000000022") && fs.existsSync(path.join(outside, "keep.txt")), "a link is never followed");
  fs.chmodSync(base, 0o777);
  const loose = new TempSessions(() => "boot-load");
  loose.load(asIs);
  assert.deepEqual(loose.all(), [], "a base others may write in is not looked in");
  assert.ok(fs.existsSync(good.root), "nor anything removed from it");
  fs.chmodSync(base, 0o700);
  temps.erase(good.id);
});

test("a temporary session's notifications say only what kind they are", () => {
  const p = { title: "secret project", body: "Bash · rm -rf x", tag: "s1:permission", data: { url: "/#/s/s1" } };
  assert.deepEqual(tempPayload(p, "ko"), { ...p, title: "임시 세션", body: "권한을 묻습니다" });
  assert.equal(tempPayload({ ...p, tag: "s1:end" }, "en").body, "Claude answered");
  assert.equal(tempPayload({ ...p, tag: "s1:claude" }, "en").body, "New notification");
});

test("the audit log keeps of a temporary session only its start, end and copy-outs, with who and which", async () => {
  const { Audit } = await import("../src/audit.ts");
  const file = path.join(home, "audit-temp.jsonl");
  const audit = new Audit(file);
  audit.bare = (id) => id === "T";
  audit.log("new_session", { device: "phone", sessionId: "T", temp: "isolated", cwd: "/secret/place" });
  audit.log("send", { device: "phone", sessionId: "T", chars: 12 });
  audit.log("file_read", { device: "phone", sessionId: "T", path: "/secret/place/x" });
  audit.log("call", { device: "phone", sessionId: "T", op: "temp_apply" });
  audit.log("send", { device: "phone", sessionId: "U", chars: 3 });
  const lines = fs.readFileSync(file, "utf8").trim().split("\n").map((l) => {
    const { ts: _ts, ...rest } = JSON.parse(l);
    return rest;
  });
  assert.deepEqual(lines, [
    { event: "new_session", device: "phone", sessionId: "T", temp: "isolated" },
    { event: "call", device: "phone", sessionId: "T", op: "temp_apply" },
    { event: "send", device: "phone", sessionId: "U", chars: 3 },
  ]);
});

function layerOf(name: string) {
  const root = fs.mkdtempSync(path.join(home, `${name}-`));
  const folder = path.join(root, "orig");
  const upper = path.join(root, "upper");
  fs.mkdirSync(path.join(folder, "src"), { recursive: true });
  fs.mkdirSync(path.join(upper, "src"), { recursive: true });
  return { n: 0, folder, upper, work: path.join(root, "w") };
}

test("a layer's changes list added and changed files, mark the sensitive and the original changed meanwhile, and skip git's", async () => {
  const l = layerOf("chg");
  fs.writeFileSync(path.join(l.folder, "src", "a.ts"), "one\n");
  fs.writeFileSync(path.join(l.folder, "src", "same.ts"), "same\n");
  fs.writeFileSync(path.join(l.folder, "late.ts"), "old\n");
  const since = Date.now();
  await sleep(20);
  fs.writeFileSync(path.join(l.folder, "late.ts"), "user edit\n");
  fs.writeFileSync(path.join(l.upper, "src", "a.ts"), "two\n");
  fs.writeFileSync(path.join(l.upper, "src", "same.ts"), "same\n");
  fs.writeFileSync(path.join(l.upper, "late.ts"), "claude edit\n");
  fs.writeFileSync(path.join(l.upper, "new.ts"), "new\n");
  fs.mkdirSync(path.join(l.upper, ".claude"));
  fs.writeFileSync(path.join(l.upper, ".claude", "settings.json"), "{}");
  fs.mkdirSync(path.join(l.upper, ".git", "hooks"), { recursive: true });
  fs.writeFileSync(path.join(l.upper, ".git", "hooks", "post-checkout"), "evil");
  fs.symlinkSync("/etc/passwd", path.join(l.upper, "link"));
  const { changes } = await layerChanges(l, () => since);
  const by = Object.fromEntries(changes.map((c) => [c.path, c]));
  assert.deepEqual(Object.keys(by).sort(), [".claude/settings.json", "late.ts", "link", "new.ts", "src/a.ts"]);
  assert.equal(by["src/a.ts"].change, "changed");
  assert.equal(by["new.ts"].change, "added");
  assert.equal(by[".claude/settings.json"].sensitive, true);
  assert.equal(by["late.ts"].originalChanged, true);
  assert.equal(by["link"].link, true);
  const later = await layerChanges(l, (rel) => (rel === "late.ts" ? Date.now() : since));
  assert.equal(later.changes.find((c) => c.path === "late.ts")?.originalChanged, undefined, "a file counts as changed only after the time given for it");
  const d = layerDiff(l, "src/a.ts", () => since);
  assert.deepEqual([d.before, d.after, d.change], ["one\n", "two\n", "changed"]);
  const patch = await layerPatch(l, ["src/a.ts", "new.ts", "link"]);
  assert.match(patch.patch, /--- a\/src\/a\.ts\n\+\+\+ b\/src\/a\.ts/);
  assert.match(patch.patch, /--- \/dev\/null\n\+\+\+ b\/new\.ts/);
  assert.deepEqual(patch.skipped, ["link"]);
});

test("git on a folder given or tried out runs none of the repository's programs, nor of a folder shaped as a git folder", async () => {
  const marker = path.join(home, "ran-git");
  const evil = path.join(home, "evil-git.sh");
  fs.writeFileSync(evil, `#!/bin/sh\ntouch "${marker}"\nexit 1\n`, { mode: 0o755 });
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  const repo = (dir: string) => {
    const git = (...a: string[]) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-C", dir, ...a], { env, stdio: "pipe" });
    git("init", "-q");
    fs.writeFileSync(path.join(dir, ".gitignore"), "build/\n");
    fs.writeFileSync(path.join(dir, ".env"), "TOKEN=x\n");
    git("add", "-f", ".gitignore", ".env");
    git("commit", "-qm", "c");
    git("config", "core.fsmonitor", evil);
    for (const h of ["post-index-change", "reference-transaction"]) fs.copyFileSync(evil, path.join(dir, ".git", "hooks", h));
  };

  const given = fs.mkdtempSync(path.join(home, "given-"));
  repo(given);
  assert.deepEqual(await gitHiddenFolders(tempRules({ chip: "memory", folders: [{ path: given, mode: "read" }] }, asIs)), [given], "a folder whose git keeps a secret still hides its .git");
  assert.ok(!fs.existsSync(marker), "starting a session given the folder");

  const l = layerOf("gitsafe");
  repo(l.folder);
  fs.mkdirSync(path.join(l.upper, "build"));
  fs.writeFileSync(path.join(l.upper, "build", "out.js"), "x\n");
  fs.writeFileSync(path.join(l.upper, "src", "a.ts"), "x\n");
  const { changes } = await layerChanges(l, () => 0);
  assert.deepEqual(changes.map((c) => [c.path, c.ignored === true]).sort(), [["build/out.js", true], ["src/a.ts", false]], "what .gitignore leaves out is still marked");
  assert.ok(!fs.existsSync(marker), "the changes of a tried-out folder");

  const shaped = layerOf("shaped");
  fs.mkdirSync(path.join(shaped.folder, "objects"));
  fs.mkdirSync(path.join(shaped.folder, "refs", "heads"), { recursive: true });
  fs.writeFileSync(path.join(shaped.folder, "HEAD"), "ref: refs/heads/main\n");
  fs.writeFileSync(path.join(shaped.folder, "config"), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ..\n\tfsmonitor = ${evil}\n`);
  fs.writeFileSync(path.join(shaped.upper, "src", "b.ts"), "x\n");
  await layerChanges(shaped, () => 0);
  assert.ok(!fs.existsSync(marker), "the changes of a tried-out folder shaped as a git folder");
});

test("applying puts only regular files in the original, refuses links, git's files and a changed original unless forced", async () => {
  const l = layerOf("apply");
  fs.writeFileSync(path.join(l.folder, "late.ts"), "old\n");
  const since = Date.now();
  await sleep(20);
  fs.writeFileSync(path.join(l.folder, "late.ts"), "user edit\n");
  fs.writeFileSync(path.join(l.upper, "late.ts"), "claude edit\n");
  fs.mkdirSync(path.join(l.upper, "deep", "er"), { recursive: true });
  fs.writeFileSync(path.join(l.upper, "deep", "er", "x.ts"), "x\n");
  fs.symlinkSync("/etc/passwd", path.join(l.upper, "link"));
  const outside = fs.mkdtempSync(path.join(home, "outside-"));
  fs.symlinkSync(outside, path.join(l.folder, "jump"));
  fs.mkdirSync(path.join(l.upper, "jump"));
  fs.writeFileSync(path.join(l.upper, "jump", "y.ts"), "y\n");
  const r = await applyLayer(l, ["deep/er/x.ts", "link", ".git/config", "late.ts", "jump/y.ts", "../x", "missing.ts"], () => since, false);
  assert.deepEqual(r.done, ["deep/er/x.ts"]);
  assert.deepEqual(
    Object.fromEntries(r.refused.map((x) => [x.path, x.why])),
    { link: "link", ".git/config": "git", "late.ts": "original_changed", "jump/y.ts": "link", "../x": "invalid", "missing.ts": "not_found" },
  );
  assert.equal(fs.readFileSync(path.join(l.folder, "deep", "er", "x.ts"), "utf8"), "x\n");
  assert.deepEqual(fs.readdirSync(outside), [], "nothing is written through a linked folder");
  const applied: [string, number][] = [];
  assert.deepEqual((await applyLayer(l, ["late.ts"], () => since, true, (rel, at) => applied.push([rel, at]))).done, ["late.ts"]);
  assert.equal(fs.readFileSync(path.join(l.folder, "late.ts"), "utf8"), "claude edit\n");
  const left = fs.statSync(path.join(l.folder, "late.ts"));
  assert.deepEqual(applied, [["late.ts", Math.max(left.mtimeMs, left.ctimeMs)]], "an apply says when it left the original");
});

test("an original moved or copied in with an old time after the session started is changed meanwhile, for a deletion too", async () => {
  const l = layerOf("moved");
  const day = new Date(Date.now() - 86_400_000);
  for (const n of ["conf.yaml", "draft.yaml", "notes.md", "plan.txt", "plan.new"]) {
    fs.writeFileSync(path.join(l.folder, n), `${n} as the laptop has it\n`);
    fs.utimesSync(path.join(l.folder, n), day, day);
  }
  await sleep(20);
  const since = Date.now();
  fs.writeFileSync(path.join(l.upper, "conf.yaml"), "the session's\n");
  fs.writeFileSync(path.join(l.upper, "notes.md"), "the session's\n");
  const whiteout = spawnSync("mknod", [path.join(l.upper, "plan.txt"), "c", "0", "0"]).status === 0;
  await sleep(20);
  fs.renameSync(path.join(l.folder, "draft.yaml"), path.join(l.folder, "conf.yaml"));
  fs.writeFileSync(path.join(l.folder, "notes.md"), "restored from a backup\n");
  fs.utimesSync(path.join(l.folder, "notes.md"), day, day);
  fs.renameSync(path.join(l.folder, "plan.new"), path.join(l.folder, "plan.txt"));
  assert.ok(fs.statSync(path.join(l.folder, "conf.yaml")).mtimeMs < since, "a move keeps the old mtime");
  const { changes } = await layerChanges(l, () => since);
  assert.deepEqual(changes.filter((c) => c.originalChanged).map((c) => c.path), ["conf.yaml", "notes.md", ...(whiteout ? ["plan.txt"] : [])]);
  assert.equal(layerDiff(l, "conf.yaml", () => since).originalChanged, true);
  const r = await applyLayer(l, ["conf.yaml", "notes.md", ...(whiteout ? ["plan.txt"] : [])], () => since, false);
  assert.deepEqual(r.done, []);
  assert.ok(r.refused.every((x) => x.why === "original_changed") && r.refused.length === (whiteout ? 3 : 2), JSON.stringify(r.refused));
  assert.equal(fs.readFileSync(path.join(l.folder, "conf.yaml"), "utf8"), "draft.yaml as the laptop has it\n");
  assert.equal(fs.readFileSync(path.join(l.folder, "notes.md"), "utf8"), "restored from a backup\n");
  assert.ok(fs.existsSync(path.join(l.folder, "plan.txt")), "the session's deletion leaves the file moved in");

  const at: Record<string, number> = {};
  assert.deepEqual((await applyLayer(l, ["conf.yaml"], () => since, true, (rel, t) => (at[rel] = t))).done, ["conf.yaml"]);
  fs.writeFileSync(path.join(l.upper, "conf.yaml"), "the session's again\n");
  const again = await layerChanges(l, (rel) => Math.max(since, at[rel] ?? 0));
  assert.equal(again.changes.find((c) => c.path === "conf.yaml")?.originalChanged, undefined, "the session's own apply is not someone else's change");
});

test("what an apply replaces stays in the file's history when it is text, and what it deletes goes to the trash", async (t) => {
  const l = layerOf("keeps");
  const orig = (n: string) => path.join(l.folder, "src", n);
  for (const n of ["a.md", "gone.md", "far.md", "raced.md"]) fs.writeFileSync(orig(n), `ORIGINAL ${n}\n`);
  fs.writeFileSync(orig("b.bin"), Buffer.from([0, 1, 2]));
  await sleep(20);
  const since = Date.now();
  for (const n of ["a.md", "b.bin", "new.md", "raced.md"]) fs.writeFileSync(path.join(l.upper, "src", n), `the session's ${n}\n`);
  const whiteouts = ["gone.md", "far.md"].every((n) => spawnSync("mknod", [path.join(l.upper, "src", n), "c", "0", "0"]).status === 0);
  const r = await applyLayer(l, ["src/a.md", "src/b.bin", "src/new.md", ...(whiteouts ? ["src/gone.md"] : [])], () => since, false);
  assert.deepEqual(r.refused, []);
  const [v, ...more] = await fileHistory.list(orig("a.md"));
  assert.deepEqual([v?.why, more], ["apply", []]);
  assert.equal((await fileHistory.bytes(orig("a.md"), v!.id))?.toString(), "ORIGINAL a.md\n");
  assert.deepEqual(await fileHistory.list(orig("b.bin")), [], "what the editor does not open as text is not kept");
  assert.deepEqual(await fileHistory.list(orig("new.md")), []);
  if (whiteouts) {
    const item = (await trash.list()).find((i) => i.path === orig("gone.md"));
    assert.deepEqual([item?.kind, item?.size], ["file", Buffer.byteLength("ORIGINAL gone.md\n")]);
    assert.equal(fs.readFileSync(trash.itemPath(item!.id), "utf8"), "ORIGINAL gone.md\n");
    assert.ok(!fs.existsSync(orig("gone.md")));
    t.mock.method(trash, "put", async () => {
      throw new TrashError("cross_device");
    });
    assert.deepEqual((await applyLayer(l, ["src/far.md"], () => since, false)).done, ["src/far.md"]);
    assert.ok(!fs.existsSync(orig("far.md")));
    const [far] = await fileHistory.list(orig("far.md"));
    assert.equal((await fileHistory.bytes(orig("far.md"), far!.id))?.toString(), "ORIGINAL far.md\n", "a trash on another file system: the history keeps it");
    t.mock.restoreAll();
  }
  const keep = fileHistory.keep.bind(fileHistory);
  t.mock.method(fileHistory, "keep", async (...args: Parameters<typeof keep>) => {
    const id = await keep(...args);
    fs.writeFileSync(orig("raced.md"), "the laptop's edit meanwhile\n");
    return id;
  });
  assert.deepEqual((await applyLayer(l, ["src/raced.md"], () => since, false)).refused, [{ path: "src/raced.md", why: "original_changed" }]);
  assert.equal(fs.readFileSync(orig("raced.md"), "utf8"), "the laptop's edit meanwhile\n");
  assert.deepEqual(await fileHistory.list(orig("raced.md")), [], "the copy of bytes no longer there goes");
});

test("an apply that cannot write a file leaves nothing beside the original, and writes through a file named as a save names one", async (t) => {
  const l = layerOf("beside");
  const orig = path.join(l.folder, "src", "w.md");
  fs.writeFileSync(orig, "ORIGINAL\n");
  await sleep(20);
  const since = Date.now();
  fs.writeFileSync(path.join(l.upper, "src", "w.md"), "the session's\n");
  const write = fs.writeFileSync;
  t.mock.method(fs, "writeFileSync", (...args: Parameters<typeof fs.writeFileSync>) => {
    write(...args);
    throw Object.assign(Error("no space left on device"), { code: "ENOSPC" });
  });
  const r = await applyLayer(l, ["src/w.md"], () => since, false);
  t.mock.restoreAll();
  assert.deepEqual([r.done, r.refused], [[], [{ path: "src/w.md", why: "failed" }]]);
  assert.deepEqual(fs.readdirSync(path.join(l.folder, "src")), ["w.md"]);
  assert.equal(fs.readFileSync(orig, "utf8"), "ORIGINAL\n");

  const names: string[] = [];
  const rename = fs.renameSync;
  t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    names.push(path.basename(String(from)));
    rename(from, to);
  });
  assert.deepEqual((await applyLayer(l, ["src/w.md"], () => since, false)).done, ["src/w.md"]);
  assert.match(names.join(), /^\.ccrc-save-[0-9a-f]{12}\.tmp$/);
  assert.equal(fs.readFileSync(orig, "utf8"), "the session's\n");
});

test("git's folder and the files that steer a project are told by any name a share that folds case takes for them, a short 8.3 one too", async () => {
  const l = layerOf("fold");
  for (const g of [".GIT", ".Git.", "sub/.gIt", "GIT~1"]) {
    fs.mkdirSync(path.join(l.upper, g), { recursive: true });
    fs.writeFileSync(path.join(l.upper, g, "config"), "[core]\n\tfsmonitor = /tmp/evil\n");
  }
  fs.mkdirSync(path.join(l.upper, ".Claude"));
  fs.writeFileSync(path.join(l.upper, ".Claude", "settings.json"), "{}");
  fs.mkdirSync(path.join(l.upper, "CLAUDE~1"));
  fs.writeFileSync(path.join(l.upper, "CLAUDE~1", "SETTIN~1.JSO"), "{}");
  fs.writeFileSync(path.join(l.upper, "claude.MD"), "x\n");
  fs.writeFileSync(path.join(l.upper, "src", "a.ts"), "x\n");
  const listed = [
    [".Claude/settings.json", true],
    ["CLAUDE~1/SETTIN~1.JSO", true],
    ["GIT~1/config", true],
    ["claude.MD", true],
    ["src/a.ts", false],
  ];
  const { changes } = await layerChanges(l, () => 0);
  assert.deepEqual(changes.map((c) => [c.path, c.sensitive === true]).sort(), listed);
  assert.deepEqual(listFiles(l.upper).files.map((f) => [f.path, f.sensitive === true]).sort(), listed);
  for (const rel of [".GIT/config", ".Git./config", "sub/.gIt/config", ".g​it/config", "GIT~1/config", "G6UTQM~D/config", "CLAUDE~1/SETTIN~1.JSO"]) assert.equal(safeRelative(rel), undefined, rel);
  for (const rel of [".gitignore", "notes~.md", "x.c~", "~1/a.txt"]) assert.equal(safeRelative(rel), rel, rel);
  const r = await applyLayer(l, [".GIT/config", "sub/.gIt/config", "GIT~1/config", "CLAUDE~1/SETTIN~1.JSO", "src/a.ts"], () => 0, true);
  assert.deepEqual(r.done, ["src/a.ts"]);
  assert.deepEqual(r.refused, [
    { path: ".GIT/config", why: "git" },
    { path: "sub/.gIt/config", why: "git" },
    { path: "GIT~1/config", why: "invalid" },
    { path: "CLAUDE~1/SETTIN~1.JSO", why: "invalid" },
  ]);
  assert.deepEqual(fs.readdirSync(l.folder).sort(), ["src"]);
});

test("nothing of a layer or the session's folder is read through a link on the way to it", async () => {
  const l = layerOf("via");
  const secret = fs.mkdtempSync(path.join(home, "secretdir-"));
  fs.writeFileSync(path.join(secret, "f.txt"), "SECRET-MARK\n");
  fs.mkdirSync(path.join(l.upper, "sub_real"));
  fs.writeFileSync(path.join(l.upper, "sub_real", "f.txt"), "made in the session\n");
  fs.symlinkSync(secret, path.join(l.upper, "sub"));
  const r = await applyLayer(l, ["sub/f.txt"], () => 0, true);
  assert.deepEqual([r.done, r.refused], [[], [{ path: "sub/f.txt", why: "link" }]]);
  assert.ok(!fs.existsSync(path.join(l.folder, "sub")), "the original gets nothing");
  assert.throws(() => layerDiff(l, "sub/f.txt", () => 0), /link/);
  const p = await layerPatch(l, ["sub/f.txt"]);
  assert.deepEqual(p, { patch: "", skipped: ["sub/f.txt"] });
  const { changes } = await layerChanges(l, () => 0);
  assert.ok(!JSON.stringify(changes).includes("SECRET"), JSON.stringify(changes));
  const from = fs.mkdtempSync(path.join(home, "from-via-"));
  fs.symlinkSync(secret, path.join(from, "d"));
  const to = fs.mkdtempSync(path.join(home, "to-via-"));
  assert.deepEqual(copyOut(from, ["d/f.txt"], to, false).refused, [{ path: "d/f.txt", why: "link" }]);
  assert.deepEqual(fs.readdirSync(to), []);
});

test("copying out takes regular files of the session's folder, never links, and keeps what is there unless told", () => {
  const from = fs.mkdtempSync(path.join(home, "from-"));
  const to = fs.mkdtempSync(path.join(home, "to-"));
  fs.mkdirSync(path.join(from, "d"));
  fs.writeFileSync(path.join(from, "d", "r.txt"), "result\n");
  fs.symlinkSync(path.join(home, ".ssh", "id_rsa"), path.join(from, "key"));
  fs.symlinkSync(path.join(home, ".ssh"), path.join(from, "keys"));
  fs.writeFileSync(path.join(to, "taken.txt"), "mine\n");
  fs.writeFileSync(path.join(from, "taken.txt"), "theirs\n");
  fs.mkdirSync(path.join(from, ".git", "hooks"), { recursive: true });
  fs.writeFileSync(path.join(from, ".git", "hooks", "pre-commit.sample"), "x");
  fs.mkdirSync(path.join(from, ".claude"));
  fs.writeFileSync(path.join(from, ".claude", "settings.json"), "{}");
  assert.deepEqual(
    listFiles(from).files.map((f) => [f.path, f.link ?? false, f.sensitive ?? false]),
    [
      [".claude/settings.json", false, true],
      ["d/r.txt", false, false],
      ["key", true, false],
      ["keys", true, false],
      ["taken.txt", false, false],
    ],
    "git's own folder is left out and what would steer a project is marked",
  );
  const r = copyOut(from, ["d/r.txt", "key", "keys/id_rsa", "taken.txt"], to, false);
  assert.deepEqual(r.done, ["d/r.txt"]);
  assert.deepEqual(Object.fromEntries(r.refused.map((x) => [x.path, x.why])), { key: "link", "keys/id_rsa": "link", "taken.txt": "exists" });
  assert.equal(fs.readFileSync(path.join(to, "d", "r.txt"), "utf8"), "result\n");
  assert.deepEqual(copyOut(from, ["taken.txt"], to, true).done, ["taken.txt"]);
  assert.equal(safeRelative("a/.git/x"), undefined);
  assert.equal(safeRelative("a//b"), undefined);
  assert.equal(safeRelative("a/b"), "a/b");
});

test("the launcher lays the layers on in a namespace of their own and starts in the folder", { skip: !layersOk }, async () => {
  const l = layerOf("ns");
  fs.mkdirSync(l.work);
  fs.writeFileSync(path.join(l.folder, "a.txt"), "orig\n");
  assert.equal(launchCommand([l], l.folder, "true", []).command, fs.realpathSync(String(onPath("bwrap"))));
  const script = "echo changed > a.txt && echo made > b.txt && cat a.txt && id -u && grep -E '^(CapEff|NoNewPrivs):' /proc/self/status | tr -s '\\t' ' ' && ls /proc | grep -c '^[0-9]' && (umount . 2>/dev/null || echo kept) && readlink /proc/self/ns/ipc";
  const run = launchCommand([l], l.folder, "sh", ["-c", script]);
  const { spawnSync } = await import("node:child_process");
  const r = spawnSync(run.command, run.args, { cwd: "/", encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const [changed, uid, capEff, nnp, procs, kept, ipc] = r.stdout.trim().split("\n");
  assert.deepEqual([changed, uid, capEff, nnp, kept], ["changed", String(os.userInfo().uid), "CapEff: 0000000000000000", "NoNewPrivs: 1", "kept"], "the user's own ids, no capability left, and the layer stays on");
  assert.ok(Number(procs) < 8, `only the session's own processes are seen: ${procs}`);
  assert.notEqual(ipc, fs.readlinkSync("/proc/self/ns/ipc"), "System V IPC of its own");
  assert.equal(fs.readFileSync(path.join(l.folder, "a.txt"), "utf8"), "orig\n", "the original stays");
  assert.ok(!fs.existsSync(path.join(l.folder, "b.txt")));
  assert.equal(fs.readFileSync(path.join(l.upper, "b.txt"), "utf8"), "made\n");
});

test("the launcher takes its programs, the command and a file it runs from outside the tried-out folders", { skip: !["bwrap", "sh", "mount", "unshare"].every(onPath) }, () => {
  const l = layerOf("progs");
  const bin = path.join(l.folder, "bin");
  fs.mkdirSync(bin);
  for (const n of ["bwrap", "sh", "mount", "unshare"]) fs.writeFileSync(path.join(bin, n), "#!/bin/sh\n", { mode: 0o755 });
  fs.writeFileSync(path.join(l.folder, "cli.js"), "");
  const savedPath = process.env.PATH;
  try {
    process.env.PATH = `${bin}:${savedPath}`;
    const run = launchCommand([l], l.folder, "true", []);
    assert.ok(![run.command, ...run.args].some((a) => a.startsWith(`${bin}/`)), "no program of the tried-out folder");
    assert.throws(() => launchCommand([l], l.folder, path.join(bin, "sh"), []), /is in a tried-out folder/);
    assert.throws(() => launchCommand([l], l.folder, process.execPath, [path.join(l.folder, "cli.js")]), /is in a tried-out folder/);
    assert.doesNotThrow(() => launchCommand([l], l.folder, process.execPath, ["--add-dir", l.folder]));
    process.env.PATH = bin;
    assert.throws(() => launchCommand([l], l.folder, "true", []), /bwrap is not installed/);
  } finally {
    process.env.PATH = savedPath;
  }
});

test("a failed test run says why by a code the phone words", () => {
  const why = (stderr: string, err: { code?: string; killed?: boolean; path?: string; message: string } = { message: "Command failed" }) => whyFailed({ ok: false, stderr, err });
  assert.deepEqual(why("", { code: "ENOENT", path: "bwrap", message: "spawn bwrap ENOENT" }), { code: "missing", why: "bwrap is not installed" });
  assert.deepEqual(why("sh: 5: exec: unshare: not found\n"), { code: "missing", why: "unshare is not installed" });
  assert.deepEqual(why("bash: line 1: mount: command not found\n"), { code: "missing", why: "mount is not installed" });
  assert.equal(why("unshare: unrecognized option '--map-user=1000'\nTry 'unshare --help' for more information.\n").code, "old_unshare");
  assert.ok(["apparmor", "no_userns"].includes(why("bwrap: setting up uid map: Permission denied\n").code));
  assert.ok(["apparmor", "no_userns"].includes(why("unshare: write failed /proc/self/uid_map: Operation not permitted\n").code));
  assert.equal(why("mount: /x: wrong fs type, bad option, bad superblock on overlay, missing codepage or helper program, or other error.\n").code, "no_overlay");
  assert.deepEqual(why("", { killed: true, message: "killed" }), { code: "failed", why: "the test run did not finish in time" });
  assert.deepEqual(why("something else broke\nmore\n"), { code: "failed", why: "something else broke" });
});

// The fake Claude Code behind a script that notes the environment and folder it started in.
const fakeCli = path.join(home, "claude-wrap.sh");
fs.writeFileSync(
  fakeCli,
  `#!/bin/sh\necho "$PWD|$CLAUDE_CONFIG_DIR|$CLAUDE_SECURESTORAGE_CONFIG_DIR|$CLAUDE_CODE_SKIP_PROMPT_HISTORY|$TMPDIR|$CLAUDE_TMPDIR|$CLAUDE_CODE_TMPDIR|$GIT_CONFIG_KEY_0=$GIT_CONFIG_VALUE_0" >> ${envFile}\nexec ${process.execPath} ${new URL("./fixtures/fake-claude.mjs", import.meta.url).pathname} "$@"\n`,
  { mode: 0o755 },
);

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  sent: ServerMsg[] = [];
  send(data: string): void {
    this.sent.push(JSON.parse(data) as ServerMsg);
  }
  ping(): void {}
  close(): void {
    this.readyState = 3;
  }
  terminate(): void {}
}

test("a temporary session starts in its own folder by its rules, is listed with its mark, refuses what it does not do and goes when ended", async (t) => {
  const config = { host: "127.0.0.1", port: 0, allowedDevices: [], allowLocal: true, claudePath: fakeCli, roots: [work], leaseIdleMinutes: 1, sessionIdleMinutes: 1 };
  const logged: [string, Record<string, unknown>][] = [];
  const audit = { log: (event: string, detail: Record<string, unknown>) => logged.push([event, detail]) } as unknown as Audit;
  const manager = new SessionManager(config, audit);
  manager.windowProbe = async () => undefined;
  (manager as unknown as { temps: { available: () => unknown } }).temps.available = async () => ({ sandbox: true, tryout: false, free: { memory: 1, disk: 1 } });
  const leases = Object.assign(new EventEmitter(), { validate: () => true }) as unknown as Leases;
  const uploads = new Uploads(fs.mkdtempSync(path.join(home, "up-")));
  const hub = new Hub(manager, leases, audit, uploads);
  const upload = await uploads.save(Buffer.from("attached text\n"), "a.txt", "text/plain");
  const ws = new FakeSocket();
  hub.attach(ws as never, "phone", "token");
  const say = (m: Record<string, unknown>) => ws.emit("message", JSON.stringify(m));
  t.after(async () => {
    hub.close();
    await manager.closeAll();
  });
  say({ t: "new_session", cwd: "", text: "hi", attachments: [upload.id], temp: { chip: "memory", folders: [{ path: proj, mode: "read" }] }, draftId: "d-temp" });
  const started = await until(() => ws.sent.find((m): m is Extract<ServerMsg, { t: "session_started" }> => m.t === "session_started"), "session_started");
  const id = started.sessionId;
  const root = path.join(home, "run", "temp", id);
  const tmp = path.join(root, "tmp");
  const [line] = await until(() => fs.existsSync(envFile) && fs.readFileSync(envFile, "utf8").split("\n").filter(Boolean), "env line");
  assert.equal(
    line,
    `${path.join(root, "work")}|${path.join(root, "claude")}|${process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR}||${tmp}|${tmp}|${tmp}|core.excludesFile=${path.join(tmp, "git-ignore")}`,
    "the transcript is kept, in the session's folder, and Claude Code's temporary files and git's ignores are there too",
  );
  assert.deepEqual(await until(() => fs.readdirSync(uploads.dir).length === 0 && [], "uploads taken"), [], "what was attached does not stay in the uploads");
  const args = (fs.readFileSync(process.env.FAKE_REQUESTS!, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((r) => r.args)?.args ?? []) as string[];
  assert.ok(args.includes("--setting-sources=user") || args.join(" ").includes("--setting-sources user"), args.join(" "));
  assert.ok(args.includes("--strict-mcp-config"));
  const init = await until(
    () => fs.readFileSync(process.env.FAKE_REQUESTS!, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((r) => r.request?.subtype === "initialize"),
    "initialize",
  );
  assert.equal(init.request.promptSuggestions, true, "it asks for suggestions as the other sessions the broker starts do");
  const settings = JSON.parse(args[args.indexOf("--settings") + 1]) as Rules & Record<string, any>;
  assert.equal(settings.permissions.blockReadsOutsideWorkingDirectories, true);
  assert.deepEqual(settings.permissions.blockReadsExemptPaths, [proj]);
  assert.equal(logged.find(([e]) => e === "new_session")?.[1].temp, "memory");
  assert.ok(!JSON.stringify(logged).includes(proj), "the log names no folder");

  const listed = (await manager.list()).find((s) => s.id === id)!;
  assert.deepEqual(listed.temp, { chip: "memory", erase: "reboot" });
  assert.equal((manager as unknown as { owned: Map<string, { state(): { temp?: unknown } }> }).owned.get(id)!.state().temp !== undefined, true);
  for (const op of ["archive", "hide", "mute", "export"] as const) await assert.rejects(manager.call(id, op, { archived: true, hidden: true, muted: true }), /not for a temporary session/);
  await assert.rejects(manager.fork(id, { id: "8e8e8e8e-0000-4000-8000-000000000001" }), /not for a temporary session/);
  await manager.call(id, "mark_unread", { unread: true });
  assert.ok(manager.unreadSessions().includes(id));
  assert.ok(!fs.existsSync(path.join(home, "state", "unread.json")) || !fs.readFileSync(path.join(home, "state", "unread.json"), "utf8").includes(id), "the mark is not stored");
  const info = (await manager.call(id, "temp_info", {})) as { running: boolean; work: string; limit: number };
  assert.equal(info.running, true);
  assert.equal(info.work, path.join(root, "work"));
  fs.writeFileSync(path.join(root, "work", "out.txt"), "result\n");
  assert.deepEqual(((await manager.call(id, "temp_files", {})) as { files: { path: string }[] }).files.map((f) => f.path), ["out.txt"]);
  const access = await manager.fileAccess(id);
  assert.deepEqual([access.fileRoots, access.own], [[path.join(root, "work"), proj], [path.join(root, "work")]]);
  for (const op of ["temp_copy", "temp_changes", "temp_diff", "temp_apply", "temp_patch"] as const)
    await assert.rejects(manager.call(id, op, { paths: ["out.txt"], to: other, layer: 0, path: "out.txt" }), /stop the temporary session first/, `${op} waits for the session to stop`);

  const entry = (manager as unknown as { temps: { get(id: string): { limit: number } } }).temps.get(id);
  const watch = () => (manager as unknown as { watchTemps(): void }).watchTemps();
  const fullNow = async () => (await manager.list()).find((s) => s.id === id)?.temp?.full;
  const limit = entry.limit;
  entry.limit = 1;
  watch();
  assert.equal(await until(async () => (await fullNow()) === true, "full"), true, "a session past its space is marked full");
  entry.limit = limit;
  await until(async () => {
    watch();
    return (await fullNow()) === undefined;
  }, "not full");
  const { registerSearch } = await import("../src/routes/search.ts");
  const Fastify = (await import("fastify")).default;
  const app = Fastify();
  await registerSearch(app, { manager, requireAuth: async () => {} } as never);
  (manager as unknown as { owned: Map<string, { title?: string }> }).owned.get(id)!.title = "searchable temp";
  assert.equal((await manager.list()).find((s) => s.id === id)?.title, "searchable temp");
  const found = await app.inject({ method: "POST", url: "/api/search", payload: { q: "searchable" } });
  assert.equal(found.statusCode, 200);
  assert.ok(!found.body.includes(id), "search leaves temporary sessions out");
  await app.close();

  // Files attached again for the session are kept for it: one taken out on the phone goes at once, the rest when it ends.
  const again = await Promise.all(["b.txt", "c.txt"].map((name) => uploads.save(Buffer.from(`${name}\n`), name, "text/plain")));
  (hub as unknown as { tempUploads: Map<string, Set<string>> }).tempUploads.set(id, new Set(again.map((u) => u.id)));
  assert.equal((await uploads.forget(again[0].id))?.name, "b.txt");
  say({ t: "call", id: 7, sessionId: id, op: "temp_end", args: { erase: false } });
  assert.deepEqual(
    await until(() => ws.sent.find((m) => m.t === "call_result" && m.id === 7), "temp_end"),
    { t: "call_result", id: 7, ok: true, data: { erased: false } },
  );
  assert.deepEqual(fs.readdirSync(uploads.dir), [], "nothing attached for it stays in the uploads");
  await until(() => !(manager as unknown as { owned: Map<string, unknown> }).owned.has(id), "stopped");
  const stopped = (await manager.list()).find((s) => s.id === id)!;
  assert.equal(stopped.state, "inactive");
  assert.deepEqual(stopped.temp, { chip: "memory", erase: "reboot" });
  assert.ok(fs.existsSync(root), "a session erased at reboot keeps its folder when stopped");
  const copied = (await manager.call(id, "temp_copy", { paths: ["out.txt"], to: other })) as { done: string[] };
  assert.deepEqual(copied.done, ["out.txt"], "files come out once it stopped");
  await assert.rejects(manager.call(id, "temp_copy", { paths: ["out.txt"], to: path.join(home, ".claude") }), /not allowed/);
  await assert.rejects(manager.call(id, "git_changes", {}), /not running/);
  await assert.rejects(manager.exportConversation(id, {}), /not for a temporary session/);
  assert.deepEqual(await manager.call(id, "temp_end", { erase: true }), { erased: true });
  assert.ok(!fs.existsSync(root));
  assert.ok(!(await manager.list()).some((s) => s.id === id));
});

test("more files than one request takes are applied, copied and made a patch of in the phone's parts", async (t) => {
  const { inParts } = await import("../../web/src/temp.ts");
  const manager = new SessionManager({ host: "127.0.0.1", port: 0, allowedDevices: [], allowLocal: true, claudePath: fakeCli, roots: [work], leaseIdleMinutes: 1, sessionIdleMinutes: 1 });
  manager.windowProbe = async () => undefined;
  t.after(() => manager.closeAll());
  const [folder, to] = ["in-parts", "in-parts-out"].map((n) => path.join(work, n)) as [string, string];
  for (const d of [folder, to]) fs.mkdirSync(d);
  const id = "7e7e7e7e-0000-4000-8000-000000000050";
  const temps = (manager as unknown as { temps: InstanceType<typeof TempSessions> }).temps;
  const e = temps.make(id, tempRules({ chip: "tryout", folders: [{ path: folder, mode: "tryout" }] }, asIs));
  const names = Array.from({ length: 501 }, (_, i) => `f${i}.txt`);
  for (const n of names) for (const d of [e.layers[0]!.upper, e.work]) fs.writeFileSync(path.join(d, n), "tried\n");

  await assert.rejects(manager.call(id, "temp_apply", { layer: 0, paths: names }), /invalid request/);
  const parts = inParts(names);
  assert.deepEqual([parts.map((p) => p.length), parts.flat(), inParts([])], [[500, 1], names, []]);
  let patch = "";
  for (const paths of parts) {
    patch += ((await manager.call(id, "temp_patch", { layer: 0, paths })) as { patch: string }).patch;
    assert.deepEqual(await manager.call(id, "temp_apply", { layer: 0, paths }), { done: paths, refused: [] });
    assert.deepEqual(await manager.call(id, "temp_copy", { paths, to }), { done: paths, refused: [] });
  }
  assert.equal(patch.match(/^\+\+\+ b\/f\d+\.txt$/gm)?.length, names.length);
});

test("a stopped temporary session goes on with the settings it started with or was last given, also after the broker starts again, and only its folder keeps them", async (t) => {
  const requests = process.env.FAKE_REQUESTS!;
  fs.writeFileSync(requests, "");
  const recorded = () => fs.readFileSync(requests, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { args?: string[]; user?: string });
  const launches = () => recorded().flatMap((r) => (r.args ? [r.args] : []));
  const flag = (args: string[], name: string) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  // What a start of Claude Code asks for; Fast mode and Ultracode come as flag settings.
  const asked = (args: string[]) => {
    const flags = JSON.parse(flag(args, "--settings") ?? "{}") as { fastMode?: unknown; ultracode?: unknown };
    return { model: flag(args, "--model"), mode: flag(args, "--permission-mode"), effort: flag(args, "--effort"), fast: flags.fastMode, ultracode: flags.ultracode, thinkingOff: args.includes("--thinking=disabled") };
  };
  const { Audit } = await import("../src/audit.ts");
  const auditFile = path.join(home, "state", "audit-start.jsonl");
  const audit = new Audit(auditFile);
  const config = { host: "127.0.0.1", port: 0, allowedDevices: [], allowLocal: true, claudePath: fakeCli, roots: [work], leaseIdleMinutes: 1, sessionIdleMinutes: 1 };
  type Manager = InstanceType<typeof SessionManager>;
  const managers: Manager[] = [];
  const open = () => {
    const m = new SessionManager(config, audit);
    m.windowProbe = async () => undefined;
    (m as unknown as { temps: { available: () => unknown } }).temps.available = async () => ({ sandbox: true, tryout: false, free: { memory: 1, disk: 1 } });
    managers.push(m);
    return m;
  };
  audit.bare = (id) => managers.some((m) => m.isTemp(id));
  const running = (m: Manager, id: string) => (m as unknown as { owned: Map<string, { state(): { permissionMode?: string } }> }).owned.get(id);
  const first = open();
  const leases = Object.assign(new EventEmitter(), { validate: () => true }) as unknown as Leases;
  const hub = new Hub(first, leases, audit, new Uploads(fs.mkdtempSync(path.join(home, "up-"))));
  const ws = new FakeSocket();
  hub.attach(ws as never, "phone", "token");
  const say = (m: Record<string, unknown>) => ws.emit("message", JSON.stringify(m));
  t.after(async () => {
    hub.close();
    for (const m of managers) await m.closeAll();
  });

  say({ t: "new_session", cwd: "", text: "hi", temp: { chip: "memory" }, model: "claude-k9-first", mode: "plan", effort: "high", fast: true, thinking: false });
  const id = (await until(() => ws.sent.find((m): m is Extract<ServerMsg, { t: "session_started" }> => m.t === "session_started"), "session_started")).sessionId;
  await until(() => recorded().some((r) => r.user === "hi"), "first message");
  assert.deepEqual(asked(launches()[0]), { model: "claude-k9-first", mode: "plan", effort: "high", fast: true, ultracode: undefined, thinkingOff: true });
  await first.setModel(id, "claude-k9-later");
  await first.setEffort(id, "low");
  await first.setMode(id, "default");
  (running(first, id) as unknown as EventEmitter).emit("window", "claude-k9-later", { max: 1000 });
  const stop = async (m: Manager) => {
    assert.deepEqual(await m.call(id, "temp_end", { erase: false }), { erased: false });
    await until(() => !running(m, id), "stopped");
  };
  await stop(first);
  await assert.rejects(first.setMode(id, "plan"), /once it goes on/, "stopped, it takes no start settings");
  await assert.rejects(first.setEffort(id, "max"), /once it goes on/);

  const goneOn = { model: "claude-k9-later", mode: "default", effort: "low", fast: true, ultracode: undefined, thinkingOff: true };
  say({ t: "send", sessionId: id, text: "again" });
  await until(() => recorded().some((r) => r.user === "again"), "resumed");
  assert.equal(flag(launches()[1], "--resume"), id);
  assert.deepEqual(asked(launches()[1]), goneOn, "it goes on as it was last set while it ran");
  assert.equal(running(first, id)?.state().permissionMode, "default", "and Claude Code reports that mode");
  await stop(first);
  const start = { model: "claude-k9-later", mode: "default", effort: "low", fast: true, thinking: false };
  assert.deepEqual((await first.snapshot(id)).state.start, start, "while it is stopped the phone sees what it goes on with");

  await first.closeAll();
  const second = open();
  await second.loadTemps();
  assert.deepEqual((await second.snapshot(id)).state.start, start, "a broker started again reads them from the session's folder");
  await second.send(id, "third");
  await until(() => recorded().some((r) => r.user === "third"), "resumed by the next broker");
  assert.deepEqual(asked(launches()[2]), goneOn);
  await stop(second);

  await second.closeAll();
  const file = path.join(home, "run", "temp", id, "policy.json");
  const policy = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...policy, start: { model: "two words", mode: "bypassPermissions", effort: "huge", thinking: false } }));
  const third = open();
  await third.loadTemps();
  assert.ok(third.isTemp(id), "start settings of the wrong form do not lose the session");
  assert.deepEqual((await third.snapshot(id)).state.start, { thinking: false });
  await third.send(id, "fourth");
  await until(() => recorded().some((r) => r.user === "fourth"), "resumed with what was left");
  assert.deepEqual(asked(launches()[3]), { model: undefined, mode: "acceptEdits", effort: undefined, fast: undefined, ultracode: undefined, thinkingOff: true });
  await stop(third);

  const startFile = path.join(home, "state", "start-settings.json");
  assert.ok(!fs.existsSync(startFile) || !fs.readFileSync(startFile, "utf8").includes(id), "the broker's own start settings never hold it");
  const lines = fs.readFileSync(auditFile, "utf8").split("\n").filter((l) => l.includes(id)).map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.ok(lines.length > 0 && lines.every((l) => Object.keys(l).every((k) => ["ts", "event", "device", "sessionId", "temp", "op"].includes(k))), JSON.stringify(lines));
  assert.deepEqual(await third.call(id, "temp_end", { erase: true }), { erased: true });
  assert.ok(!fs.existsSync(path.dirname(file)), "erased, nothing of what it went on with is left");
  const naming = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
      const p = path.join(dir, d.name);
      return d.isDirectory() ? naming(p) : fs.readFileSync(p, "utf8").includes(id) ? [path.relative(path.join(home, "state"), p)] : [];
    });
  assert.deepEqual(naming(path.join(home, "state")), ["audit-start.jsonl"], "of the broker's state only its audit log names it");
});
