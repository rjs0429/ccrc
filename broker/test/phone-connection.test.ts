import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { type ClientMsg, type LiveState, type ServerMsg } from "../src/protocol.ts";

// The page's connection to the broker, with a socket whose other end is the test.
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

class Socket {
  static OPEN = 1;
  static last: Socket;
  readyState = 1;
  got: ClientMsg[] = [];
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor() {
    Socket.last = this;
  }
  send(data: string): void {
    this.got.push(JSON.parse(data) as ClientMsg);
  }
  close(): void {
    this.readyState = 3;
  }
}

mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_700_000_000_000 });
const nothing = () => {};
const storage = { getItem: () => null, setItem: nothing, removeItem: nothing };
Object.assign(globalThis, {
  WebSocket: Socket,
  location: { hash: `#/s/${A}`, protocol: "https:", host: "laptop.example.ts.net", pathname: "/", search: "", href: `https://laptop.example.ts.net/#/s/${A}` },
  history: { state: null, length: 1, pushState: nothing, replaceState: nothing, go: nothing },
  localStorage: storage,
  sessionStorage: storage,
  document: { addEventListener: nothing, querySelector: () => null, visibilityState: "visible", activeElement: null },
  window: { addEventListener: nothing, setInterval: nothing, setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms), isSecureContext: false },
  fetch: async (url: string) => Response.json(String(url).startsWith("/api/me") ? { configured: true, loggedIn: true, device: "phone" } : []),
});
interface Page {
  loadMe(): Promise<void>;
  loggedOut(reason: string): void;
  getState(): { takingBack?: string[] };
  inChat(sessionId: string): boolean;
  takeBack(sessionId: string, messageId: string): Promise<void> | undefined;
}
const page = (await import(new URL("../../web/src/state.ts", import.meta.url).href)) as Page;

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise(setImmediate);
};
const say = async (msg: ServerMsg) => {
  Socket.last.onmessage!({ data: JSON.stringify(msg) });
  await flush();
};
const live = (over: Partial<LiveState> = {}) => ({ sessionId: A, state: "owned", busy: true, ...over }) as LiveState;
const snapshot = (over: { state?: LiveState } = {}) =>
  say({ t: "snapshot", sessionId: A, pending: [], state: live(), items: [], hasMore: false, ...over } as ServerMsg);
const ready = () => say({ t: "ready", caps: ["sent"] } as unknown as ServerMsg);
const drop = async (code = 1006) => {
  Socket.last.onclose!({ code });
  await flush();
};
// The connection ends and the next one is ready.
const again = async (code?: number) => {
  await drop(code);
  mock.timers.tick(1000);
  await ready();
};
const sent = <T extends ClientMsg["t"]>(t: T) => Socket.last.got.filter((m): m is Extract<ClientMsg, { t: T }> => m.t === t);
const called = (op: string) => sent("call").filter((m) => m.op === op);
const answer = async (op: string, r: { ok: true; data?: unknown } | { ok: false; error: string }) => say({ t: "call_result", id: called(op).at(-1)!.id, ...r } as ServerMsg);
const outcome = (p: Promise<void> | undefined) => {
  const o: { is: string } = { is: "waiting" };
  p!.then(
    () => (o.is = "taken back"),
    (e: Error) => (o.is = e.message),
  );
  return o;
};

beforeEach(async () => {
  await page.loadMe();
  await ready();
  await snapshot();
});
afterEach(() => page.loggedOut("test"));

test("a taken-back message whose answer the connection lost is asked for again, and only once at a time", async () => {
  const o = outcome(page.takeBack(A, "m1"));
  assert.equal(page.takeBack(A, "m1"), undefined);
  assert.equal(called("unqueue").length, 1);
  await again();
  assert.deepEqual([o.is, called("unqueue").map((m) => m.args)], ["waiting", [{ messageId: "m1" }]]);
  assert.deepEqual(page.getState().takingBack, ["m1"]);
  await answer("unqueue", { ok: true, data: {} });
  assert.deepEqual([o.is, page.getState().takingBack], ["taken back", []]);
});

test("a message taken back while there is no connection is asked for once there is one", async () => {
  await drop();
  const o = outcome(page.takeBack(A, "m1"));
  await flush();
  mock.timers.tick(1000);
  await ready();
  await answer("unqueue", { ok: false, error: "message is no longer queued" });
  await answer("history_find", { ok: true, data: { items: [{ kind: "user", id: "m1", text: "read" }] } });
  assert.equal(o.is, "message is no longer queued", "Claude Code read it meanwhile");
});

test("a broker that forgot a message taken back gives it back unless the conversation or the queue has it", async () => {
  const lostThen = async (id: string, error: string) => {
    const o = outcome(page.takeBack(A, id));
    await again();
    await answer("unqueue", { ok: false, error });
    return o;
  };
  const forgotten = await lostThen("m1", "message is no longer queued");
  await answer("history_find", { ok: true, data: { items: [{ kind: "user", id: "m0", text: "earlier" }] } });
  assert.equal(forgotten.is, "taken back");
  const ended = await lostThen("m2", "session is not running here");
  await answer("history_find", { ok: true, data: { items: [] } });
  assert.equal(ended.is, "taken back");
  const waits = await lostThen("m3", "message is no longer queued");
  await snapshot({ state: live({ queued: [{ id: "m3", ts: "", text: "waits", from: "remote" }] }) });
  await answer("history_find", { ok: true, data: { items: [] } });
  assert.equal(waits.is, "message is no longer queued");
  await snapshot({ state: live({ state: "attached" }) });
  const elsewhere = await lostThen("m4", "session is not running here");
  assert.equal(elsewhere.is, "session is not running here", "VS Code keeps its queue");
});

test("a refusal heard at once is the answer, and one that does not come is asked for once more", async () => {
  const refused = outcome(page.takeBack(A, "m1"));
  await answer("unqueue", { ok: false, error: "message is no longer queued" });
  assert.equal(refused.is, "message is no longer queued");
  const late = outcome(page.takeBack(A, "m2"));
  mock.timers.tick(30_000);
  await flush();
  assert.equal(late.is, "waiting");
  mock.timers.tick(30_000);
  await flush();
  assert.equal(late.is, "no answer");
});

test("the screen is a conversation's only while that conversation is on it", () => {
  assert.deepEqual([page.inChat(A), page.inChat(B)], [true, false]);
});
