import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { applyConfig, LIVE_KEYS } from "../src/config-watch.ts";
import { ConfigError, checkConfig, newConfig, readConfig, type Config } from "../src/config.ts";
import type { Runner } from "../src/run.ts";
import { gitReason, listTags, printable } from "../src/releases.ts";
import { UpdateCheck, readUpdateCheck } from "../src/update-check.ts";
import { updateStatus } from "../src/update.ts";
import { tempDir } from "./helpers.ts";

const SHA = "0".repeat(40);
const lsRemote = (...tags: string[]) => tags.map((t) => `${SHA}\trefs/tags/${t}`).join("\n") + "\n";

function setup(o: { tags?: string[]; version?: string; source?: string; kind?: "installed" | "git"; retryMs?: number; now?: () => Date } = {}) {
  const stateDir = tempDir();
  const file = path.join(stateDir, "update-check.json");
  const config: Pick<Config, "updateCheck" | "updateChannel" | "updateRepo" | "updateNotify"> = { updateCheck: true, updateChannel: "stable", updateNotify: true };
  const asked: string[][] = [];
  let tags = o.tags ?? ["v0.7.0", "v0.7.1", "v0.8.0-rc.1"];
  let fail: string | undefined;
  const runner: Runner = async (cmd, args) => {
    asked.push([cmd, ...args]);
    return fail ? { code: 128, stdout: "", stderr: `fatal: ${fail}\n` } : { code: 0, stdout: lsRemote(...tags), stderr: "" };
  };
  const notified: string[] = [];
  let reach = true;
  const lines: string[] = [];
  const check = new UpdateCheck({
    config,
    version: () => o.version ?? "v0.7.0",
    kind: () => o.kind ?? "installed",
    installSource: () => o.source,
    file,
    runner,
    now: o.now ?? (() => new Date("2026-10-18T03:00:00Z")),
    notify: (tag, url) => {
      notified.push(`${tag} ${url ?? "-"}`);
      return reach;
    },
    log: (line) => lines.push(line),
    ...(o.retryMs ? { retryMs: o.retryMs } : {}),
  });
  return {
    check,
    config,
    file,
    stateDir,
    asked,
    notified,
    lines,
    setTags: (t: string[]) => (tags = t),
    setFail: (f: string | undefined) => (fail = f),
    setReach: (r: boolean) => (reach = r),
  };
}

