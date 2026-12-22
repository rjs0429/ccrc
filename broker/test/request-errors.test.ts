import assert from "node:assert/strict";
import { test } from "node:test";
import { errorText } from "../../web/src/labels.ts";

// The page's modules listen on both as they load.
Object.assign(globalThis, { document: { addEventListener() {} }, window: { addEventListener() {} } });
const page = (file: string): Promise<unknown> => import(new URL(`../../web/src/${file}`, import.meta.url).href);
const { ApiError } = (await page("api.ts")) as { ApiError: new (status: number, body: Record<string, unknown>) => Error };
const { confirmFailure, passkeyError } = (await page("passkey.ts")) as Record<"confirmFailure" | "passkeyError", (e: unknown) => string>;

test("a device the broker does not let in reads as such, whichever request it made", () => {
  const refused = new ApiError(403, {});
  const text = "이 기기는 노트북에 접속할 수 없습니다";
  assert.equal(errorText(refused.message), text);
  assert.equal(confirmFailure(refused), text);
  assert.equal(passkeyError(refused), text);
  assert.equal(new ApiError(403, { error: "step_up_required" }).message, "step_up_required");
  assert.equal(new ApiError(502, {}).message, "HTTP 502");
});
