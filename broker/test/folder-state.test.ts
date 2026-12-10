import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { folderState, knownFolder, remoteMount } from "../src/sessions/folder-state.ts";
import { tempDir } from "./helpers.ts";

// Folders here are listed as sshfs mounts. A stat under one of them waits as `held` says for that mount, then answers or
// fails with the code given; reading the link named "flaky" fails, as when a link changes between lstat and readlink.
const root = fs.realpathSync(tempDir("ccrc-folder-state-"));
const back = path.join(root, "back");
const fails = path.join(root, "fails");
const flaky = path.join(root, "flaky");
for (const d of [path.join(back, "proj"), path.join(fails, "proj")]) fs.mkdirSync(d, { recursive: true });
fs.symlinkSync(path.join(back, "proj"), flaky);
const held = new Map<string, { ms: number; code?: string }>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const under = (p: string, at: string) => p === at || p.startsWith(`${at}/`);

const fsx = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
const readFileSync = fsx.readFileSync!;
fsx.readFileSync = (...a: unknown[]) => {
  const out = readFileSync(...a);
  if (a[0] !== "/proc/self/mountinfo") return out;
  const lines = [back, fails].map((at, i) => `${9100 + i} 1 0:${91 + i} / ${at} rw,relatime shared:1 - fuse.sshfs host-a:/srv rw\n`).join("");
  return typeof out === "string" ? out + lines : Buffer.concat([out as Buffer, Buffer.from(lines)]);
};
const readlinkSync = fsx.readlinkSync!;
fsx.readlinkSync = (...a: unknown[]) => {
  if (a[0] === flaky) throw Object.assign(Error("EINVAL: invalid argument, readlink"), { code: "EINVAL" });
  return readlinkSync(...a);
};
const fsp = fs.promises as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
const stat = fsp.stat!;
fsp.stat = async (...a: unknown[]) => {
  const at = [back, fails].find((m) => typeof a[0] === "string" && under(a[0], m));
  const h = at ? held.get(at) : undefined;
  if (h) {
    await sleep(h.ms);
    if (h.code) throw Object.assign(Error(`${h.code}: held`), { code: h.code });
  }
  return stat(...a);
};

test("a mount whose late call comes back with an answer answers again at once", async () => {
  const proj = path.join(back, "proj");
  held.set(back, { ms: 2000 });
  let at = Date.now();
  assert.equal(await folderState(proj), "slow");
  assert.ok(Date.now() - at < 1800, `the check took ${Date.now() - at} ms`);
  at = Date.now();
  assert.equal(await folderState(proj), "slow", "while the late call lasts");
  assert.ok(Date.now() - at < 100);
  held.delete(back);
  await sleep(700);
  assert.equal(await folderState(proj), "ok", "the late call came back: the mount answers");
});

test("a mount whose late call fails as a dead one does stays slow", async () => {
  const proj = path.join(fails, "proj");
  held.set(fails, { ms: 2000, code: "EIO" });
  assert.equal(await folderState(proj), "slow");
  held.delete(fails);
  await sleep(700);
  assert.equal(await folderState(proj), "slow", "EIO after the limit is no answer");
});

test("a link that cannot be read on the way counts as not leading to a mount, with no error", () => {
  assert.equal(remoteMount(path.join(flaky, "x")), undefined);
  assert.doesNotThrow(() => knownFolder(flaky));
});
