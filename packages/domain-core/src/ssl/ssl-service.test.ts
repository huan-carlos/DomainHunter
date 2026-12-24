import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { createInMemoryDatabase, migrate } from "../db/connection.ts";
import { SqliteDomainWatchRepository } from "../repositories/domain-watch-repository.ts";
import { SqliteDomainEventRepository } from "../repositories/domain-event-repository.ts";
import { SqliteScheduledJobRepository } from "../repositories/scheduled-job-repository.ts";
import { scheduleMonitorJobs } from "../dns/dns-scheduler.ts";
import { MAX_SSL_SNAPSHOTS_PER_DOMAIN, SqliteSslSnapshotRepository } from "./ssl-snapshot-repository.ts";
import { createSslCheckService, type SslQueryResult } from "./ssl-service.ts";
import {
  sslDaysRemaining,
  sslExpiringPriority,
  sslLeadToWarn,
  sslMonitorFromEnv,
  sslState,
  type SslCertificateInfo,
} from "./ssl-records.ts";

const T0 = "2026-08-10T10:00:00.000Z";
const DAY = 86_400_000;
const at = (base: string, days: number): string => new Date(Date.parse(base) + days * DAY).toISOString();

function cert(over: Partial<SslCertificateInfo> = {}): SslCertificateInfo {
  return {
    fingerprint: "AA:01",
    issuer: "CN=R3, O=Let's Encrypt",
    subject: "CN=exemplo.com.br",
    sans: ["exemplo.com.br"],
    validFrom: at(T0, -60),
    validTo: at(T0, 90),
    authorized: true,
    authorizationError: null,
    ...over,
  };
}

describe("regras de SSL", () => {
  it("antecedência: menor alcançada; HIGH aos 7 e 3 dias", () => {
    assert.equal(sslLeadToWarn(31), null);
    assert.equal(sslLeadToWarn(30), 30);
    assert.equal(sslLeadToWarn(20), 30);
    assert.equal(sslLeadToWarn(14), 14);
    assert.equal(sslLeadToWarn(8), 14);
    assert.equal(sslLeadToWarn(7), 7);
    assert.equal(sslLeadToWarn(4), 7);
    assert.equal(sslLeadToWarn(3), 3);
    assert.equal(sslLeadToWarn(-2), 3);
    assert.deepEqual([30, 14, 7, 3].map((d) => sslExpiringPriority(d as 30)), ["MEDIUM", "MEDIUM", "HIGH", "HIGH"]);
  });

  it("estado e dias restantes", () => {
    assert.equal(sslDaysRemaining(at(T0, 7.5), T0), 7);
    assert.equal(sslState(null, T0), "none");
    assert.equal(sslState(cert({ authorized: false }), T0), "invalid");
    assert.equal(sslState(cert({ validTo: at(T0, 30) }), T0), "expiring");
    assert.equal(sslState(cert({ validTo: at(T0, 31) }), T0), "valid");
    assert.equal(sslState(cert({ validTo: at(T0, -1) }), T0), "expiring");
  });

  it("variáveis de ambiente: padrão desligado e 24 h", () => {
    assert.deepEqual(sslMonitorFromEnv({}), { enabled: false, intervalHours: 24 });
    assert.deepEqual(sslMonitorFromEnv({ DOMAINHUNTER_SSL_MONITOR: "TRUE", DOMAINHUNTER_SSL_INTERVAL_HOURS: "0" }), {
      enabled: true,
      intervalHours: 1,
    });
    const warns: string[] = [];
    assert.equal(sslMonitorFromEnv({ DOMAINHUNTER_SSL_INTERVAL_HOURS: "x" }, (m) => warns.push(m)).intervalHours, 24);
    assert.equal(warns.length, 1);
  });
});

