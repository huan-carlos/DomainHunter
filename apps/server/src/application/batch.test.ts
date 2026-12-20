import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { registerBatch, MAX_BATCH_SIZE } from "./batch.ts";
import type { RegisterResult } from "./registration.ts";

function fakeRegister(existing: Set<string> = new Set()) {
  const calls: { domain: string; active: number }[] = [];
  let active = 0;
  let maxActive = 0;
  const register = async (domain: string): Promise<RegisterResult> => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    calls.push({ domain, active });
    await new Promise((r) => setTimeout(r, 1));
    active -= 1;
    const watch = { id: `id-${domain}`, domain } as never;
    if (existing.has(domain)) return { kind: "already_watching", watch };
    return { kind: "created", watch, events: [], jobId: "j", reactivated: false, diagnostic: { succeeded: true, sources: {} as never } };
  };
  return { register, calls, maxActive: () => maxActive };
}

describe("registerBatch", () => {
  it("reports created, duplicate and invalid without aborting", async () => {
    const f = fakeRegister(new Set(["dup.com.br"]));
    const out = await registerBatch(
      [{ domain: "A.com.br" }, { domain: "dup.com.br" }, { domain: "nope.com" }, { domain: "a.com.br" }],
      { register: f.register },
    );
    assert.deepEqual(out.map((r) => r.status), ["created", "duplicate", "invalid", "duplicate"]);
    assert.equal(out[0]?.domain, "a.com.br");
    assert.equal(out[0]?.id, "id-a.com.br");
    assert.equal(out[1]?.id, "id-dup.com.br");
    assert.equal(out[2]?.domain, "nope.com");
    assert.ok(out[2]?.error);
  });

  it("limits concurrency (sequential by default)", async () => {
    const f = fakeRegister();
    await registerBatch(
      Array.from({ length: 6 }, (_, i) => ({ domain: `d${i}.com.br` })),
      { register: f.register },
    );
    assert.equal(f.maxActive(), 1);
    const g = fakeRegister();
    await registerBatch(
      Array.from({ length: 6 }, (_, i) => ({ domain: `d${i}.com.br` })),
      { register: g.register, concurrency: 3 },
    );
    assert.ok(g.maxActive() <= 3);
  });

  it("keeps line numbers and surfaces unexpected errors as invalid", async () => {
    const out = await registerBatch([{ domain: "x.com.br", line: 7 }], {
      register: async () => {
        throw new Error("boom");
      },
    });
    assert.equal(out[0]?.line, 7);
    assert.equal(out[0]?.status, "invalid");
    assert.equal(out[0]?.error, "erro interno ao cadastrar o domínio"); // raw messages never reach the client
    assert.equal(MAX_BATCH_SIZE, 200);
  });
});
