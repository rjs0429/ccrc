import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, test } from "node:test";
import { deviceAllowed } from "../src/devices.ts";
import type { Hub } from "../src/hub.ts";
import type { ServerMsg } from "../src/protocol.ts";
import { MAX_PLAINTEXT } from "../src/push/encrypt.ts";
import { Push, PushError } from "../src/push/index.ts";
import { REUSE_MS, VapidTokens, generateVapidKeys } from "../src/push/vapid.ts";
import type { SessionManager } from "../src/sessions/manager.ts";
import { tempDir } from "./helpers.ts";
import { decrypt, newBrowser, readVapid } from "./push-browser.ts";

const A = "11111111-2222-4333-8444-555555555555";
const B = "22222222-3333-4444-8555-666666666666";
const APP = "https://laptop.example.ts.net";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(done: () => boolean, label: string, ms = 3000): Promise<void> {
  for (const end = Date.now() + ms; !done(); await sleep(5)) if (Date.now() > end) throw Error(`timed out waiting for ${label}`);
}

interface Received {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

// A push service on this machine. It answers with the given statuses in turn, then 201.
async function pushService(answers: number[] = []) {
  const received: Received[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      received.push({ url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(answers.shift() ?? 201).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received };
}

function setup(dir = tempDir(), retryMs = [30]) {
  const logs: string[] = [];
  const push = new Push(dir, {
    allow: (url) => url.hostname === "127.0.0.1",
    timing: { ownedMs: 5, retryMs },
    log: (line) => logs.push(line),
  });
  after(() => push.close());
  return { push, logs, dir };
}

test("a notification reaches the push service encrypted for the subscription and signed for the service", async () => {
  const service = await pushService();
  const { push, logs } = setup();
  const browser = newBrowser();
  const endpoint = `${service.origin}/push/device-1`;
  push.subscribe({ endpoint, keys: browser.keys }, undefined, { device: "phone", origin: APP });
  await push.test(endpoint);

  assert.equal(service.received.length, 1);
  const r = service.received[0];
  assert.equal(r.url, "/push/device-1");
  assert.equal(r.headers["content-encoding"], "aes128gcm");
  assert.equal(r.headers.ttl, "3600");
  assert.equal(r.headers.urgency, "normal");
  const vapid = readVapid(String(r.headers.authorization));
  assert.equal(vapid.valid, true);
  assert.equal(vapid.key, push.publicKey());
  assert.equal(vapid.claims.aud, service.origin);
  assert.equal(vapid.claims.sub, APP);
  assert.ok((vapid.claims.exp as number) <= Date.now() / 1000 + 24 * 3600);
  const sent = JSON.parse(decrypt(r.body, browser.privateKey, browser.auth).toString());
  assert.ok(Math.abs(sent.data.at - Date.now()) < 5000, "it says when it was made");
  assert.deepEqual(sent, { title: "ccrc", body: "테스트 알림입니다", tag: "test", data: { url: "/#/settings/alerts", at: sent.data.at } });
  assert.equal(push.status(endpoint).lastSent !== undefined, true);
  assert.deepEqual(logs, []);
});

test("the test notification and an announcement are written in each device's language", async () => {
  const service = await pushService();
  const { push } = setup();
  const devices = [newBrowser(), newBrowser()];
  const english = `${service.origin}/push/english`;
  const korean = `${service.origin}/push/korean`;
  push.subscribe({ endpoint: english, keys: devices[0].keys }, { lang: "en" }, { device: "phone", origin: APP });
  push.subscribe({ endpoint: korean, keys: devices[1].keys }, undefined, { device: "tablet", origin: APP });
  const body = (url: string, n = 0) => {
    const r = service.received.filter((x) => x.url === url)[n];
    return JSON.parse(decrypt(r.body, devices[url === "/push/english" ? 0 : 1].privateKey, devices[url === "/push/english" ? 0 : 1].auth).toString()).body;
  };
  await push.test(english);
  assert.equal(body("/push/english"), "This is a test notification");
  assert.equal(push.announce((lang) => ({ title: "ccrc", body: lang === "en" ? "hello" : "안녕", tag: "t", data: { url: "/" } })), true);
  await until(() => service.received.length === 3, "the announcements");
  assert.equal(body("/push/english", 1), "hello");
  assert.equal(body("/push/korean"), "안녕");
});

test("a request on a session nobody watches goes out with high urgency", async () => {
  const service = await pushService();
  const { push } = setup();
  const browser = newBrowser();
  const endpoint = `${service.origin}/push/device-2`;
  push.subscribe({ endpoint, keys: browser.keys }, { details: true }, { device: "phone", origin: "http://localhost:5173" });
  const manager = Object.assign(new EventEmitter(), {
    list: async () => [{ id: A, title: "Ship the release", cwd: "/home/u/app", lastModified: 0, state: "owned" }],
    waitingSessions: () => [A],
    unreadSessions: () => [],
    setClaudePush: () => {},
  });
  push.watch(manager as unknown as SessionManager, { isWatching: () => false, remoteActivity: () => undefined } as unknown as Hub);
  manager.emit("event", A, {
    t: "pending_add",
    sessionId: A,
    request: { id: "r1", kind: "permission", toolName: "Bash", input: { command: "rm -rf dist" }, allowAlways: false },
  } satisfies ServerMsg);
  await until(() => service.received.length > 0, "the notification");

  assert.equal(service.received.length, 1);
  const r = service.received[0];
  assert.equal(r.headers.urgency, "high");
  assert.equal("sub" in readVapid(String(r.headers.authorization)).claims, false, "an http page origin is not a contact");
  const payload = JSON.parse(decrypt(r.body, browser.privateKey, browser.auth).toString());
  const at = payload.data.at;
  assert.deepEqual(payload, { title: "Ship the release", body: "권한 요청 · Bash", tag: `${A}:permission`, data: { url: `/#/s/${A}`, at }, badge: 1, attention: { at, unseen: [], waiting: [A] } });
  const { at: _, ...counted } = push.badge(endpoint);
  assert.deepEqual(counted, { subscribed: true, badge: 1, unseen: [], waiting: [A] });
  const { at: when, ...none } = push.badge(`${service.origin}/push/unknown`);
  assert.deepEqual(none, { subscribed: false, badge: 0, unseen: [], waiting: [] });
  assert.equal(typeof when, "number");
});

// A session manager as the notifier sees it, with the sessions it counts.
function counting(unseen: string[], waiting: string[] = []) {
  return Object.assign(new EventEmitter(), {
    list: async () => [{ id: A, title: "Ship the release", cwd: "/home/u/app", lastModified: 0, state: "owned" }],
    waitingSessions: () => waiting,
    unreadSessions: () => unseen,
    setClaudePush: () => {},
  });
}

test("the test notification and an announcement carry the badge and the sessions it counts as well", async () => {
  const service = await pushService();
  const { push } = setup();
  const browser = newBrowser();
  const endpoint = `${service.origin}/push/counted`;
  push.subscribe({ endpoint, keys: browser.keys }, undefined, { device: "phone", origin: APP });
  push.watch(counting([B], [A]) as unknown as SessionManager, { isWatching: () => false, remoteActivity: () => undefined } as unknown as Hub);
  await push.test(endpoint);
  push.announce(() => ({ title: "ccrc", body: "0.8.0", tag: "ccrc-update", data: { url: "/#/settings/status" } }));
  await until(() => service.received.length === 2, "the announcement");
  for (const r of service.received) {
    const p = JSON.parse(decrypt(r.body, browser.privateKey, browser.auth).toString());
    assert.equal(p.badge, 2, p.tag);
    assert.deepEqual(p.attention, { at: p.data.at, unseen: [B], waiting: [A] }, p.tag);
  }
});

test("a notification too long with the sessions it counts goes without them", async () => {
  const service = await pushService();
  const { push } = setup();
  const browser = newBrowser();
  const endpoint = `${service.origin}/push/many`;
  push.subscribe({ endpoint, keys: browser.keys }, undefined, { device: "phone", origin: APP });
  const many = Array.from({ length: 120 }, (_, i) => `${String(i).padStart(8, "0")}-0000-4000-8000-000000000000`);
  const manager = counting(many, [A]);
  push.watch(manager as unknown as SessionManager, { isWatching: () => false, remoteActivity: () => undefined } as unknown as Hub);
  const ask = (id: string) =>
    manager.emit("event", A, { t: "pending_add", sessionId: A, request: { id, kind: "permission", toolName: "Bash", input: {}, allowAlways: false } } satisfies ServerMsg);
  ask("r1");
  await until(() => service.received.length === 1, "the notification");
  const plain = decrypt(service.received[0].body, browser.privateKey, browser.auth);
  assert.ok(plain.length <= MAX_PLAINTEXT);
  const p = JSON.parse(plain.toString());
  assert.equal(p.attention, undefined);
  assert.deepEqual([p.tag, p.badge, typeof p.data.at], [`${A}:permission`, 121, "number"]);
  many.length = 20;
  ask("r2");
  await until(() => service.received.length === 2, "the second notification");
  assert.equal(JSON.parse(decrypt(service.received[1].body, browser.privateKey, browser.auth).toString()).attention.unseen.length, 20, "twenty fit");
});

test("a subscription the push service no longer knows is removed", async () => {
  for (const gone of [404, 410]) {
    const service = await pushService([gone]);
    const { push, logs } = setup();
    const endpoint = `${service.origin}/push/old`;
    push.subscribe({ endpoint, keys: newBrowser().keys }, undefined, { device: "phone" });
    await assert.rejects(push.test(endpoint), (e: unknown) => e instanceof PushError && e.message === "push_failed" && e.status === gone);
    assert.deepEqual(push.status(endpoint), { subscribed: false });
    assert.equal(logs.length, 1);
    assert.match(logs[0], new RegExp(`^push: 127\\.0\\.0\\.1:\\d+ answered ${gone}$`));
  }
});

// A session manager with a request of session A waiting, and a way to ask another.
function asking(waiting = [A]) {
  const manager = Object.assign(new EventEmitter(), { list: async () => [], waitingSessions: () => waiting, unreadSessions: () => [], setClaudePush: () => {} });
  const ask = (id: string) =>
    manager.emit("event", A, { t: "pending_add", sessionId: A, request: { id, kind: "question", toolName: "AskUserQuestion", input: {}, allowAlways: false } } satisfies ServerMsg);
  return { manager, ask };
}

test("a busy push service gets the notification again as the retry schedule says, and no more", async () => {
  const service = await pushService([503, 201, 500, 500, 500]);
  const { push, logs } = setup(tempDir(), [40, 60]);
  const endpoint = `${service.origin}/push/busy`;
  push.subscribe({ endpoint, keys: newBrowser().keys }, undefined, { device: "phone" });
  const { manager, ask } = asking();
  push.watch(manager as unknown as SessionManager, { isWatching: () => false, remoteActivity: () => undefined } as unknown as Hub);

  ask("r1");
  await until(() => service.received.length === 2, "the second try");
  await until(() => push.status(endpoint).lastSent !== undefined, "the second try's answer");
  assert.equal(push.status(endpoint).lastError, undefined);
  const host = new URL(service.origin).host;
  assert.deepEqual(logs, [`push: ${host} answered 503; trying again in 0 s`, `push: ${host} took it on try 2`]);

  ask("r2");
  await until(() => service.received.length === 5, "three failed tries");
  await sleep(300);
  assert.equal(service.received.length, 5, "the last try is not tried again");
  assert.equal(push.status(endpoint).lastError?.status, 500);
  assert.equal(push.status(endpoint).subscribed, true);
  assert.equal(logs.at(-1), `push: ${host} answered 500; gave up after 3 tries`);
  assert.ok(logs.every((l) => !l.includes("질문")), "logs carry no notification text");
});

test("a try that is due is left out once a newer notification of its tag went, or its request was answered", async () => {
  const service = await pushService([503]);
  const { push, logs } = setup(tempDir(), [150]);
  const endpoint = `${service.origin}/push/later`;
  push.subscribe({ endpoint, keys: newBrowser().keys }, undefined, { device: "phone" });
  const waiting = [A];
  const { manager, ask } = asking(waiting);
  push.watch(manager as unknown as SessionManager, { isWatching: () => false, remoteActivity: () => undefined } as unknown as Hub);
  const host = new URL(service.origin).host;

  ask("r1");
  await until(() => service.received.length === 1, "the first try");
  ask("r2");
  await until(() => service.received.length === 2, "the newer notification");
  await sleep(300);
  assert.equal(service.received.length, 2, "the older one is not tried again");
  assert.equal(logs.at(-1), `push: not trying ${host} again: a newer notification replaced it`);

  const second = await pushService([503]);
  const other = `${second.origin}/push/answered`;
  push.subscribe({ endpoint: other, keys: newBrowser().keys }, undefined, { device: "tablet" });
  push.unsubscribe(endpoint);
  ask("r3");
  await until(() => second.received.length === 1, "the first try");
  waiting.length = 0;
  await sleep(300);
  assert.equal(second.received.length, 1, "an answered request is not notified again");
  assert.equal(logs.at(-1), `push: not trying ${new URL(second.origin).host} again: it no longer counts`);
});

test("a try that is due goes out stamped anew, with the sessions counted by then", async () => {
  const service = await pushService([503]);
  const { push } = setup(tempDir(), [60]);
  const browser = newBrowser();
  const endpoint = `${service.origin}/push/stamped`;
  push.subscribe({ endpoint, keys: browser.keys }, undefined, { device: "phone", origin: APP });
  const waiting = [A];
  const { manager, ask } = asking(waiting);
  push.watch(manager as unknown as SessionManager, { isWatching: () => false, remoteActivity: () => undefined } as unknown as Hub);
  ask("r1");
  await until(() => service.received.length === 1, "the first try");
  waiting.push(B);
  await until(() => service.received.length === 2, "the second try");
  const [first, again] = service.received.map((r) => JSON.parse(decrypt(r.body, browser.privateKey, browser.auth).toString()));
  assert.equal(again.tag, first.tag);
  assert.ok(again.data.at > first.data.at, "made again");
  assert.deepEqual([first.badge, again.badge], [1, 2]);
  assert.deepEqual(again.attention.waiting, [A, B]);
});

test("an unreachable push service counts as a failed send, logged with the network's code for it", async () => {
  const { push, logs } = setup();
  const closed = http.createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const { port } = closed.address() as AddressInfo;
  await new Promise((resolve) => closed.close(resolve));
  const endpoint = `http://127.0.0.1:${port}/push/none`;
  push.subscribe({ endpoint, keys: newBrowser().keys }, undefined, { device: "local" });
  await assert.rejects(push.test(endpoint), (e: unknown) => e instanceof PushError && e.status === 0);
  assert.equal(push.status(endpoint).lastError?.status, 0);
  assert.deepEqual(logs, [`push: 127.0.0.1:${port} answered nothing (fetch failed, ECONNREFUSED)`]);
});

test("a device counts as reachable by notification only through its own subscription whose last send worked", async () => {
  const service = await pushService([503]);
  const { push } = setup();
  const endpoint = `${service.origin}/push/phone`;
  push.subscribe({ endpoint, keys: newBrowser().keys }, undefined, { device: "phone" });
  assert.equal(push.reaches(undefined), false, "no signed-in device");
  assert.equal(push.reaches("old-laptop"), false, "another device's subscription");
  assert.equal(push.reaches("phone"), true);
  await assert.rejects(push.test(endpoint));
  assert.equal(push.reaches("phone"), false, "the last send failed");
  await push.test(endpoint);
  assert.equal(push.reaches("phone"), true, "a send worked again");
});

test("a device no longer allowed gets no notification, and its subscriptions go once pruned", async () => {
  const service = await pushService();
  const allowed = new Set(["phone", "tablet"]);
  const dir = tempDir();
  const push = new Push(dir, { allow: (url) => url.hostname === "127.0.0.1", allowed: (device) => allowed.has(device), log: () => {} });
  after(() => push.close());
  const claude: boolean[] = [];
  const manager = Object.assign(counting([], [A]), { setClaudePush: (on: boolean) => claude.push(on) });
  push.watch(manager as unknown as SessionManager, { isWatching: () => false, remoteActivity: () => undefined } as unknown as Hub);
  const phone = `${service.origin}/push/phone`;
  const tablet = `${service.origin}/push/tablet`;
  push.subscribe({ endpoint: phone, keys: newBrowser().keys }, { claude: false }, { device: "phone", origin: APP });
  push.subscribe({ endpoint: tablet, keys: newBrowser().keys }, { details: true, turnEnd: "all", claude: true }, { device: "tablet", origin: APP });
  assert.deepEqual([push.claudeWanted(), push.reaches("tablet")], [true, true]);

  allowed.delete("tablet");
  assert.deepEqual([push.claudeWanted(), push.reaches("tablet"), push.reaches("phone")], [false, false, true]);
  push.announce(() => ({ title: "ccrc", body: "0.8.0", tag: "ccrc-update", data: { url: "/#/settings/status" } }));
  manager.emit("event", A, { t: "pending_add", sessionId: A, request: { id: "r1", kind: "permission", toolName: "Bash", input: {}, allowAlways: false } } satisfies ServerMsg);
  await until(() => service.received.length === 2, "the phone's notifications");
  await sleep(100);
  assert.deepEqual(service.received.map((r) => r.url), ["/push/phone", "/push/phone"]);

  assert.deepEqual(push.prune().map((s) => s.device), ["tablet"]);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "push.json"), "utf8"));
  assert.deepEqual(saved.subscriptions.map((s: { device: string }) => s.device), ["phone"]);
  assert.equal(claude.at(-1), false);
  allowed.add("tablet");
  assert.deepEqual([push.status(tablet).subscribed, push.reaches("tablet"), push.claudeWanted()], [false, false, false]);
  assert.deepEqual(push.prune(), []);
});

