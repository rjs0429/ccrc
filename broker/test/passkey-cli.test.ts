import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Passkeys } from "../src/passkeys.ts";
import { Store, type StoredLease } from "../src/store.ts";
import { Authenticator } from "./authenticator.ts";
import { tempDir } from "./helpers.ts";

const MAIN = new URL("../src/main.ts", import.meta.url).pathname;
const ORIGIN = "https://laptop.example.ts.net";

function ccrc(dir: string, ...args: string[]) {
  return command(dir, "passkey", ...args);
}

function command(dir: string, ...args: string[]) {
  const env = { ...process.env, HOME: dir, CCRC_CONFIG_DIR: path.join(dir, "config"), CCRC_STATE_DIR: path.join(dir, "state"), CCRC_DATA_DIR: path.join(dir, "data"), CCRC_LINK_SOCKET: path.join(dir, "link.sock") };
  return spawnSync(process.execPath, [MAIN, ...args], { env, encoding: "utf8", input: "" });
}

function withPasskeys(n: number): { dir: string; keys: Passkeys } {
  const dir = tempDir();
  const keys = new Passkeys(path.join(dir, "config", "passkeys.json"));
  const lease = { tokenHash: "aa", device: "phone", createdAt: 0, lastSeen: 0 };
  for (let i = 0; i < n; i++) {
    const a = new Authenticator();
    keys.register(lease, a.create(keys.registerOptions(lease, { origin: ORIGIN, rpId: "laptop.example.ts.net" }, "owner"), ORIGIN), "phone");
  }
  return { dir, keys };
}

test("ccrc passkey lists the passkeys, removes one by the start of its id, and resets them all", () => {
  const { dir, keys } = withPasskeys(2);
  const [first, second] = keys.list();
  const list = ccrc(dir, "list");
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, new RegExp(`${first.id.slice(0, 12)}  phone for laptop.example.ts.net`));
  const removed = ccrc(dir, "remove", second.id.slice(0, 10));
  assert.equal(removed.status, 0, removed.stderr);
  assert.deepEqual(
    keys.list().map((p) => p.id),
    [first.id],
  );
  assert.equal(ccrc(dir, "remove", "zzzz").status, 1);
  const asked = ccrc(dir, "reset");
  assert.equal(asked.status, 1, "without a terminal it asks for --yes");
  assert.match(asked.stderr, /--yes/);
  const reset = ccrc(dir, "reset", "--yes");
  assert.equal(reset.status, 0, reset.stderr);
  assert.match(reset.stdout, /Removed 1 passkey\./);
  assert.deepEqual(keys.list(), []);
  assert.match(ccrc(dir).stdout, /No passkeys/);
  const audit = fs.readFileSync(path.join(dir, "state", "audit.jsonl"), "utf8");
  assert.match(audit, /"event":"passkey_removed"/);
  assert.match(audit, /"event":"passkey_reset"/);
  assert.equal(ccrc(dir, "add").status, 1);
});

