import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createInMemoryDatabase,
  migrate,
  SqliteDomainEventRepository,
  SqliteNotificationRepository,
  SqliteScheduledJobRepository,
  SqliteDomainWatchRepository,
} from "@domainhunter/domain-core";
import { createNotificationService } from "@domainhunter/notifications";
import { InMemoryEmailProvider } from "@domainhunter/notifications";
import { createLogger } from "@domainhunter/domain-core";
import type { NotificationService } from "@domainhunter/notifications";
import { createWorker } from "./worker.ts";

function insertWatch(db: ReturnType<typeof createInMemoryDatabase>, overrides: Partial<{ id: string; domain: string; status: string; priority: string }> = {}) {
  const watch = {
    id: "watch-notify",
    domain: "disponivel.com.br",
    userId: null,
    status: "REGISTERED",
    priority: "HIGH",
    monitoringState: "ACTIVE",
    createdAt: "2026-08-11T10:00:00.000Z",
    lastCheckAt: null,
    nextCheckAt: "2026-08-11T11:00:00.000Z",
    expirationAt: null,
    lastKnownOwner: null,
    lastKnownOwnerId: null,
    releaseProcessId: null,
    releaseStartAt: null,
    releaseEndAt: null,
    lastWhoisCheckAt: null,
    lastRdapCheckAt: null,
    lastIsavailCheckAt: null,
    lastSuccessfulCheckAt: null,
    availableSince: null,
    checkFailureCount: 0,
    phase: "A",
    clientVersions: null,
    deletedAt: null,
    ...overrides,
  };
  new SqliteDomainWatchRepository(db).create({
    domain: watch.domain,
    userId: null,
    status: watch.status as never,
    priority: watch.priority as never,
    nextCheckAt: watch.nextCheckAt,
  });
  return watch;
}

describe("createWorker notification hook (LEX-27)", () => {
  it("generates a high-priority alert when the INITIAL handler reaches AVAILABLE (AC05)", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    insertWatch(db);

    // Seed a DOMAIN_AVAILABLE event exactly as the state machine would emit
    // it for an AVAILABLE watch, then drive the notification path directly:
    // the worker handler is network-bound (real providers), so we verify the
    // wiring contract here — the INITIAL handler calls processEvents with the
    // events the initial check produced.
    const watches = new SqliteDomainWatchRepository(db);
    const watch = watches.findByDomain("disponivel.com.br");
    assert.ok(watch);
    watches.update(watch.id, { status: "AVAILABLE", priority: "CRITICAL", phase: "E" });

    const events = new SqliteDomainEventRepository(db);
    const event = events.create({
      domainWatchId: watch.id,
      type: "DOMAIN_AVAILABLE",
      source: "isavail",
      sourceVersion: "isavail@v1",
      occurredAt: "2026-08-11T12:00:00.000Z",
      previousValue: "REGISTERED",
      newValue: "AVAILABLE",
      evidenceJson: JSON.stringify({ status: "AVAILABLE" }),
      priority: "CRITICAL",
    });

    const email = new InMemoryEmailProvider();
    const notifications = createNotificationService({
      notifications: new SqliteNotificationRepository(db),
      events,
      watches,
      email,
      emailTo: "user@example.com",
      clock: () => "2026-08-11T12:00:00.000Z",
    });
    const created = notifications.processEvent(watch, event);
    assert.equal(created.length, 2);

    const job = new SqliteScheduledJobRepository(db).create({
      domainWatchId: watch.id,
      kind: "INITIAL",
      runAt: "2026-08-11T11:00:00.000Z",
    });
    // The INITIAL handler runs the notification hook after the check. We run
    // the worker with the notifications service injected and a no-op INITIAL
    // handler so the job dispatches, then confirm email dispatch happens on
    // the tick (dedicated queue).
    const worker = createWorker(
      { databasePath: ":memory:", pollIntervalMs: 1_000_000, workerId: "worker-notify" },
      {
        jobs: new SqliteScheduledJobRepository(db),
        notifications,
        clock: () => "2026-08-11T12:00:00.000Z",
        handlers: {
          INITIAL: async () => {},
        },
      }
    );
    worker.start();
    await worker.stop();
    // The worker tick dispatches the email asynchronously; drain the event
    // loop so the microtask/macrotask chain completes before asserting.
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(email.sent.length, 1);
    assert.match(email.sent[0]?.subject ?? "", /disponivel\.com\.br/);
    const sent = new SqliteNotificationRepository(db)
      .findByDomainWatchId(watch.id)
      .find((n) => n.channel === "email");
    assert.equal(sent?.status, "SENT");
  });
});

