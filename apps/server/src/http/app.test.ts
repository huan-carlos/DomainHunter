import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import {
  createInMemoryDatabase,
  migrate,
  SqliteDnsSnapshotRepository,
  SqliteSslSnapshotRepository,
  SqliteDomainEventRepository,
  SqliteDomainSnapshotRepository,
  SqliteEventFeedRepository,
  SqliteMetricsRepository,
  SqliteDomainWatchRepository,
  SqliteNotificationRepository,
  SqliteNotificationSettingsRepository,
  SqliteReleaseProcessRepository,
  SqliteScheduledJobRepository,
} from "@domainhunter/domain-core";
import { createDomainApp, type DomainAppDeps } from "./app.ts";
import {
  failingProvider,
  isavailProviderFixture,
  providers,
  rdapProviderFixture,
  whoisProviderFixture,
} from "./test-providers.ts";

const FIXED_NOW = "2026-08-11T12:00:00.000Z";

function makeDeps(overrides: Partial<DomainAppDeps> = {}): DomainAppDeps {
  const db = createInMemoryDatabase();
  migrate(db);
  return {
    watches: new SqliteDomainWatchRepository(db),
    events: new SqliteDomainEventRepository(db),
    jobs: new SqliteScheduledJobRepository(db),
    notifications: new SqliteNotificationRepository(db),
    providers: providers(),
    clock: () => FIXED_NOW,
    ...overrides,
  };
}

