import { test } from "node:test";
import assert from "node:assert/strict";
import { LoginGone, checkCredentials, credentialsWatch, hashPassword, setCredentials } from "../src/auth.ts";
import { Store } from "../src/store.ts";
import path from "node:path";
import { tempDir, tempStore } from "./helpers.ts";

test("login is refused until credentials are set", async () => {
  assert.deepEqual(await checkCredentials(tempStore(), "owner", "whatever-pass"), { ok: false, reason: "not_configured" });
});

test("only the right ID and password pass", async () => {
  const store = tempStore();
  await setCredentials(store, "owner", "correct horse battery");
  assert.deepEqual(await checkCredentials(store, "owner", "correct horse battery"), { ok: true });
  assert.equal((await checkCredentials(store, "owner", "wrong password!")).ok, false);
  assert.equal((await checkCredentials(store, "intruder", "correct horse battery")).ok, false);
});

test("five failures lock the login, and the lock grows", async () => {
  const store = tempStore();
  await setCredentials(store, "owner", "correct horse battery");
  const t0 = 1_000_000;
  for (let i = 0; i < 4; i++) assert.equal((await checkCredentials(store, "owner", "nope-nope-nope", t0)).ok, false);
  const fifth = await checkCredentials(store, "owner", "nope-nope-nope", t0);
  assert.deepEqual(fifth, { ok: false, reason: "locked", retryAfterSec: 300 });

  const whileLocked = await checkCredentials(store, "owner", "correct horse battery", t0 + 60_000);
  assert.equal(whileLocked.ok === false && whileLocked.reason, "locked");

  const sixth = await checkCredentials(store, "owner", "nope-nope-nope", t0 + 301_000);
  assert.deepEqual(sixth, { ok: false, reason: "locked", retryAfterSec: 600 });

  assert.deepEqual(await checkCredentials(store, "owner", "correct horse battery", t0 + 902_000), { ok: true });
  assert.deepEqual(store.state.lockout, { failures: 0, lockedUntil: 0 });
});

test("wrong logins sent at once each count, and the right password is then locked out", async () => {
  const store = tempStore();
  await setCredentials(store, "owner", "correct horse battery");
  const t0 = 2_000_000;
  const tries = await Promise.all(Array.from({ length: 12 }, (_, i) => checkCredentials(store, "owner", `nope-nope-${i}`, t0)));
  assert.ok(tries.every((r) => !r.ok));
  assert.equal(store.state.lockout.failures, 12);
  assert.ok(store.state.lockout.lockedUntil > t0);
  const right = await checkCredentials(store, "owner", "correct horse battery", t0 + 1000);
  assert.equal(right.ok === false && right.reason, "locked");
});

test("past the line of checks a login is refused at once, without a check", async () => {
  const store = tempStore();
  await setCredentials(store, "owner", "correct horse battery");
  const t0 = 3_000_000;
  const answered: number[] = [];
  const tries = Array.from({ length: 20 }, (_, i) => checkCredentials(store, "owner", `nope-nope-${i}`, t0).finally(() => answered.push(i)));
  const first = await Promise.race(tries);
  assert.deepEqual(first, { ok: false, reason: "locked", retryAfterSec: 3600 }, "a try past the line answers before any check ends, with the lock the failures counted make");
  const all = await Promise.all(tries);
  assert.deepEqual(answered.slice(0, 12).sort((a, b) => a - b), Array.from({ length: 12 }, (_, i) => i + 8));
  assert.equal(all.filter((r) => !r.ok && r.reason === "locked" && r.retryAfterSec === 3600).length, 20);
  assert.equal(store.state.lockout.failures, 20);
});

test("the right password clears the failures before it, not those of tries waiting behind it", async () => {
  const store = tempStore();
  await setCredentials(store, "owner", "correct horse battery");
  const t0 = 4_000_000;
  await checkCredentials(store, "owner", "nope-nope-nope", t0);
  const [right, ...wrong] = await Promise.all([
    checkCredentials(store, "owner", "correct horse battery", t0),
    checkCredentials(store, "owner", "nope-nope-1", t0),
    checkCredentials(store, "owner", "nope-nope-2", t0),
  ]);
  assert.deepEqual(right, { ok: true });
  assert.deepEqual(wrong, [
    { ok: false, reason: "invalid" },
    { ok: false, reason: "invalid" },
  ]);
  assert.deepEqual(store.state.lockout, { failures: 2, lockedUntil: 0 });
});

test("lockout survives a restart", async () => {
  const file = path.join(tempDir(), "state.json");
  const store = new Store(file);
  await setCredentials(store, "owner", "correct horse battery");
  for (let i = 0; i < 5; i++) await checkCredentials(store, "owner", "nope-nope-nope", 5_000);
  const reopened = new Store(file);
  const r = await checkCredentials(reopened, "owner", "correct horse battery", 6_000);
  assert.equal(r.ok === false && r.reason, "locked");
});

