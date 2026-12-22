import assert from "node:assert/strict";
import { test } from "node:test";
import { CardInputs, GONE_MS, NO_CHOICE, answerOf, pickOption, typeAnswer, typedCounts } from "../../web/src/components/cardInput.ts";

test("a question that takes one answer sends the option or the typed text, whichever was touched last", () => {
  const a = pickOption(NO_CHOICE, "A", false);
  assert.equal(answerOf(a, false), "A");
  assert.equal(answerOf(pickOption(a, "B", false), false), "B", "another option takes its place");
  assert.equal(answerOf(pickOption(a, "A", false), false), "", "a second tap clears it");

  const typed = typeAnswer(a, " mine ", false);
  assert.deepEqual(typed.picked, []);
  assert.equal(answerOf(typed, false), "mine");
  const back = pickOption(typed, "B", false);
  assert.equal(back.text, " mine ", "the typed text stays");
  assert.equal(typedCounts(back, false), false);
  assert.equal(answerOf(back, false), "B");
  assert.equal(answerOf(typeAnswer(back, back.text, false), false), "mine", "a tap on the typed text takes it again");
  assert.equal(answerOf(pickOption(back, "B", false), false), "mine", "with no option the typed text is the answer");

  assert.equal(answerOf(typeAnswer(a, " ", false), false), "A", "blank text is no answer");
  assert.equal(answerOf(typeAnswer(typed, "", false), false), "");
});

test("a question that takes several answers sends the options and the typed text together", () => {
  const two = pickOption(pickOption(NO_CHOICE, "A", true), "B", true);
  const typed = typeAnswer(two, "mine", true);
  assert.equal(answerOf(typed, true), "A, B, mine");
  assert.equal(typedCounts(typed, true), true);
  assert.equal(answerOf(pickOption(typed, "A", true), true), "B, mine");
});

test("a card's input stays while its request waits, apart from other requests", () => {
  const inputs = new CardInputs();
  inputs.set("s1", "r1", "deny", "why");
  inputs.set("s1", "r1", "form", { name: "x" });
  assert.equal(inputs.get("s1", "r1", "deny"), "why");
  assert.equal(inputs.get("s1", "r2", "deny"), undefined);
  assert.equal(inputs.get("s2", "r1", "deny"), undefined);
  assert.equal(inputs.sweep(() => true, 0), undefined);
  assert.equal(inputs.sweep(() => undefined, 0), undefined, "nothing is dropped while it is not known");
  assert.equal(inputs.size, 1);

  inputs.set("s1", "r1", "deny", undefined);
  assert.equal(inputs.size, 1);
  inputs.set("s1", "r1", "form", undefined);
  assert.equal(inputs.size, 0, "a card with nothing of the user's is not kept");
});

test("a card's input goes with the answer, but stays when the answer did not reach the request", () => {
  const inputs = new CardInputs();
  inputs.set("s", "r", "question", 1);
  inputs.answered("s", "r");
  inputs.sweep(() => true, 0);
  assert.equal(inputs.get("s", "r", "question"), 1);
  inputs.sweep(() => false, 0);
  assert.equal(inputs.size, 0);
});

test("the input of a request that went away unanswered stays a while, for the request to come back", () => {
  const inputs = new CardInputs();
  inputs.set("s", "r", "question", 1);
  assert.equal(inputs.sweep(() => false, 1000), GONE_MS);
  assert.equal(inputs.sweep(() => false, 1000 + GONE_MS / 2), GONE_MS / 2);
  inputs.sweep(() => true, 1000 + GONE_MS / 2);
  assert.equal(inputs.sweep(() => false, 1000 + GONE_MS), GONE_MS, "the time counts anew once it came back");
  assert.equal(inputs.sweep(() => false, 1000 + 2 * GONE_MS), undefined);
  assert.equal(inputs.size, 0);
});
