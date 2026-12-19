import type { DatabaseSync } from "node:sqlite";
import type { DomainEventType } from "../entities/domain-event.ts";
import type { NotificationChannel } from "../entities/notification.ts";
import { uuidv7 } from "../uuid.ts";
import type { PreferenceRule } from "./preferences.ts";

export interface PreferenceInput {
  eventType: DomainEventType;
  channel: NotificationChannel;
  enabled: boolean;
}

export interface NotificationPreferenceRepository {
  listGlobal(): PreferenceRule[];
  listForDomain(domainWatchId: string): PreferenceRule[];
  /** Global plus the domain's own rules (input of `resolvePreference`). */
  rulesFor(domainWatchId: string): PreferenceRule[];
  /** Replaces the whole set of global rules. */
  replaceGlobal(rules: readonly PreferenceInput[]): void;
  /** Replaces the whole set of overrides of a domain. */
  replaceForDomain(domainWatchId: string, rules: readonly PreferenceInput[]): void;
  /** Removes every override of a domain (back to the global default). */
  clearForDomain(domainWatchId: string): void;
  /** Applies one rule to many domains (upsert). */
  upsertMany(domainWatchIds: readonly string[], rule: PreferenceInput): void;
}

interface Row {
  domain_watch_id: string | null;
  event_type: string;
  channel: string;
  enabled: number;
}

function toRule(row: Row): PreferenceRule {
  return {
    domainWatchId: row.domain_watch_id,
    eventType: row.event_type as DomainEventType,
    channel: row.channel as NotificationChannel,
    enabled: row.enabled === 1,
  };
}

export class SqliteNotificationPreferenceRepository implements NotificationPreferenceRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  listGlobal(): PreferenceRule[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM notification_preferences WHERE domain_watch_id IS NULL ORDER BY event_type, channel",
      )
      .all() as unknown as Row[];
    return rows.map(toRule);
  }

  listForDomain(domainWatchId: string): PreferenceRule[] {
    const rows = this.db
      .prepare("SELECT * FROM notification_preferences WHERE domain_watch_id = ? ORDER BY event_type, channel")
      .all(domainWatchId) as unknown as Row[];
    return rows.map(toRule);
  }

  rulesFor(domainWatchId: string): PreferenceRule[] {
    return [...this.listGlobal(), ...this.listForDomain(domainWatchId)];
  }

  replaceGlobal(rules: readonly PreferenceInput[]): void {
    this.replace(null, rules);
  }

  replaceForDomain(domainWatchId: string, rules: readonly PreferenceInput[]): void {
    this.replace(domainWatchId, rules);
  }

  clearForDomain(domainWatchId: string): void {
    this.db.prepare("DELETE FROM notification_preferences WHERE domain_watch_id = ?").run(domainWatchId);
  }

  upsertMany(domainWatchIds: readonly string[], rule: PreferenceInput): void {
    this.transaction(() => {
      for (const id of domainWatchIds) this.upsert(id, rule);
    });
  }

  private upsert(domainWatchId: string | null, rule: PreferenceInput): void {
    this.db
      .prepare(
        `INSERT INTO notification_preferences (id, domain_watch_id, event_type, channel, enabled)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (COALESCE(domain_watch_id, ''), event_type, channel) DO UPDATE SET enabled = excluded.enabled`,
      )
      .run(uuidv7(), domainWatchId, rule.eventType, rule.channel, rule.enabled ? 1 : 0);
  }

  private replace(domainWatchId: string | null, rules: readonly PreferenceInput[]): void {
    this.transaction(() => {
      if (domainWatchId === null) {
        this.db.prepare("DELETE FROM notification_preferences WHERE domain_watch_id IS NULL").run();
      } else {
        this.clearForDomain(domainWatchId);
      }
      for (const rule of rules) this.upsert(domainWatchId, rule);
    });
  }

  private transaction(fn: () => void): void {
    this.db.exec("BEGIN");
    try {
      fn();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
