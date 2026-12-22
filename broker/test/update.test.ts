import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { brokerVersion, readInstallInfo, writeInstallInfo } from "../src/install.ts";
import type { WorkingSession } from "../src/link/protocol.ts";
import { changelogSections, compareVersions, isNewer, latestTag, parseLsRemote, parseVersion, releaseUrl, updateSource } from "../src/releases.ts";
import { run, type Runner } from "../src/run.ts";
import { readUpdateCheck } from "../src/update-check.ts";
import { EXIT_BROKEN, EXIT_ROLLED_BACK, parseFrom, rollback, runsCurrent, update, wrapperChange, type HistoryEntry, type UpdateDeps } from "../src/update.ts";
import { tempDir } from "./helpers.ts";

// git without the user's own config, hooks or signing.
const GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// A stand-in bin/ccrc whose migrate step marks config.json with its version, or fails when FAIL_MIGRATE is set.
const fakeCcrc = (version: string) => `#!/usr/bin/env bash
set -e
if [ "$1" = migrate ]; then
  [ -z "\${FAIL_MIGRATE:-}" ] || { echo "cannot read the config" >&2; exit 1; }
  f="$CCRC_CONFIG_DIR/config.json"
  [ -f "$f" ] || exit 0
  exec "$CCRC_NODE" -e 'const fs=require("fs");const f=process.argv[1];const c=JSON.parse(fs.readFileSync(f,"utf8"));if(c.migratedTo!==process.argv[2]){c.migratedTo=process.argv[2];fs.writeFileSync(f,JSON.stringify(c));console.log("Config migrated")}' "$f" ${version}
fi
`;

const CHANGELOG = `# Changelog

## [Unreleased]

## [0.8.0-rc.1] - 2026-10-20

### Added
- Release candidate.

## [0.7.1] - 2026-10-19

### Breaking
- The wrapper link changed: reload VS Code windows.

### Fixed
- A fix.

## [0.7.0] - 2026-10-18

### Added
- First public release.
`;

interface Repo {
  work: string;
  bare: string;
}

// The key test releases are signed with unless a test says otherwise, made once.
let releaseKey: ReturnType<typeof signingKey> | undefined;
const testKey = () => (releaseKey ??= signingKey());

// A repository with the tags v0.7.0, v0.7.1 (a new LINK_VERSION and migrate step) and v0.8.0-rc.1, and a bare copy.
// sign: SSH-signs the tags with a key file (the test release key by default), OpenPGP-signs them with GnuPG in
// gnupgHome, or leaves them unsigned.
function makeRepo(sign: { key: string } | { gnupgHome: string } | "unsigned" = { key: testKey().key }): Repo {
  const work = tempDir("ccrc-update-work-");
  git(work, "init", "-q", "-b", "main");
  const put = (rel: string, text: string, mode = 0o644) => {
    fs.mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
    fs.writeFileSync(path.join(work, rel), text, { mode });
  };
  const tag = (name: string) => {
    if (sign === "unsigned") git(work, "tag", "-a", "-m", name, name);
    else if ("key" in sign) git(work, "-c", "gpg.format=ssh", "-c", `user.signingkey=${sign.key}`, "tag", "-s", "-m", name, name);
    else execFileSync("git", ["tag", "-s", "-u", "test@example.com", "-m", name, name], { cwd: work, env: { ...GIT_ENV, GNUPGHOME: sign.gnupgHome }, stdio: "ignore" });
  };
  const release = (version: string, link: number) => {
    put("package.json", JSON.stringify({ name: "ccrc", version: version.slice(1) }) + "\n");
    put("CHANGELOG.md", CHANGELOG);
    put("bin/ccrc", fakeCcrc(version), 0o755);
    put("broker/src/link/protocol.ts", `export const LINK_VERSION = ${link};\n`);
    git(work, "add", "-A");
    git(work, "commit", "-q", "-m", `Release ${version}`);
    tag(version);
  };
  release("v0.7.0", 1);
  release("v0.7.1", 2);
  release("v0.8.0-rc.1", 2);
  const bare = path.join(tempDir("ccrc-update-bare-"), "ccrc.git");
  git(work, "clone", "-q", "--bare", work, bare);
  return { work, bare };
}

interface World {
  dataDir: string;
  configDir: string;
  stateDir: string;
  root: string;
  calls: string[];
  restarts: number;
  // What the broker answers on /api/ping.
  running?: string;
  // A version that does not come up after a restart.
  broken?: string;
  failBuild?: boolean;
  service: "current" | "other" | "none";
  // The broker sessions at work the running broker tells of; null for a broker that does not answer.
  working: WorkingSession[] | null;
  asked: string[];
  lines: string[];
  deps: Partial<UpdateDeps>;
}

// An install of `version` from the repository, as install.sh leaves it, with a running service and a signers file that
// lists the test release key.
function installed(repo: Repo, version = "v0.7.0", data = "ccrc-update-data-"): World {
  const dataDir = tempDir(data);
  const configDir = tempDir("ccrc-update-config-");
  const stateDir = tempDir("ccrc-update-state-");
  const root = path.join(dataDir, "versions", version);
  git(dataDir, "clone", "-q", "--depth", "1", "--branch", version, repo.bare, root);
  writeInstallInfo(root, { version, commit: git(root, "rev-parse", "HEAD"), source: repo.bare, node: process.execPath, installedAt: "2026-10-18T00:00:00Z" });
  fs.writeFileSync(path.join(root, ".ccrc-allowed-signers"), testKey().signers);
  fs.symlinkSync(path.join("versions", version), path.join(dataDir, "current"));
  fs.writeFileSync(path.join(configDir, "config.json"), JSON.stringify({ schemaVersion: 1, port: 18999, brokerSessions: "off" }, null, 2) + "\n");
  fs.writeFileSync(path.join(stateDir, "archived.json"), "[]\n");
  const w: World = { dataDir, configDir, stateDir, root, calls: [], restarts: 0, running: version, service: "current", working: [], asked: [], lines: [], deps: {} };
  const currentVersion = () => readInstallInfo(fs.realpathSync(path.join(dataDir, "current")))?.version;
  const runner: Runner = async (cmd, args, o) => {
    w.calls.push([path.basename(cmd), ...args].join(" "));
    const ok = { code: 0, stdout: "", stderr: "" };
    if (cmd === "npm") {
      if (w.failBuild && args[0] === "run") return { code: 2, stdout: "", stderr: "src/main.ts(1,1): error TS1005" };
      if (args[0] === "ci") fs.mkdirSync(path.join(o!.cwd!, "node_modules"), { recursive: true });
      return ok;
    }
    if (cmd === "systemctl") {
      if (args.includes("show")) {
        if (w.service === "none") return { code: 0, stdout: "LoadState=not-found\nExecStart=\n", stderr: "" };
        const exec = w.service === "current" ? path.join(dataDir, "current", "bin", "ccrc") : "/home/user/ccrc/bin/ccrc";
        return { code: 0, stdout: `LoadState=loaded\nExecStart={ path=${exec} ; argv[]=${exec} serve ; ignore_errors=no ; start_time=[n/a] }\n`, stderr: "" };
      }
      if (args.includes("restart")) {
        w.restarts++;
        const v = currentVersion();
        w.running = v === w.broken ? undefined : v;
        return ok;
      }
    }
    return run(cmd, args, o);
  };
  w.deps = {
    dataDir,
    configDir,
    stateDir,
    codeRoot: root,
    node: process.execPath,
    env: GIT_ENV,
    runner,
    ping: async () => w.running,
    ask: async (question) => {
      w.asked.push(question);
      return true;
    },
    log: (line) => w.lines.push(line),
    pingWaitMs: 100,
    pingEveryMs: 10,
    inService: () => false,
    working: async () => w.working ?? undefined,
  };
  return w;
}

// A test SSH signing key and the signers file line that lists it.
function signingKey(): { keys: string; key: string; signers: string } {
  const keys = tempDir();
  const key = path.join(keys, "id");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "test@example.com", "-f", key]);
  return { keys, key, signers: `test@example.com namespaces="git" ${fs.readFileSync(`${key}.pub`, "utf8").trim()}\n` };
}

// A copy of a tag as install.sh leaves it in versions/: cloned from `from`, built, recorded with `source`, unchecked.
function leaveCopy(w: World, from: string, version: string, source: string): string {
  const dir = path.join(w.dataDir, "versions", version);
  git(w.dataDir, "-c", "advice.detachedHead=false", "clone", "-q", "--branch", version, from, dir);
  fs.mkdirSync(path.join(dir, "node_modules"), { recursive: true });
  writeInstallInfo(dir, { version, commit: git(dir, "rev-parse", "HEAD"), source, node: process.execPath, installedAt: "2026-10-18T00:00:00Z" });
  return dir;
}

// Adds the release `version` with `files` to the repository and its bare copy, its tag signed with `key`.
function addRelease(repo: Repo, version: string, key: string, files: Record<string, { text: string; mode?: number }>): void {
  for (const [rel, { text, mode = 0o644 }] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo.work, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo.work, rel), text, { mode });
  }
  git(repo.work, "add", "-A", "-f");
  git(repo.work, "commit", "-q", "-m", `Release ${version}`);
  git(repo.work, "-c", "gpg.format=ssh", "-c", `user.signingkey=${key}`, "tag", "-s", "-m", version, version);
  git(repo.work, "push", "-q", repo.bare, `refs/tags/${version}`);
}