describe("verificação de SSL", () => {
  let db: DatabaseSync;
  let watches: SqliteDomainWatchRepository;
  let events: SqliteDomainEventRepository;
  let snapshots: SqliteSslSnapshotRepository;
  let watchId: string;
  let next: SslQueryResult | Error;
  let calls: number;

  const service = () =>
    createSslCheckService({
      watches,
      snapshots,
      events,
      query: async () => {
        calls += 1;
        if (next instanceof Error) throw next;
        return next;
      },
    });
  const answer = (c: SslCertificateInfo | null, when = T0): SslQueryResult => ({
    certificate: c,
    sourceVersion: "ssl-client@v1",
    queriedAt: when,
  });
  const sslEvents = (type?: string) =>
    events
      .findByDomainWatchId(watchId)
      .filter((e) => e.type.startsWith("SSL_") && (type == null || e.type === type));

  beforeEach(() => {
    db = createInMemoryDatabase();
    migrate(db);
    watches = new SqliteDomainWatchRepository(db);
    events = new SqliteDomainEventRepository(db);
    snapshots = new SqliteSslSnapshotRepository(db);
    watchId = watches.create({
      domain: "exemplo.com.br", userId: null, status: "REGISTERED", priority: "LOW", nextCheckAt: T0,
    }).id;
    calls = 0;
    next = answer(cert());
  });

  it("primeira leitura grava a linha de base sem eventos", async () => {
    const outcome = await service().run(watchId);
    assert.equal(outcome.status, "checked");
    assert.equal(snapshots.findByDomainWatchId(watchId).length, 1);
    assert.equal(sslEvents().length, 0);
  });

  it("sem mudança não grava instantâneo nem evento", async () => {
    await service().run(watchId);
    next = answer(cert(), at(T0, 1));
    await service().run(watchId);
    assert.equal(snapshots.findByDomainWatchId(watchId).length, 1);
    assert.equal(sslEvents().length, 0);
  });

  it("fingerprint novo gera SSL_CHANGED LOW com a expiração nova", async () => {
    await service().run(watchId);
    next = answer(cert({ fingerprint: "BB:02", validTo: at(T0, 120) }), at(T0, 1));
    const outcome = await service().run(watchId);
    assert.equal(outcome.status, "checked");
    const [event, ...rest] = sslEvents();
    assert.equal(rest.length, 0);
    assert.equal(event!.type, "SSL_CHANGED");
    assert.equal(event!.priority, "LOW");
    assert.equal(event!.source, "ssl");
    assert.match(event!.newValue ?? "", new RegExp(`expira em ${at(T0, 120).slice(0, 10)}`));
    assert.equal(JSON.parse(event!.evidenceJson).previousFingerprint, "AA:01");
    assert.equal(snapshots.findByDomainWatchId(watchId).length, 2);
  });

  it("SSL_EXPIRING: 30, 14, 7 e 3 dias, uma vez por antecedência e fingerprint", async () => {
    const c = cert({ validTo: at(T0, 30) });
    const seen: [string, string | null][] = [];
    for (const [dayOffset, repeat] of [[0, 2], [1, 1], [16, 2], [23, 1], [27, 2]] as const) {
      for (let i = 0; i < repeat; i += 1) {
        next = answer(c, at(T0, dayOffset));
        const outcome = await service().run(watchId);
        if (outcome.status === "checked") {
          for (const e of outcome.events) seen.push([e.priority ?? "", e.type]);
        }
      }
    }
    const expiring = sslEvents("SSL_EXPIRING");
    assert.equal(expiring.length, 4);
    const leads = expiring.map((e) => JSON.parse(e.evidenceJson).antecedenciaDias).sort((a, b) => b - a);
    assert.deepEqual(leads, [30, 14, 7, 3]);
    const byLead = new Map(expiring.map((e) => [JSON.parse(e.evidenceJson).antecedenciaDias, e.priority]));
    assert.deepEqual([...byLead.entries()].sort((a, b) => b[0] - a[0]), [[30, "MEDIUM"], [14, "MEDIUM"], [7, "HIGH"], [3, "HIGH"]]);
    assert.equal(snapshots.findByDomainWatchId(watchId).length, 1);
  });

  it("certificado renovado reinicia os avisos (dedup por fingerprint)", async () => {
    next = answer(cert({ validTo: at(T0, 2) }));
    await service().run(watchId);
    assert.equal(sslEvents("SSL_EXPIRING").length, 1);
    next = answer(cert({ fingerprint: "BB:02", validTo: at(T0, 2) }), at(T0, 1));
    await service().run(watchId);
    assert.equal(sslEvents("SSL_EXPIRING").length, 2);
    assert.equal(sslEvents("SSL_CHANGED").length, 1);
  });

  it("já perto do fim avisa só a antecedência mais próxima; expirado também", async () => {
    next = answer(cert({ validTo: at(T0, 5) }));
    await service().run(watchId);
    let list = sslEvents("SSL_EXPIRING");
    assert.equal(list.length, 1);
    assert.equal(JSON.parse(list[0]!.evidenceJson).antecedenciaDias, 7);
    next = answer(cert({ validTo: at(T0, 5) }), at(T0, 10));
    await service().run(watchId);
    list = sslEvents("SSL_EXPIRING");
    assert.equal(list.length, 2);
    assert.match(list[0]!.newValue ?? "", /expirou/);
  });

  it("SSL_INVALID MEDIUM, uma vez por fingerprint", async () => {
    next = answer(cert({ authorized: false, authorizationError: "DEPTH_ZERO_SELF_SIGNED_CERT" }));
    await service().run(watchId);
    next = answer(cert({ authorized: false, authorizationError: "DEPTH_ZERO_SELF_SIGNED_CERT" }), at(T0, 1));
    await service().run(watchId);
    const list = sslEvents("SSL_INVALID");
    assert.equal(list.length, 1);
    assert.equal(list[0]!.priority, "MEDIUM");
    assert.match(list[0]!.newValue ?? "", /DEPTH_ZERO_SELF_SIGNED_CERT/);
  });

  it("sem HTTPS: registra 'sem certificado' sem evento, uma vez", async () => {
    next = answer(null);
    assert.equal((await service().run(watchId)).status, "none");
    await service().run(watchId);
    assert.equal(snapshots.findByDomainWatchId(watchId).length, 1);
    assert.equal(snapshots.latest(watchId)!.certificate, null);
    assert.equal(sslEvents().length, 0);
    // Voltou a ter certificado: linha de base, sem SSL_CHANGED.
    next = answer(cert(), at(T0, 1));
    await service().run(watchId);
    assert.equal(sslEvents("SSL_CHANGED").length, 0);
    assert.equal(snapshots.findByDomainWatchId(watchId).length, 2);
  });

  it("erro transitório não altera o último instantâneo nem gera evento", async () => {
    await service().run(watchId);
    next = new Error("ECONNRESET");
    await assert.rejects(() => service().run(watchId), /ECONNRESET/);
    assert.equal(snapshots.findByDomainWatchId(watchId).length, 1);
    assert.notEqual(snapshots.latest(watchId)!.certificate, null);
    assert.equal(sslEvents().length, 0);
  });

  it("só verifica domínios ACTIVE e não removidos", async () => {
    watches.update(watchId, { monitoringState: "PAUSED" });
    assert.deepEqual(await service().run(watchId), { status: "skipped", reason: "not_active" });
    assert.deepEqual(await service().run("inexistente"), { status: "skipped", reason: "not_found" });
    assert.equal(calls, 0);
  });

  it("retenção de 50 instantâneos por domínio", () => {
    for (let i = 0; i < MAX_SSL_SNAPSHOTS_PER_DOMAIN + 10; i += 1) {
      snapshots.record(watchId, cert({ fingerprint: `FP:${i}` }), new Date(Date.parse(T0) + i * 1000).toISOString());
    }
    const stored = snapshots.findByDomainWatchId(watchId, 100);
    assert.equal(stored.length, MAX_SSL_SNAPSHOTS_PER_DOMAIN);
    assert.equal(stored[0]!.certificate!.fingerprint, "FP:59");
  });

  it("agendador reaproveitado: um job SSL por domínio ACTIVE, independente do DNS", () => {
    assert.equal(scheduleMonitorJobs(db, "SSL", { now: T0, intervalHours: 24 }), 1);
    assert.equal(scheduleMonitorJobs(db, "SSL", { now: T0, intervalHours: 24 }), 0);
    assert.equal(scheduleMonitorJobs(db, "DNS", { now: T0, intervalHours: 24 }), 1);
    const job = new SqliteScheduledJobRepository(db).claimNext(T0, "w1")!;
    assert.ok(["SSL", "DNS"].includes(job.kind));
  });
});
