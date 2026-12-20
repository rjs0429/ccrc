import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import path from "node:path";
import { Writable } from "node:stream";
import { Audit } from "../src/audit.ts";
import { setCredentials } from "../src/auth.ts";
import { DeviceGate } from "../src/devices.ts";
import { Doctor } from "../src/doctor.ts";
import type { Hub } from "../src/hub.ts";
import { Leases } from "../src/lease.ts";
import { Push } from "../src/push/index.ts";
import { buildServer } from "../src/server.ts";
import type { SessionManager } from "../src/sessions/manager.ts";
import { Uploads } from "../src/uploads.ts";
import { tempDir, tempStore } from "./helpers.ts";

const NAME = "laptop.example.ts.net";
const SELF = { DNSName: `${NAME}.`, TailscaleIPs: ["100.64.0.1", "fd7a:115c:a1e0::1"] };
const PEER = { a: { DNSName: "phone.example.ts.net.", TailscaleIPs: ["100.64.0.2"] } };
const PASSWORD = "correct horse battery";

// `tailscale status` as a list of answers, the last one kept; an Error answer fails the look.
function looks(...answers: (object | Error)[]) {
  const calls = { n: 0 };
  const status = async () => {
    const a = answers[Math.min(calls.n++, answers.length - 1)];
    if (a instanceof Error) throw a;
    return a;
  };
  return { status, calls };
}

test("localhost and any address pass by any port without a look at tailscale", async () => {
  const { status, calls } = looks(new Error("no tailscale"));
  const gate = new DeviceGate([], true, status);
  for (const host of ["localhost", "localhost:8737", "LOCALHOST.:80", "127.0.0.1", "127.0.0.1:18737", "[::1]", "[::1]:8737"]) assert.equal(await gate.knownHost(host), true, host);
  for (const host of ["127.0.1.1:8737", "0.0.0.0:8737", "[::]:8737", "192.0.2.10:8737", "[2001:db8::1]", "[::ffff:7f00:1]:8737"]) assert.equal(await gate.knownHost(host), true, host);
  assert.equal(calls.n, 0);
  for (const host of ["1.2.3.4.rebind.example", "127.0.0.1.rebind.example:8737", "2130706433", "0x7f.0.0.1", "127.1", "[::1"]) assert.equal(gate.namesThis(host), false, host);
});

test("the name the broker listens on passes as well", async () => {
  const gate = new DeviceGate([], true, looks(new Error("no tailscale")).status, "Laptop.");
  assert.equal(await gate.knownHost("laptop:8737"), true);
  assert.equal(await gate.knownHost("laptop.rebind.example:8737"), false);
  assert.equal(new DeviceGate([], true, looks({}).status, "127.0.0.1").namesThis("laptop"), false);
});

test("the machine's tailnet name passes once tailscale names it, and stays when a look fails", async () => {
  const { status } = looks(new Error("not yet"), { Self: SELF, Peer: PEER }, new Error("tailscaled restarting"), { Self: {}, Peer: PEER });
  const gate = new DeviceGate(["phone"], true, status);
  assert.equal(await gate.knownHost(NAME), false, "unknown while tailscale names nothing: loopback only");
  await gate.refresh();
  for (const host of [NAME, `${NAME}:443`, "Laptop.Example.TS.net.", "100.64.0.1:8443", "[fd7a:115c:a1e0::1]", "[FD7A:115C:A1E0::1]:443"]) assert.equal(gate.namesThis(host), true, host);
  await gate.refresh().catch(() => {});
  assert.equal(gate.namesThis(NAME), true, "a failed look keeps the names");
  await gate.refresh();
  assert.equal(gate.namesThis(NAME), true, "a look naming nothing keeps them too");
  for (const host of ["rebind.example", "rebind.example:8737", `${NAME}.rebind.example`, `evil-${NAME}`, "laptop", `${NAME}/x`, `user@${NAME}`, "a b", "", "."]) {
    assert.equal(gate.namesThis(host), false, host);
  }
});

test("a tailnet name of any suffix passes, as a Headscale tailnet's", async () => {
  const { status } = looks({ Self: { DNSName: "laptop.family.example.com.", TailscaleIPs: ["100.64.0.1"] } });
  const gate = new DeviceGate([], true, status);
  assert.equal(await gate.knownHost("laptop.family.example.com:443"), true);
  assert.equal(await gate.knownHost(NAME), false);
});

test("a name not known looks at tailscale again only once the last look is old", async () => {
  const { status, calls } = looks({ Self: SELF });
  const gate = new DeviceGate([], true, status);
  assert.equal(await gate.knownHost("rebind.example"), false);
  assert.equal(calls.n, 1);
  for (let i = 0; i < 20; i++) assert.equal(await gate.knownHost(`rebind-${i}.example`), false);
  assert.equal(calls.n, 1, "unknown names do not look again and again");
  assert.equal(await gate.knownHost(NAME), true);
});

