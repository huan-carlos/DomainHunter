import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseNoticeDays } from "./notice-days.ts";

describe("parseNoticeDays", () => {
  it("parses, trims and sorts descending", () => {
    assert.deepEqual(parseNoticeDays(" 2, 90 7 30"), { ok: true, value: [90, 30, 7, 2] });
  });
  it("rejects invalid input", () => {
    for (const bad of ["", "0", "-3", "1.5", "abc", "7,7", "366", "1,2,3,4,5,6,7,8,9,10,11"]) {
      assert.equal(parseNoticeDays(bad).ok, false, bad);
    }
  });
});
