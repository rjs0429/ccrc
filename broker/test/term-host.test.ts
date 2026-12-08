import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, test } from "node:test";
import { SerializeAddon } from "@xterm/addon-serialize";
import xterm from "@xterm/headless";
import { Audit } from "../src/audit.ts";
import { TermClient } from "../src/term/client.ts";
import { shellEnv } from "../src/term/env.ts";
import { HostRunning, TermHost, type TermHostOptions } from "../src/term/host.ts";
import { TERM_HIGH_CHARS, TERM_MAX, type HostEvent, type TermInfo } from "../src/term/protocol.ts";
import { liveTermHost, readTermHostState } from "../src/term/state.ts";
import { tempDir } from "./helpers.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(what: () => boolean, label: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw Error(`timed out waiting for ${label}`);
    await sleep(20);
  }
}

// Short paths: a socket's path has to fit in 108 bytes.
function place() {
  const dir = tempDir("ccrc-t-");
  const home = path.join(dir, "h");
  fs.mkdirSync(home);
  return { dir, home, socket: path.join(dir, "run", "term.sock"), stateFile: path.join(dir, "term-host.json"), auditFile: path.join(dir, "audit.jsonl") };
}

async function startHost(o: Partial<TermHostOptions> = {}) {
  const p = place();
  const host = new TermHost({
    socket: p.socket,
    stateFile: p.stateFile,
    audit: new Audit(p.auditFile),
    env: { PATH: process.env.PATH, HOME: p.home, LANG: "C.UTF-8", PS1: "$ " },
    shell: { file: "/bin/bash", args: ["--noprofile", "--norc"] },
    codeRoot: "/opt/ccrc/versions/v0.0.0-test",
    ...o,
  });
  await host.listen();
  const c = new TermClient({ socket: p.socket, stateFile: p.stateFile, launch: "none" });
  assert.equal(await c.ensure(false), true);
  const audits = () =>
    fs.existsSync(p.auditFile)
      ? fs
          .readFileSync(p.auditFile, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Record<string, unknown>)
      : [];
  const stop = async () => {
    c.close();
    await host.quit("test");
  };
  hosts.push(stop);
  return { ...p, host, c, audits, stop };
}

// A test that fails midway leaves its host running, which would keep this file's process from ending.
const hosts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of hosts.splice(0)) await stop();
});

async function open(c: TermClient, cols = 80, rows = 24): Promise<TermInfo> {
  const a = await c.request({ t: "create", cwd: "/", cols, rows, device: "local" });
  assert.equal(a.error, undefined);
  return a.terminal!;
}

// What one window shows of a terminal: the replay and the output after it, acknowledged as it comes unless told not to.
function attach(c: TermClient, id: string, client: string, o: { cols?: number; rows?: number; ack?: boolean } = {}) {
  const w = { text: "", replay: undefined as string | undefined, received: 0, detached: false, exit: undefined as number | undefined };
  c.on("event", (e: HostEvent) => {
    if (!("id" in e) || e.id !== id) return;
    if (e.t === "exit") w.exit = e.code;
    if (!("client" in e) || e.client !== client) return;
    if (e.t === "detached") w.detached = true;
    if (e.t === "replay") {
      w.replay = e.data;
      w.text += e.data;
    }
    if (e.t === "data") {
      w.text += e.data;
      w.received += e.data.length;
      if (o.ack !== false) c.send({ t: "ack", id, client, chars: e.data.length });
    }
  });
  void c.request({ t: "attach", id, client, cols: o.cols ?? 80, rows: o.rows ?? 24, device: "local" });
  return w;
}

const type = (c: TermClient, id: string, line: string) => c.send({ t: "input", id, data: `${line}\r` });