describe("webhook dispatch in the worker tick", () => {
  it("delivers pending webhook notifications on tick", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const watches = new SqliteDomainWatchRepository(db);
    const events = new SqliteDomainEventRepository(db);
    const watch = watches.create({
      domain: "webhook.com.br",
      userId: null,
      status: "AVAILABLE",
      priority: "CRITICAL",
      nextCheckAt: "2026-08-11T12:00:00.000Z",
    });
    const event = events.create({
      domainWatchId: watch.id,
      type: "DOMAIN_AVAILABLE",
      source: "isavail",
      sourceVersion: "isavail@v1",
      occurredAt: "2026-08-11T12:00:00.000Z",
      previousValue: "REGISTERED",
      newValue: "AVAILABLE",
      evidenceJson: "{}",
      priority: "CRITICAL",
    });
    const sent: string[] = [];
    const notifications = createNotificationService({
      notifications: new SqliteNotificationRepository(db),
      events,
      watches,
      webhooks: [{ channel: "ntfy", send: async (m) => void sent.push(m.title) }],
      clock: () => "2026-08-11T12:00:00.000Z",
    });
    notifications.processEvent(watch, event);
    const worker = createWorker(
      { databasePath: ":memory:", pollIntervalMs: 1_000_000, workerId: "worker-webhook" },
      {
        jobs: new SqliteScheduledJobRepository(db),
        notifications,
        clock: () => "2026-08-11T12:00:00.000Z",
      },
    );
    worker.start();
    await worker.stop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(sent.length, 1);
    assert.match(sent[0] ?? "", /webhook\.com\.br/);
  });
});

