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
