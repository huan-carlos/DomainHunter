import {
  createDatabase,
  createInitialCheckService,
  errorStack,
  migrate,
  noopLogger,
  type Logger,
  SqliteDomainEventRepository,
  SqliteDomainWatchRepository,
  SqliteNotificationPreferenceRepository,
  SqliteNotificationRepository,
  SqliteNotificationSettingsRepository,
  SqliteScheduledJobRepository,
} from "@domainhunter/domain-core";
import type {
  Database,
  InitialCheckProviders,
  ScheduledJob,
  ScheduledJobKind,
  ScheduledJobRepository,
} from "@domainhunter/domain-core";
import {
  createIsavailClientV1,
  createRdapClientV1,
  createWhoisClientV1,
} from "@domainhunter/providers";
import {
  createNotificationService,
  smtpConfigFromEnv,
  SmtpEmailProvider,
  webhookProvidersFromEnv,
  type NotificationService,
} from "@domainhunter/notifications";
import { runReleaseScan } from "./release-scan.ts";
import {
  createInitialCheckLimiter,
  minIntervalFromEnv,
  type InitialCheckLimiter,
} from "./initial-check-limiter.ts";

export interface WorkerOptions {
  databasePath: string;
  pollIntervalMs: number;
  workerId: string;
  clock?: () => string;
  /** Minimum spacing between INITIAL checks (default `INITIAL_CHECK_MIN_INTERVAL_MS` or 500 ms). */
  initialCheckMinIntervalMs?: number;
  /** Max jobs drained in one tick (default 50). */
  maxJobsPerTick?: number;
}

export interface Worker {
  start(): void;
  stop(): Promise<void>;
}

/**
 * A job handler runs a claimed job. Handlers are resolved through `deps`
 * first so tests can inject fakes without a database.
 */
export type JobHandler = (job: ScheduledJob, now: string) => Promise<void>;

export interface WorkerDeps {
  jobs?: ScheduledJobRepository;
  clock?: () => string;
  handlers?: Partial<Record<ScheduledJobKind, JobHandler>>;
  /** Notification service (LEX-27); built from env + db when omitted. */
  notifications?: NotificationService;
  /** Email delivery batch size per tick (LEX-27). */
  dispatchEmailLimit?: number;
  /** Logger estruturado (padrão: silencioso). */
  logger?: Logger;
}

/**
 * Build the default notification service: SMTP provider from env (RNF-009);
 * webhook channels from env (only those fully configured); falls back to
 * dashboard-only when nothing is configured.
 */
function defaultNotificationService(db: Database, clock: () => string): NotificationService {
  const config = smtpConfigFromEnv(process.env);
  const email = config != null ? new SmtpEmailProvider(config) : null;
  const emailTo = process.env.DOMAINHUNTER_NOTIFICATION_EMAIL_TO;
  return createNotificationService({
    notifications: new SqliteNotificationRepository(db),
    events: new SqliteDomainEventRepository(db),
    watches: new SqliteDomainWatchRepository(db),
    email,
    preferences: new SqliteNotificationPreferenceRepository(db),
    webhooks: webhookProvidersFromEnv(process.env),
    ...(emailTo != null && emailTo.length > 0 ? { emailTo } : {}),
    clock,
  });
}

/** Default RELEASE_SCAN handler: run the release process collector (LEX-25). */
function releaseScanHandler(db: Database, notifications?: NotificationService): JobHandler {
  return async (_job) => {
    const outcome = await runReleaseScan({ db });
    if (outcome.technicalError) {
      throw new Error(outcome.technicalError);
    }
    if (notifications && outcome.createdEvents.length > 0) {
      const watches = new SqliteDomainWatchRepository(db);
      for (const event of outcome.createdEvents) {
        const watch = watches.findById(event.domainWatchId);
        if (watch) notifications.processEvent(watch, event);
      }
    }
  };
}

