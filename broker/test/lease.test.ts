import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { Leases } from "../src/lease.ts";
import { Store } from "../src/store.ts";
import { tempDir, tempStore } from "./helpers.ts";

test("an issued token validates and a forged one does not", () => {
  const leases = new Leases(tempStore(), 60);
  const token = leases.issue("iphone", 1000);
  assert.equal(leases.validate(token, 2000), true);
  assert.equal(leases.validate(token + "x", 2000), false);
  assert.equal(leases.validate(undefined, 2000), false);
});

test("a new login replaces the previous one", () => {
  const leases = new Leases(tempStore(), 60);
  const reasons: string[] = [];
  leases.on("revoked", (r: string) => reasons.push(r));
  const first = leases.issue("iphone", 1000);
  const second = leases.issue("laptop", 2000);
  assert.equal(leases.validate(first, 3000), false);
  assert.equal(leases.validate(second, 3000), true);
  assert.deepEqual(reasons, ["taken_over"]);
  assert.equal(leases.current(3000)?.device, "laptop");
});

test("an idle lease expires", () => {
  const leases = new Leases(tempStore(), 1);
  const reasons: string[] = [];
  leases.on("revoked", (r: string) => reasons.push(r));
  const token = leases.issue("iphone", 0);
  assert.equal(leases.validate(token, 59_000), true);
  assert.equal(leases.validate(token, 59_000 + 60_001), false);
  assert.equal(leases.current(), undefined);
  assert.deepEqual(reasons, ["idle"]);
});

test("a lease another process took out of the file is revoked once, by whichever read finds it gone", () => {
  const file = path.join(tempDir(), "state.json");
  const token = new Leases(new Store(file), 60).issue("phone", 1000);
  const store = new Store(file);
  const leases = new Leases(store, 60);
  const reasons: string[] = [];
  leases.on("revoked", (r: string) => reasons.push(r));
  assert.equal(leases.validate(token, 2000), true, "the lease kept in the file across a restart");
  const cli = new Store(file);
  delete cli.state.lease;
  cli.save();
  store.reload();
  assert.equal(leases.validate(token, 3000), false, "a request that reloaded the store first, as /api/me does");
  assert.equal(leases.current(3000), undefined, "the watch of the file, after it");
  assert.deepEqual(reasons, ["logout"]);

  leases.issue("phone", 4000);
  leases.revoke("logout");
  store.reload();
  assert.equal(leases.current(5000), undefined);
  assert.deepEqual(reasons, ["logout", "logout"], "the broker's own logout is told once");
});

test("the broker's saves of a login take in what a command wrote to the file since: no lease or password comes back", () => {
  const file = path.join(tempDir(), "state.json");
  const store = new Store(file);
  store.state.user = { id: "owner", passwordHash: "first", changedAt: "2026-01-01T00:00:00.000Z" };
  const leases = new Leases(store, 60);
  const reasons: string[] = [];
  leases.on("revoked", (r: string) => reasons.push(r));
  leases.issue("phone", 1000);
  // As `ccrc passwd` writes the file, ending the login or not.
  const passwd = (passwordHash: string, end: boolean) => {
    const cli = new Store(file);
    cli.state.user = { id: "owner", passwordHash, changedAt: new Date().toISOString() };
    if (end) delete cli.state.lease;
    cli.save();
  };
  const onDisk = () => new Store(file).state;
  passwd("second", false);
  leases.verified("phone", 2000);
  assert.deepEqual([onDisk().user?.passwordHash, onDisk().lease?.verifiedBy], ["second", "phone"], "a passkey's confirmation");
  passwd("third", false);
  leases.revoke("logout");
  assert.deepEqual([onDisk().user?.passwordHash, onDisk().lease], ["third", undefined], "a logout on the phone");
  const token = leases.issue("phone", 3000);
  passwd("fourth", true);
  assert.equal(leases.validate(token, 3000 + 120_000), false, "the touch that saves finds the login gone");
  assert.deepEqual([onDisk().user?.passwordHash, onDisk().lease], ["fourth", undefined]);
  assert.deepEqual(reasons, ["logout", "logout"]);
});

test("a login keeps the id of the passkey that confirmed it last, and the file keeps it as it is read and saved", () => {
  const file = path.join(tempDir(), "state.json");
  const leases = new Leases(new Store(file), 60);
  leases.issue("phone", 1000);
  leases.verified("phone", 2000, "pk-phone");
  assert.deepEqual([new Store(file).state.lease?.verifiedBy, new Store(file).state.lease?.verifiedWith], ["phone", "pk-phone"]);
  leases.verified("tablet", 3000);
  assert.equal(new Store(file).state.lease?.verifiedWith, undefined, "a confirmation without an id names none");
  leases.verified("tablet", 4000, "pk-synced");
  const other = new Store(file);
  other.state.lockout = { failures: 1, lockedUntil: 0 };
  other.save();
  assert.equal(new Store(file).state.lease?.verifiedWith, "pk-synced", "a save that did not touch the login keeps it");
});

test("a login whose device may no longer come in ends, and one still let in stays", () => {
  const leases = new Leases(tempStore(), 60);
  const reasons: string[] = [];
  leases.on("revoked", (r: string) => reasons.push(r));
  const token = leases.issue("tablet");
  assert.equal(leases.endUnless((device) => device === "tablet"), false);
  assert.equal(leases.validate(token, Date.now()), true);
  assert.equal(leases.endUnless((device) => device === "phone"), true);
  assert.equal(leases.validate(token, Date.now()), false);
  assert.equal(leases.endUnless(() => false), false, "no login left to end");
  assert.deepEqual(reasons, ["not_allowed"]);
});