test("push.json entries with no endpoint URL or no device name are left out when read, and pruning goes on", () => {
  const dir = tempDir();
  const keys = newBrowser().keys;
  const entry = (endpoint: unknown, device: unknown) => ({ endpoint, keys, origin: APP, createdAt: 1, prefs: {}, ...(device === undefined ? {} : { device }) });
  const fcm = "https://fcm.googleapis.com/fcm/send";
  const subscriptions = [entry(`${fcm}/p`, "phone"), entry(`${fcm}/g`, "ghost"), entry(`${fcm}/n`, undefined), entry(`${fcm}/5`, 5), entry(undefined, "ghost"), entry("not a url", "ghost")];
  fs.writeFileSync(path.join(dir, "push.json"), JSON.stringify({ subscriptions }), { mode: 0o600 });
  const push = new Push(dir, { allowed: (device) => deviceAllowed({ allowedDevices: ["phone"], allowLocal: false }, device), log: () => {} });
  after(() => push.close());
  assert.deepEqual(push.prune().map((s) => [new URL(s.endpoint).host, s.device]), [["fcm.googleapis.com", "ghost"]]);
  assert.equal(push.reaches("phone"), true);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "push.json"), "utf8"));
  assert.deepEqual(saved.subscriptions.map((s: { endpoint: string }) => s.endpoint), [`${fcm}/p`]);
});