async function startApp(deps: DomainAppDeps): Promise<{ server: Server; port: number; close: () => Promise<void> }> {
  const app = createDomainApp(deps);
  const server = createServer(app.handle);
  server.listen(0);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    server,
    port: address.port,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

async function postJson(port: number, path: string, body: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function getJson(port: number, path: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`);
  return { status: res.status, body: await res.json() };
}

async function patchJson(port: number, path: string, body: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function putJson(port: number, path: string, body: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function requestJson(port: number, path: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
  const body = res.status === 204 ? null : await res.json();
  return { status: res.status, body };
}

describe("POST /domains", () => {  it("creates a DomainWatch and returns the initial diagnostic for a registered domain (AC01/AC02/AC03)", async () => {
    const { port, close } = await startApp(makeDeps());
    try {
      const { status, body } = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      assert.equal(status, 201);
      assert.equal(body.domain, "domainhunter.com.br");
      assert.equal(body.status, "REGISTERED");
      assert.equal(body.expirationAt, "2028-09-10T00:00:00.000Z");
      assert.ok(body.id);
      assert.equal(body.nextCheckAt, "2026-08-12T12:00:00.000Z"); // phase A → +24h
      assert.equal(body.phase, "A");
      assert.equal(body.lastKnownOwner, "DomainHunter Tecnologia Ltda");
      assert.equal(body.initialCheck.succeeded, true);
      assert.deepEqual(body.initialCheck.sources, { whois: "ok", rdap: "ok", isavail: "ok" });
    } finally {
      await close();
    }
  });

  it("reaches AVAILABLE only through a valid ISAVAIL reply (AC05)", async () => {
    const deps = makeDeps({
      providers: providers({
        whois: whoisProviderFixture("not-found", FIXED_NOW),
        rdap: rdapProviderFixture("not-found", FIXED_NOW),
        isavail: isavailProviderFixture("available", FIXED_NOW),
      }),
    });
    const { port, close } = await startApp(deps);
    try {
      const { status, body } = await postJson(port, "/domains", { domain: "disponivel.com.br" });
      assert.equal(status, 201);
      assert.equal(body.status, "AVAILABLE");
      assert.equal(body.priority, "CRITICAL");
      assert.equal(body.phase, "E");
      assert.ok(body.availableSince);
    } finally {
      await close();
    }
  });

  it("never marks AVAILABLE when ISAVAIL fails even if WHOIS shows an expiry (AC06)", async () => {
    const failing = failingProvider("ISAVAIL_TIMEOUT");
    const deps = makeDeps({
      providers: providers({
        whois: whoisProviderFixture("registered", FIXED_NOW),
        rdap: rdapProviderFixture("registered", FIXED_NOW),
        isavail: failing.isavail,
      }),
    });
    const { port, close } = await startApp(deps);
    try {
      const { status, body } = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      assert.equal(status, 201);
      assert.notEqual(body.status, "AVAILABLE");
      assert.equal(body.expirationAt, "2028-09-10T00:00:00.000Z");
      assert.equal(body.initialCheck.sources.isavail, "error");
      assert.equal(body.initialCheck.succeeded, true); // cadastral still succeeded
      assert.equal(body.checkFailureCount, 0);
    } finally {
      await close();
    }
  });

  it("returns a technical UNKNOWN diagnostic when every source fails (AC09)", async () => {
    const deps = makeDeps({ providers: failingProvider("SOURCE_UNAVAILABLE") });
    const { port, close } = await startApp(deps);
    try {
      const { status, body } = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      assert.equal(status, 201);
      assert.equal(body.status, "UNKNOWN");
      assert.equal(body.checkFailureCount, 1);
      assert.equal(body.initialCheck.succeeded, false);
      assert.deepEqual(body.initialCheck.sources, { whois: "error", rdap: "error", isavail: "error" });
    } finally {
      await close();
    }
  });

  it("enqueues an INITIAL scheduled job (plan §4)", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const jobs = new SqliteScheduledJobRepository(db);
    const deps = makeDeps({
      jobs,
      watches: new SqliteDomainWatchRepository(db),
      events: new SqliteDomainEventRepository(db),
    });
    const { port, close } = await startApp(deps);
    try {
      const { status } = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      assert.equal(status, 201);
      const all = db.prepare("SELECT * FROM scheduled_jobs").all() as Array<{ kind: string; status: string; run_at: string }>;
      assert.equal(all.length, 1);
      assert.equal(all[0]?.kind, "INITIAL");
      assert.equal(all[0]?.status, "PENDING");
      assert.equal(all[0]?.run_at, FIXED_NOW);
    } finally {
      await close();
    }
  });

  it("rejects an invalid or non-br domain with 400", async () => {
    const { port, close } = await startApp(makeDeps());
    try {
      for (const invalid of ["not a domain", "example.com", "", "exemplo.foo.br"]) {
        const { status, body } = await postJson(port, "/domains", { domain: invalid });
        assert.equal(status, 400, `expected 400 for "${invalid}"`);
        assert.equal(body.error, "invalid_domain");
      }
    } finally {
      await close();
    }
  });

  it("rejects a duplicate registration with 409", async () => {
    const { port, close } = await startApp(makeDeps());
    try {
      const first = await postJson(port, "/domains", { domain: "www.domainhunter.com.br" });
      assert.equal(first.status, 201);
      const second = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      assert.equal(second.status, 409);
      assert.equal(second.body.error, "domain_already_watched");
    } finally {
      await close();
    }
  });
});

describe("auxiliary routes", () => {
  it("GET /domains lists created watches", async () => {
    const { port, close } = await startApp(makeDeps());
    try {
      await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      const { status, body } = await getJson(port, "/domains");
      assert.equal(status, 200);
      assert.equal(body.domains.length, 1);
      assert.equal(body.domains[0].domain, "domainhunter.com.br");
    } finally {
      await close();
    }
  });

  it("GET /domains/:id returns the watch detail", async () => {
    const { port, close } = await startApp(makeDeps());
    try {
      const created = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      const { status, body } = await getJson(port, `/domains/${created.body.id}`);
      assert.equal(status, 200);
      assert.equal(body.id, created.body.id);
      assert.equal(body.status, "REGISTERED");
    } finally {
      await close();
    }
  });

  it("GET /domains/:id returns 404 for an unknown watch", async () => {
    const { port, close } = await startApp(makeDeps());
    try {
      const { status } = await getJson(port, "/domains/does-not-exist");
      assert.equal(status, 404);
    } finally {
      await close();
    }
  });

  it("GET /domains/:id/timeline returns the audit events (AC10)", async () => {
    const { port, close } = await startApp(makeDeps());
    try {
      const created = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      const { status, body } = await getJson(port, `/domains/${created.body.id}/timeline`);
      assert.equal(status, 200);
      const types = body.events.map((event: { type: string }) => event.type);
      assert.ok(types.includes("DOMAIN_CREATED_MONITOR"));
      assert.ok(types.includes("DOMAIN_STATUS_CHANGED"));
      const statusChanged = body.events.find((event: { type: string }) => event.type === "DOMAIN_STATUS_CHANGED");
      assert.equal(statusChanged?.previousValue, "UNKNOWN");
      assert.equal(statusChanged?.newValue, "REGISTERED");
      assert.ok(statusChanged?.sourceVersion);
    } finally {
      await close();
    }
  });
});

describe("domain action routes (LEX-26)", () => {
  it("POST /domains/:id/check enqueues a manual check job (RF-027)", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const jobs = new SqliteScheduledJobRepository(db);
    const deps = makeDeps({
      jobs,
      watches: new SqliteDomainWatchRepository(db),
      events: new SqliteDomainEventRepository(db),
    });
    const { port, close } = await startApp(deps);
    try {
      const created = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      assert.equal(created.status, 201);
      const { status, body } = await requestJson(port, `/domains/${created.body.id}/check`, { method: "POST" });
      assert.equal(status, 202);
      assert.equal(body.status, "queued");
      assert.equal(body.job.kind, "INITIAL");
      assert.equal(body.job.runAt, FIXED_NOW);
      const all = db.prepare("SELECT * FROM scheduled_jobs ORDER BY created_at").all() as Array<{ kind: string; status: string }>;
      assert.equal(all.length, 2);
      assert.equal(all[1]?.kind, "INITIAL");
      assert.equal(all[1]?.status, "PENDING");
    } finally {
      await close();
    }
  });

  it("POST /domains/:id/check returns 404 for an unknown watch", async () => {
    const { port, close } = await startApp(makeDeps());
    try {
      const { status } = await requestJson(port, "/domains/does-not-exist/check", { method: "POST" });
      assert.equal(status, 404);
    } finally {
      await close();
    }
  });

  it("PATCH /domains/:id pauses and resumes monitoring (RF-022)", async () => {
    const { port, close } = await startApp(makeDeps());
    try {
      const created = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      assert.equal(created.body.monitoringState, "ACTIVE");

      const paused = await patchJson(port, `/domains/${created.body.id}`, { monitoringState: "PAUSED" });
      assert.equal(paused.status, 200);
      assert.equal(paused.body.monitoringState, "PAUSED");

      const resumed = await patchJson(port, `/domains/${created.body.id}`, { monitoringState: "ACTIVE" });
      assert.equal(resumed.status, 200);
      assert.equal(resumed.body.monitoringState, "ACTIVE");
    } finally {
      await close();
    }
  });

  it("PATCH /domains/:id rejects invalid monitoring states", async () => {
    const { port, close } = await startApp(makeDeps());
    try {
      const created = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      const { status, body } = await patchJson(port, `/domains/${created.body.id}`, { monitoringState: "STOPPED" });
      assert.equal(status, 400);
      assert.equal(body.error, "invalid_monitoring_state");
    } finally {
      await close();
    }
  });

  it("PATCH /domains/:id returns 404 for an unknown watch", async () => {
    const { port, close } = await startApp(makeDeps());
    try {
      const { status } = await patchJson(port, "/domains/does-not-exist", { monitoringState: "PAUSED" });
      assert.equal(status, 404);
    } finally {
      await close();
    }
  });

  it("DELETE /domains/:id removes monitoring (RF-023)", async () => {
    const { port, close } = await startApp(makeDeps());
    try {
      const created = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      const { status } = await requestJson(port, `/domains/${created.body.id}`, { method: "DELETE" });
      assert.equal(status, 204);
      const after = await getJson(port, `/domains/${created.body.id}`);
      assert.equal(after.status, 404);
    } finally {
      await close();
    }
  });

  it("DELETE /domains/:id returns 404 for an unknown watch", async () => {
    const { port, close } = await startApp(makeDeps());
    try {
      const { status } = await requestJson(port, "/domains/does-not-exist", { method: "DELETE" });
      assert.equal(status, 404);
    } finally {
      await close();
    }
  });
});

describe("dashboard notifications route (LEX-27)", () => {
  it("GET /domains/:id/notifications exposes dashboard notifications (RF-020)", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const notifications = new SqliteNotificationRepository(db);
    const events = new SqliteDomainEventRepository(db);
    const watches = new SqliteDomainWatchRepository(db);
    const deps = makeDeps({
      notifications,
      watches,
      events,
      jobs: new SqliteScheduledJobRepository(db),
    });
    const { port, close } = await startApp(deps);
    try {
      const created = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      assert.equal(created.status, 201);
      const watch = watches.findByDomain("domainhunter.com.br");
      assert.ok(watch);

      const event = events.create({
        domainWatchId: watch.id,
        type: "DOMAIN_AVAILABLE",
        source: "isavail",
        sourceVersion: "isavail@v1",
        occurredAt: FIXED_NOW,
        previousValue: "REGISTERED",
        newValue: "AVAILABLE",
        evidenceJson: "{}",
        priority: "CRITICAL",
      });
      notifications.create({
        domainWatchId: watch.id,
        domainEventId: event.id,
        channel: "dashboard",
        priority: "CRITICAL",
        dedupKey: "dedup-dashboard-1",
        status: "SENT",
      });

      const { status, body } = await getJson(port, `/domains/${watch.id}/notifications`);
      assert.equal(status, 200);
      assert.equal(body.notifications.length, 1);
      assert.equal(body.notifications[0].channel, "dashboard");
      assert.equal(body.notifications[0].status, "SENT");
    } finally {
      await close();
    }
  });

  it("GET /domains/:id/notifications returns 404 for an unknown watch", async () => {
    const { port, close } = await startApp(makeDeps());
    try {
      const { status } = await getJson(port, "/domains/does-not-exist/notifications");
      assert.equal(status, 404);
    } finally {
      await close();
    }
  });
});

describe("dashboard notifications panel routes (LEX-28)", () => {
  it("GET /notifications lists dashboard notifications with domain + event type (RF-020)", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const notifications = new SqliteNotificationRepository(db);
    const events = new SqliteDomainEventRepository(db);
    const watches = new SqliteDomainWatchRepository(db);
    const deps = makeDeps({ notifications, watches, events, jobs: new SqliteScheduledJobRepository(db) });
    const { port, close } = await startApp(deps);
    try {
      const created = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      assert.equal(created.status, 201);
      const watch = watches.findByDomain("domainhunter.com.br");
      assert.ok(watch);
      const event = events.create({
        domainWatchId: watch.id,
        type: "DOMAIN_AVAILABLE",
        source: "isavail",
        sourceVersion: "isavail@v1",
        occurredAt: FIXED_NOW,
        previousValue: "REGISTERED",
        newValue: "AVAILABLE",
        evidenceJson: "{}",
        priority: "CRITICAL",
      });
      notifications.create({
        domainWatchId: watch.id,
        domainEventId: event.id,
        channel: "dashboard",
        priority: "CRITICAL",
        dedupKey: "dashboard-panel-1",
        status: "SENT",
      });

      const { status, body } = await getJson(port, "/notifications");
      assert.equal(status, 200);
      assert.equal(body.notifications.length, 1);
      assert.equal(body.notifications[0].domain, "domainhunter.com.br");
      assert.equal(body.notifications[0].eventType, "DOMAIN_AVAILABLE");
      assert.equal(body.notifications[0].priority, "CRITICAL");
      assert.equal(body.notifications[0].readAt, null);
    } finally {
      await close();
    }
  });

  it("POST /notifications/:id/read marks a dashboard notification as read (RF-020)", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const notifications = new SqliteNotificationRepository(db);
    const events = new SqliteDomainEventRepository(db);
    const watches = new SqliteDomainWatchRepository(db);
    const deps = makeDeps({ notifications, watches, events, jobs: new SqliteScheduledJobRepository(db) });
    const { port, close } = await startApp(deps);
    try {
      const created = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      assert.equal(created.status, 201);
      const watch = watches.findByDomain("domainhunter.com.br");
      assert.ok(watch);
      const event = events.create({
        domainWatchId: watch.id,
        type: "DOMAIN_AVAILABLE",
        source: "isavail",
        sourceVersion: "isavail@v1",
        occurredAt: FIXED_NOW,
        previousValue: "REGISTERED",
        newValue: "AVAILABLE",
        evidenceJson: "{}",
        priority: "CRITICAL",
      });
      const notification = notifications.create({
        domainWatchId: watch.id,
        domainEventId: event.id,
        channel: "dashboard",
        priority: "CRITICAL",
        dedupKey: "dashboard-read-1",
        status: "SENT",
      });

      const { status, body } = await postJson(port, `/notifications/${notification.id}/read`, {});
      assert.equal(status, 200);
      assert.ok(body.readAt);
      assert.equal(notifications.findById(notification.id)?.readAt, body.readAt);
    } finally {
      await close();
    }
  });

  it("POST /notifications/clear removes dashboard notifications (RF-020)", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const notifications = new SqliteNotificationRepository(db);
    const events = new SqliteDomainEventRepository(db);
    const watches = new SqliteDomainWatchRepository(db);
    const deps = makeDeps({ notifications, watches, events, jobs: new SqliteScheduledJobRepository(db) });
    const { port, close } = await startApp(deps);
    try {
      const created = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      assert.equal(created.status, 201);
      const watch = watches.findByDomain("domainhunter.com.br");
      assert.ok(watch);
      const event = events.create({
        domainWatchId: watch.id,
        type: "DOMAIN_AVAILABLE",
        source: "isavail",
        sourceVersion: "isavail@v1",
        occurredAt: FIXED_NOW,
        previousValue: "REGISTERED",
        newValue: "AVAILABLE",
        evidenceJson: "{}",
        priority: "CRITICAL",
      });
      notifications.create({
        domainWatchId: watch.id,
        domainEventId: event.id,
        channel: "dashboard",
        priority: "CRITICAL",
        dedupKey: "dashboard-clear-1",
        status: "SENT",
      });

      const { status, body } = await postJson(port, "/notifications/clear", {});
      assert.equal(status, 200);
      assert.equal(body.cleared, 1);
      assert.equal(notifications.findByChannel("dashboard").length, 0);
    } finally {
      await close();
    }
  });
});

describe("notification settings routes (RF-021, LEX-28)", () => {
  it("GET /settings returns defaults when unset", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const settings = new SqliteNotificationSettingsRepository(db);
    const { port, close } = await startApp(makeDeps({ settings }));
    try {
      const { status, body } = await getJson(port, "/settings");
      assert.equal(status, 200);
      assert.equal(body.notificationEmail, null);
      assert.equal(body.expirationNoticeDays, 90);
      assert.deepEqual(body.expirationNoticeDaysList, [90, 30, 7, 2]);
    } finally {
      await close();
    }
  });

  it("PUT /settings persists email and antecedent (RF-021)", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const settings = new SqliteNotificationSettingsRepository(db);
    const { port, close } = await startApp(makeDeps({ settings }));
    try {
      const { status, body } = await putJson(port, "/settings", {
        notificationEmail: "alertas@domainhunter.local",
        expirationNoticeDays: [7, 60, 30],
      });
      assert.equal(status, 200);
      assert.equal(body.notificationEmail, "alertas@domainhunter.local");
      assert.equal(body.expirationNoticeDays, 60);
      assert.deepEqual(body.expirationNoticeDaysList, [60, 30, 7]);

      const reread = await getJson(port, "/settings");
      assert.equal(reread.body.notificationEmail, "alertas@domainhunter.local");
      assert.equal(reread.body.expirationNoticeDays, 60);
      assert.deepEqual(reread.body.expirationNoticeDaysList, [60, 30, 7]);
    } finally {
      await close();
    }
  });

  it("PUT /settings rejects an invalid antecedent", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const settings = new SqliteNotificationSettingsRepository(db);
    const { port, close } = await startApp(makeDeps({ settings }));
    try {
      const { status } = await putJson(port, "/settings", { expirationNoticeDays: 0 });
      assert.equal(status, 400);
      for (const bad of [[], [7, 7], [0, 5], ["7"], Array.from({ length: 11 }, (_, i) => i + 1)]) {
        const r = await putJson(port, "/settings", { expirationNoticeDays: bad });
        assert.equal(r.status, 400, JSON.stringify(bad));
      }
    } finally {
      await close();
    }
  });

  it("PUT /settings accepts the legacy single integer as a one-item list", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const settings = new SqliteNotificationSettingsRepository(db);
    const { port, close } = await startApp(makeDeps({ settings }));
    try {
      const { status, body } = await putJson(port, "/settings", { expirationNoticeDays: 30 });
      assert.equal(status, 200);
      assert.equal(body.expirationNoticeDays, 30);
      assert.deepEqual(body.expirationNoticeDaysList, [30]);
    } finally {
      await close();
    }
  });

  it("PUT /settings accepts expirationNoticeDaysList and lets it win over expirationNoticeDays", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const settings = new SqliteNotificationSettingsRepository(db);
    const { port, close } = await startApp(makeDeps({ settings }));
    try {
      const only = await putJson(port, "/settings", { expirationNoticeDaysList: [10, 45] });
      assert.equal(only.status, 200);
      assert.equal(only.body.expirationNoticeDays, 45);
      assert.deepEqual(only.body.expirationNoticeDaysList, [45, 10]);

      const both = await putJson(port, "/settings", { expirationNoticeDays: 99, expirationNoticeDaysList: [20, 5] });
      assert.equal(both.status, 200);
      assert.equal(both.body.expirationNoticeDays, 20);
      assert.deepEqual(both.body.expirationNoticeDaysList, [20, 5]);

      const bad = await putJson(port, "/settings", { expirationNoticeDaysList: 30 });
      assert.equal(bad.status, 400);
    } finally {
      await close();
    }
  });
});

describe("GET /calendar.ics", () => {
  function seed() {
    const db = createInMemoryDatabase();
    migrate(db);
    const watches = new SqliteDomainWatchRepository(db);
    const settings = new SqliteNotificationSettingsRepository(db);
    const releaseProcesses = new SqliteReleaseProcessRepository(db);
    const process = releaseProcesses.create({
      sourceReference: "ref-1",
      startAt: null,
      endAt: null,
      candidatureWindowEndAt: null,
      rawJson: null,
      candidatureWindowStartAt: "2026-10-01T00:00:00.000Z",
      publicationAt: "2026-10-20T00:00:00.000Z",
      status: "CANDIDATURE_OPEN",
      source: "registro.br",
      collectedAt: FIXED_NOW,
    });
    const base = { userId: null, status: "REGISTERED", priority: "HIGH", nextCheckAt: FIXED_NOW } as const;
    const a = watches.create({ ...base, domain: "a.com.br", expirationAt: "2026-09-10T00:00:00.000Z", releaseProcessId: process.id });
    const b = watches.create({ ...base, domain: "b.com.br", expirationAt: "2026-11-10T00:00:00.000Z" });
    const gone = watches.create({ ...base, domain: "removido.com.br", expirationAt: "2026-12-10T00:00:00.000Z" });
    watches.delete(gone.id);
    return { watches, settings, releaseProcesses, a, b };
  }

  it("serves text/calendar with active domains and alarms from settings", async () => {
    const { watches, settings, releaseProcesses, a, b } = seed();
    settings.update({ expirationNoticeDays: [14] });
    const { port, close } = await startApp(makeDeps({ watches, settings, releaseProcesses }));
    try {
      const res = await fetch(`http://127.0.0.1:${port}/calendar.ics`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "text/calendar; charset=utf-8");
      const body = await res.text();
      assert.ok(body.startsWith("BEGIN:VCALENDAR\r\n"));
      assert.match(body, new RegExp(`UID:${a.id}-expiracao@domainhunter`));
      assert.match(body, new RegExp(`UID:${b.id}-expiracao@domainhunter`));
      assert.match(body, new RegExp(`UID:${a.id}-liberacao-publicacao@domainhunter`));
      assert.match(body, /TRIGGER:-P14D/);
      assert.equal(body.includes("removido.com.br"), false);
    } finally {
      await close();
    }
  });

  it("?domain=<id> limits to one domain and 404s for unknown ids", async () => {
    const { watches, settings, releaseProcesses, a, b } = seed();
    const { port, close } = await startApp(makeDeps({ watches, settings, releaseProcesses }));
    try {
      const res = await fetch(`http://127.0.0.1:${port}/calendar.ics?domain=${a.id}`);
      assert.equal(res.status, 200);
      const body = await res.text();
      assert.match(body, /a\.com\.br/);
      assert.equal(body.includes(b.id), false);
      const missing = await fetch(`http://127.0.0.1:${port}/calendar.ics?domain=nope`);
      assert.equal(missing.status, 404);
    } finally {
      await close();
    }
  });
});

