import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Audit } from "../src/audit.ts";
import { setCredentials } from "../src/auth.ts";
import { ClaudeSettings } from "../src/claude-settings.ts";
import { readConfig } from "../src/config.ts";
import { DeviceGate } from "../src/devices.ts";
import { Doctor } from "../src/doctor.ts";
import type { Hub } from "../src/hub.ts";
import { Leases } from "../src/lease.ts";
import { Passkeys } from "../src/passkeys.ts";
import { paths } from "../src/paths.ts";
import { Push } from "../src/push/index.ts";
import { buildServer } from "../src/server.ts";
import type { SessionManager } from "../src/sessions/manager.ts";
import { SettingsHistory, type HistoryEntry } from "../src/settings-history.ts";
import { Uploads } from "../src/uploads.ts";
import { Authenticator } from "./authenticator.ts";
import { tempDir, tempStore } from "./helpers.ts";

const ROOT = fs.realpathSync(tempDir());
const HOME = path.join(ROOT, "home");
Object.assign(process.env, {
  HOME,
  CCRC_CONFIG_DIR: path.join(ROOT, "config"),
  CCRC_STATE_DIR: path.join(ROOT, "state"),
  CCRC_DATA_DIR: path.join(ROOT, "data"),
  XDG_CONFIG_HOME: path.join(HOME, ".config"),
  XDG_STATE_HOME: path.join(HOME, ".local/state"),
  XDG_DATA_HOME: path.join(HOME, ".local/share"),
  CLAUDE_CONFIG_DIR: path.join(ROOT, "claude"),
});
for (const d of ["home/work/a", "home/work/b", "config", "state", "claude"]) fs.mkdirSync(path.join(ROOT, d), { recursive: true });

const HOST = "laptop.example.ts.net";
const ORIGIN = `https://${HOST}`;
const PHONE = { host: HOST, origin: ORIGIN, "x-forwarded-for": "100.64.0.2" };
const LOCAL = { origin: "http://localhost:80" };
const PASSWORD = "correct horse battery";
const SECRET = "s3cr3t-token-value";
const SETTINGS = path.join(ROOT, "claude/settings.json");

