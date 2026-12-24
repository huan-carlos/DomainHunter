import type { DatabaseSync } from "node:sqlite";
import { uuidv7 } from "../uuid.ts";
import type {
  DigestExpiration,
  DigestFailedNotification,
  DigestRelease,
  DigestStatusChange,
  WeeklyDigestData,
} from "./weekly-digest.ts";

const DAY_MS = 86_400_000;
export const DIGEST_WINDOW_DAYS = 30;
export const DIGEST_MAX_ATTEMPTS = 5;
/** Uma reserva em SENDING mais velha que isto é considerada abandonada. */
export const DIGEST_SENDING_TIMEOUT_MS = 10 * 60_000;

export interface WeeklyDigestRepository {
  /**
   * Reserva atomicamente o envio da semana. Retorna false se já foi enviada,
   * está sendo enviada por outro ciclo/processo, aguarda espera de nova
   * tentativa ou esgotou as tentativas.
   */
  reserve(weekKey: string, nowIso: string): boolean;
  markSent(weekKey: string, nowIso: string): void;
  /** Libera a reserva após falha; tenta de novo a partir de `nextAttemptAt`. */
  release(weekKey: string, error: string, nextAttemptAt: string): void;
  attemptsOf(weekKey: string): number;
  /** Registra um pedido de envio imediato (reaproveita um pedido ainda não atendido). */
  requestManual(nowIso: string): { id: string; created: boolean };
  /** Marca como atendidos os pedidos pendentes; retorna quantos eram. */
  claimManualRequests(nowIso: string): number;
}

export class SqliteWeeklyDigestRepository implements WeeklyDigestRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  reserve(weekKey: string, nowIso: string): boolean {
    const inserted = this.db
      .prepare(
        `INSERT OR IGNORE INTO weekly_digests (week_key, status, attempts, locked_at, created_at)
         VALUES (?, 'SENDING', 1, ?, ?)`,
      )
      .run(weekKey, nowIso, nowIso);
    if (Number(inserted.changes) === 1) return true;
    const staleBefore = new Date(Date.parse(nowIso) - DIGEST_SENDING_TIMEOUT_MS).toISOString();
    const updated = this.db
      .prepare(
        `UPDATE weekly_digests
            SET status = 'SENDING', attempts = attempts + 1, locked_at = ?
          WHERE week_key = ? AND attempts < ?
            AND ((status = 'PENDING' AND (next_attempt_at IS NULL OR next_attempt_at <= ?))
              OR (status = 'SENDING' AND locked_at < ?))`,
      )
      .run(nowIso, weekKey, DIGEST_MAX_ATTEMPTS, nowIso, staleBefore);
    return Number(updated.changes) === 1;
  }

  markSent(weekKey: string, nowIso: string): void {
    this.db
      .prepare(
        `UPDATE weekly_digests
            SET status = 'SENT', sent_at = ?, locked_at = NULL, next_attempt_at = NULL, last_error = NULL
          WHERE week_key = ?`,
      )
      .run(nowIso, weekKey);
  }

  release(weekKey: string, error: string, nextAttemptAt: string): void {
    this.db
      .prepare(
        `UPDATE weekly_digests
            SET status = CASE WHEN attempts >= ? THEN 'FAILED' ELSE 'PENDING' END,
                locked_at = NULL, last_error = ?, next_attempt_at = ?
          WHERE week_key = ? AND status = 'SENDING'`,
      )
      .run(DIGEST_MAX_ATTEMPTS, error.slice(0, 500), nextAttemptAt, weekKey);
  }

  attemptsOf(weekKey: string): number {
    const row = this.db
      .prepare("SELECT attempts FROM weekly_digests WHERE week_key = ?")
      .get(weekKey) as { attempts: number } | undefined;
    return row ? Number(row.attempts) : 0;
  }

  requestManual(nowIso: string): { id: string; created: boolean } {
    const open = this.db
      .prepare("SELECT id FROM digest_requests WHERE claimed_at IS NULL ORDER BY requested_at LIMIT 1")
      .get() as { id: string } | undefined;
    if (open) return { id: String(open.id), created: false };
    const id = uuidv7();
    this.db
      .prepare("INSERT INTO digest_requests (id, requested_at) VALUES (?, ?)")
      .run(id, nowIso);
    return { id, created: true };
  }

  claimManualRequests(nowIso: string): number {
    const result = this.db
      .prepare("UPDATE digest_requests SET claimed_at = ? WHERE claimed_at IS NULL")
      .run(nowIso);
    return Number(result.changes);
  }
}

