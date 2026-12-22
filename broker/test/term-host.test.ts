import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, test } from "node:test";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import xterm from "@xterm/headless";
import { Audit } from "../src/audit.ts";
import { TermClient } from "../src/term/client.ts";
import { shellEnv } from "../src/term/env.ts";
import { HostRunning, leftOut, TermHost, type TermHostOptions } from "../src/term/host.ts";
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

// The screen a window's text leads to, with the web app's character widths.
async function screenOf(text: string, cols = 80, rows = 24) {
  const s = new xterm.Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true });
  s.loadAddon(new Unicode11Addon());
  s.unicode.activeVersion = "11";
  await new Promise<void>((resolve) => s.write(text, resolve));
  const b = s.buffer.active;
  const core = (s as unknown as { _core: { buffer: { scrollTop: number; scrollBottom: number }; coreMouseService: { activeEncoding: string }; coreService: { isCursorHidden: boolean } } })._core;
  return {
    screen: b.type,
    cursor: [b.cursorX, b.cursorY],
    hidden: core.coreService.isCursorHidden,
    region: [core.buffer.scrollTop, core.buffer.scrollBottom],
    mouse: [s.modes.mouseTrackingMode, core.coreMouseService.activeEncoding],
    paste: s.modes.bracketedPasteMode,
    arrows: s.modes.applicationCursorKeysMode,
    origin: s.modes.originMode,
    rows: Array.from({ length: rows }, (_, y) => b.getLine(b.baseY + y)?.translateToString(true) ?? ""),
  };
}

test("a window that attaches again gets the screen's state too: the cursor's place and look, the mouse form, the scroll region", async () => {
  const t = await startHost();
  const bar = "\\e[24;1H\\e[42m" + "=".repeat(80) + "\\e[m";
  const programs: [string, string, Partial<Awaited<ReturnType<typeof screenOf>>>][] = [
    ["a bottom row as wide as the screen", `\\e[?1049h\\e[H\\e[2J${bar}\\e[1;1Hgit stat`, { cursor: [8, 0] }],
    ["a hidden cursor and SGR mouse reports", "\\e[?1049h\\e[2J\\e[?25l\\e[?1002h\\e[?1006hbusy", { hidden: true, mouse: ["drag", "SGR"] }],
    ["a row kept below a scroll region", "\\e[2J\\e[24;1Hprogress\\e[2;23r\\e[5;3H", { region: [1, 22], cursor: [2, 4] }],
    ["a place counted from the scroll region", "\\e[?1049h\\e[2J\\e[3;20r\\e[?6h\\e[4;5H", { origin: true, region: [2, 19], cursor: [4, 5] }],
    ["a row just filled", `\\e[2J\\e[7;1H${"x".repeat(80)}`, { cursor: [80, 6] }],
    ["emoji before a tab", "\\e[2J\\e[H✅.txt\\tb\\r\\n🚀🚀🚀🚀\\tc", { cursor: [17, 1] }],
  ];
  for (const [name, out, state] of programs) {
    const term = await open(t.c);
    const w1 = attach(t.c, term.id, "w1");
    await until(() => w1.text.includes("$ "), "the prompt");
    type(t.c, term.id, `clear; printf '${out}\\e]2;%s\\a' drawn; sleep 30`);
    await until(() => w1.text.includes("]2;drawn"), name);
    const live = await screenOf(w1.text);
    assert.deepEqual({ ...live, ...state }, live, name);
    const w2 = attach(t.c, term.id, "w2");
    await until(() => w2.replay !== undefined, "the second window's replay");
    assert.deepEqual(await screenOf(w2.replay!), live, name);
    // The web app's xterm keeps a cursor hidden before the replay hidden.
    assert.equal((await screenOf(`\x1b[?25l${w2.replay}`)).hidden, live.hidden, name);
    await t.c.request({ t: "kill", id: term.id, device: "local" });
  }
  await t.stop();
});

test("a replay goes without the screen's state when xterm's inside is not as known", async () => {
  const s = new xterm.Terminal({ cols: 80, rows: 24, allowProposedApi: true });
  assert.equal(leftOut(s), "\x1b[1;1H\x1b[?25h");
  const known = { buffer: { scrollTop: 0, scrollBottom: 23 }, coreMouseService: { activeEncoding: "DEFAULT" }, coreService: { isCursorHidden: false } };
  const outside = { cols: 80, rows: 24, modes: s.modes, buffer: s.buffer };
  assert.equal(leftOut({ ...outside, _core: known } as never), "\x1b[1;1H\x1b[?25h");
  for (const _core of [undefined, null, {}, { ...known, buffer: undefined }, { ...known, buffer: { scrollTop: 0 } }, { ...known, buffer: { scrollTop: 5, scrollBottom: 2 } }, { ...known, buffer: { scrollTop: 0, scrollBottom: 24 } }, { ...known, coreMouseService: {} }, { ...known, coreService: undefined }])
    assert.equal(leftOut({ ...outside, _core } as never), "", JSON.stringify(_core));
});

