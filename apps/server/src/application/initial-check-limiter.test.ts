import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createInitialCheckLimiter } from "./initial-check-limiter.ts";

function fakeTime() {
  let t = 0;
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms;
    },
    sleeps,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

const rateLimit = () => Object.assign(new Error("429"), { code: "RATE_LIMIT" });

describe("createInitialCheckLimiter", () => {
  it("does not wait on the first query and spaces the next ones by the minimum interval", async () => {
    const time = fakeTime();
    const limiter = createInitialCheckLimiter({ minIntervalMs: 500, now: time.now, sleep: time.sleep });
    await limiter.wait();
    await limiter.wait();
    await limiter.wait();
    assert.deepEqual(time.sleeps, [500, 500]);
  });

  it("does not wait when enough time already passed", async () => {
    const time = fakeTime();
    const limiter = createInitialCheckLimiter({ minIntervalMs: 500, now: time.now, sleep: time.sleep });
    await limiter.wait();
    time.advance(700);
    await limiter.wait();
    assert.deepEqual(time.sleeps, []);
  });

  it("pauses exponentially (5s, 10s, ... capped at 60s) after RATE_LIMIT and resets after success", async () => {
    const time = fakeTime();
    const limiter = createInitialCheckLimiter({ minIntervalMs: 0, now: time.now, sleep: time.sleep });
    const failing = limiter.wrap(async () => {
      throw rateLimit();
    });
    const pauses: number[] = [];
    for (let i = 0; i < 6; i++) {
      await assert.rejects(failing(), { code: "RATE_LIMIT" });
      const before = time.sleeps.length;
      await limiter.wait();
      pauses.push(time.sleeps[before] ?? 0);
    }
    assert.deepEqual(pauses, [5000, 10000, 20000, 40000, 60000, 60000]);

    await limiter.wrap(async () => "ok")();
    await assert.rejects(failing(), { code: "RATE_LIMIT" });
    const before = time.sleeps.length;
    await limiter.wait();
    assert.equal(time.sleeps[before], 5000);
  });

  it("ignores other errors and rethrows the original", async () => {
    const time = fakeTime();
    const limiter = createInitialCheckLimiter({ minIntervalMs: 0, now: time.now, sleep: time.sleep });
    await assert.rejects(
      limiter.wrap(async () => {
        throw Object.assign(new Error("x"), { code: "SOURCE_UNAVAILABLE" });
      })(),
      { code: "SOURCE_UNAVAILABLE" },
    );
    await limiter.wait();
    assert.deepEqual(time.sleeps, []);
  });
});