const current = (w: World) => fs.readlinkSync(path.join(w.dataDir, "current"));
const config = (w: World) => JSON.parse(fs.readFileSync(path.join(w.configDir, "config.json"), "utf8"));
const history = (w: World): HistoryEntry[] => JSON.parse(fs.readFileSync(path.join(w.dataDir, "history.json"), "utf8"));
const versions = (w: World) => fs.readdirSync(path.join(w.dataDir, "versions")).sort();
const output = (w: World) => w.lines.join("\n");

test("versions order as SemVer, candidates before their release and commits past a tag after it", () => {
  const order = ["v0.6.0", "v0.7.0-rc.1", "v0.7.0-rc.2", "v0.7.0", "v0.7.0-3-gabc1234", "v0.7.1", "v0.10.0"];
  const shuffled = [...order].reverse();
  assert.deepEqual(
    shuffled.sort((a, b) => compareVersions(parseVersion(a)!, parseVersion(b)!)),
    order,
  );
  assert.equal(parseVersion("0123abc"), undefined);
  assert.equal(isNewer("v0.7.1", "v0.7.0-3-gabc1234"), true);
  assert.equal(isNewer("v0.7.0", "v0.7.0-3-gabc1234"), false, "a checkout past the tag is not behind it");
  assert.equal(isNewer("v0.7.1", "0123abc"), false, "a bare commit hash says nothing");
  assert.equal(isNewer("v0.7.1", "0.7.0"), true, "package.json's version");
  const tags = parseLsRemote(["v0.7.0", "v0.8.0-rc.1", "v0.7.1", "nightly", "v0.9.0-beta"].map((t) => `${"a".repeat(40)}\trefs/tags/${t}`).join("\n"));
  assert.equal(latestTag(tags), "v0.7.1");
  assert.equal(latestTag(tags, "rc"), "v0.8.0-rc.1");
  assert.equal(latestTag(["nightly"]), undefined);
});

test("updates come from the install's source, else updateRepo, else the project", () => {
  assert.equal(updateSource({ source: "/home/user/ccrc" }, "https://example.com/fork.git"), "/home/user/ccrc");
  assert.equal(updateSource(undefined, "https://example.com/fork.git"), "https://example.com/fork.git");
  assert.equal(updateSource({ source: "" }, undefined), "https://github.com/rjs0429/ccrc.git");
  assert.equal(releaseUrl("https://github.com/rjs0429/ccrc.git", "v0.7.1"), "https://github.com/rjs0429/ccrc/releases/tag/v0.7.1");
  assert.equal(releaseUrl("git@github.com:someone/ccrc.git", "v1.0.0"), "https://github.com/someone/ccrc/releases/tag/v1.0.0");
  assert.equal(releaseUrl("/home/user/ccrc", "v1.0.0"), undefined);
});

test("the changelog shows every version past the running one, and its breaking changes apart", () => {
  const two = changelogSections(CHANGELOG, "v0.8.0-rc.1", "v0.7.0");
  assert.deepEqual(
    two.map((s) => s.version),
    ["0.8.0-rc.1", "0.7.1"],
  );
  assert.deepEqual(two[1].breaking, ["- The wrapper link changed: reload VS Code windows."]);
  assert.deepEqual(two[0].breaking, []);
  assert.deepEqual(
    changelogSections(CHANGELOG, "v0.7.1", "0123abc").map((s) => s.version),
    ["0.7.1"],
    "only the target's when the running version is no release",
  );
});

test("a service program is told to run the install through links", () => {
  const dataDir = tempDir();
  const bin = tempDir();
  fs.symlinkSync(path.join(dataDir, "current", "bin", "ccrc"), path.join(bin, "ccrc"));
  assert.equal(runsCurrent(path.join(dataDir, "current", "bin", "ccrc"), dataDir), true);
  assert.equal(runsCurrent(path.join(bin, "ccrc"), dataDir), true, "~/.local/bin/ccrc");
  assert.equal(runsCurrent("/home/user/ccrc/bin/ccrc", dataDir), false);
  assert.equal(runsCurrent("", dataDir), false);
  assert.deepEqual(parseFrom("/home/user/no-such-repo@dev"), { repo: "/home/user/no-such-repo", ref: "dev" });
  assert.deepEqual(parseFrom(bin), { repo: bin, ref: "HEAD" });
});

test("--check names the newest release of the channel and records it", async () => {
  const repo = makeRepo();
  const w = installed(repo);
  assert.equal(await update({ check: true }, w.deps), 0);
  assert.match(output(w), /latest: v0\.7\.1 on stable/);
  assert.match(output(w), /v0\.7\.1 is available/);
  assert.equal(readUpdateCheck(path.join(w.stateDir, "update-check.json")).latest, "v0.7.1");
  w.lines.length = 0;
  assert.equal(await update({ check: true, channel: "rc" }, w.deps), 0);
  assert.match(output(w), /latest: v0\.8\.0-rc\.1 on rc/);
  assert.equal(current(w), path.join("versions", "v0.7.0"), "a check changes nothing");
  assert.equal(w.restarts, 0);
});

