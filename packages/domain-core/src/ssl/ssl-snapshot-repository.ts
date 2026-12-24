import type { DatabaseSync } from "node:sqlite";
import { uuidv7 } from "../uuid.ts";
import { now } from "../db/helpers.ts";
import { sslSnapshotKey, type SslCertificateInfo, type StoredSslSnapshot } from "./ssl-records.ts";

/** Máximo de instantâneos SSL guardados por domínio. */
export const MAX_SSL_SNAPSHOTS_PER_DOMAIN = 50;

export interface SslSnapshotRepository {
  /** Instantâneo mais recente do domínio, ou null. */
  latest(domainWatchId: string): StoredSslSnapshot | null;
  /**
   * Guarda o instantâneo só se diferir do mais recente (fingerprint ou
   * confiança; `null` = sem certificado). Devolve `true` quando gravou.
   * Aplica a retenção por domínio.
   */
  record(domainWatchId: string, certificate: SslCertificateInfo | null, observedAt: string): boolean;
  /** Instantâneos do domínio, do mais novo para o mais antigo. */
  findByDomainWatchId(domainWatchId: string, limit?: number): StoredSslSnapshot[];
  /**
   * Já existe evento `type` deste domínio para este fingerprint (e, nos avisos
   * de expiração, esta antecedência)? Base da deduplicação.
   */
  hasEvent(domainWatchId: string, type: string, fingerprint: string, leadDays?: number): boolean;
}

function parseSans(json: unknown): string[] {
  try {
    const raw = JSON.parse(String(json ?? "[]")) as unknown;
    return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export class SqliteSslSnapshotRepository implements SslSnapshotRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  latest(domainWatchId: string): StoredSslSnapshot | null {
    return this.findByDomainWatchId(domainWatchId, 1)[0] ?? null;
  }

  record(domainWatchId: string, certificate: SslCertificateInfo | null, observedAt: string): boolean {
    const last = this.latest(domainWatchId);
    if (last != null && sslSnapshotKey(last.certificate) === sslSnapshotKey(certificate)) return false;
    this.db
      .prepare(
        `INSERT INTO ssl_snapshots
           (id, domain_watch_id, fingerprint, issuer, subject, sans_json, valid_from, valid_to,
            authorized, authorization_error, observed_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        uuidv7(),
        domainWatchId,
        certificate?.fingerprint ?? null,
        certificate?.issuer ?? null,
        certificate?.subject ?? null,
        certificate == null ? null : JSON.stringify(certificate.sans),
        certificate?.validFrom ?? null,
        certificate?.validTo ?? null,
        certificate == null ? null : certificate.authorized ? 1 : 0,
        certificate?.authorizationError ?? null,
        observedAt,
        now(),
      );
    this.db
      .prepare(
        `DELETE FROM ssl_snapshots
         WHERE domain_watch_id = ?
           AND rowid NOT IN (
             SELECT rowid FROM ssl_snapshots WHERE domain_watch_id = ?
             ORDER BY observed_at DESC, rowid DESC LIMIT ?
           )`,
      )
      .run(domainWatchId, domainWatchId, MAX_SSL_SNAPSHOTS_PER_DOMAIN);
    return true;
  }

  findByDomainWatchId(domainWatchId: string, limit = MAX_SSL_SNAPSHOTS_PER_DOMAIN): StoredSslSnapshot[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM ssl_snapshots
         WHERE domain_watch_id = ? ORDER BY observed_at DESC, rowid DESC LIMIT ?`,
      )
      .all(domainWatchId, limit) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      domainWatchId: String(row.domain_watch_id),
      observedAt: String(row.observed_at),
      certificate:
        row.fingerprint == null
          ? null
          : {
              fingerprint: String(row.fingerprint),
              issuer: String(row.issuer ?? ""),
              subject: String(row.subject ?? ""),
              sans: parseSans(row.sans_json),
              validFrom: String(row.valid_from ?? ""),
              validTo: String(row.valid_to ?? ""),
              authorized: Number(row.authorized) === 1,
              authorizationError: row.authorization_error == null ? null : String(row.authorization_error),
            },
    }));
  }

  hasEvent(domainWatchId: string, type: string, fingerprint: string, leadDays?: number): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS found FROM domain_events
         WHERE domain_watch_id = ? AND type = ?
           AND json_extract(evidence_json, '$.fingerprint') = ?
           AND (? IS NULL OR json_extract(evidence_json, '$.antecedenciaDias') = ?)
         LIMIT 1`,
      )
      .get(domainWatchId, type, fingerprint, leadDays ?? null, leadDays ?? null);
    return row != null;
  }
}
