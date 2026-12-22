import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { StartStore } from "../src/sessions/start-store.ts";
import { tempDir } from "./helpers.ts";

const A = "3b9e2f10-4c5d-4e6f-8a7b-9c0d1e2f3a4b";
const B = "4c0f3a21-5d6e-4f70-9b8c-0d1e2f3a4b5c";
const DAY = 24 * 60 * 60 * 1000;

test("start settings are read back by the next broker, expire after a few days and go once cleared", () => {
  const file = path.join(tempDir(), "start-settings.json");
  let now = 1_000_000;
  const clock = () => now;
  new StartStore(file, clock).set(A, { model: "sonnet", mode: "plan", effort: "high", ultracode: true });
  new StartStore(file, clock).set(B, { effort: "low" });
  const again = new StartStore(file, clock);
  assert.deepEqual(again.get(A), { model: "sonnet", mode: "plan", effort: "high", ultracode: true });
  assert.deepEqual(again.get(B), { effort: "low" });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  again.delete(B);
  assert.equal(new StartStore(file, clock).get(B), undefined);

  now += 2 * DAY;
  assert.deepEqual(new StartStore(file, clock).get(A), { model: "sonnet", mode: "plan", effort: "high", ultracode: true });
  now += 2 * DAY;
  const late = new StartStore(file, clock);
  assert.equal(late.get(A), undefined);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {});
});

test("Fast mode on and Thinking off are kept as start settings; their defaults are not", () => {
  const file = path.join(tempDir(), "start-settings.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      [A]: { at: 5, start: { fast: true, thinking: false } },
      [B]: { at: 5, start: { effort: "low", fast: false, thinking: true } },
    }),
  );
  const store = new StartStore(file, () => 10);
  assert.deepEqual(store.get(A), { fast: true, thinking: false });
  assert.deepEqual(store.get(B), { effort: "low" });
});

test("a kept permission mode, and Thinking with it, goes once a program elsewhere ran the session in another mode", async () => {
  const at = Date.parse("2026-12-20T03:00:00Z");
  const time = (s: number) => new Date(at + s * 1000).toISOString();
  const prompt = (s: number, permissionMode?: string) => ({ type: "user", timestamp: time(s), ...(permissionMode ? { permissionMode } : {}), message: { role: "user", content: "go on" } });
  const answer = (s: number, model = "claude-test-1") => ({ type: "assistant", timestamp: time(s), message: { role: "assistant", model, content: [{ type: "text", text: "ok" }] } });
  const long = { type: "attachment", timestamp: time(20), attachment: { type: "file", text: "x".repeat(4000) } };
  const before = [prompt(-20, "default"), answer(-10)];
  const cases: [string, unknown[], boolean][] = [
    ["nothing since", [], true],
    ["a rename and an opened session, no turn", [{ type: "custom-title", customTitle: "t" }, { type: "attachment", timestamp: time(5), attachment: { type: "hook" } }, answer(6, "<synthetic>")], true],
    ["a turn in the same mode", [prompt(5, "plan"), answer(6)], true],
    ["a turn in another mode", [prompt(5, "acceptEdits"), answer(6)], false],
    ["a turn in a mode the broker does not start", [prompt(5, "bypassPermissions"), answer(6)], false],
    ["two turns, the last one in the kept mode", [prompt(5, "default"), answer(6), prompt(7, "plan"), answer(8)], true],
    ["a turn whose mode the transcript does not tell", [prompt(5), answer(6)], false],
    ["a subagent's rows", [{ ...prompt(5, "default"), isSidechain: true }, { ...answer(6), isSidechain: true }], true],
    ["a long turn after the prompt", [prompt(5, "default"), ...Array.from({ length: 60 }, () => long)], false],
  ];
  for (const [name, rows, kept] of cases) {
    const dir = tempDir();
    const transcript = path.join(dir, `${A}.jsonl`);
    fs.writeFileSync(transcript, [...before, ...rows].map((r) => JSON.stringify(r)).join("\n") + "\n");
    const store = new StartStore(path.join(dir, "start-settings.json"), () => at);
    store.set(A, { mode: "plan", effort: "low", thinking: false });
    assert.deepEqual(await store.current(A, transcript), kept ? { mode: "plan", effort: "low", thinking: false } : { effort: "low" }, name);
    assert.deepEqual(store.get(A), kept ? { mode: "plan", effort: "low", thinking: false } : { effort: "low" }, name);
  }
});

test("saved start settings that do not validate are ignored", () => {
  const file = path.join(tempDir(), "start-settings.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      [A]: { at: 5, start: { model: "--dangerously-skip-permissions", mode: "bypassPermissions", effort: "huge", ultracode: "yes" } },
      [B]: { at: 5, start: { mode: "acceptEdits", env: { X: "1" } } },
      "../escape": { at: 5, start: { model: "sonnet" } },
    }),
  );
  const store = new StartStore(file, () => 10);
  assert.equal(store.get(A), undefined);
  assert.deepEqual(store.get(B), { mode: "acceptEdits" });
  assert.equal(store.get("../escape"), undefined);
  fs.writeFileSync(file, "not json");
  assert.equal(new StartStore(file, () => 10).get(B), undefined);
});