test("the key pair is made when first needed and kept with the subscriptions in a private file", async () => {
  const dir = tempDir();
  const file = path.join(dir, "push.json");
  const { push } = setup(dir);
  assert.deepEqual(push.status("https://web.push.apple.com/x"), { subscribed: false });
  assert.equal(fs.existsSync(file), false, "nothing is written before the key is needed");
  const first = push.publicKey();
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(setup(dir).push.publicKey(), first);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.vapid.publicKey, first);
  assert.deepEqual(saved.subscriptions, []);
});

test("a signed token serves one push service, contact and key for six hours, then a new one is signed", () => {
  const tokens = new VapidTokens();
  const keys = generateVapidKeys();
  const apple = "https://web.push.apple.com/device-1";
  const t0 = Date.UTC(2026, 9, 16, 0, 0, 0);
  const first = tokens.header(apple, keys, APP, t0);
  assert.equal(first.reused, false);
  const again = tokens.header("https://web.push.apple.com/device-2", keys, APP, t0 + REUSE_MS - 1);
  assert.deepEqual(again, { value: first.value, reused: true }, "every subscription at the same origin shares it");
  const claims = readVapid(again.value).claims;
  assert.ok((claims.exp as number) * 1000 - (t0 + REUSE_MS) >= 5 * 3600_000, "a reused token still has hours left");
  assert.ok((claims.exp as number) <= t0 / 1000 + 24 * 3600);
  assert.equal(tokens.header(apple, keys, APP, t0 + REUSE_MS).reused, false, "six hours on");
  const later = tokens.header(apple, keys, APP, t0 + REUSE_MS);
  assert.equal(tokens.header(apple, keys, APP, t0 + REUSE_MS - 3600_000).reused, false, "a clock that went back");
  assert.notEqual(tokens.header("https://fcm.googleapis.com/fcm/send/x", keys, APP, t0 + REUSE_MS).value, later.value, "another push service");
  assert.equal(tokens.header(apple, keys, "https://other.example.ts.net", t0 + REUSE_MS).reused, false, "another contact");
  assert.equal(tokens.header(apple, generateVapidKeys(), APP, t0 + REUSE_MS).reused, false, "another key");
  tokens.header(apple, keys, APP, t0 + REUSE_MS);
  tokens.forget("https://web.push.apple.com/anything");
  assert.equal(tokens.header(apple, keys, APP, t0 + REUSE_MS + 1).reused, false, "a refused token is not used again");
});

