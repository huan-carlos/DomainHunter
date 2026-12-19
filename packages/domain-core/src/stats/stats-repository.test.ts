import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { createInMemoryDatabase, migrate } from "../db/connection.ts";
import { SqliteDomainWatchRepository } from "../repositories/domain-watch-repository.ts";
import { SqliteDomainEventRepository } from "../repositories/domain-event-repository.ts";
import { SqliteTagRepository } from "../tags/tag-repository.ts";
import { SqliteStatsRepository } from "./stats-repository.ts";
import type { DomainWatchCreate } from "../repositories/domain-watch-repository.ts";

const NOW = "2026-08-11T12:00:00.000Z";

describe("SqliteStatsRepository", () => {
  let db: DatabaseSync;
  let watches: SqliteDomainWatchRepository;
  let events: SqliteDomainEventRepository;
  let tags: SqliteTagRepository;
  let stats: SqliteStatsRepository;

  const add = (domain: string, extra: Partial<DomainWatchCreate> = {}) =>
    watches.create({
      domain,
      userId: null,
      status: "REGISTERED",
      priority: "LOW",
      nextCheckAt: "2026-08-12T00:00:00.000Z",
      ...extra,
    });

  const event = (watchId: string, occurredAt: string, priority: string | null) =>
    events.create({
      domainWatchId: watchId,
      type: "DOMAIN_STATUS_CHANGED",
      source: "system",
      sourceVersion: "1",
      occurredAt,
      previousValue: null,
      newValue: null,
      evidenceJson: "{}",
      priority,
    });

  beforeEach(() => {
    db = createInMemoryDatabase();
    migrate(db);
    watches = new SqliteDomainWatchRepository(db);
    events = new SqliteDomainEventRepository(db);
    tags = new SqliteTagRepository(db);
    stats = new SqliteStatsRepository(db);
  });

  it("returns zeros and empty lists for an empty database", () => {
    const s = stats.compute(NOW);
    assert.equal(s.generatedAt, NOW);
    assert.deepEqual(s.totals, { domains: 0, active: 0, paused: 0, available: 0 });
    assert.equal(s.byStatus.AVAILABLE, 0);
    assert.equal(s.byPhase.A, 0);
    assert.equal(s.byPriority.CRITICAL, 0);
    assert.deepEqual(s.byTag, []);
    assert.deepEqual(s.upcomingExpirations, []);
    assert.deepEqual(s.upcomingReleases, []);
    assert.equal(s.expirationTimeline.length, 12);
    assert.ok(s.expirationTimeline.every((m) => m.count === 0));
    assert.equal(s.recentActivity.length, 30);
    assert.ok(s.recentActivity.every((d) => d.total === 0));
  });

  it("counts totals, status, phase and priority ignoring removed domains", () => {
    add("a.com.br", { status: "AVAILABLE", priority: "CRITICAL", phase: "E" });
    add("b.com.br", { status: "AVAILABLE", priority: "HIGH", monitoringState: "PAUSED", phase: "C" });
    add("c.com.br", { status: "REGISTERED", priority: "LOW", phase: "A" });
    const gone = add("d.com.br", { status: "AVAILABLE", priority: "LOW" });
    watches.delete(gone.id);
    const s = stats.compute(NOW);
    assert.deepEqual(s.totals, { domains: 3, active: 2, paused: 1, available: 2 });
    assert.equal(s.byStatus.AVAILABLE, 2);
    assert.equal(s.byStatus.REGISTERED, 1);
    assert.equal(s.byPhase.E, 1);
    assert.equal(s.byPhase.C, 1);
    assert.equal(s.byPhase.A, 1);
    assert.equal(s.byPriority.CRITICAL, 1);
    assert.equal(s.byPriority.HIGH, 1);
    assert.equal(s.byPriority.LOW, 1);
  });

  it("ranks the top 10 tags and ignores removed domains", () => {
    const a = add("a.com.br");
    const b = add("b.com.br");
    const gone = add("c.com.br");
    tags.setTags(a.id, ["vip", "cliente"]);
    tags.setTags(b.id, ["vip"]);
    tags.setTags(gone.id, ["vip", "x"]);
    watches.delete(gone.id);
    assert.deepEqual(stats.compute(NOW).byTag, [
      { name: "vip", count: 2 },
      { name: "cliente", count: 1 },
    ]);
    for (let i = 0; i < 12; i++) tags.setTags(add(`t${i}.com.br`).id, [`tag${String(i).padStart(2, "0")}`]);
    assert.equal(stats.compute(NOW).byTag.length, 10);
  });

  it("lists the 10 nearest future expirations with days left", () => {
    add("past.com.br", { expirationAt: "2026-08-01T00:00:00.000Z" });
    add("none.com.br");
    add("later.com.br", { expirationAt: "2026-09-10T12:00:00.000Z" });
    add("soon.com.br", { expirationAt: "2026-08-14T12:00:00.000Z" });
    for (let i = 0; i < 12; i++) add(`f${i}.com.br`, { expirationAt: `2027-01-${String(i + 1).padStart(2, "0")}T00:00:00.000Z` });
    const list = stats.compute(NOW).upcomingExpirations;
    assert.equal(list.length, 10);
    assert.equal(list[0]?.domain, "soon.com.br");
    assert.equal(list[0]?.daysLeft, 3);
    assert.equal(list[1]?.domain, "later.com.br");
    assert.equal(list[1]?.daysLeft, 30);
    assert.ok(list.every((i) => i.domain !== "past.com.br" && i.domain !== "none.com.br"));
    assert.ok(typeof list[0]?.id === "string");
  });

  it("lists the nearest release windows, including windows still open", () => {
    add("ended.com.br", { releaseStartAt: "2026-07-01T00:00:00.000Z", releaseEndAt: "2026-07-10T00:00:00.000Z" });
    add("open.com.br", { releaseStartAt: "2026-08-10T00:00:00.000Z", releaseEndAt: "2026-08-20T00:00:00.000Z" });
    add("next.com.br", { releaseStartAt: "2026-08-15T12:00:00.000Z", releaseEndAt: "2026-08-25T00:00:00.000Z" });
    add("nowindow.com.br");
    const list = stats.compute(NOW).upcomingReleases;
    assert.deepEqual(list.map((i) => i.domain), ["open.com.br", "next.com.br"]);
    assert.equal(list[0]?.daysUntilStart, 0);
    assert.equal(list[1]?.daysUntilStart, 4);
    assert.equal(list[1]?.releaseEndAt, "2026-08-25T00:00:00.000Z");
  });

  it("builds a 12 month expiration timeline starting at the current month", () => {
    add("a.com.br", { expirationAt: "2026-08-20T00:00:00.000Z" });
    add("b.com.br", { expirationAt: "2026-08-30T00:00:00.000Z" });
    add("c.com.br", { expirationAt: "2026-12-01T00:00:00.000Z" });
    add("d.com.br", { expirationAt: "2027-07-31T00:00:00.000Z" });
    add("e.com.br", { expirationAt: "2027-08-01T00:00:00.000Z" });
    add("f.com.br", { expirationAt: "2026-08-05T00:00:00.000Z" });
    const t = stats.compute(NOW).expirationTimeline;
    assert.equal(t[0]?.month, "2026-08");
    assert.equal(t[0]?.count, 2);
    assert.equal(t[4]?.month, "2026-12");
    assert.equal(t[4]?.count, 1);
    assert.equal(t[11]?.month, "2027-07");
    assert.equal(t[11]?.count, 1);
    assert.equal(t.reduce((n, m) => n + m.count, 0), 4);
  });

  it("counts events per day over the last 30 days, with critical/high split", () => {
    const w = add("a.com.br");
    const gone = add("g.com.br");
    event(w.id, "2026-08-11T01:00:00.000Z", "CRITICAL");
    event(w.id, "2026-08-11T09:00:00.000Z", "HIGH");
    event(w.id, "2026-08-11T10:00:00.000Z", null);
    event(w.id, "2026-07-13T10:00:00.000Z", "LOW");
    event(w.id, "2026-07-12T10:00:00.000Z", "CRITICAL");
    event(gone.id, "2026-08-11T10:00:00.000Z", "CRITICAL");
    watches.delete(gone.id);
    const a = stats.compute(NOW).recentActivity;
    assert.equal(a.length, 30);
    assert.equal(a[29]?.date, "2026-08-11");
    assert.deepEqual(a[29], { date: "2026-08-11", total: 3, critical: 1, high: 1 });
    assert.equal(a[0]?.date, "2026-07-13");
    assert.equal(a[0]?.total, 1);
    assert.equal(a.reduce((n, d) => n + d.total, 0), 4);
  });

  it("answers quickly with 2000 domains and many events", () => {
    for (let i = 0; i < 2000; i++) {
      const w = add(`bulk${i}.com.br`, {
        status: i % 7 === 0 ? "AVAILABLE" : "REGISTERED",
        priority: i % 3 === 0 ? "HIGH" : "LOW",
        expirationAt: `2026-${String(9 + (i % 4)).padStart(2, "0")}-15T00:00:00.000Z`,
      });
      if (i % 10 === 0) tags.setTags(w.id, [`t${i % 5}`]);
      event(w.id, "2026-08-10T10:00:00.000Z", "HIGH");
    }
    const started = performance.now();
    const s = stats.compute(NOW);
    const elapsed = performance.now() - started;
    console.log(`stats.compute com 2000 domínios: ${elapsed.toFixed(1)} ms`);
    assert.equal(s.totals.domains, 2000);
    assert.equal(s.recentActivity.find((d) => d.date === "2026-08-10")?.total, 2000);
    assert.ok(elapsed < 500, `demorou ${elapsed}ms`);
  });
});
