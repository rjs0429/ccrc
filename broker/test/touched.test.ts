import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { TouchedFiles } from "../src/sessions/touched.ts";
import { tempDir } from "./helpers.ts";

const use = (id: string, name: string, input: Record<string, unknown>) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
const result = (id: string, error = false) => JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "x", ...(error ? { is_error: true } : {}) }] } });

test("the files a session read or wrote are read on from the transcript as it grows", async () => {
  const file = path.join(tempDir(), "t.jsonl");
  const t = new TouchedFiles();
  assert.deepEqual(await t.of(undefined), []);
  assert.deepEqual(await t.of(file), []);
  fs.writeFileSync(file, [use("a", "Read", { file_path: "/w/한글.md" }), result("a"), use("b", "Write", { file_path: "relative.md" }), result("b"), use("c", "Bash", { command: "ls" }), result("c"), ""].join("\n"));
  assert.deepEqual(await t.of(file), ["/w/한글.md"]);
  const line = use("d", "Edit", { file_path: "/w/x/../y.ts" });
  const cut = Buffer.byteLength(line) - 3;
  fs.appendFileSync(file, Buffer.from(`${line}\n`).subarray(0, cut));
  assert.deepEqual(await t.of(file), ["/w/한글.md"], "a line still being written waits");
  fs.appendFileSync(file, Buffer.from(`${line}\n`).subarray(cut));
  fs.appendFileSync(file, [result("d"), use("e", "NotebookEdit", { notebook_path: "/w/n.ipynb" }), result("e", true), use("f", "Read", { file_path: "/w/한글.md" }), result("f"), ""].join("\n"));
  assert.deepEqual(await t.of(file), ["/w/y.ts", "/w/한글.md"], "a failed call adds nothing; the latest comes last");
  fs.writeFileSync(file, [use("g", "Write", { file_path: "/v/new.md" }), result("g"), ""].join("\n"));
  assert.deepEqual(await t.of(file), ["/v/new.md"], "a transcript written anew is read anew");
});
