import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { after, test } from "node:test";

// "dead" is listed as an sshfs mount that stops answering: a synchronous call under it holds the thread for HOLD_MS and
// is noted, an asynchronous one never answers.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-inbox-mount-")));
const dead = path.join(home, "dead");
const proj = path.join(dead, "proj");
const user = path.join(home, "settings.json");
fs.mkdirSync(path.join(proj, ".claude"), { recursive: true });
fs.writeFileSync(user, JSON.stringify({ crossSessionInbound: "accept" }));
fs.writeFileSync(path.join(proj, ".claude", "settings.local.json"), JSON.stringify({ crossSessionInbound: "hold" }));

const HOLD_MS = 500;
const held: string[] = [];
const restore: (() => void)[] = [];
const mounted = `9700 1 0:97 / ${dead} rw,nosuid,nodev,relatime shared:9700 - fuse.sshfs host-a:/srv rw,user_id=1000,group_id=1000\n`;
const onDead = (p: unknown) => typeof p === "string" && (p === dead || p.startsWith(`${dead}/`));
function hook(on: object, name: string, kind: "sync" | "promise"): void {
  const o = on as Record<string, (...a: unknown[]) => unknown>;
  const orig = o[name]!;
  o[name] = Object.assign(function (this: unknown, ...args: unknown[]): unknown {
    if (!onDead(args[0])) {
      const out = orig.apply(this, args);
      if (name !== "readFileSync" || args[0] !== "/proc/self/mountinfo") return out;
      return typeof out === "string" ? out + mounted : Buffer.concat([out as Buffer, Buffer.from(mounted)]);
    }
    if (kind === "promise") return new Promise(() => {});
    held.push(`${name} ${String(args[0])}`);
    const until = Date.now() + HOLD_MS;
    while (Date.now() < until);
    return orig.apply(this, args);
  }, orig);
  restore.push(() => (o[name] = orig));
}
for (const name of ["readFileSync", "openSync", "statSync", "existsSync", "lstatSync"]) hook(fs, name, "sync");
for (const name of ["open", "readFile", "stat", "lstat"]) hook(fs.promises, name, "promise");

after(() => {
  for (const r of restore.reverse()) r();
  fs.rmSync(home, { recursive: true, force: true });
});

const { inboundSetting } = await import("../src/sessions/inbox.ts");

test("a project's settings on a mount that stops answering count as unset, read without holding the broker", async () => {
  const delay = monitorEventLoopDelay({ resolution: 10 });
  delay.enable();
  const started = Date.now();
  assert.equal(await inboundSetting(user, proj), "accept");
  const took = Date.now() - started;
  const again = Date.now();
  assert.equal(await inboundSetting(user, proj), "accept");
  const tookAgain = Date.now() - again;
  delay.disable();
  assert.deepEqual(held, [], "no synchronous call reached the mount");
  assert.ok(took < 2500, `the first read took ${took} ms`);
  assert.ok(tookAgain < 500, `a read once the mount was slow took ${tookAgain} ms`);
  assert.ok(delay.max / 1e6 < HOLD_MS / 2, `the event loop was held ${Math.round(delay.max / 1e6)} ms`);
});
