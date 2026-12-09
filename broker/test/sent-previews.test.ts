import assert from "node:assert/strict";
import { test } from "node:test";
import type { DisplayItem } from "../src/protocol.ts";
import { bindSent, rememberSent, sentPreview, takeSent } from "../../web/src/sentPreviews.ts";

const images = (n: number, tag: string) => Array.from({ length: n }, (_, i) => ({ url: `blob:test/${tag}${i}`, blob: new Blob(["x"]), name: `${tag}${i}.jpg` }));
const message = (id: string, text: string, n: number): DisplayItem => ({ kind: "user", id, text, attachments: Array.from({ length: n }, () => ({ kind: "image" as const, mediaType: "image/jpeg", size: 1 })) });

test("the newest message sent keeps all its images to be taken back, however many; an older one gives way past the few kept", () => {
  rememberSent("s", "many", images(30, "a"));
  bindSent("s", message("m1", "many", 30));
  assert.equal(sentPreview("m1", 29), "blob:test/a29");
  rememberSent("s", "next", images(2, "b"));
  bindSent("s", message("m2", "next", 2));
  assert.equal(sentPreview("m1", 0), undefined, "the older message gives way");
  assert.equal(sentPreview("m2", 1), "blob:test/b1");
  assert.equal(takeSent("m2").length, 2);
});