test("a terminal's shell runs in a pseudo-terminal of the window's size, and a new size reaches it as SIGWINCH", async () => {
  const t = await startHost();
  const term = await open(t.c);
  const w = attach(t.c, term.id, "w1");
  await until(() => w.replay !== undefined, "the replay");
  type(t.c, term.id, "trap 'echo WINCH-$((1+1))' WINCH; stty size");
  await until(() => w.text.includes("24 80"), "stty size 24 80");
  t.c.send({ t: "resize", id: term.id, cols: 100, rows: 30 });
  await until(() => w.text.includes("WINCH-2"), "the WINCH trap");
  type(t.c, term.id, "stty size");
  await until(() => w.text.includes("30 100"), "stty size 30 100");
  const listed = (await t.c.request({ t: "list" })).terminals!;
  assert.deepEqual(
    listed.map((x) => [x.cols, x.rows, x.attached]),
    [[100, 30, true]],
  );
  await t.stop();
});

test("a window that attaches again gets the screen as it was: the alternate screen, the rows above and the cursor", async () => {
  const t = await startHost();
  const term = await open(t.c);
  const w1 = attach(t.c, term.id, "w1");
  await until(() => w1.replay !== undefined, "the replay");
  type(t.c, term.id, "for i in $(seq 1 40); do echo row-$i; done; echo NORMAL-$((2+3))");
  await until(() => w1.text.includes("NORMAL-5"), "the normal screen");
  type(t.c, term.id, "printf '\\e[?1049h\\e[H\\e[2J\\e[1;31mALT-TOP\\e[0m\\e[5;10HMIDDLE-%s\\e[3;4H' $((4*4)); sleep 30");
  await until(() => w1.text.includes("MIDDLE-16"), "the alternate screen");
  await sleep(100);

  const seen = (text: string) => {
    const term = new xterm.Terminal({ cols: 80, rows: 24, scrollback: 5000, allowProposedApi: true });
    const ser = new SerializeAddon();
    term.loadAddon(ser);
    return new Promise<{ type: string; x: number; y: number; active: string[]; normal: string[]; styled: string }>((resolve) =>
      term.write(text, () => {
        const rows = (b: typeof term.buffer.active) => Array.from({ length: b.length }, (_, i) => b.getLine(i)?.translateToString(true) ?? "").filter(Boolean);
        resolve({ type: term.buffer.active.type, x: term.buffer.active.cursorX, y: term.buffer.active.cursorY, active: rows(term.buffer.active), normal: rows(term.buffer.normal), styled: ser.serialize() });
      }),
    );
  };
  const w2 = attach(t.c, term.id, "w2");
  await until(() => w2.replay !== undefined && w1.detached, "the second window's replay");
  const before = await seen(w1.text);
  const after = await seen(w2.replay!);
  assert.equal(after.type, "alternate");
  assert.deepEqual([after.x, after.y], [3, 2]);
  assert.deepEqual(after, before);
  assert.ok(after.normal.includes("NORMAL-5") && after.normal.includes("row-1"));
  t.c.send({ t: "input", id: term.id, data: "\x03" });
  await t.stop();
});

test("output stops while the window lags far behind and goes on once it catches up", async () => {
  const t = await startHost();
  const term = await open(t.c);
  const w = attach(t.c, term.id, "w1", { ack: false });
  await until(() => w.replay !== undefined, "the replay");
  type(t.c, term.id, "yes 0123456789");
  await until(() => w.received > TERM_HIGH_CHARS, "output past the high mark");
  await sleep(300);
  const stopped = w.received;
  await sleep(300);
  assert.equal(w.received, stopped, "nothing comes while the window is behind");
  t.c.send({ t: "ack", id: term.id, client: "w1", chars: stopped });
  await until(() => w.received > stopped, "output again after the acknowledgement");
  t.c.send({ t: "input", id: term.id, data: "\x03" });
  type(t.c, term.id, "echo DONE-$((3*3))");
  let acked = stopped;
  await until(() => {
    if (w.received > acked) {
      t.c.send({ t: "ack", id: term.id, client: "w1", chars: w.received - acked });
      acked = w.received;
    }
    return w.text.includes("DONE-9");
  }, "the shell after ^C");
  await t.stop();
});