async function setup() {
  for (const f of [paths.settingsHistoryFile, paths.settingsSeenFile, SETTINGS]) fs.rmSync(f, { force: true });
  for (const n of fs.readdirSync(path.dirname(SETTINGS))) if (n.includes(".ccrc-")) fs.rmSync(path.join(path.dirname(SETTINGS), n));
  fs.writeFileSync(
    SETTINGS,
    JSON.stringify({ model: "opus", theme: "my-own-theme", env: { TOKEN: SECRET }, hooks: { Stop: [] }, permissions: { allow: ["Bash(ls)"] } }, null, 2) + "\n",
  );
  fs.writeFileSync(
    paths.configFile,
    JSON.stringify({ schemaVersion: 1, host: "127.0.0.1", port: 0, allowedDevices: ["phone"], roots: [], fileRoots: ["~/work/a", path.join(HOME, "work/a") + "/", "~/work/b"], vscodeArchive: false }),
  );
  const store = tempStore();
  const leases = new Leases(store, 60 * 24);
  const dir = tempDir();
  const passkeys = new Passkeys(path.join(dir, "passkeys.json"), 18);
  const auditFile = path.join(dir, "audit.jsonl");
  const state = { entries: readConfig(paths.configFile).raw.fileRoots as string[], vscodeArchive: false, continueAfterVscode: true };
  const manager = {
    list: async () => [],
    folders: async () => [],
    modelList: async () => [],
    brokerSessions: () => ({ mode: "off", ready: false }),
    fileRoots: () => [],
    fileRootEntries: () => state.entries,
    setFileRoots: (e: string[]) => void (state.entries = e),
    vscodeArchiveOn: () => state.vscodeArchive,
    setVscodeArchive: (on: boolean) => void (state.vscodeArchive = on),
    continueAfterVscode: () => state.continueAfterVscode,
    setContinueAfterVscode: (on: boolean) => void (state.continueAfterVscode = on),
  } as unknown as SessionManager;
  const status = async () => ({
    Self: { DNSName: `${HOST}.`, TailscaleIPs: ["100.64.0.1"] },
    Peer: { a: { DNSName: "phone.example.ts.net.", TailscaleIPs: ["100.64.0.2"] }, b: { DNSName: "tablet.example.ts.net.", TailscaleIPs: ["100.64.0.3"] } },
  });
  const history = new SettingsHistory();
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
    claudeSettings: new ClaudeSettings(SETTINGS),
    history,
    passkeys,
    webDir: tempDir(),
    logLevel: "silent",
  });
  await setCredentials(store, "owner", PASSWORD);
  const login = async (headers: Record<string, string> = PHONE) => {
    const res = await app.inject({ method: "POST", url: "/api/login", headers, payload: { id: "owner", password: PASSWORD, takeover: true } });
    assert.equal(res.statusCode, 200);
    return { ...headers, cookie: String(res.headers["set-cookie"] ?? "").split(";")[0] };
  };
  const audits = () =>
    fs.existsSync(auditFile)
      ? fs
          .readFileSync(auditFile, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Record<string, unknown>)
      : [];
  const get = async (h: Record<string, string>, url: string) => (await app.inject({ method: "GET", url, headers: h })).json();
  const send = (h: Record<string, string>, method: "POST" | "PUT", url: string, payload: Record<string, unknown>) => app.inject({ method, url, headers: h, payload });
  const settings = () => JSON.parse(fs.readFileSync(SETTINGS, "utf8")) as Record<string, unknown>;
  const put = async (h: Record<string, string>, changes: Record<string, unknown>) => {
    const { hash } = await get(h, "/api/claude-settings");
    return send(h, "PUT", "/api/claude-settings", { changes, baseHash: hash });
  };
  const list = async (h: Record<string, string>, areas = "claude") => (await get(h, `/api/settings-history?areas=${areas}`)).entries as (HistoryEntry & { state: string })[];
  const undo = (h: Record<string, string>, id: string) => send(h, "POST", "/api/settings-history/undo", { id });
  return { app, leases, passkeys, state, history, login, audits, get, send, settings, put, list, undo };
}

const until = async (what: () => boolean) => {
  for (let i = 0; i < 100 && !what(); i++) await new Promise((r) => setTimeout(r, 20));
};

test("the history file keeps the newest entries within its days once it grows past its size, and a large value only as a mark", () => {
  const dir = tempDir();
  const h = new SettingsHistory(path.join(dir, "h.jsonl"), path.join(dir, "seen.json"));
  const now = Date.now();
  h.add({ area: "claude", key: "model", before: "a", after: "b" }, now - 200 * 86_400_000);
  for (let i = 0; i < 400; i++) h.add({ area: "claude", key: "language", before: `x${i}`, after: `y${i}` }, now - 1000 + i);
  const kept = h.entries();
  assert.equal(kept.length, 300);
  assert.ok(kept.every((e) => e.key === "language"), "a change older than the days kept goes first");
  assert.equal(kept.at(-1)!.after, "y399");
  assert.equal(fs.statSync(h.file).mode & 0o777, 0o600);
  const big = h.add({ area: "claude", key: "permissions.allow", added: Array.from({ length: 500 }, (_, i) => `Bash(command number ${i} with words)`) });
  assert.deepEqual([big.big, big.added], [true, undefined]);
});

