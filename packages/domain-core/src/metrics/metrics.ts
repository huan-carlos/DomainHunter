/**
 * Métricas Prometheus (formato texto 0.0.4). Consultas agregadas com GROUP BY;
 * contagens de eventos cobrem apenas os últimos 30 dias para manter a consulta barata.
 */
import type { DatabaseSync } from "node:sqlite";
import { sslState } from "../ssl/ssl-records.ts";

const DAY_MS = 86_400_000;
export const METRICS_EVENT_WINDOW_DAYS = 30;
export const METRICS_EXPIRATION_WINDOWS = [7, 30, 90] as const;

const STATUSES = [
  "REGISTERED", "EXPIRATION_APPROACHING", "POST_EXPIRATION_MONITORING", "RELEASE_PENDING",
  "RELEASE_PROCESS", "AVAILABLE", "RENEWED", "UNKNOWN", "CHECK_FAILED",
  "COMPETITIVE_RELEASE", "MONITORING_STOPPED",
];
const PHASES = ["A", "B", "C", "D", "E"];
const PRIORITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];
const MONITORING_STATES = ["ACTIVE", "PAUSED"];
const NOTIFICATION_STATUSES = ["PENDING", "SENDING", "SENT", "FAILED"];

export interface MetricsSnapshot {
  domainsByStatus: Record<string, number>;
  domainsByPhase: Record<string, number>;
  domainsByPriority: Record<string, number>;
  domainsByMonitoring: Record<string, number>;
  expirationsWithinDays: Record<string, number>;
  notificationsByStatus: Record<string, number>;
  jobsPending: number;
  eventsByType: Record<string, number>;
  /** Certificados SSL (último instantâneo de cada domínio monitorado) por estado; zeros com o monitor desligado. */
  sslCertificates: Record<string, number>;
}

export interface MetricsRepository {
  collect(nowIso: string): MetricsSnapshot;
}

type Row = Record<string, unknown>;

export class SqliteMetricsRepository implements MetricsRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  private group(sql: string, known: readonly string[], ...params: string[]): Record<string, number> {
    const out: Record<string, number> = Object.fromEntries(known.map((k) => [k, 0]));
    for (const r of this.db.prepare(sql).all(...params) as Row[]) out[String(r.k)] = Number(r.n);
    return out;
  }

  collect(nowIso: string): MetricsSnapshot {
    const { db } = this;
    const live = "FROM domain_watches WHERE deleted_at IS NULL";
    const expirations: Record<string, number> = {};
    for (const days of METRICS_EXPIRATION_WINDOWS) {
      const limit = new Date(Date.parse(nowIso) + days * DAY_MS).toISOString();
      const row = db
        .prepare(
          `SELECT COUNT(*) AS n ${live} AND expiration_at IS NOT NULL AND expiration_at >= ? AND expiration_at <= ?`,
        )
        .get(nowIso, limit) as Row;
      expirations[String(days)] = Number(row.n);
    }
    const since = new Date(Date.parse(nowIso) - METRICS_EVENT_WINDOW_DAYS * DAY_MS).toISOString();
    const jobs = db.prepare("SELECT COUNT(*) AS n FROM scheduled_jobs WHERE status = 'PENDING'").get() as Row;
    const ssl: Record<string, number> = { valid: 0, expiring: 0, invalid: 0, none: 0 };
    const latestSsl = db
      .prepare(
        `SELECT s.fingerprint, s.valid_to, s.authorized FROM ssl_snapshots s
         JOIN domain_watches w ON w.id = s.domain_watch_id
         WHERE w.deleted_at IS NULL
           AND s.rowid = (SELECT s2.rowid FROM ssl_snapshots s2 WHERE s2.domain_watch_id = s.domain_watch_id
                          ORDER BY s2.observed_at DESC, s2.rowid DESC LIMIT 1)`,
      )
      .all() as Row[];
    for (const r of latestSsl) {
      const state = sslState(
        r.fingerprint == null
          ? null
          : {
              fingerprint: String(r.fingerprint), issuer: "", subject: "", sans: [], validFrom: "",
              validTo: String(r.valid_to ?? ""), authorized: Number(r.authorized) === 1, authorizationError: null,
            },
        nowIso,
      );
      ssl[state] = (ssl[state] ?? 0) + 1;
    }
    return {
      domainsByStatus: this.group(`SELECT status AS k, COUNT(*) AS n ${live} GROUP BY status`, STATUSES),
      domainsByPhase: this.group(`SELECT phase AS k, COUNT(*) AS n ${live} GROUP BY phase`, PHASES),
      domainsByPriority: this.group(`SELECT priority AS k, COUNT(*) AS n ${live} GROUP BY priority`, PRIORITIES),
      domainsByMonitoring: this.group(
        `SELECT monitoring_state AS k, COUNT(*) AS n ${live} GROUP BY monitoring_state`,
        MONITORING_STATES,
      ),
      expirationsWithinDays: expirations,
      notificationsByStatus: this.group(
        "SELECT status AS k, COUNT(*) AS n FROM notifications GROUP BY status",
        NOTIFICATION_STATUSES,
      ),
      jobsPending: Number(jobs.n),
      eventsByType: this.group(
        "SELECT type AS k, COUNT(*) AS n FROM domain_events WHERE occurred_at >= ? GROUP BY type",
        [],
        since,
      ),
      sslCertificates: ssl,
    };
  }
}

