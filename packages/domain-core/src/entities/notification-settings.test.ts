import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { normalizeNoticeDays } from "./notification-settings.ts";

describe("normalizeNoticeDays", () => {
  it("sorts descending", () => {
    assert.deepEqual(normalizeNoticeDays([2, 90, 7, 30]), { ok: true, value: [90, 30, 7, 2] });
  });
  it("treats a single integer as a one-item list", () => {
    assert.deepEqual(normalizeNoticeDays(45), { ok: true, value: [45] });
  });
  it("rejects empty, duplicates, non-positive, non-integer, non-number", () => {
    for (const bad of [[], [7, 7], [0], [-1], [1.5], ["7"], null, undefined, [366]]) {
      assert.equal(normalizeNoticeDays(bad).ok, false, JSON.stringify(bad));
    }
  });
  it("accepts exactly 10 items and rejects 11", () => {
    const ten = Array.from({ length: 10 }, (_, i) => i + 1);
    assert.equal(normalizeNoticeDays(ten).ok, true);
    assert.equal(normalizeNoticeDays([...ten, 11]).ok, false);
  });
});