test("requests that come while a look is under way wait for it, and a name it does not give is still refused", async () => {
  let calls = 0;
  const status = () => (calls++, new Promise<object>((resolve) => setTimeout(() => resolve({ Self: SELF }), 20)));
  const gate = new DeviceGate([], true, status);
  const got = await Promise.all([gate.knownHost(NAME), gate.knownHost(`${NAME}:8443`), gate.knownHost("rebind.example"), gate.knownHost(NAME)]);
  assert.deepEqual(got, [true, true, false, true]);
  assert.equal(calls, 1);
});

async function setup(status: () => Promise<object>, log?: NodeJS.WritableStream) {
  const store = tempStore();
  const leases = new Leases(store, 60);
  const manager = { list: async () => [], folders: async () => [], modelList: async () => [] } as unknown as SessionManager;
  const app = await buildServer({
    store,
    leases,
    gate: new DeviceGate(["phone"], true, status),
    audit: new Audit(path.join(tempDir(), "audit.jsonl")),
    manager,
    hub: { attach() {} } as unknown as Hub,
    uploads: new Uploads(tempDir()),
    push: new Push(tempDir()),
    doctor: new Doctor(),
    webDir: tempDir(),
    logLevel: log ? "warn" : "silent",
    logStream: log,
    version: () => "v0.11.5",
  });
  await setCredentials(store, "owner", PASSWORD);
  return { app, store };
}

const cookieOf = (res: { headers: Record<string, unknown> }) => String(res.headers["set-cookie"] ?? "").split(";")[0];

test("a page whose own name leads to the broker is refused before anything is checked", async () => {
  const { app, store } = await setup(looks({ Self: SELF, Peer: PEER }).status);
  const site = "rebind.example:8737";
  const login = await app.inject({ method: "POST", url: "/api/login", headers: { host: site, origin: `http://${site}` }, payload: { id: "owner", password: "a wrong guess" } });
  assert.equal(login.statusCode, 403);
  assert.equal(store.state.lockout.failures, 0, "the password was not checked");
  const right = await app.inject({ method: "POST", url: "/api/login", headers: { host: site, origin: `http://${site}` }, payload: { id: "owner", password: PASSWORD } });
  assert.equal(right.statusCode, 403);
  assert.equal(right.headers["set-cookie"], undefined);
  for (const url of ["/api/me", "/api/ping", "/", "/api/sessions"]) {
    const res = await app.inject({ method: "GET", url, headers: { host: site, "x-forwarded-for": "100.64.0.2" } });
    assert.equal(res.statusCode, 403, url);
    assert.equal(res.headers.connection, "close");
    assert.deepEqual(res.json(), { error: "unknown_host" }, "the app tells it from a device refused");
  }
  await app.close();
});

test("a phone through tailscale serve works whether the Host it passes is the machine's name or loopback", async () => {
  const { app } = await setup(looks({ Self: SELF, Peer: PEER }).status);
  const origin = `https://${NAME}`;
  const passed = { host: NAME, "x-forwarded-host": NAME, origin, "x-forwarded-for": "100.64.0.2" };
  const rewritten = { host: "127.0.0.1:8737", "x-forwarded-host": NAME, origin, "x-forwarded-for": "100.64.0.2" };
  for (const headers of [passed, rewritten]) {
    const login = await app.inject({ method: "POST", url: "/api/login", headers, payload: { id: "owner", password: PASSWORD, takeover: true } });
    assert.equal(login.statusCode, 200, headers.host);
    const me = await app.inject({ method: "GET", url: "/api/me", headers: { ...headers, cookie: cookieOf(login) } });
    assert.deepEqual([me.json().device, me.json().loggedIn], ["phone", true], headers.host);
  }
  await app.close();
});