test("a shell that exits stays listed with its code until closed; closing hangs up a running one", async () => {
  const t = await startHost();
  const ended = await open(t.c);
  const w = attach(t.c, ended.id, "w1");
  await until(() => w.replay !== undefined, "the replay");
  type(t.c, ended.id, "exit 3");
  await until(() => w.exit === 3, "the exit code");
  await until(() => t.audits().some((a) => a.event === "terminal_close"), "the audit entry");
  const listed = (await t.c.request({ t: "list" })).terminals!;
  assert.equal(listed[0].exit?.code, 3);
  assert.equal((await t.c.request({ t: "restart", id: ended.id, cols: 80, rows: 24, device: "local" })).error, undefined, "a new shell under the same id");
  const running = await open(t.c);
  assert.equal((await t.c.request({ t: "kill", id: running.id, device: "phone" })).error, undefined);
  await until(() => t.audits().filter((a) => a.event === "terminal_close").length === 2, "the second close");
  const closes = t.audits().filter((a) => a.event === "terminal_close");
  assert.deepEqual(
    closes.map((a) => [a.id, a.by, a.exit, a.device]),
    [
      [ended.id, "exit", 3, undefined],
      [running.id, "user", 0, "phone"],
    ],
  );
  const left = (await t.c.request({ t: "list" })).terminals!;
  assert.deepEqual(
    left.map((x) => x.id),
    [ended.id],
  );
  await t.stop();
});

test("no more than TERM_MAX shells run at once", async () => {
  const t = await startHost();
  for (let i = 0; i < TERM_MAX; i++) await open(t.c);
  assert.equal((await t.c.request({ t: "create", cwd: "/", cols: 80, rows: 24, device: "local" })).error, "too_many");
  await t.stop();
});

test("a terminal no window shows ends after idleHours without input or output, and the host once it holds none", async () => {
  const t = await startHost({ idleHours: 0.3 / 3600, sweepMs: 50, emptyQuitMs: 1000 });
  assert.equal((await t.c.request({ t: "create", cwd: "/no/such/folder", cols: 80, rows: 24, device: "local" })).error, "bad_cwd");
  const term = await open(t.c);
  await until(() => t.audits().some((a) => a.event === "terminal_close"), "the idle close", 5000);
  assert.equal(t.audits().find((a) => a.event === "terminal_close")?.by, "idle");
  assert.equal(t.audits().find((a) => a.event === "terminal_close")?.id, term.id);
  await t.host.closed;
  assert.equal(fs.existsSync(t.stateFile), false, "the state file goes with the host");
  assert.equal(fs.existsSync(t.socket), false, "the socket too");
  t.c.close();
});

test("a terminal's shell is the user's login shell, without ccrc's, Claude Code's, Anthropic's or VS Code's variables", async () => {
  const p = place();
  fs.writeFileSync(path.join(p.home, ".bash_profile"), "PS1='$ '\n");
  const t = await startHost({
    shell: undefined,
    env: {
      PATH: process.env.PATH,
      HOME: p.home,
      SHELL: "/bin/bash",
      CCRC_STATE_DIR: "/x",
      CLAUDE_CODE_OAUTH_TOKEN: "token-for-test",
      CLAUDECODE: "1",
      ANTHROPIC_API_KEY: "key-for-test",
      VSCODE_IPC_HOOK_CLI: "/x.sock",
      INVOCATION_ID: "0123",
      XDG_RUNTIME_DIR: "/run/user/test",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/test/bus",
    },
  });
  const term = await open(t.c);
  const w = attach(t.c, term.id, "w1");
  await until(() => w.replay !== undefined, "the replay");
  const file = path.join(p.dir, "env.txt");
  type(t.c, term.id, `shopt -q login_shell && echo LOGIN-$((6*7)); env > ${file}; echo ENV-$((5*5))`);
  await until(() => w.text.includes("ENV-25"), "the environment");
  assert.ok(w.text.includes("LOGIN-42"), "a login shell");
  const env = Object.fromEntries(
    fs
      .readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
  assert.deepEqual(
    Object.keys(env).filter((k) => /^(CCRC_|CLAUDE|ANTHROPIC_|VSCODE_|INVOCATION_ID)/.test(k)),
    ["CCRC_TERMINAL"],
  );
  assert.equal(env.CCRC_TERMINAL, term.id);
  assert.equal(env.TERM, "xterm-256color");
  assert.equal(env.XDG_RUNTIME_DIR, "/run/user/test");
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, "unix:path=/run/user/test/bus");
  await t.stop();
});

