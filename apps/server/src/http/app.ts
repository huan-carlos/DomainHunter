/**
 * DomainHunter HTTP API (LEX-20/LEX-26, technical plan §10).
 *
 * Routes:
 *   POST /domains            — register a `.br` domain, run the initial
 *                              check and return the initial diagnostic
 *                              (AC01/AC02/AC03)
 *   POST /domains/batch      — register up to 200 domains, per-item report
 *   POST /domains/import     — import CSV/JSON (raw body, max 1 MB)
 *   GET  /domains/export     — export CSV (default) or JSON (?format=)
 *   GET  /domains            — list watched domains (filters: q, tag, status,
 *                              priority, monitoringState; sort, order)
 *   GET  /tags               — tags with domain counts
 *   GET  /stats              — dashboard figures (totals, breakdowns, upcoming
 *                              expirations/releases, timelines)
 *   GET/PUT /notification-preferences           — global alert rules
 *   GET/PUT/DELETE /domains/:id/notification-preferences — per-domain overrides
 *   POST /notification-preferences/bulk         — one rule for many domains
 *   GET  /domains/:id        — detail (state, dates, monitoring)
 *   GET  /domains/:id/timeline — audit event timeline (RF-017, AC10)
 *   GET  /domains/:id/changes — alterações observadas entre consultas WHOIS/RDAP
 *   GET  /domains/:id/dns    — DNS atual e histórico de mudanças (monitoramento opt-in)
 *   GET  /domains/:id/ssl    — certificado SSL atual e histórico (monitoramento opt-in)
 *   POST /domains/:id/check  — manual immediate check (enqueue job, RF-027)
 *   PATCH /domains/:id       — pause/resume monitoring (RF-022), tags and notes
 *   DELETE /domains/:id      — stop/remove monitoring (RF-023)
 *   GET/PUT /app-settings    — configurações editáveis pela tela (valor, origem, padrão); PUT é atômico
 *   POST /app-settings/test-email — envia um e-mail de teste (202; 409 sem SMTP/destinatário; 502 se o envio falhar)
 *   POST /digest/send        — pede o envio imediato do resumo semanal (202; 409 sem e-mail)
 *   GET  /calendar.ics       — iCalendar export (optional ?domain=<id>)
 *   GET  /events.rss         — feed RSS 2.0 dos 50 eventos notificáveis mais recentes (?domain=<id>)
 *   GET  /metrics            — métricas Prometheus (texto 0.0.4)
 *   GET  /health             — healthcheck
 *
 * Responses are JSON; dates are ISO-8601 UTC (RNF-018). The app is built on
 * Node built-ins and is dependency-free beyond the DomainHunter packages.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  errorStack,
  noopLogger,
  type Logger,
  type DomainEvent,
  type DomainEventRepository,
  type DomainWatch,
  type DomainWatchRepository,
  type AppSecretStatus,
  type AppSettingView,
  type ApplyAppSettingsResult,
  type MonitoringState,
  type Notification,
  type NotificationChannel,
  type NotificationPreferenceRepository,
  type NotificationRepository,
  type NotificationSettingsRepository,
  isPreferenceChannel,
  isPreferenceEventType,
  PREFERENCE_EVENT_TYPES,
  type PreferenceInput,
  type PreferenceRule,
  DEFAULT_EXPIRATION_NOTICE_DAYS,
  generateCalendar,
  generateRss,
  renderPrometheus,
  RSS_MAX_ITEMS,
  type EventFeedRepository,
  type MetricsRepository,
  normalizeNoticeDays,
  type PhaseFrequency,
  type ReleaseProcessRepository,
  type ScheduledJobRepository,
  type StatsRepository,
  type DomainSnapshotRepository,
  observedChanges,
  dnsHistory,
  type DnsSnapshotRepository,
  sslDaysRemaining,
  sslState,
  type SslSnapshotRepository,
  type TagRepository,
  type WeeklyDigestRepository,
  normalizeNotes,
  normalizeTags,
  TagValidationError,
} from "@domainhunter/domain-core";
import type { MonitoringPhase } from "@domainhunter/domain-core";
import type { IsavailProvider, RdapProvider, WhoisProvider } from "@domainhunter/providers";
import { BrDomainError, registerDomain, type RegisterOptions } from "../application/registration.ts";
import { MAX_BATCH_SIZE, registerBatch, type BatchItemInput } from "../application/batch.ts";
import {
  exportCsv,
  exportJson,
  ImportFormatError,
  parseImportCsv,
  parseImportJson,
} from "../application/import-export.ts";
import { DomainQueryError, parseDomainQuery, queryWatches } from "../application/domain-query.ts";

export interface DomainAppDeps {
  watches: DomainWatchRepository;
  events: DomainEventRepository;
  jobs: ScheduledJobRepository;
  /** Dashboard notification repository (LEX-27, RF-020). */
  notifications?: NotificationRepository;
  /** Notification settings (RF-021): alert email + expiration lead time. */
  settings?: NotificationSettingsRepository;
  /** Notification preferences per event, channel and domain. */
  preferences?: NotificationPreferenceRepository;
  /** Channels active in this instance (defaults to the panel only). */
  activeChannels?: () => NotificationChannel[];
  /** Per-domain tags (also used by filters and import/export). */
  tags?: TagRepository;
  /** Instantâneos WHOIS/RDAP (`GET /domains/:id/changes`). */
  snapshots?: DomainSnapshotRepository;
  /** Instantâneos de DNS (`GET /domains/:id/dns`). */
  dnsSnapshots?: DnsSnapshotRepository;
  /** Configuração do monitoramento de DNS (padrão: desligado, 24 h). */
  dnsMonitor?: () => { enabled: boolean; intervalHours: number };
  /** Instantâneos de SSL (`GET /domains/:id/ssl`). */
  sslSnapshots?: SslSnapshotRepository;
  /** Configuração do monitoramento de SSL (padrão: desligado, 24 h). */
  sslMonitor?: () => { enabled: boolean; intervalHours: number };
  /** Aggregated dashboard statistics (`GET /stats`). */
  stats?: StatsRepository;
  /** Pedidos de envio do resumo semanal (`POST /digest/send`); o worker envia. */
  digests?: WeeklyDigestRepository;
  /** True quando SMTP e destinatário estão configurados (padrão: falso). */
  digestEmailConfigured?: () => boolean;
  /** Eventos notificáveis para o feed RSS (`GET /events.rss`). */
  eventFeed?: EventFeedRepository;
  /** Contagens agregadas para `GET /metrics`. */
  metrics?: MetricsRepository;
  /** URL pública do painel (`DOMAINHUNTER_PUBLIC_URL`); base dos links do feed. Função: relida a cada requisição. */
  publicUrl?: string | (() => string | undefined);
  /** Configurações editáveis pela tela (`/app-settings`). */
  appSettings?: AppSettingsApi;
  /** Versão exposta em `domainhunter_build_info`. */
  version?: string;
  /** Release processes, used by the calendar export. */
  releaseProcesses?: ReleaseProcessRepository;
  providers: {
    whois: WhoisProvider;
    rdap: RdapProvider;
    isavail: IsavailProvider;
  };
  /** Clock for timestamps (defaults to now, ISO-8601 UTC). */
  clock?: () => string;
  /** Logger estruturado (padrão: silencioso). */
  logger?: Logger;
  /** Phase→frequency overrides (RNF-021). */
  frequencies?: Partial<Record<MonitoringPhase, PhaseFrequency>>;
  /** Pre-expiration window for phase B derivation (defaults to 45 days). */
  approachingWindowMs?: number;
}