test("a restart starts the new shell on a plain screen below the rows of the one before, for the window shown too", async () => {
  const t = await startHost();
  for (const [name, last] of [
    ["a plain exit", "exit"],
    ["a program on the alternate screen", "printf '\\e[?1049h\\e[2J\\e[?25l\\e[?1h\\e[?1002h\\e[?1006h\\e[?2004h\\e[2;9r\\e[9;9H'; exit"],
    ["a sequence left open", "printf '\\e]2;title'; exit"],
  ]) {
    const term = await open(t.c);
    const w1 = attach(t.c, term.id, "w1");
    await until(() => w1.text.includes("$ "), "the prompt");
    type(t.c, term.id, "echo KEPT-$((3*3))");
    await until(() => w1.text.includes("KEPT-9"), "a row");
    type(t.c, term.id, last!);
    await until(() => w1.exit !== undefined, "the end");
    assert.equal((await t.c.request({ t: "restart", id: term.id, cols: 80, rows: 24, device: "local" })).error, undefined);
    type(t.c, term.id, "echo AGAIN-$((4*4))");
    await until(() => w1.text.includes("AGAIN-16"), "the new shell");
    await sleep(200);
    const w2 = attach(t.c, term.id, "w2");
    await until(() => w2.replay !== undefined, "the replay");
    const live = await screenOf(w1.text);
    assert.deepEqual(await screenOf(w2.replay!), live, name);
    assert.deepEqual([live.screen, live.hidden, live.region, live.mouse, live.arrows, live.origin], ["normal", false, [0, 23], ["none", "DEFAULT"], false, false], name);
    const at = (what: string) => live.rows.findIndex((r) => r.startsWith(what));
    assert.ok(at("KEPT-9") >= 0 && at("KEPT-9") < at("AGAIN-16"), `${name}: ${JSON.stringify(live.rows.filter(Boolean))}`);
    await t.c.request({ t: "kill", id: term.id, device: "local" });
  }
  await t.stop();
});

test("the list follows a shell that sets no title into another folder and program, and a title set again sends none", async () => {
  const t = await startHost();
  const lists: TermInfo[][] = [];
  t.c.on("event", (e: HostEvent) => e.t === "list" && lists.push(e.terminals));
  const term = await open(t.c);
  const w = attach(t.c, term.id, "w1");
  await until(() => w.replay !== undefined, "the replay");
  const listed = () => lists.at(-1)?.find((x) => x.id === term.id);
  type(t.c, term.id, "cd /tmp");
  await until(() => listed()?.cwd === "/tmp", "the folder listed", 1000);
  assert.equal(listed()?.startCwd, "/");
  type(t.c, term.id, "sleep 5");
  await until(() => listed()?.program === "sleep", "the program listed", 1000);
  t.c.send({ t: "input", id: term.id, data: "\x03" });
  await until(() => listed()?.program === "/bin/bash", "the shell in front again", 1000);
  type(t.c, term.id, "printf '\\e]0;SAME\\a'");
  await until(() => listed()?.title === "SAME", "the title");
  await sleep(500);
  const before = lists.length;
  type(t.c, term.id, "printf '\\e]0;SAME\\a'; printf '\\e]0;SAME\\a'; printf '\\e]0;SAME\\a'");
  await sleep(800);
  assert.ok(lists.length - before <= 1, `${lists.length - before} lists`);
  await t.stop();
});