test("the laptop's changes show once, dated when the file changed, and a change made here is not taken for one", () => {
  const dir = tempDir();
  const h = new SettingsHistory(path.join(dir, "h.jsonl"), path.join(dir, "seen.json"));
  assert.deepEqual(h.observe("claude", { model: "opus" }, undefined, 1000), [], "the first look only notes the values");
  h.saw("claude", { model: "sonnet" }, 2000);
  assert.deepEqual(h.observe("claude", { model: "sonnet" }, 1500, 3000), []);
  const [made] = h.observe("claude", { model: "sonnet", language: "korean" }, 2500, 4000);
  assert.deepEqual([made.key, made.laptop, made.before, made.after, made.at, made.device], ["language", true, undefined, "korean", 2500, undefined]);
  assert.deepEqual(h.observe("claude", { model: "sonnet", language: "korean" }, 2500, 5000), []);
  const [list] = h.observe("claude", { model: "sonnet", language: "korean", "permissions.allow": ["Read"] }, 9000, 6000);
  assert.deepEqual([list.added, list.removed, list.at], [["Read"], [], 6000], "a time past now is not taken");
});

test("a change from the phone is recorded without env values and undone while it stands; the undo is a change too", async () => {
  const t = await setup();
  const ph = await t.login();
  const saved = await t.put(ph, { model: "sonnet" });
  assert.equal(saved.statusCode, 200);
  const [e] = saved.json().entries as HistoryEntry[];
  assert.deepEqual([e.area, e.key, e.before, e.after, e.device], ["claude", "model", "opus", "sonnet", "phone"]);
  assert.ok(!fs.readFileSync(paths.settingsHistoryFile, "utf8").includes(SECRET), "env values never reach the history");
  assert.ok(!fs.readFileSync(paths.settingsSeenFile, "utf8").includes(SECRET));

  const back = await t.undo(ph, e.id);
  assert.equal(back.statusCode, 200);
  assert.equal(t.settings().model, "opus");
  const [u] = back.json().entries as HistoryEntry[];
  assert.deepEqual([u.undoes, u.before, u.after], [e.id, "sonnet", "opus"]);
  assert.equal(back.json().view.values.model, "opus");
  assert.deepEqual((await t.undo(ph, e.id)).json(), { error: "changed", key: "model", current: "opus" }, "taken back once");
  assert.equal((await t.undo(ph, u.id)).statusCode, 200, "the undo is undone in turn");
  assert.equal(t.settings().model, "sonnet");
  const states = (await t.list(ph)).map((x) => [x.key, x.undoes ? "undo" : "change", x.state]);
  assert.deepEqual(states, [
    ["model", "undo", "stands"],
    ["model", "undo", "changed"],
    ["model", "change", "stands"],
  ]);
  await until(() => t.audits().filter((a) => a.event === "claude_settings").length >= 3);
  assert.deepEqual(
    t.audits().filter((a) => a.event === "claude_settings").map((a) => [a.keys, a.undo]),
    [
      [["model"], undefined],
      [["model"], true],
      [["model"], true],
    ],
  );
  assert.equal((await t.undo(ph, "nope")).statusCode, 404);
  assert.equal((await t.send(ph, "POST", "/api/settings-history/undo", { id: 3 })).statusCode, 400);
  assert.equal((await t.app.inject({ method: "GET", url: "/api/settings-history?areas=claude", headers: LOCAL })).statusCode, 401);
});

test("what the laptop changed shows as such, and an undo never overwrites a value changed since", async () => {
  const t = await setup();
  const ph = await t.login();
  const [e] = (await t.put(ph, { alwaysThinkingEnabled: true })).json().entries as HistoryEntry[];
  fs.writeFileSync(SETTINGS, JSON.stringify({ ...t.settings(), alwaysThinkingEnabled: false, language: "korean" }, null, 2) + "\n");
  const raw = fs.readFileSync(SETTINGS, "utf8");
  const listed = await t.list(ph);
  const laptop = listed.filter((x) => x.laptop).map((x) => [x.key, x.before, x.after, x.device]);
  assert.deepEqual(laptop.sort(), [
    ["alwaysThinkingEnabled", true, false, undefined],
    ["language", undefined, "korean", undefined],
  ]);
  assert.equal(listed.find((x) => x.id === e.id)!.state, "changed");
  assert.equal((await t.list(ph)).filter((x) => x.laptop).length, 2, "found once");
  const refused = await t.undo(ph, e.id);
  assert.deepEqual([refused.statusCode, refused.json().error, refused.json().current], [409, "changed", false]);
  assert.equal(fs.readFileSync(SETTINGS, "utf8"), raw, "nothing written");
  const fromLaptop = listed.find((x) => x.laptop && x.key === "language")!;
  assert.equal((await t.undo(ph, fromLaptop.id)).statusCode, 200, "a laptop change is taken back too");
  assert.equal(t.settings().language, undefined);
});