test("ccrc passkey remove ends the remote login its device holds or confirmed, and reset ends any", () => {
  const dir = tempDir();
  const keys = new Passkeys(path.join(dir, "config", "passkeys.json"));
  const made = { tokenHash: "aa", device: "phone", createdAt: 0, lastSeen: 0 };
  const ids: Record<string, string> = {};
  for (const device of ["phone", "tablet", "laptop2"]) {
    const a = new Authenticator();
    ids[device] = keys.register(made, a.create(keys.registerOptions(made, { origin: ORIGIN, rpId: "laptop.example.ts.net" }, "owner"), ORIGIN), device).id;
  }
  const file = path.join(dir, "config", "state.json");
  const login = (lease: Partial<StoredLease>) => {
    const store = new Store(file);
    store.state.lease = { tokenHash: "bb", device: "tablet", createdAt: 1, lastSeen: 1, ...lease };
    store.save();
  };
  const leaseNow = () => new Store(file).state.lease;

  login({ device: "tablet", verifiedBy: "tablet" });
  let r = ccrc(dir, "remove", ids.phone.slice(0, 12));
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /Remote login ended/);
  assert.equal(leaseNow()?.device, "tablet", "another device's passkey");
  r = ccrc(dir, "remove", ids.tablet.slice(0, 12));
  assert.match(r.stdout, /Remote login ended\./);
  assert.equal(leaseNow(), undefined, "the passkey of the device logged in");

  login({ device: "tablet", verifiedBy: "laptop2" });
  r = ccrc(dir, "remove", ids.laptop2.slice(0, 12));
  assert.match(r.stdout, /Remote login ended\./);
  assert.equal(leaseNow(), undefined, "the passkey of the device that confirmed the login");

  login({ device: "phone" });
  r = ccrc(dir, "reset", "--yes");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Removed 0 passkeys\.\nRemote login ended\./);
  assert.equal(leaseNow(), undefined);
  assert.doesNotMatch(ccrc(dir, "reset", "--yes").stdout, /Remote login ended/, "no login left to end");
});

test("ccrc passkey remove ends the remote login the passkey confirmed on another device, as one synced there does", () => {
  const dir = tempDir();
  const keys = new Passkeys(path.join(dir, "config", "passkeys.json"));
  const made = { tokenHash: "aa", device: "phone", createdAt: 0, lastSeen: 0 };
  const a = new Authenticator();
  const id = keys.register(made, a.create(keys.registerOptions(made, { origin: ORIGIN, rpId: "laptop.example.ts.net" }, "owner"), ORIGIN), "phone").id;
  const store = new Store(path.join(dir, "config", "state.json"));
  store.state.lease = { tokenHash: "bb", device: "tablet", createdAt: 1, lastSeen: 1, verifiedAt: 1, verifiedBy: "tablet", verifiedWith: id };
  store.save();
  const r = ccrc(dir, "remove", id.slice(0, 12));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Remote login ended\./);
  assert.equal(new Store(path.join(dir, "config", "state.json")).state.lease, undefined);
});

test("ccrc passkey reset empties a file that cannot be read", () => {
  const dir = tempDir();
  fs.mkdirSync(path.join(dir, "config"), { recursive: true });
  fs.writeFileSync(path.join(dir, "config", "passkeys.json"), "{ broken");
  assert.equal(ccrc(dir, "list").status, 1);
  const reset = ccrc(dir, "reset", "--yes");
  assert.equal(reset.status, 0, reset.stderr);
  assert.match(reset.stdout, /could not be read/);
  assert.equal(ccrc(dir, "list").status, 0);
});

test("without a login file it can read, a command that ends the remote login says that a phone may still be logged in", () => {
  for (const args of [["logout"], ["passkey", "reset", "--yes"]]) {
    const { dir, keys } = withPasskeys(1);
    const none = command(dir, ...args);
    assert.deepEqual([none.status, none.stderr], [0, ""], "no broker runs that could know a login");

    fs.writeFileSync(path.join(dir, "link.sock"), "");
    const gone = command(dir, ...args);
    assert.equal(gone.status, 1, gone.stdout);
    assert.doesNotMatch(gone.stdout, /No remote login|Remote login ended/);
    assert.match(gone.stderr, /there is no .*state\.json, but the running broker may still keep a phone logged in; run ccrc passwd/);

    const file = path.join(dir, "config", "state.json");
    fs.writeFileSync(file, '{"user": ');
    const broken = command(dir, ...args);
    assert.equal(broken.status, 1, broken.stdout);
    assert.match(broken.stderr, /state\.json cannot be read \(not valid JSON at line 1, column 10\), so a phone may still be logged in; run ccrc passwd/);
    assert.equal(fs.readFileSync(file, "utf8"), '{"user": ', "left as it is");
    if (args[0] === "passkey") assert.deepEqual(keys.list(), [], "the passkeys go either way");
  }
});
