import type { DatabaseSync } from "node:sqlite";

const DAY_MS = 86_400_000;
const STATUSES = [
  "REGISTERED", "EXPIRATION_APPROACHING", "POST_EXPIRATION_MONITORING", "RELEASE_PENDING",
  "RELEASE_PROCESS", "AVAILABLE", "RENEWED", "UNKNOWN", "CHECK_FAILED",
  "COMPETITIVE_RELEASE", "MONITORING_STOPPED",
] as const;
const PHASES = ["A", "B", "C", "D", "E"] as const;
const PRIORITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const;

export interface UpcomingExpiration {
  id: string;
  domain: string;
  status: string;
  expirationAt: string;
  daysLeft: number;
}

export interface UpcomingRelease {
  id: string;
  domain: string;
  status: string;
  releaseStartAt: string;
  releaseEndAt: string | null;
  /** Days until the window opens (0 when it is already open). */
  daysUntilStart: number;
}

export interface DashboardStats {
  generatedAt: string;
  totals: { domains: number; active: number; paused: number; available: number };
  byStatus: Record<string, number>;
  byPhase: Record<string, number>;
  byPriority: Record<string, number>;
  /** Top 10 tags by number of (non-removed) domains. */
  byTag: { name: string; count: number }[];
  upcomingExpirations: UpcomingExpiration[];
  upcomingReleases: UpcomingRelease[];
  /** Expirations per month, current month plus the next 11. */
  expirationTimeline: { month: string; count: number }[];
  /** Events per day over the last 30 days, oldest first. */
  recentActivity: { date: string; total: number; critical: number; high: number }[];
}

export interface StatsRepository {
  compute(nowIso: string): DashboardStats;
}

type Row = Record<string, unknown>;

function zeroed(keys: readonly string[]): Record<string, number> {
  return Object.fromEntries(keys.map((k) => [k, 0]));
}

function daysBetween(fromIso: string, toIso: string): number {
  return Math.floor((Date.parse(toIso) - Date.parse(fromIso)) / DAY_MS);
}

/** Aggregates the dashboard figures with GROUP BY queries (never loads all rows). */
export class SqliteStatsRepository implements StatsRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  compute(nowIso: string): DashboardStats {
    const { db } = this;
    const now = new Date(nowIso);

    const byStatus = zeroed(STATUSES);
    const byPhase = zeroed(PHASES);
    const byPriority = zeroed(PRIORITIES);
    let domains = 0;
    let available = 0;
    for (const r of db
      .prepare("SELECT status, COUNT(*) AS n FROM domain_watches WHERE deleted_at IS NULL GROUP BY status")
      .all() as Row[]) {
      const n = Number(r.n);
      byStatus[String(r.status)] = n;
      domains += n;
      if (r.status === "AVAILABLE") available = n;
    }
    for (const r of db
      .prepare("SELECT phase, COUNT(*) AS n FROM domain_watches WHERE deleted_at IS NULL GROUP BY phase")
      .all() as Row[]) {
      byPhase[String(r.phase)] = Number(r.n);
    }
    for (const r of db
      .prepare("SELECT priority, COUNT(*) AS n FROM domain_watches WHERE deleted_at IS NULL GROUP BY priority")
      .all() as Row[]) {
      byPriority[String(r.priority)] = Number(r.n);
    }
    let active = 0;
    let paused = 0;
    for (const r of db
      .prepare(
        "SELECT monitoring_state AS s, COUNT(*) AS n FROM domain_watches WHERE deleted_at IS NULL GROUP BY monitoring_state",
      )
      .all() as Row[]) {
      if (r.s === "ACTIVE") active = Number(r.n);
      if (r.s === "PAUSED") paused = Number(r.n);
    }

    const byTag = (
      db
        .prepare(
          `SELECT t.name AS name, COUNT(*) AS n
             FROM domain_watch_tags dwt
             JOIN tags t ON t.id = dwt.tag_id
             JOIN domain_watches w ON w.id = dwt.domain_watch_id AND w.deleted_at IS NULL
            GROUP BY t.id ORDER BY n DESC, t.name ASC LIMIT 10`,
        )
        .all() as Row[]
    ).map((r) => ({ name: String(r.name), count: Number(r.n) }));