test("lists are kept by the items that came and went, and taking one back leaves the items changed since", async () => {
  const t = await setup();
  const ph = await t.login();
  const [e] = (await t.put(ph, { "permissions.allow": ["Bash(ls)", "Bash(npm test)"] })).json().entries as HistoryEntry[];
  assert.deepEqual([e.added, e.removed, e.before, e.after], [["Bash(npm test)"], [], undefined, undefined]);
  const s = t.settings();
  fs.writeFileSync(SETTINGS, JSON.stringify({ ...s, permissions: { allow: ["Read", "Bash(ls)", "Bash(npm test)"] } }, null, 2) + "\n");
  assert.equal((await t.undo(ph, e.id)).statusCode, 200);
  assert.deepEqual((t.settings().permissions as { allow: string[] }).allow, ["Read", "Bash(ls)"]);
  const [gone] = (await t.put(ph, { "permissions.allow": ["Read"] })).json().entries as HistoryEntry[];
  assert.deepEqual([gone.added, gone.removed], [[], ["Bash(ls)"]]);
  assert.equal((await t.undo(ph, gone.id)).statusCode, 200);
  assert.deepEqual((t.settings().permissions as { allow: string[] }).allow, ["Read", "Bash(ls)"]);
});

test("the first backup brings back the screen's keys as the file had them, a value off the screen's choices too, and the rest stays", async () => {
  const t = await setup();
  const ph = await t.login();
  assert.equal((await t.app.inject({ method: "GET", url: "/api/settings-history/first", headers: ph })).statusCode, 404, "no backup before a change");
  await t.put(ph, { theme: "dark", model: "sonnet", includeGitInstructions: false });
  fs.writeFileSync(SETTINGS, JSON.stringify({ ...t.settings(), hooks: { Stop: [{ hooks: [] }] } }, null, 2) + "\n");
  const plan = await t.get(ph, "/api/settings-history/first");
  assert.deepEqual(
    (plan.changes as { key: string; before: unknown; after: unknown }[]).map((c) => [c.key, c.before, c.after]).sort(),
    [
      ["includeGitInstructions", false, undefined],
      ["model", "sonnet", "opus"],
      ["theme", "dark", "my-own-theme"],
    ],
  );
  assert.equal((await t.send(ph, "POST", "/api/settings-history/first", { hash: "stale" })).statusCode, 409);
  const done = await t.send(ph, "POST", "/api/settings-history/first", { hash: plan.hash });
  assert.equal(done.statusCode, 200);
  const s = t.settings();
  assert.deepEqual([s.model, s.theme, s.includeGitInstructions, s.hooks], ["opus", "my-own-theme", undefined, { Stop: [{ hooks: [] }] }]);
  assert.ok((done.json().entries as HistoryEntry[]).every((x) => x.first && x.device === "phone"));
  assert.equal((done.json().entries as HistoryEntry[]).length, 3);
  const listed = await t.get(ph, "/api/settings-history?areas=claude");
  assert.ok(listed.backups >= 1 && typeof listed.firstBackup === "number");
});

