import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Writable } from "node:stream";
import { Audit } from "../src/audit.ts";
import { checkCredentials, setCredentials } from "../src/auth.ts";
import { DeviceGate } from "../src/devices.ts";
import type { Hub } from "../src/hub.ts";
import { Doctor } from "../src/doctor.ts";
import { Leases } from "../src/lease.ts";
import { Push } from "../src/push/index.ts";
import { buildServer, loggedUrl } from "../src/server.ts";
import { Uploads } from "../src/uploads.ts";
import type { SessionManager } from "../src/sessions/manager.ts";
import { Store } from "../src/store.ts";
import { tempDir } from "./helpers.ts";

const ORIGIN = { origin: "http://localhost:80" };
const status = async () => ({ Peer: { a: { DNSName: "phone.example.ts.net.", TailscaleIPs: ["100.64.0.2"] } } });

async function setup(log?: { stream: NodeJS.WritableStream }, o: { allowLocal?: boolean } = {}) {
  const credentialsFile = path.join(tempDir(), "state.json");
  const store = new Store(credentialsFile);
  const leases = new Leases(store, 60);
  let vscodeArchive = false;
  let continueAfterVscode = true;
  const manager = {
    list: async () => [],
    folders: async () => [],
    modelList: async () => [],
    brokerSessions: () => ({ mode: "off", ready: false }),
    vscodeArchiveOn: () => vscodeArchive,
    setVscodeArchive: (on: boolean) => (vscodeArchive = on),
    continueAfterVscode: () => continueAfterVscode,
    setContinueAfterVscode: (on: boolean) => (continueAfterVscode = on),
    fileRoots: () => ["/opt/notes"],
    vscodeChat: () => ({ contextUsageThreshold: 30, promptSuggestions: true, pinPrompt: false }),
  } as unknown as SessionManager;
  const hub = { attach() {} } as unknown as Hub;
  const auditFile = path.join(tempDir(), "audit.jsonl");
  const app = await buildServer({
    store,
    leases,
    gate: new DeviceGate(["phone"], o.allowLocal ?? true, status),
    audit: new Audit(auditFile),
    manager,
    hub,
    uploads: new Uploads(tempDir()),
    push: new Push(tempDir()),
    doctor: new Doctor(),
    webDir: tempDir(),
    logLevel: log ? "info" : "silent",
    logStream: log?.stream,
    version: () => "v0.7.0-2-gabcdef1",
  });
  return { app, store, leases, auditFile, credentialsFile };
}

function cookieOf(res: { headers: Record<string, unknown> }): string {
  const raw = String(res.headers["set-cookie"] ?? "");
  return raw.split(";")[0];
}

test("login works only after credentials are set", async () => {
  const { app, store } = await setup();
  const login = { method: "POST" as const, url: "/api/login", headers: ORIGIN, payload: { id: "owner", password: "correct horse battery" } };
  assert.equal((await app.inject(login)).statusCode, 401);
  await setCredentials(store, "owner", "correct horse battery");
  const res = await app.inject(login);
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers["set-cookie"]), /HttpOnly/);
  assert.match(String(res.headers["set-cookie"]), /SameSite=Strict/);
  const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie: cookieOf(res) } });
  assert.deepEqual(me.json(), { configured: true, loggedIn: true, device: "local", leaseIdleMinutes: 60, loginSetAt: store.state.user!.changedAt });
});

test("me says the login's idle time and when its password was set only while logged in", async () => {
  const { app, store, leases } = await setup();
  await setCredentials(store, "owner", "correct horse battery");
  assert.deepEqual((await app.inject({ method: "GET", url: "/api/me" })).json(), { configured: true, loggedIn: false, device: "local" });
  const login = await app.inject({ method: "POST", url: "/api/login", headers: ORIGIN, payload: { id: "owner", password: "correct horse battery" } });
  const cookie = cookieOf(login);
  const first = (await app.inject({ method: "GET", url: "/api/me", headers: { cookie } })).json();
  leases.setIdleMinutes(90);
  await new Promise((r) => setTimeout(r, 5));
  await setCredentials(store, "owner", "another horse battery");
  const again = (await app.inject({ method: "GET", url: "/api/me", headers: { cookie } })).json();
  assert.equal(again.loggedIn, true, "a new password keeps the login");
  assert.equal(again.leaseIdleMinutes, 90);
  assert.notEqual(again.loginSetAt, first.loginSetAt);
  assert.equal(again.loginSetAt, store.state.user!.changedAt);
});