export type TestEmailOutcome =
  | { status: "sent" }
  | { status: "incomplete" }
  | { status: "failed"; message: string };

export interface AppSettingsApi {
  list(): AppSettingView[];
  secrets(): AppSecretStatus[];
  apply(patch: Record<string, unknown>): ApplyAppSettingsResult;
  sendTestEmail(): Promise<TestEmailOutcome>;
}

export interface DomainApp {
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
}

const MAX_BODY_BYTES = 1024 * 1024;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "connection": "close",
  });
  res.end(JSON.stringify(body));
}

async function readRawBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error("request body too large");
      Object.assign(error, { code: "BODY_TOO_LARGE" });
      throw error;
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const raw = await readRawBody(req);
  if (raw.length === 0) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    const error = new Error("invalid JSON body");
    Object.assign(error, { code: "INVALID_JSON" });
    throw error;
  }
}

/** Flat JSON representation of a watch for API responses. */
function serializeWatch(watch: DomainWatch): Record<string, unknown> {
  return {
    id: watch.id,
    domain: watch.domain,
    status: watch.status,
    rawLastStatus: watch.rawLastStatus,
    priority: watch.priority,
    monitoringState: watch.monitoringState,
    phase: watch.phase,
    createdAt: watch.createdAt,
    lastCheckAt: watch.lastCheckAt,
    nextCheckAt: watch.nextCheckAt,
    expirationAt: watch.expirationAt,
    lastKnownOwner: watch.lastKnownOwner,
    lastKnownOwnerId: watch.lastKnownOwnerId,
    releaseStartAt: watch.releaseStartAt,
    releaseEndAt: watch.releaseEndAt,
    lastWhoisCheckAt: watch.lastWhoisCheckAt,
    lastRdapCheckAt: watch.lastRdapCheckAt,
    lastIsavailCheckAt: watch.lastIsavailCheckAt,
    lastSuccessfulCheckAt: watch.lastSuccessfulCheckAt,
    availableSince: watch.availableSince,
    checkFailureCount: watch.checkFailureCount,
    clientVersions: watch.clientVersions,
    notes: watch.notes,
  };
}

function serializeEvent(event: DomainEvent): Record<string, unknown> {
  return {
    id: event.id,
    type: event.type,
    source: event.source,
    sourceVersion: event.sourceVersion,
    occurredAt: event.occurredAt,
    previousValue: event.previousValue,
    newValue: event.newValue,
    evidence: parseEvidence(event.evidenceJson),
    priority: event.priority,
  };
}

function parseEvidence(evidenceJson: string): unknown {
  try {
    return JSON.parse(evidenceJson);
  } catch {
    return evidenceJson;
  }
}

/** Flat JSON representation of a dashboard notification (RF-020). */
function serializeNotification(notification: Notification): Record<string, unknown> {
  return {
    id: notification.id,
    channel: notification.channel,
    priority: notification.priority,
    status: notification.status,
    attempts: notification.attempts,
    sentAt: notification.sentAt,
    readAt: notification.readAt,
    createdAt: notification.createdAt,
  };
}

/**
 * Dashboard notification enriched with the watched domain and the event type
 * (RF-020): the dashboard panel shows priority, type, domain and timestamp.
 */
function serializeDashboardNotification(
  notification: Notification,
  watch: DomainWatch | undefined,
  event: DomainEvent | undefined,
): Record<string, unknown> {
  return {
    id: notification.id,
    domainId: notification.domainWatchId,
    domain: watch?.domain ?? null,
    eventType: event?.type ?? null,
    priority: notification.priority,
    channel: notification.channel,
    status: notification.status,
    readAt: notification.readAt,
    createdAt: notification.createdAt,
  };
}

const MAX_BULK_PREFERENCE_DOMAINS = 500;

class PreferenceValidationError extends Error {}

/** Validates `{ preferences: [{ eventType, channel, enabled }] }`. */
function parsePreferenceList(body: unknown): PreferenceInput[] {
  const list = (body as { preferences?: unknown } | null | undefined)?.preferences;
  if (!Array.isArray(list)) throw new PreferenceValidationError("preferences deve ser uma lista");
  const seen = new Set<string>();
  return list.map((raw) => {
    const item = (raw ?? {}) as { eventType?: unknown; channel?: unknown; enabled?: unknown };
    if (!isPreferenceEventType(item.eventType)) {
      throw new PreferenceValidationError(`eventType desconhecido: ${String(item.eventType)}`);
    }
    if (!isPreferenceChannel(item.channel)) {
      throw new PreferenceValidationError(`channel desconhecido: ${String(item.channel)}`);
    }
    if (typeof item.enabled !== "boolean") throw new PreferenceValidationError("enabled deve ser booleano");
    const key = `${item.eventType}|${item.channel}`;
    if (seen.has(key)) throw new PreferenceValidationError(`regra duplicada: ${key}`);
    seen.add(key);
    return { eventType: item.eventType, channel: item.channel, enabled: item.enabled };
  });
}

