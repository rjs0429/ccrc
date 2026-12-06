import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { streamed, streamText, type Streamed } from "../../web/src/chatItems.ts";
import type { Audit } from "../src/audit.ts";
import { Hub } from "../src/hub.ts";
import type { Leases } from "../src/lease.ts";
import type { ServerMsg } from "../src/protocol.ts";
import type { SessionManager } from "../src/sessions/manager.ts";
import { StreamAdds } from "../src/stream-adds.ts";
import { Uploads } from "../src/uploads.ts";
import { tempDir } from "./helpers.ts";

const A = "11111111-2222-4333-8444-555555555555";
const B = "11111111-2222-4333-8444-666666666666";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const whole = (text: string, thinking = false, sessionId = A) => ({ t: "stream" as const, sessionId, text, thinking });

test("a stream goes whole first, then as the text added; the same text again goes not at all", () => {
  const s = new StreamAdds();
  assert.deepEqual(s.next(whole("Hel")), whole("Hel"));
  assert.deepEqual(s.next(whole("Hello")), { t: "stream", sessionId: A, at: 3, add: "lo", thinking: false });
  assert.equal(s.next(whole("Hello")), undefined);
  assert.deepEqual(s.next(whole("Hello, 세계")), { t: "stream", sessionId: A, at: 5, add: ", 세계", thinking: false });
});

test("a thought turning to text, a new block, its end, another session and a reset go whole", () => {
  const s = new StreamAdds();
  s.next(whole("think", true));
  assert.deepEqual(s.next(whole("thinking", true)), { t: "stream", sessionId: A, at: 5, add: "ing", thinking: true });
  assert.deepEqual(s.next(whole("Answer")), whole("Answer"));
  assert.deepEqual(s.next(whole("Other")), whole("Other"));
  assert.deepEqual(s.next(whole("")), whole(""));
  assert.deepEqual(s.next(whole("Next")), whole("Next"));
  assert.deepEqual(s.next(whole("Next one", false, B)), whole("Next one", false, B));
  s.reset();
  assert.deepEqual(s.next(whole("Next one!", false, B)), whole("Next one!", false, B));
});

test("the page adds a stream message only to the text it was sent; else it waits for the whole", () => {
  const add = (at: number, text: string, thinking = false) => ({ t: "stream" as const, sessionId: A, at, add: text, thinking });
  const cur: Streamed = { text: "Hel", thinking: false };
  assert.equal(streamText(cur, add(3, "lo")), "Hello");
  assert.equal(streamText(cur, add(2, "lo")), undefined);
  assert.equal(streamText(undefined, add(0, "x")), undefined);
  assert.equal(streamText({ ...cur, thinking: true }, add(3, "lo")), undefined);
  assert.equal(streamText({ ...cur, ended: true }, add(3, "lo")), undefined);
  assert.equal(streamText(cur, whole("Whole")), "Whole");
  assert.deepEqual(streamed(cur, "Hello", false), { text: "Hello", thinking: false });
});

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
  terminate(): void {
    this.readyState = 3;
  }
  say(msg: unknown): void {
    this.emit("message", JSON.stringify(msg));
  }
  streams(): Extract<ServerMsg, { t: "stream" }>[] {
    return this.sent.filter((m) => m.t === "stream");
  }
}

class FakeManager extends EventEmitter {
  setViewed(): void {}
  markSeen(): void {}
  isControlled(): boolean {
    return true;
  }
  async snapshot(sessionId: string) {
    return { items: [], pending: [], hasMore: false, state: { sessionId, cwd: "/", state: "attached" as const, busy: false } };
  }
}

function setup(caps: string[]) {
  const manager = new FakeManager();
  const leases = Object.assign(new EventEmitter(), { validate: () => true }) as unknown as Leases;
  const hub = new Hub(manager as unknown as SessionManager, leases, { log: () => {} } as unknown as Audit, new Uploads(tempDir()));
  const ws = new FakeSocket();
  hub.attach(ws as never, "phone", "token", undefined, caps);
  const stream = (text: string) => manager.emit("event", A, whole(text));
  return { hub, ws, stream };
}

test("a page that names stream_add gets the text added; one that does not, the whole text", async () => {
  for (const caps of [["stream_add"], []]) {
    const { hub, ws, stream } = setup(caps);
    ws.say({ t: "view", sessionId: A });
    await sleep(10);
    stream("Hel");
    stream("Hello");
    const got = ws.streams();
    assert.deepEqual(got[0], whole("Hel"));
    assert.deepEqual(got[1], caps.length ? { t: "stream", sessionId: A, at: 3, add: "lo", thinking: false } : whole("Hello"));
    hub.close();
  }
});

test("a page that asks for the whole stream, and a snapshot sent again, get the next one whole", async () => {
  const { hub, ws, stream } = setup(["stream_add"]);
  ws.say({ t: "view", sessionId: A });
  await sleep(10);
  stream("a");
  stream("ab");
  ws.say({ t: "stream_whole", sessionId: A });
  await sleep(10);
  stream("abc");
  ws.say({ t: "view", sessionId: A });
  await sleep(10);
  stream("abcd");
  stream("abcde");
  assert.deepEqual(
    ws.streams().map((m) => ("text" in m ? m.text : `+${m.add}`)),
    ["a", "+b", "abc", "abcd", "+e"],
  );
  hub.close();
});