type Row = Record<string, unknown>;

/** Reúne os dados do resumo semanal com consultas agregadas. */
export function collectWeeklyDigestData(db: DatabaseSync, nowIso: string): WeeklyDigestData {
  const now = Date.parse(nowIso);
  const horizon = new Date(now + DIGEST_WINDOW_DAYS * DAY_MS).toISOString();
  const weekAgo = new Date(now - 7 * DAY_MS).toISOString();

  const expirations: DigestExpiration[] = (
    db
      .prepare(
        `SELECT domain, status, expiration_at FROM domain_watches
          WHERE deleted_at IS NULL AND expiration_at IS NOT NULL
            AND expiration_at >= ? AND expiration_at <= ?
          ORDER BY expiration_at ASC, domain ASC`,
      )
      .all(nowIso, horizon) as Row[]
  ).map((r) => ({
    domain: String(r.domain),
    status: String(r.status),
    expirationAt: String(r.expiration_at),
    daysLeft: Math.floor((Date.parse(String(r.expiration_at)) - now) / DAY_MS),
  }));

  const releases: DigestRelease[] = (
    db
      .prepare(
        `SELECT domain, status, release_start_at, release_end_at FROM domain_watches
          WHERE deleted_at IS NULL AND release_start_at IS NOT NULL
            AND COALESCE(release_end_at, release_start_at) >= ? AND release_start_at <= ?
          ORDER BY release_start_at ASC, domain ASC`,
      )
      .all(nowIso, horizon) as Row[]
  ).map((r) => ({
    domain: String(r.domain),
    status: String(r.status),
    releaseStartAt: String(r.release_start_at),
    releaseEndAt: r.release_end_at == null ? null : String(r.release_end_at),
  }));

  const statusChanges: DigestStatusChange[] = (
    db
      .prepare(
        `SELECT w.domain AS domain, e.previous_value AS prev, e.new_value AS next, e.occurred_at AS at
           FROM domain_events e
           JOIN domain_watches w ON w.id = e.domain_watch_id AND w.deleted_at IS NULL
          WHERE e.type = 'DOMAIN_STATUS_CHANGED' AND e.occurred_at >= ? AND e.occurred_at <= ?
          ORDER BY e.occurred_at DESC, w.domain ASC`,
      )
      .all(weekAgo, nowIso) as Row[]
  ).map((r) => ({
    domain: String(r.domain),
    from: r.prev == null ? null : String(r.prev),
    to: r.next == null ? null : String(r.next),
    occurredAt: String(r.at),
  }));

  const countsByStatus: Record<string, number> = {};
  for (const r of db
    .prepare("SELECT status, COUNT(*) AS n FROM domain_watches WHERE deleted_at IS NULL GROUP BY status")
    .all() as Row[]) {
    countsByStatus[String(r.status)] = Number(r.n);
  }

  // Só domínio, canal e tentativas: a mensagem de erro pode citar destinos.
  const failedNotifications: DigestFailedNotification[] = (
    db
      .prepare(
        `SELECT w.domain AS domain, n.channel AS channel, n.attempts AS attempts, n.created_at AS created_at
           FROM notifications n
           JOIN domain_watches w ON w.id = n.domain_watch_id AND w.deleted_at IS NULL
          WHERE n.status = 'FAILED' AND n.created_at >= ?
          ORDER BY n.created_at DESC, w.domain ASC`,
      )
      .all(weekAgo) as Row[]
  ).map((r) => ({
    domain: String(r.domain),
    channel: String(r.channel),
    attempts: Number(r.attempts),
    createdAt: String(r.created_at),
  }));

  return { generatedAt: nowIso, expirations, releases, statusChanges, countsByStatus, failedNotifications };
}
