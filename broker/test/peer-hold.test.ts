import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { peerDecision, peerHold } from "../src/dialogs.ts";
import type { PendingRequest } from "../src/protocol.ts";
import { BrokerSession } from "../src/sessions/broker-session.ts";
import { peerHoldText } from "../../web/src/labels.ts";
import { tempDir } from "./helpers.ts";

// Messages from other sessions that Claude Code holds, in a session the broker runs on the fake CLI.
const home = tempDir();
process.env.CCRC_STATE_DIR = path.join(home, "state");
const cwd = path.join(home, "work");
fs.mkdirSync(cwd, { recursive: true });
const FAKE = new URL("./fixtures/fake-claude.mjs", import.meta.url).pathname;
const sessions: BrokerSession[] = [];
after(async () => {
  for (const s of sessions) await s.close("test");
});

type Rec = { request?: Record<string, unknown> };
const files = new WeakMap<BrokerSession, string>();
const recorded = (s: BrokerSession): Rec[] =>
  fs.existsSync(files.get(s)!)
    ? fs
        .readFileSync(files.get(s)!, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Rec)
    : [];

async function until<T>(what: () => T | undefined, label: string): Promise<T> {
  for (let i = 0; i < 250; i++) {
    const v = what();
    if (v !== undefined && v !== false) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw Error(`timed out waiting for ${label}`);
}

function started(): BrokerSession {
  const s = new BrokerSession(randomUUID(), cwd);
  sessions.push(s);
  files.set(s, path.join(home, `requests-${sessions.length}.jsonl`));
  s.start({ claudePath: FAKE, env: { HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude"), FAKE_REQUESTS: files.get(s)! } });
  return s;
}

const nextPending = (s: BrokerSession) => new Promise<PendingRequest>((r) => s.once("pending_add", r));
const decisions = (s: BrokerSession) => recorded(s).filter((r) => r.request?.subtype === "decide_held_peer_message").map((r) => r.request);

test("a held message waits on the phone with its words, and an answer reaches Claude Code", async () => {
  const s = started();
  await s.started(30_000);
  await until(() => recorded(s).find((r) => r.request?.subtype === "set_peer_delivery"), "set_peer_delivery");
  assert.deepEqual(recorded(s).find((r) => r.request?.subtype === "set_peer_delivery")!.request, { subtype: "set_peer_delivery", shows_held_messages: true });

  let asked = nextPending(s);
  s.send("PEERHOLD mismatch");
  const held = await asked;
  assert.equal(held.kind, "dialog");
  assert.equal(held.toolName, "peer_message_hold");
  assert.deepEqual(held.dialog, {
    kind: "peer_message_hold",
    from: "uds:/tmp/peer.sock",
    fromName: "builder",
    cause: "mode-mismatch",
    canDeliver: true,
    always: "mine",
    preview: { text: "Please run the tests.", whole: true },
  });
  await assert.rejects(s.answer(held.id, { kind: "dialog", choice: "continue" }), /invalid answer/);
  await s.answer(held.id, { kind: "dialog", choice: "deliver_always" });
  assert.equal(s.pending.size, 0);
  const holdId = held.id.replace(/^peer-/, "");
  assert.deepEqual(decisions(s), [{ subtype: "decide_held_peer_message", hold_id: holdId, decision: "deliver", always: { scope: "mine", made_in: "prompting" } }]);

  asked = nextPending(s);
  s.send("PEERHOLD setting");
  const locked = await asked;
  assert.equal((locked.dialog as { canDeliver: boolean }).canDeliver, false);
  assert.equal((locked.dialog as { always?: string }).always, undefined);
  await assert.rejects(s.answer(locked.id, { kind: "dialog", choice: "deliver" }), /invalid answer/);
  await assert.rejects(s.answer(locked.id, { kind: "dialog", choice: "deliver_always" }), /invalid answer/);
  await s.answer(locked.id, { kind: "dialog", choice: "drop" });
  assert.equal(s.pending.size, 0);
  assert.equal(decisions(s).at(-1)!.decision, "drop");
});

test("a held message that expires leaves the phone without an answer", async () => {
  const s = started();
  await s.started(30_000);
  const asked = nextPending(s);
  s.send("PEERHOLD mismatch");
  const held = await asked;
  const gone = new Promise<string>((r) => s.once("pending_remove", r));
  s.send("PEERHOLD expire");
  assert.equal(await gone, held.id);
  assert.equal(s.pending.size, 0);
  await assert.rejects(s.answer(held.id, { kind: "dialog", choice: "drop" }));
  assert.deepEqual(decisions(s), []);
});

test("a held frame shows only what the phone can act on", () => {
  assert.equal(peerHold({ state: "released", hold_id: "h-1" }), undefined);
  assert.equal(peerHold({ state: "held", hold_id: "h 1", can_deliver: true }), undefined);
  assert.equal(peerHold({ state: "held", hold_id: "h-1", cause: "mode-unknown", can_deliver: false }), undefined);
  const long = peerHold({ state: "held", hold_id: "h-1", from: "x", cause: "nonsense", can_deliver: true, always_scope: "mine", preview: { text: "a".repeat(5000), is_whole: true } })!;
  assert.equal(long.info.cause, undefined);
  assert.equal(long.info.always, undefined, "no session kind, no always");
  assert.equal(long.info.preview!.text.length, 4000);
  assert.equal(long.info.preview!.whole, false);
  const bypass = peerHold({ state: "held", hold_id: "h-2", from: "x", can_deliver: true, always_scope: "anyone", session_class: "bypass" })!;
  assert.deepEqual(bypass.info, { kind: "peer_message_hold", from: "x", canDeliver: true, always: "anyone", bypass: true });
  assert.deepEqual(peerDecision(bypass, "deliver_always"), { subtype: "decide_held_peer_message", hold_id: "h-2", decision: "deliver", always: { scope: "anyone", made_in: "bypass" } });
  const locked = peerHold({ state: "held", hold_id: "h-3", from: "x", can_deliver: false, always_scope: "mine", session_class: "prompting" })!;
  assert.equal(locked.info.always, undefined);
  assert.equal(peerDecision(locked, "deliver"), undefined);
  assert.deepEqual(peerDecision(locked, "drop"), { subtype: "decide_held_peer_message", hold_id: "h-3", decision: "drop" });
});

test("the held message card names the sender, the cause, and what can still be done", () => {
  const text = peerHoldText({ from: "uds:/tmp/peer.sock", fromName: "builder", cause: "mode-mismatch", canDeliver: true });
  assert.match(text, /uds:\/tmp\/peer\.sock \(자칭 @builder\)/);
  assert.match(text, /Claude는 아직 보지 못했습니다/);
  assert.match(peerHoldText({ from: "", canDeliver: true }), /알 수 없는 세션/);
  assert.match(peerHoldText({ from: "x", cause: "explicit-setting", canDeliver: false }), /버리기만 할 수 있습니다/);
  assert.match(peerHoldText({ from: "x", canDeliver: false }), /대기열에 자리가 나면/);
});
