import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import WebSocket from "ws";
import { Audit } from "../src/audit.ts";
import { setCredentials } from "../src/auth.ts";
import { DeviceGate } from "../src/devices.ts";
import { Doctor } from "../src/doctor.ts";
import { Hub } from "../src/hub.ts";
import { Leases } from "../src/lease.ts";
import { MAX_TEXT, MAX_WS_BYTES, type ServerMsg } from "../src/protocol.ts";
import { Push } from "../src/push/index.ts";
import { buildServer } from "../src/server.ts";
import type { SessionManager } from "../src/sessions/manager.ts";
import { Uploads } from "../src/uploads.ts";
import { tempDir, tempStore } from "./helpers.ts";

const A = "11111111-2222-4333-8444-555555555555";
const B = "7c2d1b90-3e4f-4a5b-8c6d-9e0f1a2b3c4d";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  sent: ServerMsg[] = [];
  send(data: string): void {
    this.sent.push(JSON.parse(data) as ServerMsg);
  }
  ping(): void {}
  close(): void {
    this.readyState = 3;
  }
  terminate(): void {}
}

test("a message's text is taken up to MAX_TEXT as a string's length counts it, and refused past that", async () => {
  const sent: string[] = [];
  const started: string[] = [];
  const manager = Object.assign(new EventEmitter(), {
    setViewed() {},
    markSeen() {},
    isControlled: () => false,
    isTemp: () => false,
    send: async (_id: string, text: string) => void sent.push(text),
    create: async (cwd: string) => ({ id: B, cwd, send: (text: string) => started.push(text) }),
    snapshot: async (sessionId: string) => ({ items: [], pending: [], hasMore: false, state: { sessionId, cwd: "/", state: "inactive", busy: false } }),
    watch: () => () => {},
  });
  const leases = Object.assign(new EventEmitter(), { validate: () => true }) as unknown as Leases;
  const hub = new Hub(manager as unknown as SessionManager, leases, { log: () => {} } as unknown as Audit, new Uploads(tempDir()));
  const ws = new FakeSocket();
  hub.attach(ws as never, "phone", "token");
  const most = "가".repeat(MAX_TEXT - 2) + "😀";
  assert.equal(most.length, MAX_TEXT);
  ws.emit("message", JSON.stringify({ t: "send", sessionId: A, text: most, id: "m-1" }));
  ws.emit("message", JSON.stringify({ t: "send", sessionId: A, text: `${most}.`, id: "m-2" }));
  ws.emit("message", JSON.stringify({ t: "new_session", cwd: "/work", text: `${most}.`, draftId: "d-1" }));
  ws.emit("message", JSON.stringify({ t: "new_session", cwd: "/work", text: most, draftId: "d-2" }));
  await sleep(50);
  assert.deepEqual(sent, [most]);
  assert.deepEqual(started, [most]);
  assert.deepEqual(
    ws.sent.flatMap((m) => (m.t === "error" ? [[m.message, m.sendId ?? m.draftId]] : [])),
    [
      ["invalid request", "m-2"],
      ["invalid request", "d-1"],
    ],
  );
  hub.close();
});

test("the broker's WebSocket takes a message of MAX_WS_BYTES and closes over a larger one with 1009", async (t) => {
  const store = tempStore();
  const lengths: number[] = [];
  const hub = { attach: (socket: WebSocket) => socket.on("message", (data: Buffer) => lengths.push(data.length)) } as unknown as Hub;
  const app = await buildServer({
    store,
    leases: new Leases(store, 60),
    gate: new DeviceGate([], true),
    audit: new Audit(`${tempDir()}/audit.jsonl`),
    manager: { list: async () => [] } as unknown as SessionManager,
    hub,
    uploads: new Uploads(tempDir()),
    push: new Push(tempDir()),
    doctor: new Doctor(),
    webDir: tempDir(),
    logLevel: "silent",
  });
  t.after(() => app.close());
  await setCredentials(store, "tester", "test-password-123");
  const login = await app.inject({ method: "POST", url: "/api/login", headers: { origin: "http://localhost:80" }, payload: { id: "tester", password: "test-password-123" } });
  const cookie = String(login.headers["set-cookie"]).split(";")[0];
  await app.listen({ host: "127.0.0.1", port: 0 });
  const port = (app.server.address() as { port: number }).port;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?w=page-aaaa1111&n=1`, { headers: { cookie, origin: `http://127.0.0.1:${port}` } });
  ws.on("error", () => {});
  const closed = new Promise<number>((resolve) => ws.once("close", resolve));
  await new Promise((resolve) => ws.once("open", resolve));
  // A message of the given size in UTF-8, as the page sends one.
  const bare = JSON.stringify({ t: "ping", pad: "" }).length;
  const sized = (bytes: number) => JSON.stringify({ t: "ping", pad: "가".repeat(Math.floor((bytes - bare) / 3)) + "x".repeat((bytes - bare) % 3) });
  assert.equal(Buffer.byteLength(sized(MAX_WS_BYTES)), MAX_WS_BYTES);
  ws.send(sized(MAX_WS_BYTES));
  for (let i = 0; i < 100 && !lengths.length; i++) await sleep(20);
  assert.deepEqual(lengths, [MAX_WS_BYTES]);
  ws.send(sized(MAX_WS_BYTES + 1));
  assert.equal(await closed, 1009);
  assert.deepEqual(lengths, [MAX_WS_BYTES]);
});
