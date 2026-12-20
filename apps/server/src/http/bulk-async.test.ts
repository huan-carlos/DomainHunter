import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  createInMemoryDatabase,
  migrate,
  SqliteDomainEventRepository,
  SqliteDomainWatchRepository,
  SqliteScheduledJobRepository,
  SqliteTagRepository,
} from "@domainhunter/domain-core";
import { createDomainApp, type DomainAppDeps } from "./app.ts";
import { providers } from "./test-providers.ts";

function setup() {
  const db = createInMemoryDatabase();
  migrate(db);
  let calls = 0;
  const base = providers();
  const counting = {
    whois: { query: (d: string) => (calls++, base.whois.query(d)) },
    rdap: { query: (d: string) => (calls++, base.rdap.query(d)) },
    isavail: { check: (d: string) => (calls++, base.isavail.check(d)) },
  };
  const deps: DomainAppDeps = {
    watches: new SqliteDomainWatchRepository(db),
    events: new SqliteDomainEventRepository(db),
    jobs: new SqliteScheduledJobRepository(db),
    tags: new SqliteTagRepository(db),
    providers: counting,
    clock: () => "2026-08-11T12:00:00.000Z",
  };
  return { db, deps, calls: () => calls };
}

async function withApp<T>(deps: DomainAppDeps, fn: (base: string) => Promise<T>): Promise<T> {
  const server = createServer(createDomainApp(deps).handle);
  server.listen(0);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    return await fn(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("batch and import queue the initial checks (B3)", () => {
  it("imports 200 domains right away, creating 200 INITIAL jobs and querying nothing", async () => {
    const { db, deps, calls } = setup();
    const csv = "domain\r\n" + Array.from({ length: 200 }, (_, i) => `lote${i}.com.br`).join("\r\n") + "\r\n";
    await withApp(deps, async (base) => {
      const started = Date.now();
      const res = await fetch(`${base}/domains/import`, { method: "POST", headers: { "content-type": "text/csv" }, body: csv });
      const elapsed = Date.now() - started;
      console.log(`import of 200 domains answered in ${elapsed} ms`);
      assert.equal(res.status, 200);
      const { results } = (await res.json()) as { results: { status: string }[] };
      assert.equal(results.length, 200);
      assert.ok(results.every((r) => r.status === "created"));
      assert.ok(elapsed < 5000, `took ${elapsed} ms`);
    });
    assert.equal(calls(), 0, "no provider query inside the request");
    const row = db.prepare("SELECT COUNT(*) AS n FROM scheduled_jobs WHERE kind = 'INITIAL' AND status = 'PENDING'").get() as { n: number };
    assert.equal(row.n, 200);
  });

  it("batch also only enqueues", async () => {
    const { db, deps, calls } = setup();
    await withApp(deps, async (base) => {
      const res = await fetch(`${base}/domains/batch`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ domains: ["a.com.br", "b.com.br"] }),
      });
      assert.deepEqual(((await res.json()) as { results: { status: string }[] }).results.map((r) => r.status), ["created", "created"]);
    });
    assert.equal(calls(), 0);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM scheduled_jobs").get() as { n: number }).n, 2);
    assert.equal(deps.watches.findByDomain("a.com.br")?.status, "UNKNOWN");
  });
});
