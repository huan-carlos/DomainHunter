import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Versioned schema migrations, tracked with `PRAGMA user_version`.
 * Each migration must be idempotent: databases created before versioning
 * existed have user_version 0 but already contain the baseline schema.
 */
export interface Migration {
  version: number;
  name: string;
  up(db: DatabaseSync): void;
}

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return cols.some((c) => c.name === column);
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "baseline",
    // schema.sql is written with IF NOT EXISTS, so it is safe on legacy databases.
    up: (db) => db.exec(readFileSync(join(here, "schema.sql"), "utf8")),
  },
  {
    version: 2,
    name: "notification_settings_notice_days_list",
    up: (db) => {
      if (!hasColumn(db, "notification_settings", "expiration_notice_days_list")) {
        db.exec(
          "ALTER TABLE notification_settings ADD COLUMN expiration_notice_days_list TEXT NOT NULL DEFAULT '90,30,7,2'",
        );
        // Carry the legacy single lead time over as a one-item list.
        db.exec(
          "UPDATE notification_settings SET expiration_notice_days_list = CAST(expiration_notice_days AS TEXT)",
        );
      }
    },
  },
  {
    version: 3,
    name: "domain_notes_and_tags",
    up: (db) => {
      if (!hasColumn(db, "domain_watches", "notes")) {
        db.exec("ALTER TABLE domain_watches ADD COLUMN notes TEXT");
      }
      db.exec(`CREATE TABLE IF NOT EXISTS tags (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE
      )`);
      db.exec(`CREATE TABLE IF NOT EXISTS domain_watch_tags (
        domain_watch_id TEXT NOT NULL REFERENCES domain_watches(id) ON DELETE CASCADE,
        tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        PRIMARY KEY (domain_watch_id, tag_id)
      )`);
      db.exec("CREATE INDEX IF NOT EXISTS idx_domain_watch_tags_tag ON domain_watch_tags(tag_id)");
    },
  },
  {
    version: 4,
    name: "notification_preferences",
    up: (db) => {
      db.exec(`CREATE TABLE IF NOT EXISTS notification_preferences (
        id TEXT PRIMARY KEY,
        domain_watch_id TEXT REFERENCES domain_watches(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        channel TEXT NOT NULL,
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
      )`);
      // NULL domain_watch_id (global default) must also be unique, and plain
      // UNIQUE treats NULLs as distinct, so index the COALESCEd value.
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_notification_preferences_scope
        ON notification_preferences(COALESCE(domain_watch_id, ''), event_type, channel)`);
    },
  },
  {
    version: 5,
    name: "domain_watch_priority_manual",
    up: (db) => {
      if (!hasColumn(db, "domain_watches", "priority_manual")) {
        db.exec("ALTER TABLE domain_watches ADD COLUMN priority_manual INTEGER NOT NULL DEFAULT 0");
      }
    },
  },
  {
    version: 6,
    name: "notification_dispatch_reservation_and_backoff",
    up: (db) => {
      if (!hasColumn(db, "notifications", "locked_at")) {
        db.exec("ALTER TABLE notifications ADD COLUMN locked_at TEXT");
      }
      if (!hasColumn(db, "notifications", "next_attempt_at")) {
        db.exec("ALTER TABLE notifications ADD COLUMN next_attempt_at TEXT");
      }
    },
  },
  {
    version: 7,
    name: "api_tokens",
    up: (db) => {
      db.exec(`CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('read', 'write')),
  created_at TEXT NOT NULL,
  expires_at TEXT,
  last_used_at TEXT,
  revoked_at TEXT
)`);
    },
  },
  {
    version: 8,
    name: "domain_snapshots",
    up: (db) => {
      db.exec(`CREATE TABLE IF NOT EXISTS domain_snapshots (
  id TEXT PRIMARY KEY,
  domain_watch_id TEXT NOT NULL REFERENCES domain_watches(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('whois', 'rdap')),
  snapshot_json TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  created_at TEXT NOT NULL
)`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_domain_snapshots_watch
        ON domain_snapshots(domain_watch_id, observed_at)`);
    },
  },
  {
    version: 9,
    name: "weekly_digest",
    up: (db) => {
      db.exec(`CREATE TABLE IF NOT EXISTS weekly_digests (
  week_key TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('SENDING', 'PENDING', 'SENT', 'FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  locked_at TEXT,
  next_attempt_at TEXT,
  last_error TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL
)`);
      db.exec(`CREATE TABLE IF NOT EXISTS digest_requests (
  id TEXT PRIMARY KEY,
  requested_at TEXT NOT NULL,
  claimed_at TEXT
)`);
    },
  },
  {
    version: 10,
    name: "dns_snapshots",
    up: (db) => {
      db.exec(`CREATE TABLE IF NOT EXISTS dns_snapshots (
  id TEXT PRIMARY KEY,
  domain_watch_id TEXT NOT NULL REFERENCES domain_watches(id) ON DELETE CASCADE,
  records_json TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  created_at TEXT NOT NULL
)`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_dns_snapshots_watch
        ON dns_snapshots(domain_watch_id, observed_at)`);
    },
  },
  {
    version: 11,
    name: "ssl_snapshots",
    up: (db) => {
      // fingerprint NULL = "sem certificado" (domínio sem HTTPS).
      db.exec(`CREATE TABLE IF NOT EXISTS ssl_snapshots (
  id TEXT PRIMARY KEY,
  domain_watch_id TEXT NOT NULL REFERENCES domain_watches(id) ON DELETE CASCADE,
  fingerprint TEXT,
  issuer TEXT,
  subject TEXT,
  sans_json TEXT,
  valid_from TEXT,
  valid_to TEXT,
  authorized INTEGER CHECK (authorized IN (0, 1)),
  authorization_error TEXT,
  observed_at TEXT NOT NULL,
  created_at TEXT NOT NULL
)`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_ssl_snapshots_watch
        ON ssl_snapshots(domain_watch_id, observed_at)`);
    },
  },
  {
    version: 12,
    name: "app_settings",
    up: (db) => {
      // Sobrescritas de configuração feitas na tela. Nunca guarda segredos
      // (a camada de aplicação só aceita chaves do registro, sem segredos).
      db.exec(`CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
    },
  },
];

function currentVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return Number(row.user_version);
}

/** Apply every pending migration in order, each inside its own transaction. */
export function runMigrations(
  db: DatabaseSync,
  migrations: readonly Migration[] = MIGRATIONS,
): void {
  const applied = currentVersion(db);
  for (const migration of migrations) {
    if (migration.version <= applied) continue;
    db.exec("BEGIN");
    try {
      migration.up(db);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}
