import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Audit } from "../src/audit.ts";
import { setCredentials } from "../src/auth.ts";
import { ConfigError, changeConfigKey, readConfig } from "../src/config.ts";
import { DeviceGate } from "../src/devices.ts";
import { Doctor } from "../src/doctor.ts";
import { fileRootEntry, fileRootUnused, newRootCheck, wideFolder, writtenRefusal } from "../src/file-roots.ts";
import type { Hub } from "../src/hub.ts";
import { Leases } from "../src/lease.ts";
import { Passkeys } from "../src/passkeys.ts";
import { paths } from "../src/paths.ts";
import { Push } from "../src/push/index.ts";
import { buildServer } from "../src/server.ts";
import type { SessionManager } from "../src/sessions/manager.ts";
import type { StoredLease } from "../src/store.ts";
import { Uploads } from "../src/uploads.ts";
import { Authenticator } from "./authenticator.ts";
import { tempDir, tempStore } from "./helpers.ts";

// A home of its own, with Claude Code's folder moved out of it (CLAUDE_CONFIG_DIR) and ccrc's folders where XDG puts
// them; the checks read these from the environment.
const ROOT = fs.realpathSync(tempDir());
const HOME = path.join(ROOT, "home");
for (const k of ["CCRC_CONFIG_DIR", "CCRC_STATE_DIR", "CCRC_DATA_DIR"]) delete process.env[k];
Object.assign(process.env, {
  HOME,
  XDG_CONFIG_HOME: path.join(HOME, ".config"),
  XDG_STATE_HOME: path.join(HOME, ".local/state"),
  XDG_DATA_HOME: path.join(HOME, ".local/share"),
  CLAUDE_CONFIG_DIR: path.join(ROOT, "data/claude"),
});
for (const d of ["home/work/out", "home/.ssh/keys", "home/.config/gcloud", "home/.config/ccrc", "home/.claude/projects", "home/.local/state/ccrc", "home/.local/share/ccrc/x", "data/claude/projects", "data/site", "links"]) {
  fs.mkdirSync(path.join(ROOT, d), { recursive: true });
}
fs.writeFileSync(path.join(HOME, "work/file.txt"), "x");
const link = (name: string, to: string) => fs.symlinkSync(to, path.join(ROOT, "links", name));
link("to-home", HOME);
link("to-claude", path.join(ROOT, "data/claude"));
link("to-ssh", path.join(HOME, ".ssh"));
link("to-config", path.join(HOME, ".config"));
link("to-site", path.join(ROOT, "data/site"));

const checked = async (entry: string) => {
  const r = await newRootCheck(entry);
  return "refused" in r ? r.refused : r.path;
};

test("a folder to add is refused when it is /, the home folder or holds it, Claude Code's or ccrc's, secret, missing or no folder", async () => {
  const cases: [string, string][] = [
    ["work/out", "relative"],
    ["~bob/work", "relative"],
    ["", "relative"],
    ["/", "root"],
    ["~", "home"],
    ["~/", "home"],
    [`${HOME}/`, "home"],
    ["~/work/..", "home"],
    [ROOT, "holds_home"],
    ["~/work/out/../../..", "holds_home"],
    ["~/.claude", "claude"],
    ["~/.claude/projects", "claude"],
    [path.join(ROOT, "data/claude"), "claude"],
    [path.join(ROOT, "data/claude/projects/"), "claude"],
    [path.join(ROOT, "data"), "claude"],
    ["~/.config", "ccrc"],
    ["~/.config/ccrc", "ccrc"],
    ["~/.local", "ccrc"],
    ["~/.local/share/ccrc/x", "ccrc"],
    ["~/.ssh", "secret"],
    ["~/.ssh/keys", "secret"],
    ["~/.config/gcloud", "secret"],
    ["/proc/self", "secret"],
    [path.join(ROOT, "links/to-home"), "home"],
    [path.join(ROOT, "links/to-claude"), "claude"],
    [path.join(ROOT, "links/to-ssh"), "secret"],
    [path.join(ROOT, "links/to-config"), "ccrc"],
    ["~/work/missing", "missing"],
    ["~/work/file.txt", "not_folder"],
    ["~/work/out/", path.join(HOME, "work/out")],
    ["~/work/./out", path.join(HOME, "work/out")],
    [path.join(ROOT, "data/site"), path.join(ROOT, "data/site")],
    [path.join(ROOT, "links/to-site"), path.join(ROOT, "links/to-site")],
  ];
  assert.deepEqual(await Promise.all(cases.map(async ([entry]) => [entry, await checked(entry)])), cases);
});

