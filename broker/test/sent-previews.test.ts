import assert from "node:assert/strict";
import { test } from "node:test";
import type { DisplayItem } from "../src/protocol.ts";
import { bindSent, onBound, rememberSent, sentImages, takeSent } from "../../web/src/sentPreviews.ts";

const images = (n: number, tag: string) => Array.from({ length: n }, (_, i) => ({ url: `blob:test/${tag}${i}`, blob: new Blob(["x"]), name: `${tag}${i}.jpg` }));
const message = (id: string, text: string, n: number): DisplayItem => ({ kind: "user", id, text, attachments: Array.from({ length: n }, () => ({ kind: "image" as const, mediaType: "image/jpeg", size: 1 })) });

test("the newest message sent keeps all its images to be taken back, however many; an older one gives way past the few kept", () => {
  rememberSent("s", "many", images(30, "a"));
  bindSent("s", message("m1", "many", 30));
  assert.equal(sentImages("m1")?.[29]?.url, "blob:test/a29");
  rememberSent("s", "next", images(2, "b"));
  bindSent("s", message("m2", "next", 2));
  assert.equal(sentImages("m1"), undefined, "the older message gives way");
  assert.equal(sentImages("m2")?.[1]?.url, "blob:test/b1");
  assert.equal(takeSent("m2").length, 2);
});

test("a message shown before its send is confirmed gets its images once it is, and what shows it is told", () => {
  let told = 0;
  const stop = onBound(() => told++);
  const shown = message("m3", "early", 2);
  bindSent("t", shown);
  assert.equal(sentImages("m3"), undefined);
  rememberSent("t", "early", images(2, "c"));
  bindSent("t", shown);
  assert.equal(sentImages("m3")?.[1]?.url, "blob:test/c1");
  assert.equal(told, 1);
  bindSent("t", shown);
  assert.equal(told, 1, "once");
  stop();
  takeSent("m3");
});