test("a second login asks before taking over, then ends the first", async () => {
  const { app, store } = await setup();
  await setCredentials(store, "owner", "correct horse battery");
  const payload = { id: "owner", password: "correct horse battery" };
  const first = await app.inject({ method: "POST", url: "/api/login", headers: ORIGIN, payload });
  const second = await app.inject({ method: "POST", url: "/api/login", headers: { ...ORIGIN, "x-forwarded-for": "100.64.0.2" }, payload });
  assert.equal(second.statusCode, 409);
  assert.equal(second.json().device, "local");
  const takeover = await app.inject({ method: "POST", url: "/api/login", headers: { ...ORIGIN, "x-forwarded-for": "100.64.0.2" }, payload: { ...payload, takeover: true } });
  assert.equal(takeover.statusCode, 200);
  const old = await app.inject({ method: "GET", url: "/api/sessions", headers: { cookie: cookieOf(first) } });
  assert.equal(old.statusCode, 401);
  const fresh = await app.inject({ method: "GET", url: "/api/sessions", headers: { cookie: cookieOf(takeover), "x-forwarded-for": "100.64.0.2" } });
  assert.equal(fresh.statusCode, 200);
});

test("state-changing requests need a matching Origin", async () => {
  const { app, store } = await setup();
  await setCredentials(store, "owner", "correct horse battery");
  const payload = { id: "owner", password: "correct horse battery" };
  assert.equal((await app.inject({ method: "POST", url: "/api/login", payload })).statusCode, 403);
  assert.equal((await app.inject({ method: "POST", url: "/api/login", headers: { origin: "https://evil.example" }, payload })).statusCode, 403);
});

test("only viewed pages answer a request for a frame", async () => {
  const { app, store } = await setup();
  await setCredentials(store, "owner", "correct horse battery");
  const login = await app.inject({ method: "POST", url: "/api/login", headers: ORIGIN, payload: { id: "owner", password: "correct horse battery" } });
  const cookie = cookieOf(login);
  for (const dest of ["iframe", "frame", "embed", "object"]) {
    for (const url of ["/api/me", "/api/sessions", "/", "/index.html"]) {
      const res = await app.inject({ method: "GET", url, headers: { cookie, "sec-fetch-dest": dest } });
      assert.equal(res.statusCode, 403, `${dest} ${url}`);
      assert.deepEqual(res.json(), { error: "framed" });
    }
  }
  assert.equal((await app.inject({ method: "GET", url: "/api/sessions", headers: { cookie, "sec-fetch-dest": "empty" } })).statusCode, 200);
  const view = await app.inject({ method: "GET", url: `/api/view/${"A".repeat(43)}/x.html`, headers: { "sec-fetch-dest": "iframe" } });
  assert.equal(view.statusCode, 401, "a view key's own answer");
  assert.ok(!view.body.includes("framed"));
});

test("unknown tailnet machines are refused before anything else", async () => {
  const { app } = await setup();
  const res = await app.inject({ method: "GET", url: "/api/me", headers: { "x-forwarded-for": "100.64.0.3" } });
  assert.equal(res.statusCode, 403);
});

test("an address's refused requests go to the audit log once a minute, with how many were refused", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { app, auditFile } = await setup();
  const refuse = async (ip: string) => assert.equal((await app.inject({ method: "GET", url: "/api/me", headers: { "x-forwarded-for": ip } })).statusCode, 403);
  const lines = () => fs.readFileSync(auditFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { event: string; ip?: string; refused?: number });
  for (let i = 0; i < 100; i++) await refuse("100.64.0.9");
  await refuse("100.64.0.10");
  assert.deepEqual(lines().map((l) => [l.event, l.ip, l.refused]), [["device_denied", "100.64.0.9", 1], ["device_denied", "100.64.0.10", 1]]);
  t.mock.timers.tick(60_000);
  await refuse("100.64.0.9");
  assert.deepEqual(lines().at(-1), { ts: new Date().toISOString(), event: "device_denied", ip: "100.64.0.9", refused: 100 }, "the 99 held back and this one");
});