test("ccrc's switches and file folders are recorded and undone; putting removed folders back asks a remote device for a recent passkey", async () => {
  const t = await setup();
  const ph = await t.login();
  const on = await t.send(ph, "POST", "/api/options/vscode-archive", { on: true });
  const sw = on.json().entry as HistoryEntry;
  assert.deepEqual([sw.area, sw.key, sw.before, sw.after], ["ccrc", "vscodeArchive", false, true]);
  assert.equal((await t.undo(ph, sw.id)).statusCode, 200);
  assert.deepEqual([t.state.vscodeArchive, readConfig(paths.configFile).raw.vscodeArchive], [false, false]);

  const removed = await t.send(ph, "POST", "/api/file-roots", { remove: "~/work/a" });
  const [r] = removed.json().entries as HistoryEntry[];
  assert.deepEqual([r.added, r.removed], [[], ["~/work/a", path.join(HOME, "work/a") + "/"]], "both entries naming the folder went");
  const asked = await t.undo(ph, r.id);
  assert.deepEqual([asked.statusCode, asked.json().error], [403, "step_up_required"]);
  assert.deepEqual(t.state.entries, ["~/work/b"]);
  const local = await t.login(LOCAL);
  assert.equal((await t.undo(local, r.id)).statusCode, 200, "the laptop is not asked");
  assert.deepEqual(t.state.entries, ["~/work/b", "~/work/a", path.join(HOME, "work/a") + "/"], "both come back as written");
  assert.deepEqual(readConfig(paths.configFile).raw.fileRoots, t.state.entries);

  const added = await t.send(local, "POST", "/api/file-roots", { add: "~/work/b/../a/../b" });
  assert.equal(added.statusCode, 409, "already listed");
  t.state.entries = ["~/work/a"];
  fs.writeFileSync(paths.configFile, JSON.stringify({ ...readConfig(paths.configFile).raw, fileRoots: ["~/work/a"] }));
  const laptop = (await t.list(local, "ccrc")).find((x) => x.laptop)!;
  assert.deepEqual([laptop.key, laptop.added, laptop.removed?.length], ["fileRoots", [], 2]);
  assert.equal((await t.list(local, "ccrc")).find((x) => x.id === r.id)!.state, "changed");
  await until(() => t.audits().some((a) => a.event === "file_root_added" && a.undo));
  assert.equal(t.audits().filter((a) => a.event === "file_root_added" && a.undo).length, 2);
});

test("a passkey removed comes back for the login that removed it, and a registration is not undone here", async () => {
  const t = await setup();
  const ph = await t.login();
  const key = new Authenticator();
  const reg = (await t.send(ph, "POST", "/api/passkeys/register/options", { password: PASSWORD })).json().options;
  const made = await t.send(ph, "POST", "/api/passkeys/register", { credential: key.create(reg, ORIGIN) });
  const added = made.json().entry as HistoryEntry;
  assert.deepEqual([added.area, (added.after as { device: string }).device, added.target?.length], ["passkey", "phone", 12]);
  assert.deepEqual((await t.undo(ph, added.id)).json(), { error: "not_restorable" });
  const id = made.json().passkey.id as string;
  const gone = await t.send(ph, "POST", "/api/passkeys/remove", { id, password: PASSWORD });
  const removed = gone.json().entry as HistoryEntry;
  assert.equal(t.passkeys.list().length, 0);
  assert.deepEqual((await t.list(ph, "passkey")).map((x) => [x.id === removed.id, x.state]), [
    [true, "stands"],
    [false, "fixed"],
  ]);
  assert.equal((await t.undo(ph, removed.id)).statusCode, 200);
  assert.deepEqual(t.passkeys.list().map((p) => p.id), [id]);
  assert.deepEqual((await t.undo(ph, removed.id)).json(), { error: "not_restorable" }, "once");
  await t.send(ph, "POST", "/api/passkeys/remove", { id, password: PASSWORD });
  const again = (await t.list(ph, "passkey"))[0];
  await t.login(LOCAL);
  assert.equal((await t.undo(await t.login(LOCAL), again.id)).statusCode, 409, "another login does not bring it back");
  await until(() => t.audits().some((a) => a.event === "passkey_restored"));
});

