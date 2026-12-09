import assert from "node:assert/strict";
import { test } from "node:test";
import { LEVELS, LOWEST, MAX_ATTACHMENTS, MAX_MESSAGE_BYTES, MAX_SIDE, MAX_TILES, fitSize, guessBytes, keptAsIs, plan, tiles, type Sizer } from "../../web/src/components/composer/attachPlan.ts";
import { MAX_ATTACHMENTS as BROKER_MAX_ATTACHMENTS } from "../src/hub.ts";
import { MAX_MESSAGE_BYTES as BROKER_MAX_MESSAGE_BYTES } from "../src/uploads.ts";

const MB = 1024 * 1024;

// The size at a long side l of an image in the proportion of w×h, as fitSize rounds it.
const at = (w: number, h: number, l: number) => (w >= h ? { w: l, h: Math.max(1, Math.round((h * l) / w)) } : { w: Math.max(1, Math.round((w * l) / h)), h: l });

test("the phone caps a message as the broker does", () => {
  assert.equal(MAX_ATTACHMENTS, 50);
  assert.equal(MAX_ATTACHMENTS, BROKER_MAX_ATTACHMENTS);
  assert.equal(MAX_MESSAGE_BYTES, 10 * MB);
  assert.equal(MAX_MESSAGE_BYTES, BROKER_MAX_MESSAGE_BYTES);
});

test("an image counts as many tokens as the 28px tiles that cover it", () => {
  assert.equal(tiles({ w: 28, h: 28 }), 1);
  assert.equal(tiles({ w: 29, h: 28 }), 2);
  assert.equal(tiles({ w: 1179, h: 2556 }), 43 * 92);
  assert.equal(tiles({ w: 1568, h: 1176 }), 56 * 42);
});

test("a 12MP photo, a phone screenshot and a long image are held by the long side, either way round", () => {
  assert.equal(MAX_SIDE, 2000);
  assert.deepEqual(fitSize({ w: 4032, h: 3024 }), { w: 2000, h: 1500 });
  assert.deepEqual(fitSize({ w: 3024, h: 4032 }), { w: 1500, h: 2000 });
  assert.deepEqual(fitSize({ w: 1179, h: 2556 }), { w: 923, h: 2000 });
  assert.deepEqual(fitSize({ w: 8000, h: 2000 }), { w: 2000, h: 500 });
  assert.deepEqual(fitSize({ w: 1000, h: 6000 }), { w: 333, h: 2000 });
  assert.ok(tiles({ w: 2000, h: 1500 }) <= MAX_TILES);
});

test("a square image is held by the tokens, at the largest size within them", () => {
  assert.deepEqual(fitSize({ w: 3000, h: 3000 }), { w: 1932, h: 1932 });
  assert.deepEqual(fitSize({ w: 2000, h: 2000 }), { w: 1932, h: 1932 });
  assert.equal(tiles({ w: 1932, h: 1932 }), 4761);
  assert.ok(tiles(at(3000, 3000, 1933)) > MAX_TILES, "a pixel more is past the tokens");
});

test("an image within both keeps its size", () => {
  assert.deepEqual(fitSize({ w: 923, h: 2000 }), { w: 923, h: 2000 });
  assert.deepEqual(fitSize({ w: 800, h: 600 }), { w: 800, h: 600 });
  assert.deepEqual(fitSize({ w: 1, h: 1 }), { w: 1, h: 1 });
});

test("each level holds the long side to its own and the tokens to the most", () => {
  assert.deepEqual(
    LEVELS.map((l) => fitSize({ w: 4032, h: 3024 }, l.side)),
    [
      { w: 2000, h: 1500 },
      { w: 1568, h: 1176 },
      { w: 1280, h: 960 },
      { w: 1024, h: 768 },
    ],
  );
  assert.deepEqual(fitSize({ w: 1179, h: 2556 }, 1568), { w: 723, h: 1568 });
  assert.deepEqual(fitSize({ w: 3000, h: 3000 }, 1568), { w: 1568, h: 1568 }, "below the top level a square is held by the long side");
  for (const [w, h] of [
    [4032, 3024],
    [3024, 4032],
    [4000, 4000],
    [9000, 1200],
    [700, 5000],
    [2600, 2600],
    [5712, 4284],
  ]) {
    for (const l of LEVELS) {
      const f = fitSize({ w, h }, l.side);
      assert.ok(Math.max(f.w, f.h) <= l.side && tiles(f) <= MAX_TILES, `${w}x${h} at ${l.side}`);
      const long = Math.max(f.w, f.h);
      if (long < Math.min(l.side, Math.max(w, h))) assert.ok(tiles(at(w, h, long + 1)) > MAX_TILES, `${w}x${h} at ${l.side} is the largest`);
      assert.ok(Math.abs(f.w / f.h - w / h) < 0.01 * (w / h) + 1 / Math.min(f.w, f.h), `${w}x${h} keeps its proportion`);
    }
  }
});

