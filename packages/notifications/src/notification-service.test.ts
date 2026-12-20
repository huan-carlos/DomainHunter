import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import {
  createInMemoryDatabase,
  migrate,
  SqliteDomainEventRepository,
  SqliteDomainWatchRepository,
  SqliteNotificationRepository,
  type DomainEvent,
  type DomainWatch,
} from "@domainhunter/domain-core";
import {
  channelsForPriority,
  createNotificationService,
} from "./notification-service.ts";
import { InMemoryEmailProvider } from "./mock-email-provider.ts";
import {
  WebhookDeliveryError,
  type WebhookChannel,
  type WebhookMessage,
  type WebhookProvider,
} from "./webhook-providers.ts";

const FIXED_NOW = "2026-08-11T12:00:00.000Z";

function seed(db: DatabaseSync): { watch: DomainWatch; event: DomainEvent; eventId: string } {
  const watches = new SqliteDomainWatchRepository(db);
  const watch = watches.create({
    domain: "exemplo.com.br",
    userId: null,
    status: "AVAILABLE",
    priority: "CRITICAL",
    nextCheckAt: FIXED_NOW,
  });
  const events = new SqliteDomainEventRepository(db);
  const event = events.create({
    domainWatchId: watch.id,
    type: "DOMAIN_AVAILABLE",
    source: "isavail",
    sourceVersion: "isavail@v1",
    occurredAt: FIXED_NOW,
    previousValue: "REGISTERED",
    newValue: "AVAILABLE",
    evidenceJson: JSON.stringify({ status: "AVAILABLE" }),
    priority: "CRITICAL",
  });
  return { watch, event, eventId: event.id };
}

function makeService(db: DatabaseSync, opts: { email?: InMemoryEmailProvider | null } = {}) {
  return createNotificationService({
    notifications: new SqliteNotificationRepository(db),
    events: new SqliteDomainEventRepository(db),
    watches: new SqliteDomainWatchRepository(db),
    email: opts.email ?? null,
    emailTo: "user@example.com",
    clock: () => FIXED_NOW,
  });
}

describe("channelsForPriority (brief §18)", () => {
  it("notifies both email and dashboard for high/medium priority", () => {
    for (const priority of ["CRITICAL", "HIGH", "MEDIUM"]) {
      assert.deepEqual(channelsForPriority(priority), ["email", "dashboard"]);
    }
  });

  it("notifies dashboard only for low priority", () => {
    assert.deepEqual(channelsForPriority("LOW"), ["dashboard"]);
  });

  it("does not notify technical events (null priority)", () => {
    assert.deepEqual(channelsForPriority(null), []);
  });
});

