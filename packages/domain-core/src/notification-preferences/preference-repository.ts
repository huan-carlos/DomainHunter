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
  /**
   * Replaces the set of global rules. With `channels`, only the rules of those
   * channels are replaced; rules of other (inactive) channels are preserved.
   */
  replaceGlobal(rules: readonly PreferenceInput[], channels?: readonly NotificationChannel[]): void;
  /** Same as `replaceGlobal`, for the overrides of one domain. */
  replaceForDomain(
    domainWatchId: string,
    rules: readonly PreferenceInput[],
    channels?: readonly NotificationChannel[],
  ): void;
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

  replaceGlobal(rules: readonly PreferenceInput[], channels?: readonly NotificationChannel[]): void {
    this.replace(null, rules, channels);
  }

  replaceForDomain(
    domainWatchId: string,
    rules: readonly PreferenceInput[],
    channels?: readonly NotificationChannel[],
  ): void {
    this.replace(domainWatchId, rules, channels);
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

  private replace(
    domainWatchId: string | null,
    rules: readonly PreferenceInput[],
    channels?: readonly NotificationChannel[],
  ): void {
    this.transaction(() => {
      const scope = domainWatchId === null ? "domain_watch_id IS NULL" : "domain_watch_id = ?";
      const params: string[] = domainWatchId === null ? [] : [domainWatchId];
      let filter = "";
      if (channels != null) {
        filter = ` AND channel IN (${channels.map(() => "?").join(", ")})`;
        params.push(...channels);
      }
      if (channels == null || channels.length > 0) {
        this.db.prepare(`DELETE FROM notification_preferences WHERE ${scope}${filter}`).run(...params);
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
