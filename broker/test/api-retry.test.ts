import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

// The manager reads ~/.claude and starts the fake CLI.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ccrc-home-"));
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
process.env.CCRC_STATE_DIR = path.join(home, "state");
fs.mkdirSync(path.join(home, ".claude", "sessions"), { recursive: true });

const { SessionManager } = await import("../src/sessions/manager.ts");
const { BrokerSession } = await import("../src/sessions/broker-session.ts");
const { WrappedSession } = await import("../src/sessions/wrapped.ts");
const { retryInfo } = await import("../src/sessions/core.ts");
const { Hub } = await import("../src/hub.ts");
const { Uploads } = await import("../src/uploads.ts");
const { retryText } = await import("../../web/src/components/retryText.ts");
const { setLang } = await import("../../web/src/i18n/index.ts");
type Audit = import("../src/audit.ts").Audit;
type Leases = import("../src/lease.ts").Leases;
type Link = import("../src/link/server.ts").Link;
type ServerMsg = import("../src/protocol.ts").ServerMsg;

after(() => fs.rmSync(home, { recursive: true, force: true }));

const SID = "5c1d7e90-3a4b-4c6d-8e2f-7a8b9c0d1e2f";
const AT = Date.UTC(2026, 11, 22, 3, 0, 0);
const HOUR = 3_600_000;
const retryLine = { type: "system", subtype: "api_retry", attempt: 2, max_retries: 10, retry_delay_ms: 12_000, error_status: 529, error: "overloaded", session_id: SID };
const init = { type: "system", subtype: "init", session_id: SID };
const result = { type: "result", subtype: "success", session_id: SID, is_error: false };
const delta = (parent: string | null = null) => ({
  type: "stream_event",
  parent_tool_use_id: parent,
  session_id: SID,
  event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "partial " } },
});
const answer = (parent: string | null = null) => ({ type: "assistant", parent_tool_use_id: parent, session_id: SID, uuid: "a1", message: { id: "m1", content: [{ type: "text", text: "done" }] } });

function owned() {
  const s = new BrokerSession(SID, "/tmp/project");
  const on = (m: object, at?: number) => (s as unknown as { onMessage(m: object, at?: string): void }).onMessage(m, at === undefined ? undefined : new Date(at).toISOString());
  return { s, on };
}

test("an api_retry line gives the attempt, the count, when it goes out and the usage limit it waits for", () => {
  assert.deepEqual(retryInfo(retryLine, AT), { attempt: 2, max: 10, at: AT + 12_000 });
  assert.deepEqual(retryInfo({ ...retryLine, retry_delay_ms: 6 * HOUR, usage_limit: { rate_limit_type: "seven_day", resets_at: (AT + 30 * HOUR) / 1000 } }, AT), {
    attempt: 2,
    max: 10,
    at: AT + 6 * HOUR,
    limit: { type: "seven_day", resetsAt: AT + 30 * HOUR },
  });
});

test("what an api_retry line cannot mean is left out, and the retry itself stays", () => {
  for (const v of [-1, 0, 1.5, 1e12, Number.NaN, Number.POSITIVE_INFINITY, "3", null, undefined]) {
    assert.deepEqual(retryInfo({ attempt: v, max_retries: v }, AT), {}, `count ${v}`);
  }
  for (const v of [-5, 1e12, Number.NaN, "500", null]) assert.deepEqual(retryInfo({ retry_delay_ms: v }, AT), {}, `wait ${v}`);
  assert.deepEqual(retryInfo({ retry_delay_ms: 0 }, AT), { at: AT });
  for (const v of [-1, 0, AT, AT / 1000 - 60, 1e300, Number.NaN, "soon", null]) {
    assert.deepEqual(retryInfo({ usage_limit: { rate_limit_type: "some_new_limit", resets_at: v } }, AT), { limit: {} }, `reset ${v}`);
  }
  for (const v of ["five_hour", 7, null, []]) assert.deepEqual(retryInfo({ usage_limit: v }, AT), {}, `limit ${JSON.stringify(v)}`);
});

test("a turn shows the request Claude Code sends again until the API answers it or the turn ends", () => {
  const ends: [string, object][] = [
    ["a stream event", delta()],
    ["an answer", answer()],
    ["the turn's result", result],
    ["the next turn", init],
    ["the summary being written", { type: "system", subtype: "status", status: "compacting", compact_output_chars: 120 }],
    ["the end of the summary", { type: "system", subtype: "status", status: null, compact_result: "success" }],
  ];
  for (const [what, m] of ends) {
    const { s, on } = owned();
    on(init);
    on(retryLine, AT);
    assert.deepEqual(s.state().retry, { attempt: 2, max: 10, at: AT + 12_000 });
    let told = 0;
    s.on("state", () => told++);
    on(m);
    assert.equal(s.state().retry, undefined, what);
    assert.ok(told, `${what} reaches the phone`);
  }
});

test("other lines during the wait leave the retry shown", () => {
  const { s, on } = owned();
  on(init);
  on(retryLine, AT);
  for (const m of [
    { type: "system", subtype: "status", status: null, permissionMode: "plan" },
    { type: "system", subtype: "status", status: "compacting", compact_output_chars: 0 },
    { type: "user", isReplay: true, uuid: "u1", session_id: SID, message: { role: "user", content: "<local-command-stdout>Set model</local-command-stdout>" } },
    delta("toolu_agent"),
    answer("toolu_agent"),
  ]) {
    on(m);
    assert.equal(s.state().retry?.attempt, 2, JSON.stringify(m));
  }
  on({ ...retryLine, attempt: 3 }, AT + 12_000);
  assert.deepEqual(s.state().retry, { attempt: 3, max: 10, at: AT + 24_000 });
});