test("the lock holds node-pty's binary for each platform it is built for, each installed only there", () => {
  const lock = JSON.parse(fs.readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8")) as { packages: Record<string, { optional?: boolean; os?: string[]; cpu?: string[] }> };
  const bins = Object.entries(lock.packages).filter(([k]) => /^node_modules\/@lydell\/node-pty-[a-z0-9]+-[a-z0-9]+$/.test(k));
  assert.deepEqual(bins.map(([k, v]) => [k.split("node-pty-")[1], v.optional, v.os, v.cpu]).sort(), [
    ["darwin-arm64", true, ["darwin"], ["arm64"]],
    ["darwin-x64", true, ["darwin"], ["x64"]],
    ["linux-arm64", true, ["linux"], ["arm64"]],
    ["linux-x64", true, ["linux"], ["x64"]],
    ["win32-arm64", true, ["win32"], ["arm64"]],
    ["win32-x64", true, ["win32"], ["x64"]],
  ]);
});

test("the runtime folder and the session bus go along even when the broker's environment lacks them", () => {
  const run = tempDir("ccrc-run-");
  fs.writeFileSync(path.join(run, "bus"), "");
  const uid = 4242;
  const env = shellEnv({ PATH: "/usr/bin", XDG_RUNTIME_DIR: run, CLAUDE_CONFIG_DIR: "/x" }, "a1b2c3d4e5f6", uid);
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, `unix:path=${run}/bus`);
  assert.equal(env.LANG, "C.UTF-8");
  assert.equal(env.CLAUDE_CONFIG_DIR, undefined);
  assert.equal(shellEnv({ PATH: "/usr/bin" }, "a1b2c3d4e5f6", uid).XDG_RUNTIME_DIR, undefined, "no folder that is not there");
});

test("the socket and the state file are the user's alone, a second host does not start, and the audit log holds no terminal content", async () => {
  const t = await startHost();
  assert.equal(fs.statSync(t.socket).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(t.socket)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(t.stateFile).mode & 0o777, 0o600);
  assert.deepEqual(readTermHostState(t.stateFile)?.pid, process.pid);
  assert.equal(liveTermHost(t.stateFile), undefined, "a pid whose command line is not a host's");
  await assert.rejects(new TermHost({ socket: t.socket, stateFile: path.join(t.dir, "other.json"), audit: new Audit(t.auditFile) }).listen(), HostRunning);
  const term = await open(t.c);
  const w = attach(t.c, term.id, "w1");
  await until(() => w.replay !== undefined, "the replay");
  type(t.c, term.id, "echo SECRET-$((7*6))-MARK");
  await until(() => w.text.includes("SECRET-42-MARK"), "the output");
  await t.c.request({ t: "rename", id: term.id, name: "build" });
  await t.c.request({ t: "kill", id: term.id, device: "local" });
  await until(() => t.audits().some((a) => a.event === "terminal_close"), "the close");
  const log = fs.readFileSync(t.auditFile, "utf8");
  assert.ok(!log.includes("SECRET") && !log.includes("build"), log);
  assert.deepEqual(
    t.audits().map((a) => Object.keys(a).filter((k) => k !== "signal").sort()),
    [
      ["cwd", "device", "event", "id", "shell", "ts"],
      ["by", "bytesIn", "bytesOut", "device", "durationSec", "event", "exit", "id", "ts"],
    ],
  );
  await t.stop();
});
