import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { createInMemoryDatabase, migrate } from "../db/connection.ts";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  SqliteNotificationSettingsRepository,
} from "./notification-settings-repository.ts";

describe("SqliteNotificationSettingsRepository", () => {
  let db: DatabaseSync;
  let repo: SqliteNotificationSettingsRepository;

  beforeEach(() => {
    db = createInMemoryDatabase();
    migrate(db);
    repo = new SqliteNotificationSettingsRepository(db);
  });

  it("returns defaults when unset (RF-021)", () => {
    const settings = repo.get();
    assert.equal(settings.id, "default");
    assert.equal(settings.notificationEmail, DEFAULT_NOTIFICATION_SETTINGS.notificationEmail);
    assert.deepEqual(settings.expirationNoticeDays, [90, 30, 7, 2]);
  });

  it("persists email and antecedent (RF-021)", () => {
    const updated = repo.update({
      notificationEmail: "alertas@domainhunter.local",
      expirationNoticeDays: [30, 10],
    });
    assert.equal(updated.notificationEmail, "alertas@domainhunter.local");
    assert.deepEqual(updated.expirationNoticeDays, [30, 10]);

    const reread = repo.get();
    assert.equal(reread.notificationEmail, "alertas@domainhunter.local");
    assert.deepEqual(reread.expirationNoticeDays, [30, 10]);
  });

  it("updates a single field without losing the others", () => {
    repo.update({ expirationNoticeDays: [15] });
    const reread = repo.get();
    assert.deepEqual(reread.expirationNoticeDays, [15]);
    assert.equal(reread.notificationEmail, DEFAULT_NOTIFICATION_SETTINGS.notificationEmail);
  });
});

describe("legacy settings migration", () => {
  it("turns the old single lead time into a one-item list", async () => {
    const { readFileSync } = await import("node:fs");
    const { runMigrations } = await import("../db/migrations.ts");
    const legacy = createInMemoryDatabase();
    legacy.exec(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
    legacy
      .prepare(
        "INSERT INTO notification_settings (id, notification_email, expiration_notice_days, updated_at) VALUES ('default', NULL, 20, 'x')",
      )
      .run();
    runMigrations(legacy);
    const repo = new SqliteNotificationSettingsRepository(legacy);
    assert.deepEqual(repo.get().expirationNoticeDays, [20]);
  });
});
