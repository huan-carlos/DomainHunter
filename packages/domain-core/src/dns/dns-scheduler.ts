import type { DatabaseSync } from "node:sqlite";
import { uuidv7 } from "../uuid.ts";
import { now as nowIso } from "../db/helpers.ts";

/** Um job RUNNING com trava mais antiga que isto é tratado como abandonado. */
const STALE_RUNNING_MS = 60 * 60 * 1000;

/**
 * Agenda um job `DNS` para cada domínio ACTIVE que ainda não tenha um
 * pendente/em execução nem um job agendado dentro do intervalo. Os jobs são
 * executados um a um pelo worker, espaçados pelo limitador, sem rajadas.
 * Devolve quantos jobs foram criados.
 */
export function scheduleDnsJobs(
  db: DatabaseSync,
  options: { now: string; intervalHours: number },
): number {
  return scheduleMonitorJobs(db, "DNS", options);
}

/**
 * Agendamento periódico genérico dos monitoramentos opt-in (DNS, SSL): um job
 * `kind` por domínio ACTIVE sem job pendente/em execução nem agendado dentro
 * do intervalo.
 */
export function scheduleMonitorJobs(
  db: DatabaseSync,
  kind: "DNS" | "SSL",
  options: { now: string; intervalHours: number },
): number {
  const nowMs = new Date(options.now).getTime();
  const cutoff = new Date(nowMs - options.intervalHours * 3_600_000).toISOString();
  const staleLock = new Date(nowMs - STALE_RUNNING_MS).toISOString();
  const rows = db
    .prepare(
      `SELECT w.id FROM domain_watches w
       WHERE w.deleted_at IS NULL AND w.monitoring_state = 'ACTIVE'
         AND NOT EXISTS (
           SELECT 1 FROM scheduled_jobs j
           WHERE j.domain_watch_id = w.id AND j.kind = ?
             AND (j.status = 'PENDING'
                  OR (j.status = 'RUNNING' AND (j.locked_at IS NULL OR j.locked_at > ?))
                  OR j.run_at > ?)
         )
       ORDER BY w.created_at ASC`,
    )
    .all(kind, staleLock, cutoff) as { id: string }[];
  const insert = db.prepare(
    `INSERT INTO scheduled_jobs
       (id, domain_watch_id, kind, run_at, status, attempts, max_attempts, created_at)
     VALUES (?, ?, ?, ?, 'PENDING', 0, 3, ?)`,
  );
  for (const row of rows) insert.run(uuidv7(), row.id, kind, options.now, nowIso());
  return rows.length;
}
