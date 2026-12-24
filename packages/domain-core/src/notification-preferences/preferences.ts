/**
 * Notification preferences: which event types reach which channels.
 *
 * Decision rule (`resolvePreference`), in order:
 *  1. PANEL LOCK: the `dashboard` channel is never disabled for events with
 *     CRITICAL or HIGH priority, so a wrong click cannot silence a critical
 *     alert. Rules for it are stored but ignored for such events.
 *  2. a rule for this domain (`domainWatchId` set);
 *  3. a global rule (`domainWatchId` null);
 *  4. the current behavior: enabled.
 */
import type { DomainEventType } from "../entities/domain-event.ts";
import type { NotificationChannel } from "../entities/notification.ts";

export const PREFERENCE_CHANNELS: readonly NotificationChannel[] = [
  "dashboard",
  "email",
  "ntfy",
  "discord",
  "telegram",
  "apprise",
];

/** Event types that can produce notifications; audit/technical ones are excluded. */
export const PREFERENCE_EVENT_TYPES: readonly DomainEventType[] = [
  "DOMAIN_CREATED_MONITOR",
  "DOMAIN_STATUS_CHANGED",
  "DOMAIN_RENEWED",
  "DOMAIN_EXPIRATION_CHANGED",
  "DOMAIN_APPROACHING_EXPIRATION",
  "DOMAIN_POST_EXPIRATION",
  "DOMAIN_RELEASE_DETECTED",
  "DOMAIN_ENTERED_RELEASE",
  "CANDIDATURE_WINDOW_OPEN",
  "CANDIDATURE_WINDOW_CLOSED",
  "COMPETITIVE_PROCESS_DETECTED",
  "RELEASE_RESULT_PUBLISHED",
  "DOMAIN_AVAILABLE",
  "DOMAIN_UNAVAILABLE",
  "CHECK_FAILED",
  "EXPIRATION_APPROACHING",
  "RELEASE_DETECTED",
  "RELEASE_CANDIDATURE_OPEN",
  "RELEASE_COMPETITIVE",
  "RELEASE_CLOSED",
  "DNS_CHANGED",
  "SSL_CHANGED",
  "SSL_EXPIRING",
  "SSL_INVALID",
];

export function isPreferenceChannel(value: unknown): value is NotificationChannel {
  return typeof value === "string" && (PREFERENCE_CHANNELS as readonly string[]).includes(value);
}

export function isPreferenceEventType(value: unknown): value is DomainEventType {
  return typeof value === "string" && (PREFERENCE_EVENT_TYPES as readonly string[]).includes(value);
}

export interface PreferenceRule {
  /** null = global default; set = override for that domain. */
  domainWatchId: string | null;
  eventType: DomainEventType;
  channel: NotificationChannel;
  enabled: boolean;
}

export interface PreferenceQuery {
  domainWatchId: string;
  eventType: string;
  channel: string;
  priority: string | null;
}

export interface PreferenceDecision {
  enabled: boolean;
  source: "locked" | "domain" | "global" | "default";
}

/** Pure decision function; see the module comment for the precedence. */
export function resolvePreference(
  rules: readonly PreferenceRule[],
  query: PreferenceQuery,
): PreferenceDecision {
  if (query.channel === "dashboard" && (query.priority === "CRITICAL" || query.priority === "HIGH")) {
    return { enabled: true, source: "locked" };
  }
  const matching = rules.filter((r) => r.eventType === query.eventType && r.channel === query.channel);
  const domainRule = matching.find((r) => r.domainWatchId === query.domainWatchId);
  if (domainRule) return { enabled: domainRule.enabled, source: "domain" };
  const globalRule = matching.find((r) => r.domainWatchId === null);
  if (globalRule) return { enabled: globalRule.enabled, source: "global" };
  return { enabled: true, source: "default" };
}

function has(env: NodeJS.ProcessEnv, key: string): boolean {
  const v = env[key]?.trim();
  return v != null && v.length > 0;
}

/**
 * Channels active in this instance, mirroring the provider wiring of the
 * automations worker: email needs an SMTP host and a recipient; each webhook
 * needs all of its required variables.
 */
export function activeChannelsFromEnv(env: NodeJS.ProcessEnv = process.env): NotificationChannel[] {
  const channels: NotificationChannel[] = ["dashboard"];
  if (has(env, "DOMAINHUNTER_SMTP_HOST") && has(env, "DOMAINHUNTER_NOTIFICATION_EMAIL_TO")) {
    channels.push("email");
  }
  if (has(env, "NTFY_URL") && has(env, "NTFY_TOPIC")) channels.push("ntfy");
  if (has(env, "DISCORD_WEBHOOK_URL")) channels.push("discord");
  if (has(env, "TELEGRAM_BOT_TOKEN") && has(env, "TELEGRAM_CHAT_ID")) channels.push("telegram");
  if (has(env, "APPRISE_API_URL") && (has(env, "APPRISE_URLS") || has(env, "APPRISE_KEY"))) {
    channels.push("apprise");
  }
  return channels;
}