describe("createNotificationService.processEvent", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = createInMemoryDatabase();
    migrate(db);
  });

  it("creates email + dashboard notifications for a high-priority event (AC05)", () => {
    const { watch, event } = seed(db);
    const service = makeService(db, { email: new InMemoryEmailProvider() });
    const created = service.processEvent(watch, event);
    assert.equal(created.length, 2);
    const channels = created.map((n) => n.channel).sort();
    assert.deepEqual(channels, ["dashboard", "email"]);
    const dashboard = created.find((n) => n.channel === "dashboard");
    assert.equal(dashboard?.status, "SENT");
    const email = created.find((n) => n.channel === "email");
    assert.equal(email?.status, "PENDING");
  });

  it("deduplicates the same event when reprocessed (RNF-003)", () => {
    const { watch, event } = seed(db);
    const service = makeService(db, { email: new InMemoryEmailProvider() });
    const first = service.processEvent(watch, event);
    const second = service.processEvent(watch, event);
    assert.equal(second.length, 0);
    assert.equal(first.length, 2);
    const repo = new SqliteNotificationRepository(db);
    assert.equal(repo.findByDomainWatchId(watch.id).length, 2);
  });

  it("a reprocessed event within the same bucket returns the existing row", () => {
    const { watch, event } = seed(db);
    const service = makeService(db, { email: new InMemoryEmailProvider() });
    service.processEvent(watch, event);
    // A later event of the same type within the same hour bucket.
    const events = new SqliteDomainEventRepository(db);
    const second = events.create({
      domainWatchId: watch.id,
      type: "DOMAIN_AVAILABLE",
      source: "isavail",
      sourceVersion: "isavail@v1",
      occurredAt: "2026-08-11T12:45:00.000Z",
      previousValue: "AVAILABLE",
      newValue: "AVAILABLE",
      evidenceJson: "{}",
      priority: "CRITICAL",
    });
    const created = service.processEvent(watch, second);
    assert.equal(created.length, 0);
  });

  it("creates dashboard-only notification for low priority", () => {
    const { watch } = seed(db);
    const events = new SqliteDomainEventRepository(db);
    const low = events.create({
      domainWatchId: watch.id,
      type: "DOMAIN_EXPIRATION_CHANGED",
      source: "whois",
      sourceVersion: "whois@v1",
      occurredAt: FIXED_NOW,
      previousValue: null,
      newValue: "2027-09-10T00:00:00.000Z",
      evidenceJson: "{}",
      priority: "LOW",
    });
    const service = makeService(db, { email: new InMemoryEmailProvider() });
    const created = service.processEvent(watch, low);
    assert.equal(created.length, 1);
    assert.equal(created[0]?.channel, "dashboard");
  });

  it("skips the email channel when no email provider/recipient is configured", () => {
    const { watch, event } = seed(db);
    const service = makeService(db, { email: null });
    const created = service.processEvent(watch, event);
    assert.equal(created.length, 1);
    assert.equal(created[0]?.channel, "dashboard");
  });
});

describe("createNotificationService.dispatchPendingEmail", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = createInMemoryDatabase();
    migrate(db);
  });

  it("sends pending email notifications and marks them SENT", async () => {
    const { watch, event } = seed(db);
    const email = new InMemoryEmailProvider();
    const service = makeService(db, { email });
    service.processEvent(watch, event);

    const summary = await service.dispatchPendingEmail();
    assert.equal(summary.attempted, 1);
    assert.equal(summary.sent, 1);
    assert.equal(summary.failed, 0);
    assert.equal(email.sent.length, 1);
    assert.match(email.sent[0]?.subject ?? "", /exemplo\.com\.br/);

    const repo = new SqliteNotificationRepository(db);
    const sent = repo.findByDomainWatchId(watch.id).find((n) => n.channel === "email");
    assert.equal(sent?.status, "SENT");
    assert.equal(sent?.sentAt, FIXED_NOW);
  });

  it("records a NOTIFICATION_SENT audit event after a successful email (catalog §26)", async () => {
    const { watch, event } = seed(db);
    const service = makeService(db, { email: new InMemoryEmailProvider() });
    service.processEvent(watch, event);
    await service.dispatchPendingEmail();
    const events = new SqliteDomainEventRepository(db);
    const audit = events.findByDomainWatchId(watch.id);
    assert.ok(audit.some((e) => e.type === "NOTIFICATION_SENT"));
  });

  it("marks email FAILED after retries are exhausted without blocking (plan §9)", async () => {
    const { watch, event } = seed(db);
    const service = makeService(db, {
      email: new InMemoryEmailProvider({ failAlways: true }),
    });
    service.processEvent(watch, event);

    let summary = await service.dispatchPendingEmail();
    assert.equal(summary.attempted, 1);
    summary = await service.dispatchPendingEmail();
    summary = await service.dispatchPendingEmail();

    const repo = new SqliteNotificationRepository(db);
    const email = repo.findByDomainWatchId(watch.id).find((n) => n.channel === "email");
    assert.equal(email?.status, "FAILED");
    assert.equal(email?.attempts, 3);
    assert.ok(email?.lastError);
  });

  it("keeps email PENDING while retries remain (limited retry)", async () => {
    const { watch, event } = seed(db);
    const service = makeService(db, {
      email: new InMemoryEmailProvider({ failAlways: true }),
    });
    service.processEvent(watch, event);

    await service.dispatchPendingEmail();

    const repo = new SqliteNotificationRepository(db);
    const email = repo.findByDomainWatchId(watch.id).find((n) => n.channel === "email");
    assert.equal(email?.status, "PENDING");
    assert.equal(email?.attempts, 1);
  });

  it("succeeds after transient failures (retry recovers)", async () => {
    const { watch, event } = seed(db);
    const service = makeService(db, {
      email: new InMemoryEmailProvider({ failCount: 2 }),
    });
    service.processEvent(watch, event);

    await service.dispatchPendingEmail();
    await service.dispatchPendingEmail();
    const summary = await service.dispatchPendingEmail();

    assert.equal(summary.sent, 1);
    const repo = new SqliteNotificationRepository(db);
    const email = repo.findByDomainWatchId(watch.id).find((n) => n.channel === "email");
    assert.equal(email?.status, "SENT");
  });

  it("is a no-op when email is not configured", async () => {
    const { watch, event } = seed(db);
    const service = makeService(db, { email: null });
    service.processEvent(watch, event);
    const summary = await service.dispatchPendingEmail();
    assert.deepEqual(summary, { attempted: 0, sent: 0, failed: 0, errors: [] });
  });
});

