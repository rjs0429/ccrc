import assert from "node:assert/strict";
import { test } from "node:test";
import { AnswerHold, HOLD_MS } from "../../web/src/components/answerHold.ts";

const at = (...cards: [string, number][]) => new Map(cards);

test("a card that comes holds the answers of all cards for a while", () => {
  const h = new AnswerHold();
  assert.equal(h.see(at(), 0), false);
  assert.equal(h.held(0), false);
  assert.equal(h.see(at(["q1", 600]), 1000), true);
  assert.equal(h.held(1000), true);
  assert.equal(h.held(1000 + HOLD_MS - 1), true);
  assert.equal(h.held(1000 + HOLD_MS), false);
});

test("a second request coming, or one going, holds them again", () => {
  const h = new AnswerHold();
  h.see(at(["q1", 600]), 0);
  assert.equal(h.see(at(["q1", 600]), 2000), false, "nothing changed");
  assert.equal(h.held(2000), false);
  assert.equal(h.see(at(["q1", 300], ["q2", 600]), 4000), true);
  assert.equal(h.held(4000 + HOLD_MS - 1), true);
  assert.equal(h.see(at(["q2", 600]), 6000), true, "q1 answered: q2 stays where it was");
  assert.equal(h.held(6000 + 1), true);
  assert.equal(h.see(at(["q3", 600]), 8000), true, "one went and another came at once");
});

test("a card that moves holds them, unless the user's own scroll moved it", () => {
  const h = new AnswerHold();
  h.see(at(["q1", 600]), 0);
  assert.equal(h.see(at(["q1", 600.4]), 1000), false, "less than a pixel is no move");
  assert.equal(h.see(at(["q1", 500]), 2000, true), false, "the user's scroll");
  assert.equal(h.held(2000), false);
  assert.equal(h.see(at(["q1", 300]), 3000), true, "moved by something else");
  assert.equal(h.see(at(["q1", 200]), 3000 + HOLD_MS - 100), true);
  assert.equal(h.held(3000 + HOLD_MS), true, "a move during the hold extends it");
  assert.equal(h.see(at(["q1", 200], ["q2", 600]), 9000, true), true, "a card that comes holds even during the user's scroll");
});

test("the page showing again holds the answers, only when cards wait", () => {
  const h = new AnswerHold();
  h.see(at(), 0);
  assert.equal(h.again(1000), false, "no card");
  assert.equal(h.held(1000), false);
  h.see(at(["q1", 600]), 2000);
  h.see(at(["q1", 300], ["q2", 600]), 4000);
  assert.equal(h.held(6000), false, "q2 came while the page was hidden and its hold ran out unseen");
  assert.equal(h.again(6000), true);
  assert.equal(h.held(6000 + HOLD_MS - 1), true);
  assert.equal(h.held(6000 + HOLD_MS), false);
  h.see(at(["q2", 600]), 8000);
  assert.equal(h.again(8000 + HOLD_MS - 100), true, "during a hold");
  assert.equal(h.held(8000 + 2 * HOLD_MS - 101), true, "it extends the hold");
  h.see(at(), 10_000);
  assert.equal(h.again(12_000), false, "the last card went");
  assert.equal(h.held(12_000), false);
});
