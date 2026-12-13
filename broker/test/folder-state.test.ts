import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { folderReach } from "../src/file-roots.ts";
import { folderReal, folderState, knownFolder, onPath, pathSlow, remoteMount } from "../src/sessions/folder-state.ts";
import { tempDir } from "./helpers.ts";

// Folders here are listed as sshfs mounts. A stat or realpath under one held by hold() waits until released, then
// answers or fails with the code given; one under "busy" takes BUSY_MS; reading the link named "flaky" fails, as when
// a link changes between lstat and readlink.
const root = fs.realpathSync(tempDir("ccrc-folder-state-"));
const back = path.join(root, "back");
const fails = path.join(root, "fails");
const busy = path.join(root, "busy");
const flaky = path.join(root, "flaky");
const BUSY_MS = 600;
for (const d of [path.join(back, "proj"), path.join(fails, "proj"), path.join(busy, "proj")]) fs.mkdirSync(d, { recursive: true });
fs.symlinkSync(path.join(back, "proj"), flaky);
const held = new Map<string, { gate: Promise<void>; code?: string }>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const under = (p: string, at: string) => p === at || p.startsWith(`${at}/`);

function hold(at: string, code?: string): () => void {
  let release!: () => void;
  held.set(at, { gate: new Promise<void>((r) => (release = r)), code });
  return () => {
    held.delete(at);
    release();
  };
}

// dir's state once it is not "slow", or "slow" when it still is after ms.
async function settled(dir: string, ms: number): Promise<string> {
  const end = Date.now() + ms;
  for (;;) {
    const state = await folderState(dir);
    if (state !== "slow" || Date.now() > end) return state;
    await sleep(50);
  }
}

const fsx = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
const readFileSync = fsx.readFileSync!;
fsx.readFileSync = (...a: unknown[]) => {
  const out = readFileSync(...a);
  if (a[0] !== "/proc/self/mountinfo") return out;
  const lines = [back, fails, busy].map((at, i) => `${9100 + i} 1 0:${91 + i} / ${at} rw,relatime shared:1 - fuse.sshfs host-a:/srv rw\n`).join("");
  return typeof out === "string" ? out + lines : Buffer.concat([out as Buffer, Buffer.from(lines)]);
};
const readlinkSync = fsx.readlinkSync!;
fsx.readlinkSync = (...a: unknown[]) => {
  if (a[0] === flaky) throw Object.assign(Error("EINVAL: invalid argument, readlink"), { code: "EINVAL" });
  return readlinkSync(...a);
};
const fsp = fs.promises as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
for (const name of ["stat", "realpath"]) {
  const orig = fsp[name]!;
  fsp[name] = async (...a: unknown[]) => {
    if (typeof a[0] === "string" && under(a[0], busy)) await sleep(BUSY_MS);
    const at = [back, fails].find((m) => typeof a[0] === "string" && under(a[0], m));
    const h = at ? held.get(at) : undefined;
    if (h) {
      await h.gate;
      if (h.code) throw Object.assign(Error(`${h.code}: held`), { code: h.code });
    }
    return orig(...a);
  };
}

test("a mount whose late call comes back with an answer answers again at once", async () => {
  const proj = path.join(back, "proj");
  const release = hold(back);
  assert.equal(await folderState(proj), "slow");
  const at = Date.now();
  assert.equal(await folderState(proj), "slow", "while the late call lasts");
  assert.ok(Date.now() - at < 1000, "without a call of its own");
  release();
  assert.equal(await settled(proj, 3000), "ok", "the late call came back: the mount answers");
});

test("a mount whose late call fails as a dead one does stays slow", async () => {
  const proj = path.join(fails, "proj");
  const release = hold(fails, "EIO");
  assert.equal(await folderState(proj), "slow");
  release();
  await sleep(100);
  assert.equal(await folderState(proj), "slow", "EIO after the limit is no answer");
});

test("a link that cannot be read on the way counts as not leading to a mount, with no error", () => {
  assert.equal(remoteMount(path.join(flaky, "x")), undefined);
  assert.doesNotThrow(() => knownFolder(flaky));
});

test("the folders above many paths are read once to tell their mount, and a folder's real path is read anew", async () => {
  const deep = path.join(root, "deep", ...Array.from({ length: 60 }, (_, i) => `d${i}`));
  fs.mkdirSync(deep, { recursive: true });
  fs.symlinkSync(path.join(back, "proj"), path.join(deep, "to-mount"));
  for (const d of ["swap-a", "swap-b"]) fs.mkdirSync(path.join(root, d));
  fs.symlinkSync(path.join(root, "swap-a"), path.join(root, "swap"));
  const lstatSync = fsx.lstatSync!;
  let calls = 0;
  fsx.lstatSync = (...a: unknown[]) => (calls++, lstatSync(...a));
  try {
    for (let i = 0; i < 50; i++) assert.equal(remoteMount(path.join(deep, `f${i}`)), undefined);
    assert.equal(remoteMount(path.join(deep, "to-mount", "x")), back);
  } finally {
    fsx.lstatSync = lstatSync;
  }
  assert.ok(calls < 300, `${calls} lstat calls`);
  assert.equal(remoteMount(path.join(root, "swap", "x")), undefined);
  fs.rmSync(path.join(root, "swap"));
  fs.symlinkSync(path.join(root, "swap-b"), path.join(root, "swap"));
  assert.deepEqual(await folderReal(path.join(root, "swap")), { state: "ok", real: path.join(root, "swap-b") });
});

test("a call's limit counts from its start, so calls waiting their turn on a busy mount that answers are not slow", async () => {
  const proj = path.join(busy, "proj");
  const at = Date.now();
  const states = await Promise.all([1, 2, 3, 4].map(() => folderState(proj)));
  assert.deepEqual(states, ["ok", "ok", "ok", "ok"], `after ${Date.now() - at} ms`);
  assert.equal(pathSlow(proj), false);
});

test("a call that throws as it starts fails alone, and its mount goes on answering", async () => {
  const proj = path.join(busy, "proj");
  await assert.rejects(
    onPath(proj, () => {
      throw Error("bad call");
    }),
    { message: "bad call" },
  );
  const at = Date.now();
  assert.equal(await folderState(proj), "ok");
  assert.ok(Date.now() - at < 1400, `the next call waited ${Date.now() - at} ms`);
  await sleep(1600);
  assert.equal(pathSlow(proj), false, "the mount is not taken for slow");
  assert.equal(await folderState(proj), "ok");
});

test("a folder on a mount that does not answer is slow to judge, and opens whole again once the mount answers", async () => {
  const proj = path.join(back, "proj");
  const release = hold(back);
  assert.equal(await folderReach(proj), "slow");
  assert.equal(pathSlow(proj), true, "known without a call");
  release();
  assert.equal(await settled(proj, 3000), "ok");
  assert.equal(pathSlow(proj), false);
  assert.equal(await folderReach(proj), "whole");
});
