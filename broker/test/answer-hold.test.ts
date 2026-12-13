import assert from "node:assert/strict";
import { test } from "node:test";
import { AnswerHold, HOLD_MS } from "../../web/src/components/answerHold.ts";

// Cards by id at a top and a bottom, 200 px lower unless given.
const at = (...cards: [string, number, number?][]) => new Map(cards.map(([id, top, bottom]) => [id, [top, bottom ?? top + 200] as const]));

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

test("a card whose bottom moves holds them, though its top stays", () => {
  const h = new AnswerHold();
  h.see(at(["q1", 300, 600]), 0);
  assert.equal(h.see(at(["q1", 300, 600]), 2000), false);
  assert.equal(h.see(at(["q1", 300, 680]), 3000), true, "what it shows above its buttons grew");
  assert.equal(h.held(3000 + HOLD_MS - 1), true);
  assert.equal(h.see(at(["q1", 300, 640]), 5000), true, "and shrank");
});

test("a slow drift adds up to a move", () => {
  const h = new AnswerHold();
  h.see(at(["q1", 600]), 0);
  let top = 600;
  const holds: boolean[] = [];
  for (let i = 1; i <= 60; i++) {
    top += 0.9;
    holds.push(h.see(at(["q1", top]), 2000 + i * 16));
  }
  assert.deepEqual(holds.slice(0, 4), [false, true, false, true], "each pixel and more since it was last counted holds");
  assert.equal(holds.filter(Boolean).length, 30);
  assert.equal(h.held(2000 + 60 * 16), true);
});

test("the user's own scroll leaves the cards where it took them, and a drift counts from there", () => {
  const h = new AnswerHold();
  h.see(at(["q1", 600]), 0);
  assert.equal(h.see(at(["q1", 300]), 2000, true), false);
  assert.equal(h.see(at(["q1", 300.6]), 3000), false);
  assert.equal(h.see(at(["q1", 301.2]), 3016), true);
  assert.equal(h.see(at(["q1", 301.5]), 5000, true), false, "a pixel's part during the user's scroll");
  assert.equal(h.see(at(["q1", 302]), 6000), false, "counts from where the user's scroll left it");
});

test("the card the user edits may change its bottom with no hold while its top stands; any other move still holds", () => {
  const h = new AnswerHold();
  h.see(at(["q1", 300, 600], ["q2", 700, 900]), 0);
  assert.equal(h.see(at(["q1", 300, 578], ["q2", 700, 900]), 2000, false, "q1"), false, "an error line under a field went");
  assert.equal(h.see(at(["q1", 300, 578], ["q2", 700, 900]), 2100), false, "counts from where the edit left it");
  assert.equal(h.see(at(["q1", 300, 640], ["q2", 700, 900]), 2200), true, "the same card grew with no edit");
  assert.equal(h.see(at(["q1", 340, 680], ["q2", 700, 900]), 5000, false, "q1"), true, "its top moved");
  assert.equal(h.see(at(["q1", 340, 700], ["q2", 700, 960]), 8000, false, "q1"), true, "another card moved");
  assert.equal(h.see(at(["q1", 340, 700], ["q2", 700, 960], ["q3", 980]), 11_000, false, "q1"), true, "a card came");
  assert.equal(h.see(at(["q1", 340.6, 720], ["q2", 700, 960], ["q3", 980]), 14_000, false, "q1"), false, "a pixel's part of its top");
  assert.equal(h.see(at(["q1", 341.2, 720], ["q2", 700, 960], ["q3", 980]), 14_016), true, "its top's drift counts from where it was counted");
});
