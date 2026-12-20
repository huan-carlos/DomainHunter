import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createInMemoryDatabase, migrate } from "../db/connection.ts";
import { SqliteDomainEventRepository } from "../repositories/domain-event-repository.ts";
import { SqliteDomainWatchRepository } from "../repositories/domain-watch-repository.ts";
import { SqliteNotificationSettingsRepository } from "../repositories/notification-settings-repository.ts";
import { createInitialCheckService } from "./initial-check-service.ts";

function setup(expiresAt: string, clockRef: { now: string }) {
  const db = createInMemoryDatabase();
  migrate(db);
  const watches = new SqliteDomainWatchRepository(db);
  const events = new SqliteDomainEventRepository(db);
  const settings = new SqliteNotificationSettingsRepository(db);
  const watch = watches.create({
    domain: "exemplo.com.br",
    userId: null,
    status: "UNKNOWN",
    priority: "LOW",
    nextCheckAt: clockRef.now,
  });
  const service = createInitialCheckService({ watches, events, settings, clock: () => clockRef.now });
  const providers = {
    whois: async () =>
      ({
        sourceVersion: "whois-client@v1",
        domain: "exemplo.com.br",
        exists: true,
        owner: "Fulano",
        ownerId: null,
        createdAt: null,
        changedAt: null,
        expiresAt,
        status: [],
        nameServers: [],
        raw: "",
        queriedAt: clockRef.now,
      }) as never,
  };
  const approaching = () =>
    events
      .findByDomainWatchId(watch.id, 100)
      .filter((e) => e.type === "DOMAIN_APPROACHING_EXPIRATION")
      .map((e) => (JSON.parse(e.evidenceJson) as { noticeDays: number }).noticeDays);
  return { service, providers, watch, approaching };
}

describe("approaching-expiration notices end to end", () => {
  it("emits once per lead time across repeated checks", async () => {
    const clock = { now: "2026-08-11T00:00:00.000Z" };
    const { service, providers, watch, approaching } = setup("2026-09-01T00:00:00.000Z", clock); // 21 days
    await service.run({ watchId: watch.id, providers });
    assert.deepEqual(approaching(), [30]);
    clock.now = "2026-08-12T00:00:00.000Z";
    await service.run({ watchId: watch.id, providers });
    assert.deepEqual(approaching(), [30]);
    clock.now = "2026-08-26T00:00:00.000Z"; // 6 days left
    await service.run({ watchId: watch.id, providers });
    assert.deepEqual([...approaching()].sort((a, b) => b - a), [30, 7]);
  });
});