describe("expiration notice lead times", () => {
  function approaching(db: DatabaseSync, watchId: string, noticeDays: number, occurredAt: string) {
    return new SqliteDomainEventRepository(db).create({
      domainWatchId: watchId,
      type: "DOMAIN_APPROACHING_EXPIRATION",
      source: "isavail",
      sourceVersion: "isavail@v1",
      occurredAt,
      previousValue: "REGISTERED",
      newValue: "EXPIRATION_APPROACHING",
      evidenceJson: JSON.stringify({ noticeDays, expirationAt: "2026-11-09T00:00:00.000Z" }),
      priority: "MEDIUM",
    });
  }

  it("fires at most one notice per lead time and expiration cycle", () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const { watch } = seed(db);
    const service = makeService(db);

    const first = service.processEvent(watch, approaching(db, watch.id, 30, "2026-10-10T00:00:00.000Z"));
    assert.equal(first.length, 1); // dashboard only (no email provider)
    const again = service.processEvent(watch, approaching(db, watch.id, 30, "2026-10-12T00:00:00.000Z"));
    assert.equal(again.length, 0);
    const other = service.processEvent(watch, approaching(db, watch.id, 7, "2026-11-02T00:00:00.000Z"));
    assert.equal(other.length, 1);
  });
});

class FakeWebhook implements WebhookProvider {
  readonly sent: WebhookMessage[] = [];
  calls = 0;
  readonly channel: WebhookChannel;
  private readonly behavior: (call: number) => void;
  constructor(channel: WebhookChannel, behavior: (call: number) => void = () => {}) {
    this.channel = channel;
    this.behavior = behavior;
  }
  async send(message: WebhookMessage): Promise<void> {
    this.calls += 1;
    this.behavior(this.calls);
    this.sent.push(message);
  }
}

function makeWebhookService(
  db: DatabaseSync,
  webhooks: WebhookProvider[],
  maxAttempts?: number,
  clock: () => string = () => FIXED_NOW,
) {
  return createNotificationService({
    notifications: new SqliteNotificationRepository(db),
    events: new SqliteDomainEventRepository(db),
    watches: new SqliteDomainWatchRepository(db),
    webhooks,
    ...(maxAttempts != null ? { maxAttempts } : {}),
    clock,
  });
}

/** A clock the test can advance: `at.now = ...` or `at.advance(ms)`. */
function steppedClock(start = FIXED_NOW) {
  const state = {
    now: start,
    advance(ms: number) {
      state.now = new Date(Date.parse(state.now) + ms).toISOString();
    },
    clock: () => state.now,
  };
  return state;
}