test("the path as written is judged before the disk is looked at, so a link or a missing folder passes that first look", () => {
  assert.equal(writtenRefusal("/"), "root");
  assert.equal(writtenRefusal("~/.ssh"), "secret");
  assert.equal(writtenRefusal(path.join(ROOT, "links/to-claude")), undefined);
  assert.equal(writtenRefusal("~/work/missing"), undefined);
});

test("an entry is kept as ~/... within the home folder, as it is elsewhere, and judged again where it is used", async () => {
  assert.equal(fileRootEntry(path.join(HOME, "work/out")), "~/work/out");
  assert.equal(fileRootEntry(path.join(ROOT, "data/site")), path.join(ROOT, "data/site"));
  assert.equal(fileRootUnused("~/work/out"), undefined);
  assert.equal(fileRootUnused("~/work/missing"), undefined, "a folder not there yet stays");
  assert.equal(fileRootUnused("~/.claude/projects"), "Claude Code's folder, in it or holding it");
  assert.equal(fileRootUnused(path.join(ROOT, "links/to-claude")), "its real folder: Claude Code's folder, in it or holding it");
  assert.equal(fileRootUnused("~/.ssh"), "a folder of secrets");
  assert.equal(await wideFolder(path.join(ROOT, "data/site")), false);
  assert.equal(await wideFolder(path.join(HOME, ".ssh")), true, "an HTML page's folder goes by the same rules");
  const swap = path.join(ROOT, "links/swapped");
  fs.symlinkSync(path.join(ROOT, "data/site"), swap);
  assert.equal(fileRootUnused(swap), undefined);
  fs.unlinkSync(swap);
  fs.symlinkSync(HOME, swap);
  assert.equal(fileRootUnused(swap), "its real folder: the home folder or a folder holding it", "a link changed later is caught");
});

test("a config key changes from what the file holds, the other keys as they are, and an edit made meanwhile stays", () => {
  const file = path.join(tempDir(), "config.json");
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, port: 0, roots: ["/opt/a"], fileRoots: ["/opt/old"], extra: { kept: true } }));
  assert.deepEqual(
    changeConfigKey("fileRoots", (v) => [...(v as string[]), "/opt/new"], file),
    ["/opt/old", "/opt/new"],
  );
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { schemaVersion: 1, port: 0, roots: ["/opt/a"], fileRoots: ["/opt/old", "/opt/new"], extra: { kept: true } });

  let calls = 0;
  const value = changeConfigKey(
    "fileRoots",
    (v) => {
      if (++calls === 1) fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, port: 0, roots: ["/opt/b"], fileRoots: ["/opt/laptop"], sessionIdleMinutes: 5 }));
      return [...(v as string[]), "/opt/phone"];
    },
    file,
  );
  assert.equal(calls, 2, "the file changed between the read and the write, so it is read again");
  assert.deepEqual(value, ["/opt/laptop", "/opt/phone"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { schemaVersion: 1, port: 0, roots: ["/opt/b"], fileRoots: ["/opt/laptop", "/opt/phone"], sessionIdleMinutes: 5 });

  assert.throws(() => changeConfigKey("fileRoots", () => ["/"], file), ConfigError, "a value the broker would refuse is never written");
  const half = '{ "schemaVersion": 1, "fileRoots": [';
  fs.writeFileSync(file, half);
  assert.throws(() => changeConfigKey("fileRoots", () => ["/opt/x"], file), ConfigError, "a file being edited is left alone");
  assert.equal(fs.readFileSync(file, "utf8"), half);
  assert.deepEqual(
    fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith(".tmp")),
    [],
  );
  let edits = 0;
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, fileRoots: [] }));
  assert.throws(
    () =>
      changeConfigKey(
        "fileRoots",
        () => {
          fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, fileRoots: [], n: ++edits }));
          return ["/opt/x"];
        },
        file,
      ),
    /kept changing/,
  );
});