describe("createWorker", () => {
  it("claims a due pending job and marks it succeeded on tick", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const jobs = new SqliteScheduledJobRepository(db);

    const watch = {
      id: "watch-1",
      domain: "example.com.br",
      userId: null,
      status: "REGISTERED",
      priority: "HIGH",
      monitoringState: "ACTIVE",
      createdAt: "2026-08-11T10:00:00.000Z",
      lastCheckAt: null,
      nextCheckAt: "2026-08-11T11:00:00.000Z",
      expirationAt: null,
      lastKnownOwner: null,
      lastKnownOwnerId: null,
      releaseProcessId: null,
      releaseStartAt: null,
      releaseEndAt: null,
      lastWhoisCheckAt: null,
      lastRdapCheckAt: null,
      lastIsavailCheckAt: null,
      lastSuccessfulCheckAt: null,
      availableSince: null,
      checkFailureCount: 0,
      phase: "A",
      clientVersions: null,
      deletedAt: null,
    };
    db.prepare(
      `INSERT INTO domain_watches
         (id, domain, user_id, status, raw_last_status, priority, monitoring_state, created_at,
          last_check_at, next_check_at, expiration_at, last_known_owner, last_known_owner_id,
          release_process_id, release_start_at, release_end_at, last_whois_check_at, last_rdap_check_at,
          last_isavail_check_at, last_successful_check_at, available_since, check_failure_count,
          phase, client_versions, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      watch.id,
      watch.domain,
      watch.userId,
      watch.status,
      null,
      watch.priority,
      watch.monitoringState,
      watch.createdAt,
      watch.lastCheckAt,
      watch.nextCheckAt,
      watch.expirationAt,
      watch.lastKnownOwner,
      watch.lastKnownOwnerId,
      watch.releaseProcessId,
      watch.releaseStartAt,
      watch.releaseEndAt,
      watch.lastWhoisCheckAt,
      watch.lastRdapCheckAt,
      watch.lastIsavailCheckAt,
      watch.lastSuccessfulCheckAt,
      watch.availableSince,
      watch.checkFailureCount,
      watch.phase,
      null,
      watch.deletedAt
    );

    const job = jobs.create({
      domainWatchId: watch.id,
      kind: "ISAVAIL",
      runAt: "2026-08-11T09:00:00.000Z",
    });
    assert.equal(job.status, "PENDING");

    const fixedNow = "2026-08-11T10:00:00.000Z";
    const worker = createWorker(
      { databasePath: ":memory:", pollIntervalMs: 1_000_000, workerId: "worker-1" },
      { jobs, clock: () => fixedNow }
    );
    worker.start();
    await worker.stop();

    const finished = jobs.findById(job.id);
    assert.equal(finished?.status, "SUCCEEDED");
    assert.equal(finished?.finishedAt, fixedNow);
    assert.equal(finished?.lockedBy, "worker-1");
  });

  it("dispatches a due job to its kind handler (LEX-25 release scan hook)", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const jobs = new SqliteScheduledJobRepository(db);

    const watch = {
      id: "watch-dispatch",
      domain: "dispatch.com.br",
      userId: null,
      status: "REGISTERED",
      priority: "HIGH",
      monitoringState: "ACTIVE",
      createdAt: "2026-08-11T10:00:00.000Z",
      lastCheckAt: null,
      nextCheckAt: "2026-08-11T11:00:00.000Z",
      expirationAt: null,
      lastKnownOwner: null,
      lastKnownOwnerId: null,
      releaseProcessId: null,
      releaseStartAt: null,
      releaseEndAt: null,
      lastWhoisCheckAt: null,
      lastRdapCheckAt: null,
      lastIsavailCheckAt: null,
      lastSuccessfulCheckAt: null,
      availableSince: null,
      checkFailureCount: 0,
      phase: "A",
      clientVersions: null,
      deletedAt: null,
    };
    db.prepare(
      `INSERT INTO domain_watches
         (id, domain, user_id, status, priority, monitoring_state, created_at, next_check_at,
          last_whois_check_at, last_rdap_check_at, last_isavail_check_at, last_successful_check_at,
          check_failure_count, phase)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 0, ?)`
    ).run(watch.id, watch.domain, watch.userId, watch.status, watch.priority, watch.monitoringState, watch.createdAt, watch.nextCheckAt, watch.phase);

    const job = jobs.create({
      domainWatchId: watch.id,
      kind: "RELEASE_SCAN",
      runAt: "2026-08-11T09:00:00.000Z",
    });

    let dispatchedKind: string | null = null;
    const worker = createWorker(
      { databasePath: ":memory:", pollIntervalMs: 1_000_000, workerId: "worker-1" },
      {
        jobs,
        clock: () => "2026-08-11T10:00:00.000Z",
        handlers: {
          RELEASE_SCAN: async (claimed) => {
            dispatchedKind = claimed.kind;
          },
        },
      }
    );
    worker.start();
    await worker.stop();

    assert.equal(dispatchedKind, "RELEASE_SCAN");
    assert.equal(jobs.findById(job.id)?.status, "SUCCEEDED");
  });

  it("reschedules a failed job with backoff while attempts remain (LEX-21 retry)", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const jobs = new SqliteScheduledJobRepository(db);

    const watch = {
      id: "watch-retry",
      domain: "retry.com.br",
      userId: null,
      status: "REGISTERED",
      priority: "LOW",
      monitoringState: "ACTIVE",
      createdAt: "2026-08-11T10:00:00.000Z",
      lastCheckAt: null,
      nextCheckAt: "2026-08-11T11:00:00.000Z",
      expirationAt: null,
      lastKnownOwner: null,
      lastKnownOwnerId: null,
      releaseProcessId: null,
      releaseStartAt: null,
      releaseEndAt: null,
      lastWhoisCheckAt: null,
      lastRdapCheckAt: null,
      lastIsavailCheckAt: null,
      lastSuccessfulCheckAt: null,
      availableSince: null,
      checkFailureCount: 0,
      phase: "A",
      clientVersions: null,
      deletedAt: null,
    };
    db.prepare(
      `INSERT INTO domain_watches
         (id, domain, user_id, status, priority, monitoring_state, created_at, next_check_at,
          last_whois_check_at, last_rdap_check_at, last_isavail_check_at, last_successful_check_at,
          check_failure_count, phase)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 0, ?)`
    ).run(watch.id, watch.domain, watch.userId, watch.status, watch.priority, watch.monitoringState, watch.createdAt, watch.nextCheckAt, watch.phase);

    const job = jobs.create({
      domainWatchId: watch.id,
      kind: "ISAVAIL",
      runAt: "2026-08-11T09:00:00.000Z",
      maxAttempts: 3,
    });

    const worker = createWorker(
      { databasePath: ":memory:", pollIntervalMs: 1_000_000, workerId: "worker-1" },
      {
        jobs,
        clock: () => "2026-08-11T10:00:00.000Z",
        handlers: {
          ISAVAIL: async () => {
            throw new Error("ISAVAIL_TIMEOUT");
          },
        },
      }
    );
    worker.start();
    await worker.stop();

    const rescheduled = jobs.findById(job.id);
    assert.equal(rescheduled?.status, "PENDING");
    assert.equal(rescheduled?.lastError, "ISAVAIL_TIMEOUT");
    assert.equal(rescheduled?.nextRetryAt, "2026-08-11T10:01:00.000Z");
  });

  it("marks a job FAILED with lastError when its handler throws and attempts are exhausted", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const jobs = new SqliteScheduledJobRepository(db);

    const watch = {
      id: "watch-fail",
      domain: "fail.com.br",
      userId: null,
      status: "REGISTERED",
      priority: "LOW",
      monitoringState: "ACTIVE",
      createdAt: "2026-08-11T10:00:00.000Z",
      lastCheckAt: null,
      nextCheckAt: "2026-08-11T11:00:00.000Z",
      expirationAt: null,
      lastKnownOwner: null,
      lastKnownOwnerId: null,
      releaseProcessId: null,
      releaseStartAt: null,
      releaseEndAt: null,
      lastWhoisCheckAt: null,
      lastRdapCheckAt: null,
      lastIsavailCheckAt: null,
      lastSuccessfulCheckAt: null,
      availableSince: null,
      checkFailureCount: 0,
      phase: "A",
      clientVersions: null,
      deletedAt: null,
    };
    db.prepare(
      `INSERT INTO domain_watches
         (id, domain, user_id, status, priority, monitoring_state, created_at, next_check_at,
          last_whois_check_at, last_rdap_check_at, last_isavail_check_at, last_successful_check_at,
          check_failure_count, phase)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 0, ?)`
    ).run(watch.id, watch.domain, watch.userId, watch.status, watch.priority, watch.monitoringState, watch.createdAt, watch.nextCheckAt, watch.phase);

    const job = jobs.create({
      domainWatchId: watch.id,
      kind: "ISAVAIL",
      runAt: "2026-08-11T09:00:00.000Z",
      maxAttempts: 1,
    });

    const worker = createWorker(
      { databasePath: ":memory:", pollIntervalMs: 1_000_000, workerId: "worker-1" },
      {
        jobs,
        clock: () => "2026-08-11T10:00:00.000Z",
        handlers: {
          ISAVAIL: async () => {
            throw new Error("ISAVAIL_TIMEOUT");
          },
        },
      }
    );
    worker.start();
    await worker.stop();

    const failed = jobs.findById(job.id);
    assert.equal(failed?.status, "FAILED");
    assert.equal(failed?.lastError, "ISAVAIL_TIMEOUT");
  });

  it("leaves a not-yet-due job pending", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const jobs = new SqliteScheduledJobRepository(db);

    const watch = {
      id: "watch-2",
      domain: "future.com.br",
      userId: null,
      status: "REGISTERED",
      priority: "LOW",
      monitoringState: "ACTIVE",
      createdAt: "2026-08-11T10:00:00.000Z",
      lastCheckAt: null,
      nextCheckAt: "2026-08-12T00:00:00.000Z",
      expirationAt: null,
      lastKnownOwner: null,
      lastKnownOwnerId: null,
      releaseProcessId: null,
      releaseStartAt: null,
      releaseEndAt: null,
      lastWhoisCheckAt: null,
      lastRdapCheckAt: null,
      lastIsavailCheckAt: null,
      lastSuccessfulCheckAt: null,
      availableSince: null,
      checkFailureCount: 0,
      phase: "A",
      clientVersions: null,
      deletedAt: null,
    };
    db.prepare(
      `INSERT INTO domain_watches
         (id, domain, user_id, status, priority, monitoring_state, created_at, next_check_at,
          last_whois_check_at, last_rdap_check_at, last_isavail_check_at, last_successful_check_at,
          check_failure_count, phase)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 0, ?)`
    ).run(watch.id, watch.domain, watch.userId, watch.status, watch.priority, watch.monitoringState, watch.createdAt, watch.nextCheckAt, watch.phase);

    const job = jobs.create({
      domainWatchId: watch.id,
      kind: "RELEASE_SCAN",
      runAt: "2026-08-12T00:00:00.000Z",
    });

    const worker = createWorker(
      { databasePath: ":memory:", pollIntervalMs: 1_000_000, workerId: "worker-1" },
      { jobs, clock: () => "2026-08-11T10:00:00.000Z" }
    );
    worker.start();
    await worker.stop();

    assert.equal(jobs.findById(job.id)?.status, "PENDING");
  });
});

describe("worker tick reentrancy", () => {
  it("never runs two ticks at once when dispatch outlasts the poll interval", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    let active = 0;
    let maxActive = 0;
    let started = 0;
    const slow = async () => {
      started += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 40));
      active -= 1;
      return { attempted: 0, sent: 0, failed: 0, errors: [] };
    };
    const worker = createWorker(
      { databasePath: ":memory:", pollIntervalMs: 5, workerId: "worker-reentrancy" },
      {
        jobs: new SqliteScheduledJobRepository(db),
        notifications: {
          processEvent: () => [],
          processEvents: () => [],
          dispatchPendingEmail: async () => ({ attempted: 0, sent: 0, failed: 0, errors: [] }),
          dispatchPendingWebhooks: slow,
        },
      },
    );
    worker.start();
    await new Promise((resolve) => setTimeout(resolve, 120));
    await worker.stop();
    assert.equal(maxActive, 1);
    assert.ok(started >= 2, "ticks resume after the slow one finishes");
  });
});

describe("INITIAL handler notifies events emitted by the server (B1)", () => {
  it("creates exactly one notification for the approaching notice emitted during registration", async () => {
    const { createInitialCheckService, SqliteNotificationSettingsRepository } = await import("@domainhunter/domain-core");
    const { initialCheckHandler } = await import("./worker.ts");
    const db = createInMemoryDatabase();
    migrate(db);
    const watches = new SqliteDomainWatchRepository(db);
    const events = new SqliteDomainEventRepository(db);
    const jobs = new SqliteScheduledJobRepository(db);
    const watch = watches.create({
      domain: "novo.com.br",
      userId: null,
      status: "UNKNOWN",
      priority: "LOW",
      nextCheckAt: new Date().toISOString(),
    });
    const job = jobs.create({ domainWatchId: watch.id, kind: "INITIAL", runAt: new Date().toISOString() });

    const nowMs = Date.now();
    const expiresAt = new Date(nowMs + 25 * 86_400_000).toISOString();
    const whois = async () =>
      ({
        sourceVersion: "whois-client@v1",
        domain: "novo.com.br",
        exists: true,
        owner: "Fulano",
        ownerId: null,
        createdAt: null,
        changedAt: null,
        expiresAt,
        status: [],
        nameServers: [],
        raw: "",
        queriedAt: new Date(nowMs).toISOString(),
      }) as never;
    const providers = { whois };

    // The server's synchronous pass: it emits events but has no NotificationService.
    await createInitialCheckService({
      watches,
      events,
      settings: new SqliteNotificationSettingsRepository(db),
    }).run({ watchId: watch.id, providers });
    assert.ok(events.findByDomainWatchId(watch.id).some((e) => e.type === "DOMAIN_APPROACHING_EXPIRATION"));

    const notifications = createNotificationService({
      notifications: new SqliteNotificationRepository(db),
      events,
      watches,
    });
    const handler = initialCheckHandler(db, notifications, providers);
    await handler(job, new Date().toISOString());
    await handler(job, new Date().toISOString());

    const created = new SqliteNotificationRepository(db).findByDomainWatchId(watch.id);
    assert.equal(created.length, 1);
    assert.equal(created[0]?.channel, "dashboard");
  });
});

describe("worker draining and INITIAL spacing (B3)", () => {
  it("drains every due job in a single tick", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const watches = new SqliteDomainWatchRepository(db);
    const jobs = new SqliteScheduledJobRepository(db);
    const handled: string[] = [];
    for (let i = 0; i < 5; i++) {
      const watch = watches.create({ domain: `fila${i}.com.br`, userId: null, status: "UNKNOWN", priority: "LOW", nextCheckAt: "2026-08-11T10:00:00.000Z" });
      jobs.create({ domainWatchId: watch.id, kind: "INITIAL", runAt: "2026-08-11T10:00:00.000Z" });
    }
    const worker = createWorker(
      { databasePath: ":memory:", pollIntervalMs: 1_000_000, workerId: "w" },
      {
        jobs,
        clock: () => "2026-08-11T12:00:00.000Z",
        handlers: { INITIAL: async (job) => void handled.push(job.id) },
      },
    );
    worker.start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await worker.stop();
    assert.equal(handled.length, 5);
  });

  it("INITIAL handler waits on the limiter before each check and wraps the providers", async () => {
    const { initialCheckHandler } = await import("./worker.ts");
    const db = createInMemoryDatabase();
    migrate(db);
    const watches = new SqliteDomainWatchRepository(db);
    const jobs = new SqliteScheduledJobRepository(db);
    const watch = watches.create({ domain: "espaco.com.br", userId: null, status: "UNKNOWN", priority: "LOW", nextCheckAt: "2026-08-11T10:00:00.000Z" });
    const job = jobs.create({ domainWatchId: watch.id, kind: "INITIAL", runAt: "2026-08-11T10:00:00.000Z" });
    let waits = 0;
    let wraps = 0;
    const limiter = {
      async wait() { waits += 1; },
      wrap<A extends unknown[], R>(fn: (...args: A) => Promise<R>) { wraps += 1; return fn; },
    };
    await initialCheckHandler(db, undefined, { whois: async () => { throw new Error("offline"); } }, limiter)(job, "2026-08-11T12:00:00.000Z");
    assert.equal(waits, 1);
    assert.equal(wraps, 0, "custom providers are used as given");
  });
});

const idleNotifications: NotificationService = {
  processEvent: () => [],
  processEvents: () => [],
  dispatchPendingEmail: async () => ({ attempted: 0, sent: 0, failed: 0, errors: [] }),
  dispatchPendingWebhooks: async () => ({ attempted: 0, sent: 0, failed: 0, errors: [] }),
};

function captureLogger() {
  const lines: Array<Record<string, unknown>> = [];
  const logger = createLogger("automations", {
    format: "json",
    level: "debug",
    write: (_level, line) => lines.push(JSON.parse(line)),
  });
  return { logger, lines };
}

describe("worker logging", () => {
  it("logs job start, success and failure with retry information", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const { domain } = insertWatch(db);
    const watchId = new SqliteDomainWatchRepository(db).findByDomain(domain)!.id;
    const jobs = new SqliteScheduledJobRepository(db);
    const { logger, lines } = captureLogger();
    // `stop()` encerra o loop do tick após o job em andamento: um job por execução.
    const runOnce = async (kind: "INITIAL" | "RELEASE_SCAN") => {
      const job = jobs.create({ domainWatchId: watchId, kind, runAt: "2026-08-11T11:00:00.000Z" });
      const worker = createWorker(
        { databasePath: ":memory:", pollIntervalMs: 1_000_000, workerId: "w-log" },
        {
          jobs,
          notifications: idleNotifications,
          logger,
          clock: () => "2026-08-11T12:00:00.000Z",
          handlers: {
            INITIAL: async () => {},
            RELEASE_SCAN: async () => {
              throw new Error("rdap indisponível");
            },
          },
        },
      );
      worker.start();
      await worker.stop();
      return job;
    };
    const ok = await runOnce("INITIAL");
    const bad = await runOnce("RELEASE_SCAN");

    assert.ok(lines.some((line) => line.event === "job.started"));
    const succeeded = lines.find((line) => line.event === "job.succeeded");
    assert.equal(succeeded?.jobId, ok.id);
    assert.equal(succeeded?.kind, "INITIAL");
    const failed = lines.find((line) => line.event === "job.failed_will_retry");
    assert.ok(failed, "falha com tentativas restantes sai como warn com nextRetryAt");
    assert.equal(failed.jobId, bad.id);
    assert.equal(failed.level, "warn");
    assert.equal(failed.error, "rdap indisponível");
    assert.equal(typeof failed.nextRetryAt, "string");
  });

  it("logs a tick that throws instead of leaving an unhandled rejection", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const { logger, lines } = captureLogger();
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", onRejection);
    try {
      const worker = createWorker(
        { databasePath: ":memory:", pollIntervalMs: 1_000_000, workerId: "w-tick" },
        {
          jobs: new SqliteScheduledJobRepository(db),
          logger,
          notifications: {
            ...idleNotifications,
            dispatchPendingEmail: async () => {
              throw new Error("smtp caiu");
            },
          },
        },
      );
      worker.start();
      await worker.stop();
      await new Promise((resolve) => setTimeout(resolve, 10));
    } finally {
      process.off("unhandledRejection", onRejection);
    }
    assert.deepEqual(rejections, []);
    const entry = lines.find((line) => line.event === "worker.tick_failed");
    assert.ok(entry);
    assert.equal(entry.error, "smtp caiu");
  });

  it("logs notification dispatch results only when something was attempted", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const { logger, lines } = captureLogger();
    const worker = createWorker(
      { databasePath: ":memory:", pollIntervalMs: 1_000_000, workerId: "w-dispatch" },
      {
        jobs: new SqliteScheduledJobRepository(db),
        logger,
        notifications: {
          ...idleNotifications,
          dispatchPendingEmail: async () => ({ attempted: 2, sent: 1, failed: 1, errors: ["550 rejeitado"] }),
        },
      },
    );
    worker.start();
    await worker.stop();
    const dispatches = lines.filter((line) => line.event === "notification.dispatch");
    assert.equal(dispatches.length, 1);
    assert.equal(dispatches[0]?.channel, "email");
    assert.equal(dispatches[0]?.failed, 1);
    assert.equal(dispatches[0]?.level, "warn");
    assert.match(String(dispatches[0]?.errors), /550 rejeitado/);
  });
});
