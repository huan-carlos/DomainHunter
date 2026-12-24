import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createInMemoryDatabase, migrate } from "../db/connection.ts";
import { SqliteDomainEventRepository } from "../repositories/domain-event-repository.ts";
import { SqliteDomainWatchRepository } from "../repositories/domain-watch-repository.ts";
import { SqliteScheduledJobRepository } from "../repositories/scheduled-job-repository.ts";
import { escapeLabelValue, renderPrometheus, SqliteMetricsRepository } from "./metrics.ts";

const NOW = "2026-03-10T00:00:00.000Z";

describe("metrics", () => {
  it("escapes label values", () => {
    assert.equal(escapeLabelValue('a"b\\c\nd'), 'a\\"b\\\\c\\nd');
  });

  it("aggregates and renders Prometheus text", () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const watches = new SqliteDomainWatchRepository(db);
    const events = new SqliteDomainEventRepository(db);
    const jobs = new SqliteScheduledJobRepository(db);
    const base = { userId: null, status: "REGISTERED", priority: "HIGH", nextCheckAt: NOW } as const;
    const a = watches.create({ ...base, domain: "a.com.br", expirationAt: "2026-03-15T00:00:00.000Z" });
    watches.create({ ...base, domain: "b.com.br", expirationAt: "2026-04-20T00:00:00.000Z", status: "AVAILABLE" });
    const gone = watches.create({ ...base, domain: "c.com.br", expirationAt: "2026-03-12T00:00:00.000Z" });
    watches.delete(gone.id);
    const mk = (type: string, at: string) =>
      events.create({
        domainWatchId: a.id, type: type as never, source: "system", sourceVersion: "1", occurredAt: at,
        previousValue: null, newValue: null, evidenceJson: "{}", priority: null,
      });
    mk("DOMAIN_AVAILABLE", "2026-03-01T00:00:00.000Z");
    mk("DOMAIN_AVAILABLE", "2026-03-02T00:00:00.000Z");
    mk("DOMAIN_RENEWED", "2025-01-01T00:00:00.000Z");
    jobs.create({ domainWatchId: a.id, kind: "CHECK", runAt: NOW } as never);

    const snap = new SqliteMetricsRepository(db).collect(NOW);
    assert.equal(snap.domainsByStatus["REGISTERED"], 1);
    assert.equal(snap.domainsByStatus["AVAILABLE"], 1);
    assert.equal(snap.domainsByMonitoring["ACTIVE"], 2);
    assert.deepEqual(snap.expirationsWithinDays, { "7": 1, "30": 1, "90": 2 });
    assert.equal(snap.eventsByType["DOMAIN_AVAILABLE"], 2);
    assert.equal(snap.eventsByType["DOMAIN_RENEWED"], undefined);
    assert.equal(snap.jobsPending, 1);

    const text = renderPrometheus(snap, '1.0"x');
    assert.ok(text.endsWith("\n"));
    assert.match(text, /# HELP domainhunter_domains /);
    assert.match(text, /# TYPE domainhunter_domains gauge/);
    assert.match(text, /^domainhunter_domains\{status="AVAILABLE"\} 1$/m);
    assert.match(text, /^domainhunter_expirations_within_days\{days="7"\} 1$/m);
    assert.match(text, /^domainhunter_jobs_pending 1$/m);
    assert.match(text, /^domainhunter_events_total\{type="DOMAIN_AVAILABLE"\} 2$/m);
    assert.match(text, /^domainhunter_build_info\{version="1\.0\\"x"\} 1$/m);
    assert.match(text, /^domainhunter_notifications\{status="PENDING"\} 0$/m);
  });
});