test("a recent passkey is one this device confirmed this login with within stepUpMinutes; this machine never needs one", () => {
  const keys = new Passkeys(path.join(tempDir(), "passkeys.json"), 18);
  const now = Date.now();
  const lease = (o: Partial<StoredLease>): StoredLease => ({ tokenHash: "x", device: "phone", createdAt: now, lastSeen: now, ...o });
  assert.equal(keys.stepUpMinutes, 15);
  assert.equal(keys.stepUpDue(lease({}), "local", now), false);
  assert.equal(keys.stepUpDue(undefined, "phone", now), true);
  assert.equal(keys.stepUpDue(lease({}), "phone", now), true, "never confirmed");
  assert.equal(keys.stepUpDue(lease({ verifiedAt: now - 60_000 }), "phone", now), true, "confirmed by a device not named");
  assert.equal(keys.stepUpDue(lease({ verifiedAt: now - 60_000, verifiedBy: "phone" }), "phone", now), false);
  assert.equal(keys.stepUpDue(lease({ verifiedAt: now - 60_000, verifiedBy: "phone" }), "tablet", now), true, "another device's confirmation");
  assert.equal(keys.stepUpDue(lease({ verifiedAt: now - 15 * 60_000, verifiedBy: "phone" }), "phone", now), true, "15 minutes on");
  assert.equal(keys.stepUpDue(lease({ verifiedAt: now + 5 * 60_000, verifiedBy: "phone" }), "phone", now), true, "dated ahead of the clock");
  keys.setStepUpMinutes(30);
  assert.equal(keys.stepUpDue(lease({ verifiedAt: now - 20 * 60_000, verifiedBy: "phone" }), "phone", now), false);
});

const HOST = "laptop.example.ts.net";
const ORIGIN = `https://${HOST}`;
const PHONE = { host: HOST, origin: ORIGIN, "x-forwarded-for": "100.64.0.2" };
const TABLET = { host: HOST, origin: ORIGIN, "x-forwarded-for": "100.64.0.3" };
const LOCAL = { origin: "http://localhost:80" };
const PASSWORD = "correct horse battery";

async function setup() {
  fs.mkdirSync(paths.configDir, { recursive: true });
  fs.writeFileSync(paths.configFile, JSON.stringify({ schemaVersion: 1, host: "127.0.0.1", port: 0, allowedDevices: ["phone", "tablet"], roots: [], fileRoots: ["/opt/laptop-set"], note: "kept" }));
  const store = tempStore();
  const leases = new Leases(store, 60 * 24);
  const dir = tempDir();
  const passkeys = new Passkeys(path.join(dir, "passkeys.json"), 18);
  const auditFile = path.join(dir, "audit.jsonl");
  const state = { entries: ["/opt/laptop-set"], changes: 0, sessions: [] as { cwd: string }[] };
  const manager = {
    list: async () => state.sessions,
    folders: async () => [],
    modelList: async () => [],
    brokerSessions: () => ({ mode: "off", ready: false }),
    fileRoots: () => [],
    fileRootEntries: () => state.entries,
    setFileRoots: (e: string[]) => {
      state.entries = e;
      state.changes++;
    },
  } as unknown as SessionManager;
  const status = async () => ({
    Self: { DNSName: `${HOST}.`, TailscaleIPs: ["100.64.0.1"] },
    Peer: { a: { DNSName: "phone.example.ts.net.", TailscaleIPs: ["100.64.0.2"] }, b: { DNSName: "tablet.example.ts.net.", TailscaleIPs: ["100.64.0.3"] } },
  });
  const app = await buildServer({
    store,
    leases,
    gate: new DeviceGate(["phone", "tablet"], true, status),
    audit: new Audit(auditFile),
    manager,
    hub: { attach() {} } as unknown as Hub,
    uploads: new Uploads(tempDir()),
    push: new Push(tempDir()),
    doctor: new Doctor(),
    webDir: tempDir(),
    logLevel: "silent",
    passkeys,
  });
  await setCredentials(store, "owner", PASSWORD);
  const audits = () =>
    fs.existsSync(auditFile)
      ? fs
          .readFileSync(auditFile, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Record<string, unknown>)
      : [];
  const login = async (headers: Record<string, string> = PHONE) => {
    const res = await app.inject({ method: "POST", url: "/api/login", headers, payload: { id: "owner", password: PASSWORD, takeover: true } });
    assert.equal(res.statusCode, 200);
    return { ...headers, cookie: String(res.headers["set-cookie"] ?? "").split(";")[0] };
  };
  const post = (headers: Record<string, string>, payload: Record<string, unknown>) => app.inject({ method: "POST", url: "/api/file-roots", headers, payload });
  const onDisk = () => readConfig(paths.configFile).raw;
  return { app, store, leases, passkeys, state, audits, login, post, onDisk };
}