/** Escapa o valor de um rótulo (`\`, `"` e quebra de linha). */
export function escapeLabelValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function series(name: string, label: string, values: Record<string, number>): string[] {
  return Object.entries(values)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${name}{${label}="${escapeLabelValue(k)}"} ${v}`);
}

export function renderPrometheus(snapshot: MetricsSnapshot, version: string): string {
  const out: string[] = [];
  const family = (name: string, help: string, type: "gauge", lines: string[]): void => {
    out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...lines);
  };
  family("domainhunter_domains", "Domínios monitorados por estado.", "gauge",
    series("domainhunter_domains", "status", snapshot.domainsByStatus));
  family("domainhunter_domains_by_phase", "Domínios monitorados por fase.", "gauge",
    series("domainhunter_domains_by_phase", "phase", snapshot.domainsByPhase));
  family("domainhunter_domains_by_priority", "Domínios monitorados por prioridade.", "gauge",
    series("domainhunter_domains_by_priority", "priority", snapshot.domainsByPriority));
  family("domainhunter_domains_monitoring", "Domínios por estado de monitoramento.", "gauge",
    series("domainhunter_domains_monitoring", "state", snapshot.domainsByMonitoring));
  family("domainhunter_expirations_within_days", "Domínios que expiram dentro da janela (dias).", "gauge",
    METRICS_EXPIRATION_WINDOWS.map(
      (d) => `domainhunter_expirations_within_days{days="${d}"} ${snapshot.expirationsWithinDays[String(d)] ?? 0}`,
    ));
  family("domainhunter_notifications", "Notificações por status (total acumulado).", "gauge",
    series("domainhunter_notifications", "status", snapshot.notificationsByStatus));
  family("domainhunter_jobs_pending", "Consultas agendadas pendentes.", "gauge",
    [`domainhunter_jobs_pending ${snapshot.jobsPending}`]);
  family("domainhunter_events_total",
    `Eventos por tipo nos últimos ${METRICS_EVENT_WINDOW_DAYS} dias.`, "gauge",
    series("domainhunter_events_total", "type", snapshot.eventsByType));
  family("domainhunter_ssl_certificates",
    "Certificados SSL monitorados por estado (valid, expiring em até 30 dias, invalid, none).", "gauge",
    series("domainhunter_ssl_certificates", "state", snapshot.sslCertificates));
  family("domainhunter_build_info", "Versão do DomainHunter (valor sempre 1).", "gauge",
    [`domainhunter_build_info{version="${escapeLabelValue(version)}"} 1`]);
  return `${out.join("\n")}\n`;
}