test("an Origin counts as this host's only by the page's scheme: http on loopback, https through tailscale serve", async () => {
  const { app } = await setup(looks({ Self: SELF, Peer: PEER }).status);
  const phone = { "x-forwarded-for": "100.64.0.2" };
  const origin = async (headers: Record<string, string>) => {
    const res = await app.inject({ method: "POST", url: "/api/login", headers, payload: { id: "owner", password: "a wrong guess" } });
    return res.statusCode === 403 ? res.json().error : "passed";
  };
  const cases: [Record<string, string>, string][] = [
    [{ host: "localhost:8737", origin: "http://localhost:8737" }, "passed"],
    [{ host: "127.0.0.1:8737", origin: "http://127.0.0.1:8737" }, "passed"],
    [{ host: "localhost:8737", origin: "https://localhost:8737" }, "bad_origin"],
    [{ host: "localhost", origin: "https://localhost" }, "bad_origin"],
    [{ ...phone, host: NAME, origin: `https://${NAME}` }, "passed"],
    [{ ...phone, host: `${NAME}:443`, origin: `https://${NAME}` }, "passed"],
    [{ ...phone, host: `${NAME}:8443`, origin: `https://${NAME}:8443` }, "passed"],
    [{ ...phone, host: "127.0.0.1:8737", "x-forwarded-host": NAME, origin: `https://${NAME}` }, "passed"],
    [{ ...phone, host: NAME, origin: `http://${NAME}` }, "bad_origin"],
    [{ ...phone, host: `${NAME}:8443`, origin: `http://${NAME}:8443` }, "bad_origin"],
    [{ ...phone, host: "127.0.0.1:8737", "x-forwarded-host": NAME, origin: `http://${NAME}` }, "bad_origin"],
    [{ ...phone, host: "localhost:8737", origin: "http://localhost:8737" }, "passed"],
    [{ ...phone, host: "localhost:8737", origin: "https://localhost:8737" }, "bad_origin"],
  ];
  for (const [headers, expected] of cases) assert.equal(await origin(headers), expected, JSON.stringify(headers));
  await app.close();
});

test("a request by the machine's tailnet name without X-Forwarded-For, as a TCP forward passes it on, is refused", async () => {
  const { app } = await setup(looks({ Self: SELF, Peer: PEER }).status);
  const forwarded = { host: NAME, origin: `https://${NAME}` };
  assert.equal((await app.inject({ method: "GET", url: "/api/me", headers: forwarded })).statusCode, 403);
  const login = await app.inject({ method: "POST", url: "/api/login", headers: forwarded, payload: { id: "owner", password: PASSWORD } });
  assert.deepEqual([login.statusCode, login.headers["set-cookie"]], [403, undefined]);
  for (const host of ["localhost:8737", "127.0.0.1:8737", "[::1]:8737"]) {
    assert.equal((await app.inject({ method: "GET", url: "/api/me", headers: { host } })).json().device, "local", host);
  }
  const ping = await app.inject({ method: "GET", url: "/api/ping", headers: { host: "127.0.0.1:8737" } });
  assert.deepEqual([ping.statusCode, ping.json().version], [200, "v0.11.5"], "the installer's and ccrc update's look");
  await app.close();
});

test("until tailscale names the machine its tailnet name is not served, localhost is", async () => {
  const { app } = await setup(looks(new Error("tailscale is not running")).status);
  assert.equal((await app.inject({ method: "GET", url: "/api/me", headers: { host: NAME, "x-forwarded-for": "100.64.0.2" } })).statusCode, 403);
  assert.equal((await app.inject({ method: "GET", url: "/api/me", headers: { host: "localhost:8737" } })).statusCode, 200);
  await app.close();
});

// The status line a WebSocket upgrade to /ws gets with these headers.
function upgrade(port: number, headers: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, "127.0.0.1");
    let got = "";
    sock.on("data", (b) => {
      got += String(b);
      if (got.includes("\r\n")) {
        sock.destroy();
        resolve(got.split("\r\n")[0]);
      }
    });
    sock.on("error", reject);
    const lines = ["GET /ws HTTP/1.1", "Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`)];
    sock.write(`${lines.join("\r\n")}\r\n\r\n`);
  });
}

test("the app's WebSocket is refused for another host name and opens for the machine's", async () => {
  const { app } = await setup(looks({ Self: SELF, Peer: PEER }).status);
  const login = await app.inject({ method: "POST", url: "/api/login", headers: { origin: "http://localhost:80" }, payload: { id: "owner", password: PASSWORD } });
  const cookie = cookieOf(login);
  await app.listen({ host: "127.0.0.1", port: 0 });
  const port = (app.server.address() as net.AddressInfo).port;
  const site = `rebind.example:${port}`;
  assert.match(await upgrade(port, { Host: site, Origin: `http://${site}`, Cookie: cookie }), /^HTTP\/1\.1 403 /);
  assert.match(await upgrade(port, { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, Cookie: cookie }), /^HTTP\/1\.1 101 /);
  await app.close();
});

test("requests refused for their host name are logged once a minute, with the name", async () => {
  const lines: string[] = [];
  const log = new Writable({
    write(chunk, _enc, done) {
      lines.push(String(chunk));
      done();
    },
  });
  const { app } = await setup(looks({ Self: SELF, Peer: PEER }).status, log);
  for (let i = 0; i < 30; i++) await app.inject({ method: "GET", url: "/api/me", headers: { host: `rebind-${i}.example` } });
  const refused = lines.filter((l) => l.includes("not this machine's"));
  assert.equal(refused.length, 1);
  assert.equal(JSON.parse(refused[0]).host, "rebind-0.example");
  await app.close();
});