test("the broker records the newest release and reports it for the settings screen", async () => {
  const s = setup();
  assert.deepEqual(s.check.info(), { version: "v0.7.0", kind: "installed", enabled: true, channel: "stable", available: false }, "nothing looked at yet");
  await s.check.check();
  assert.deepEqual(s.asked[0].slice(-4), ["ls-remote", "--tags", "--refs", "https://github.com/rjs0429/ccrc.git"]);
  assert.deepEqual(readUpdateCheck(s.file), {
    checkedAt: "2026-10-18T03:00:00.000Z",
    source: "https://github.com/rjs0429/ccrc.git",
    channel: "stable",
    latest: "v0.7.1",
    notified: ["v0.7.1"],
  });
  assert.deepEqual(s.check.info(), {
    version: "v0.7.0",
    kind: "installed",
    enabled: true,
    channel: "stable",
    latest: "v0.7.1",
    available: true,
    url: "https://github.com/rjs0429/ccrc/releases/tag/v0.7.1",
    checkedAt: "2026-10-18T03:00:00.000Z",
  });
  assert.match(updateStatus("v0.7.0", s.stateDir), /^v0\.7\.1 available/);
  assert.match(updateStatus("v0.7.1", s.stateDir), /^none \(latest v0\.7\.1/);

  // Another channel's look says nothing about this one until it is looked at again.
  s.config.updateChannel = "rc";
  assert.equal(s.check.info().latest, undefined);
  await s.check.check();
  assert.equal(s.check.info().latest, "v0.8.0-rc.1");
});

test("a new version is announced once, and only when updateNotify is on and a device hears it", async () => {
  const s = setup();
  s.setReach(false);
  await s.check.check();
  assert.deepEqual(s.notified, ["v0.7.1 https://github.com/rjs0429/ccrc/releases/tag/v0.7.1"]);
  assert.equal(readUpdateCheck(s.file).notified, undefined, "no device subscribed: told again later");
  s.setReach(true);
  await s.check.check();
  await s.check.check();
  assert.equal(s.notified.length, 2);
  s.setTags(["v0.7.1", "v0.7.2"]);
  s.config.updateNotify = false;
  await s.check.check();
  assert.equal(s.notified.length, 2);
  s.config.updateNotify = true;
  await s.check.check();
  assert.deepEqual(s.notified.at(-1), "v0.7.2 https://github.com/rjs0429/ccrc/releases/tag/v0.7.2");
  assert.deepEqual(readUpdateCheck(s.file).notified, ["v0.7.1", "v0.7.2"]);

  const current = setup({ version: "v0.7.1" });
  await current.check.check();
  assert.deepEqual(current.notified, [], "up to date");

  const checkout = setup({ version: "v0.6.0-12-gabc1234", kind: "git" });
  await checkout.check.check();
  assert.deepEqual(checkout.notified, [], "a development checkout is updated with git, not told to run ccrc update");
  assert.equal(checkout.check.info().available, true, "the settings screen still names the release");
});

test("a failed look is made again shortly until one works, a new error alone logged, and closing stops it", async () => {
  const s = setup({ retryMs: 40 });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  s.setFail("unable to access 'https://github.com/rjs0429/ccrc.git/': Could not resolve host: github.com");
  await s.check.check();
  await sleep(110);
  assert.ok(s.asked.length >= 3, `${s.asked.length} looks`);
  assert.equal(s.lines.length, 1, s.lines.join("\n"));
  assert.match(s.lines[0], /looking for a new version failed: .*Could not resolve host: github\.com; looking again every 0 minutes until it works$/);
  s.setFail("Repository not found.");
  await sleep(60);
  assert.equal(s.lines.length, 2, "a different error is logged");
  s.setFail(undefined);
  await sleep(60);
  const looks = s.asked.length;
  await sleep(120);
  assert.equal(s.asked.length, looks, "no more looks once one worked");
  assert.equal(s.check.info().error, undefined);

  const closed = setup({ retryMs: 30 });
  closed.setFail("Could not resolve host: github.com");
  await closed.check.check();
  closed.check.close();
  await sleep(90);
  assert.equal(closed.asked.length, 1);
});

test("a failed look is recorded, keeps the release seen before, and updateCheck off skips looking", async () => {
  const s = setup({ source: "/home/user/ccrc" });
  await s.check.check();
  assert.equal(s.asked[0].at(-1), "/home/user/ccrc", "the install's own source comes first");
  assert.equal(s.check.info().url, undefined, "no release page outside GitHub");
  s.setFail("could not read from remote repository");
  await s.check.check();
  const info = s.check.info();
  assert.equal(info.latest, "v0.7.1");
  assert.match(info.error!, /git ls-remote \/home\/user\/ccrc failed: fatal: could not read/);
  assert.match(s.lines.join("\n"), /looking for a new version failed/);

  s.config.updateCheck = false;
  const asked = s.asked.length;
  assert.equal(await s.check.checkIfOn(), undefined);
  assert.equal(s.asked.length, asked);
  assert.equal(s.check.info().enabled, false);

  const repo = setup();
  repo.config.updateRepo = "https://example.com/fork.git";
  await repo.check.check();
  assert.equal(repo.asked[0].at(-1), "https://example.com/fork.git", "updateRepo when the install names no source");
});

test("the update keys are checked, reloaded live, and default for a new config", () => {
  const file = path.join(tempDir(), "config.json");
  assert.deepEqual(
    [newConfig().updateCheck, newConfig().updateChannel, newConfig().updateNotify, newConfig().updateRepo],
    [true, "stable", true, undefined],
  );
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, brokerSessions: "off" }));
  const c = readConfig(file).config;
  assert.deepEqual([c.updateCheck, c.updateChannel, c.updateNotify], [true, "stable", true], "an older file gets the defaults");
  assert.throws(() => checkConfig({ updateChannel: "beta" }, file), (e: Error) => e instanceof ConfigError && /"updateChannel" must be "stable", "rc"/.test(e.message));
  assert.throws(() => checkConfig({ updateCheck: "yes" }, file), /"updateCheck" must be true or false/);
  assert.throws(() => checkConfig({ updateRepo: "" }, file), /"updateRepo" must be a git URL or path/);
  assert.throws(() => checkConfig({ updateNotify: 1 }, file), /"updateNotify" must be true or false/);
  assert.deepEqual(checkConfig({ updateCheck: false, updateChannel: "rc", updateRepo: "/home/user/ccrc", updateNotify: false }, file), []);
  for (const k of ["updateCheck", "updateChannel", "updateRepo", "updateNotify"]) assert.ok((LIVE_KEYS as readonly string[]).includes(k), k);
  const live = { ...c };
  const { applied, restart } = applyConfig(live, { ...c, updateChannel: "rc", updateRepo: "https://example.com/fork.git" });
  assert.deepEqual([applied, restart, live.updateChannel], [["updateChannel", "updateRepo"], [], "rc"]);
});

