/**
 * Domain registration application service (LEX-20, technical plan §4/§5/§10,
 * product brief §12, AC01–AC03).
 *
 * `registerDomain` owns the cadastro flow end-to-end:
 *   1. normalize + validate the `.br` input (pure, `br-domain.ts`);
 *   2. create the `DomainWatch` with initial status `UNKNOWN` (AC01) and a
 *      `DOMAIN_CREATED_MONITOR` audit event;
 *   3. enqueue the initial job (`INITIAL`) on the persistent queue so the
 *      automations worker also processes it (plan §4 data flow);
 *   4. run the initial check synchronously through `createInitialCheckService`
 *      (WHOIS/RDAP cadastral + ISAVAIL availability, via the pure state
 *      machine) so the registration response carries the initial diagnostic:
 *      state, stored expiry (AC02) and `next_check_at` (AC03).
 *
 * Availability is never inferred: the state machine only reaches `AVAILABLE`
 * on a valid ISAVAIL reply (AC05/AC06, RNF-020).
 */
import {
  createInitialCheckService,
  noopLogger,
  type Logger,
  type DomainEvent,
  type DomainEventRepository,
  type DomainSnapshotRepository,
  type DomainWatch,
  type DomainWatchRepository,
  type InitialCheckSource,
  type NotificationSettingsRepository,
  type PhaseFrequency,
  type TagRepository,
  type ScheduledJobRepository,
  type WatchPriority,
} from "@domainhunter/domain-core";
import type { IsavailProvider, RdapProvider, WhoisProvider } from "@domainhunter/providers";
import type { MonitoringPhase } from "@domainhunter/domain-core";
import { BrDomainError, normalizeBrDomain } from "../domain/br-domain.ts";

/** Version identity of the registration flow (RNF-016). */
export const DOMAIN_REGISTRATION_VERSION = "domain-registration@v1";

export interface ProviderSet {
  whois: WhoisProvider;
  rdap: RdapProvider;
  isavail: IsavailProvider;
}

export interface RegistrationDeps {
  watches: DomainWatchRepository;
  events: DomainEventRepository;
  jobs: ScheduledJobRepository;
  providers: ProviderSet;
  /** Clock for timestamps (defaults to now, ISO-8601 UTC). */
  clock?: () => string;
  /** Phase→frequency overrides (RNF-021). */
  frequencies?: Partial<Record<MonitoringPhase, PhaseFrequency>>;
  /** Pre-expiration window fallback when no settings are given (45 days). */
  approachingWindowMs?: number;
  /** Notification settings: expiration notice lead times drive approaching events. */
  settings?: Pick<NotificationSettingsRepository, "get">;
  /** Tag store: applies `options.tags` (and clears stale tags on reactivation). */
  tags?: Pick<TagRepository, "setTags">;
  /** Instantâneos WHOIS/RDAP para o diff de alterações. */
  snapshots?: DomainSnapshotRepository;
  /** Registra cadastros, reativações e o resultado da checagem inicial. */
  logger?: Logger;
}

export type SourceStatus = "ok" | "error" | "skipped";

export interface InitialCheckDiagnostic {
  succeeded: boolean;
  sources: Record<InitialCheckSource, SourceStatus>;
}

export type RegisterResult =
  | {
      kind: "created";
      watch: DomainWatch;
      events: DomainEvent[];
      jobId: string;
      diagnostic: InitialCheckDiagnostic;
      /** True when a previously removed domain was reactivated. */
      reactivated: boolean;
    }
  | { kind: "already_watching"; watch: DomainWatch };

/** Throws `BrDomainError` on invalid input. */
export function normalizeDomain(input: string): string {
  return normalizeBrDomain(input);
}

export interface RegisterOptions {
  /** Initial priority (default LOW). */
  priority?: WatchPriority;
  /** Pin the priority against recalculation (default: manual iff `priority` is given). */
  priorityManual?: boolean;
  /** Initial monitoring state (default ACTIVE). */
  monitoringState?: "ACTIVE" | "PAUSED";
  /** Normalized tags and notes, applied by the caller that owns the tag store. */
  tags?: string[];
  notes?: string;
  /**
   * Skip the synchronous initial check: the domain is registered and its
   * `INITIAL` job is left queued for the worker (batch and import, so a large
   * request never waits for provider queries).
   */
  deferInitialCheck?: boolean;
}