test("notifications to one push service share the token; one refused when reused goes again at once with a new token", async () => {
  const service = await pushService([201, 403]);
  const { push, logs } = setup();
  const endpoint = `${service.origin}/push/device-3`;
  push.subscribe({ endpoint, keys: newBrowser().keys }, undefined, { device: "phone", origin: APP });
  await push.test(endpoint);
  await push.test(endpoint);
  await push.test(endpoint);
  const auth = service.received.map((r) => String(r.headers.authorization));
  assert.equal(auth.length, 4);
  assert.equal(auth[1], auth[0], "the second send reuses the token");
  assert.notEqual(auth[2], auth[1], "the refused token is replaced at once");
  assert.equal(auth[3], auth[2], "and the new one is used from then on");
  assert.ok(auth.every((a) => readVapid(a).valid));
  assert.equal(push.status(endpoint).lastError, undefined);
  assert.deepEqual(logs, [`push: ${new URL(service.origin).host} answered 403 to a reused token; signing a new one`]);
});

test("a new token the push service refuses is not sent again", async () => {
  const service = await pushService([403]);
  const { push } = setup();
  const endpoint = `${service.origin}/push/device-4`;
  push.subscribe({ endpoint, keys: newBrowser().keys }, undefined, { device: "phone" });
  await assert.rejects(push.test(endpoint), (e: unknown) => e instanceof PushError && e.status === 403);
  assert.equal(service.received.length, 1);
  await push.test(endpoint);
  assert.notEqual(String(service.received[1].headers.authorization), String(service.received[0].headers.authorization), "the refused token is not kept");
});

test("ccrc gives each address of a push service 2 s to connect, not Node's 250 ms", () => {
  const dir = tempDir();
  const main = new URL("../src/main.ts", import.meta.url).pathname;
  const hook = 'data:text/javascript,import net from "node:net"; process.on("exit", () => process.stdout.write(`\\nattempt ${net.getDefaultAutoSelectFamilyAttemptTimeout()}`));';
  const env = { ...process.env, HOME: dir, CCRC_CONFIG_DIR: path.join(dir, "config"), CCRC_STATE_DIR: path.join(dir, "state"), CCRC_DATA_DIR: path.join(dir, "data") };
  const r = spawnSync(process.execPath, ["--import", hook, main, "version"], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\nattempt 2000$/);
});