test("a token in the repository URL stays out of the recorded error", async () => {
  const s = setup({ source: "https://user:secret-token@example.com/ccrc.git" });
  s.setFail("unable to access 'https://user:secret-token@example.com/ccrc.git/': Could not resolve host");
  await s.check.check();
  const error = s.check.info().error ?? "";
  assert.match(error, /https:\/\/\*\*\*@example\.com\/ccrc\.git/);
  assert.doesNotMatch(error + s.lines.join("\n"), /secret-token/);
});

test("a failed git ls-remote names the line that says why, not git's closing advice", async () => {
  const ssh = "ERROR: Repository not found.\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n";
  assert.equal(gitReason(ssh), "ERROR: Repository not found.");
  assert.equal(gitReason("remote: Repository not found.\nfatal: repository 'https://github.com/a/b.git/' not found\n"), "remote: Repository not found.");
  assert.equal(gitReason("fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com\n"), "fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com");
  assert.equal(gitReason("fatal: could not read Username for 'https://github.com': terminal prompts disabled\n"), "fatal: could not read Username for 'https://github.com': terminal prompts disabled");
  // How run() reports a command past its time limit.
  assert.equal(gitReason("remote: Enumerating objects\ntimed out after 30000 ms"), "timed out after 30000 ms");
  assert.equal(gitReason("warning: something\nfatal: odd failure\nhint: try again\n"), "fatal: odd failure");
  assert.equal(gitReason("just this\n"), "just this");
  assert.equal(gitReason(""), undefined);

  const failing = (stderr: string, code = 128): Runner => async () => ({ code, stdout: "", stderr });
  await assert.rejects(listTags(failing(ssh), "git@github.com:a/b.git"), { message: "git ls-remote git@github.com:a/b.git failed: ERROR: Repository not found." });
  await assert.rejects(listTags(failing(""), "https://example.com/r.git"), { message: "git ls-remote https://example.com/r.git failed: exit code 128" });
  // A token in the URL stays out of the message, in the reason too.
  await assert.rejects(
    listTags(failing("fatal: unable to access 'https://user:secret@example.com/r.git/': Could not resolve host: example.com\nPlease make sure\n"), "https://user:secret@example.com/r.git"),
    { message: "git ls-remote https://***@example.com/r.git failed: fatal: unable to access 'https://***@example.com/r.git/': Could not resolve host: example.com" },
  );
  // Even where the line is cut short in the middle of the token.
  const long = `fatal: unable to access '${"x".repeat(259)}https://user:secret-token@example.com/r.git/': Could not resolve host`;
  await assert.rejects(listTags(failing(long), "https://example.com/r.git"), (e: Error) => !/secret|user:/.test(e.message) && /https:\/\/\*\*\*@/.test(e.message));
});

test("what an update source answers reaches the log, update-check.json and ccrc status without control characters", async () => {
  const ESC = "\x1b";
  // A hostile ssh source's answer in the shape of GitHub's: a window title, a clipboard write, hidden text, a cleared
  // screen, and a C1 control sequence introducer.
  const answer = `ERROR: ${ESC}]0;ccrc\x07${ESC}]52;c;ZWNobw==\x07${ESC}[8mhidden${ESC}[0m${ESC}[2J\u009b2J Repository not found.\r\nfatal: Could not read from remote repository.\r\n`;
  assert.equal(gitReason(answer), "ERROR: ?]0;ccrc??]52;c;ZWNobw==??[8mhidden?[0m?[2J?2J Repository not found.");
  const s = setup({ source: "ssh://mirror.example.com/ccrc.git" });
  s.setFail(answer);
  await s.check.check();
  const status = updateStatus("v0.7.0", s.stateDir);
  assert.match(status, /: git ls-remote ssh:\/\/mirror\.example\.com\/ccrc\.git failed: fatal: ERROR: \?\]0;ccrc\?\?\]52;c;ZWNobw==\?\?\[8mhidden/);
  for (const text of [status, s.check.info().error ?? "", s.lines.join("\n"), readUpdateCheck(s.file).error ?? ""]) assert.doesNotMatch(text, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/);

  // An error recorded by a version that kept it as it came.
  fs.writeFileSync(s.file, JSON.stringify({ checkedAt: "2026-10-18T03:00:00Z", error: `failed: ${ESC}]0;x\x07${ESC}[2Jgone` }));
  assert.match(updateStatus("v0.7.0", s.stateDir), /: failed: \?\]0;x\?\?\[2Jgone$/);
});

