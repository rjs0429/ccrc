import assert from "node:assert/strict";
import { test } from "node:test";
import { missedNotes, phoneNoteLine, phoneNotes } from "../src/phone-notes.ts";

const report = {
  t: "diag",
  what: "list_bottom",
  why: "snapshot",
  gap: 22062.4,
  height: [28330, 6283],
  items: [199, 40],
  view: 656,
  flags: "stick finger",
  trail: [
    ["join", 900, 1],
    ["end", 40, 7],
    ["snap", 12, 1],
  ],
};

test("a page's report that its conversation went to its bottom is one line of words and numbers", () => {
  assert.equal(
    phoneNoteLine(report),
    "ccrc: the phone's conversation went to its bottom by itself (snapshot): from 22062px above it, height 28330->6283px, items 199->40, view 656px, stick finger; before: join 900ms, end x7 40ms, snap 12ms",
  );
  assert.match(phoneNoteLine({ ...report, flags: "", trail: [] })!, /view 656px; before: nothing$/);
});

test("a report carrying anything but short words and numbers is dropped, or loses that part", () => {
  assert.equal(phoneNoteLine({ ...report, what: "other" }), undefined);
  assert.equal(phoneNoteLine({ ...report, why: "a long sentence from the page" }), undefined);
  assert.equal(phoneNoteLine({ ...report, why: "/home/user/x" }), undefined);
  assert.equal(phoneNoteLine({ ...report, gap: "22062" }), undefined);
  assert.equal(phoneNoteLine({ ...report, height: [1] }), undefined);
  assert.equal(phoneNoteLine({ ...report, items: [1, Infinity] }), undefined);
  const line = phoneNoteLine({ ...report, flags: "x; rm -rf", trail: [["ok", 1, 1], ["Not ok", 2, 1], ["ok", "2", 1], "x"] })!;
  assert.match(line, /view 656px; before: ok 1ms$/);
});

test("the log takes a page's report at most once in a while", () => {
  const lines: string[] = [];
  const note = phoneNotes((l) => lines.push(l), 10_000);
  assert.equal(note(report, 1000), true);
  assert.equal(note(report, 5000), false);
  assert.equal(note({ what: "list_bottom" }, 20_000), false);
  assert.equal(note(null, 20_000), false);
  assert.equal(note(report, 20_000), true);
  assert.equal(lines.length, 2);
});

const moved = {
  t: "diag",
  what: "list_moved",
  why: "keep",
  moved: 6011.4,
  top: [0, 6011],
  height: [9649, 9649],
  items: [80, 80],
  view: 584,
  flags: "",
  trail: [
    ["rise", 482, 1],
    ["history", 140, 1],
    ["join", 74, 1],
    ["keep", 74, 1, 6011],
    ["snap", 3, 2, 40],
  ],
};

test("a page's report that its conversation moved by itself says how far, which way, and what came before with its numbers", () => {
  assert.equal(
    phoneNoteLine(moved),
    "ccrc: the phone's conversation moved by itself (keep): 6011px toward its end, top 0->6011px, height 9649->9649px, items 80->80, view 584px; before: rise 482ms, history 140ms, join 74ms, keep 74ms (6011), snap x2 3ms (40)",
  );
  assert.match(phoneNoteLine({ ...moved, moved: -3054, flags: "pinned stick" })!, /: 3054px toward its start, .*view 584px, pinned stick; before:/);
  assert.equal(phoneNoteLine({ ...moved, top: [1] }), undefined);
  assert.equal(phoneNoteLine({ ...moved, moved: "6011" }), undefined);
  assert.match(phoneNoteLine({ ...moved, trail: [["keep", 1, 1, "6011"], ["ok", 2, 1, 5, 6], ["ok", 3, 1, 7]] })!, /before: ok 3ms \(7\)$/);
});

test("a move report says the page's scroll and visible area and how often the list went back, when the page tells them", () => {
  const back = { ...moved, why: "browser", moved: -2563, page: [1, 0, 844], back: 1, kept: true, flags: "pinned stick" };
  assert.equal(
    phoneNoteLine(back),
    "ccrc: the phone's conversation moved by itself (browser): 2563px toward its start, top 0->6011px, height 9649->9649px, items 80->80, view 584px, page 1px, visible 0+844px, put back 1 time, then in place, pinned stick; before: rise 482ms, history 140ms, join 74ms, keep 74ms (6011), snap x2 3ms (40)",
  );
  assert.match(phoneNoteLine({ ...back, back: 3, kept: false })!, /visible 0\+844px, put back 3 times, then away, pinned stick;/);
  assert.match(phoneNoteLine({ ...back, back: 2, kept: undefined })!, /put back 2 times, pinned stick;/);
  assert.match(phoneNoteLine({ ...back, back: 0 })!, /visible 0\+844px, not put back, then in place, pinned stick;/);
  assert.match(phoneNoteLine({ ...back, page: [1, "0", 844], back: "1" })!, /view 584px, pinned stick;/);
  assert.match(phoneNoteLine({ ...back, page: [1, 0] })!, /view 584px, put back 1 time, then in place, pinned stick;/);
});