test("an undo or the first backup never sets a permission mode the phone cannot choose", async () => {
  const t = await setup();
  const ph = await t.login();
  const mode = () => (t.settings().permissions as Record<string, unknown>).defaultMode;
  const setMode = (m: string) => fs.writeFileSync(SETTINGS, JSON.stringify({ ...t.settings(), permissions: { allow: ["Bash(ls)"], defaultMode: m } }, null, 2) + "\n");
  setMode("bypassPermissions");
  const [e] = (await t.put(ph, { "permissions.defaultMode": "default" })).json().entries as HistoryEntry[];
  assert.deepEqual([e.before, e.after], ["bypassPermissions", "default"]);
  await t.put(ph, { theme: "dark" });
  assert.equal((await t.list(ph)).find((x) => x.id === e.id)!.state, "fixed", "listed without an undo");
  const refused = await t.undo(ph, e.id);
  assert.deepEqual([refused.statusCode, refused.json().error], [403, "not_allowed"]);
  assert.equal(mode(), "default");

  setMode("bypassPermissions");
  await t.list(ph);
  setMode("plan");
  const laptop = (await t.list(ph)).find((x) => x.laptop && x.before === "bypassPermissions")!;
  assert.deepEqual([laptop.key, laptop.after, laptop.state], ["permissions.defaultMode", "plan", "fixed"]);
  assert.equal((await t.undo(ph, laptop.id)).statusCode, 403);
  assert.equal(mode(), "plan");

  const plan = await t.get(ph, "/api/settings-history/first");
  assert.ok(!(plan.changes as { key: string }[]).some((c) => c.key === "permissions.defaultMode"), "the first backup's mode is left out");
  assert.deepEqual(plan.kept, ["permissions.defaultMode"]);
  assert.equal((await t.send(ph, "POST", "/api/settings-history/first", { hash: plan.hash })).statusCode, 200);
  assert.equal(mode(), "plan");
  assert.equal(t.settings().theme, "my-own-theme", "the rest of the first backup comes back");
});

test("a removed passkey comes back only on the device that removed it", async () => {
  const t = await setup();
  const ph = await t.login();
  const key = new Authenticator();
  const reg = (await t.send(ph, "POST", "/api/passkeys/register/options", { password: PASSWORD })).json().options;
  const id = (await t.send(ph, "POST", "/api/passkeys/register", { credential: key.create(reg, ORIGIN) })).json().passkey.id as string;
  const removed = (await t.send(ph, "POST", "/api/passkeys/remove", { id, password: PASSWORD })).json().entry as HistoryEntry;
  const tablet = { ...ph, "x-forwarded-for": "100.64.0.3" };
  assert.equal((await t.list(tablet, "passkey")).find((x) => x.id === removed.id)!.state, "fixed");
  assert.deepEqual((await t.undo(tablet, removed.id)).json(), { error: "not_restorable" }, "the same login on another device");
  assert.equal(t.passkeys.list().length, 0);
  assert.equal((await t.list(ph, "passkey")).find((x) => x.id === removed.id)!.state, "stands");
  assert.equal((await t.undo(ph, removed.id)).statusCode, 200);
  assert.deepEqual(t.passkeys.list().map((p) => p.id), [id]);
});

test("a torn last line keeps the next entry, a line of another shape is left out, and only the days kept are listed", () => {
  const dir = tempDir();
  const h = new SettingsHistory(path.join(dir, "h.jsonl"), path.join(dir, "seen.json"));
  const now = Date.now();
  h.add({ area: "claude", key: "model", before: "a", after: "b" }, now - 200 * 86_400_000);
  const kept = h.add({ area: "claude", key: "model", before: "b", after: "c" }, now - 2000);
  assert.deepEqual(h.entries().map((e) => e.id), [kept.id], "a change older than the days kept is not listed");
  fs.appendFileSync(h.file, '{"id":"torn","at":1');
  const next = h.add({ area: "claude", key: "theme", after: "dark" }, now - 1000);
  fs.appendFileSync(h.file, JSON.stringify({ id: "odd", at: now, area: "claude", key: "permissions.allow", added: "Bash(ls)" }) + "\n");
  assert.deepEqual(h.entries().map((e) => e.id), [kept.id, next.id]);
});