describe("GET /events.rss e /metrics", () => {
  function seed() {
    const db = createInMemoryDatabase();
    migrate(db);
    const watches = new SqliteDomainWatchRepository(db);
    const events = new SqliteDomainEventRepository(db);
    const base = { userId: null, status: "REGISTERED", priority: "HIGH", nextCheckAt: FIXED_NOW } as const;
    const a = watches.create({ ...base, domain: "a.com.br" });
    const b = watches.create({ ...base, domain: "b.com.br" });
    const mk = (id: string, type: string, at: string, newValue: string | null = null) =>
      events.create({
        domainWatchId: id, type: type as never, source: "system", sourceVersion: "1", occurredAt: at,
        previousValue: null, newValue, evidenceJson: "{}", priority: null,
      });
    mk(a.id, "DOMAIN_AVAILABLE", "2026-08-01T00:00:00.000Z", "a&b<c>\"d\"");
    mk(a.id, "CHECK_SUCCEEDED", "2026-08-02T00:00:00.000Z");
    mk(b.id, "DOMAIN_RENEWED", "2026-08-03T00:00:00.000Z");
    return { db, watches, events, a, b };
  }

  it("serves RSS with the right content type, escaping and base URL", async () => {
    const { db, watches, events, a } = seed();
    const { port, close } = await startApp(
      makeDeps({ watches, events, eventFeed: new SqliteEventFeedRepository(db), publicUrl: "https://painel.exemplo" }),
    );
    try {
      const res = await fetch(`http://127.0.0.1:${port}/events.rss`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "application/rss+xml; charset=utf-8");
      const body = await res.text();
      assert.equal((body.match(/<item>/g) ?? []).length, 2);
      assert.equal(body.includes("Consulta bem-sucedida"), false);
      assert.match(body, /a&amp;b&lt;c&gt;&quot;d&quot;/);
      assert.match(body, new RegExp(`<link>https://painel\\.exemplo/domains/${a.id}</link>`));

      const one = await (await fetch(`http://127.0.0.1:${port}/events.rss?domain=${a.id}`)).text();
      assert.equal((one.match(/<item>/g) ?? []).length, 1);
      const missing = await fetch(`http://127.0.0.1:${port}/events.rss?domain=nope`);
      assert.equal(missing.status, 404);
    } finally {
      await close();
    }
  });

  it("serves Prometheus text with HELP/TYPE", async () => {
    const { db, watches, events } = seed();
    const { port, close } = await startApp(
      makeDeps({ watches, events, metrics: new SqliteMetricsRepository(db), version: "9.9.9" }),
    );
    try {
      const res = await fetch(`http://127.0.0.1:${port}/metrics`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "text/plain; version=0.0.4; charset=utf-8");
      const body = await res.text();
      assert.match(body, /# TYPE domainhunter_domains gauge/);
      assert.match(body, /^domainhunter_domains\{status="REGISTERED"\} 2$/m);
      assert.match(body, /^domainhunter_events_total\{type="DOMAIN_AVAILABLE"\} 1$/m);
      assert.match(body, /^domainhunter_build_info\{version="9\.9\.9"\} 1$/m);
    } finally {
      await close();
    }
  });
});

describe("GET /domains/:id/changes", () => {
  function depsWithSnapshots() {
    const db = createInMemoryDatabase();
    migrate(db);
    const snapshots = new SqliteDomainSnapshotRepository(db);
    const deps = makeDeps({
      watches: new SqliteDomainWatchRepository(db),
      events: new SqliteDomainEventRepository(db),
      jobs: new SqliteScheduledJobRepository(db),
      snapshots,
    });
    return { deps, snapshots };
  }

  const snap = (owner: string) => ({
    exists: true,
    owner,
    ownerId: null,
    createdAt: null,
    changedAt: null,
    expiresAt: "2027-01-01T00:00:00.000Z",
    status: [],
    nameServers: ["a.ns.com.br"],
  });

  it("retorna vazio após o cadastro (primeiro instantâneo, sem histórico) e 404 para domínio desconhecido", async () => {
    const { deps, snapshots } = depsWithSnapshots();
    const { port, close } = await startApp(deps);
    try {
      const created = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      const { status, body } = await getJson(port, `/domains/${created.body.id}/changes`);
      assert.equal(status, 200);
      assert.deepEqual(body.changes, []);
      assert.ok(snapshots.findByDomainWatchId(created.body.id).length >= 1);
      assert.equal((await getJson(port, "/domains/nao-existe/changes")).status, 404);
    } finally {
      await close();
    }
  });

  it("lista as mudanças mais novas primeiro, respeita limit e valida o limite", async () => {
    const { deps, snapshots } = depsWithSnapshots();
    const { port, close } = await startApp(deps);
    try {
      const created = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      const id = created.body.id as string;
      snapshots.record(id, "whois", snap("A"), "2030-01-01T00:00:00.000Z");
      snapshots.record(id, "whois", snap("B"), "2030-01-02T00:00:00.000Z");
      snapshots.record(id, "whois", snap("C"), "2030-01-03T00:00:00.000Z");
      const all = await getJson(port, `/domains/${id}/changes`);
      assert.equal(all.status, 200);
      assert.deepEqual(
        all.body.changes.slice(0, 2).map((c: any) => [c.observedAt, c.source, c.changes[0].campo, c.changes[0].antes, c.changes[0].depois]),
        [
          ["2030-01-03T00:00:00.000Z", "whois", "owner", "B", "C"],
          ["2030-01-02T00:00:00.000Z", "whois", "owner", "A", "B"],
        ],
      );
      const one = await getJson(port, `/domains/${id}/changes?limit=1`);
      assert.equal(one.body.changes.length, 1);
      for (const bad of ["0", "101", "abc", "-1", "1.5"]) {
        const res = await getJson(port, `/domains/${id}/changes?limit=${bad}`);
        assert.equal(res.status, 400, bad);
        assert.equal(res.body.error, "invalid_limit");
      }
    } finally {
      await close();
    }
  });

  it("sem repositório de instantâneos devolve lista vazia", async () => {
    const { port, close } = await startApp(makeDeps());
    try {
      const created = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      const res = await getJson(port, `/domains/${created.body.id}/changes`);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.changes, []);
    } finally {
      await close();
    }
  });
});