test("bidirectional embedding, override and isolate characters from an update source print as ?, other text as it came", async () => {
  const bidi = "‪‫‬‭‮⁦⁧⁨⁩";
  assert.equal(printable(`a${bidi}b café 한글 ‏`), "a?????????b café 한글 ‏");
  assert.equal(gitReason("fatal: repository 'https://example.com/‮txt.exe' not found\n"), "fatal: repository 'https://example.com/?txt.exe' not found");
  const s = setup({ source: "ssh://mirror.example.com/ccrc.git" });
  s.setFail("ERROR: Repository ⁧not⁩ found.\n");
  await s.check.check();
  for (const text of [updateStatus("v0.7.0", s.stateDir), s.check.info().error ?? "", s.lines.join("\n")]) {
    assert.match(text, /Repository \?not\? found\./);
  }
  fs.writeFileSync(s.file, JSON.stringify({ checkedAt: "2026-10-18T03:00:00Z", error: `failed: ‮gone` }));
  assert.match(updateStatus("v0.7.0", s.stateDir), /: failed: \?gone$/);
});

test("fields of update-check.json of another type than ccrc writes read as missing", async () => {
  const s = setup({ tags: ["v0.7.1"] });
  const fits = { checkedAt: "2026-10-18T03:00:00Z", source: s.check.source(), channel: "stable" };
  fs.writeFileSync(s.file, JSON.stringify({ ...fits, error: 5 }));
  assert.match(updateStatus("v0.7.0", s.stateDir), /^none \(latest -, seen /);
  assert.equal(s.check.info().error, undefined);
  fs.writeFileSync(s.file, JSON.stringify({ ...fits, latest: 7 }));
  assert.match(updateStatus("v0.7.0", s.stateDir), /^none \(latest -, seen /);
  assert.equal(s.check.info().available, false);
  fs.writeFileSync(s.file, JSON.stringify({ checkedAt: 1, source: ["x"], channel: "nightly", latest: {}, error: null, notified: ["v0.7.0", 3, null] }));
  assert.deepEqual(readUpdateCheck(s.file), { notified: ["v0.7.0"] });
  assert.equal(updateStatus("v0.7.0", s.stateDir), "not looked for yet");

  // A string where the list of notified versions goes is neither a list of its characters nor matched inside.
  fs.writeFileSync(s.file, JSON.stringify({ notified: "v0.7.10" }));
  await s.check.check();
  assert.equal(s.notified.length, 1);
  assert.deepEqual(readUpdateCheck(s.file).notified, ["v0.7.1"]);
});

test("the update check keeps the useful line of a failed look", async () => {
  const s = setup({ source: "https://github.com/a/b.git" });
  await s.check.check();
  s.setFail("repository 'https://github.com/a/b.git/' not found\n\nPlease make sure you have the correct access rights\nand the repository exists.");
  await s.check.check();
  assert.equal(s.check.info().error, "git ls-remote https://github.com/a/b.git failed: fatal: repository 'https://github.com/a/b.git/' not found");
});

test("a day is counted over the time the machine sleeps, and a look without a network is made again", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  let now = Date.parse("2026-10-18T03:00:00Z");
  const s = setup({ now: () => new Date(now), retryMs: 15 * 60_000 });
  s.check.start();
  const awake = async (minutes: number) => {
    for (let i = 0; i < minutes; i += 10) {
      now += 600_000;
      t.mock.timers.tick(600_000);
      for (let j = 0; j < 8; j++) await new Promise((r) => setImmediate(r));
    }
  };
  const asleep = (hours: number) => (now += hours * 3600_000);
  await awake(60);
  assert.equal(s.asked.length, 1, "a minute after the start");
  for (let day = 0; day < 5; day++) {
    asleep(20);
    await awake(240);
  }
  assert.equal(s.asked.length, 6);
  await awake(24 * 60);
  assert.equal(s.asked.length, 7, "as often while awake");

  s.setFail("Could not resolve host: github.com");
  asleep(30);
  await awake(120);
  const looks = s.asked.length;
  assert.ok(looks > 8, `${looks} looks`);
  s.setFail(undefined);
  await awake(120);
  assert.equal(s.asked.length, looks + 1);
  assert.equal(s.check.info().error, undefined);
  s.check.close();
  await awake(48 * 60);
  assert.equal(s.asked.length, looks + 1);
});