test("weak IDs and short passwords are rejected", async () => {
  const store = tempStore();
  await assert.rejects(setCredentials(store, "a", "long enough password"));
  await assert.rejects(setCredentials(store, "owner name", "long enough password"));
  await assert.rejects(setCredentials(store, "owner", "short"));
  assert.equal(store.state.user, undefined);
});

test("a password set on the machine ends the remote login in the same save; one set from the phone keeps it", async () => {
  const file = path.join(tempDir(), "state.json");
  const lease = { tokenHash: "00", device: "tablet", createdAt: 1, lastSeen: 1 };
  const store = new Store(file);
  assert.equal(await setCredentials(store, "owner", "correct horse battery", true), false, "no login to end");
  store.state.lease = lease;
  store.save();
  assert.equal(await setCredentials(store, "owner", "another horse battery", false, "00"), false);
  assert.deepEqual(new Store(file).state.lease, lease, "as the phone's /api/password");
  assert.equal(await setCredentials(store, "owner", "a third horse battery", true), true);
  const saved = new Store(file).state;
  assert.deepEqual([saved.lease, (await checkCredentials(new Store(file), "owner", "a third horse battery")).ok], [undefined, true], "as `ccrc passwd`");
});

test("a new password holds though the store is read again while it is hashed", async () => {
  const file = path.join(tempDir(), "state.json");
  const broker = new Store(file);
  await setCredentials(broker, "owner", "correct horse battery");
  const change = setCredentials(broker, "owner", "another horse battery");
  broker.reload();
  await change;
  assert.deepEqual(await checkCredentials(new Store(file), "owner", "another horse battery"), { ok: true });
});

test("a change from the phone whose login `ccrc passwd` ended meanwhile is not saved: the command's password holds", async () => {
  const file = path.join(tempDir(), "state.json");
  const broker = new Store(file);
  await setCredentials(broker, "owner", "correct horse battery");
  const holdLogin = () => {
    broker.state.lease = { tokenHash: "00", device: "tablet", createdAt: 1, lastSeen: 1 };
    broker.save();
  };
  const onDisk = async (password: string) => [new Store(file).state.lease, (await checkCredentials(new Store(file), "owner", password)).ok];

  holdLogin();
  const owners = await hashPassword("owners new password");
  const phone = setCredentials(broker, "owner", "tablets own password", false, "00");
  const cli = new Store(file);
  cli.state.user = { id: "owner", passwordHash: owners, changedAt: new Date().toISOString() };
  delete cli.state.lease;
  cli.save();
  await assert.rejects(phone, LoginGone);
  assert.deepEqual(await onDisk("owners new password"), [undefined, true], "the command saved while the change was hashed");

  holdLogin();
  const passwd = setCredentials(new Store(file), "owner", "a third horse battery", true);
  const late = setCredentials(broker, "owner", "tablets own password", false, "00").catch(() => undefined);
  assert.equal(await passwd, true);
  await late;
  assert.deepEqual(await onDisk("a third horse battery"), [undefined, true], "both hashed at once, whichever saved first");
});

test("a login whose password was changed while it was checked is refused", async () => {
  const file = path.join(tempDir(), "state.json");
  const broker = new Store(file);
  await setCredentials(broker, "owner", "correct horse battery");
  const passwordHash = await hashPassword("owners new password");
  const login = checkCredentials(broker, "owner", "correct horse battery");
  // The check is under way, and its end waits for the event loop.
  for (let i = 0; i < 3; i++) await null;
  const cli = new Store(file);
  cli.state = { user: { id: "owner", passwordHash, changedAt: new Date().toISOString() }, lockout: { failures: 0, lockedUntil: 0 } };
  cli.save();
  assert.deepEqual(await login, { ok: false, reason: "invalid" });
  assert.deepEqual(await checkCredentials(broker, "owner", "owners new password"), { ok: true });
});

test("the broker's watch of the credentials file sees a password set elsewhere once, even after another reload", async () => {
  const file = path.join(tempDir(), "state.json");
  const broker = new Store(file);
  await setCredentials(broker, "owner", "correct horse battery");
  const look = credentialsWatch(broker);
  assert.deepEqual(look(), { passwordSet: false });

  await setCredentials(new Store(file), "owner", "another horse battery");
  broker.reload();
  assert.deepEqual(look(), { passwordSet: true }, "as `ccrc passwd`, with /api/me reloading the store first");
  assert.deepEqual(look(), { passwordSet: false });
});
