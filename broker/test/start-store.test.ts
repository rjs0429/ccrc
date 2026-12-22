import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { StartSettings } from "../src/protocol.ts";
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

test("once a program elsewhere ran the session in another mode, that mode holds where it is stricter than the settings', and neither the kept one nor Thinking does", async () => {
  const at = Date.parse("2026-12-20T03:00:00Z");
  const time = (s: number) => new Date(at + s * 1000).toISOString();
  const prompt = (s: number, permissionMode?: string) => ({ type: "user", timestamp: time(s), ...(permissionMode ? { permissionMode } : {}), message: { role: "user", content: "go on" } });
  const answer = (s: number, model = "claude-test-1") => ({ type: "assistant", timestamp: time(s), message: { role: "assistant", model, content: [{ type: "text", text: "ok" }] } });
  const long = { type: "attachment", timestamp: time(20), attachment: { type: "file", text: "x".repeat(4000) } };
  const before = [prompt(-20, "default"), answer(-10)];
  const plan: StartSettings = { mode: "plan", effort: "low", thinking: false };
  const cases: [string, unknown[], unknown, StartSettings][] = [
    ["nothing since", [], "auto", plan],
    ["a rename and an opened session, no turn", [{ type: "custom-title", customTitle: "t" }, { type: "attachment", timestamp: time(5), attachment: { type: "hook" } }, answer(6, "<synthetic>")], "auto", plan],
    ["a turn in the same mode", [prompt(5, "plan"), answer(6)], "auto", plan],
    ["two turns, the last one in the kept mode", [prompt(5, "default"), answer(6), prompt(7, "plan"), answer(8)], "auto", plan],
    ["a subagent's rows", [{ ...prompt(5, "default"), isSidechain: true }, { ...answer(6), isSidechain: true }], "auto", plan],
    ["a turn in the settings' mode", [prompt(5, "default"), answer(6)], "default", { effort: "low" }],
    ["a turn in a looser mode than the settings'", [prompt(5, "acceptEdits"), answer(6)], "default", { effort: "low" }],
    ["a turn in a stricter mode than the settings'", [prompt(5, "default"), answer(6)], "auto", { mode: "default", effort: "low" }],
    ["a turn in a mode the broker does not start", [prompt(5, "bypassPermissions"), answer(6)], "bypassPermissions", { effort: "low" }],
    ["a turn while the settings cannot be read", [prompt(5, "default"), answer(6)], undefined, { effort: "low" }],
    ["a turn whose mode the transcript does not tell", [prompt(5), answer(6)], "acceptEdits", { mode: "plan", effort: "low" }],
    ["a long turn after the prompt", [prompt(5, "acceptEdits"), ...Array.from({ length: 60 }, () => long)], "auto", { mode: "acceptEdits", effort: "low" }],
  ];
  for (const [name, rows, settings, start] of cases) {
    const dir = tempDir();
    const transcript = path.join(dir, `${A}.jsonl`);
    fs.writeFileSync(transcript, [...before, ...rows].map((r) => JSON.stringify(r)).join("\n") + "\n");
    const store = new StartStore(path.join(dir, "start-settings.json"), () => at);
    store.set(A, plan);
    assert.deepEqual(await store.current(A, transcript, () => settings), start, name);
    assert.deepEqual(store.get(A), start, name);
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
