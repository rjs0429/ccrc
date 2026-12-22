import assert from "node:assert/strict";
import { test } from "node:test";
import { hasUnseen, shownText, shownUrl } from "../../web/src/unseen.ts";

test("a command reads in the order it runs", () => {
  assert.equal(shownText("npm test \u202e\u2066; rm -rf x \u2069\u2066# \u2069\u202c"), "npm test ⟨U+202E⟩⟨U+2066⟩; rm -rf x ⟨U+2069⟩⟨U+2066⟩# ⟨U+2069⟩⟨U+202C⟩");
  assert.equal(shownText("a\u0007b\u{e0072}c"), "a⟨U+0007⟩b⟨U+E0072⟩c");
});

test("code after a comment reads as code where only the program ends the line", () => {
  assert.equal(shownText("ok() // note\u2028run()"), "ok() // note⟨U+2028⟩run()");
  assert.equal(shownText("ok() # note\rrun()"), "ok() # note⟨U+000D⟩run()");
  assert.equal(shownText("one\r\ntwo\r"), "one\r\ntwo\r", "Windows line ends, and a line cut out of such a file");
});

test("an address names the tabs and line ends a browser drops from it", () => {
  assert.equal(shownUrl("https://good.example\n.evil.example/\ta\r\nb"), "https://good.example⟨U+000A⟩.evil.example/⟨U+0009⟩a⟨U+000D⟩⟨U+000A⟩b");
  assert.equal(shownUrl("https://a.example/\r\u202eb"), "https://a.example/⟨U+000D⟩⟨U+202E⟩b");
  assert.equal(shownUrl("https://a.example/한글?q=1&r=%0A"), "https://a.example/한글?q=1&r=%0A");
});

test("exactly the characters that reorder or hide text are named", () => {
  const ranges: [number, number][] = [
    [0x00, 0x08],
    [0x0b, 0x0c],
    [0x0e, 0x1f],
    [0x7f, 0x9f],
    [0xad, 0xad],
    [0x34f, 0x34f],
    [0x61c, 0x61c],
    [0x115f, 0x1160],
    [0x17b4, 0x17b5],
    [0x180b, 0x180f],
    [0x200b, 0x200f],
    [0x2028, 0x202e],
    [0x2060, 0x206f],
    [0x3164, 0x3164],
    [0xfe00, 0xfe0f],
    [0xfeff, 0xfeff],
    [0xffa0, 0xffa0],
    [0xfff0, 0xfff8],
    [0x1bca0, 0x1bca3],
    [0x1d173, 0x1d17a],
    [0xe0000, 0xe0fff],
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

test("joiners and variation selectors are named where they shape nothing", () => {
  assert.equal(shownText("./buil\u200dd.sh"), "./buil⟨U+200D⟩d.sh");
  assert.equal(shownText("build.sh\ufe0f"), "build.sh⟨U+FE0F⟩");
  assert.equal(shownText("메모\ufe08\u{e0154}"), "메모⟨U+FE08⟩⟨U+E0154⟩");
  assert.equal(shownText("\u{1f60a}\ufe08\u{e0154}\u{e0155}"), "\u{1f60a}⟨U+FE08⟩⟨U+E0154⟩⟨U+E0155⟩", "text hidden behind an emoji");
});

test("ordinary text stays as it is", () => {
  for (const s of ["tab\tand\r\nlines", "한국어 글", "👨‍👩‍👧 ❤️ ☎︎ 1️⃣ 👁️‍🗨️ ©️", "끝❤️ 다음", "می‌خواهم PDF‌ها", "क्‍ष", "葛󠄀", "שלום"]) {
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
  let deep: unknown = "a\u200b";
  for (let i = 0; i < 100_000; i++) deep = [deep];
  assert.equal(hasUnseen(deep), true, "however deep");
});