/**
 * Default INITIAL handler (LEX-20): run the initial WHOIS/RDAP + ISAVAIL
 * check for the watch through the shared domain-core runner, so the queued
 * initial job performs the same cadastro diagnostics as the synchronous
 * POST /domains path. Events produced by the check feed the notification
 * service (LEX-27).
 */
export function initialCheckHandler(
  db: Database,
  notifications?: NotificationService,
  providers?: InitialCheckProviders,
  limiter?: InitialCheckLimiter,
  logger: Logger = noopLogger,
): JobHandler {
  const whois = createWhoisClientV1();
  const rdap = createRdapClientV1();
  const isavail = createIsavailClientV1();
  return async (job) => {
    const watches = new SqliteDomainWatchRepository(db);
    const events = new SqliteDomainEventRepository(db);
    const settings = new SqliteNotificationSettingsRepository(db);
    const check = createInitialCheckService({ watches, events, settings, logger });
    // Batch/import enqueue many INITIAL jobs: space the provider queries and
    // back off on RATE_LIMIT (the failed job is retried later by the queue).
    if (limiter) await limiter.wait();
    const wrap = limiter ? limiter.wrap.bind(limiter) : <A extends unknown[], R>(fn: (...args: A) => Promise<R>) => fn;
    const outcome = await check.run({
      watchId: job.domainWatchId,
      providers: providers ?? {
        whois: wrap((domain: string) => whois.query(domain)),
        rdap: wrap((domain: string) => rdap.query(domain)),
        isavail: wrap((domain: string) => isavail.check(domain)),
      },
    });
    if (!outcome.watch) {
      throw new Error(`initial check: watch ${job.domainWatchId} not found`);
    }
    if (notifications) {
      // The server already ran a first pass at registration and emitted its
      // events without a NotificationService, so notify those too. Dedup keys
      // make this idempotent; the user's own audit event is not an alert.
      const fromServer = events
        .findByDomainWatchId(job.domainWatchId, 1000)
        .filter((event) => event.source !== "user" && event.createdAt >= job.createdAt);
      const all = new Map([...fromServer, ...outcome.events].map((event) => [event.id, event]));
      if (all.size > 0) notifications.processEvents(outcome.watch, [...all.values()]);
    }
  };
}

/**
 * Scheduler worker (LEX-21): polls due pending jobs and dispatches them to
 * per-kind handlers, defaulting to marking jobs succeeded. INITIAL jobs run
 * the initial WHOIS/RDAP + ISAVAIL check (LEX-20); RELEASE_SCAN jobs run the
 * release process collector (LEX-25). A handler that throws marks the job
 * FAILED with `lastError`; domain state is preserved (RN07).
 */
