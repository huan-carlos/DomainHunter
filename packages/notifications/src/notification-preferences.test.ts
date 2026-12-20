import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import {
  createInMemoryDatabase,
  migrate,
  SqliteDomainEventRepository,
  SqliteDomainWatchRepository,
  SqliteNotificationPreferenceRepository,
  SqliteNotificationRepository,
  type DomainEvent,
  type DomainWatch,
  type WatchPriority,
} from "@domainhunter/domain-core";
import { createNotificationService } from "./notification-service.ts";
import { InMemoryEmailProvider } from "./mock-email-provider.ts";
import type { WebhookProvider } from "./webhook-providers.ts";

const NOW = "2026-08-11T12:00:00.000Z";

function seed(db: DatabaseSync, priority: WatchPriority, domain = "exemplo.com.br"): { watch: DomainWatch; event: DomainEvent } {
  const watch = new SqliteDomainWatchRepository(db).create({
    domain, userId: null, status: "AVAILABLE", priority, nextCheckAt: NOW,
  });
  const event = new SqliteDomainEventRepository(db).create({
    domainWatchId: watch.id, type: "DOMAIN_RENEWED", source: "rdap", sourceVersion: "v1",
    occurredAt: NOW, previousValue: null, newValue: null, evidenceJson: "{}", priority,
  });
  return { watch, event };
}

const ntfy: WebhookProvider = { channel: "ntfy", send: async () => {} };

function make(db: DatabaseSync) {
  return createNotificationService({
    notifications: new SqliteNotificationRepository(db),
    events: new SqliteDomainEventRepository(db),
    watches: new SqliteDomainWatchRepository(db),
    preferences: new SqliteNotificationPreferenceRepository(db),
    email: new InMemoryEmailProvider(),
    emailTo: "u@e.com",
    webhooks: [ntfy],
    clock: () => NOW,
  });
}

describe("notification service honours preferences", () => {
  let db: DatabaseSync;
  beforeEach(() => {
    db = createInMemoryDatabase();
    migrate(db);
  });

  it("keeps current behavior without rules", () => {
    const { watch, event } = seed(db, "MEDIUM");
    const channels = make(db).processEvent(watch, event).map((n) => n.channel).sort();
    assert.deepEqual(channels, ["dashboard", "email", "ntfy"]);
  });

  it("a global rule disables one channel", () => {
    const { watch, event } = seed(db, "MEDIUM");
    new SqliteNotificationPreferenceRepository(db).replaceGlobal([
      { eventType: "DOMAIN_RENEWED", channel: "email", enabled: false },
    ]);
    const channels = make(db).processEvent(watch, event).map((n) => n.channel).sort();
    assert.deepEqual(channels, ["dashboard", "ntfy"]);
  });

  it("a domain rule overrides the global one", () => {
    const { watch, event } = seed(db, "MEDIUM");
    const prefs = new SqliteNotificationPreferenceRepository(db);
    prefs.replaceGlobal([{ eventType: "DOMAIN_RENEWED", channel: "ntfy", enabled: false }]);
    prefs.replaceForDomain(watch.id, [{ eventType: "DOMAIN_RENEWED", channel: "ntfy", enabled: true }]);
    const channels = make(db).processEvent(watch, event).map((n) => n.channel);
    assert.ok(channels.includes("ntfy"));
  });

  it("an event with no enabled channel creates no notification but stays in the timeline", () => {
    const { watch, event } = seed(db, "MEDIUM");
    const prefs = new SqliteNotificationPreferenceRepository(db);
    prefs.replaceGlobal(
      (["dashboard", "email", "ntfy"] as const).map((channel) => ({ eventType: "DOMAIN_RENEWED" as const, channel, enabled: false })),
    );
    assert.deepEqual(make(db).processEvent(watch, event), []);
    const timeline = new SqliteDomainEventRepository(db).findById(event.id);
    assert.ok(timeline);
  });

  it("never disables the panel for a HIGH event", () => {
    const { watch, event } = seed(db, "HIGH");
    new SqliteNotificationPreferenceRepository(db).replaceGlobal(
      (["dashboard", "email", "ntfy"] as const).map((channel) => ({ eventType: "DOMAIN_RENEWED" as const, channel, enabled: false })),
    );
    const channels = make(db).processEvent(watch, event).map((n) => n.channel);
    assert.deepEqual(channels, ["dashboard"]);
  });
});