const until = async (what: () => boolean) => {
  for (let i = 0; i < 100 && !what(); i++) await new Promise((r) => setTimeout(r, 20));
};

test("a phone adds a folder only after a recent passkey, removes one at once, and the laptop's other keys stay", async () => {
  const t = await setup();
  const ph = await t.login();
  const key = new Authenticator();
  const reg = (await t.app.inject({ method: "POST", url: "/api/passkeys/register/options", headers: ph, payload: { password: PASSWORD } })).json().options;
  assert.equal((await t.app.inject({ method: "POST", url: "/api/passkeys/register", headers: ph, payload: { credential: key.create(reg, ORIGIN) } })).statusCode, 200);
  t.leases.current()!.verifiedAt = Date.now() - 16 * 60_000;

  const listed = (await t.app.inject({ method: "GET", url: "/api/file-roots", headers: ph })).json();
  assert.deepEqual(listed, { roots: [{ entry: "/opt/laptop-set", path: "/opt/laptop-set", missing: true }], suggested: [], stepUpMinutes: 15, local: false });

  const out = path.join(HOME, "work/out");
  const refused = await t.post(ph, { add: "~/work/out" });
  assert.deepEqual([refused.statusCode, refused.json()], [403, { error: "step_up_required", minutes: 15 }], "no passkey for 16 minutes");
  assert.equal(t.state.changes, 0);
  assert.deepEqual((await t.post(ph, { add: "/" })).json(), { error: "refused", reason: "root" }, "what the path says is told first");

  const so = (await t.app.inject({ method: "POST", url: "/api/passkeys/step-up/options", headers: ph, payload: {} })).json();
  assert.equal(so.enroll, undefined);
  const bad = await t.app.inject({ method: "POST", url: "/api/passkeys/step-up", headers: ph, payload: { credential: new Authenticator().get(so.options, ORIGIN, { id: key.id }) } });
  assert.deepEqual([bad.statusCode, bad.json().error], [400, "passkey_invalid"]);
  assert.equal((await t.post(ph, { add: "~/work/out" })).statusCode, 403, "a failed confirmation confirms nothing");
  const so2 = (await t.app.inject({ method: "POST", url: "/api/passkeys/step-up/options", headers: ph, payload: {} })).json();
  assert.equal((await t.app.inject({ method: "POST", url: "/api/passkeys/step-up", headers: ph, payload: { credential: key.get(so2.options, ORIGIN) } })).statusCode, 200);
  const reused = await t.app.inject({ method: "POST", url: "/api/passkeys/step-up", headers: ph, payload: { credential: key.get(so2.options, ORIGIN) } });
  assert.deepEqual([reused.statusCode, reused.json().error], [409, "challenge_expired"], "a challenge is good once");
  assert.deepEqual((await t.app.inject({ method: "POST", url: "/api/passkeys/step-up/options", headers: ph, payload: {} })).json(), { fresh: true });

  const added = await t.post(ph, { add: "~/work/out/" });
  assert.equal(added.statusCode, 200);
  assert.deepEqual(added.json().roots, [
    { entry: "/opt/laptop-set", path: "/opt/laptop-set", missing: true },
    { entry: "~/work/out", path: out },
  ]);
  assert.deepEqual(t.state.entries, ["/opt/laptop-set", "~/work/out"], "taken in at once");
  assert.deepEqual(t.onDisk(), { schemaVersion: 1, host: "127.0.0.1", port: 0, allowedDevices: ["phone", "tablet"], roots: [], fileRoots: ["/opt/laptop-set", "~/work/out"], note: "kept" });
  assert.deepEqual((await t.post(ph, { add: out })).json(), { error: "refused", reason: "already" });
  assert.deepEqual((await t.post(ph, { add: "~/work/missing" })).json(), { error: "refused", reason: "missing" });
  assert.deepEqual((await t.post(ph, { add: path.join(ROOT, "links/to-claude") })).json(), { error: "refused", reason: "claude" });

  t.leases.current()!.verifiedAt = Date.now() - 20 * 60_000;
  assert.deepEqual((await t.post(ph, { add: `${out}/` })).json(), { error: "refused", reason: "already" }, "a listed folder is told before the passkey");
  const removed = await t.post(ph, { remove: "~/work/out" });
  assert.equal(removed.statusCode, 200, "removing asks for nothing");
  assert.deepEqual(t.state.entries, ["/opt/laptop-set"]);
  assert.deepEqual(t.onDisk().fileRoots, ["/opt/laptop-set"]);
  assert.equal((await t.post(ph, { remove: "/opt/laptop-set/" })).statusCode, 200, "an entry the laptop wrote goes by its folder too");
  assert.deepEqual(t.onDisk().fileRoots, []);
  assert.equal((await t.post(ph, { remove: "/opt/laptop-set" })).statusCode, 404);
  for (const bad of [{}, { add: "~/a", remove: "~/b" }, { add: 3 }, { add: "" }, { remove: "x".repeat(5000) }]) assert.equal((await t.post(ph, bad)).statusCode, 400, JSON.stringify(bad).slice(0, 40));

  await until(() => t.audits().some((a) => a.event === "file_root_removed"));
  const roots = t.audits().filter((a) => String(a.event).startsWith("file_root_"));
  assert.deepEqual(
    roots.map((a) => [a.event, a.device, a.path, a.reason]),
    [
      ["file_root_refused", "phone", "/", "root"],
      ["file_root_added", "phone", out, undefined],
      ["file_root_refused", "phone", path.join(HOME, "work/missing"), "missing"],
      ["file_root_refused", "phone", path.join(ROOT, "links/to-claude"), "claude"],
      ["file_root_removed", "phone", out, undefined],
      ["file_root_removed", "phone", "/opt/laptop-set", undefined],
    ],
  );
  assert.ok(t.audits().some((a) => a.event === "passkey_verified" && a.step === "step_up"));
});

