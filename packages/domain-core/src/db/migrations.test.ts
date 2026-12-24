import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInMemoryDatabase } from "./connection.ts";
import { MIGRATIONS, runMigrations } from "./migrations.ts";

const here = dirname(fileURLToPath(import.meta.url));

function userVersion(db: ReturnType<typeof createInMemoryDatabase>): number {
  return Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
}

function columns(db: ReturnType<typeof createInMemoryDatabase>, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
}

function schemaSnapshot(db: ReturnType<typeof createInMemoryDatabase>): string[] {
  return (
    db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all() as {
      type: string;
      name: string;
    }[]
  ).map((r) => `${r.type}:${r.name}`);
}

describe("migrations", () => {
  it("are ordered with strictly increasing versions starting at 1", () => {
    MIGRATIONS.forEach((m, i) => assert.equal(m.version, i + 1));
  });

  it("brings a new database to the latest version", () => {
    const db = createInMemoryDatabase();
    runMigrations(db);
    assert.equal(userVersion(db), MIGRATIONS.length);
    assert.ok(columns(db, "notification_settings").includes("expiration_notice_days_list"));
    assert.ok(columns(db, "domain_watches").includes("priority_manual"));
    assert.ok(columns(db, "notifications").includes("locked_at"));
    assert.ok(columns(db, "notifications").includes("next_attempt_at"));
  });

  it("migrates a legacy database (schema.sql only) without losing data", () => {
    const db = createInMemoryDatabase();
    db.exec(readFileSync(join(here, "schema.sql"), "utf8"));
    assert.equal(userVersion(db), 0);
    db.prepare(
      "INSERT INTO notification_settings (id, notification_email, expiration_notice_days, updated_at) VALUES ('default', 'a@b.com', 30, '2026-01-01T00:00:00.000Z')",
    ).run();
    db.prepare(
      "INSERT INTO domain_watches (id, domain, status, priority, created_at, next_check_at) VALUES ('w1', 'exemplo.com.br', 'REGISTERED', 'LOW', 'x', 'y')",
    ).run();

    runMigrations(db);

    assert.equal(userVersion(db), MIGRATIONS.length);
    const row = db.prepare("SELECT * FROM notification_settings WHERE id = 'default'").get() as Record<string, unknown>;
    assert.equal(row.notification_email, "a@b.com");
    assert.equal(row.expiration_notice_days_list, "30");
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM domain_watches").get() as { n: number }).n, 1);
  });

  it("legacy and new databases end in the same schema", () => {
    const legacy = createInMemoryDatabase();
    legacy.exec(readFileSync(join(here, "schema.sql"), "utf8"));
    runMigrations(legacy);
    const fresh = createInMemoryDatabase();
    runMigrations(fresh);
    assert.deepEqual(schemaSnapshot(legacy), schemaSnapshot(fresh));
    assert.deepEqual(columns(legacy, "notification_settings"), columns(fresh, "notification_settings"));
  });

  it("migration 3 adds notes, tags and domain_watch_tags to legacy and new databases", () => {
    const legacy = createInMemoryDatabase();
    legacy.exec(readFileSync(join(here, "schema.sql"), "utf8"));
    runMigrations(legacy);
    const fresh = createInMemoryDatabase();
    runMigrations(fresh);
    for (const db of [legacy, fresh]) {
      assert.ok(columns(db, "domain_watches").includes("notes"));
      assert.deepEqual(columns(db, "tags"), ["id", "name"]);
      assert.deepEqual(columns(db, "domain_watch_tags"), ["domain_watch_id", "tag_id"]);
    }
    assert.deepEqual(columns(legacy, "domain_watches"), columns(fresh, "domain_watches"));
    fresh.prepare("INSERT INTO tags (id, name) VALUES ('1', 'Abc')").run();
    assert.throws(() => fresh.prepare("INSERT INTO tags (id, name) VALUES ('2', 'aBC')").run());
  });

  it("migration 7 creates api_tokens in legacy and new databases", () => {
    const legacy = createInMemoryDatabase();
    legacy.exec(readFileSync(join(here, "schema.sql"), "utf8"));
    runMigrations(legacy);
    const fresh = createInMemoryDatabase();
    runMigrations(fresh);
    const expected = [
      "id", "name", "token_hash", "token_prefix", "scope",
      "created_at", "expires_at", "last_used_at", "revoked_at",
    ];
    for (const db of [legacy, fresh]) {
      assert.deepEqual(columns(db, "api_tokens"), expected);
      assert.ok(MIGRATIONS.some((m) => m.version === 7));
      const ins = (id: string, hash: string, scope: string) =>
        db.prepare(
          "INSERT INTO api_tokens (id, name, token_hash, token_prefix, scope, created_at) VALUES (?, 'n', ?, 'dh_abcde', ?, 'x')",
        ).run(id, hash, scope);
      ins("1", "h1", "read");
      assert.throws(() => ins("2", "h1", "write"), "token_hash must be unique");
      assert.throws(() => ins("3", "h3", "admin"), "scope is restricted");
    }
  });

  it("migration 9 creates weekly_digests and digest_requests in legacy and new databases", () => {
    const legacy = createInMemoryDatabase();
    legacy.exec(readFileSync(join(here, "schema.sql"), "utf8"));
    runMigrations(legacy);
    const fresh = createInMemoryDatabase();
    runMigrations(fresh);
    for (const db of [legacy, fresh]) {
      assert.deepEqual(columns(db, "weekly_digests"), [
        "week_key", "status", "attempts", "locked_at", "next_attempt_at", "last_error", "sent_at", "created_at",
      ]);
      assert.deepEqual(columns(db, "digest_requests"), ["id", "requested_at", "claimed_at"]);
      db.prepare("INSERT INTO weekly_digests (week_key, status, created_at) VALUES ('2026-W33', 'SENT', 'x')").run();
      assert.throws(() =>
        db.prepare("INSERT INTO weekly_digests (week_key, status, created_at) VALUES ('2026-W33', 'SENT', 'x')").run(),
      );
      assert.throws(() =>
        db.prepare("INSERT INTO weekly_digests (week_key, status, created_at) VALUES ('2026-W34', 'BOGUS', 'x')").run(),
      );
    }
  });

  it("migration 10 creates dns_snapshots in legacy and new databases", () => {
    const legacy = createInMemoryDatabase();
    legacy.exec(readFileSync(join(here, "schema.sql"), "utf8"));
    runMigrations(legacy);
    const fresh = createInMemoryDatabase();
    runMigrations(fresh);
    for (const db of [legacy, fresh]) {
      assert.deepEqual(columns(db, "dns_snapshots"), [
        "id", "domain_watch_id", "records_json", "observed_at", "created_at",
      ]);
      const indexes = (db.prepare("PRAGMA index_list(dns_snapshots)").all() as { name: string }[]).map((i) => i.name);
      assert.ok(indexes.includes("idx_dns_snapshots_watch"));
    }
  });

  it("migration 11 creates ssl_snapshots in legacy and new databases", () => {
    const legacy = createInMemoryDatabase();
    legacy.exec(readFileSync(join(here, "schema.sql"), "utf8"));
    runMigrations(legacy);
    const fresh = createInMemoryDatabase();
    runMigrations(fresh);
    for (const db of [legacy, fresh]) {
      assert.deepEqual(columns(db, "ssl_snapshots"), [
        "id", "domain_watch_id", "fingerprint", "issuer", "subject", "sans_json", "valid_from", "valid_to",
        "authorized", "authorization_error", "observed_at", "created_at",
      ]);
      const indexes = (db.prepare("PRAGMA index_list(ssl_snapshots)").all() as { name: string }[]).map((i) => i.name);
      assert.ok(indexes.includes("idx_ssl_snapshots_watch"));
      assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 12);
    }
  });

  it("is idempotent when run twice", () => {
    const db = createInMemoryDatabase();
    runMigrations(db);
    const before = schemaSnapshot(db);
    runMigrations(db);
    assert.equal(userVersion(db), MIGRATIONS.length);
    assert.deepEqual(schemaSnapshot(db), before);
  });

  it("rolls back a failing migration and keeps the version", () => {
    const db = createInMemoryDatabase();
    const bad = [
      { version: 1, name: "ok", up: (d: typeof db) => d.exec("CREATE TABLE t1 (id TEXT)") },
      {
        version: 2,
        name: "boom",
        up: (d: typeof db) => {
          d.exec("CREATE TABLE t2 (id TEXT)");
          throw new Error("boom");
        },
      },
    ];
    assert.throws(() => runMigrations(db, bad), /boom/);
    assert.equal(userVersion(db), 1);
    const names = schemaSnapshot(db);
    assert.ok(names.includes("table:t1"));
    assert.ok(!names.includes("table:t2"));
  });
});

describe("migração 12 (app_settings)", () => {
  it("cria a tabela app_settings com chave primária", () => {
    const db = createInMemoryDatabase();
    runMigrations(db);
    const cols = (db.prepare("PRAGMA table_info(app_settings)").all() as { name: string; pk: number }[]).map(
      (c) => `${c.name}:${c.pk}`,
    );
    assert.deepEqual(cols, ["key:1", "value:0", "updated_at:0"]);
    assert.ok(MIGRATIONS.some((m) => m.version === 12 && m.name === "app_settings"));
  });
});
