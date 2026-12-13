import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { placed } from "../../web/src/chatItems.ts";
import type { DisplayItem, PendingRequest } from "../src/protocol.ts";
import { BrokerSession } from "../src/sessions/broker-session.ts";
import { tempDir } from "./helpers.ts";

process.env.CCRC_STATE_DIR = path.join(tempDir(), "state");

type ToolItem = Extract<DisplayItem, { kind: "tool" }>;
const SID = "3e9a7c51-6d2b-4f8e-a1c0-7b5d9e2f4a68";
const PLAN = "# Plan: create notes.txt\n\n1. Write notes.txt.\n";
const PLAN_FILE = "/home/user/.claude/plans/example-plan.md";
const KEPT = "The user doesn't want to proceed with this tool use. The user provided the following reason for the rejection: split step 1";

// A broker session that has seen a plan's call with the given input; Claude Code makes it without the plan.
function planning(input: Record<string, unknown> = {}) {
  const s = new BrokerSession(SID, "/tmp/project");
  const added: PendingRequest[] = [];
  const items: DisplayItem[] = [];
  s.on("pending_add", (r: PendingRequest) => added.push(r));
  s.on("item", (i: DisplayItem) => items.push(i));
  const feed = (m: Record<string, unknown>) => (s as unknown as { onMessage(m: Record<string, unknown>): void }).onMessage(m);
  feed({ type: "assistant", uuid: "a1", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_plan", name: "ExitPlanMode", input }] } });
  const canUseTool = (s as unknown as { canUseTool: CanUseTool }).canUseTool;
  const ask = (requestId: string, toolUseID: string) =>
    canUseTool("ExitPlanMode", { plan: PLAN, planFilePath: PLAN_FILE }, { signal: new AbortController().signal, requestId, toolUseID });
  const call = () => items.findLast((i): i is ToolItem => i.kind === "tool" && i.id === "toolu_plan");
  return { s, added, items, feed, ask, call };
}

test("a plan its call came without shows on the call from its permission request, and stays when the user keeps planning", async () => {
  const { s, added, feed, ask, call } = planning();
  assert.deepEqual(call()?.input, {});
  const result = ask("r1", "toolu_plan");
  assert.equal(added[0]?.toolUseId, "toolu_plan");
  assert.deepEqual(call()?.input, { plan: PLAN });
  await s.answer("r1", { kind: "plan", decision: "keep_planning", feedback: "split step 1" });
  assert.equal((await result)?.behavior, "deny");
  feed({ type: "user", uuid: "u1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_plan", content: KEPT, is_error: true }] } });
  assert.deepEqual(call()?.input, { plan: PLAN });
  assert.deepEqual(call()?.reply, { kind: "kept_planning", feedback: "split step 1" });
});

test("a call that has its own plan, or a request for another call, leaves the call as it is", () => {
  const own = planning({ plan: "# Plan in the call" });
  void own.ask("r2", "toolu_plan");
  assert.deepEqual(own.call()?.input, { plan: "# Plan in the call" });
  const other = planning();
  void other.ask("r3", "toolu_other");
  assert.deepEqual(other.call()?.input, {});
  assert.equal(other.added[0]?.toolUseId, "toolu_other");
});

test("an app that does not know toolUseId gets the request as before, and the call's item in its place", () => {
  const { added, items, ask } = planning();
  void ask("r4", "toolu_plan");
  const { toolUseId, ...known } = JSON.parse(JSON.stringify(added[0]));
  assert.equal(toolUseId, "toolu_plan");
  assert.deepEqual(known, { id: "r4", kind: "plan", toolName: "ExitPlanMode", input: { plan: PLAN, planFilePath: PLAN_FILE }, allowAlways: false });
  const [first, ...later] = items;
  const held = { items: [first!], pending: [], hasMore: false };
  const update = later.at(-1)!;
  assert.deepEqual(placed(held as never, update, undefined), { items: [update] }, "the call's card is replaced, not added");
});