test("a list only reordered or with an item doubled is no change", () => {
  const dir = tempDir();
  const h = new SettingsHistory(path.join(dir, "h.jsonl"), path.join(dir, "seen.json"));
  h.observe("claude", { "permissions.allow": ["Read", "Bash(ls)"] }, undefined, 1000);
  assert.deepEqual(h.observe("claude", { "permissions.allow": ["Bash(ls)", "Read", "Read"] }, undefined, 2000), []);
  const [made] = h.observe("claude", { "permissions.allow": ["Bash(ls)", "Read", "Write"] }, undefined, 3000);
  assert.deepEqual([made.added, made.removed], [["Write"], []]);
  assert.equal(h.entries(4000).length, 1);
});

test("two undos of one change at once: one takes it back, the other is refused", async () => {
  const t = await setup();
  const ph = await t.login();
  const [e] = (await t.put(ph, { theme: "dark" })).json().entries as HistoryEntry[];
  const both = await Promise.all([t.undo(ph, e.id), t.undo(ph, e.id)]);
  assert.deepEqual(both.map((r) => r.statusCode).sort(), [200, 409]);
  assert.equal(t.settings().theme, "my-own-theme");
  assert.equal((await t.list(ph)).filter((x) => x.undoes === e.id).length, 1);
});

const DIRS = "permissions.additionalDirectories";
const dirsOf = (s: Record<string, unknown>) => (s.permissions as { additionalDirectories?: unknown } | undefined)?.additionalDirectories;
const withDirs = (s: Record<string, unknown>, dirs: string[]) => fs.writeFileSync(SETTINGS, JSON.stringify({ ...s, permissions: { ...(s.permissions as object), additionalDirectories: dirs } }, null, 2) + "\n");

test("a folder new to Claude Code's additional directories is added as a file root is: by its path, a recent passkey remotely, then the folder it is", async () => {
  const t = await setup();
  const ph = await t.login();
  const put = (dirs: string[], h = ph) => t.put(h, { [DIRS]: dirs });
  const plain = path.join(HOME, "work/a");
  const raw = fs.readFileSync(SETTINGS, "utf8");
  const wide: [string, string][] = [
    [HOME, "home"],
    ["/", "root"],
    [ROOT, "holds_home"],
    [path.join(ROOT, "claude"), "claude"],
    [path.join(ROOT, "state"), "ccrc"],
    [path.join(HOME, ".ssh"), "secret"],
  ];
  for (const [entry, reason] of wide) {
    const r = await put([entry]);
    assert.deepEqual([r.statusCode, r.json()], [422, { error: "refused", reason, key: DIRS, entry }], entry);
  }
  const asked = await put([plain]);
  assert.deepEqual([asked.statusCode, asked.json()], [403, { error: "step_up_required", minutes: 15 }], "a remote device without a recent passkey");
  assert.equal(fs.readFileSync(SETTINGS, "utf8"), raw, "nothing written");

  const key = new Authenticator();
  const reg = (await t.send(ph, "POST", "/api/passkeys/register/options", { password: PASSWORD })).json().options;
  assert.equal((await t.send(ph, "POST", "/api/passkeys/register", { credential: key.create(reg, ORIGIN) })).statusCode, 200);
  assert.equal((await put([plain])).statusCode, 200, "registering a passkey confirms the login");
  assert.deepEqual(dirsOf(t.settings()), [plain]);
  assert.deepEqual((await put(["/"])).json().reason, "root", "a recent passkey does not let a wide folder in");
  fs.writeFileSync(path.join(HOME, "work/file.txt"), "x");
  assert.deepEqual((await put([path.join(HOME, "work/file.txt")])).json().reason, "not_folder");
  assert.equal((await put([path.join(HOME, "work/gone")])).statusCode, 200, "a folder not made yet is judged by its path");
  fs.symlinkSync(HOME, path.join(ROOT, "to-home"));
  assert.deepEqual((await put([path.join(ROOT, "to-home")])).json().reason, "home", "judged by the folder a link leads to");

  t.leases.current()!.verifiedAt = Date.now() - 16 * 60_000;
  withDirs(t.settings(), ["/", plain]);
  assert.equal((await put(["/", plain, path.join(HOME, "work/b")])).statusCode, 403, "only the folder new to the list is judged");
  assert.equal((await put(["/"])).statusCode, 200, "a list the laptop made wide is still edited");
  assert.equal((await t.put(ph, { model: "sonnet" })).statusCode, 200);
  assert.equal((await put([])).statusCode, 200);
  assert.deepEqual(dirsOf(t.settings()), []);

  const local = await t.login(LOCAL);
  assert.equal((await put([path.join(HOME, "work/b")], local)).statusCode, 200, "the laptop is not asked for a passkey");
  assert.deepEqual((await put([path.join(HOME, "work/b"), HOME], local)).json().reason, "home", "the laptop is held to the same rules");
  assert.deepEqual(dirsOf(t.settings()), [path.join(HOME, "work/b")]);

  await until(() => t.audits().filter((a) => a.event === "file_root_refused").length >= 10);
  assert.deepEqual(
    t.audits()
      .filter((a) => a.event === "file_root_refused")
      .map((a) => [a.device, a.reason, a.key]),
    [...wide.map(([, reason]) => ["phone", reason, DIRS]), ["phone", "root", DIRS], ["phone", "not_folder", DIRS], ["phone", "home", DIRS], ["local", "home", DIRS]],
  );
});