test("a confirmation counts for the device that gave it, a phone without a passkey registers one first, and the laptop is never asked", async () => {
  const t = await setup();
  const ph = await t.login();
  assert.equal((await t.post(ph, { add: "~/work/out" })).statusCode, 403, "without any passkey a remote device is asked");
  assert.deepEqual((await t.app.inject({ method: "POST", url: "/api/passkeys/step-up/options", headers: ph, payload: {} })).json(), { enroll: true });
  const key = new Authenticator();
  const reg = (await t.app.inject({ method: "POST", url: "/api/passkeys/register/options", headers: ph, payload: { password: PASSWORD } })).json().options;
  assert.equal((await t.app.inject({ method: "POST", url: "/api/passkeys/register", headers: ph, payload: { credential: key.create(reg, ORIGIN) } })).statusCode, 200);
  assert.equal((await t.post(ph, { add: "~/work/out" })).statusCode, 200, "registering a passkey confirms the login");

  const stolen = { ...TABLET, cookie: ph.cookie };
  const other = await t.post(stolen, { add: path.join(ROOT, "data/site") });
  assert.deepEqual([other.statusCode, other.json().error], [403, "step_up_required"], "the phone's confirmation does not count for the tablet");
  assert.equal((await t.post(stolen, { remove: "~/work/out" })).statusCode, 200);

  const local = await t.login(LOCAL);
  assert.equal((await t.post(local, { add: path.join(ROOT, "data/site") })).statusCode, 200);
  assert.deepEqual((await t.app.inject({ method: "GET", url: "/api/file-roots", headers: local })).json().local, true);
  assert.deepEqual((await t.post(local, { add: "~/.claude" })).json(), { error: "refused", reason: "claude" }, "the laptop is held to the same rules");
  assert.equal((await t.app.inject({ method: "POST", url: "/api/file-roots", headers: { origin: "http://localhost:80" }, payload: { remove: "/opt/laptop-set" } })).statusCode, 401);
});