test("a small JPEG, PNG, GIF or WebP within its level goes as it is; others are made", () => {
  const small = { w: 2000, h: 1500 };
  assert.ok(keptAsIs("image/jpeg", 1.4 * MB, small, 0));
  assert.ok(keptAsIs("image/png", 1.5 * MB, { w: 1500, h: 1000 }, 1));
  assert.ok(!keptAsIs("image/png", 1.5 * MB + 1, small, 0), "past 1.5MB");
  assert.ok(!keptAsIs("image/jpeg", 1.4 * MB, small, 1), "larger than 1568");
  assert.ok(!keptAsIs("image/heic", 0.5 * MB, small, 0), "a type Claude does not read");
  assert.ok(!keptAsIs("image/png", 200 * 1024, { w: 1179, h: 2556 }, 0), "a phone screenshot is longer than the top level");
  assert.ok(!keptAsIs("image/webp", 100 * 1024, { w: 2000, h: 2000 }, 0), "past the tokens");
});

test("a guess falls with each level", () => {
  const g = LEVELS.map((_, l) => guessBytes({ w: 4032, h: 3024 }, l));
  for (let l = 1; l < g.length; l++) assert.ok(g[l] < g[l - 1], `level ${l}`);
  const small = LEVELS.map((_, l) => guessBytes({ w: 800, h: 600 }, l));
  for (let l = 1; l < small.length; l++) assert.ok(small[l] <= small[l - 1], `a small image at level ${l}`);
});

// A file of fixed bytes, an image of bytes per level, or one guessed.
const fixed = (bytes: number): Sizer => () => ({ bytes });
const image = (...bytes: number[]): Sizer => (l) => ({ bytes: bytes[Math.min(l, bytes.length - 1)] });
const guessed = (...bytes: number[]): Sizer => (l) => ({ bytes: bytes[Math.min(l, bytes.length - 1)], guess: true });

test("the images stay at the top level when everything fits, and go down together to the first level that holds them", () => {
  assert.deepEqual(plan([image(MB), image(MB)]), { level: 0, keep: 2 });
  assert.deepEqual(plan(Array.from({ length: 30 }, () => image(0.4 * MB, 0.3 * MB, 0.15 * MB, 0.08 * MB))), { level: 1, keep: 30 });
  assert.deepEqual(plan(Array.from({ length: 40 }, () => image(0.4 * MB, 0.3 * MB, 0.15 * MB, 0.08 * MB))), { level: 2, keep: 40 });
  assert.deepEqual(plan([fixed(9 * MB), image(2 * MB, 1.5 * MB, 0.9 * MB)]), { level: 2, keep: 2 }, "documents take their bytes first");
  assert.deepEqual(plan([image(10 * MB)]), { level: 0, keep: 1 }, "exactly the most fits");
});

test("a level is never above the one the message is at", () => {
  assert.deepEqual(plan([image(MB, 0.5 * MB)], 1), { level: 1, keep: 1 });
  assert.deepEqual(plan([image(MB)], LOWEST), { level: LOWEST, keep: 1 });
});

test("guesses count with a margin, what is known as it is", () => {
  assert.deepEqual(plan([fixed(9.5 * MB), image(0.5 * MB, 0.1 * MB)]), { level: 0, keep: 2 });
  assert.deepEqual(plan([fixed(9.5 * MB), guessed(0.5 * MB, 0.1 * MB)]), { level: 1, keep: 2 });
  assert.deepEqual(plan([fixed(9 * MB), guessed(0.9 * MB)]), { level: 0, keep: 2 });
});

test("past the lowest level as many files as fit in order go in", () => {
  const heavy = image(3 * MB, 2 * MB, 1.5 * MB, 1.2 * MB);
  assert.deepEqual(plan(Array.from({ length: 12 }, () => heavy)), { level: LOWEST, keep: 8 });
  assert.deepEqual(plan([fixed(9.5 * MB), heavy, image(0.1 * MB)]), { level: LOWEST, keep: 1 }, "the first that does not fit ends the message");
  assert.deepEqual(plan([fixed(11 * MB)]), { level: LOWEST, keep: 0 });
});