test("a terminal opened or restarted stands in the folder it was given, with no program named, until its shell writes", async () => {
  const start = fs.realpathSync(tempDir("ccrc-cwd-"));
  assert.notEqual(start, process.cwd());
  const t = await startHost({ shell: { file: "/bin/sh", args: ["-c", "exit 3"] } });
  let listed: TermInfo[] = [];
  t.c.on("event", (e: HostEvent) => e.t === "list" && (listed = e.terminals));
  const opened: TermInfo[] = [];
  for (let i = 0; i < TERM_MAX; i++) opened.push((await t.c.request({ t: "create", cwd: start, cols: 80, rows: 24, device: "local" })).terminal!);
  assert.deepEqual(
    opened.map((x) => [x.cwd, x.program]),
    opened.map(() => [start, undefined]),
  );
  await until(() => listed.length === TERM_MAX && listed.every((x) => x.exit), "every shell ended");
  for (const x of opened) assert.equal((await t.c.request({ t: "restart", id: x.id, cols: 80, rows: 24, device: "local" })).terminal?.cwd, start);
  assert.deepEqual(
    t.audits()
      .filter((a) => a.event === "terminal_open" && a.restart)
      .map((a) => a.cwd),
    opened.map(() => start),
    "each restart starts where it was opened",
  );
  await t.stop();
});

