import assert from "node:assert/strict";
import { test } from "node:test";
import { lanes, type Row } from "../../web/src/components/git/lanes.ts";
import { plain, plainBody, short } from "../../web/src/components/git/text.ts";

const graph = (spec: string) =>
  spec
    .trim()
    .split(/\s+/)
    .map((c) => {
      const [sha = "", parents = ""] = c.split(":");
      return { sha, parents: parents ? parents.split(",") : [] };
    });

// Where the lines leave a row at its bottom, and where they enter the next at its top, by column and colour.
const ends = (r: Row) => new Set(r.lines.filter((l) => l.part !== "top").map((l) => `${l.part === "through" ? l.from : l.to}:${l.color}`));
const starts = (r: Row) => new Set(r.lines.filter((l) => l.part !== "bottom").map((l) => `${l.from}:${l.color}`));

function joined(rows: Row[]): void {
  for (let i = 1; i < rows.length; i++) assert.deepEqual(starts(rows[i]!), ends(rows[i - 1]!), `the lines into row ${i} are the ones out of row ${i - 1}`);
}

test("a straight history keeps one lane", () => {
  const rows = lanes(graph("c:b b:a a"));
  assert.deepEqual(
    rows.map((r) => [r.col, r.color, r.width]),
    [
      [0, 0, 1],
      [0, 0, 1],
      [0, 0, 1],
    ],
  );
  assert.deepEqual(rows[0]!.lines, [{ part: "bottom", from: 0, to: 0, color: 0 }]);
  assert.deepEqual(rows[2]!.lines, [{ part: "top", from: 0, to: 0, color: 0 }]);
  joined(rows);
});

test("a merge opens a lane for its second parent, which ends in the commit both lanes wait for", () => {
  const rows = lanes(graph("m:b,f b:a f:a a"));
  assert.deepEqual(
    rows.map((r) => [r.col, r.color, r.width]),
    [
      [0, 0, 2],
      [0, 0, 2],
      [1, 1, 2],
      [0, 0, 2],
    ],
  );
  assert.deepEqual(rows[0]!.lines, [
    { part: "bottom", from: 0, to: 0, color: 0 },
    { part: "bottom", from: 0, to: 1, color: 1 },
  ]);
  assert.deepEqual(rows[3]!.lines, [
    { part: "top", from: 0, to: 0, color: 0 },
    { part: "top", from: 1, to: 0, color: 1 },
  ]);
  joined(rows);
});

test("an octopus merge opens a lane for each parent but the first", () => {
  const rows = lanes(graph("o:p1,p2,p3 p1:r p2:r p3:r r"));
  assert.deepEqual(
    rows.map((r) => r.col),
    [0, 0, 1, 2, 0],
  );
  assert.deepEqual(
    rows[0]!.lines.map((l) => [l.to, l.color]),
    [
      [0, 0],
      [1, 1],
      [2, 2],
    ],
  );
  assert.deepEqual(
    rows[4]!.lines.map((l) => [l.part, l.from, l.to]),
    [
      ["top", 0, 0],
      ["top", 1, 0],
      ["top", 2, 0],
    ],
  );
  assert.ok(rows.every((r) => r.width === 3));
  joined(rows);
});

test("criss-cross merges join the lanes already waiting for their parents", () => {
  const rows = lanes(graph("m1:x,y m2:y,x x:r y:r r"));
  assert.deepEqual(
    rows.map((r) => [r.col, r.color]),
    [
      [0, 0],
      [2, 2],
      [0, 0],
      [1, 1],
      [0, 0],
    ],
  );
  assert.deepEqual(
    rows[1]!.lines.filter((l) => l.part === "bottom"),
    [
      { part: "bottom", from: 2, to: 2, color: 2 },
      { part: "bottom", from: 2, to: 0, color: 0 },
    ],
    "m2's second parent x is the lane m1 left for it",
  );
  assert.deepEqual(
    rows[3]!.lines.filter((l) => l.part === "top"),
    [
      { part: "top", from: 1, to: 1, color: 1 },
      { part: "top", from: 2, to: 1, color: 2 },
    ],
    "both lanes waiting for y end in it",
  );
  assert.equal(rows[4]!.width, 2, "the lane y freed is gone");
  joined(rows);
});

test("a page read after the first goes on from it: the rows above stay, and lines cross the boundary", () => {
  const all = graph("t2:m t1:f m:b,f b:a f:a a:r r");
  const whole = lanes(all);
  for (let k = 1; k < all.length; k++) {
    const first = lanes(all.slice(0, k));
    assert.deepEqual(first, whole.slice(0, k), `the first ${k} rows`);
    assert.ok(ends(first.at(-1)!).size > 0, `lines leave the last row of a page of ${k}`);
  }
  assert.deepEqual(
    whole.map((r) => r.col),
    [0, 1, 0, 0, 1, 0, 0],
  );
  joined(whole);
});

test("a freed column is taken again by the next tip before a new one opens", () => {
  const rows = lanes(graph("a:x b:y x c:z y z"));
  assert.deepEqual(
    rows.map((r) => [r.col, r.width]),
    [
      [0, 1],
      [1, 2],
      [0, 2],
      [0, 2],
      [1, 2],
      [0, 1],
    ],
  );
});

test("when lanes wait for the same commit, it takes the one begun first, and the rows still follow from those above", () => {
  // p frees column 0, which the later tip t3 takes, so q's lanes are t3's in column 0 and t2's (begun first) in 1.
  const all = graph("t1:p t2:q p t3:q q:r r");
  const rows = lanes(all);
  assert.deepEqual(
    rows.map((r) => [r.col, r.color]),
    [
      [0, 0],
      [1, 1],
      [0, 0],
      [0, 2],
      [1, 1],
      [1, 1],
    ],
  );
  assert.deepEqual(
    rows[4]!.lines.filter((l) => l.part === "top"),
    [
      { part: "top", from: 0, to: 1, color: 2 },
      { part: "top", from: 1, to: 1, color: 1 },
    ],
    "t3's lane ends in q, which goes on in t2's",
  );
  for (let k = 1; k < all.length; k++) assert.deepEqual(lanes(all.slice(0, k)), rows.slice(0, k), `the first ${k} rows`);
  joined(rows);
});

test("text from the repository shows its reordering and control characters as codes, nothing else", () => {
  const rlo = String.fromCodePoint(0x202e);
  const isolate = String.fromCodePoint(0x2066);
  const zwj = String.fromCodePoint(0x200d);
  const vs16 = String.fromCodePoint(0xfe0f);
  assert.equal(plain(`fix${rlo}cod.exe${isolate}`), "fix⟨U+202E⟩cod.exe⟨U+2066⟩");
  assert.equal(plain(`a\x07b\x1bc\x7f`), "a⟨U+0007⟩b⟨U+001B⟩c⟨U+007F⟩");
  assert.equal(plain(`line\nbreak\tname.txt`), "line⟨U+000A⟩break⟨U+0009⟩name.txt", "a name shows its line break and tab");
  assert.equal(plainBody(`line\nnext\tcol${String.fromCodePoint(0x2028)}\r`), "line\nnext\tcol⟨U+2028⟩⟨U+000D⟩", "a message's body keeps them");
  const emoji = `♻${vs16} 👩${zwj}💻 한글`;
  assert.equal(plain(emoji), emoji);
  assert.equal(plainBody(emoji), emoji);
  assert.equal(short("0123456789abcdef"), "0123456");
});