test("addresses past the many the audit log counts one by one within a minute are told together, once a minute", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { app, auditFile } = await setup();
  const refuse = async (ip: string) => assert.equal((await app.inject({ method: "GET", url: "/api/me", headers: { "x-forwarded-for": ip } })).statusCode, 403);
  const lines = () => fs.readFileSync(auditFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  const many = Array.from({ length: 300 }, (_, i) => `100.64.${1 + (i >> 8)}.${i & 255}`);
  for (const ip of many) await refuse(ip);
  assert.deepEqual(lines().filter((l) => l.ip).length, 256);
  assert.deepEqual(lines().at(-1), { ts: new Date().toISOString(), event: "device_denied", refused: 1, reason: "many" });
  await refuse(many[0]);
  await refuse(many[299]);
  assert.equal(lines().length, 257, "an address counted lately, and one more of the others");

  t.mock.timers.tick(60_000);
  await refuse(many[299]);
  assert.deepEqual(lines().at(-1), { ts: new Date().toISOString(), event: "device_denied", ip: many[299], refused: 1 }, "the least lately told makes room once its minute is over");
  for (const ip of many) await refuse(ip);
  const many2 = lines().filter((l) => l.reason === "many");
  assert.deepEqual(many2.at(-1), { ts: new Date().toISOString(), event: "device_denied", refused: 45, reason: "many" }, "the others held back and this one");
  assert.equal(lines().length, 257 + 1 + 255 + 1);
});

test("refusals without a tailnet address go to the audit log by why, with the Host a request not through tailscale serve gave", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { app, auditFile } = await setup(undefined, { allowLocal: false });
  const refuse = async (host: string) => assert.equal((await app.inject({ method: "GET", url: "/api/me", headers: { host } })).statusCode, 403, host);
  const lines = () => fs.readFileSync(auditFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  await refuse("localhost:8737");
  await refuse("100.64.0.1:8737");
  await refuse("192.0.2.10");
  await refuse("127.0.0.1");
  assert.deepEqual(
    lines().map(({ ts: _, ...l }) => l),
    [
      { event: "device_denied", refused: 1, reason: "local" },
      { event: "device_denied", refused: 1, reason: "no_forward", host: "100.64.0.1" },
    ],
  );
  t.mock.timers.tick(60_000);
  await refuse("192.0.2.11");
  assert.deepEqual(lines().at(-1), { ts: new Date().toISOString(), event: "device_denied", refused: 2, reason: "no_forward", host: "192.0.2.11" }, "another Host counts with the rest");
});

