import type { DatabaseSync } from "node:sqlite";
import { uuidv7 } from "../uuid.ts";
import { now } from "../db/helpers.ts";
import {
  parseSnapshot,
  serializeSnapshot,
  type DomainSnapshot,
  type SnapshotSource,
  type StoredSnapshot,
} from "./snapshot.ts";

/** Máximo de instantâneos guardados por domínio. */
export const MAX_SNAPSHOTS_PER_DOMAIN = 50;

export interface DomainSnapshotRepository {
  /**
   * Guarda o instantâneo só se diferir do mais recente da mesma fonte.
   * Devolve `true` quando gravou. Aplica a retenção por domínio.
   */
  record(
    domainWatchId: string,
    source: SnapshotSource,
    snapshot: DomainSnapshot,
    observedAt: string,
  ): boolean;
  /** Instantâneos do domínio, do mais novo para o mais antigo. */
  findByDomainWatchId(domainWatchId: string, limit?: number): StoredSnapshot[];
}

export class SqliteDomainSnapshotRepository implements DomainSnapshotRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  record(
    domainWatchId: string,
    source: SnapshotSource,
    snapshot: DomainSnapshot,
    observedAt: string,
  ): boolean {
    const serialized = serializeSnapshot(snapshot);
    const last = this.db
      .prepare(
        `SELECT snapshot_json FROM domain_snapshots
         WHERE domain_watch_id = ? AND source = ?
         ORDER BY observed_at DESC, rowid DESC LIMIT 1`,
      )
      .get(domainWatchId, source) as { snapshot_json: string } | undefined;
    if (last) {
      const previous = parseSnapshot(last.snapshot_json);
      if (previous != null && serializeSnapshot(previous) === serialized) return false;
    }
    this.db
      .prepare(
        `INSERT INTO domain_snapshots (id, domain_watch_id, source, snapshot_json, observed_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(uuidv7(), domainWatchId, source, serialized, observedAt, now());
    this.db
      .prepare(
        `DELETE FROM domain_snapshots
         WHERE domain_watch_id = ?
           AND rowid NOT IN (
             SELECT rowid FROM domain_snapshots WHERE domain_watch_id = ?
             ORDER BY observed_at DESC, rowid DESC LIMIT ?
           )`,
      )
      .run(domainWatchId, domainWatchId, MAX_SNAPSHOTS_PER_DOMAIN);
    return true;
  }

  findByDomainWatchId(
    domainWatchId: string,
    limit = MAX_SNAPSHOTS_PER_DOMAIN,
  ): StoredSnapshot[] {
    const rows = this.db
      .prepare(
        `SELECT id, domain_watch_id, source, snapshot_json, observed_at FROM domain_snapshots
         WHERE domain_watch_id = ? ORDER BY observed_at DESC, rowid DESC LIMIT ?`,
      )
      .all(domainWatchId, limit) as Record<string, unknown>[];
    const out: StoredSnapshot[] = [];
    for (const row of rows) {
      const snapshot = parseSnapshot(String(row.snapshot_json));
      if (snapshot == null) continue;
      out.push({
        id: String(row.id),
        domainWatchId: String(row.domain_watch_id),
        source: String(row.source) as SnapshotSource,
        observedAt: String(row.observed_at),
        snapshot,
      });
    }
    return out;
  }
}
