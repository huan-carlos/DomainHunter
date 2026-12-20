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

function makeDeps(): DomainAppDeps {
  const db = createInMemoryDatabase();
  migrate(db);
  return {
    watches: new SqliteDomainWatchRepository(db),
    events: new SqliteDomainEventRepository(db),
    jobs: new SqliteScheduledJobRepository(db),
    tags: new SqliteTagRepository(db),
    providers: providers(),
    clock: () => "2026-08-11T12:00:00.000Z",
  };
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

function seed(deps: DomainAppDeps) {
  deps.watches.create({ domain: "auto.com.br", userId: null, status: "AVAILABLE", priority: "CRITICAL", nextCheckAt: "2026-08-12T00:00:00.000Z" });
  deps.watches.create({ domain: "manual.com.br", userId: null, status: "REGISTERED", priority: "HIGH", priorityManual: true, nextCheckAt: "2026-08-12T00:00:00.000Z" });
}

describe("priority_manual export/import round-trip (B5)", () => {
  for (const [format, type] of [["csv", "text/csv"], ["json", "application/json"]] as const) {
    it(`keeps automatic priorities automatic and manual ones manual (${format})`, async () => {
      const source = makeDeps();
      seed(source);
      const exported = await withApp(source, async (base) => (await fetch(`${base}/domains/export?format=${format}`)).text());
      const fresh = makeDeps();
      await withApp(fresh, async (base) => {
        const res = await fetch(`${base}/domains/import`, { method: "POST", headers: { "content-type": type }, body: exported });
        assert.deepEqual(((await res.json()) as { results: { status: string }[] }).results.map((r) => r.status).sort(), ["created", "created"]);
      });
      const auto = fresh.watches.findByDomain("auto.com.br")!;
      const manual = fresh.watches.findByDomain("manual.com.br")!;
      assert.equal(auto.priorityManual, false);
      assert.equal(manual.priorityManual, true);
      assert.equal(manual.priority, "HIGH");
    });
  }

  it("treats an explicit priority as manual when the file has no priority_manual column", async () => {
    const deps = makeDeps();
    await withApp(deps, async (base) => {
      await fetch(`${base}/domains/import`, { method: "POST", headers: { "content-type": "text/csv" }, body: "domain,priority\r\nx.com.br,HIGH\r\ny.com.br,\r\n" });
    });
    assert.equal(deps.watches.findByDomain("x.com.br")!.priorityManual, true);
    assert.equal(deps.watches.findByDomain("y.com.br")!.priorityManual, false);
  });

  it("ignores the priority_manual=false priority as a pin even when informed", async () => {
    const deps = makeDeps();
    await withApp(deps, async (base) => {
      await fetch(`${base}/domains/import`, { method: "POST", headers: { "content-type": "text/csv" }, body: "domain,priority,priority_manual\r\nx.com.br,HIGH,false\r\n" });
    });
    assert.equal(deps.watches.findByDomain("x.com.br")!.priorityManual, false);
  });
});