describe("GET /domains/:id/ssl", () => {
  const cert = (fingerprint: string, validTo: string, authorized = true) => ({
    fingerprint, issuer: "CN=R3", subject: "CN=domainhunter.com.br", sans: ["domainhunter.com.br"],
    validFrom: "2029-01-01T00:00:00.000Z", validTo, authorized,
    authorizationError: authorized ? null : "DEPTH_ZERO_SELF_SIGNED_CERT",
  });
  function depsWithSsl(enabled: boolean) {
    const db = createInMemoryDatabase();
    migrate(db);
    const sslSnapshots = new SqliteSslSnapshotRepository(db);
    const deps = makeDeps({
      watches: new SqliteDomainWatchRepository(db),
      events: new SqliteDomainEventRepository(db),
      jobs: new SqliteScheduledJobRepository(db),
      sslSnapshots,
      sslMonitor: () => ({ enabled, intervalHours: 12 }),
      clock: () => "2030-01-10T00:00:00.000Z",
    });
    return { deps, sslSnapshots };
  }

  it("desligado e sem dados: enabled=false, current=null; 404 para desconhecido; exige leitura", async () => {
    const { deps } = depsWithSsl(false);
    const { port, close } = await startApp(deps);
    try {
      const created = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      const { status, body } = await getJson(port, `/domains/${created.body.id}/ssl`);
      assert.equal(status, 200);
      assert.equal(body.enabled, false);
      assert.equal(body.current, null);
      assert.deepEqual(body.history, []);
      assert.equal((await getJson(port, "/domains/nao-existe/ssl")).status, 404);
    } finally {
      await close();
    }
  });

  it("devolve certificado atual com estado e dias restantes, histórico e valida limit", async () => {
    const { deps, sslSnapshots } = depsWithSsl(true);
    const { port, close } = await startApp(deps);
    try {
      const created = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      const id = created.body.id as string;
      sslSnapshots.record(id, cert("AA", "2030-03-01T00:00:00.000Z"), "2030-01-01T00:00:00.000Z");
      sslSnapshots.record(id, cert("BB", "2030-01-15T00:00:00.000Z"), "2030-01-05T00:00:00.000Z");
      const res = await getJson(port, `/domains/${id}/ssl`);
      assert.equal(res.body.enabled, true);
      assert.equal(res.body.intervalHours, 12);
      assert.equal(res.body.current.state, "expiring");
      assert.equal(res.body.current.daysRemaining, 5);
      assert.equal(res.body.current.certificate.fingerprint, "BB");
      assert.deepEqual(res.body.history.map((h: any) => [h.fingerprint, h.state]), [["BB", "expiring"], ["AA", "valid"]]);
      assert.equal((await getJson(port, `/domains/${id}/ssl?limit=1`)).body.history.length, 1);
      for (const bad of ["0", "51", "abc"]) {
        const bad400 = await getJson(port, `/domains/${id}/ssl?limit=${bad}`);
        assert.equal(bad400.status, 400, bad);
        assert.equal(bad400.body.error, "invalid_limit");
      }
      sslSnapshots.record(id, null, "2030-01-09T00:00:00.000Z");
      const none = await getJson(port, `/domains/${id}/ssl`);
      assert.equal(none.body.current.state, "none");
      assert.equal(none.body.current.certificate, null);
      assert.equal(none.body.current.daysRemaining, null);
    } finally {
      await close();
    }
  });
});