    const upcomingExpirations = (
      db
        .prepare(
          `SELECT id, domain, status, expiration_at FROM domain_watches
            WHERE deleted_at IS NULL AND expiration_at IS NOT NULL AND expiration_at >= ?
            ORDER BY expiration_at ASC, domain ASC LIMIT 10`,
        )
        .all(nowIso) as Row[]
    ).map((r) => ({
      id: String(r.id),
      domain: String(r.domain),
      status: String(r.status),
      expirationAt: String(r.expiration_at),
      daysLeft: daysBetween(nowIso, String(r.expiration_at)),
    }));

    const upcomingReleases = (
      db
        .prepare(
          `SELECT id, domain, status, release_start_at, release_end_at FROM domain_watches
            WHERE deleted_at IS NULL AND release_start_at IS NOT NULL
              AND COALESCE(release_end_at, release_start_at) >= ?
            ORDER BY release_start_at ASC, domain ASC LIMIT 10`,
        )
        .all(nowIso) as Row[]
    ).map((r) => ({
      id: String(r.id),
      domain: String(r.domain),
      status: String(r.status),
      releaseStartAt: String(r.release_start_at),
      releaseEndAt: r.release_end_at == null ? null : String(r.release_end_at),
      daysUntilStart: Math.max(0, daysBetween(nowIso, String(r.release_start_at))),
    }));

    const months: string[] = [];
    for (let i = 0; i < 12; i++) {
      months.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1)).toISOString().slice(0, 7));
    }
    const firstMonthStart = `${months[0]}-01T00:00:00.000Z`;
    const afterLast = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 12, 1)).toISOString();
    const perMonth = new Map<string, number>();
    for (const r of db
      .prepare(
        `SELECT substr(expiration_at, 1, 7) AS m, COUNT(*) AS n FROM domain_watches
          WHERE deleted_at IS NULL AND expiration_at >= ? AND expiration_at >= ? AND expiration_at < ?
          GROUP BY m`,
      )
      .all(firstMonthStart, nowIso, afterLast) as Row[]) {
      perMonth.set(String(r.m), Number(r.n));
    }
    const expirationTimeline = months.map((month) => ({ month, count: perMonth.get(month) ?? 0 }));

    const days: string[] = [];
    for (let i = 29; i >= 0; i--) {
      days.push(
        new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i)).toISOString().slice(0, 10),
      );
    }
    const perDay = new Map<string, { total: number; critical: number; high: number }>();
    for (const r of db
      .prepare(
        `SELECT substr(e.occurred_at, 1, 10) AS d, COUNT(*) AS total,
                SUM(CASE WHEN e.priority = 'CRITICAL' THEN 1 ELSE 0 END) AS critical,
                SUM(CASE WHEN e.priority = 'HIGH' THEN 1 ELSE 0 END) AS high
           FROM domain_events e
           JOIN domain_watches w ON w.id = e.domain_watch_id AND w.deleted_at IS NULL
          WHERE e.occurred_at >= ? AND e.occurred_at < ?
          GROUP BY d`,
      )
      .all(`${days[0]}T00:00:00.000Z`, new Date(Date.parse(`${days[29]}T00:00:00.000Z`) + DAY_MS).toISOString()) as Row[]) {
      perDay.set(String(r.d), { total: Number(r.total), critical: Number(r.critical), high: Number(r.high) });
    }
    const recentActivity = days.map((date) => ({
      date,
      ...(perDay.get(date) ?? { total: 0, critical: 0, high: 0 }),
    }));

    return {
      generatedAt: nowIso,
      totals: { domains, active, paused, available },
      byStatus,
      byPhase,
      byPriority,
      byTag,
      upcomingExpirations,
      upcomingReleases,
      expirationTimeline,
      recentActivity,
    };
  }
}
