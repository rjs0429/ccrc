import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { checkCredentials, setCredentials } from "../src/auth.ts";
import { Push } from "../src/push/index.ts";
import { pushFileNote } from "../src/push/subscriptions.ts";
import { Store } from "../src/store.ts";
import { tempDir } from "./helpers.ts";

const DAMAGED = /\.damaged-\d{8}T\d{6}Z$/;
const TRUNCATED = '{"user":{"id":"owner","passwordHash":"$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$secret-part';

function damagedCopies(dir: string, name: string): string[] {
  return fs.readdirSync(dir).filter((n) => n.startsWith(`${name}.damaged-`));
}

test("a login state that cannot be read is moved aside, and no login is set until ccrc passwd sets one", async () => {
  const dir = tempDir();
  const file = path.join(dir, "state.json");
  fs.writeFileSync(file, TRUNCATED);
  const store = new Store(file);
  assert.equal(store.state.user, undefined);
  assert.equal(store.state.lease, undefined);
  assert.match(store.damaged?.movedTo ?? "", DAMAGED);
  assert.equal(fs.readFileSync(store.damaged!.movedTo!, "utf8"), TRUNCATED, "the file as it was");
  assert.equal(fs.existsSync(file), false);
  assert.doesNotMatch(store.damaged!.reason, /secret|argon2/, "the reason quotes nothing of the file");
  assert.deepEqual(await checkCredentials(store, "owner", "any password at all"), { ok: false, reason: "not_configured" });

  await setCredentials(new Store(file), "owner", "correct horse battery");
  assert.deepEqual(await checkCredentials(store, "owner", "correct horse battery"), { ok: true }, "the broker's store reads the new login");
  assert.equal(damagedCopies(dir, "state.json").length, 1);
});

test("a login state that is not JSON of ccrc's shape is moved aside too", () => {
  for (const text of ["", "null", "[1]", "42", '"x"', '{"user":5}', '{"user":{"id":"owner"}}', "\u0000ÿ\u0013"]) {
    const dir = tempDir();
    const file = path.join(dir, "state.json");
    fs.writeFileSync(file, text);
    const store = new Store(file);
    assert.equal(store.state.user, undefined, JSON.stringify(text));
    assert.deepEqual(store.state.lockout, { failures: 0, lockedUntil: 0 });
    assert.equal(damagedCopies(dir, "state.json").length, 1, JSON.stringify(text));
  }
});

test("a lease or lockout of another shape is dropped and the login kept", async () => {
  const file = path.join(tempDir(), "state.json");
  await setCredentials(new Store(file), "owner", "correct horse battery");
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...saved, lease: "old", lockout: null }));
  const store = new Store(file);
  assert.equal(store.damaged, undefined);
  assert.equal(store.state.user?.id, "owner");
  assert.equal(store.state.lease, undefined);
  assert.deepEqual(await checkCredentials(store, "owner", "correct horse battery"), { ok: true });
});

test("a look that only reports leaves the damaged file in place", () => {
  const dir = tempDir();
  const file = path.join(dir, "state.json");
  fs.writeFileSync(file, TRUNCATED);
  const store = new Store(file, false);
  assert.match(store.damaged?.reason ?? "", /^not valid JSON at line 1, column \d+$/);
  assert.equal(store.damaged?.movedTo, undefined);
  assert.equal(fs.readFileSync(file, "utf8"), TRUNCATED);
  assert.deepEqual(damagedCopies(dir, "state.json"), []);
});

test("a reload that cannot read the file keeps the state, and the next save writes it again", async () => {
  const file = path.join(tempDir(), "state.json");
  const store = new Store(file);
  await setCredentials(store, "owner", "correct horse battery");
  fs.writeFileSync(file, TRUNCATED);
  store.reload();
  assert.equal(store.state.user?.id, "owner");
  store.save();
  assert.equal(new Store(file).state.user?.id, "owner");
});

test("a login state this user cannot read is moved aside", { skip: process.getuid?.() === 0 }, () => {
  const dir = tempDir();
  const file = path.join(dir, "state.json");
  fs.writeFileSync(file, "{}", { mode: 0o000 });
  const store = new Store(file);
  assert.equal(store.damaged?.reason, "EACCES");
  assert.match(store.damaged?.movedTo ?? "", DAMAGED);
});

test("a push file that cannot be read is moved aside with one log line, and the broker makes a new key", () => {
  const dir = tempDir();
  const file = path.join(dir, "push.json");
  const before = '{"vapid":{"publicKey":"BOld","privateKey":"old-private"},"subscriptions":[{"endpoint":"https://web.push.apple.com/x"';
  fs.writeFileSync(file, before);
  const lines: string[] = [];
  const push = new Push(dir, { log: (line) => lines.push(line) });
  assert.equal(push.reaches("phone"), false);
  assert.notEqual(push.publicKey(), "BOld");
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0], /push\.json could not be read \(not valid JSON at line 1, column \d+\); moved it to push\.json\.damaged-\d{8}T\d{6}Z and started without it: turn notifications on again on each phone$/);
  assert.doesNotMatch(lines[0], /old-private/);
  const [copy] = damagedCopies(dir, "push.json");
  assert.equal(fs.readFileSync(path.join(dir, copy), "utf8"), before);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).vapid.publicKey, push.publicKey());
});

test("a push file entry that is no object is left out, the others kept", () => {
  const dir = tempDir();
  const sub = { endpoint: "https://web.push.apple.com/x", keys: { p256dh: "k", auth: "a" }, device: "phone", createdAt: 1, prefs: {} };
  fs.writeFileSync(path.join(dir, "push.json"), JSON.stringify({ subscriptions: [null, 5, sub] }));
  const push = new Push(dir, { log: () => assert.fail("not damaged") });
  assert.equal(push.reaches("phone"), true);
});

test("ccrc status names a push file that cannot be read, then its copy until a phone turns notifications on", () => {
  const dir = tempDir();
  const file = path.join(dir, "push.json");
  fs.writeFileSync(file, "{");
  assert.match(pushFileNote(dir) ?? "", /push\.json cannot be read \(not valid JSON at line 1, column 2\); the broker moves it aside when it starts: then turn notifications on again on each phone$/);
  assert.ok(fs.existsSync(file), "status changes nothing");
  new Push(dir, { log: () => {} }).publicKey();
  assert.match(pushFileNote(dir) ?? "", /push\.json\.damaged-\d{8}T\d{6}Z could not be read and was moved aside: turn notifications on again on each phone$/);
  const sub = { endpoint: "https://web.push.apple.com/x", keys: { p256dh: "k", auth: "a" }, device: "phone", createdAt: 1, prefs: {} };
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), subscriptions: [sub] }));
  assert.equal(pushFileNote(dir), undefined);
});
