import assert from "node:assert/strict";
import { test } from "node:test";
import { mdBlocks } from "../../web/src/components/mdBlocks.ts";

test("a reply splits before a paragraph, heading, quote, table or fence that starts after a blank line", () => {
  assert.deepEqual(mdBlocks("# 제목\n\n문단 하나\n\n- a\n- b\n\n다음 문단\n\n```ts\nx\n```\n"), ["# 제목\n\n", "문단 하나\n\n- a\n- b\n\n", "다음 문단\n\n", "```ts\nx\n```\n"]);
  assert.deepEqual(mdBlocks("a\nb\n\n  c\n\n1. d\n\n> e\n\n| f |\n|---|\n\n**g**\n\n- h\n\n2. i\n\n[j]: /k"), [
    "a\nb\n\n  c\n\n1. d\n\n",
    "> e\n\n",
    "| f |\n|---|\n\n",
    "**g**\n\n- h\n\n2. i\n\n[j]: /k",
  ]);
  assert.deepEqual(mdBlocks("a\n\n*\n\n* b"), ["a\n\n*\n\n* b"]);
  assert.deepEqual(mdBlocks(""), [""]);
});

test("nothing splits inside a fence, nor after an HTML block", () => {
  assert.deepEqual(mdBlocks("```\na\n\nb\n```\n\nc\n\n~~~~\nd\n~~~\n\ne\n~~~~\n\nf"), ["```\na\n\nb\n```\n\n", "c\n\n", "~~~~\nd\n~~~\n\ne\n~~~~\n\n", "f"]);
  assert.deepEqual(mdBlocks("a\n\n<details>\n\nb\n\n</details>\n\nc"), ["a\n\n<details>\n\nb\n\n</details>\n\nc"]);
  assert.deepEqual(mdBlocks("a\n\nb\n<br>\n\nc"), ["a\n\n", "b\n<br>\n\nc"]);
});

test("a fence after a list item's marker closes within the item or with it, and a line of inline code opens none", () => {
  assert.deepEqual(mdBlocks("- ```\n  x\n  ```\n\na\n\n```\nb\n\nc\n```\n\nd"), ["- ```\n  x\n  ```\n\n", "a\n\n", "```\nb\n\nc\n```\n\n", "d"]);
  assert.deepEqual(mdBlocks("1. ```sh\n   x\n\n   y\n   ```\n\na"), ["1. ```sh\n   x\n\n   y\n   ```\n\n", "a"]);
  assert.deepEqual(mdBlocks("- ```\n  x\n\na\n\n```\nb\n\nc"), ["- ```\n  x\n\n", "a\n\n", "```\nb\n\nc"]);
  assert.deepEqual(mdBlocks("```a``` b\n\n```\nc\n\nd\n```\n\ne"), ["```a``` b\n\n", "```\nc\n\nd\n```\n\n", "e"]);
});

test("the blocks make the text, and those before the last stay as the text grows", () => {
  const text =
    "## 답\n\n첫 문단입니다.\n\n- 하나\n- 둘\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n**굵게** 시작\n\n- ```\n  목록 안\n\n  코드\n  ```\n\n끝 문단.\n\n<br>\n\n뒤";
  let was: string[] = [];
  for (let n = 0; n <= text.length; n++) {
    const now = mdBlocks(text.slice(0, n));
    assert.equal(now.join(""), text.slice(0, n));
    for (let k = 0; k < was.length - 1; k++) assert.equal(now[k], was[k], `block ${k} at ${n}`);
    was = now;
  }
  assert.deepEqual(
    was.map((b) => b.slice(0, 4)),
    ["## 답", "첫 문단", "```t", "| a ", "**굵게", "끝 문단"],
  );
});
