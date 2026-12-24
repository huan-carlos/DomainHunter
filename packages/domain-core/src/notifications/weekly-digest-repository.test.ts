import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { createInMemoryDatabase, migrate } from "../db/connection.ts";
import { SqliteDomainWatchRepository } from "../repositories/domain-watch-repository.ts";
import { SqliteDomainEventRepository } from "../repositories/domain-event-repository.ts";
import { SqliteNotificationRepository } from "../repositories/notification-repository.ts";
import {
  collectWeeklyDigestData,
  DIGEST_MAX_ATTEMPTS,
  SqliteWeeklyDigestRepository,
} from "./weekly-digest-repository.ts";

const NOW = "2026-08-10T11:00:00.000Z";

describe("SqliteWeeklyDigestRepository", () => {
  let db: DatabaseSync;
  let repo: SqliteWeeklyDigestRepository;
  beforeEach(() => {
    db = createInMemoryDatabase();
    migrate(db);
    repo = new SqliteWeeklyDigestRepository(db);
  });

  it("reserva uma vez por semana e nunca duplica após enviado", () => {
    assert.equal(repo.reserve("2026-W33", NOW), true);
    assert.equal(repo.reserve("2026-W33", NOW), false);
    repo.markSent("2026-W33", NOW);
    assert.equal(repo.reserve("2026-W33", "2026-08-10T20:00:00.000Z"), false);
    assert.equal(repo.reserve("2026-W34", "2026-08-17T11:00:00.000Z"), true);
  });

  it("falha libera a reserva e só reabre após a espera", () => {
    assert.equal(repo.reserve("2026-W33", NOW), true);
    repo.release("2026-W33", "smtp caiu", "2026-08-10T11:00:30.000Z");
    assert.equal(repo.reserve("2026-W33", "2026-08-10T11:00:10.000Z"), false);
    assert.equal(repo.reserve("2026-W33", "2026-08-10T11:00:30.000Z"), true);
    assert.equal(repo.attemptsOf("2026-W33"), 2);
  });

  it("para de tentar ao esgotar as tentativas", () => {
    let t = Date.parse(NOW);
    for (let i = 0; i < DIGEST_MAX_ATTEMPTS; i++) {
      assert.equal(repo.reserve("2026-W33", new Date(t).toISOString()), true);
      repo.release("2026-W33", "x", new Date(t + 1000).toISOString());
      t += 60_000;
    }
    assert.equal(repo.reserve("2026-W33", new Date(t).toISOString()), false);
  });

  it("recupera uma reserva abandonada em SENDING", () => {
    assert.equal(repo.reserve("2026-W33", NOW), true);
    assert.equal(repo.reserve("2026-W33", "2026-08-10T11:05:00.000Z"), false);
    assert.equal(repo.reserve("2026-W33", "2026-08-10T11:11:00.000Z"), true);
  });

  it("dois repositórios sobre o mesmo banco não reservam juntos", () => {
    const other = new SqliteWeeklyDigestRepository(db);
    assert.equal(repo.reserve("2026-W33", NOW), true);
    assert.equal(other.reserve("2026-W33", NOW), false);
  });

  it("pedidos manuais são reaproveitados e atendidos uma vez", () => {
    const first = repo.requestManual(NOW);
    assert.equal(first.created, true);
    const second = repo.requestManual(NOW);
    assert.equal(second.created, false);
    assert.equal(second.id, first.id);
    assert.equal(repo.claimManualRequests(NOW), 1);
    assert.equal(repo.claimManualRequests(NOW), 0);
    assert.equal(repo.requestManual(NOW).created, true);
  });
});

describe("collectWeeklyDigestData", () => {
  it("reúne expirações, janelas, mudanças, contagens e falhas", () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const watches = new SqliteDomainWatchRepository(db);
    const events = new SqliteDomainEventRepository(db);
    const notifications = new SqliteNotificationRepository(db);
    const base = { userId: null, priority: "HIGH" as const, nextCheckAt: NOW };
    const a = watches.create({ ...base, domain: "a.com.br", status: "REGISTERED", expirationAt: "2026-08-20T00:00:00.000Z" });
    watches.create({ ...base, domain: "longe.com.br", status: "REGISTERED", expirationAt: "2026-12-20T00:00:00.000Z" });
    watches.create({ ...base, domain: "passado.com.br", status: "REGISTERED", expirationAt: "2026-08-01T00:00:00.000Z" });
    const b = watches.create({
      ...base, domain: "b.com.br", status: "RELEASE_PENDING",
      releaseStartAt: "2026-08-15T00:00:00.000Z", releaseEndAt: "2026-08-16T00:00:00.000Z",
    } as never);
    const ev = (watchId: string, occurredAt: string, type: "DOMAIN_STATUS_CHANGED" | "DOMAIN_AVAILABLE") =>
      events.create({
        domainWatchId: watchId, type, source: "isavail", sourceVersion: "v1", occurredAt,
        previousValue: "REGISTERED", newValue: "AVAILABLE", evidenceJson: "{}", priority: "HIGH",
      });
    const recent = ev(a.id, "2026-08-08T00:00:00.000Z", "DOMAIN_STATUS_CHANGED");
    ev(a.id, "2026-07-01T00:00:00.000Z", "DOMAIN_STATUS_CHANGED");
    ev(a.id, "2026-08-08T00:00:00.000Z", "DOMAIN_AVAILABLE");
    notifications.create({
      domainWatchId: a.id, domainEventId: recent.id, channel: "email", priority: "HIGH",
      dedupKey: "k1", status: "FAILED", attempts: 3,
    });
    notifications.create({
      domainWatchId: a.id, domainEventId: recent.id, channel: "dashboard", priority: "HIGH",
      dedupKey: "k2", status: "SENT",
    });

    const data = collectWeeklyDigestData(db, NOW);
    assert.deepEqual(data.expirations.map((e) => [e.domain, e.daysLeft]), [["a.com.br", 9]]);
    assert.deepEqual(data.releases.map((r) => r.domain), ["b.com.br"]);
    assert.deepEqual(data.statusChanges.map((c) => [c.domain, c.from, c.to]), [["a.com.br", "REGISTERED", "AVAILABLE"]]);
    assert.deepEqual(data.countsByStatus, { REGISTERED: 3, RELEASE_PENDING: 1 });
    assert.deepEqual(data.failedNotifications.map((n) => [n.domain, n.channel, n.attempts]), [["a.com.br", "email", 3]]);
    void b;
  });
});