test("the list says how each entry stands and offers the recent session folders a phone could add", async () => {
  const t = await setup();
  const ph = await t.login();
  t.state.entries = ["~/work/out", path.join(ROOT, "links/to-claude"), "~/.ssh", "~/work/gone"];
  const site = path.join(ROOT, "data/site");
  t.state.sessions = [HOME, path.join(HOME, ".claude/projects"), path.join(HOME, "work/out"), site, site, path.join(HOME, "work/gone"), path.join(HOME, "work")].map((cwd) => ({ cwd }));
  const listed = (await t.app.inject({ method: "GET", url: "/api/file-roots", headers: ph })).json();
  assert.deepEqual(listed.roots, [
    { entry: "~/work/out", path: path.join(HOME, "work/out") },
    { entry: path.join(ROOT, "links/to-claude"), path: path.join(ROOT, "links/to-claude"), unused: "claude", byLink: true },
    { entry: "~/.ssh", path: path.join(HOME, ".ssh"), unused: "secret" },
    { entry: "~/work/gone", path: path.join(HOME, "work/gone"), missing: true },
  ]);
  assert.deepEqual(listed.suggested, [site, path.join(HOME, "work")], "not the home folder, Claude Code's, a listed one, one twice or one not there");
  t.state.sessions = Array.from({ length: 30 }, (_, n) => ({ cwd: path.join(ROOT, `none-${n}`) })).concat([{ cwd: site }]);
  assert.deepEqual((await t.app.inject({ method: "GET", url: "/api/file-roots", headers: ph })).json().suggested, [], "only the latest folders are looked at");
});

test("a device with a passkey of its own confirms with it: the password and another new passkey do not", async () => {
  const t = await setup();
  const ph = await t.login();
  const pk = (url: string, payload: Record<string, unknown> = {}) => t.app.inject({ method: "POST", url, headers: ph, payload });
  const register = async (key: Authenticator) => {
    const o = await pk("/api/passkeys/register/options", { password: PASSWORD });
    assert.equal(o.statusCode, 200);
    return pk("/api/passkeys/register", { credential: key.create(o.json().options, ORIGIN) });
  };
  const own = new Authenticator();
  assert.equal((await register(own)).statusCode, 200);
  // The login holds (passkeyHours), the recent passkey has run out; saved, as the password check reads the state again.
  t.leases.current()!.verifiedAt = Date.now() - 20 * 60_000;
  t.store.save();
  assert.equal((await t.post(ph, { add: "~/work/out" })).statusCode, 403);
  assert.equal((await pk("/api/passkeys/step-up/options")).json().enroll, undefined, "no enrolling is offered");
  const before = t.leases.current()!.verifiedAt;
  assert.equal((await register(new Authenticator())).statusCode, 200, "a second passkey may still be registered");
  assert.equal(t.leases.current()!.verifiedAt, before, "registering it confirms nothing");
  const refused = await t.post(ph, { add: "~/work/out" });
  assert.deepEqual([refused.statusCode, refused.json().error], [403, "step_up_required"]);
  assert.equal(t.state.changes, 0);
  const so = (await pk("/api/passkeys/step-up/options")).json();
  assert.equal((await pk("/api/passkeys/step-up", { credential: own.get(so.options, ORIGIN) })).statusCode, 200);
  assert.equal((await t.post(ph, { add: "~/work/out" })).statusCode, 200, "its own passkey does");
});
