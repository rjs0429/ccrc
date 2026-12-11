import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import path from "node:path";
import { Audit } from "../src/audit.ts";
import { setCredentials } from "../src/auth.ts";
import { DeviceGate } from "../src/devices.ts";
import { Doctor } from "../src/doctor.ts";
import type { Hub } from "../src/hub.ts";
import { Leases } from "../src/lease.ts";
import { Push } from "../src/push/index.ts";
import { buildServer, closeServer } from "../src/server.ts";
import type { SessionManager } from "../src/sessions/manager.ts";
import { Uploads } from "../src/uploads.ts";
import { tempDir, tempStore } from "./helpers.ts";

const PASSWORD = "correct horse battery";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function setup(bodyStallMs?: number) {
  const store = tempStore();
  const leases = new Leases(store, 60);
  const app = await buildServer({
    store,
    leases,
    gate: new DeviceGate([], true, async () => ({})),
    audit: new Audit(path.join(tempDir(), "audit.jsonl")),
    manager: { list: async () => [], folders: async () => [], modelList: async () => [] } as unknown as SessionManager,
    hub: { attach() {} } as unknown as Hub,
    uploads: new Uploads(tempDir()),
    push: new Push(tempDir()),
    doctor: new Doctor(),
    webDir: tempDir(),
    logLevel: "silent",
    ...(bodyStallMs ? { bodyStallMs } : {}),
  });
  await setCredentials(store, "owner", PASSWORD);
  const login = await app.inject({ method: "POST", url: "/api/login", headers: { origin: "http://localhost:80" }, payload: { id: "owner", password: PASSWORD } });
  const cookie = String(login.headers["set-cookie"]).split(";")[0];
  await app.listen({ host: "127.0.0.1", port: 0 });
  const port = (app.server.address() as net.AddressInfo).port;
  return { app, port, cookie };
}

// A raw request: its head, then `first` bytes of its body; `answered` gets what came back, `closed` when the server
// ended the connection.
function open(port: number, head: string[], length: number, first: string) {
  const sock = net.connect(port, "127.0.0.1");
  const state = { answered: "", closed: false, at: 0 };
  sock.on("data", (b) => (state.answered += String(b)));
  sock.on("close", () => {
    state.closed = true;
    state.at = Date.now();
  });
  sock.on("error", () => {});
  sock.write([...head, `Host: 127.0.0.1:${port}`, `Origin: http://127.0.0.1:${port}`, `Content-Length: ${length}`, "", ""].join("\r\n") + first);
  return { sock, state };
}

test("a request whose body stops coming loses its connection, one whose body comes slowly does not", async () => {
  const { app, port, cookie } = await setup(300);
  const upload = ["POST /api/upload HTTP/1.1", `Cookie: ${cookie}`, "Content-Type: text/plain", "X-File-Name: a.txt"];
  const stalled = open(port, upload, 5000, "hello");
  const body = JSON.stringify({ id: "owner", password: "a wrong one", takeover: true });
  const slow = open(port, ["POST /api/login HTTP/1.1", "Content-Type: application/json"], Buffer.byteLength(body), "");
  for (const ch of body) {
    slow.sock.write(ch);
    await sleep(40);
  }
  await sleep(300);
  assert.equal(stalled.state.closed, true, "the stalled upload's connection is gone");
  assert.equal(stalled.state.answered, "");
  assert.match(slow.state.answered, /^HTTP\/1\.1 401 /, "the slow login got its answer");
  slow.sock.destroy();
  await app.close();
});

test("closing the server waits for a request in flight only so long, then drops it", async () => {
  const { app, port, cookie } = await setup();
  const stalled = open(port, ["POST /api/upload HTTP/1.1", `Cookie: ${cookie}`, "Content-Type: text/plain", "X-File-Name: a.txt"], 5000, "hello");
  await sleep(100);
  const t0 = Date.now();
  await closeServer(app, 300);
  const ms = Date.now() - t0;
  assert.ok(ms < 1500, `closed in ${ms} ms`);
  await sleep(50);
  assert.equal(stalled.state.closed, true);
});

test("closing the server lets a request that ends in time finish", async () => {
  const { app, port } = await setup();
  const body = JSON.stringify({ id: "owner", password: PASSWORD, takeover: true });
  const login = open(port, ["POST /api/login HTTP/1.1", "Content-Type: application/json"], Buffer.byteLength(body), body.slice(0, 5));
  await sleep(100);
  const closing = closeServer(app, 3000);
  await sleep(200);
  login.sock.write(body.slice(5));
  await closing;
  assert.match(login.state.answered, /^HTTP\/1\.1 200 /);
});