test("a restart starts in the folder the list names, which an ended shell named last, or home once that is gone", async (tt) => {
  const [a, b] = [tempDir("ccrc-cwd-"), tempDir("ccrc-cwd-")].map((d) => fs.realpathSync(d));
  const named = path.join(tempDir("ccrc-osc-"), "folder");
  fs.writeFileSync(named, b);
  const script = `if [ -e '${named}' ]; then printf '\\033]7;file://laptop%s\\007' "$(cat '${named}')"; rm '${named}'; fi; exit 3`;
  const t = await startHost({ shell: { file: "/bin/sh", args: ["-c", script] } });
  const home = process.env.HOME;
  process.env.HOME = t.home;
  tt.after(() => (home === undefined ? delete process.env.HOME : (process.env.HOME = home)));
  let listed: TermInfo[] = [];
  let exits = 0;
  t.c.on("event", (e: HostEvent) => {
    if (e.t === "list") listed = e.terminals;
    if (e.t === "exit") exits++;
  });
  const ended = (n: number, cwd: string) => until(() => exits === n && listed[0]?.exit !== undefined && listed[0].cwd === cwd, `shell ${n} ended, listed in ${cwd}`);
  const term = (await t.c.request({ t: "create", cwd: a, cols: 80, rows: 24, device: "local" })).terminal!;
  const restart = async () => (await t.c.request({ t: "restart", id: term.id, cols: 80, rows: 24, device: "local" })).terminal?.cwd;

  await ended(1, b);
  assert.equal(await restart(), b);
  await ended(2, b);
  fs.rmSync(b, { recursive: true });
  assert.equal(await restart(), t.home);
  await ended(3, t.home);
  assert.deepEqual(
    t.audits()
      .filter((x) => x.event === "terminal_open" && x.restart)
      .map((x) => x.cwd),
    [b, t.home],
  );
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

test("output asking for billions of lines, tab moves or repeats reaches the headless terminal and the window cut to the screen", async () => {
  const t = await startHost();
  const term = await open(t.c);
  const w = attach(t.c, term.id, "w1");
  await until(() => w.replay !== undefined, "the replay");
  const big = [..."bLMSTIZ"].map((f) => `\\033[2147483647${f}`).join("");
  type(t.c, term.id, `printf 'x${big}'; echo DONE-$((1+1))`);
  await until(() => w.text.includes("DONE-2"), "the line after it");
  assert.ok(w.text.includes("x\x1b[1920b"));
  for (const f of "LMST") assert.ok(w.text.includes(`\x1b[24${f}`), f);
  for (const f of "IZ") assert.ok(w.text.includes(`\x1b[80${f}`), f);
  assert.ok(!w.text.includes("\x1b[2147483647"));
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

test("ended terminals count toward TERM_MAX: one more removes the one that ended longest ago, those a window shows last", async () => {
  const t = await startHost();
  const exits: string[] = [];
  t.c.on("event", (e: HostEvent) => e.t === "exit" && exits.push(e.id));
  const first: TermInfo[] = [];
  for (let i = 0; i < TERM_MAX; i++) first.push(await open(t.c));
  const w = attach(t.c, first[0].id, "w1");
  await until(() => w.replay !== undefined, "the replay");
  for (const x of first) {
    type(t.c, x.id, "exit");
    await until(() => exits.includes(x.id), "the exit");
  }
  const ids = async () => (await t.c.request({ t: "list" })).terminals!.map((x) => x.id);
  const later: TermInfo[] = [];
  for (let i = 1; i < TERM_MAX; i++) {
    later.push(await open(t.c));
    assert.deepEqual(await ids(), [first[0].id, ...first.slice(i + 1).map((x) => x.id), ...later.map((x) => x.id)]);
  }
  assert.equal(w.detached, false);
  later.push(await open(t.c));
  assert.deepEqual(await ids(), later.map((x) => x.id), "the one a window shows goes once no other ended one is left");
  await until(() => w.detached, "the window told");
  assert.equal((await t.c.request({ t: "create", cwd: "/", cols: 80, rows: 24, device: "local" })).error, "too_many");
  await t.stop();
});

test("two hosts started at once on one socket: the one left without it ends and the other stays reachable", async () => {
  const p = place();
  const files = ["a", "b"].map((n) => path.join(p.dir, `term-host-${n}.json`));
  const both = files.map(
    (stateFile) =>
      new TermHost({ socket: p.socket, stateFile, audit: new Audit(p.auditFile), env: { PATH: process.env.PATH, HOME: p.home }, shell: { file: "/bin/bash", args: ["--noprofile", "--norc"] }, emptyQuitMs: 1500 }),
  );
  hosts.push(async () => void (await Promise.all(both.map((h) => h.quit("test")))));
  await Promise.all(both.map((h) => h.listen()));
  const c = new TermClient({ socket: p.socket, stateFile: p.stateFile, launch: "none" });
  assert.equal(await c.ensure(false), true);
  await open(c);
  await Promise.race(both.map((h) => h.closed));
  c.close();
  assert.ok(fs.existsSync(p.socket), "the socket of the host that stays");
  const again = new TermClient({ socket: p.socket, stateFile: p.stateFile, launch: "none" });
  assert.equal(await again.ensure(false), true);
  assert.equal((await again.request({ t: "list" })).terminals?.length, 1);
  again.close();
});

test("a scope systemd-run cannot make is tried again without its property, then as a plain child; a slow one gets no second host", async () => {
  const p = place();
  const bin = path.join(p.dir, "bin");
  fs.mkdirSync(bin);
  const calls = path.join(p.dir, "calls");
  const fake = (body: string) => fs.writeFileSync(path.join(bin, "systemd-run"), `#!/bin/sh\necho "$$ $*" >> '${calls}'\n${body}\n`, { mode: 0o755 });
  const run = `while [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"`;
  const said: string[] = [];
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: p.home, CCRC_STATE_DIR: p.dir, CCRC_CONFIG_DIR: p.dir, CCRC_DATA_DIR: p.dir };
  const start = async (startWaitMs?: number) => {
    fs.rmSync(calls, { force: true });
    const c = new TermClient({ socket: p.socket, stateFile: p.stateFile, logFile: path.join(p.dir, "host.log"), unit: "t-term", env, log: (l) => said.push(l), ...(startWaitMs ? { startWaitMs } : {}) });
    const up = await c.ensure(true);
    const lines = fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n") : [];
    if (up) await c.quit("test");
    c.close();
    return { up, lines };
  };

  fake(`case " $* " in *" -p "*) exit 1;; esac\n${run}`);
  const older = await start();
  assert.equal(older.up, true);
  assert.equal(older.lines.length, 2);
  assert.match(older.lines[0], / --user --scope --collect --quiet -p OOMPolicy=continue --unit=t-term-[0-9a-f]{6} -- /);
  assert.doesNotMatch(older.lines[1], / -p /);
  assert.deepEqual(said, []);

  fake("exit 1");
  const none = await start();
  assert.deepEqual([none.up, none.lines.length], [true, 2]);
  assert.match(said.join("\n"), /systemd-run did not start the terminal host/);

  said.length = 0;
  fake("exec sleep 5");
  const slow = await start(800);
  assert.deepEqual([slow.up, slow.lines.length, said], [false, 1, []]);
  process.kill(Number(slow.lines[0].split(" ")[0]));
  assert.equal(fs.existsSync(p.socket), false, "no host was started beside it");
});

test("each line a host writes starts with the time and its pid: started, finding one already there, or stopping on an error", async () => {
  const p = place();
  const log = path.join(p.dir, "host.log");
  const env = { PATH: process.env.PATH, HOME: p.home, CCRC_STATE_DIR: p.dir, CCRC_CONFIG_DIR: p.dir, CCRC_DATA_DIR: p.dir };
  const c = new TermClient({ socket: p.socket, stateFile: p.stateFile, logFile: log, launch: "direct", env });
  assert.equal(await c.ensure(true), true, fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "no log");
  const pid = c.hello!.pid;
  const entry = path.join(import.meta.dirname, "..", "src", "term", "main.ts");
  const host = (socket: string) => spawnSync(process.execPath, [entry, "term-host"], { env: { ...env, CCRC_TERM_SOCKET: socket }, encoding: "utf8", timeout: 10_000 });
  const second = host(p.socket);
  const notSocket = path.join(p.dir, "other", "term.sock");
  fs.mkdirSync(path.dirname(notSocket), { mode: 0o700 });
  fs.writeFileSync(notSocket, "");
  const failed = host(notSocket);
  await c.quit("test");
  c.close();

  const stamp = (who: number) => new RegExp(`^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z \\[${who}\\] `);
  const started = fs.readFileSync(log, "utf8").split("\n")[0];
  assert.match(started, stamp(pid));
  assert.match(started, /term-host: pid \d+ on /);
  assert.equal(second.status, 0);
  assert.match(second.stdout, stamp(second.pid!));
  assert.match(second.stdout, /term-host: a terminal host already answers on /);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, stamp(failed.pid!));
  assert.match(failed.stderr, /stopping on an exception nothing caught: .*is there and is not a socket/);
});

test("a host that quits holding an ended terminal leaves no timer behind", async () => {
  const t = await startHost({ emptyQuitMs: 600_000 });
  const term = await open(t.c);
  const w = attach(t.c, term.id, "w1");
  await until(() => w.replay !== undefined, "the replay");
  type(t.c, term.id, "exit 4");
  await until(() => w.exit === 4, "the exit");
  await t.stop();
  assert.equal((t.host as unknown as { emptyTimer?: NodeJS.Timeout }).emptyTimer, undefined);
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

test("the time a machine sleeps does not count toward idleHours: the clock jumps on, the host's own ticks do not", async (tt) => {
  const t = await startHost({ idleHours: 1, sweepMs: 50 });
  const term = await open(t.c);
  const w = attach(t.c, term.id, "w1");
  await until(() => w.text.includes("$ "), "the prompt");
  t.c.send({ t: "detach", id: term.id, client: "w1" });
  await sleep(200);
  const now = Date.now;
  tt.mock.method(Date, "now", () => now() + 5 * 3600_000);
  await sleep(300);
  assert.deepEqual(t.audits().filter((a) => a.event === "terminal_close"), []);
  const listed = (await t.c.request({ t: "list" })).terminals!;
  assert.deepEqual(listed.map((x) => [x.id, x.attached, x.exit]), [[term.id, false, undefined]]);
  assert.ok(now() - listed[0]!.activeAt < 60_000);
  const tick = performance.now.bind(performance);
  tt.mock.method(performance, "now", () => tick() + 3600_000);
  await until(() => t.audits().some((a) => a.event === "terminal_close"), "the idle close", 5000);
  await t.stop();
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

test("a linked socket folder is refused with its target untouched, and only a socket left by a host that is gone is replaced", async () => {
  const p = place();
  const audit = new Audit(p.auditFile);
  const target = tempDir("ccrc-to-");
  fs.chmodSync(target, 0o755);
  const linked = path.join(p.dir, "ln");
  fs.symlinkSync(target, linked);
  await assert.rejects(new TermHost({ socket: path.join(linked, "term.sock"), stateFile: p.stateFile, audit }).listen(), /must be a folder owned by this user/);
  assert.equal(fs.statSync(target).mode & 0o777, 0o755, "the link's target keeps its mode");

  const own = path.join(p.dir, "own");
  fs.mkdirSync(own);
  fs.chmodSync(own, 0o755);
  const file = path.join(own, "term.sock");
  fs.writeFileSync(file, "notes");
  await assert.rejects(new TermHost({ socket: file, stateFile: p.stateFile, audit }).listen(), /not a socket/);
  assert.equal(fs.readFileSync(file, "utf8"), "notes", "a file where the socket goes stays");
  assert.equal(fs.statSync(own).mode & 0o777, 0o700, "a folder of this user's is closed to others");

  fs.rmSync(file);
  spawnSync(process.execPath, ["-e", "require('node:net').createServer().listen(process.argv[1], () => process.kill(process.pid, 'SIGKILL'))", file]);
  assert.ok(fs.lstatSync(file).isSocket(), "a socket nothing answers on");
  const host = new TermHost({ socket: file, stateFile: p.stateFile, audit });
  hosts.push(() => host.quit("test"));
  await host.listen();
  const c = new TermClient({ socket: file, stateFile: p.stateFile, launch: "none" });
  assert.equal(await c.ensure(false), true, "the host answers on it");
  c.close();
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