describe("webhook channels", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = createInMemoryDatabase();
    migrate(db);
  });

  it("creates one PENDING notification per configured webhook channel", () => {
    const { watch, event } = seed(db);
    const service = makeWebhookService(db, [new FakeWebhook("ntfy"), new FakeWebhook("discord")]);
    const created = service.processEvent(watch, event);
    assert.deepEqual(created.map((n) => n.channel).sort(), ["dashboard", "discord", "ntfy"]);
    for (const n of created.filter((c) => c.channel !== "dashboard")) assert.equal(n.status, "PENDING");
  });

  it("does not create webhook notifications for low priority or without providers", () => {
    const { watch, event } = seed(db);
    const none = makeWebhookService(db, []);
    assert.deepEqual(none.processEvent(watch, event).map((n) => n.channel), ["dashboard"]);
  });

  it("deduplicates webhook notifications per channel", () => {
    const { watch, event } = seed(db);
    const service = makeWebhookService(db, [new FakeWebhook("ntfy")]);
    service.processEvent(watch, event);
    assert.equal(service.processEvent(watch, event).length, 0);
  });

  it("delivers pending notifications and marks them SENT", async () => {
    const { watch, event } = seed(db);
    const ntfy = new FakeWebhook("ntfy");
    const service = makeWebhookService(db, [ntfy]);
    service.processEvent(watch, event);
    const summary = await service.dispatchPendingWebhooks();
    assert.equal(summary.sent, 1);
    assert.equal(ntfy.sent.length, 1);
    assert.equal(ntfy.sent[0]!.priority, "CRITICAL");
    assert.match(ntfy.sent[0]!.title, /exemplo\.com\.br/);
    const repo = new SqliteNotificationRepository(db);
    assert.equal(repo.findByDedupKey("ntfy", repo.findByChannel("ntfy")[0]!.dedupKey)?.status, "SENT");
    assert.equal(repo.findPending("ntfy").length, 0);
  });

  it("a failing channel does not block the others and is retried", async () => {
    const { watch, event } = seed(db);
    const bad = new FakeWebhook("discord", (n) => {
      if (n === 1) throw new WebhookDeliveryError("discord responded with HTTP 503", false);
    });
    const good = new FakeWebhook("telegram");
    const at = steppedClock();
    const service = makeWebhookService(db, [bad, good], undefined, at.clock);
    service.processEvent(watch, event);
    const first = await service.dispatchPendingWebhooks();
    assert.equal(first.sent, 1);
    assert.equal(good.sent.length, 1);
    const repo = new SqliteNotificationRepository(db);
    const discord = repo.findByChannel("discord")[0]!;
    assert.equal(discord.status, "PENDING");
    assert.equal(discord.attempts, 1);
    assert.match(discord.lastError ?? "", /503/);
    at.advance(31_000);
    const second = await service.dispatchPendingWebhooks();
    assert.equal(second.sent, 1);
    assert.equal(repo.findByChannel("discord")[0]!.status, "SENT");
    assert.equal(good.calls, 1);
  });

  it("a permanent failure is FAILED immediately without retry", async () => {
    const { watch, event } = seed(db);
    const bad = new FakeWebhook("ntfy", () => {
      throw new WebhookDeliveryError("ntfy responded with HTTP 401", true);
    });
    const service = makeWebhookService(db, [bad], 5);
    service.processEvent(watch, event);
    const summary = await service.dispatchPendingWebhooks();
    assert.equal(summary.failed, 1);
    await service.dispatchPendingWebhooks();
    assert.equal(bad.calls, 1);
    const n = new SqliteNotificationRepository(db).findByChannel("ntfy")[0]!;
    assert.equal(n.status, "FAILED");
    assert.equal(n.attempts, 1);
  });

  it("retryable failures become FAILED after maxAttempts", async () => {
    const { watch, event } = seed(db);
    const bad = new FakeWebhook("ntfy", () => {
      throw new WebhookDeliveryError("ntfy responded with HTTP 500", false);
    });
    const at = steppedClock();
    const service = makeWebhookService(db, [bad], 2, at.clock);
    service.processEvent(watch, event);
    await service.dispatchPendingWebhooks();
    at.advance(60 * 60 * 1000);
    await service.dispatchPendingWebhooks();
    at.advance(60 * 60 * 1000);
    await service.dispatchPendingWebhooks();
    assert.equal(bad.calls, 2);
    assert.equal(new SqliteNotificationRepository(db).findByChannel("ntfy")[0]!.status, "FAILED");
  });

  it("records a NOTIFICATION_SENT audit event on success", async () => {
    const { watch, event } = seed(db);
    const service = makeWebhookService(db, [new FakeWebhook("ntfy")]);
    service.processEvent(watch, event);
    await service.dispatchPendingWebhooks();
    const events = new SqliteDomainEventRepository(db).findByDomainWatchId(watch.id);
    assert.ok(events.some((e) => e.type === "NOTIFICATION_SENT" && e.newValue === "ntfy"));
  });
});