export function createDomainApp(deps: DomainAppDeps): DomainApp {
  const logger = deps.logger ?? noopLogger;
  /**
   * Full event x active-channel matrix. `inherited` is true when the value
   * comes from the level above (domain view: the global set or the default;
   * global view: the default, i.e. enabled).
   */
  function preferenceMatrix(domainWatchId: string | null): Record<string, unknown> {
    const channels = deps.activeChannels?.() ?? ["dashboard"];
    const global = deps.preferences?.listGlobal() ?? [];
    const own = domainWatchId != null ? (deps.preferences?.listForDomain(domainWatchId) ?? []) : global;
    const find = (rules: PreferenceRule[], eventType: string, channel: string) =>
      rules.find((r) => r.eventType === eventType && r.channel === channel);
    const preferences = PREFERENCE_EVENT_TYPES.flatMap((eventType) =>
      channels.map((channel) => {
        const rule = find(own, eventType, channel);
        if (rule) return { eventType, channel, enabled: rule.enabled, inherited: false };
        const fallback = domainWatchId != null ? find(global, eventType, channel) : undefined;
        return { eventType, channel, enabled: fallback?.enabled ?? true, inherited: true };
      }),
    );
    return { channels, preferences };
  }

  async function readPreferenceBody(req: IncomingMessage, res: ServerResponse): Promise<{ ok: true; body: unknown } | { ok: false }> {
    try {
      return { ok: true, body: await readJsonBody(req) };
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "BODY_TOO_LARGE") sendJson(res, 413, { error: "body_too_large" });
      else sendJson(res, 400, { error: "invalid_json" });
      return { ok: false };
    }
  }

  function sendPreferenceError(res: ServerResponse, error: unknown): void {
    if (error instanceof PreferenceValidationError) {
      sendJson(res, 400, { error: "invalid_preferences", message: error.message });
      return;
    }
    throw error;
  }

  /** GET/PUT /notification-preferences (global set). */
  async function handleGlobalPreferences(method: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!deps.preferences) {
      sendJson(res, 501, { error: "preferences_unavailable" });
      return;
    }
    if (method === "PUT") {
      const read = await readPreferenceBody(req, res);
      if (!read.ok) return;
      try {
        deps.preferences.replaceGlobal(parsePreferenceList(read.body), deps.activeChannels?.() ?? ["dashboard"]);
      } catch (error) {
        sendPreferenceError(res, error);
        return;
      }
    }
    sendJson(res, 200, preferenceMatrix(null));
  }

  /** GET/PUT/DELETE /domains/:id/notification-preferences. */
  async function handleDomainPreferences(
    id: string,
    method: string,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (!deps.preferences) {
      sendJson(res, 501, { error: "preferences_unavailable" });
      return;
    }
    if (!deps.watches.findById(id)) {
      sendJson(res, 404, { error: "not_found", id });
      return;
    }
    if (method === "PUT") {
      const read = await readPreferenceBody(req, res);
      if (!read.ok) return;
      try {
        deps.preferences.replaceForDomain(id, parsePreferenceList(read.body), deps.activeChannels?.() ?? ["dashboard"]);
      } catch (error) {
        sendPreferenceError(res, error);
        return;
      }
    } else if (method === "DELETE") {
      deps.preferences.clearForDomain(id);
    }
    sendJson(res, 200, preferenceMatrix(id));
  }

  /** POST /notification-preferences/bulk: one rule applied to many domains. */
  async function handleBulkPreferences(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!deps.preferences) {
      sendJson(res, 501, { error: "preferences_unavailable" });
      return;
    }
    const read = await readPreferenceBody(req, res);
    if (!read.ok) return;
    const body = (read.body ?? {}) as { domainIds?: unknown; eventType?: unknown; channel?: unknown; enabled?: unknown };
    let message: string | null = null;
    if (!Array.isArray(body.domainIds) || body.domainIds.length === 0 || !body.domainIds.every((v) => typeof v === "string")) {
      message = "domainIds deve ser uma lista não vazia de textos";
    } else if (body.domainIds.length > MAX_BULK_PREFERENCE_DOMAINS) {
      message = `no máximo ${MAX_BULK_PREFERENCE_DOMAINS} domínios por requisição`;
    } else if (!isPreferenceEventType(body.eventType)) {
      message = "eventType desconhecido";
    } else if (!isPreferenceChannel(body.channel)) {
      message = "channel desconhecido";
    } else if (typeof body.enabled !== "boolean") {
      message = "enabled deve ser booleano";
    }
    if (message != null) {
      sendJson(res, 400, { error: "invalid_preferences", message });
      return;
    }
    const ids = [...new Set(body.domainIds as string[])];
    const known = ids.filter((id) => deps.watches.findById(id) != null);
    const unknown = ids.filter((id) => !known.includes(id));
    deps.preferences.upsertMany(known, {
      eventType: body.eventType as PreferenceInput["eventType"],
      channel: body.channel as PreferenceInput["channel"],
      enabled: body.enabled as boolean,
    });
    sendJson(res, 200, { applied: known.length, unknown });
  }

  /** Watch JSON plus its tags (empty when no tag store is configured). */
  function serializeWatchWithTags(watch: DomainWatch, tags?: readonly string[]): Record<string, unknown> {
    return { ...serializeWatch(watch), tags: tags ?? deps.tags?.tagsFor(watch.id) ?? [] };
  }

  /** Dashboard notifications across all watched domains, newest first (RF-020). */
  function handleGetDashboardNotifications(_req: IncomingMessage, res: ServerResponse): void {
    if (!deps.notifications) {
      sendJson(res, 200, { notifications: [] });
      return;
    }
    const notifications = deps.notifications.findByChannel("dashboard", 100);
    const items = notifications.map((notification) => {
      const watch = deps.watches.findById(notification.domainWatchId);
      const event = deps.events.findById(notification.domainEventId);
      return serializeDashboardNotification(notification, watch ?? undefined, event ?? undefined);
    });
    sendJson(res, 200, { notifications: items });
  }

  /** Mark a dashboard notification as read (RF-020). */
  function handlePostNotificationRead(id: string, _req: IncomingMessage, res: ServerResponse): void {
    if (!deps.notifications) {
      sendJson(res, 404, { error: "not_found", id });
      return;
    }
    const notification = deps.notifications.findById(id);
    if (!notification) {
      sendJson(res, 404, { error: "not_found", id });
      return;
    }
    const readAt = deps.clock?.() ?? new Date().toISOString();
    deps.notifications.markRead(id, readAt);
    sendJson(res, 200, serializeNotification(deps.notifications.findById(id) ?? notification));
  }

  /** Clear (delete) all dashboard notifications (RF-020). */
  function handlePostNotificationsClear(_req: IncomingMessage, res: ServerResponse): void {
    if (!deps.notifications) {
      sendJson(res, 200, { cleared: 0 });
      return;
    }
    let cleared = 0;
    for (const notification of deps.notifications.findByChannel("dashboard", 1000)) {
      if (deps.notifications.delete(notification.id)) cleared += 1;
    }
    sendJson(res, 200, { cleared });
  }

  /** POST /digest/send: enfileira o envio imediato do resumo; o worker entrega. */
  function handlePostDigestSend(res: ServerResponse): void {
    if (!deps.digests) {
      sendJson(res, 501, { error: "digest_unavailable" });
      return;
    }
    if (!(deps.digestEmailConfigured?.() ?? false)) {
      sendJson(res, 409, {
        error: "email_not_configured",
        message: "Configure o SMTP e o destinatário (em /settings ou por DOMAINHUNTER_NOTIFICATION_EMAIL_TO) para enviar o resumo.",
      });
      return;
    }
    const request = deps.digests.requestManual(deps.clock?.() ?? new Date().toISOString());
    sendJson(res, 202, { status: "queued", requestId: request.id });
  }

  function appSettingsPayload(api: AppSettingsApi): Record<string, unknown> {
    return { settings: api.list(), secrets: api.secrets() };
  }

  /** GET /app-settings: cada chave com valor efetivo, origem e padrão; segredos só como configurado/não. */
  function handleGetAppSettings(res: ServerResponse): void {
    if (!deps.appSettings) {
      sendJson(res, 501, { error: "app_settings_unavailable" });
      return;
    }
    sendJson(res, 200, appSettingsPayload(deps.appSettings));
  }

  /** PUT /app-settings: `{ settings: { chave: valor | null } }`, tudo ou nada. */
  async function handlePutAppSettings(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const api = deps.appSettings;
    if (!api) {
      sendJson(res, 501, { error: "app_settings_unavailable" });
      return;
    }
    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "BODY_TOO_LARGE") sendJson(res, 413, { error: "body_too_large" });
      else sendJson(res, 400, { error: "invalid_json" });
      return;
    }
    const patch = (body as { settings?: unknown } | undefined)?.settings;
    if (patch == null || typeof patch !== "object" || Array.isArray(patch)) {
      sendJson(res, 400, {
        error: "invalid_settings",
        message: "Envie { settings: { chave: valor | null } }.",
        errors: {},
      });
      return;
    }
    const result = api.apply(patch as Record<string, unknown>);
    if (!result.ok) {
      sendJson(res, 400, {
        error: "invalid_settings",
        message: Object.values(result.errors).join(" "),
        errors: result.errors,
      });
      return;
    }
    // Só os nomes das chaves vão para o log, nunca os valores.
    if (result.changed.length > 0) console.info(`configurações alteradas: ${result.changed.join(", ")}`);
    sendJson(res, 200, { ...appSettingsPayload(api), changed: result.changed });
  }

  /** POST /app-settings/test-email: envia um e-mail de teste ao destinatário configurado. */
  async function handlePostTestEmail(res: ServerResponse): Promise<void> {
    if (!deps.appSettings) {
      sendJson(res, 501, { error: "app_settings_unavailable" });
      return;
    }
    const outcome = await deps.appSettings.sendTestEmail();
    if (outcome.status === "incomplete") {
      sendJson(res, 409, {
        error: "email_not_configured",
        message: "Informe o servidor SMTP e o destinatário para enviar o e-mail de teste.",
      });
      return;
    }
    if (outcome.status === "failed") {
      sendJson(res, 502, { error: "email_send_failed", message: outcome.message });
      return;
    }
    sendJson(res, 202, { status: "sent" });
  }

  /** Read notification settings (RF-021): alert email + expiration lead time. */
  function handleGetSettings(_req: IncomingMessage, res: ServerResponse): void {
    if (!deps.settings) {
      sendJson(res, 200, settingsPayload(null, [...DEFAULT_EXPIRATION_NOTICE_DAYS]));
      return;
    }
    const settings = deps.settings.get();
    sendJson(res, 200, settingsPayload(settings.notificationEmail, settings.expirationNoticeDays));
  }

  /**
   * Wire shape of the settings. `expirationNoticeDays` stays an integer (the
   * longest lead time) for older clients; the full list is `expirationNoticeDaysList`.
   */
  function settingsPayload(notificationEmail: string | null, list: readonly number[]) {
    return {
      notificationEmail,
      expirationNoticeDays: list.length > 0 ? Math.max(...list) : 0,
      expirationNoticeDaysList: [...list],
    };
  }

  /** Update notification settings (RF-021). */
  async function handlePutSettings(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!deps.settings) {
      sendJson(res, 501, { error: "settings_unavailable" });
      return;
    }
    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "BODY_TOO_LARGE") {
        sendJson(res, 413, { error: "body_too_large" });
        return;
      }
      sendJson(res, 400, { error: "invalid_json" });
      return;
    }
    const notificationEmail = (body as { notificationEmail?: unknown } | undefined)?.notificationEmail;
    const rawDays = body as { expirationNoticeDays?: unknown; expirationNoticeDaysList?: unknown } | undefined;
    // The list wins when both are sent.
    const expirationNoticeDays =
      rawDays?.expirationNoticeDaysList !== undefined ? rawDays.expirationNoticeDaysList : rawDays?.expirationNoticeDays;
    const daysField = rawDays?.expirationNoticeDaysList !== undefined ? "expirationNoticeDaysList" : "expirationNoticeDays";

    if (notificationEmail !== undefined && notificationEmail !== null && typeof notificationEmail !== "string") {
      sendJson(res, 400, { error: "invalid_email", message: "notificationEmail must be a string or null" });
      return;
    }
    let noticeDays: number[] | undefined;
    if (expirationNoticeDays !== undefined) {
      const result =
        daysField === "expirationNoticeDaysList" && !Array.isArray(expirationNoticeDays)
          ? ({ ok: false, message: "must be an array" } as const)
          : normalizeNoticeDays(expirationNoticeDays);
      if (!result.ok) {
        sendJson(res, 400, {
          error: "invalid_expiration_notice_days",
          message: `${daysField} invalid: ${result.message}`,
        });
        return;
      }
      noticeDays = result.value;
    }

    const patch: { notificationEmail?: string | null; expirationNoticeDays?: number[] } = {};
    if (notificationEmail !== undefined) {
      patch.notificationEmail = notificationEmail === "" ? null : (notificationEmail as string).trim();
    }
    if (noticeDays !== undefined) {
      patch.expirationNoticeDays = noticeDays;
    }
    const settings = deps.settings.update(patch);
    sendJson(res, 200, settingsPayload(settings.notificationEmail, settings.expirationNoticeDays));
  }

  async function handlePostDomains(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "BODY_TOO_LARGE") {
        logger.warn("domain.register.rejected", { reason: "body_too_large" });
        sendJson(res, 413, { error: "body_too_large" });
        return;
      }
      logger.warn("domain.register.rejected", { reason: "invalid_json" });
      sendJson(res, 400, { error: "invalid_json" });
      return;
    }

    const domain = (body as { domain?: unknown } | undefined)?.domain;
    if (typeof domain !== "string" || domain.trim().length === 0) {
      logger.warn("domain.register.rejected", { reason: "domain_required" });
      sendJson(res, 400, { error: "invalid_domain", message: "domain is required" });
      return;
    }

    let result;
    try {
      result = await registerDomain(domain, {
        watches: deps.watches,
        events: deps.events,
        jobs: deps.jobs,
        providers: deps.providers,
        ...(deps.clock != null ? { clock: deps.clock } : {}),
        ...(deps.frequencies != null ? { frequencies: deps.frequencies } : {}),
        ...(deps.approachingWindowMs != null
          ? { approachingWindowMs: deps.approachingWindowMs }
          : {}),
        ...(deps.settings != null ? { settings: deps.settings } : {}),
        ...(deps.tags != null ? { tags: deps.tags } : {}),
        ...(deps.snapshots != null ? { snapshots: deps.snapshots } : {}),
        logger,
      });
    } catch (error) {
      if (error instanceof BrDomainError) {
        logger.warn("domain.register.rejected", { input: error.input, code: error.code, reason: error.message });
        sendJson(res, 400, {
          error: "invalid_domain",
          code: error.code,
          message: error.message,
          domain: error.input,
        });
        return;
      }
      throw error;
    }

    if (result.kind === "already_watching") {
      logger.info("domain.register.duplicate", { domain: result.watch.domain, watchId: result.watch.id });
      sendJson(res, 409, {
        error: "domain_already_watched",
        domain: result.watch.domain,
        watch: serializeWatchWithTags(result.watch),
      });
      return;
    }

    sendJson(res, 201, {
      ...serializeWatchWithTags(result.watch),
      initialCheck: result.diagnostic,
    });
  }

  /**
   * Shared by batch and import. Domains are registered right away and their
   * initial checks stay queued as `INITIAL` jobs: the worker runs them with its
   * own spacing/retry, so the request never waits for provider queries.
   */
  async function runBatch(items: BatchItemInput[]): Promise<unknown[]> {
    const results = await registerBatch(items, {
      logger,
      register: (domain: string, options: RegisterOptions) =>
        registerDomain(
          domain,
          {
            watches: deps.watches,
            events: deps.events,
            jobs: deps.jobs,
            providers: deps.providers,
            ...(deps.clock != null ? { clock: deps.clock } : {}),
            ...(deps.frequencies != null ? { frequencies: deps.frequencies } : {}),
            ...(deps.approachingWindowMs != null
              ? { approachingWindowMs: deps.approachingWindowMs }
              : {}),
            ...(deps.settings != null ? { settings: deps.settings } : {}),
            ...(deps.tags != null ? { tags: deps.tags } : {}),
            ...(deps.snapshots != null ? { snapshots: deps.snapshots } : {}),
            logger,
          },
          { ...options, deferInitialCheck: true },
        ),
    });
    const counts: Record<string, number> = {};
    for (const result of results) {
      const status = String((result as { status?: unknown }).status);
      counts[status] = (counts[status] ?? 0) + 1;
    }
    logger.info("domain.batch.done", { total: results.length, ...counts });
    return results;
  }

  async function handlePostBatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      if ((error as { code?: string }).code === "BODY_TOO_LARGE") {
        logger.warn("domain.batch.rejected", { reason: "body_too_large" });
        sendJson(res, 413, { error: "body_too_large" });
        return;
      }
      logger.warn("domain.batch.rejected", { reason: "invalid_json" });
      sendJson(res, 400, { error: "invalid_json" });
      return;
    }
    const domains = (body as { domains?: unknown } | undefined)?.domains;
    if (!Array.isArray(domains) || domains.some((d) => typeof d !== "string")) {
      sendJson(res, 400, { error: "invalid_domains", message: "domains must be an array of strings" });
      return;
    }
    if (domains.length > MAX_BATCH_SIZE) {
      sendJson(res, 400, {
        error: "batch_too_large",
        message: `at most ${MAX_BATCH_SIZE} domains per request`,
      });
      return;
    }
    const results = await runBatch((domains as string[]).map((domain) => ({ domain })));
    sendJson(res, 200, { results });
  }

  async function handlePostImport(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const contentType = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (contentType !== "text/csv" && contentType !== "application/json") {
      sendJson(res, 415, {
        error: "unsupported_media_type",
        message: "use Content-Type text/csv or application/json",
      });
      return;
    }
    let raw: string;
    try {
      raw = await readRawBody(req);
    } catch {
      sendJson(res, 413, { error: "body_too_large" });
      return;
    }
    let items: BatchItemInput[];
    try {
      items =
        contentType === "text/csv" ? parseImportCsv(raw) : parseImportJson(JSON.parse(raw) as unknown);
    } catch (error) {
      if (error instanceof ImportFormatError) {
        logger.warn("domain.import.rejected", { reason: "invalid_import", detail: error.message });
        sendJson(res, 400, { error: "invalid_import", message: error.message });
        return;
      }
      logger.warn("domain.import.rejected", { reason: "invalid_json" });
      sendJson(res, 400, { error: "invalid_json" });
      return;
    }
    const results = await runBatch(items);
    sendJson(res, 200, { results });
  }

  function handleGetExport(url: URL, res: ServerResponse): void {
    const format = url.searchParams.get("format") ?? "csv";
    if (format !== "csv" && format !== "json") {
      sendJson(res, 400, { error: "invalid_format", message: "format must be csv or json" });
      return;
    }
    const watches = deps.watches.findAll();
    const isCsv = format === "csv";
    res.writeHead(200, {
      "content-type": isCsv ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="domainhunter-domains.${format}"`,
      "connection": "close",
    });
    const tagsByWatch = deps.tags?.tagsByWatch() ?? new Map<string, string[]>();
    res.end(isCsv ? exportCsv(watches, tagsByWatch) : exportJson(watches, tagsByWatch));
  }

  function handleGetDomains(url: URL, res: ServerResponse): void {
    let query;
    try {
      query = parseDomainQuery(url.searchParams);
    } catch (error) {
      if (error instanceof DomainQueryError) {
        sendJson(res, 400, { error: "invalid_query", message: error.message });
        return;
      }
      throw error;
    }
    const tagsByWatch = deps.tags?.tagsByWatch() ?? new Map<string, string[]>();
    const watches = queryWatches(deps.watches.findAll(), tagsByWatch, query);
    sendJson(res, 200, { domains: watches.map((w) => serializeWatchWithTags(w, tagsByWatch.get(w.id) ?? [])) });
  }

  function handleGetTags(res: ServerResponse): void {
    sendJson(res, 200, { tags: deps.tags?.listWithCounts() ?? [] });
  }

  function handleGetStats(res: ServerResponse): void {
    if (deps.stats == null) {
      sendJson(res, 404, { error: "not_found" });
      return;
    }
    sendJson(res, 200, deps.stats.compute(deps.clock?.() ?? new Date().toISOString()));
  }

  function handleGetDomain(id: string, _req: IncomingMessage, res: ServerResponse): void {
    const watch = deps.watches.findById(id);
    if (!watch) {
      sendJson(res, 404, { error: "not_found", id });
      return;
    }
    sendJson(res, 200, serializeWatchWithTags(watch));
  }

  function handleGetTimeline(id: string, _req: IncomingMessage, res: ServerResponse): void {
    const watch = deps.watches.findById(id);
    if (!watch) {
      sendJson(res, 404, { error: "not_found", id });
      return;
    }
    sendJson(res, 200, {
      domainId: id,
      events: deps.events.findByDomainWatchId(id).map(serializeEvent),
    });
  }

  /** Alterações observadas entre consultas bem-sucedidas (WHOIS/RDAP). */
  function handleGetChanges(id: string, url: URL, res: ServerResponse): void {
    const watch = deps.watches.findById(id);
    if (!watch) {
      sendJson(res, 404, { error: "not_found", id });
      return;
    }
    let limit = 20;
    const rawLimit = url.searchParams.get("limit");
    if (rawLimit != null) {
      if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 100) {
        sendJson(res, 400, {
          error: "invalid_limit",
          message: "limit deve ser um inteiro de 1 a 100",
        });
        return;
      }
      limit = Number(rawLimit);
    }
    const stored = deps.snapshots?.findByDomainWatchId(id) ?? [];
    sendJson(res, 200, { domainId: id, changes: observedChanges(stored, limit) });
  }

  /** DNS atual e histórico de mudanças; `enabled` informa se o monitoramento está ligado. */
  function handleGetDns(id: string, url: URL, res: ServerResponse): void {
    const watch = deps.watches.findById(id);
    if (!watch) {
      sendJson(res, 404, { error: "not_found", id });
      return;
    }
    let limit = 20;
    const rawLimit = url.searchParams.get("limit");
    if (rawLimit != null) {
      if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 50) {
        sendJson(res, 400, {
          error: "invalid_limit",
          message: "limit deve ser um inteiro de 1 a 50",
        });
        return;
      }
      limit = Number(rawLimit);
    }
    const config = deps.dnsMonitor?.() ?? { enabled: false, intervalHours: 24 };
    const stored = deps.dnsSnapshots?.findByDomainWatchId(id) ?? [];
    const current = stored[0];
    sendJson(res, 200, {
      domainId: id,
      enabled: config.enabled,
      intervalHours: config.intervalHours,
      current: current != null ? { observedAt: current.observedAt, records: current.records } : null,
      history: dnsHistory(stored, limit),
    });
  }

  /** Certificado SSL atual e histórico; `enabled` informa se o monitoramento está ligado. */
  function handleGetSsl(id: string, url: URL, res: ServerResponse): void {
    const watch = deps.watches.findById(id);
    if (!watch) {
      sendJson(res, 404, { error: "not_found", id });
      return;
    }
    let limit = 20;
    const rawLimit = url.searchParams.get("limit");
    if (rawLimit != null) {
      if (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 50) {
        sendJson(res, 400, {
          error: "invalid_limit",
          message: "limit deve ser um inteiro de 1 a 50",
        });
        return;
      }
      limit = Number(rawLimit);
    }
    const config = deps.sslMonitor?.() ?? { enabled: false, intervalHours: 24 };
    const now = deps.clock?.() ?? new Date().toISOString();
    const stored = deps.sslSnapshots?.findByDomainWatchId(id) ?? [];
    const current = stored[0];
    sendJson(res, 200, {
      domainId: id,
      enabled: config.enabled,
      intervalHours: config.intervalHours,
      current:
        current != null
          ? {
              observedAt: current.observedAt,
              state: sslState(current.certificate, now),
              daysRemaining:
                current.certificate != null ? sslDaysRemaining(current.certificate.validTo, now) : null,
              certificate: current.certificate,
            }
          : null,
      history: stored.slice(0, limit).map((snap) => ({
        observedAt: snap.observedAt,
        state: sslState(snap.certificate, snap.observedAt),
        fingerprint: snap.certificate?.fingerprint ?? null,
        validTo: snap.certificate?.validTo ?? null,
      })),
    });
  }

  /** Dashboard notifications for a domain (RF-020, LEX-27). */
  function handleGetNotifications(id: string, _req: IncomingMessage, res: ServerResponse): void {
    const watch = deps.watches.findById(id);
    if (!watch) {
      sendJson(res, 404, { error: "not_found", id });
      return;
    }
    const notifications = deps.notifications?.findByDomainWatchId(id) ?? [];
    sendJson(res, 200, {
      domainId: id,
      notifications: notifications.map(serializeNotification),
    });
  }

  /**
   * Manual immediate check (RF-027). Enqueues an INITIAL job on the
   * persistent queue so the automations worker runs the same WHOIS/RDAP +
   * ISAVAIL cadastral check as the initial diagnostic, without blocking the
   * HTTP response. Idempotent: re-running enqueues another check.
   */
  function handlePostDomainCheck(id: string, _req: IncomingMessage, res: ServerResponse): void {
    const watch = deps.watches.findById(id);
    if (!watch) {
      sendJson(res, 404, { error: "not_found", id });
      return;
    }
    const now = deps.clock?.() ?? new Date().toISOString();
    const job = deps.jobs.create({
      domainWatchId: id,
      kind: "INITIAL",
      runAt: now,
    });
    logger.info("domain.check.queued", { domain: watch.domain, watchId: id, jobId: job.id });
    sendJson(res, 202, {
      status: "queued",
      job: { id: job.id, kind: job.kind, runAt: job.runAt },
      watch: serializeWatchWithTags(watch),
    });
  }

  /** Pause or resume monitoring (RF-022). */
  async function handlePatchDomain(id: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const watch = deps.watches.findById(id);
    if (!watch) {
      sendJson(res, 404, { error: "not_found", id });
      return;
    }
    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "BODY_TOO_LARGE") {
        sendJson(res, 413, { error: "body_too_large" });
        return;
      }
      sendJson(res, 400, { error: "invalid_json" });
      return;
    }
    const fields = (body ?? {}) as { monitoringState?: unknown; tags?: unknown; notes?: unknown };
    const hasState = fields.monitoringState !== undefined;
    const hasTags = fields.tags !== undefined;
    const hasNotes = fields.notes !== undefined;
    if (!hasTags && !hasNotes && fields.monitoringState !== "PAUSED" && fields.monitoringState !== "ACTIVE") {
      sendJson(res, 400, {
        error: "invalid_monitoring_state",
        message: "monitoringState must be PAUSED or ACTIVE",
      });
      return;
    }
    if (hasState && fields.monitoringState !== "PAUSED" && fields.monitoringState !== "ACTIVE") {
      sendJson(res, 400, {
        error: "invalid_monitoring_state",
        message: "monitoringState must be PAUSED or ACTIVE",
      });
      return;
    }
    let tags: string[] | undefined;
    let notes: string | null | undefined;
    try {
      if (hasTags) tags = normalizeTags(fields.tags);
      if (hasNotes) notes = normalizeNotes(fields.notes);
    } catch (error) {
      if (error instanceof TagValidationError) {
        sendJson(res, 400, { error: "invalid_tags_or_notes", message: error.message });
        return;
      }
      throw error;
    }
    if (tags != null && deps.tags == null) {
      sendJson(res, 501, { error: "tags_unavailable", message: "tag store not configured" });
      return;
    }
    const patch: Partial<DomainWatch> = {};
    if (hasState) patch.monitoringState = fields.monitoringState as MonitoringState;
    if (notes !== undefined) patch.notes = notes;
    const updated = deps.watches.update(id, patch);
    if (!updated) {
      sendJson(res, 404, { error: "not_found", id });
      return;
    }
    if (tags != null) deps.tags!.setTags(id, tags);
    logger.info("domain.updated", {
      domain: updated.domain,
      watchId: id,
      changed: [hasState && "monitoringState", hasTags && "tags", hasNotes && "notes"].filter(Boolean).join(","),
      ...(hasState ? { monitoringState: fields.monitoringState as string } : {}),
    });
    sendJson(res, 200, serializeWatchWithTags(updated));
  }

  /** Stop and remove monitoring (RF-023). Soft delete per repository. */
  function handleDeleteDomain(id: string, _req: IncomingMessage, res: ServerResponse): void {
    const watch = deps.watches.findById(id);
    if (!watch) {
      sendJson(res, 404, { error: "not_found", id });
      return;
    }
    deps.watches.delete(id);
    logger.info("domain.removed", { domain: watch.domain, watchId: id });
    res.writeHead(204, { "connection": "close" });
    res.end();
  }

  /** iCalendar export of expirations and release windows. */
  function handleGetCalendar(url: URL, res: ServerResponse): void {
    const domainId = url.searchParams.get("domain");
    let watches: DomainWatch[];
    if (domainId != null && domainId !== "") {
      const watch = deps.watches.findById(domainId);
      if (!watch) {
        sendJson(res, 404, { error: "not_found", id: domainId });
        return;
      }
      watches = [watch];
    } else {
      watches = deps.watches.findAll();
    }
    const noticeDays = deps.settings?.get().expirationNoticeDays ?? [...DEFAULT_EXPIRATION_NOTICE_DAYS];
    const domains = watches.map((watch) => ({
      watch,
      releaseProcess:
        watch.releaseProcessId != null ? (deps.releaseProcesses?.findById(watch.releaseProcessId) ?? null) : null,
    }));
    const body = generateCalendar({
      domains,
      noticeDays,
      now: deps.clock?.() ?? new Date().toISOString(),
    });
    res.writeHead(200, {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": 'inline; filename="domainhunter.ics"',
      "connection": "close",
    });
    res.end(body);
  }

  /** Feed RSS dos eventos notificáveis mais recentes. */
  function handleGetEventsRss(url: URL, res: ServerResponse): void {
    const domainId = url.searchParams.get("domain");
    let domain: string | null = null;
    if (domainId != null && domainId !== "") {
      const watch = deps.watches.findById(domainId);
      if (!watch) {
        sendJson(res, 404, { error: "not_found", id: domainId });
        return;
      }
      domain = watch.domain;
    }
    const events =
      deps.eventFeed?.listRecent({
        limit: RSS_MAX_ITEMS,
        ...(domain != null ? { domainWatchId: domainId as string } : {}),
      }) ?? [];
    const body = generateRss({
      events,
      baseUrl: (typeof deps.publicUrl === "function" ? deps.publicUrl() : deps.publicUrl) ?? null,
      domain,
      now: deps.clock?.() ?? new Date().toISOString(),
    });
    res.writeHead(200, {
      "content-type": "application/rss+xml; charset=utf-8",
      "connection": "close",
    });
    res.end(body);
  }

  /** Métricas no formato texto do Prometheus. */
  function handleGetMetrics(res: ServerResponse): void {
    if (!deps.metrics) {
      sendJson(res, 501, { error: "not_available" });
      return;
    }
    const snapshot = deps.metrics.collect(deps.clock?.() ?? new Date().toISOString());
    res.writeHead(200, {
      "content-type": "text/plain; version=0.0.4; charset=utf-8",
      "connection": "close",
    });
    res.end(renderPrometheus(snapshot, deps.version ?? "dev"));
  }

  function handleHealth(_req: IncomingMessage, res: ServerResponse): void {
    sendJson(res, 200, { status: "ok", service: "domainhunter-server" });
  }

  return {
    async handle(req, res): Promise<void> {
      try {
        const url = new URL(req.url ?? "/", "http://localhost");
        const path = url.pathname.replace(/\/+$/, "") || "/";
        const method = req.method ?? "GET";

        if (method === "GET" && path === "/health") {
          handleHealth(req, res);
          return;
        }

        if (method === "GET" && path === "/calendar.ics") {
          handleGetCalendar(url, res);
          return;
        }

        if (method === "GET" && path === "/events.rss") {
          handleGetEventsRss(url, res);
          return;
        }

        if (method === "GET" && path === "/metrics") {
          handleGetMetrics(res);
          return;
        }

        if (method === "POST" && path === "/domains/batch") {
          await handlePostBatch(req, res);
          return;
        }

        if (method === "POST" && path === "/domains/import") {
          await handlePostImport(req, res);
          return;
        }

        if (method === "GET" && path === "/domains/export") {
          handleGetExport(url, res);
          return;
        }

        if (method === "POST" && path === "/domains") {
          await handlePostDomains(req, res);
          return;
        }

        if (path === "/notification-preferences/bulk" && method === "POST") {
          await handleBulkPreferences(req, res);
          return;
        }

        if (path === "/notification-preferences" && (method === "GET" || method === "PUT")) {
          await handleGlobalPreferences(method, req, res);
          return;
        }

        const preferencesMatch = path.match(/^\/domains\/([^/]+)\/notification-preferences$/);
        if (preferencesMatch && (method === "GET" || method === "PUT" || method === "DELETE")) {
          await handleDomainPreferences(decodeURIComponent(preferencesMatch[1] ?? ""), method, req, res);
          return;
        }

        if (method === "GET" && path === "/tags") {
          handleGetTags(res);
          return;
        }

        if (method === "GET" && path === "/stats") {
          handleGetStats(res);
          return;
        }

        if (method === "GET" && path === "/domains") {
          handleGetDomains(url, res);
          return;
        }

        const domainsMatch = path.match(/^\/domains\/([^/]+)$/);
        if (domainsMatch) {
          const id = decodeURIComponent(domainsMatch[1] ?? "");
          if (method === "GET") {
            handleGetDomain(id, req, res);
            return;
          }
          if (method === "PATCH") {
            await handlePatchDomain(id, req, res);
            return;
          }
          if (method === "DELETE") {
            handleDeleteDomain(id, req, res);
            return;
          }
        }

        const checkMatch = path.match(/^\/domains\/([^/]+)\/check$/);
        if (method === "POST" && checkMatch) {
          handlePostDomainCheck(decodeURIComponent(checkMatch[1] ?? ""), req, res);
          return;
        }

        const timelineMatch = path.match(/^\/domains\/([^/]+)\/timeline$/);
        if (method === "GET" && timelineMatch) {
          handleGetTimeline(decodeURIComponent(timelineMatch[1] ?? ""), req, res);
          return;
        }

        const changesMatch = path.match(/^\/domains\/([^/]+)\/changes$/);
        if (method === "GET" && changesMatch) {
          handleGetChanges(decodeURIComponent(changesMatch[1] ?? ""), url, res);
          return;
        }

        const dnsMatch = path.match(/^\/domains\/([^/]+)\/dns$/);
        if (method === "GET" && dnsMatch) {
          handleGetDns(decodeURIComponent(dnsMatch[1] ?? ""), url, res);
          return;
        }

        const sslMatch = path.match(/^\/domains\/([^/]+)\/ssl$/);
        if (method === "GET" && sslMatch) {
          handleGetSsl(decodeURIComponent(sslMatch[1] ?? ""), url, res);
          return;
        }

        const notificationsMatch = path.match(/^\/domains\/([^/]+)\/notifications$/);
        if (method === "GET" && notificationsMatch) {
          handleGetNotifications(decodeURIComponent(notificationsMatch[1] ?? ""), req, res);
          return;
        }

        if (method === "GET" && path === "/notifications") {
          handleGetDashboardNotifications(req, res);
          return;
        }

        const notificationReadMatch = path.match(/^\/notifications\/([^/]+)\/read$/);
        if (method === "POST" && notificationReadMatch) {
          handlePostNotificationRead(decodeURIComponent(notificationReadMatch[1] ?? ""), req, res);
          return;
        }

        if (method === "POST" && path === "/notifications/clear") {
          handlePostNotificationsClear(req, res);
          return;
        }

        if (method === "POST" && path === "/digest/send") {
          handlePostDigestSend(res);
          return;
        }

        if (path === "/app-settings" && method === "GET") {
          handleGetAppSettings(res);
          return;
        }

        if (path === "/app-settings" && method === "PUT") {
          await handlePutAppSettings(req, res);
          return;
        }

        if (path === "/app-settings/test-email" && method === "POST") {
          await handlePostTestEmail(res);
          return;
        }

        if (method === "GET" && path === "/settings") {
          handleGetSettings(req, res);
          return;
        }

        if (method === "PUT" && path === "/settings") {
          await handlePutSettings(req, res);
          return;
        }

        sendJson(res, 404, { error: "not_found", path });
      } catch (error) {
        // Never echo driver/SQL messages to the client; log them instead.
        logger.error("http.unexpected_error", {
          method: req.method ?? "GET",
          path: (req.url ?? "/").split("?")[0],
          error,
          stack: errorStack(error),
        });
        sendJson(res, 500, { error: "internal_error", message: "Erro interno. Tente novamente." });
      }
    },
  };
}