test("an update keeps the version a terminal host runs from while it runs, and leaves the host's state file out of the backup", async (t) => {
  const repo = makeRepo();
  const w = installed(repo);
  fs.mkdirSync(path.join(w.dataDir, "versions", "v0.6.0"));
  const host = spawn(process.execPath, ["-e", "console.log('up'); setTimeout(() => {}, 60_000)", "term-host"], { stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => host.kill());
  await once(host.stdout, "data");
  const state = { pid: host.pid, proto: 1, caps: [], codeRoot: path.join(w.dataDir, "versions", "v0.6.0"), version: "v0.6.0", socket: "/run/user/0/ccrc/term.sock", startedAt: 0 };
  fs.writeFileSync(path.join(w.stateDir, "term-host.json"), JSON.stringify(state));
  assert.equal(await update({ yes: true }, w.deps), 0, output(w));
  assert.deepEqual(versions(w), ["v0.6.0", "v0.7.0", "v0.7.1"]);
  assert.match(output(w), /Kept v0\.6\.0: the terminal host runs from it until it ends/);
  assert.match(output(w), /^- The terminal program still runs v0\.6\.0: restart it from the phone's status screen/m);
  const same = installed(repo);
  fs.writeFileSync(path.join(same.stateDir, "term-host.json"), JSON.stringify({ ...state, codeRoot: same.root, version: "v0.7.1" }));
  assert.equal(await update({ yes: true }, same.deps), 0, output(same));
  assert.doesNotMatch(output(same), /terminal program/, "not when it runs the version updated to");
  const [entry] = history(w);
  assert.ok(fs.existsSync(path.join(entry.backupDir!, "state", "archived.json")));
  assert.equal(fs.existsSync(path.join(entry.backupDir!, "state", "term-host.json")), false);
});

test("an update builds beside the running version, migrates, switches, restarts and keeps the one before", async () => {
  const repo = makeRepo();
  const w = installed(repo);
  fs.mkdirSync(path.join(w.dataDir, "versions", "v0.6.0"));
  fs.mkdirSync(path.join(w.dataDir, "versions", "v0.9.9.tmp"));
  // install.sh's download: kept while that process runs, removed once it is gone.
  fs.mkdirSync(path.join(w.dataDir, "versions", `.tmp-${process.pid}`));
  const gone = spawnSync(process.execPath, ["-e", ""]).pid!;
  fs.mkdirSync(path.join(w.dataDir, "versions", `.tmp-${gone}`));
  const before = fs.readFileSync(path.join(w.configDir, "config.json"), "utf8");

  assert.equal(await update({ yes: true }, w.deps), 0, output(w));
  assert.equal(current(w), path.join("versions", "v0.7.1"));
  const info = readInstallInfo(path.join(w.dataDir, "versions", "v0.7.1"))!;
  assert.equal(info.version, "v0.7.1");
  assert.equal(info.source, repo.bare);
  assert.equal(info.node, process.execPath);
  assert.equal(info.commit, git(repo.work, "rev-parse", "v0.7.1^{commit}"));
  assert.equal(config(w).migratedTo, "v0.7.1", "the new version's migrate step ran");
  assert.deepEqual(
    w.calls.filter((c) => c.startsWith("npm")),
    ["npm ci --no-audit --no-fund", "npm run build"],
  );
  assert.equal(w.restarts, 1);
  assert.equal(w.running, "v0.7.1");

  const [entry] = history(w);
  assert.deepEqual({ from: entry.from, to: entry.to }, { from: "v0.7.0", to: "v0.7.1" });
  assert.equal(fs.readFileSync(path.join(entry.backupDir!, "config", "config.json"), "utf8"), before, "the config as it was");
  assert.ok(fs.existsSync(path.join(entry.backupDir!, "state", "archived.json")));
  assert.ok(entry.backupDir!.startsWith(path.join(w.stateDir, "backup", "update-v0.7.0-v0.7.1-")));
  assert.deepEqual(versions(w), [`.tmp-${process.pid}`, "v0.7.0", "v0.7.1"], "the version before stays; older ones and left-over downloads go");

  assert.match(output(w), /## 0\.7\.1/);
  assert.match(output(w), /Breaking changes:\n {2}0\.7\.1: - The wrapper link changed/);
  assert.match(output(w), /reload VS Code windows/, "LINK_VERSION changed");
  assert.match(output(w), /close the home screen app/);

  w.lines.length = 0;
  assert.equal(await update({ yes: true }, w.deps), 0);
  assert.match(output(w), /ccrc is already v0\.7\.1/);
  assert.equal(w.restarts, 1);
});

test("an update that does not come up goes back to the version before with the config as it was", async () => {
  const repo = makeRepo();
  const w = installed(repo);
  w.broken = "v0.7.1";
  const before = fs.readFileSync(path.join(w.configDir, "config.json"), "utf8");

  const code = await update({ yes: true }, w.deps);
  assert.equal(code, EXIT_ROLLED_BACK, output(w));
  assert.notEqual(code, 1);
  assert.equal(current(w), path.join("versions", "v0.7.0"));
  assert.equal(fs.readFileSync(path.join(w.configDir, "config.json"), "utf8"), before);
  assert.equal(w.restarts, 2, "once into the new version, once back");
  assert.equal(w.running, "v0.7.0");
  assert.match(output(w), /Update to v0\.7\.1 failed: the broker did not answer/);
  const last = history(w).at(-1)!;
  assert.equal(last.to, "v0.7.1");
  assert.match(last.failed!, /did not answer/);

  // The old version does not come back either.
  w.broken = "v0.7.1";
  const stuck = installed(repo);
  stuck.broken = "v0.7.1";
  const deps = stuck.deps;
  let restarts = 0;
  const runner = deps.runner!;
  deps.runner = async (cmd, args, o) => {
    if (cmd === "systemctl" && args.includes("restart") && ++restarts === 2) stuck.broken = "v0.7.0";
    return runner(cmd, args, o);
  };
  assert.equal(await update({ yes: true }, deps), EXIT_BROKEN);
  assert.match(stuck.lines.join("\n"), /does not answer as v0\.7\.0 either/);
  assert.equal(current(stuck), path.join("versions", "v0.7.0"));
});

test("going back puts each config and state file back whole in a new file, never writing into the one a reader holds", async () => {
  const w = installed(makeRepo());
  w.broken = "v0.7.1";
  const state = path.join(w.configDir, "state.json");
  const before = '{"lockout":{"failures":0,"lockedUntil":0}}\n';
  const meanwhile = '{"lockout":{"failures":1,"lockedUntil":0}}\n';
  fs.writeFileSync(state, before, { mode: 0o600 });
  let held: number | undefined;
  const runner = w.deps.runner!;
  w.deps.runner = async (cmd, args, o) => {
    if (cmd === "systemctl" && args.includes("restart") && held === undefined) {
      fs.writeFileSync(state, meanwhile);
      held = fs.openSync(state, "r");
    }
    return runner(cmd, args, o);
  };
  assert.equal(await update({ yes: true }, w.deps), EXIT_ROLLED_BACK, output(w));
  assert.equal(fs.readFileSync(state, "utf8"), before);
  assert.equal(fs.statSync(state).mode & 0o777, 0o600);
  const buf = Buffer.alloc(200);
  assert.equal(buf.subarray(0, fs.readSync(held!, buf, 0, buf.length, 0)).toString(), meanwhile, "the file held open is left as it was");
  fs.closeSync(held!);
  assert.deepEqual(fs.readdirSync(w.configDir).filter((n) => n.endsWith(".tmp")), []);
});

test("rollback goes back to the version before the last update and undoes what its migrate step changed", async () => {
  const repo = makeRepo();
  const w = installed(repo);
  assert.equal(await update({ yes: true }, w.deps), 0);
  // Made after the update; the rollback leaves it.
  fs.writeFileSync(path.join(w.configDir, "push.json"), "{}\n");

  w.lines.length = 0;
  assert.equal(await rollback({ yes: true }, w.deps), 0, output(w));
  assert.equal(current(w), path.join("versions", "v0.7.0"));
  assert.equal(config(w).migratedTo, undefined);
  assert.ok(fs.existsSync(path.join(w.configDir, "push.json")));
  assert.equal(w.running, "v0.7.0");
  assert.equal(w.restarts, 2);
  assert.match(output(w), /Restored from .*: config\/config\.json/);
  const last = history(w).at(-1)!;
  assert.deepEqual({ from: last.from, to: last.to, rollback: last.rollback }, { from: "v0.7.1", to: "v0.7.0", rollback: true });
  const saved = JSON.parse(fs.readFileSync(path.join(last.backupDir!, "config", "config.json"), "utf8"));
  assert.equal(saved.migratedTo, "v0.7.1", "the config as it was before the rollback is kept");

  w.lines.length = 0;
  assert.equal(await rollback({ yes: true }, w.deps), 1);
  assert.match(output(w), /already went back from v0\.7\.1 to v0\.7\.0; to go forward again: ccrc update --to v0\.7\.1/);

  // Forward again with --to: the kept copy is used without fetching.
  w.calls.length = 0;
  assert.equal(await update({ yes: true, to: "0.7.1" }, w.deps), 0, output(w));
  assert.equal(current(w), path.join("versions", "v0.7.1"));
  assert.ok(!w.calls.some((c) => c.startsWith("git -c advice.detachedHead=false clone") || c.startsWith("npm")));
});

// A stand-in terminal host: it greets whoever connects and, asked to quit, prints by whom and ends.
const FAKE_HOST = `const net = require("node:net");
const server = net.createServer((c) => {
  c.write(JSON.stringify({ t: "hello", proto: 1, caps: [], pid: process.pid, codeRoot: "/", startedAt: 0 }) + "\\n");
  let buf = "";
  c.on("data", (d) => {
    buf += d;
    for (let i = buf.indexOf("\\n"); i >= 0; buf = buf.slice(i + 1), i = buf.indexOf("\\n")) {
      const m = JSON.parse(buf.slice(0, i));
      if (m.t !== "quit") continue;
      process.stdout.write("quit " + m.by + "\\n");
      c.end(JSON.stringify({ t: "re", rid: m.rid }) + "\\n");
      setTimeout(() => process.exit(0), 100);
    }
  });
});
server.listen(process.argv[1], () => process.stdout.write("up\\n"));`;

async function fakeTermHost(t: TestContext) {
  const socket = path.join(tempDir("ccrc-update-host-"), "term.sock");
  const child = spawn(process.execPath, ["-e", FAKE_HOST, socket, "term-host"], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill());
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  let said = "";
  await new Promise<void>((resolve) =>
    child.stdout.on("data", (d) => {
      said += d;
      if (said.startsWith("up\n")) resolve();
    }),
  );
  return { pid: child.pid!, socket, asked: () => said.slice(3).trim(), exited, running: () => child.exitCode === null && child.signalCode === null };
}

test("rollback to a version without terminals ends the terminal host left running; to one with them it leaves it", async (t) => {
  const repo = makeRepo();
  for (const terminals of [false, true]) {
    const w = installed(repo);
    assert.equal(await update({ yes: true }, w.deps), 0, output(w));
    if (terminals) {
      fs.mkdirSync(path.join(w.root, "broker", "src", "term"), { recursive: true });
      fs.writeFileSync(path.join(w.root, "broker", "src", "term", "main.ts"), "");
    }
    const host = await fakeTermHost(t);
    const state = { pid: host.pid, proto: 1, caps: [], codeRoot: path.join(w.dataDir, "versions", "v0.7.1"), socket: host.socket, startedAt: 0 };
    fs.writeFileSync(path.join(w.stateDir, "term-host.json"), JSON.stringify(state));
    w.lines.length = 0;
    assert.equal(await rollback({ yes: true }, w.deps), 0, output(w));
    assert.equal(current(w), path.join("versions", "v0.7.0"));
    if (terminals) {
      assert.doesNotMatch(output(w), /terminal host/);
      assert.equal(host.asked(), "");
      assert.ok(host.running());
    } else {
      assert.match(output(w), /Ended the terminal host: v0\.7\.0 has no terminals/);
      assert.equal(host.asked(), "quit rollback");
      await host.exited;
    }
  }
});

test("open Claude tabs are told to reload when the wrapper protocol changes or the new wrapper has new features", () => {
  const version = (files: Record<string, string>) => {
    const dir = tempDir();
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    return dir;
  };
  const link = (v: number) => ({ "broker/src/link/protocol.ts": `export const LINK_VERSION = ${v};\n` });
  const caps = (list: string) => ({ "broker/src/wrapper/relay.ts": `// Told to the broker in the hello.\nconst CAPS = ${list};\nexport const PUSH_HOOK = "x";\n` });
  const v07 = version({ ...link(1), ...caps('["fast_mode", "thinking"]') });
  const v08 = version({ ...link(1), ...caps('["fast_mode", "thinking", "claude_push", "side_question"]') });
  assert.equal(wrapperChange(v07, v08), "The VS Code wrapper has new features (claude_push, side_question)");
  assert.equal(wrapperChange(v08, v07), undefined, "going back: open tabs keep the newer wrapper, which the older broker works with");
  assert.equal(wrapperChange(v08, version({ ...link(1), ...caps('[\n  "side_question",\n  "claude_push",\n  "thinking",\n  "fast_mode",\n]') })), undefined, "the same features, one a line");
  assert.equal(wrapperChange(v07, version({ ...link(2), ...caps('["fast_mode", "thinking"]') })), "The wrapper protocol changed");
  assert.equal(wrapperChange(v07, version(link(1))), "The VS Code wrapper changed", "a wrapper whose features cannot be read");
  assert.equal(wrapperChange(version(link(1)), version(link(1))), undefined);
});

test("an update whose wrapper has new features says to reload VS Code windows; going back from it does not", async () => {
  const repo = makeRepo();
  const w = installed(repo, "v0.7.1");
  const relay = (dir: string, caps: string[]) => {
    fs.mkdirSync(path.join(dir, "broker", "src", "wrapper"), { recursive: true });
    fs.writeFileSync(path.join(dir, "broker", "src", "wrapper", "relay.ts"), `const CAPS = [${caps.map((c) => `"${c}"`).join(", ")}];\n`);
  };
  relay(w.root, ["fast_mode", "thinking"]);
  relay(repo.work, ["fast_mode", "thinking", "side_question"]);
  git(repo.work, "add", "-A");
  git(repo.work, "commit", "-q", "-m", "A wrapper feature");
  assert.equal(await update({ yes: true, from: repo.work }, w.deps), 0, output(w));
  assert.match(output(w), /^- The VS Code wrapper has new features \(side_question\): reload VS Code windows \(Developer: Reload Window\)/m);
  w.lines.length = 0;
  assert.equal(await rollback({ yes: true }, w.deps), 0, output(w));
  assert.doesNotMatch(output(w), /reload VS Code windows/);
  assert.match(output(w), /close the home screen app/);
});

test("nothing switches when the build or the migrate step fails", async () => {
  const repo = makeRepo();
  const w = installed(repo);
  const before = fs.readFileSync(path.join(w.configDir, "config.json"), "utf8");
  w.failBuild = true;
  assert.equal(await update({ yes: true }, w.deps), 1);
  assert.match(output(w), /npm run build failed: src\/main\.ts/);
  assert.deepEqual(versions(w), ["v0.7.0"]);
  w.failBuild = false;

  w.lines.length = 0;
  w.deps.env = { ...GIT_ENV, FAIL_MIGRATE: "1" };
  assert.equal(await update({ yes: true }, w.deps), 1);
  assert.match(output(w), /v0\.7\.1 could not migrate the config: cannot read the config\. Nothing was switched/);
  assert.equal(current(w), path.join("versions", "v0.7.0"));
  assert.equal(fs.readFileSync(path.join(w.configDir, "config.json"), "utf8"), before);
  assert.equal(w.restarts, 0);
  assert.equal(fs.existsSync(path.join(w.dataDir, "update.lock")), false);

  w.lines.length = 0;
  w.deps.env = GIT_ENV;
  w.deps.ask = async () => false;
  assert.equal(await update({}, w.deps), 0);
  assert.equal(current(w), path.join("versions", "v0.7.0"), "declined");
  assert.ok(!fs.existsSync(path.join(w.dataDir, "versions", "v0.7.1.tmp")));
});

test("of updates that find a lock left by a process that is gone, one takes it, and an update removes only its own lock", async (t) => {
  const repo = makeRepo();
  const lock = (w: World) => path.join(w.dataDir, "update.lock");
  const dead = String(spawnSync("true").pid);
  const other = String(process.ppid);

  // Another update takes the lock between this one's look at it and its taking it.
  const w = installed(repo);
  fs.writeFileSync(lock(w), dead);
  const { renameSync, rmSync } = fs;
  let raced = false;
  const race = (p: fs.PathLike) => {
    if (raced || String(p) !== lock(w)) return;
    raced = true;
    fs.writeFileSync(lock(w), other);
  };
  t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => (race(from), renameSync(from, to)));
  t.mock.method(fs, "rmSync", (p: fs.PathLike, o?: fs.RmOptions) => (race(p), rmSync(p, o)));
  assert.equal(await update({ yes: true }, w.deps), 1, output(w));
  t.mock.restoreAll();
  assert.match(output(w), new RegExp(`^ccrc update: another ccrc update is running \\(process ${other}\\)$`, "m"));
  assert.equal(fs.readFileSync(lock(w), "utf8"), other);
  assert.equal(current(w), path.join("versions", "v0.7.0"));

  // An update whose lock another one holds by the time it ends leaves that lock.
  const v = installed(repo);
  fs.writeFileSync(lock(v), dead);
  const runner = v.deps.runner!;
  v.deps.runner = async (cmd, args, o) => {
    if (cmd === "npm") fs.writeFileSync(lock(v), other);
    return runner(cmd, args, o);
  };
  assert.equal(await update({ yes: true }, v.deps), 0, output(v));
  assert.equal(fs.readFileSync(lock(v), "utf8"), other);
  assert.deepEqual(fs.readdirSync(v.dataDir).filter((n) => n.startsWith("update.lock")), ["update.lock"]);
});

test("a development checkout is told how to update; --from installs a commit of a local repository", async () => {
  const repo = makeRepo();
  const w = installed(repo);
  const checkout = tempDir();
  fs.mkdirSync(path.join(checkout, ".git"));
  assert.equal(await update({ yes: true }, { ...w.deps, codeRoot: checkout }), 1);
  assert.match(output(w), /development checkout .*updates installs only/);
  assert.match(output(w), /current\/bin\/ccrc update/);
  assert.equal(w.restarts, 0);

  fs.writeFileSync(path.join(repo.work, "extra.txt"), "x\n");
  git(repo.work, "add", "-A");
  git(repo.work, "commit", "-q", "-m", "Work after the candidate");
  const described = git(repo.work, "describe", "--always", "--match", "v[0-9]*", "HEAD");
  assert.match(described, /^v0\.8\.0-rc\.1-1-g[0-9a-f]+$/);
  w.lines.length = 0;
  assert.equal(await update({ yes: true, from: repo.work }, { ...w.deps, codeRoot: checkout }), 0, output(w));
  assert.equal(current(w), path.join("versions", described));
  assert.equal(readInstallInfo(path.join(w.dataDir, "versions", described))!.source, repo.work);
  assert.equal(readInstallInfo(path.join(w.dataDir, "versions", described))!.updateSource, repo.bare, "releases are still looked for where they were");
  assert.equal(w.running, described);
  w.lines.length = 0;
  assert.equal(await update({ check: true }, w.deps), 0);
  assert.match(output(w), new RegExp(`from ${repo.bare.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"));

  w.lines.length = 0;
  assert.equal(await update({ yes: true, from: `${repo.work}@v0.7.1` }, w.deps), 0, output(w));
  assert.equal(current(w), path.join("versions", "v0.7.1"));
  assert.deepEqual(versions(w), ["v0.7.1", described]);
});

test("a service that runs something else, or none, is not restarted", async () => {
  const repo = makeRepo();
  const other = installed(repo);
  other.service = "other";
  assert.equal(await update({ yes: true }, other.deps), 0);
  assert.equal(current(other), path.join("versions", "v0.7.1"));
  assert.equal(other.restarts, 0);
  assert.match(output(other), /runs \/home\/user\/ccrc\/bin\/ccrc, not .*so it was not restarted/);

  const none = installed(repo);
  none.service = "none";
  assert.equal(await update({ yes: true }, none.deps), 0);
  assert.match(output(none), /No ccrc\.service: start `.*current\/bin\/ccrc serve` again/);
});

const AT_WORK: WorkingSession[] = [
  { id: "0b7cf2a4-2f5e-4c39-9a51-3f1c2a9d8e11", title: "Fix the invoice export", cwd: "/home/user/billing-api", busy: true, requests: 0, tasks: 0 },
  { id: "5f0e8a43-6a8b-4a0f-9f6e-2b7d7c1e9a10", cwd: "/home/user/app", busy: false, requests: 1, tasks: 2 },
];

test("before restarting, update and rollback list the broker sessions at work and ask; no leaves everything as it was", async () => {
  const repo = makeRepo();
  const w = installed(repo);
  w.working = AT_WORK;
  const answers = [true, false];
  w.deps.ask = async (question) => {
    w.asked.push(question);
    return answers.shift() ?? true;
  };
  const before = fs.readFileSync(path.join(w.configDir, "config.json"), "utf8");
  assert.equal(await update({}, w.deps), 0, output(w));
  assert.deepEqual(w.asked, ["Update ccrc from v0.7.0 to v0.7.1?", "Restart ccrc.service and stop them?"]);
  assert.match(
    output(w),
    /The broker runs 2 sessions at work, which restarting ccrc\.service stops:\n {2}- Fix the invoice export \(\/home\/user\/billing-api\): answering\n {2}- 5f0e8a43 \(\/home\/user\/app\): waiting for 1 answer, 2 tasks running\nNothing was switched; v0\.7\.1 stays in versions\/ for the next ccrc update\./,
  );
  assert.equal(current(w), path.join("versions", "v0.7.0"));
  assert.equal(w.restarts, 0);
  assert.equal(fs.readFileSync(path.join(w.configDir, "config.json"), "utf8"), before, "the migrate step did not run");
  assert.equal(fs.existsSync(path.join(w.dataDir, "history.json")), false);
  assert.equal(fs.existsSync(path.join(w.stateDir, "backup")), false, "no backup made");

  // Asked again, the copy built the first time is used.
  w.lines.length = 0;
  w.calls.length = 0;
  w.working = [];
  assert.equal(await update({}, w.deps), 0, output(w));
  assert.match(output(w), /Using the copy already in versions\/v0\.7\.1/);
  assert.equal(current(w), path.join("versions", "v0.7.1"));
  assert.equal(w.restarts, 1);
  assert.doesNotMatch(output(w), /at work/);

  w.lines.length = 0;
  w.asked.length = 0;
  w.working = AT_WORK.slice(1);
  w.deps.ask = async (question) => {
    w.asked.push(question);
    return !question.startsWith("Restart");
  };
  assert.equal(await rollback({}, w.deps), 0, output(w));
  assert.deepEqual(w.asked, ["Go back from v0.7.1 to v0.7.0?", "Restart ccrc.service and stop it?"]);
  assert.match(output(w), /The broker runs 1 session at work, which restarting ccrc\.service stops:\n {2}- 5f0e8a43 .*\nNothing was switched; ccrc stays v0\.7\.1\./);
  assert.equal(current(w), path.join("versions", "v0.7.1"));
  assert.equal(w.restarts, 1);
  assert.equal(history(w).length, 1, "no rollback recorded");
});

test("with --yes the sessions at work are listed and the restart goes on; a broker that does not say does not stop it", async () => {
  const repo = makeRepo();
  const w = installed(repo);
  w.working = AT_WORK.slice(0, 1);
  assert.equal(await update({ yes: true }, w.deps), 0, output(w));
  assert.deepEqual(w.asked, []);
  assert.match(output(w), /The broker runs 1 session at work, which restarting ccrc\.service stops:\n {2}- Fix the invoice export .*: answering\nGoing on \(--yes\)\./);
  assert.equal(w.restarts, 1);

  w.lines.length = 0;
  w.working = null;
  assert.equal(await rollback({ yes: true }, w.deps), 0, output(w));
  assert.match(output(w), /The broker did not say whether sessions it runs are at work; restarting stops any that are\./);
  assert.equal(w.restarts, 2);

  const other = installed(repo);
  other.service = "other";
  other.working = AT_WORK;
  assert.equal(await update({ yes: true }, other.deps), 0);
  assert.doesNotMatch(output(other), /at work/, "a service that is not restarted stops nothing");
});

test("with allowed signers in the install, a tag must carry a signature from one of them", async (t) => {
  if (spawnSync("ssh-keygen", ["-?"]).error) return t.skip("no ssh-keygen");
  const keys = tempDir();
  const key = path.join(keys, "id");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "test@example.com", "-f", key]);
  const signers = `test@example.com namespaces="git" ${fs.readFileSync(`${key}.pub`, "utf8").trim()}\n`;

  const signed = installed(makeRepo({ key }));
  fs.writeFileSync(path.join(signed.root, ".ccrc-allowed-signers"), signers);
  assert.equal(await update({ yes: true }, signed.deps), 0, output(signed));
  assert.match(output(signed), /The tag v0\.7\.1 is signed/);

  const unsigned = installed(makeRepo("unsigned"));
  fs.writeFileSync(path.join(unsigned.root, ".ccrc-allowed-signers"), signers);
  assert.equal(await update({ yes: true }, unsigned.deps), 1);
  assert.match(output(unsigned), /the signature of v0\.7\.1 does not check out/);
  assert.equal(current(unsigned), path.join("versions", "v0.7.0"));
  assert.deepEqual(versions(unsigned), ["v0.7.0"]);
});

test("with allowed signers but no ssh-keygen, or one too old, the update stops and says what to install", async (t) => {
  if (spawnSync("ssh-keygen", ["-?"]).error) return t.skip("no ssh-keygen");
  const keys = tempDir();
  const key = path.join(keys, "id");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "test@example.com", "-f", key]);
  const repo = makeRepo({ key });
  const w = installed(repo);
  fs.writeFileSync(path.join(w.root, ".ccrc-allowed-signers"), `test@example.com namespaces="git" ${fs.readFileSync(`${key}.pub`, "utf8").trim()}\n`);
  // PATH with git and a package manager, without ssh-keygen.
  const bin = tempDir();
  for (const cmd of ["git", "apt-get"]) fs.symlinkSync(execFileSync("sh", ["-c", `command -v ${cmd} || echo /bin/true`], { encoding: "utf8" }).trim(), path.join(bin, cmd));
  w.deps = { ...w.deps, env: { ...GIT_ENV, PATH: bin } };
  assert.equal(await update({ yes: true }, w.deps), 1, output(w));
  assert.match(output(w), /could not check the signature of v0\.7\.1: git checks it with ssh-keygen, which it could not run \(error: cannot run ssh-keygen/);
  assert.match(output(w), /Run ccrc update again once it is installed; install it with: sudo apt-get install openssh-client$/m);
  assert.equal(current(w), path.join("versions", "v0.7.0"));
  assert.deepEqual(versions(w), ["v0.7.0"]);

  // A copy already in versions/ is neither used nor fetched over while it cannot be checked.
  leaveCopy(w, repo.bare, "v0.7.1", repo.bare);
  w.lines.length = 0;
  w.calls.length = 0;
  assert.equal(await update({ yes: true }, w.deps), 1, output(w));
  assert.match(output(w), /could not check the signature of v0\.7\.1: git checks it with ssh-keygen, which it could not run/);
  assert.ok(!w.calls.some((c) => c.includes(" clone ")), w.calls.join("\n"));
  assert.equal(current(w), path.join("versions", "v0.7.0"));
  assert.ok(readInstallInfo(path.join(w.dataDir, "versions", "v0.7.1")));

  // An unsigned tag is reported as such, ssh-keygen or not: git does not get as far as running it.
  const unsigned = installed(makeRepo("unsigned"));
  fs.writeFileSync(path.join(unsigned.root, ".ccrc-allowed-signers"), fs.readFileSync(path.join(w.root, ".ccrc-allowed-signers")));
  unsigned.deps = { ...unsigned.deps, env: { ...GIT_ENV, PATH: bin } };
  assert.equal(await update({ yes: true }, unsigned.deps), 1);
  assert.match(output(unsigned), /the signature of v0\.7\.1 does not check out .*no signature found/);
  assert.doesNotMatch(output(unsigned), /install it with/);

  // OpenSSH before 8.2 (RHEL 8) has an ssh-keygen without -Y find-principals.
  const old = installed(makeRepo({ key }));
  fs.writeFileSync(path.join(old.root, ".ccrc-allowed-signers"), fs.readFileSync(path.join(w.root, ".ccrc-allowed-signers")));
  const oldBin = tempDir();
  fs.symlinkSync(path.join(bin, "git"), path.join(oldBin, "git"));
  fs.writeFileSync(path.join(oldBin, "ssh-keygen"), "#!/bin/sh\necho 'usage: ssh-keygen [-q] [-a rounds]' >&2\nexit 1\n", { mode: 0o755 });
  old.deps = { ...old.deps, env: { ...GIT_ENV, PATH: oldBin } };
  assert.equal(await update({ yes: true }, old.deps), 1);
  assert.match(output(old), /could not check the signature of v0\.7\.1: git needs ssh-keygen from OpenSSH 8\.2 or newer/);
  assert.match(output(old), /Run ccrc update again on a newer one; install OpenSSH 8\.2 or newer and make its ssh-keygen the first on PATH \(RHEL 8 and its rebuilds ship 8\.0\)$/m);
  assert.equal(current(old), path.join("versions", "v0.7.0"));
});

test("with allowed signers in the install, an OpenPGP signature does not pass even from a key GnuPG trusts", async (t) => {
  if (spawnSync("ssh-keygen", ["-?"]).error || spawnSync("gpg", ["--version"]).error) return t.skip("no ssh-keygen or gpg");
  const gnupgHome = tempDir();
  fs.chmodSync(gnupgHome, 0o700);
  const gpgEnv = { ...process.env, GNUPGHOME: gnupgHome };
  t.after(() => spawnSync("gpgconf", ["--kill", "gpg-agent"], { env: gpgEnv }));
  const made = spawnSync("gpg", ["--batch", "--passphrase", "", "--quick-gen-key", "Test <test@example.com>", "ed25519", "sign", "never"], { env: gpgEnv, encoding: "utf8" });
  if (made.status !== 0) return t.skip(`gpg could not make a key: ${made.stderr.trim().split("\n").at(-1)}`);
  const keys = tempDir();
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "test@example.com", "-f", path.join(keys, "id")]);
  const signers = `test@example.com namespaces="git" ${fs.readFileSync(path.join(keys, "id.pub"), "utf8").trim()}\n`;

  const repo = makeRepo({ gnupgHome });
  const env = { ...GIT_ENV, GNUPGHOME: gnupgHome };
  execFileSync("git", ["-C", repo.work, "verify-tag", "v0.7.1"], { env, stdio: "ignore" });
  const w = installed(repo);
  w.deps = { ...w.deps, env };
  fs.writeFileSync(path.join(w.root, ".ccrc-allowed-signers"), signers);
  assert.equal(await update({ yes: true }, w.deps), 1, output(w));
  assert.match(output(w), /the signature of v0\.7\.1 does not check out/);
  assert.equal(current(w), path.join("versions", "v0.7.0"));
});

test("a tag is checked by the ssh-keygen on PATH and the signers file alone, whatever the user's git config sets", async (t) => {
  if (spawnSync("ssh-keygen", ["-?"]).error) return t.skip("no ssh-keygen");
  const { keys, key, signers } = signingKey();
  const repo = makeRepo({ key });
  // A program that only signs and answers anything else with its usage, one that is not there, and a GnuPG trust level
  // above the one git gives an SSH signature.
  const signOnly = path.join(keys, "sign-only");
  fs.writeFileSync(signOnly, '#!/bin/sh\necho "usage: sign-only -Y sign -n namespace -f key_file" >&2\nexit 1\n', { mode: 0o755 });
  const configs = [`[gpg "ssh"]\n\tprogram = ${signOnly}\n`, `[gpg "ssh"]\n\tprogram = ${path.join(keys, "missing")}\n`, "[gpg]\n\tminTrustLevel = ultimate\n"];
  for (const [i, text] of configs.entries()) {
    const file = path.join(keys, `user-${i}.gitconfig`);
    fs.writeFileSync(file, text);
    const w = installed(repo);
    w.deps = { ...w.deps, env: { ...GIT_ENV, GIT_CONFIG_GLOBAL: file } };
    fs.writeFileSync(path.join(w.root, ".ccrc-allowed-signers"), signers);
    assert.equal(await update({ yes: true }, w.deps), 0, `${text}${output(w)}`);
    assert.match(output(w), /The tag v0\.7\.1 is signed/);
    assert.ok(w.calls.some((c) => c.includes(" -c gpg.ssh.program=ssh-keygen -c gpg.minTrustLevel=undefined ") && c.endsWith(" verify-tag refs/tags/v0.7.1")));
  }
});

test("a copy of the version already in versions/ is used once it passes the check, and fetched again when it does not", async (t) => {
  if (spawnSync("ssh-keygen", ["-?"]).error) return t.skip("no ssh-keygen");
  const { key, signers } = signingKey();
  const repo = makeRepo({ key });
  const tagged = git(repo.work, "rev-parse", "v0.7.1^{commit}");

  const good = installed(repo);
  fs.writeFileSync(path.join(good.root, ".ccrc-allowed-signers"), signers);
  const copy = leaveCopy(good, repo.bare, "v0.7.1", repo.bare);
  assert.equal(await update({ yes: true }, good.deps), 0, output(good));
  assert.match(output(good), /Using the copy already in versions\/v0\.7\.1\.\nThe tag v0\.7\.1 is signed by a key in \.ccrc-allowed-signers\./);
  assert.ok(good.calls.some((c) => c.startsWith(`git --git-dir=${path.join(copy, ".git")} `) && c.endsWith(" verify-tag refs/tags/v0.7.1")));
  assert.ok(!good.calls.some((c) => c.includes(" clone ") || c.startsWith("npm")), good.calls.join("\n"));
  assert.equal(current(good), path.join("versions", "v0.7.1"));

  // One install.sh made of an unsigned tag, and one moved off its tag's commit.
  const unsigned = makeRepo("unsigned");
  const spoiled: [string, (w: World) => void][] = [
    ["the signature of v0\\.7\\.1 does not check out against .*no signature found", (w) => leaveCopy(w, unsigned.bare, "v0.7.1", repo.bare)],
    ["versions/v0\\.7\\.1 is at [0-9a-f]{12}, not at [0-9a-f]{12}, the commit v0\\.7\\.1 names", (w) => git(leaveCopy(w, repo.bare, "v0.7.1", repo.bare), "commit", "-q", "--allow-empty", "-m", "Local change")],
  ];
  for (const [why, spoil] of spoiled) {
    const w = installed(repo);
    fs.writeFileSync(path.join(w.root, ".ccrc-allowed-signers"), signers);
    spoil(w);
    assert.equal(await update({ yes: true }, w.deps), 0, output(w));
    assert.match(output(w), new RegExp(`Not using the copy already in versions/v0\\.7\\.1: ${why}\\.\\nFetching v0\\.7\\.1 from `));
    assert.match(output(w), /The tag v0\.7\.1 is signed/);
    assert.equal(current(w), path.join("versions", "v0.7.1"));
    assert.equal(readInstallInfo(path.join(w.dataDir, "versions", "v0.7.1"))!.commit, tagged);
  }

  // When the fetched tag does not pass either, nothing switches.
  const bad = installed(unsigned);
  fs.writeFileSync(path.join(bad.root, ".ccrc-allowed-signers"), signers);
  leaveCopy(bad, unsigned.bare, "v0.7.1", unsigned.bare);
  assert.equal(await update({ yes: true }, bad.deps), 1);
  assert.match(output(bad), /Not using the copy already in versions\/v0\.7\.1: the signature of v0\.7\.1 does not check out/);
  assert.match(output(bad), /ccrc update: the signature of v0\.7\.1 does not check out .*no signature found/);
  assert.equal(current(bad), path.join("versions", "v0.7.0"));
  assert.ok(!fs.existsSync(path.join(bad.dataDir, "versions", "v0.7.1.tmp")));
});

test("a signed tag of an older release offered under a newer name does not pass", async (t) => {
  if (spawnSync("ssh-keygen", ["-?"]).error) return t.skip("no ssh-keygen");
  const { key, signers } = signingKey();
  const repo = makeRepo({ key });
  git(repo.bare, "update-ref", "refs/tags/v0.9.0", git(repo.bare, "rev-parse", "refs/tags/v0.7.0"));
  const w = installed(repo);
  fs.writeFileSync(path.join(w.root, ".ccrc-allowed-signers"), signers);
  assert.equal(await update({ yes: true }, w.deps), 1, output(w));
  assert.match(output(w), /ccrc update: the tag v0\.9\.0 is the signed tag of v0\.7\.0, not of v0\.9\.0$/m);
  assert.equal(current(w), path.join("versions", "v0.7.0"));
  assert.deepEqual(versions(w), ["v0.7.0"]);
});

test("a tag signed with a key the signers file does not list is refused with that key's name, not ssh-keygen's words", async (t) => {
  if (spawnSync("ssh-keygen", ["-?"]).error) return t.skip("no ssh-keygen");
  const w = installed(makeRepo({ key: signingKey().key }));
  assert.equal(await update({ yes: true }, w.deps), 1, output(w));
  assert.match(
    output(w),
    /^ccrc update: the signature of v0\.7\.1 does not check out against \S+\/\.ccrc-allowed-signers: it is signed with ED25519 key SHA256:\S+, which is not in that file$/m,
  );
  assert.doesNotMatch(output(w), /Good|No principal/);
  assert.equal(current(w), path.join("versions", "v0.7.0"));
});

test("a signers file whose line for the key has expired refuses a tag even of the release key, in ssh-keygen's words", async (t) => {
  if (spawnSync("ssh-keygen", ["-?"]).error) return t.skip("no ssh-keygen");
  const w = installed(makeRepo());
  fs.writeFileSync(path.join(w.root, ".ccrc-allowed-signers"), testKey().signers.replace('namespaces="git"', 'namespaces="git",valid-before="20200101"'));
  assert.equal(await update({ yes: true }, w.deps), 1, output(w));
  assert.match(output(w), /^ccrc update: the signature of v0\.7\.1 does not check out against \S+\/\.ccrc-allowed-signers: .*\/\.ccrc-allowed-signers:1: .*expired/m);
  assert.doesNotMatch(output(w), /which is not in that file/);
  assert.equal(current(w), path.join("versions", "v0.7.0"));
});

test("an update stops before fetching without a signers file it can use, and the command it gives brings the file back", async (t) => {
  if (spawnSync("ssh-keygen", ["-?"]).error) return t.skip("no ssh-keygen");
  const repo = makeRepo();
  const states: [string, (file: string) => void][] = [
    ["there is no \\.ccrc-allowed-signers in /.+/versions/v0\\.7\\.0", () => {}],
    ["/.+/v0\\.7\\.0/\\.ccrc-allowed-signers is empty", (file) => fs.writeFileSync(file, "\n")],
    ["/.+/v0\\.7\\.0/\\.ccrc-allowed-signers is not a file", (file) => fs.mkdirSync(file)],
  ];
  if (process.getuid?.() !== 0) states.push(["/.+/v0\\.7\\.0/\\.ccrc-allowed-signers cannot be read \\(EACCES\\)", (file) => fs.writeFileSync(file, testKey().signers, { mode: 0 })]);
  for (const [why, spoil] of states) {
    const w = installed(repo, "v0.7.0", "ccrc user's data-");
    const file = path.join(w.root, ".ccrc-allowed-signers");
    git(w.root, "add", "-f", file);
    git(w.root, "commit", "-q", "-m", "Signers");
    fs.rmSync(file);
    spoil(file);
    assert.equal(await update({ yes: true }, w.deps), 1, output(w));
    const said = new RegExp(
      `^ccrc update: cannot check the signature of v0\\.7\\.1: ${why}\\. Get it back from the installed release \\(if git cannot, install ccrc again with install\\.sh\\), then run ccrc update again: (git -C '.+' checkout HEAD -- \\.ccrc-allowed-signers)$`,
      "m",
    ).exec(output(w));
    assert.ok(said, `${why}\n${output(w)}`);
    assert.ok(!w.calls.some((c) => c.includes(" clone ") || c.startsWith("npm")), w.calls.join("\n"));
    assert.equal(current(w), path.join("versions", "v0.7.0"));
    assert.deepEqual(versions(w), ["v0.7.0"]);
    assert.equal(fs.existsSync(path.join(w.dataDir, "update.lock")), false);

    execFileSync("sh", ["-c", said[1]], { env: GIT_ENV });
    assert.equal(await update({ yes: true }, w.deps), 0, output(w));
    assert.equal(current(w), path.join("versions", "v0.7.1"));
  }
});

test("with current's folder gone, the running version's signers file is used", async () => {
  const w = installed(makeRepo({ key: signingKey().key }));
  fs.rmSync(path.join(w.dataDir, "current"));
  fs.symlinkSync(path.join("versions", "v0.6.9"), path.join(w.dataDir, "current"));
  assert.equal(await update({ yes: true }, w.deps), 1, output(w));
  assert.match(output(w), /ccrc update: the signature of v0\.7\.1 does not check out against \S+\/versions\/v0\.7\.0\/\.ccrc-allowed-signers: /);
  assert.equal(current(w), path.join("versions", "v0.6.9"));
  assert.ok(!w.calls.some((c) => c.startsWith("npm")), w.calls.join("\n"));

  w.lines.length = 0;
  fs.rmSync(path.join(w.root, ".ccrc-allowed-signers"));
  assert.equal(await update({ yes: true }, w.deps), 1, output(w));
  assert.match(output(w), /cannot check the signature of v0\.7\.1: there is no \.ccrc-allowed-signers in \S+\/versions\/v0\.6\.9 or \S+\/versions\/v0\.7\.0\. .*: git -C '\S+\/versions\/v0\.7\.0' checkout /);
});

test("update --from installs local work without a signers file or a signed tag", async () => {
  const repo = makeRepo("unsigned");
  const w = installed(repo);
  fs.rmSync(path.join(w.root, ".ccrc-allowed-signers"));
  fs.writeFileSync(path.join(repo.work, "extra.txt"), "x\n");
  git(repo.work, "add", "-A");
  git(repo.work, "commit", "-q", "-m", "Local work");
  const described = git(repo.work, "describe", "--always", "--match", "v[0-9]*", "HEAD");
  assert.equal(await update({ yes: true, from: repo.work }, w.deps), 0, output(w));
  assert.equal(current(w), path.join("versions", described));
  assert.equal(w.running, described);
  assert.ok(fs.existsSync(path.join(w.dataDir, "versions", described, "extra.txt")));
  assert.ok(!w.calls.some((c) => c.includes("verify-tag")), w.calls.join("\n"));
  assert.doesNotMatch(output(w), /signature|signers/);
});

test("nothing of a fetched tag runs, and no git filter runs on its files, before its signature checks out, whatever PATH holds", async () => {
  const ran = path.join(tempDir(), "ran");
  // Answers git as ssh-keygen does for a good signature from the key the signers file lists.
  const keygen = {
    text: `#!/bin/sh\necho "$0 $1 $2" >> ${ran}\ncase "$2" in\n  find-principals) echo test@example.com ;;\n  verify) echo 'Good "git" signature for test@example.com with ED25519 key SHA256:x' ;;\nesac\n`,
    mode: 0o755,
  };
  const repo = makeRepo();
  addRelease(repo, "v0.7.2", signingKey().key, {
    "ssh-keygen": keygen,
    "node_modules/.bin/ssh-keygen": keygen,
    ".gitattributes": { text: "*.txt filter=probe\n" },
    "a.txt": { text: "a\n" },
  });
  // A filter in the user's git config, as `git lfs install` adds one, that the tag's .gitattributes asks for.
  const smudge = path.join(tempDir(), "smudge");
  fs.writeFileSync(smudge, `#!/bin/sh\necho "smudge $1" >> ${ran}\ncat\n`, { mode: 0o755 });
  const gitconfig = path.join(tempDir(), "gitconfig");
  fs.writeFileSync(gitconfig, `[filter "probe"]\n\tsmudge = ${smudge} %f\n`);
  for (const [entry, copy] of [["", false], ["node_modules/.bin", false], [".", true], ["/proc/self/cwd", true]] as const) {
    const w = installed(repo);
    if (copy) leaveCopy(w, repo.bare, "v0.7.2", repo.bare);
    w.deps.env = { ...GIT_ENV, GIT_CONFIG_GLOBAL: gitconfig, PATH: `${entry}:${process.env.PATH}` };
    assert.equal(await update({ yes: true }, w.deps), 1, output(w));
    assert.equal(fs.existsSync(ran) ? fs.readFileSync(ran, "utf8") : "", "", `PATH "${entry}:..."`);
    assert.match(output(w), /^ccrc update: the signature of v0\.7\.2 does not check out against .*: it is signed with ED25519 key SHA256:\S+, which is not in that file$/m);
    if (copy) assert.match(output(w), /Not using the copy already in versions\/v0\.7\.2: the signature of v0\.7\.2 does not check out/);
    assert.equal(current(w), path.join("versions", "v0.7.0"));
    assert.ok(!w.calls.some((c) => c.startsWith("npm")), w.calls.join("\n"));
  }
});

test("an update runs everything with PATH's absolute folders only, and checks a tag's files out once it checks out", async () => {
  const w = installed(makeRepo());
  const paths: (string | undefined)[] = [];
  const runner = w.deps.runner!;
  w.deps.runner = (cmd, args, o) => {
    paths.push(o?.env?.PATH);
    return runner(cmd, args, o);
  };
  w.deps.env = { ...GIT_ENV, PATH: `:node_modules/.bin:${process.env.PATH}:.` };
  assert.equal(await update({ yes: true }, w.deps), 0, output(w));
  assert.equal(current(w), path.join("versions", "v0.7.1"));
  assert.match(output(w), /The tag v0\.7\.1 is signed by a key in \.ccrc-allowed-signers\.\n\n## 0\.7\.1/, "the changelog of the files checked out");
  assert.ok(fs.statSync(path.join(w.dataDir, "versions", "v0.7.1", "bin", "ccrc")).mode & 0o100);
  assert.ok(paths.length > 0);
  for (const p of paths) assert.ok(p?.split(":").every((dir) => path.isAbsolute(dir)), String(p));
  const step = (re: RegExp) => w.calls.findIndex((c) => re.test(c));
  assert.ok(step(/ clone --quiet --no-checkout --depth 1 --branch v0\.7\.1 /) >= 0, w.calls.join("\n"));
  assert.ok(step(/ verify-tag refs\/tags\/v0\.7\.1$/) < step(/ checkout --quiet --detach HEAD$/), w.calls.join("\n"));
});

test("the repository's .ccrc-allowed-signers lists SSH keys for git signatures", (t) => {
  const file = path.join(import.meta.dirname, "..", "..", ".ccrc-allowed-signers");
  const lines = fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("#"));
  assert.ok(lines.length > 0);
  for (const line of lines) assert.match(line, /^\S+@\S+ namespaces="git" ssh-ed25519 [A-Za-z0-9+/]+=*$/);
  if (spawnSync("ssh-keygen", ["-?"]).error) return t.skip("no ssh-keygen");
  for (const line of lines) {
    const r = spawnSync("ssh-keygen", ["-l", "-f", "-"], { input: line.split(" ").slice(2).join(" "), encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  }
});

test("bin/ccrc update and rollback: options, a development checkout, and the status line", () => {
  const repo = makeRepo();
  const home = tempDir();
  const env = {
    ...GIT_ENV,
    PATH: "/usr/bin:/bin",
    HOME: home,
    CCRC_NODE: process.execPath,
    CCRC_CONFIG_DIR: path.join(home, "config"),
    CCRC_STATE_DIR: path.join(home, "state"),
    CCRC_DATA_DIR: path.join(home, "data"),
  };
  const ccrc = (...args: string[]) => spawnSync(path.join(import.meta.dirname, "..", "..", "bin", "ccrc"), args, { env, encoding: "utf8" });
  assert.match(ccrc("update", "--nope").stderr, /unknown option --nope/);
  assert.match(ccrc("update", "--channel", "beta").stderr, /--channel takes stable or rc/);
  const dev = ccrc("update", "--yes");
  assert.equal(dev.status, 1);
  assert.match(dev.stdout, /development checkout .*updates installs only/);
  const back = ccrc("rollback", "--yes");
  assert.equal(back.status, 1);
  assert.match(back.stdout, /there is no update to roll back/);

  assert.match(ccrc("status").stdout, /^update: {6}not looked for yet$/m);
  fs.mkdirSync(env.CCRC_CONFIG_DIR, { recursive: true });
  fs.writeFileSync(path.join(env.CCRC_CONFIG_DIR, "config.json"), JSON.stringify({ schemaVersion: 1, brokerSessions: "off", updateRepo: repo.bare }));
  const check = ccrc("update", "--check");
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.match(check.stdout, /latest: v0\.7\.1 on stable/);
  // This checkout's own version (git describe) decides whether v0.7.1 is news to it.
  const mine = brokerVersion({ root: path.join(import.meta.dirname, "..", "..") });
  if (isNewer("v0.7.1", mine)) assert.match(ccrc("status").stdout, /^update: {6}v0\.7\.1 available \(seen .*\); run: ccrc update$/m, `${mine} is behind v0.7.1`);
  else assert.match(ccrc("status").stdout, /^update: {6}none \(latest v0\.7\.1, seen /m, `${mine} is not behind v0.7.1`);
  fs.writeFileSync(path.join(env.CCRC_CONFIG_DIR, "config.json"), JSON.stringify({ schemaVersion: 1, brokerSessions: "off", updateCheck: false }));
  assert.match(ccrc("status").stdout, /^update: {6}not looked for \(updateCheck is false\)$/m);
});

test("a command past its time limit is given up on even when a helper it started holds its output open", async () => {
  const started = Date.now();
  const r = await run("bash", ["-c", "sleep 5 & exec sleep 5"], { timeoutMs: 200 });
  assert.equal(r.code, 124);
  assert.match(r.stderr, /timed out after 200 ms/);
  assert.ok(Date.now() - started < 4000, `took ${Date.now() - started} ms`);
});

test("history is written before the restart, and a failed switch also removes files the migrate step made", async () => {
  const repo = makeRepo();
  const w = installed(repo);
  w.broken = "v0.7.1";
  const runner = w.deps.runner!;
  let seenAtRestart: HistoryEntry[] | undefined;
  w.deps.runner = async (cmd, args, o) => {
    if (cmd === "systemctl" && args.includes("restart") && !seenAtRestart) seenAtRestart = history(w);
    const r = await runner(cmd, args, o);
    if (args[0] === "migrate") fs.writeFileSync(path.join(w.configDir, "made-by-migrate.json"), "{}\n");
    return r;
  };
  assert.equal(await update({ yes: true }, w.deps), EXIT_ROLLED_BACK, output(w));
  assert.deepEqual(
    seenAtRestart?.map((h) => [h.from, h.to, h.failed]),
    [["v0.7.0", "v0.7.1", undefined]],
    "a run that dies during the restart still leaves the way back",
  );
  assert.equal(history(w).length, 1, "the same entry is marked failed");
  assert.match(history(w)[0].failed!, /did not answer/);
  assert.equal(fs.existsSync(path.join(w.configDir, "made-by-migrate.json")), false);
  assert.equal(current(w), path.join("versions", "v0.7.0"));
});

test("a migrate step that fails after making files leaves none of them", async () => {
  const repo = makeRepo();
  const w = installed(repo);
  const before = fs.readFileSync(path.join(w.configDir, "config.json"), "utf8");
  const runner = w.deps.runner!;
  w.deps.runner = async (cmd, args, o) => {
    if (args[0] === "migrate") {
      fs.writeFileSync(path.join(w.configDir, "config.json"), "{}\n");
      fs.writeFileSync(path.join(w.stateDir, "half.json"), "{}\n");
      return { code: 1, stdout: "", stderr: "disk full" };
    }
    return runner(cmd, args, o);
  };
  assert.equal(await update({ yes: true }, w.deps), 1);
  assert.match(output(w), /could not migrate the config: disk full\. Nothing was switched/);
  assert.equal(fs.readFileSync(path.join(w.configDir, "config.json"), "utf8"), before);
  assert.equal(fs.existsSync(path.join(w.stateDir, "half.json")), false);
  assert.equal(current(w), path.join("versions", "v0.7.0"));
});

test("a failed step's own words are shown without control characters", async () => {
  const w = installed(makeRepo());
  const runner = w.deps.runner!;
  w.deps.runner = (cmd, args, o) =>
    cmd === "git" && args.includes("clone") ? Promise.resolve({ code: 128, stdout: "", stderr: "remote: \x1b]0;title\x07\x1b[2Jcounting\r\nfatal: early EOF\r\n" }) : runner(cmd, args, o);
  assert.equal(await update({ yes: true }, w.deps), 1, output(w));
  assert.match(output(w), /^ccrc update: git \S+ failed: remote: \?\]0;title\?\?\[2Jcounting \/ fatal: early EOF$/m);
  assert.doesNotMatch(output(w), /[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
});

test("a failed git step is named by its command, not by the options before it", async () => {
  const repo = makeRepo();
  for (const [step, from] of [["clone", undefined], ["checkout", undefined], ["checkout", repo.work]] as const) {
    const w = installed(repo);
    const runner = w.deps.runner!;
    w.deps.runner = (cmd, args, o) => (cmd === "git" && args.includes(step) ? Promise.resolve({ code: 128, stdout: "", stderr: "fatal: early EOF\n" }) : runner(cmd, args, o));
    assert.equal(await update({ yes: true, ...(from ? { from } : {}) }, w.deps), 1, output(w));
    assert.match(output(w), new RegExp(`^ccrc update: git ${step} failed: fatal: early EOF$`, "m"), `${step}${from ? " --from" : ""}`);
    assert.equal(current(w), path.join("versions", "v0.7.0"));
    assert.deepEqual(versions(w), ["v0.7.0"]);
  }
});

test("a rollback whose restart fails says the service is broken, not that nothing switched", async () => {
  const repo = makeRepo();
  const w = installed(repo);
  assert.equal(await update({ yes: true }, w.deps), 0);
  const runner = w.deps.runner!;
  w.deps.runner = async (cmd, args, o) =>
    cmd === "systemctl" && args.includes("restart") ? { code: 1, stdout: "", stderr: "Failed to restart ccrc.service" } : runner(cmd, args, o);
  w.lines.length = 0;
  assert.equal(await rollback({ yes: true }, w.deps), EXIT_BROKEN, output(w));
  assert.equal(current(w), path.join("versions", "v0.7.0"));
  assert.match(output(w), /Failed to restart ccrc\.service/);
});

test("an install whose folder is not named as its version is linked back to and kept", async () => {
  const repo = makeRepo();
  const w = installed(repo);
  fs.renameSync(w.root, path.join(w.dataDir, "versions", "first"));
  fs.rmSync(path.join(w.dataDir, "current"));
  fs.symlinkSync(path.join("versions", "first"), path.join(w.dataDir, "current"));
  w.deps.codeRoot = path.join(w.dataDir, "versions", "first");
  w.broken = "v0.7.1";
  assert.equal(await update({ yes: true }, w.deps), EXIT_ROLLED_BACK, output(w));
  assert.equal(current(w), path.join("versions", "first"));
  assert.equal(w.running, "v0.7.0");

  w.broken = undefined;
  assert.equal(await update({ yes: true }, w.deps), 0, output(w));
  assert.deepEqual(versions(w), ["first", "v0.7.1"], "the version before stays under its own name");
  assert.equal(await rollback({ yes: true }, w.deps), 0, output(w));
  assert.equal(current(w), path.join("versions", "first"));
});

test("a copy made with --from is not taken for the release of the same name", async () => {
  const repo = makeRepo();
  const w = installed(repo);
  assert.equal(await update({ yes: true, from: `${repo.work}@v0.7.1` }, w.deps), 0, output(w));
  assert.equal(readInstallInfo(path.join(w.dataDir, "versions", "v0.7.1"))!.source, repo.work);
  assert.equal(await rollback({ yes: true }, w.deps), 0, output(w));
  w.calls.length = 0;
  assert.equal(await update({ yes: true }, w.deps), 0, output(w));
  assert.ok(w.calls.some((c) => c.startsWith("git -c advice.detachedHead=false clone")), "fetched again from the install's source");
  assert.equal(readInstallInfo(path.join(w.dataDir, "versions", "v0.7.1"))!.source, repo.bare);
});

test("a wrapped breaking item is one line", () => {
  const text = `## [0.9.0] - 2026-11-01

### Breaking

- The wrapper now needs Node.js 22.18.
  Without one it runs Claude Code directly.
- Another change.

### Added

- Not breaking.
  Still not.
`;
  assert.deepEqual(changelogSections(text, "v0.9.0", "v0.8.0")[0].breaking, ["- The wrapper now needs Node.js 22.18. Without one it runs Claude Code directly.", "- Another change."]);
});

test("update, rollback and update --from refuse to run inside ccrc.service, which their restart would stop", async () => {
  const repo = makeRepo();
  const w = installed(repo);
  const deps = { ...w.deps, inService: () => true };
  assert.equal(await update({ yes: true }, deps), 1);
  assert.equal(await update({ yes: true, from: repo.work }, deps), 1);
  assert.equal(await rollback({ yes: true }, deps), 1);
  assert.match(output(w), /ccrc update restarts or stops ccrc\.service, and this runs inside it/);
  assert.match(output(w), /ccrc rollback restarts or stops ccrc\.service/);
  assert.equal(w.restarts, 0);
  assert.equal(current(w), path.join("versions", "v0.7.0"));
  w.lines.length = 0;
  assert.equal(await update({ check: true }, deps), 0, "--check only looks");
});

test("rollback restores only what the migrate step reports, not state the running broker wrote meanwhile", async () => {
  const repo = makeRepo();
  const w = installed(repo);
  fs.writeFileSync(path.join(w.configDir, "state.json"), '{"lease":"old"}\n');
  const runner = w.deps.runner!;
  w.deps.runner = async (cmd, args, o) => {
    if (args[0] === "migrate") {
      assert.deepEqual(args, ["migrate", "--json"]);
      // The broker renews its login lease while the new version migrates.
      fs.writeFileSync(path.join(w.configDir, "state.json"), '{"lease":"renewed"}\n');
      const r = await runner(cmd, ["migrate"], o);
      return { ...r, stdout: JSON.stringify({ changed: ["config/config.json"], message: "Config moved from format 1 to 1" }) + "\n" };
    }
    return runner(cmd, args, o);
  };
  assert.equal(await update({ yes: true }, w.deps), 0, output(w));
  assert.match(output(w), /Config moved from format 1 to 1/);
  const manifest = JSON.parse(fs.readFileSync(path.join(history(w).at(-1)!.backupDir!, "manifest.json"), "utf8"));
  assert.deepEqual(manifest.migrated, ["config/config.json"]);
  fs.writeFileSync(path.join(w.configDir, "state.json"), '{"lease":"later"}\n');
  assert.equal(await rollback({ yes: true }, w.deps), 0, output(w));
  assert.equal(fs.readFileSync(path.join(w.configDir, "state.json"), "utf8"), '{"lease":"later"}\n', "the password and login state stay as they are now");
  assert.equal(config(w).migratedTo, undefined);
});

test("old update and rollback backups go, those the last history entries name stay", async () => {
  const repo = makeRepo();
  const w = installed(repo);
  const backups = path.join(w.stateDir, "backup");
  fs.mkdirSync(backups, { recursive: true });
  for (const name of ["update-v0.5.0-v0.6.0-20260101T000000Z", "rollback-v0.6.0-v0.5.0-20260102T000000Z", "update-v0.5.0-v0.6.0-20260103T000000Z", "migrate-0-1-20260101T000000Z"]) {
    fs.mkdirSync(path.join(backups, name));
  }
  assert.equal(await update({ yes: true, to: "v0.7.1" }, w.deps), 0, output(w));
  assert.equal(await rollback({ yes: true }, w.deps), 0, output(w));
  assert.equal(await update({ yes: true, to: "v0.7.1" }, w.deps), 0, output(w));
  const left = fs.readdirSync(backups).sort();
  assert.ok(left.includes("migrate-0-1-20260101T000000Z"), "other backups are left");
  assert.ok(!left.includes("update-v0.5.0-v0.6.0-20260101T000000Z"));
  assert.ok(!left.includes("rollback-v0.6.0-v0.5.0-20260102T000000Z"));
  for (const h of history(w)) assert.ok(fs.existsSync(h.backupDir!), h.backupDir);
});
