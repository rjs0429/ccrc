import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { TermClient } from "../src/term/client.ts";
import type { HostEvent } from "../src/term/protocol.ts";
import { tempDir } from "./helpers.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fds(pid: number | "self"): string[] {
  return fs.readdirSync(`/proc/${pid}/fd`).flatMap((fd) => {
    try {
      return [fs.readlinkSync(`/proc/${pid}/fd/${fd}`)];
    } catch {
      return [];
    }
  });
}

// This test process stands for the broker, which never opens a pseudo-terminal itself; the host is a process of its
// own, started as the broker starts it.
test("only the host holds a terminal's master side: not the broker, what the broker starts, nor another terminal's shell", async () => {
  const dir = tempDir("ccrc-t-");
  const home = path.join(dir, "h");
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, ".bash_profile"), "PS1='$ '\n");
  const state = path.join(dir, "s");
  const env = { ...process.env, HOME: home, SHELL: "/bin/bash", CCRC_STATE_DIR: state, CCRC_CONFIG_DIR: path.join(dir, "c"), CCRC_DATA_DIR: path.join(dir, "d") };
  const log = path.join(state, "term-host.log");
  const c = new TermClient({ socket: path.join(dir, "run", "term.sock"), stateFile: path.join(state, "term-host.json"), logFile: log, launch: "direct", env });
  assert.equal(await c.ensure(true), true, fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "no log");
  try {
    const hostPid = c.hello!.pid;
    assert.notEqual(hostPid, process.pid);
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) ids.push((await c.request({ t: "create", cwd: "/", cols: 80, rows: 24, device: "local" })).terminal!.id);
    let text = "";
    c.on("event", (e: HostEvent) => {
      if ((e.t === "data" || e.t === "replay") && e.id === ids[1]) text += e.data;
    });
    await c.request({ t: "attach", id: ids[1], client: "w1", cols: 80, rows: 24, device: "local" });
    const file = path.join(dir, "fds.txt");
    c.send({ t: "input", id: ids[1], data: `ls -l /proc/$$/fd > ${file}; echo FDS-$((8*8))\r` });
    for (let i = 0; i < 500 && !text.includes("FDS-64"); i++) await sleep(20);
    assert.ok(text.includes("FDS-64"), text);
    const shell = fs.readFileSync(file, "utf8");
    assert.ok(!shell.includes("ptmx"), "the shell holds no master");
    assert.equal(new Set(shell.match(/\/dev\/pts\/\d+/g)).size, 1, "nor another terminal's side");
    assert.ok(!fds("self").includes("/dev/ptmx"), "the broker holds none");
    const child = spawnSync("sh", ["-c", "ls -l /proc/$$/fd"], { encoding: "utf8" });
    assert.ok(!child.stdout.includes("ptmx"), "nor what it starts");
    assert.ok(fds(hostPid).filter((f) => f === "/dev/ptmx").length >= 2, "the host holds them");
  } finally {
    await c.quit("test");
    c.close();
  }
});
