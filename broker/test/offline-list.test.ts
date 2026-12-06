import assert from "node:assert/strict";
import { test } from "node:test";
import type { DisplayItem } from "../src/protocol.ts";
import {
  AUTO_LIMITS,
  COPY_ITEMS,
  COPY_SESSIONS,
  COPY_SESSIONS_MAX,
  PIN_ITEMS,
  PIN_LIMITS,
  PIN_MAX,
  autoCount,
  copied,
  copyRows,
  dropped,
  grown,
  readPins,
} from "../../web/src/offlineCopy.ts";

const user = (id: string, text = "물음"): DisplayItem => ({ kind: "user", id, text });
const reply = (id: string, text = "답"): DisplayItem => ({ kind: "assistant", id, text });
const ids = (items: DisplayItem[]) => items.map((i) => i.id);
const talk = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => ((from + i) % 2 ? reply(`i${from + i}`) : user(`i${from + i}`)));
const keys = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`);

test("the device's count keeps the newest copies of those not pinned and drops the oldest first", () => {
  const all = keys(25);
  assert.deepEqual(dropped(all, new Set(), 0), all, "0 keeps none of them");
  assert.deepEqual(dropped(all, new Set(), 1), all.slice(0, 24), "1 keeps the newest");
  assert.deepEqual(dropped(all, new Set(), 5), all.slice(0, 20));
  assert.deepEqual(dropped(all, new Set(), 20), all.slice(0, 5));
  assert.deepEqual(dropped(keys(3), new Set(), 5), [], "fewer than the count: none goes");
});

test("pinned copies stay besides the count and do not take its places", () => {
  const all = keys(8);
  const pinned = new Set(["s0", "s1", "s6"]);
  assert.deepEqual(dropped(all, pinned, 0), ["s2", "s3", "s4", "s5", "s7"], "0: only the pinned stay");
  assert.deepEqual(dropped(all, pinned, 2), ["s2", "s3", "s4"], "the two newest not pinned stay with the pinned");
  assert.deepEqual(dropped(all, pinned, 20), []);
});

test("the count as the device keeps it: 0 to 20, the default for what does not read as one", () => {
  assert.equal(autoCount(undefined), COPY_SESSIONS, "prefs from before the setting");
  assert.equal(COPY_SESSIONS, 5);
  for (const n of [0, 1, 5, 20]) assert.equal(autoCount(n), n);
  assert.equal(autoCount(-3), 0);
  assert.equal(autoCount(25), COPY_SESSIONS_MAX);
  assert.equal(autoCount(2.6), 3);
  assert.equal(autoCount("7"), COPY_SESSIONS);
  assert.equal(autoCount(Number.NaN), COPY_SESSIONS);
});

test("pins read back from the browser leave out what does not read as one, at most PIN_MAX", () => {
  assert.deepEqual(readPins(null), []);
  assert.deepEqual(readPins("{"), []);
  assert.deepEqual(readPins('{"sessionId":"a"}'), []);
  assert.deepEqual(readPins(JSON.stringify([{ sessionId: "a", title: "가", cwd: "/w/app", at: 5 }, null, { sessionId: "" }, { title: "x" }, { sessionId: "a" }, { sessionId: "b", title: 3 }])), [
    { sessionId: "a", title: "가", cwd: "/w/app", at: 5 },
    { sessionId: "b", title: "", cwd: "", at: 0 },
  ]);
  const many = Array.from({ length: PIN_MAX + 3 }, (_, i) => ({ sessionId: `p${i}`, title: "", cwd: "", at: i }));
  assert.equal(readPins(JSON.stringify(many)).length, PIN_MAX);
});

test("the list shows the pinned first, a pin not saved yet after them, then the rest newest first", () => {
  const saved = [
    { sessionId: "old", title: "옛", cwd: "/w/app", savedAt: 100, bytes: 10 },
    { sessionId: "new", title: "새", cwd: "/w/app", savedAt: 300, bytes: 30 },
    { sessionId: "pin", title: "고정", cwd: "/w/lib", savedAt: 200, bytes: 20 },
  ];
  const pins = [
    { sessionId: "unsaved", title: "아직", cwd: "/w/docs", at: 400 },
    { sessionId: "pin", title: "고정", cwd: "/w/lib", at: 50 },
  ];
  const rows = copyRows(saved, pins);
  assert.deepEqual(
    rows.map((r) => [r.sessionId, r.pinned, r.savedAt]),
    [
      ["pin", true, 200],
      ["unsaved", true, undefined],
      ["new", false, 300],
      ["old", false, 100],
    ],
  );
  assert.equal(rows[1].bytes, 0);
  assert.deepEqual(copyRows([], []), []);
});

test("copies kept before pins came read as the others: a copy needs no new field", () => {
  const before = { sessionId: "s", title: "t", cwd: "/w", savedAt: 1, items: [user("a")], cut: false };
  const [row] = copyRows([{ ...before, bytes: 9 }], []);
  assert.deepEqual(row, { sessionId: "s", title: "t", cwd: "/w", savedAt: 1, bytes: 9, pinned: false });
});

test("a pinned conversation keeps more of its end", () => {
  const many = talk(0, PIN_ITEMS + 50);
  assert.equal(copied(many, { hasMore: false }).items.length, COPY_ITEMS);
  const c = copied(many, { hasMore: false }, PIN_LIMITS);
  assert.deepEqual(ids(c.items), ids(many.slice(-PIN_ITEMS)));
  assert.equal(c.cut, true);
});

test("a copy written again goes on into what the last one held before it, within the limits", () => {
  const prev = { items: talk(0, 60), cut: true };
  const next = copied(talk(0, 100), { hasMore: true, gapBefore: "i40" });
  assert.deepEqual(ids(next.items), ids(talk(40, 100)));
  const g = grown(prev, next);
  assert.deepEqual(ids(g.items), ids(talk(20, 100)), "the auto limit: COPY_ITEMS");
  assert.equal(g.cut, true);

  const whole = { items: talk(0, 60), cut: false };
  const p = grown(whole, next, PIN_LIMITS);
  assert.deepEqual(ids(p.items), ids(talk(0, 100)), "a pinned copy takes it all");
  assert.equal(p.cut, false, "and with it the start");

  const big = { items: Array.from({ length: 30 }, (_, i) => reply(`b${i}`, "가".repeat(10_000))), cut: false };
  const tail = { items: [...big.items.slice(20)], cut: true };
  const b = grown(big, tail, AUTO_LIMITS);
  assert.ok(JSON.stringify(b.items).length <= AUTO_LIMITS.chars + 2 * b.items.length, "within the characters");
  assert.ok(b.items.length > 10 && b.items.length < 30, `${b.items.length}`);
  assert.equal(b.cut, true);
});

test("a copy goes on from the last one only where they meet", () => {
  const next = { items: talk(50, 60), cut: true };
  assert.equal(grown(undefined, next), next, "no copy before");
  assert.equal(grown({ items: talk(0, 40), cut: false }, next), next, "they do not meet: the conversation went on past the last copy");
  assert.equal(grown({ items: talk(50, 70), cut: true }, next), next, "it starts where the last one did");
  const start = { items: talk(0, 10), cut: false };
  assert.equal(grown({ items: talk(0, 5), cut: false }, start), start, "the new one holds the start");
  const rewound = { items: [...talk(0, 55), user("other")], cut: true };
  const r = grown(rewound, next);
  assert.deepEqual(ids(r.items), ids(talk(0, 60)), "what followed in the last copy is not taken");
  assert.equal(r.cut, true, "the last copy did not hold the start");
});

test("a copy goes on from the last one only where the item after the meeting one is the same too", () => {
  const next = { items: [reply("note-1"), ...talk(50, 60)], cut: true };
  const other = { items: [...talk(0, 20), reply("note-1"), user("x9")], cut: true };
  assert.equal(grown(other, next), next, "the same id on another item: not taken");
  const ending = { items: [...talk(0, 20), reply("note-1")], cut: true };
  assert.deepEqual(ids(grown(ending, next).items), ids([...talk(0, 20), reply("note-1"), ...talk(50, 60)]), "the last copy ends at the meeting item");
});

test("the part taken from the last copy stops before an item the new one holds", () => {
  const next = { items: talk(50, 60), cut: true };
  const prev = { items: [...talk(0, 10), user("i55"), ...talk(40, 55)], cut: true };
  const g = grown(prev, next);
  assert.deepEqual(ids(g.items), ids([...talk(40, 60)]));
  assert.equal(g.cut, true);
});

test("a new copy already at the item limit is written as it is", () => {
  const next = copied(talk(0, 300), { hasMore: true }, PIN_LIMITS);
  assert.equal(next.items.length, PIN_ITEMS);
  assert.equal(grown({ items: talk(0, 300), cut: true }, next, PIN_LIMITS), next);
});