test("a page's report that the field typed into went out of view with the keyboard up says where, or is dropped", () => {
  const hidden = { t: "diag", what: "field_hidden", why: "textarea", off: 146.2, page: [1, 247, 451], view: 212, flags: "keyboard", trail: [["focus", 2400, 1], ["touch", 900, 1]] };
  assert.equal(
    phoneNoteLine(hidden),
    "ccrc: the phone's field went out of view with the keyboard up (textarea): 146px below the visible area, page 1px, visible 247+451px, view 212px, keyboard; before: focus 2400ms, touch 900ms",
  );
  assert.match(phoneNoteLine({ ...hidden, off: -30 })!, /: 30px above the visible area,/);
  assert.equal(phoneNoteLine({ ...hidden, page: undefined }), undefined);
  assert.equal(phoneNoteLine({ ...hidden, off: "146" }), undefined);
  assert.equal(phoneNoteLine({ ...hidden, why: "Text area" }), undefined);
});

test("each kind of report is taken once in a while on its own: kinds a moment apart all go to the log, one kind again does not", () => {
  const lines: string[] = [];
  const note = phoneNotes((l) => lines.push(l), 10_000);
  const hidden = { t: "diag", what: "field_hidden", why: "textarea", off: 146, page: [1, 247, 451], view: 212 };
  assert.equal(note(report, 1000), true);
  assert.equal(note(moved, 2000), true);
  assert.equal(note(hidden, 3000), true);
  assert.equal(note(moved, 4000), false);
  assert.equal(note(hidden, 12_999), false);
  assert.equal(note(report, 11_000), true);
  assert.equal(note(moved, 12_000), true);
  assert.equal(note(hidden, 13_000), true);
  assert.deepEqual(
    lines.map((l) => l.match(/^ccrc: the phone's (conversation went to its bottom|conversation moved|field went out of view)/)?.[1]),
    ["conversation went to its bottom", "conversation moved", "field went out of view", "conversation went to its bottom", "conversation moved", "field went out of view"],
  );
});

const nav = {
  t: "diag",
  what: "nav",
  why: "back",
  how: "address",
  length: 3,
  entries: [2, 0],
  hidden: 1,
  lead: "a",
  age: 9013.2,
  ago: 8200,
  waited: 640,
  flags: "cached home mended",
  trail: [
    ["nav-mend", 4000, 1],
    ["nav-back", 20, 1],
  ],
};

test("a page's report of the history around a notification tap says how the tap came and what lies before the page", () => {
  assert.equal(
    phoneNoteLine(nav),
    "ccrc: the phone's history around a notification tap (back, address): history 3, listed 2 at 0, unlisted 1, before the page a, page 9013ms old, 8200ms after the tap, worker waited 640ms, cached home mended; before: nav-mend 4000ms, nav-back 20ms",
  );
  assert.match(phoneNoteLine({ ...nav, why: "open", ago: undefined, waited: undefined, lead: "", flags: "", trail: [] })!, /\(open, address\): .*, before the page nothing, page 9013ms old; before: nothing$/);
  assert.equal(phoneNoteLine({ ...nav, why: "away" }), undefined);
  assert.equal(phoneNoteLine({ ...nav, how: "/home/user/x" }), undefined);
  assert.equal(phoneNoteLine({ ...nav, lead: "abz" }), undefined);
  assert.equal(phoneNoteLine({ ...nav, entries: [2] }), undefined);
  assert.equal(phoneNoteLine({ ...nav, ago: "8200" }), undefined);
});

test("each moment of the history around a tap has a limit of its own, apart from the screen's reports", () => {
  const lines: string[] = [];
  const note = phoneNotes((l) => lines.push(l), 10_000);
  assert.equal(note(report, 1000), true);
  assert.equal(note({ ...nav, why: "open" }, 2000), true);
  assert.equal(note(nav, 3000), true);
  assert.equal(note({ ...nav, why: "open" }, 4000), false);
  assert.equal(note({ ...nav, why: "away" }, 4000), false);
  assert.equal(note(report, 5000), false);
  assert.equal(note({ ...nav, why: "open" }, 12_500), true);
  assert.equal(lines.length, 4);
});

test("a phone's request for a part the conversation no longer has is logged with the session's first characters only, once in a while", () => {
  const lines: string[] = [];
  const missed = missedNotes((l) => lines.push(l), 10_000);
  assert.equal(missed("5a10aaaa-0000-4000-8000-000000000001", 167, 1000), true);
  assert.equal(missed("5a10aaaa-0000-4000-8000-000000000001", 167, 5000), false);
  assert.equal(missed("5a10aaaa-0000-4000-8000-000000000002", 12, 12_000), true);
  assert.deepEqual(lines, [
    "ccrc: a phone asked for a part the conversation no longer has (history_changed): session 5a10aaaa, 167 items",
    "ccrc: a phone asked for a part the conversation no longer has (history_changed): session 5a10aaaa, 12 items",
  ]);
});