test("an undo or the first backup that puts folders back in the additional directories is held to the same rules", async () => {
  const plain = path.join(HOME, "work/a");
  const t = await setup();
  const ph = await t.login();
  withDirs(t.settings(), [plain, "~"]);
  const [e] = (await t.put(ph, { [DIRS]: [] })).json().entries as HistoryEntry[];
  assert.deepEqual(e.removed, [plain, "~"]);
  const back = await t.undo(ph, e.id);
  assert.deepEqual([back.statusCode, back.json()], [422, { error: "refused", reason: "home", key: DIRS, entry: "~" }]);
  const plan = await t.get(ph, "/api/settings-history/first");
  const first = await t.send(ph, "POST", "/api/settings-history/first", { hash: plan.hash });
  assert.deepEqual([first.statusCode, first.json().reason], [422, "home"]);
  assert.deepEqual(dirsOf(t.settings()), []);

  const u = await setup();
  const phone = await u.login();
  withDirs(u.settings(), [plain]);
  const [gone] = (await u.put(phone, { [DIRS]: [] })).json().entries as HistoryEntry[];
  assert.deepEqual([(await u.undo(phone, gone.id)).statusCode, dirsOf(u.settings())], [403, []], "a remote device confirms with a recent passkey");
  const firstPlan = await u.get(phone, "/api/settings-history/first");
  assert.equal((await u.send(phone, "POST", "/api/settings-history/first", { hash: firstPlan.hash })).statusCode, 403);
  withDirs(u.settings(), [path.join(HOME, "work/b")]);
  const laptop = (await u.list(phone)).find((x) => x.laptop && x.key === DIRS)!;
  assert.equal((await u.undo(phone, laptop.id)).statusCode, 200, "taking an addition back asks for nothing");
  assert.deepEqual(dirsOf(u.settings()), undefined);
  const local = await u.login(LOCAL);
  assert.equal((await u.undo(local, gone.id)).statusCode, 200);
  assert.deepEqual(dirsOf(u.settings()), [plain]);
  await u.put(local, { [DIRS]: [] });
  const again = await u.get(local, "/api/settings-history/first");
  assert.equal((await u.send(local, "POST", "/api/settings-history/first", { hash: again.hash })).statusCode, 200);
  assert.deepEqual(dirsOf(u.settings()), [plain]);
});