describe("GET /domains/:id/dns", () => {
  function depsWithDns(enabled: boolean) {
    const db = createInMemoryDatabase();
    migrate(db);
    const dnsSnapshots = new SqliteDnsSnapshotRepository(db);
    const deps = makeDeps({
      watches: new SqliteDomainWatchRepository(db),
      events: new SqliteDomainEventRepository(db),
      jobs: new SqliteScheduledJobRepository(db),
      dnsSnapshots,
      dnsMonitor: () => ({ enabled, intervalHours: 12 }),
    });
    return { deps, dnsSnapshots };
  }
  const rec = (a: string[]) => ({ A: a, AAAA: [], MX: [], NS: ["a.ns"], TXT: [], CNAME: [] });

  it("desligado e sem dados: enabled=false, current=null, histórico vazio; 404 para desconhecido", async () => {
    const { deps } = depsWithDns(false);
    const { port, close } = await startApp(deps);
    try {
      const created = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      const { status, body } = await getJson(port, `/domains/${created.body.id}/dns`);
      assert.equal(status, 200);
      assert.equal(body.enabled, false);
      assert.equal(body.current, null);
      assert.deepEqual(body.history, []);
      assert.equal((await getJson(port, "/domains/nao-existe/dns")).status, 404);
    } finally {
      await close();
    }
  });

  it("devolve o instantâneo atual e o histórico (mais novo primeiro), respeita limit de 1 a 50", async () => {
    const { deps, dnsSnapshots } = depsWithDns(true);
    const { port, close } = await startApp(deps);
    try {
      const created = await postJson(port, "/domains", { domain: "domainhunter.com.br" });
      const id = created.body.id as string;
      dnsSnapshots.record(id, rec(["1.1.1.1"]), "2030-01-01T00:00:00.000Z");
      dnsSnapshots.record(id, rec(["2.2.2.2"]), "2030-01-02T00:00:00.000Z");
      dnsSnapshots.record(id, rec(["3.3.3.3"]), "2030-01-03T00:00:00.000Z");
      const all = await getJson(port, `/domains/${id}/dns`);
      assert.equal(all.body.enabled, true);
      assert.equal(all.body.intervalHours, 12);
      assert.deepEqual(all.body.current.records.A, ["3.3.3.3"]);
      assert.equal(all.body.current.observedAt, "2030-01-03T00:00:00.000Z");
      assert.deepEqual(all.body.history.map((h: any) => [h.observedAt, h.changes[0].tipo, h.changes[0].adicionados]), [
        ["2030-01-03T00:00:00.000Z", "A", ["3.3.3.3"]],
        ["2030-01-02T00:00:00.000Z", "A", ["2.2.2.2"]],
      ]);
      assert.equal((await getJson(port, `/domains/${id}/dns?limit=1`)).body.history.length, 1);
      assert.equal((await getJson(port, `/domains/${id}/dns?limit=50`)).status, 200);
      for (const bad of ["0", "51", "abc", "-1", "1.5"]) {
        const res = await getJson(port, `/domains/${id}/dns?limit=${bad}`);
        assert.equal(res.status, 400, bad);
        assert.equal(res.body.error, "invalid_limit");
      }
    } finally {
      await close();
    }
  });
});
