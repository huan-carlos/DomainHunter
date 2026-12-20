/**
 * Notification service (LEX-27, technical plan §9, product brief §18/§19/§22,
 * AC05, RNF-003, RNF-009, RNF-010, RNF-014).
 *
 * Responsibilities:
 *  - classify an event's channels by priority (brief §18): high/medium →
 *    email + dashboard; low → dashboard only; technical (null) → none;
 *  - create `notifications` rows keyed by `dedup_key`
 *    (sha256(domain_watch_id + event_type + bucket)) so reprocessing an event
 *    never duplicates a notification (RNF-003, UNIQUE(channel, dedup_key));
 *  - dashboard notifications are delivered by persistence (the API/UI reads
 *    the table), so they are created as SENT immediately;
 *  - email notifications start PENDING and are dispatched with a bounded
 *    number of attempts; a delivery failure marks the row FAILED and never
 *    blocks monitoring (plan §9).
 *
 * A successful email delivery also records a `NOTIFICATION_SENT` audit event
 * through the Event Engine (catalog §26, AC10).
 */
import { resolvePreference, type DomainEvent } from "@domainhunter/domain-core";
import type { DomainWatch } from "@domainhunter/domain-core";
import type {
  DomainEventRepository,
  DomainWatchRepository,
  Notification,
  NotificationChannel,
  NotificationPreferenceRepository,
  NotificationRepository,
} from "@domainhunter/domain-core";
import { computeDedupKey } from "./dedup.ts";
import type { EmailProvider } from "./email-provider.ts";
import { renderNotificationEmail, renderNotificationMessage } from "./template.ts";
import { MAX_RETRY_AFTER_MS, WEBHOOK_CHANNELS, WebhookDeliveryError, type WebhookProvider } from "./webhook-providers.ts";

export interface NotificationServiceDeps {
  notifications: NotificationRepository;
  events: DomainEventRepository;
  watches: DomainWatchRepository;
  /** Email provider; when null/undefined the email channel is skipped (dashboard-only). */
  email?: EmailProvider | null;
  /** Webhook providers (ntfy, Discord, Telegram, Apprise); each is an independent channel. */
  webhooks?: WebhookProvider[];
  /**
   * Per-event/channel/domain preferences. Absent = every eligible channel is
   * used (legacy behavior). See `resolvePreference` for the precedence and
   * the rule that keeps the panel on for CRITICAL/HIGH events.
   */
  preferences?: NotificationPreferenceRepository;
  /** Authorized recipient (RNF-010); email is skipped when absent. */
  emailTo?: string;
  /** Clock for timestamps (defaults to now, ISO-8601 UTC). */
  clock?: () => string;
  /** Max delivery attempts for an email notification (default 3). */
  maxAttempts?: number;
  /** Max delivery attempts for a webhook notification (default `maxAttempts` when set, else 5). */
  webhookMaxAttempts?: number;
  /** How long a SENDING reservation lives before it is considered abandoned (default 5 min). */
  sendingTimeoutMs?: number;
  /** Dedup bucket width in ms (default 1 hour, plan §5). */
  dedupBucketMs?: number;
}

export interface NotificationService {
  /** Create notifications for one persisted event, deduplicated (RNF-003). */
  processEvent(watch: DomainWatch, event: DomainEvent): Notification[];
  /** Create notifications for many events. */
  processEvents(watch: DomainWatch, events: DomainEvent[]): Notification[];
  /** Dispatch pending email notifications with limited retry. */
  dispatchPendingEmail(limit?: number): Promise<DispatchSummary>;
  /** Dispatch pending webhook notifications (every configured channel, independently). */
  dispatchPendingWebhooks(limit?: number): Promise<DispatchSummary>;
}

export interface DispatchSummary {
  attempted: number;
  sent: number;
  failed: number;
  errors: string[];
}

/**
 * Channels for a notification priority (product brief §18, plan §9):
 * high/medium → email + dashboard; low → dashboard only; technical (null) →
 * no notification.
 */
export function channelsForPriority(priority: string | null): NotificationChannel[] {
  if (priority == null) return [];
  if (priority === "LOW") return ["dashboard"];
  return ["email", "dashboard"];
}

