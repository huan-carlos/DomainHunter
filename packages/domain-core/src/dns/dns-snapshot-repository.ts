import type { DatabaseSync } from "node:sqlite";
import { uuidv7 } from "../uuid.ts";
import { now } from "../db/helpers.ts";
import {
  parseDnsRecords,
  serializeDnsRecords,
  type DnsRecordSet,
  type StoredDnsSnapshot,
} from "./dns-records.ts";

/** Máximo de instantâneos DNS guardados por domínio. */
export const MAX_DNS_SNAPSHOTS_PER_DOMAIN = 50;

export interface DnsSnapshotRepository {
  /** Instantâneo mais recente do domínio, ou null. */
  latest(domainWatchId: string): StoredDnsSnapshot | null;
  /**
   * Guarda o instantâneo só se diferir do mais recente. Devolve `true` quando
   * gravou. Aplica a retenção por domínio.
   */
  record(domainWatchId: string, records: DnsRecordSet, observedAt: string): boolean;
  /** Instantâneos do domínio, do mais novo para o mais antigo. */
  findByDomainWatchId(domainWatchId: string, limit?: number): StoredDnsSnapshot[];
}

export class SqliteDnsSnapshotRepository implements DnsSnapshotRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  latest(domainWatchId: string): StoredDnsSnapshot | null {
    return this.findByDomainWatchId(domainWatchId, 1)[0] ?? null;
  }

  record(domainWatchId: string, records: DnsRecordSet, observedAt: string): boolean {
    const serialized = serializeDnsRecords(records);
    const last = this.latest(domainWatchId);
    if (last != null && serializeDnsRecords(last.records) === serialized) return false;
    this.db
      .prepare(
        `INSERT INTO dns_snapshots (id, domain_watch_id, records_json, observed_at, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(uuidv7(), domainWatchId, serialized, observedAt, now());
    this.db
      .prepare(
        `DELETE FROM dns_snapshots
         WHERE domain_watch_id = ?
           AND rowid NOT IN (
             SELECT rowid FROM dns_snapshots WHERE domain_watch_id = ?
             ORDER BY observed_at DESC, rowid DESC LIMIT ?
           )`,
      )
      .run(domainWatchId, domainWatchId, MAX_DNS_SNAPSHOTS_PER_DOMAIN);
    return true;
  }

  findByDomainWatchId(domainWatchId: string, limit = MAX_DNS_SNAPSHOTS_PER_DOMAIN): StoredDnsSnapshot[] {
    const rows = this.db
      .prepare(
        `SELECT id, domain_watch_id, records_json, observed_at FROM dns_snapshots
         WHERE domain_watch_id = ? ORDER BY observed_at DESC, rowid DESC LIMIT ?`,
      )
      .all(domainWatchId, limit) as Record<string, unknown>[];
    const out: StoredDnsSnapshot[] = [];
    for (const row of rows) {
      const records = parseDnsRecords(String(row.records_json));
      if (records == null) continue;
      out.push({
        id: String(row.id),
        domainWatchId: String(row.domain_watch_id),
        observedAt: String(row.observed_at),
        records,
      });
    }
    return out;
  }
}
