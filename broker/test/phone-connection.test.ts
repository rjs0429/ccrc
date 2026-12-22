import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { MAX_WS_BYTES, type ClientMsg, type LiveState, type PendingRequest, type ServerMsg } from "../src/protocol.ts";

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
  reconnect(): void;
  getState(): { toast?: { text: string }; takingBack?: string[] };
  toast(text: string): void;
  inChat(sessionId: string): boolean;
  takeBack(sessionId: string, messageId: string): Promise<void> | undefined;
  sendSure(msg: Extract<ClientMsg, { t: "answer" | "interrupt" }>): boolean;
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
const asks = (id: string) => ({ id, kind: "permission", toolName: "Bash" }) as PendingRequest;
const snapshot = (over: { sessionId?: string; pending?: PendingRequest[]; state?: LiveState } = {}) =>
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
const allow = (requestId: string, decision: "allow" | "deny" = "allow") => page.sendSure({ t: "answer", sessionId: A, requestId, answer: { kind: "permission", decision } });
const told = () => page.getState().toast?.text;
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
  page.toast("");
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

test("an answer the connection lost goes again to its own request while it waits, the last one given", async () => {
  allow("r1");
  allow("r1", "deny");
  allow("r2");
  await again();
  assert.equal(sent("answer").length, 0, "nothing goes before the session is seen");
  await snapshot({ sessionId: B, pending: [asks("r1")] });
  assert.equal(sent("answer").length, 0, "another session's request is not answered");
  await snapshot({ pending: [asks("r1"), asks("r3")] });
  assert.deepEqual(
    sent("answer").map((m) => [m.sessionId, m.requestId, m.answer]),
    [[A, "r1", { kind: "permission", decision: "deny" }]],
  );
  await say({ t: "pong" });
  await say({ t: "pong" });
  await again();
  await snapshot({ pending: [asks("r1")] });
  assert.equal(sent("answer").length, 0, "one the broker heard does not go again");
  assert.equal(told(), "");
});

test("an answer that finds no connection takes back the earlier one to its request", async () => {
  allow("r1");
  allow("r2");
  await drop();
  assert.equal(allow("r1", "deny"), false);
  mock.timers.tick(1000);
  assert.equal(allow("r2", "deny"), false);
  await drop();
  mock.timers.tick(2000);
  await ready();
  await snapshot({ pending: [asks("r1"), asks("r2")] });
  assert.equal(sent("answer").length, 0);
});

test("a stop takes back the answers of its session the broker may not have heard, with a connection or without", async () => {
  const stop = (sessionId = A) => page.sendSure({ t: "interrupt", sessionId });
  allow("r1");
  stop(B);
  await again();
  await snapshot({ pending: [asks("r1")] });
  assert.equal(sent("answer").length, 1, "a stop in another session");
  stop();
  await again();
  await snapshot({ pending: [asks("r1")] });
  assert.equal(sent("answer").length, 0);
  allow("r1");
  await drop();
  assert.equal(stop(), false);
  mock.timers.tick(1000);
  await ready();
  await snapshot({ pending: [asks("r1")] });
  assert.equal(sent("answer").length, 0);
});

test("a pong to an earlier ping does not count as the broker hearing an answer", async () => {
  page.reconnect();
  allow("r1");
  await say({ t: "pong" });
  await again();
  await snapshot({ pending: [asks("r1")] });
  assert.equal(sent("answer").length, 1);
});

test("an answer older than a minute, too large, or from before a logout does not go again", async () => {
  allow("r1");
  await drop();
  mock.timers.tick(60_000);
  await ready();
  await snapshot({ pending: [asks("r1")] });
  assert.equal(sent("answer").length, 0);
  page.sendSure({ t: "answer", sessionId: A, requestId: "r2", answer: { kind: "permission", decision: "deny", message: "x".repeat(MAX_WS_BYTES) } });
  allow("r3");
  await again(1009);
  await snapshot({ pending: [asks("r2"), asks("r3")] });
  assert.deepEqual(sent("answer").map((m) => m.requestId), ["r3"]);
  allow("r4");
  page.loggedOut("test");
  await page.loadMe();
  await ready();
  await snapshot({ pending: [asks("r4")] });
  assert.equal(sent("answer").length, 0);
});

test("a stop the connection lost is told while Claude still works, and never goes again by itself", async () => {
  const stop = () => page.sendSure({ t: "interrupt", sessionId: A });
  stop();
  stop();
  await again();
  await snapshot({ state: live({ busy: false }) });
  assert.equal(told(), "");
  stop();
  await again();
  await snapshot();
  assert.match(told()!, /^중지 요청이 전달되지 않았을 수 있습니다/);
  assert.equal(sent("interrupt").length, 0);
});

test("the screen is a conversation's only while that conversation is on it", () => {
  assert.deepEqual([page.inChat(A), page.inChat(B)], [true, false]);
});