/** Lead time and expiration cycle carried in the evidence of an approaching-expiration event. */
function noticeInfo(event: DomainEvent): { noticeDays?: number; expirationAt?: string } {
  if (event.type !== "DOMAIN_APPROACHING_EXPIRATION") return {};
  try {
    const evidence = JSON.parse(event.evidenceJson) as { noticeDays?: unknown; expirationAt?: unknown };
    if (typeof evidence.noticeDays !== "number") return {};
    return {
      noticeDays: evidence.noticeDays,
      ...(typeof evidence.expirationAt === "string" ? { expirationAt: evidence.expirationAt } : {}),
    };
  } catch {
    return {};
  }
}

/** Wait before retrying a webhook after its Nth failed attempt: 30 s, 2 min, then 10 min. */
export const WEBHOOK_BACKOFF_MS: readonly number[] = [30_000, 120_000, 600_000];

export function webhookBackoffMs(attempts: number): number {
  return WEBHOOK_BACKOFF_MS[Math.min(Math.max(attempts, 1), WEBHOOK_BACKOFF_MS.length) - 1]!;
}

const WEBHOOK_CHANNEL_SET: ReadonlySet<string> = new Set(WEBHOOK_CHANNELS);

export function createNotificationService(deps: NotificationServiceDeps): NotificationService {
  const clock = deps.clock ?? (() => new Date().toISOString());
  const maxAttempts = deps.maxAttempts ?? 3;
  const webhookMaxAttempts = deps.webhookMaxAttempts ?? deps.maxAttempts ?? 5;
  const sendingTimeoutMs = deps.sendingTimeoutMs ?? 5 * 60 * 1000;
  const bucketMs = deps.dedupBucketMs ?? 60 * 60 * 1000;
  const webhooks = deps.webhooks ?? [];
  const emailEnabled = deps.email != null && deps.emailTo != null && deps.emailTo.length > 0;

  function createForChannel(
    watch: DomainWatch,
    event: DomainEvent,
    channel: NotificationChannel,
  ): Notification | null {
    const dedupKey = computeDedupKey({
      domainWatchId: watch.id,
      eventType: event.type,
      occurredAt: event.occurredAt,
      bucketMs,
      ...noticeInfo(event),
    });
    const existing = deps.notifications.findByDedupKey(channel, dedupKey);
    if (existing) return null;

    const createdAt = clock();
    const isDashboard = channel === "dashboard";
    return deps.notifications.create({
      domainWatchId: watch.id,
      domainEventId: event.id,
      channel,
      priority: event.priority ?? "LOW",
      dedupKey,
      status: isDashboard ? "SENT" : "PENDING",
      attempts: 0,
      maxAttempts: WEBHOOK_CHANNEL_SET.has(channel) ? webhookMaxAttempts : maxAttempts,
      lastError: null,
      sentAt: isDashboard ? createdAt : null,
    });
  }

  function processEvent(watch: DomainWatch, event: DomainEvent): Notification[] {
    const channels = channelsForPriority(event.priority);
    if (channels.length === 0) return [];
    const created: Notification[] = [];
    const rules = deps.preferences?.rulesFor(watch.id) ?? [];
    const allowed = (channel: NotificationChannel): boolean =>
      resolvePreference(rules, {
        domainWatchId: watch.id,
        eventType: event.type,
        channel,
        priority: event.priority,
      }).enabled;
    for (const channel of channels) {
      if (channel === "email" && !emailEnabled) continue;
      if (!allowed(channel)) continue;
      const notification = createForChannel(watch, event, channel);
      if (notification) created.push(notification);
    }
    // Webhook channels follow the email rule: anything above LOW priority.
    if (channels.includes("email")) {
      for (const provider of webhooks) {
        if (!allowed(provider.channel)) continue;
        const notification = createForChannel(watch, event, provider.channel);
        if (notification) created.push(notification);
      }
    }
    return created;
  }

  function processEvents(watch: DomainWatch, events: DomainEvent[]): Notification[] {
    const created: Notification[] = [];
    for (const event of events) {
      created.push(...processEvent(watch, event));
    }
    return created;
  }

  /**
   * Deliver the pending notifications of one channel with limited retry. A
   * failure is recorded on that notification only and never affects others.
   */
  async function dispatchChannel(
    channel: NotificationChannel,
    send: (watch: DomainWatch, event: DomainEvent) => Promise<void>,
    limit: number,
  ): Promise<DispatchSummary> {
    const nowIso = clock();
    // Rows abandoned in SENDING by a crashed dispatcher go back to the queue.
    deps.notifications.recoverStale(
      channel,
      new Date(Date.parse(nowIso) - sendingTimeoutMs).toISOString(),
    );
    // Reserve atomically: overlapping dispatches never share a row. The
    // reserved rows already carry the incremented `attempts`.
    const pending = deps.notifications.claimPending(channel, nowIso, limit);
    const summary: DispatchSummary = { attempted: 0, sent: 0, failed: 0, errors: [] };

    for (const notification of pending) {
      summary.attempted += 1;
      try {
        const watch = deps.watches.findById(notification.domainWatchId);
        if (!watch) {
          throw new Error(`watch ${notification.domainWatchId} not found`);
        }
        const event = deps.events.findById(notification.domainEventId);
        if (!event) {
          throw new Error(`event ${notification.domainEventId} not found`);
        }
        await send(watch, event);
        deps.notifications.update(notification.id, {
          status: "SENT",
          lockedAt: null,
          lastError: null,
          sentAt: clock(),
        });
        deps.events.create({
          domainWatchId: watch.id,
          type: "NOTIFICATION_SENT",
          source: "system",
          sourceVersion: "notification-service@v1",
          occurredAt: clock(),
          previousValue: null,
          newValue: notification.channel,
          evidenceJson: JSON.stringify({ channel: notification.channel, notificationId: notification.id }),
          priority: null,
        });
        summary.sent += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const attempts = notification.attempts;
        const permanent = error instanceof WebhookDeliveryError && error.permanent;
        const failed = permanent || attempts >= notification.maxAttempts;
        // Webhooks back off (30 s, 2 min, 10 min) and honour Retry-After;
        // email keeps its immediate retry.
        let nextAttemptAt: string | null = null;
        if (!failed && WEBHOOK_CHANNEL_SET.has(channel)) {
          const retryAfter = error instanceof WebhookDeliveryError ? Math.min(error.retryAfterMs ?? 0, MAX_RETRY_AFTER_MS) : 0;
          const delay = Math.max(webhookBackoffMs(attempts), retryAfter);
          nextAttemptAt = new Date(Date.parse(clock()) + delay).toISOString();
        }
        deps.notifications.update(notification.id, {
          attempts,
          lastError: message,
          lockedAt: null,
          nextAttemptAt,
          status: failed ? "FAILED" : "PENDING",
        });
        summary.failed += failed ? 1 : 0;
        summary.errors.push(`${notification.id}: ${message}`);
      }
    }
    return summary;
  }

  async function dispatchPendingEmail(limit = 50): Promise<DispatchSummary> {
    if (!emailEnabled) return { attempted: 0, sent: 0, failed: 0, errors: [] };
    const provider = deps.email!;
    return dispatchChannel(
      "email",
      async (watch, event) => {
        const email = renderNotificationEmail({
          domain: watch.domain,
          eventType: event.type,
          priority: event.priority,
          occurredAt: event.occurredAt,
          status: watch.status,
        });
        await provider.send({
          to: deps.emailTo!,
          subject: email.subject,
          text: email.text,
          html: email.html,
        });
      },
      limit,
    );
  }

  async function dispatchPendingWebhooks(limit = 50): Promise<DispatchSummary> {
    const total: DispatchSummary = { attempted: 0, sent: 0, failed: 0, errors: [] };
    for (const provider of webhooks) {
      const result = await dispatchChannel(
        provider.channel,
        async (watch, event) => {
          const { title, body } = renderNotificationMessage({
            domain: watch.domain,
            eventType: event.type,
            priority: event.priority,
            occurredAt: event.occurredAt,
            status: watch.status,
          });
          await provider.send({ title, body, priority: event.priority });
        },
        limit,
      );
      total.attempted += result.attempted;
      total.sent += result.sent;
      total.failed += result.failed;
      total.errors.push(...result.errors);
    }
    return total;
  }

  return { processEvent, processEvents, dispatchPendingEmail, dispatchPendingWebhooks };
}

export type { Notification, NotificationChannel };