test("the text a failed request had streamed goes with it", async () => {
  const { s, on } = owned();
  const shown: string[] = [];
  s.on("stream", (text: string) => shown.push(text));
  on(init);
  on({ ...delta(), event: { type: "content_block_start", index: 0, content_block: { type: "text" } } });
  on(delta());
  await new Promise((r) => setTimeout(r, 120));
  on(retryLine);
  assert.deepEqual(shown, ["partial ", ""]);
});

test("stopping the turn or ending the session ends the retry", async () => {
  const { s, on } = owned();
  on(init);
  on(retryLine);
  Object.assign(s, { q: { interrupt: async () => {}, close: () => {} } });
  assert.ok(s.state().retry);
  await s.interrupt();
  assert.equal(s.state().retry, undefined);
  on(retryLine);
  assert.ok(s.state().retry);
  const closing = s.close("test");
  assert.equal(s.state().retry, undefined);
  await closing;
});

test("a VS Code session shows a retry too, timed from when its line came", async () => {
  const link = { hello: { args: [], caps: [] }, send: () => {}, request: async () => ({}) } as unknown as Link;
  const s = new WrappedSession(link, SID, "/tmp/project");
  s.onOut(init, new Date(AT - 1000).toISOString());
  s.onOut(retryLine, new Date(AT).toISOString());
  s.seed([]);
  assert.deepEqual(s.state().retry, { attempt: 2, max: 10, at: AT + 12_000 });
  await s.interrupt();
  assert.equal(s.state().retry, undefined);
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
  terminate(): void {}
}

test("a phone that connects again while Claude Code waits gets the retry with the conversation", async (t) => {
  const cwd = path.join(home, "work");
  fs.mkdirSync(cwd, { recursive: true });
  const config = { host: "127.0.0.1", port: 0, allowedDevices: [], allowLocal: true, claudePath: new URL("./fixtures/fake-claude.mjs", import.meta.url).pathname, roots: [cwd], leaseIdleMinutes: 1, sessionIdleMinutes: 1 };
  const audit = { log: () => {} } as unknown as Audit;
  const manager = new SessionManager(config, audit);
  manager.windowProbe = async () => undefined;
  const leases = Object.assign(new EventEmitter(), { validate: () => true }) as unknown as Leases;
  const hub = new Hub(manager, leases, audit, new Uploads(path.join(home, "up")));
  t.after(async () => {
    hub.close();
    await manager.closeAll();
  });
  const find = async <K extends ServerMsg["t"]>(ws: FakeSocket, kind: K, ok: (m: Extract<ServerMsg, { t: K }>) => boolean = () => true) => {
    for (const end = Date.now() + 8000; ; ) {
      const m = ws.sent.find((x): x is Extract<ServerMsg, { t: K }> => x.t === kind && ok(x as Extract<ServerMsg, { t: K }>));
      if (m) return m;
      if (Date.now() > end) throw Error(`no ${kind}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const phone = new FakeSocket();
  hub.attach(phone as never, "phone", "token");
  phone.emit("message", JSON.stringify({ t: "new_session", cwd, text: "RETRY", mode: "default" }));
  const { sessionId } = await find(phone, "session_started");
  phone.emit("message", JSON.stringify({ t: "view", sessionId }));
  await find(phone, "state", (m) => m.state.retry?.attempt === 2);
  phone.emit("close");

  const again = new FakeSocket();
  hub.attach(again as never, "phone", "token");
  again.emit("message", JSON.stringify({ t: "view", sessionId }));
  const { state } = await find(again, "snapshot");
  assert.equal(state.busy, true);
  assert.equal(state.retry?.max, 10);
  assert.ok(state.retry!.at! > Date.now());
  again.emit("message", JSON.stringify({ t: "interrupt", sessionId }));
  await find(again, "state", (m) => !m.state.busy && !m.state.retry);
});

test("the line of a running turn says why it waits and when it goes on", () => {
  const now = new Date(2026, 11, 22, 14, 0).getTime();
  const at = now + 12_000;
  const resetsAt = new Date(2026, 11, 22, 18, 0).getTime();
  assert.equal(retryText({ attempt: 2, max: 10, at }, now), "API 오류로 12초 후 다시 시도 (2/10)");
  assert.equal(retryText({ attempt: 2, max: 10, at }, now + 11_001), "API 오류로 1초 후 다시 시도 (2/10)");
  assert.equal(retryText({ attempt: 2, max: 10, at }, at), "API 오류로 다시 시도하는 중 (2/10)…");
  assert.equal(retryText({ attempt: 12, max: 10, at }, now), "API 오류로 12초 후 다시 시도", "past the count it says no count");
  assert.equal(retryText({}, now), "API 오류로 다시 시도하는 중…");
  assert.equal(retryText({ at: now + HOUR, limit: { type: "five_hour", resetsAt } }, now), "5시간 한도 초기화 대기 중 · 오늘 18:00");
  assert.equal(retryText({ at: now + HOUR, limit: { type: "seven_day_opus", resetsAt: resetsAt + 24 * HOUR } }, now), "주간 Opus 한도 초기화 대기 중 · 내일 18:00");
  assert.equal(retryText({ limit: {} }, now), "사용 한도 초기화 대기 중");
  assert.equal(retryText({ at, limit: { type: "five_hour", resetsAt } }, at), undefined, "once it is sent the turn is at work again");
  setLang("en", ["en-GB"]);
  try {
    assert.equal(retryText({ attempt: 2, max: 10, at }, now), "Retrying in 12s after an API error (2/10)");
    assert.equal(retryText({ at: now + HOUR, limit: { type: "seven_day", resetsAt } }, now), "Waiting for the weekly limit to reset · today at 18:00");
  } finally {
    setLang("ko");
  }
});