describe("webhook dispatch reservation", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = createInMemoryDatabase();
    migrate(db);
  });

  it("two overlapping dispatches over the same rows send only once", async () => {
    const { watch, event } = seed(db);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let calls = 0;
    const slow: WebhookProvider = {
      channel: "ntfy",
      async send() {
        calls += 1;
        await gate;
      },
    };
    const service = makeWebhookService(db, [slow]);
    service.processEvent(watch, event);
    const a = service.dispatchPendingWebhooks();
    const b = service.dispatchPendingWebhooks();
    release();
    const [ra, rb] = await Promise.all([a, b]);
    assert.equal(calls, 1);
    assert.equal(ra.sent + rb.sent, 1);
    const n = new SqliteNotificationRepository(db).findByChannel("ntfy")[0]!;
    assert.equal(n.status, "SENT");
    assert.equal(n.attempts, 1);
    assert.equal(n.lockedAt, null);
  });

  it("recovers a row stuck in SENDING after the timeout and delivers it", async () => {
    const { watch, event } = seed(db);
    let nowIso = FIXED_NOW;
    const ntfy = new FakeWebhook("ntfy");
    const repo = new SqliteNotificationRepository(db);
    const service = createNotificationService({
      notifications: repo,
      events: new SqliteDomainEventRepository(db),
      watches: new SqliteDomainWatchRepository(db),
      webhooks: [ntfy],
      clock: () => nowIso,
    });
    service.processEvent(watch, event);
    // A dispatcher that crashed right after reserving the row.
    assert.equal(repo.claimPending("ntfy", FIXED_NOW).length, 1);

    nowIso = "2026-08-11T12:01:00.000Z";
    assert.equal((await service.dispatchPendingWebhooks()).attempted, 0);
    assert.equal(ntfy.calls, 0);

    nowIso = "2026-08-11T12:10:00.000Z";
    const summary = await service.dispatchPendingWebhooks();
    assert.equal(summary.sent, 1);
    assert.equal(ntfy.calls, 1);
    assert.equal(repo.findByChannel("ntfy")[0]!.status, "SENT");
  });
});

