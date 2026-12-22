import assert from "node:assert/strict";
import { test } from "node:test";
import { hasUnseen, shownText } from "../../web/src/unseen.ts";

test("a command reads in the order it runs", () => {
  assert.equal(shownText("npm test \u202e\u2066; rm -rf x \u2069\u2066# \u2069\u202c"), "npm test ⟨U+202E⟩⟨U+2066⟩; rm -rf x ⟨U+2069⟩⟨U+2066⟩# ⟨U+2069⟩⟨U+202C⟩");
  assert.equal(shownText("a\u0007b\u{e0072}c"), "a⟨U+0007⟩b⟨U+E0072⟩c");
});

test("code after a comment reads as code where only the program ends the line", () => {
  assert.equal(shownText("ok() // note\u2028run()"), "ok() // note⟨U+2028⟩run()");
  assert.equal(shownText("ok() # note\rrun()"), "ok() # note⟨U+000D⟩run()");
  assert.equal(shownText("one\r\ntwo\r"), "one\r\ntwo\r", "Windows line ends, and a line cut out of such a file");
});

test("exactly the characters that reorder or hide text are named", () => {
  const ranges: [number, number][] = [
    [0x00, 0x08],
    [0x0b, 0x0c],
    [0x0e, 0x1f],
    [0x7f, 0x9f],
    [0xad, 0xad],
    [0x61c, 0x61c],
    [0x115f, 0x1160],
    [0x180e, 0x180e],
    [0x200b, 0x200b],
    [0x200e, 0x200f],
    [0x2028, 0x202e],
    [0x2060, 0x2064],
    [0x2066, 0x2069],
    [0x3164, 0x3164],
    [0xfeff, 0xfeff],
    [0xffa0, 0xffa0],
    [0xe0000, 0xe007f],
  ];
  const named: [number, number][] = [];
  for (let c = 0; c <= 0x10ffff; c++) {
    const s = String.fromCodePoint(c);
    assert.equal(hasUnseen(s), shownText(s) !== s);
    if (shownText(s) === s) continue;
    const last = named.at(-1);
    if (last?.[1] === c - 1) last[1] = c;
    else named.push([c, c]);
  }
  assert.deepEqual(named, ranges);
});

test("ordinary text stays as it is", () => {
  for (const s of ["tab\tand\r\nlines", "한국어 글", "👨‍👩‍👧 ❤️ ☎︎", "می‌خواهم", "שלום"]) {
    assert.equal(shownText(s), s);
    assert.equal(hasUnseen(s), false);
  }
});

test("such a character is found anywhere in a request", () => {
  assert.equal(hasUnseen({ command: "ls \u202e" }), true);
  assert.equal(hasUnseen({ edits: [{ old_string: "a", new_string: ["b", "c\u200b"] }] }), true);
  assert.equal(hasUnseen({ "key\u2066": 1 }), true, "in a key");
  assert.equal(hasUnseen([undefined, null, 1, true, { command: "ls", nested: { n: ["a"] } }]), false);
  assert.equal(hasUnseen(undefined), false);
});
