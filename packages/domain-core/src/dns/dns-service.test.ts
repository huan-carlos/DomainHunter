import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { createInMemoryDatabase, migrate } from "../db/connection.ts";
import { SqliteDomainWatchRepository } from "../repositories/domain-watch-repository.ts";
import { SqliteDomainEventRepository } from "../repositories/domain-event-repository.ts";
import { SqliteScheduledJobRepository } from "../repositories/scheduled-job-repository.ts";
import { MAX_DNS_SNAPSHOTS_PER_DOMAIN, SqliteDnsSnapshotRepository } from "./dns-snapshot-repository.ts";
import { createDnsCheckService, type DnsQueryResult } from "./dns-service.ts";
import { scheduleDnsJobs } from "./dns-scheduler.ts";
import { dnsHistory } from "./dns-records.ts";

const T0 = "2026-08-10T10:00:00.000Z";

describe("verificação de DNS", () => {
  let db: DatabaseSync;
  let watches: SqliteDomainWatchRepository;
  let events: SqliteDomainEventRepository;
  let snapshots: SqliteDnsSnapshotRepository;
  let watchId: string;
  let next: DnsQueryResult | Error;
  let calls: number;

  const service = () =>
    createDnsCheckService({
      watches,
      snapshots,
      events,
      query: async () => {
        calls += 1;
        if (next instanceof Error) throw next;
        return next;
      },
    });
  const answer = (a: string[], at = T0): DnsQueryResult => ({
    records: { A: a },
    sourceVersion: "dns-client@v1",
    queriedAt: at,
  });
  const dnsEvents = () => events.findByDomainWatchId(watchId).filter((e) => e.type === "DNS_CHANGED");

  beforeEach(() => {
    db = createInMemoryDatabase();
    migrate(db);
    watches = new SqliteDomainWatchRepository(db);
    events = new SqliteDomainEventRepository(db);
    snapshots = new SqliteDnsSnapshotRepository(db);
    watchId = watches.create({
      domain: "exemplo.com.br",
      userId: null,
      status: "REGISTERED",
      priority: "LOW",
      nextCheckAt: T0,
    }).id;
    calls = 0;
    next = answer(["1.1.1.1"]);
  });

  it("primeira leitura grava a linha de base sem evento", async () => {
    const outcome = await service().run(watchId);
    assert.equal(outcome.status, "baseline");
    assert.equal(snapshots.findByDomainWatchId(watchId).length, 1);
    assert.equal(dnsEvents().length, 0);
  });

  it("sem mudança não grava instantâneo nem evento", async () => {
    await service().run(watchId);
    next = answer(["1.1.1.1"], "2026-08-11T10:00:00.000Z");
    assert.equal((await service().run(watchId)).status, "unchanged");
    assert.equal(snapshots.findByDomainWatchId(watchId).length, 1);
    assert.equal(dnsEvents().length, 0);
  });

  it("mudança grava instantâneo e evento DNS_CHANGED MEDIUM com evidência", async () => {
    await service().run(watchId);
    next = answer(["2.2.2.2"], "2026-08-11T10:00:00.000Z");
    const outcome = await service().run(watchId);
    assert.equal(outcome.status, "changed");
    const [event] = dnsEvents();
    assert.ok(event);
    assert.equal(event.priority, "MEDIUM");
    assert.equal(event.source, "dns");
    assert.equal(event.sourceVersion, "dns-client@v1");
    assert.equal(event.previousValue, "A: 1.1.1.1");
    assert.equal(event.newValue, "A: 2.2.2.2");
    assert.equal(JSON.parse(event.evidenceJson).changes[0].tipo, "A");
    assert.equal(snapshots.findByDomainWatchId(watchId).length, 2);
    assert.equal(dnsHistory(snapshots.findByDomainWatchId(watchId), 10).length, 1);
  });

  it("falha de consulta não grava instantâneo nem evento e propaga", async () => {
    await service().run(watchId);
    next = new Error("timeout");
    await assert.rejects(() => service().run(watchId), /timeout/);
    assert.equal(snapshots.findByDomainWatchId(watchId).length, 1);
    assert.equal(dnsEvents().length, 0);
  });

  it("falha na primeira leitura também não grava linha de base", async () => {
    next = new Error("falhou");
    await assert.rejects(() => service().run(watchId));
    assert.equal(snapshots.findByDomainWatchId(watchId).length, 0);
  });

  it("só verifica domínios ACTIVE e não removidos", async () => {
    watches.update(watchId, { monitoringState: "PAUSED" });
    assert.deepEqual(await service().run(watchId), { status: "skipped", reason: "not_active" });
    assert.deepEqual(await service().run("inexistente"), { status: "skipped", reason: "not_found" });
    assert.equal(calls, 0);
  });

  it("retenção de 50 instantâneos por domínio", () => {
    for (let i = 0; i < MAX_DNS_SNAPSHOTS_PER_DOMAIN + 10; i += 1) {
      const at = new Date(Date.parse(T0) + i * 1000).toISOString();
      snapshots.record(watchId, { A: [`10.0.0.${i}`], AAAA: [], MX: [], NS: [], TXT: [], CNAME: [] }, at);
    }
    const stored = snapshots.findByDomainWatchId(watchId, 100);
    assert.equal(stored.length, MAX_DNS_SNAPSHOTS_PER_DOMAIN);
    assert.deepEqual(stored[0]!.records.A, ["10.0.0.59"]);
  });

  it("agendador cria um job por domínio ACTIVE e respeita o intervalo", () => {
    const paused = watches.create({
      domain: "pausado.com.br",
      userId: null,
      status: "REGISTERED",
      priority: "LOW",
      nextCheckAt: T0,
      monitoringState: "PAUSED",
    });
    assert.equal(scheduleDnsJobs(db, { now: T0, intervalHours: 24 }), 1);
    // Já há um PENDING: não duplica.
    assert.equal(scheduleDnsJobs(db, { now: T0, intervalHours: 24 }), 0);
    const jobs = new SqliteScheduledJobRepository(db);
    const job = jobs.claimNext(T0, "w1")!;
    assert.equal(job.kind, "DNS");
    assert.equal(job.domainWatchId, watchId);
    jobs.update(job.id, { status: "SUCCEEDED", finishedAt: T0 });
    // Dentro do intervalo: nada.
    assert.equal(scheduleDnsJobs(db, { now: "2026-08-11T09:00:00.000Z", intervalHours: 24 }), 0);
    // Passado o intervalo: novo job.
    assert.equal(scheduleDnsJobs(db, { now: "2026-08-11T10:00:01.000Z", intervalHours: 24 }), 1);
    assert.equal(paused.monitoringState, "PAUSED");
  });

  it("agendador ignora domínios removidos", () => {
    watches.update(watchId, { deletedAt: T0 });
    assert.equal(scheduleDnsJobs(db, { now: T0, intervalHours: 1 }), 0);
  });
});