export function createWorker(options: WorkerOptions, deps: WorkerDeps = {}): Worker {
  const logger = deps.logger ?? noopLogger;
  const db = createDatabase(options.databasePath);
  migrate(db);
  const jobs = deps.jobs ?? new SqliteScheduledJobRepository(db);
  const clock = deps.clock ?? (() => new Date().toISOString());
  const notifications = deps.notifications ?? defaultNotificationService(db, clock);
  const dispatchEmailLimit = deps.dispatchEmailLimit ?? 50;
  const handlers: Partial<Record<ScheduledJobKind, JobHandler>> = {
    INITIAL: initialCheckHandler(
      db,
      notifications,
      undefined,
      createInitialCheckLimiter({
        minIntervalMs: options.initialCheckMinIntervalMs ?? minIntervalFromEnv(process.env),
      }),
      logger,
    ),
    RELEASE_SCAN: releaseScanHandler(db, notifications),
    ...deps.handlers,
  };

  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;
  /** In-flight ticks, awaited by `stop` so graceful shutdown drains work. */
  const inFlightTicks = new Set<Promise<void>>();

  /** Reentrancy guard: an interval firing mid-tick is skipped, never stacked. */
  let tickRunning = false;

  function runTick(): void {
    if (tickRunning) return;
    tickRunning = true;
    // Um tick que lança não pode virar rejeição não tratada (derrubaria o processo).
    const promise = tick().catch((error: unknown) => {
      logger.error("worker.tick_failed", { error, stack: errorStack(error) });
    });
    inFlightTicks.add(promise);
    void promise.finally(() => {
      tickRunning = false;
      inFlightTicks.delete(promise);
    });
  }

  async function dispatch(job: ScheduledJob, now: string): Promise<void> {
    const handler = handlers[job.kind];
    if (!handler) {
      jobs.update(job.id, { status: "SUCCEEDED", finishedAt: now });
      return;
    }
    const jobFields = {
      jobId: job.id,
      kind: job.kind,
      watchId: job.domainWatchId,
      attempt: job.attempts,
      maxAttempts: job.maxAttempts,
    };
    const startedAt = performance.now();
    logger.info("job.started", jobFields);
    try {
      await handler(job, now);
      jobs.update(job.id, { status: "SUCCEEDED", finishedAt: now });
      logger.info("job.succeeded", { ...jobFields, durationMs: Math.round(performance.now() - startedAt) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failed: Partial<ScheduledJob> = {
        status: "FAILED",
        lastError: message,
        finishedAt: now,
      };
      if (job.attempts < job.maxAttempts) {
        const backoffMs = 60_000 * 2 ** (job.attempts - 1);
        failed.status = "PENDING";
        failed.nextRetryAt = new Date(new Date(now).getTime() + backoffMs).toISOString();
      }
      jobs.update(job.id, failed);
      logger[failed.status === "PENDING" ? "warn" : "error"](
        failed.status === "PENDING" ? "job.failed_will_retry" : "job.failed",
        {
          ...jobFields,
          durationMs: Math.round(performance.now() - startedAt),
          ...(failed.nextRetryAt != null ? { nextRetryAt: failed.nextRetryAt } : {}),
          error,
        },
      );
    }
  }

  function logDispatch(channelGroup: string, summary: { attempted: number; sent: number; failed: number; errors: string[] }): void {
    if (summary.attempted === 0) return;
    logger[summary.failed > 0 ? "warn" : "info"]("notification.dispatch", {
      channel: channelGroup,
      attempted: summary.attempted,
      sent: summary.sent,
      failed: summary.failed,
      ...(summary.errors.length > 0 ? { errors: summary.errors.slice(0, 5).join(" | ") } : {}),
    });
  }

  async function tick(): Promise<void> {
    if (!running) return;
    const now = clock();
    // Drain the due jobs (bounded): a batch import queues many INITIAL jobs
    // and one job per poll interval would take minutes. The INITIAL handler
    // spaces its own provider queries.
    const maxJobs = options.maxJobsPerTick ?? 50;
    for (let handled = 0; handled < maxJobs && running; handled++) {
      const job = jobs.claimNext(now, options.workerId);
      if (!job) break;
      await dispatch(job, now);
    }
    // Email delivery is a dedicated queue independent of the monitoring
    // job queue (LEX-27, plan §9): a delivery failure never blocks
    // monitoring and vice-versa.
    logDispatch("email", await notifications.dispatchPendingEmail(dispatchEmailLimit));
    // Webhook channels (ntfy, Discord, Telegram, Apprise) have their own
    // per-channel retry; a failing channel never affects the others.
    logDispatch("webhook", await notifications.dispatchPendingWebhooks(dispatchEmailLimit));
  }

  return {
    start() {
      if (running) return;
      running = true;
      timer = setInterval(() => {
        runTick();
      }, options.pollIntervalMs);
      runTick();
    },
    async stop() {
      running = false;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      // Drain any in-flight tick so pending work (e.g. the dedicated email
      // queue) completes before the database closes.
      await Promise.allSettled([...inFlightTicks]);
      db.close();
    },
  };
}
