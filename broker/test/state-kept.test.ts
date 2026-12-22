import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { checkCredentials, setCredentials } from "../src/auth.ts";
import { Leases } from "../src/lease.ts";
import { Store } from "../src/store.ts";
import { tempDir } from "./helpers.ts";

// A save of the running broker reads state.json, changes what it read and writes it back; one that read the file before
// a command's save and writes after it puts back the login the command replaced or ended.

const MAIN = new URL("../src/main.ts", import.meta.url).pathname;
const LEASE = { tokenHash: "00", device: "tablet", createdAt: 1, lastSeen: 1 };

async function loggedIn(dir = tempDir()): Promise<string> {
  const file = path.join(dir, "config", "state.json");
  const broker = new Store(file);
  await setCredentials(broker, "owner", "correct horse battery");
  broker.state.lease = LEASE;
  broker.save();
  return file;
}

// after runs right behind each of the next `times` saves of the file.
function behindSaves(t: TestContext, file: string, times: number, after: () => void): void {
  const rename = fs.renameSync;
  let left = times;
  t.mock.method(fs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
    rename(from, to);
    if (to === file && left-- > 0) after();
  });
}

test("a password set on the machine holds where broker saves put the old login back", async (t) => {
  const file = await loggedIn();
  const read = fs.readFileSync(file);
  behindSaves(t, file, 2, () => fs.writeFileSync(file, read));
  assert.equal(await setCredentials(new Store(file), "owner", "another horse battery", true), true);
  assert.equal(new Store(file).state.lease, undefined);
  assert.deepEqual(await checkCredentials(new Store(file), "owner", "another horse battery"), { ok: true });
});

test("a login the broker gives while a password is set on the machine ends with it", async (t) => {
  const file = await loggedIn();
  const broker = new Leases(new Store(file), 60);
  behindSaves(t, file, 1, () => void broker.issue("tablet"));
  await setCredentials(new Store(file), "owner", "another horse battery", true);
  assert.equal(new Store(file).state.lease, undefined);
});

test("a password that broker saves put back each time is not said to be set", async (t) => {
  const file = await loggedIn();
  const read = fs.readFileSync(file);
  behindSaves(t, file, Infinity, () => fs.writeFileSync(file, read));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let over = false;
  const refused = assert.rejects(setCredentials(new Store(file), "owner", "another horse battery", true), /systemctl --user stop ccrc/).finally(() => (over = true));
  while (!over) {
    await new Promise(setImmediate);
    t.mock.timers.tick(1000);
  }
  await refused;
});

// In the command's process: what the file held as it started is back behind each of its next PUT_BACK saves, and its
// waits are short.
const PUT_BACK = `data:text/javascript,${encodeURIComponent(`
import fs from "node:fs";
const file = process.env.CCRC_CONFIG_DIR + "/state.json";
const read = fs.readFileSync(file);
const rename = fs.renameSync;
let left = Number(process.env.PUT_BACK);
fs.renameSync = (from, to) => {
  rename(from, to);
  if (to === file && left-- > 0) fs.writeFileSync(file, read);
};
const wait = globalThis.setTimeout;
globalThis.setTimeout = (f, ms, ...rest) => wait(f, Math.min(ms, 20), ...rest);
`)}`;

for (const args of [["logout"], ["passkey", "reset", "--yes"]]) {
  test(`ccrc ${args[0]} ends a login that broker saves put back, and does not say so while they still do`, async () => {
    const dir = tempDir();
    const file = await loggedIn(dir);
    const run = (times: number) => {
      const env = { ...process.env, HOME: dir, CCRC_CONFIG_DIR: path.join(dir, "config"), CCRC_STATE_DIR: path.join(dir, "state"), CCRC_DATA_DIR: path.join(dir, "data"), PUT_BACK: String(times) };
      return spawnSync(process.execPath, ["--import", PUT_BACK, MAIN, ...args], { env, encoding: "utf8", input: "" });
    };
    const never = run(1_000_000);
    assert.deepEqual([never.status, /Remote login ended/.test(never.stdout), new Store(file).state.lease], [1, false, LEASE], never.stderr);
    assert.match(never.stderr, /systemctl --user stop ccrc/);
    const twice = run(2);
    assert.deepEqual([twice.status, /Remote login ended\./.test(twice.stdout), new Store(file).state.lease], [0, true, undefined], twice.stderr);
    assert.equal(new Store(file).state.user?.id, "owner");
  });
}
