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
  SqliteStatsRepository,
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
    stats: new SqliteStatsRepository(db),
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

describe("GET /stats", () => {
  it("returns the stable JSON structure with ISO dates", async () => {
    const deps = makeDeps();
    deps.watches.create({
      domain: "a.com.br", userId: null, status: "AVAILABLE", priority: "HIGH",
      nextCheckAt: "2026-08-12T00:00:00.000Z", expirationAt: "2026-08-20T00:00:00.000Z",
    });
    await withApp(deps, async (base) => {
      const res = await fetch(`${base}/stats`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as any;
      assert.deepEqual(Object.keys(body).sort(), [
        "byPhase", "byPriority", "byStatus", "byTag", "expirationTimeline", "generatedAt",
        "recentActivity", "totals", "upcomingExpirations", "upcomingReleases",
      ]);
      assert.equal(body.generatedAt, "2026-08-11T12:00:00.000Z");
      assert.deepEqual(body.totals, { domains: 1, active: 1, paused: 0, available: 1 });
      assert.equal(body.upcomingExpirations[0].domain, "a.com.br");
      assert.equal(body.upcomingExpirations[0].daysLeft, 8);
      assert.equal(body.expirationTimeline.length, 12);
      assert.equal(body.recentActivity.length, 30);
    });
  });

  it("answers fast with 2000 synced domains", async () => {
    const deps = makeDeps();
    for (let i = 0; i < 2000; i++) {
      deps.watches.create({
        domain: `d${i}.com.br`, userId: null, status: i % 5 === 0 ? "AVAILABLE" : "REGISTERED",
        priority: "LOW", nextCheckAt: "2026-08-12T00:00:00.000Z",
        expirationAt: `2026-${String(9 + (i % 4)).padStart(2, "0")}-10T00:00:00.000Z`,
      });
    }
    await withApp(deps, async (base) => {
      await fetch(`${base}/stats`); // warm up
      const runs = 5;
      const started = performance.now();
      for (let i = 0; i < runs; i++) {
        const res = await fetch(`${base}/stats`);
        assert.equal(((await res.json()) as any).totals.domains, 2000);
      }
      const avg = (performance.now() - started) / runs;
      console.log(`GET /stats com 2000 domínios: ${avg.toFixed(1)} ms em média`);
      assert.ok(avg < 300, `média ${avg}ms`);
    });
  });

  it("responds 404 when stats are not configured", async () => {
    const deps = makeDeps();
    delete deps.stats;
    await withApp(deps, async (base) => {
      assert.equal((await fetch(`${base}/stats`)).status, 404);
    });
  });
});