test("ping answers the version without a login, to this machine even when allowLocal is off", async () => {
  const { app } = await setup(undefined, { allowLocal: false });
  const local = await app.inject({ method: "GET", url: "/api/ping" });
  assert.equal(local.statusCode, 200);
  assert.deepEqual(local.json(), { ok: true, version: "v0.7.0-2-gabcdef1" });
  assert.equal((await app.inject({ method: "GET", url: "/api/ping?x=1" })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/api/me" })).statusCode, 403, "nothing else is let in");
  assert.equal((await app.inject({ method: "GET", url: "/api/ping", headers: { "x-forwarded-for": "100.64.0.2" } })).statusCode, 200, "an allowed device");
  assert.equal((await app.inject({ method: "GET", url: "/api/ping", headers: { "x-forwarded-for": "100.64.0.3" } })).statusCode, 403, "another machine");
  assert.equal((await app.inject({ method: "GET", url: "/api/ping", remoteAddress: "100.64.0.3" })).statusCode, 403, "not through tailscale serve");
});

test("options say how broker sessions sign in", async () => {
  const { app, store } = await setup();
  await setCredentials(store, "owner", "correct horse battery");
  const login = await app.inject({ method: "POST", url: "/api/login", headers: ORIGIN, payload: { id: "owner", password: "correct horse battery" } });
  const res = await app.inject({ method: "GET", url: "/api/options", headers: { cookie: cookieOf(login) } });
  assert.deepEqual(res.json().brokerSessions, { mode: "off", ready: false });
  assert.deepEqual(res.json().fileRoots, ["/opt/notes"], "and which folders every session's files may open from");
  assert.deepEqual(res.json().vscodeChat, { contextUsageThreshold: 30, promptSuggestions: true, pinPrompt: false }, "and the chat settings of VS Code the phone follows");
});

test("the phone turns the VS Code archive on and off in config.json, and nothing else", async (t) => {
  const dir = tempDir();
  const saved = process.env.CCRC_CONFIG_DIR;
  process.env.CCRC_CONFIG_DIR = dir;
  t.after(() => (saved === undefined ? delete process.env.CCRC_CONFIG_DIR : (process.env.CCRC_CONFIG_DIR = saved)));
  const file = path.join(dir, "config.json");
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, port: 0, roots: ["/home/user/work"], updateCheck: false }, null, 2) + "\n");
  const { app, store } = await setup();
  await setCredentials(store, "owner", "correct horse battery");
  const login = await app.inject({ method: "POST", url: "/api/login", headers: ORIGIN, payload: { id: "owner", password: "correct horse battery" } });
  const headers = { ...ORIGIN, cookie: cookieOf(login) };
  assert.equal((await app.inject({ method: "GET", url: "/api/options", headers })).json().vscodeArchive, false);
  const on = await app.inject({ method: "POST", url: "/api/options/vscode-archive", headers, payload: { on: true } });
  assert.deepEqual(on.json(), { vscodeArchive: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { schemaVersion: 1, port: 0, roots: ["/home/user/work"], updateCheck: false, vscodeArchive: true });
  assert.equal((await app.inject({ method: "GET", url: "/api/options", headers })).json().vscodeArchive, true);
  for (const payload of [{ on: "yes" }, {}, { on: true, port: 1 }]) {
    const res = await app.inject({ method: "POST", url: "/api/options/vscode-archive", headers, payload });
    assert.equal(res.statusCode, Object.hasOwn(payload, "port") ? 200 : 400, JSON.stringify(payload));
  }
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).port, 0, "only the one key is written");
  assert.equal((await app.inject({ method: "POST", url: "/api/options/vscode-archive", headers: ORIGIN, payload: { on: false } })).statusCode, 401);
  fs.writeFileSync(file, "{ broken");
  assert.deepEqual((await app.inject({ method: "POST", url: "/api/options/vscode-archive", headers, payload: { on: false } })).json(), { error: "config_unwritable" });
  assert.equal((await app.inject({ method: "GET", url: "/api/options", headers })).json().vscodeArchive, true, "a file that cannot be written changes nothing");
});

test("the phone turns running on a turn VS Code left on and off in config.json, on unless set", async (t) => {
  const dir = tempDir();
  const saved = process.env.CCRC_CONFIG_DIR;
  process.env.CCRC_CONFIG_DIR = dir;
  t.after(() => (saved === undefined ? delete process.env.CCRC_CONFIG_DIR : (process.env.CCRC_CONFIG_DIR = saved)));
  const file = path.join(dir, "config.json");
  fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, port: 0, updateCheck: false }, null, 2) + "\n");
  const { app, store } = await setup();
  await setCredentials(store, "owner", "correct horse battery");
  const login = await app.inject({ method: "POST", url: "/api/login", headers: ORIGIN, payload: { id: "owner", password: "correct horse battery" } });
  const headers = { ...ORIGIN, cookie: cookieOf(login) };
  assert.equal((await app.inject({ method: "GET", url: "/api/options", headers })).json().continueAfterVscode, true);
  const off = await app.inject({ method: "POST", url: "/api/options/continue-after-vscode", headers, payload: { on: false } });
  assert.deepEqual(off.json(), { continueAfterVscode: false });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { schemaVersion: 1, port: 0, updateCheck: false, continueAfterVscode: false });
  assert.equal((await app.inject({ method: "GET", url: "/api/options", headers })).json().continueAfterVscode, false);
  assert.equal((await app.inject({ method: "POST", url: "/api/options/continue-after-vscode", headers, payload: { on: "no" } })).statusCode, 400);
  assert.equal((await app.inject({ method: "POST", url: "/api/options/continue-after-vscode", headers: ORIGIN, payload: { on: true } })).statusCode, 401);
});