export async function registerDomain(
  domainInput: string,
  deps: RegistrationDeps,
  options: RegisterOptions = {},
): Promise<RegisterResult> {
  const clock = deps.clock ?? (() => new Date().toISOString());
  const logger = deps.logger ?? noopLogger;
  const domain = normalizeDomain(domainInput);

  const existing = deps.watches.findByDomain(domain);
  if (existing) {
    logger.debug("domain.register.already_watching", { domain, watchId: existing.id });
    return { kind: "already_watching", watch: existing };
  }

  const createdAt = clock();
  const fields = {
    domain,
    userId: null,
    status: "UNKNOWN" as const,
    priority: options.priority ?? "LOW",
    ...((options.priorityManual ?? options.priority != null) ? { priorityManual: true } : {}),
    monitoringState: options.monitoringState ?? "ACTIVE",
    nextCheckAt: createdAt,
    phase: "A" as const,
    ...(options.notes != null ? { notes: options.notes } : {}),
  };
  // A removed domain keeps its row (domain is UNIQUE) and its event history:
  // registering it again reactivates that row instead of inserting.
  const removed = deps.watches.findByDomainIncludingDeleted(domain);
  const watch =
    (removed != null ? deps.watches.restore(removed.id, fields) : null) ?? deps.watches.create(fields);

  if (deps.tags != null) {
    const tags = options.tags ?? [];
    // A fresh row has no tags; a reactivated one must drop the old ones.
    if (tags.length > 0 || removed != null) deps.tags.setTags(watch.id, tags);
  }

  deps.events.create({
    domainWatchId: watch.id,
    type: "DOMAIN_CREATED_MONITOR",
    source: "user",
    sourceVersion: DOMAIN_REGISTRATION_VERSION,
    occurredAt: createdAt,
    previousValue: null,
    newValue: domain,
    evidenceJson: JSON.stringify({ action: "register", domain }),
    priority: options.priority ?? "LOW",
  });

  const job = deps.jobs.create({
    domainWatchId: watch.id,
    kind: "INITIAL",
    runAt: createdAt,
  });
  logger.info(removed != null ? "domain.reactivated" : "domain.registered", {
    domain,
    watchId: watch.id,
    jobId: job.id,
    priority: options.priority ?? "LOW",
    tags: options.tags?.length ?? 0,
    initialCheck: options.deferInitialCheck === true ? "deferred" : "inline",
  });

  if (options.deferInitialCheck === true) {
    return {
      kind: "created",
      watch,
      events: [],
      jobId: job.id,
      reactivated: removed != null,
      diagnostic: {
        succeeded: false,
        sources: { whois: "skipped", rdap: "skipped", isavail: "skipped" },
      },
    };
  }

  const checkService = createInitialCheckService({
    watches: deps.watches,
    events: deps.events,
    ...(deps.snapshots != null ? { snapshots: deps.snapshots } : {}),
    clock,
    ...(deps.frequencies != null ? { frequencies: deps.frequencies } : {}),
    ...(deps.approachingWindowMs != null
      ? { approachingWindowMs: deps.approachingWindowMs }
      : {}),
    ...(deps.settings != null ? { settings: deps.settings } : {}),
    logger,
  });
  const checkStartedAt = performance.now();
  const outcome = await checkService.run({
    watchId: watch.id,
    providers: {
      whois: (domain) => deps.providers.whois.query(domain),
      rdap: (domain) => deps.providers.rdap.query(domain),
      isavail: (domain) => deps.providers.isavail.check(domain),
    },
  });


  logger[outcome.technicalFailure ? "warn" : "info"]("domain.register.initial_check", {
    domain,
    watchId: watch.id,
    durationMs: Math.round(performance.now() - checkStartedAt),
    whois: outcome.sources.whois,
    rdap: outcome.sources.rdap,
    isavail: outcome.sources.isavail,
  });

  if (!outcome.watch) {
    // The watch cannot have vanished mid-flight; treat as registration
    // completed with the initial UNKNOWN state.
    return {
      kind: "created",
      watch,
      events: [],
      jobId: job.id,
      reactivated: removed != null,
      diagnostic: {
        succeeded: false,
        sources: { whois: "error", rdap: "error", isavail: "error" },
      },
    };
  }

  return {
    kind: "created",
    watch: outcome.watch,
    events: [...outcome.events],
    jobId: job.id,
    reactivated: removed != null,
    diagnostic: {
      succeeded: !outcome.technicalFailure,
      sources: outcome.sources,
    },
  };
}

export { BrDomainError };