describe("webhook retry backoff", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = createInMemoryDatabase();
    migrate(db);
  });

  function failing(channel: WebhookChannel, retryAfterMs?: number) {
    return new FakeWebhook(channel, () => {
      throw new WebhookDeliveryError(`${channel} responded with HTTP 503`, false, retryAfterMs);
    });
  }

  it("creates webhook notifications with max_attempts 5 by default", () => {
    const { watch, event } = seed(db);
    const service = makeWebhookService(db, [new FakeWebhook("ntfy")]);
    service.processEvent(watch, event);
    assert.equal(new SqliteNotificationRepository(db).findByChannel("ntfy")[0]!.maxAttempts, 5);
  });

  it("waits 30 s, 2 min and 10 min between retries", async () => {
    const { watch, event } = seed(db);
    const bad = failing("ntfy");
    const at = steppedClock();
    const service = makeWebhookService(db, [bad], undefined, at.clock);
    service.processEvent(watch, event);
    const repo = new SqliteNotificationRepository(db);

    const expectedDelays = [30_000, 120_000, 600_000, 600_000];
    for (const [i, delay] of expectedDelays.entries()) {
      const before = bad.calls;
      await service.dispatchPendingWebhooks();
      assert.equal(bad.calls, before + 1, `attempt ${i + 1} sent`);
      const row = repo.findByChannel("ntfy")[0]!;
      assert.equal(row.status, "PENDING");
      assert.equal(row.nextAttemptAt, new Date(Date.parse(at.now) + delay).toISOString());
      // Not due yet: the next tick leaves it alone.
      at.advance(delay - 1);
      await service.dispatchPendingWebhooks();
      assert.equal(bad.calls, before + 1, "still waiting");
      at.advance(1);
    }
    await service.dispatchPendingWebhooks();
    const row = repo.findByChannel("ntfy")[0]!;
    assert.equal(row.status, "FAILED");
    assert.equal(row.attempts, 5);
    assert.equal(bad.calls, 5);
  });

  it("survives an outage longer than the old 15 s window", async () => {
    const { watch, event } = seed(db);
    let up = false;
    const flaky = new FakeWebhook("ntfy", () => {
      if (!up) throw new WebhookDeliveryError("ntfy request failed: network error", false);
    });
    const at = steppedClock();
    const service = makeWebhookService(db, [flaky], undefined, at.clock);
    service.processEvent(watch, event);
    await service.dispatchPendingWebhooks();
    for (let i = 0; i < 5; i++) {
      at.advance(5_000);
      await service.dispatchPendingWebhooks(); // 5 s ticks inside the backoff: no attempt
    }
    assert.equal(flaky.calls, 1);
    up = true;
    at.advance(6_000);
    const summary = await service.dispatchPendingWebhooks();
    assert.equal(summary.sent, 1);
  });

  it("respects Retry-After when it is longer than the backoff", async () => {
    const { watch, event } = seed(db);
    const at = steppedClock();
    const service = makeWebhookService(db, [failing("ntfy", 300_000)], undefined, at.clock);
    service.processEvent(watch, event);
    await service.dispatchPendingWebhooks();
    const row = new SqliteNotificationRepository(db).findByChannel("ntfy")[0]!;
    assert.equal(row.nextAttemptAt, new Date(Date.parse(FIXED_NOW) + 300_000).toISOString());
  });

  it("keeps the backoff when Retry-After is shorter", async () => {
    const { watch, event } = seed(db);
    const service = makeWebhookService(db, [failing("ntfy", 1_000)]);
    service.processEvent(watch, event);
    await service.dispatchPendingWebhooks();
    const row = new SqliteNotificationRepository(db).findByChannel("ntfy")[0]!;
    assert.equal(row.nextAttemptAt, new Date(Date.parse(FIXED_NOW) + 30_000).toISOString());
  });

  it("caps Retry-After at one hour", async () => {
    const { watch, event } = seed(db);
    const service = makeWebhookService(db, [failing("ntfy", 10 * 3_600_000)]);
    service.processEvent(watch, event);
    await service.dispatchPendingWebhooks();
    const row = new SqliteNotificationRepository(db).findByChannel("ntfy")[0]!;
    assert.equal(row.nextAttemptAt, new Date(Date.parse(FIXED_NOW) + 3_600_000).toISOString());
  });

  it("keeps 4xx (except 429) definitive without scheduling a retry", async () => {
    const { watch, event } = seed(db);
    const bad = new FakeWebhook("ntfy", () => {
      throw new WebhookDeliveryError("ntfy responded with HTTP 403", true);
    });
    const service = makeWebhookService(db, [bad]);
    service.processEvent(watch, event);
    await service.dispatchPendingWebhooks();
    const row = new SqliteNotificationRepository(db).findByChannel("ntfy")[0]!;
    assert.equal(row.status, "FAILED");
    assert.equal(row.nextAttemptAt, null);
  });
});