test("session data needs a login", async () => {
  const { app } = await setup();
  assert.equal((await app.inject({ method: "GET", url: "/api/sessions" })).statusCode, 401);
  assert.equal((await app.inject({ method: "GET", url: "/api/options" })).statusCode, 401);
});

test("API answers say no-store unless their route says how to keep them; the rest of the app is left as it is", async () => {
  const { app, store } = await setup();
  app.get("/api/kept", async (_req, reply) => reply.header("Cache-Control", "private, no-cache").send({ ok: true }));
  await setCredentials(store, "owner", "correct horse battery");
  const cookie = cookieOf(await app.inject({ method: "POST", url: "/api/login", headers: ORIGIN, payload: { id: "owner", password: "correct horse battery" } }));
  for (const url of ["/api/sessions", "/api/options", "/api/me", "/api/push/key", "/api/ping", "/api/nowhere", "/%61pi/sessions", "/api/%73essions"]) {
    assert.equal((await app.inject({ method: "GET", url, headers: { cookie } })).headers["cache-control"], "no-store", url);
  }
  assert.equal((await app.inject({ method: "GET", url: "/api/sessions" })).headers["cache-control"], "no-store", "a refusal too");
  assert.equal((await app.inject({ method: "GET", url: "/" })).headers["cache-control"], undefined);
  assert.equal((await app.inject({ method: "GET", url: "/api/kept", headers: { cookie } })).headers["cache-control"], "private, no-cache");
});

test("logout ends the login", async () => {
  const { app, store } = await setup();
  await setCredentials(store, "owner", "correct horse battery");
  const res = await app.inject({ method: "POST", url: "/api/login", headers: ORIGIN, payload: { id: "owner", password: "correct horse battery" } });
  const cookie = cookieOf(res);
  assert.equal((await app.inject({ method: "POST", url: "/api/logout", headers: { ...ORIGIN, cookie } })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/api/sessions", headers: { cookie } })).statusCode, 401);
});

test("a password changed from the phone keeps its login, and one whose login left the file meanwhile is not saved", async () => {
  const { app, store, credentialsFile } = await setup();
  await setCredentials(store, "owner", "correct horse battery");
  const cookie = cookieOf(await app.inject({ method: "POST", url: "/api/login", headers: ORIGIN, payload: { id: "owner", password: "correct horse battery" } }));
  const change = (current: string, next: string) => app.inject({ method: "POST", url: "/api/password", headers: { ...ORIGIN, cookie }, payload: { current, next } });
  assert.equal((await change("correct horse battery", "another horse battery")).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/api/sessions", headers: { cookie } })).statusCode, 200);

  const cli = new Store(credentialsFile);
  delete cli.state.lease;
  cli.save();
  const late = await change("another horse battery", "a third horse battery");
  assert.deepEqual([late.statusCode, late.json()], [401, { error: "unauthorized" }], "as `ccrc logout` wrote the file before the broker read it again");
  assert.deepEqual(await checkCredentials(new Store(credentialsFile), "owner", "another horse battery"), { ok: true });
});

test("request logs hide the token of a file ticket", async () => {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, done) {
      lines.push(String(chunk));
      done();
    },
  });
  const { app } = await setup({ stream });
  const token = "Zk3v9QxY2b7LmN4pR8sT1uW6yA0cE5gH-iJ_oKqMnBd";
  assert.equal((await app.inject({ method: "GET", url: `/api/file-ticket/${token}?download=1` })).statusCode, 401);
  await app.inject({ method: "GET", url: "/api/me" });
  const log = lines.join("");
  assert.ok(lines.length >= 2);
  assert.ok(!log.includes(token), "the token is not logged");
  assert.match(log, /"url":"\/api\/file-ticket\/\[redacted\]\?download=1"/);
  assert.match(log, /"url":"\/api\/me"/);
  assert.equal(loggedUrl(`/api/file-ticket/${token}`), "/api/file-ticket/[redacted]");
  assert.equal(loggedUrl("/api/sessions/x/file/ticket"), "/api/sessions/x/file/ticket");
  await app.close();
});
