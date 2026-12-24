/**
 * DomainHunter web API client (LEX-26, technical plan §10/§11).
 *
 * Talks to the `apps/server` HTTP API over `fetch`. The base URL comes from
 * `DOMAINHUNTER_API_URL` (default `http://127.0.0.1:3000`). The client is a
 * thin typed wrapper: response DTOs mirror `serializeWatch`/`serializeEvent`
 * in `apps/server/src/http/app.ts`.
 */
import {
  type DomainEventSource,
  type DomainEventType,
  type DomainWatchStatus,
  type MonitoringPhase,
  type MonitoringState,
  type WatchPriority,
  noopLogger,
  type Logger,
} from "@domainhunter/domain-core";

/** Wire shape of a watch, as returned by the API (`serializeWatch`). */
export interface DomainWatchDto {
  id: string;
  domain: string;
  status: DomainWatchStatus;
  rawLastStatus: string | null;
  priority: WatchPriority;
  monitoringState: MonitoringState;
  phase: MonitoringPhase;
  createdAt: string;
  lastCheckAt: string | null;
  nextCheckAt: string;
  expirationAt: string | null;
  lastKnownOwner: string | null;
  lastKnownOwnerId: string | null;
  releaseStartAt: string | null;
  releaseEndAt: string | null;
  lastWhoisCheckAt: string | null;
  lastRdapCheckAt: string | null;
  lastIsavailCheckAt: string | null;
  lastSuccessfulCheckAt: string | null;
  availableSince: string | null;
  checkFailureCount: number;
  clientVersions: Record<string, string> | null;
  tags: string[];
  notes: string | null;
}

/** Wire shape of an audit event, as returned by the API. */
export interface DomainEventDto {
  id: string;
  type: DomainEventType;
  source: DomainEventSource;
  sourceVersion: string;
  occurredAt: string;
  previousValue: string | null;
  newValue: string | null;
  evidence: unknown;
  priority: string | null;
}

export interface TimelineDto {
  domainId: string;
  events: DomainEventDto[];
}

/** Uma alteração observada (`GET /domains/:id/changes`). */
export interface ObservedChangeDto {
  observedAt: string;
  source: string;
  changes: {
    campo: string;
    antes: string | boolean | string[] | null;
    depois: string | boolean | string[] | null;
    adicionados?: string[];
    removidos?: string[];
  }[];
}

/** DNS atual e histórico (`GET /domains/:id/dns`). */
export interface DnsDto {
  enabled: boolean;
  intervalHours: number;
  current: { observedAt: string; records: Record<string, string[]> } | null;
  history: {
    observedAt: string;
    changes: { tipo: string; antes: string[]; depois: string[]; adicionados: string[]; removidos: string[] }[];
  }[];
}

/** Certificado SSL atual e histórico (`GET /domains/:id/ssl`). */
export interface SslDto {
  enabled: boolean;
  intervalHours: number;
  current: {
    observedAt: string;
    state: "valid" | "expiring" | "invalid" | "none";
    daysRemaining: number | null;
    certificate: {
      fingerprint: string;
      issuer: string;
      subject: string;
      sans: string[];
      validFrom: string;
      validTo: string;
      authorized: boolean;
      authorizationError: string | null;
    } | null;
  } | null;
  history: { observedAt: string; state: string; fingerprint: string | null; validTo: string | null }[];
}

/** Wire shape of a dashboard notification (RF-020, `serializeDashboardNotification`). */
export interface NotificationDto {
  id: string;
  domainId: string;
  domain: string | null;
  eventType: string | null;
  priority: string;
  channel: string;
  status: string;
  readAt: string | null;
  createdAt: string;
}

/** Wire shape of notification settings (RF-021). */
export interface NotificationSettingsDto {
  notificationEmail: string | null;
  /** Longest lead time (kept as an integer for older clients). */
  expirationNoticeDays: number;
  expirationNoticeDaysList: number[];
}

/** Uma configuração editável pela tela (`GET /app-settings`). */
export interface AppSettingDto {
  key: string;
  envVar: string;
  section: "digest" | "email" | "monitoring" | "general";
  type: "int" | "bool" | "text" | "list";
  label: string;
  description: string;
  value: string | number | boolean | null;
  source: "db" | "env" | "default";
  default: string | number | boolean | null;
}

/** Segredo do ambiente: só informa se está definido, nunca o valor. */
export interface AppSecretDto {
  envVar: string;
  label: string;
  configured: boolean;
}

export interface AppSettingsDto {
  settings: AppSettingDto[];
  secrets: AppSecretDto[];
}

/** One cell of the event x channel matrix (`GET /notification-preferences`). */
export interface PreferenceCellDto {
  eventType: string;
  channel: string;
  enabled: boolean;
  /** True when the value comes from the level above (global default or system default). */
  inherited: boolean;
}

export interface PreferenceMatrixDto {
  /** Channels active in this instance. */
  channels: string[];
  preferences: PreferenceCellDto[];
}

export interface PreferenceRuleDto {
  eventType: string;
  channel: string;
  enabled: boolean;
}

/** Source-level outcome of the initial check (LEX-20 diagnostic). */
export interface InitialCheckDto {
  succeeded: boolean;
  sources: Record<"whois" | "rdap" | "isavail", "ok" | "error" | "skipped">;
}

/** Result of a successful `POST /domains` (AC01/AC02/AC03). */
export interface RegisterDomainResult {
  watch: DomainWatchDto;
  initialCheck: InitialCheckDto;
}

export type RegisterDomainOutcome =
  | { kind: "created"; result: RegisterDomainResult }
  | { kind: "already_watched"; domain: string; watch: DomainWatchDto };

/** One item of an import/batch report. */
export interface ImportResultDto {
  domain: string;
  status: "created" | "duplicate" | "invalid";
  id?: string;
  error?: string;
  line?: number;
}

/** Wire shape of `GET /stats` (`DashboardStats` in domain-core). */
export interface StatsDto {
  generatedAt: string;
  totals: { domains: number; active: number; paused: number; available: number };
  byStatus: Record<string, number>;
  byPhase: Record<string, number>;
  byPriority: Record<string, number>;
  byTag: { name: string; count: number }[];
  upcomingExpirations: { id: string; domain: string; status: string; expirationAt: string; daysLeft: number }[];
  upcomingReleases: {
    id: string;
    domain: string;
    status: string;
    releaseStartAt: string;
    releaseEndAt: string | null;
    daysUntilStart: number;
  }[];
  expirationTimeline: { month: string; count: number }[];
  recentActivity: { date: string; total: number; critical: number; high: number }[];
}

/** Server-side filters of `GET /domains`. */
export interface DomainListQuery {
  q?: string;
  /** Required tags (AND). */
  tags?: string[];
  /** Any of these statuses. */
  status?: string[];
  priority?: string;
  sort?: string;
  order?: "asc" | "desc";
}

export interface DomainApiClient {
  getStats(): Promise<StatsDto>;
  listDomains(query?: DomainListQuery): Promise<{ domains: DomainWatchDto[] }>;
  /** Names of every tag in use (`GET /tags`). */
  listTags(): Promise<string[]>;
  getDomain(id: string): Promise<DomainWatchDto>;
  getTimeline(id: string): Promise<DomainEventDto[]>;
  /** Alterações observadas entre consultas (`GET /domains/:id/changes`). */
  getChanges(id: string): Promise<ObservedChangeDto[]>;
  /** DNS atual e histórico de mudanças (`GET /domains/:id/dns`). */
  getDns(id: string): Promise<DnsDto>;
  /** Certificado SSL atual e histórico (`GET /domains/:id/ssl`). */
  getSsl(id: string): Promise<SslDto>;
  registerDomain(domain: string): Promise<RegisterDomainOutcome>;
  requestCheck(id: string): Promise<void>;
  setMonitoringState(id: string, state: "ACTIVE" | "PAUSED"): Promise<void>;
  /** `PATCH /domains/:id` with tags (replaces the set) and/or notes. */
  updateDomainDetails(id: string, patch: { tags?: string[]; notes?: string | null }): Promise<void>;
  deleteDomain(id: string): Promise<void>;
  listNotifications(): Promise<{ notifications: NotificationDto[] }>;
  markNotificationRead(id: string): Promise<NotificationDto>;
  clearNotifications(): Promise<{ cleared: number }>;
  /** iCalendar export (`GET /calendar.ics`), optionally for a single domain. */
  getCalendar(domainId?: string): Promise<string>;
  /** Feed RSS (`GET /events.rss`), opcionalmente de um domínio. */
  getEventsRss(domainId?: string): Promise<string>;
  /** `POST /domains/import` with a raw CSV or JSON body. */
  importDomains(body: string, contentType: "text/csv" | "application/json"): Promise<{ results: ImportResultDto[] }>;
  /** `GET /domains/export` as raw text. */
  exportDomains(format: "csv" | "json"): Promise<string>;
  getNotificationPreferences(): Promise<PreferenceMatrixDto>;
  saveNotificationPreferences(rules: PreferenceRuleDto[]): Promise<PreferenceMatrixDto>;
  getDomainNotificationPreferences(id: string): Promise<PreferenceMatrixDto>;
  saveDomainNotificationPreferences(id: string, rules: PreferenceRuleDto[]): Promise<PreferenceMatrixDto>;
  resetDomainNotificationPreferences(id: string): Promise<PreferenceMatrixDto>;
  bulkSetNotificationPreference(input: {
    domainIds: string[];
    eventType: string;
    channel: string;
    enabled: boolean;
  }): Promise<{ applied: number; unknown: string[] }>;
  getSettings(): Promise<NotificationSettingsDto>;
  saveSettings(patch: { notificationEmail?: string | null; expirationNoticeDaysList?: number[] }): Promise<NotificationSettingsDto>;
  /** `POST /digest/send`: pede o envio imediato do resumo semanal (202). */
  requestDigestSend(): Promise<void>;
  /** `GET /app-settings`: configurações editáveis, origem de cada valor e segredos configurados. */
  getAppSettings(): Promise<AppSettingsDto>;
  /** `PUT /app-settings`: `null` remove a sobrescrita; tudo ou nada. */
  saveAppSettings(settings: Record<string, string | null>): Promise<AppSettingsDto>;
  /** `POST /app-settings/test-email`: envia um e-mail de teste. */
  sendTestEmail(): Promise<void>;
  listApiTokens(): Promise<ApiTokenDto[]>;
  createApiToken(input: { name: string; scope: "read" | "write"; expiresInDays?: number }): Promise<CreatedApiTokenDto>;
  revokeApiToken(id: string): Promise<void>;
}

export interface ApiClientOptions {
  baseUrl: string;
  /** Injectable for tests (defaults to global fetch). */
  fetchImpl?: typeof fetch;
  /**
   * Bearer token sent in `Authorization` on every API call. Lives only on the
   * web server (`DOMAINHUNTER_API_TOKEN`); it is never rendered to the browser.
   */
  apiToken?: string;
  /** Registra cada chamada à API (método, caminho, status, duração e falhas de rede). */
  logger?: Logger;
}

/** Metadata of an API token (never includes the secret). */
export interface ApiTokenDto {
  id: string;
  name: string;
  prefix: string;
  scope: "read" | "write";
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** Creation response: the plain token is returned exactly once. */
export interface CreatedApiTokenDto extends ApiTokenDto {
  token: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  /** Mensagens por campo (`errors` de `PUT /app-settings`), quando existirem. */
  readonly fieldErrors: Record<string, string>;

  constructor(
    status: number,
    message: string,
    code: string | null = null,
    fieldErrors: Record<string, string> = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

function normalizeBaseUrl(raw: string): string {
  return raw.replace(/\/+$/, "");
}

async function readJson(res: Response): Promise<unknown> {
  if (res.status === 204) return null;
  const text = await res.text();
  if (text.length === 0) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function createApiClient(options: ApiClientOptions): DomainApiClient {
  const base = normalizeBaseUrl(options.baseUrl);
  const rawFetch = options.fetchImpl ?? fetch;
  const apiToken = options.apiToken;
  /** Every API call goes through here so the Bearer header is never forgotten. */
  const logger = options.logger ?? noopLogger;
  const doFetch: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    if (apiToken != null && apiToken !== "") headers.set("authorization", `Bearer ${apiToken}`);
    const method = init?.method ?? "GET";
    const path = String(input).slice(base.length).split("?")[0] || "/";
    const startedAt = performance.now();
    try {
      const res = await rawFetch(input, { ...init, headers });
      const fields = { method, path, status: res.status, durationMs: Math.round(performance.now() - startedAt) };
      if (res.status >= 500) logger.error("api.request.failed", fields);
      else if (res.status >= 400) logger.warn("api.request.rejected", fields);
      else logger.debug("api.request", fields);
      return res;
    } catch (error) {
      // O motivo real (ECONNREFUSED, ENOTFOUND, timeout) fica na `cause` do erro.
      logger.error("api.request.network_error", {
        method,
        path,
        apiUrl: base,
        durationMs: Math.round(performance.now() - startedAt),
        error,
      });
      throw error;
    }
  };

  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    let res: Response;
    try {
      const headers = new Headers({ "content-type": "application/json" });
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
      res = await doFetch(`${base}${path}`, { ...init, headers });
    } catch (error) {
      throw new ApiError(0, error instanceof Error ? error.message : "network error", "network_error");
    }
    const body = await readJson(res);
    if (!res.ok) {
      const message =
        body != null && typeof body === "object" && "message" in body && typeof body.message === "string"
          ? body.message
          : `request failed with status ${res.status}`;
      const code =
        body != null && typeof body === "object" && "error" in body && typeof body.error === "string"
          ? body.error
          : null;
      const fieldErrors: Record<string, string> = {};
      const raw = body != null && typeof body === "object" && "errors" in body ? (body as { errors: unknown }).errors : null;
      if (raw != null && typeof raw === "object") {
        for (const [key, value] of Object.entries(raw)) if (typeof value === "string") fieldErrors[key] = value;
      }
      throw new ApiError(res.status, message, code, fieldErrors);
    }
    return body as T;
  }

  return {
    async getStats() {
      return request<StatsDto>(`/stats`);
    },
    async listDomains(query) {
      const params = new URLSearchParams();
      if (query?.q) params.set("q", query.q);
      for (const tag of query?.tags ?? []) params.append("tag", tag);
      if (query?.status && query.status.length > 0) params.set("status", query.status.join(","));
      if (query?.priority) params.set("priority", query.priority);
      if (query?.sort) params.set("sort", query.sort);
      if (query?.order) params.set("order", query.order);
      const qs = params.toString();
      return request<{ domains: DomainWatchDto[] }>(qs === "" ? `/domains` : `/domains?${qs}`);
    },
    async listTags() {
      const body = await request<{ tags: { name: string }[] }>(`/tags`);
      return body.tags.map((t) => t.name);
    },
    async getDomain(id: string) {
      return request<DomainWatchDto>(`/domains/${encodeURIComponent(id)}`);
    },
    async getTimeline(id: string) {
      const dto = await request<TimelineDto>(`/domains/${encodeURIComponent(id)}/timeline`);
      return dto.events;
    },
    async getChanges(id: string) {
      const dto = await request<{ changes: ObservedChangeDto[] }>(
        `/domains/${encodeURIComponent(id)}/changes`,
      );
      return dto.changes;
    },
    async getDns(id: string) {
      return request<DnsDto>(`/domains/${encodeURIComponent(id)}/dns`);
    },
    async getSsl(id: string) {
      return request<SslDto>(`/domains/${encodeURIComponent(id)}/ssl`);
    },
    async registerDomain(domain: string): Promise<RegisterDomainOutcome> {
      let res: Response;
      try {
        res = await doFetch(`${base}/domains`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ domain }),
        });
      } catch (error) {
        throw new ApiError(0, error instanceof Error ? error.message : "network error", "network_error");
      }
      const body = await readJson(res);
      if (res.status === 409) {
        const domainName =
          body != null && typeof body === "object" && "domain" in body && typeof body.domain === "string"
            ? body.domain
            : domain;
        const watch = (body as { watch?: DomainWatchDto }).watch ?? null;
        if (watch != null) return { kind: "already_watched", domain: domainName, watch };
        const error = new ApiError(res.status, "Domínio já está sendo monitorado.", "domain_already_watched");
        throw error;
      }
      if (!res.ok) {
        const message =
          body != null && typeof body === "object" && "message" in body && typeof body.message === "string"
            ? body.message
            : `request failed with status ${res.status}`;
        const code =
          body != null && typeof body === "object" && "error" in body && typeof body.error === "string"
            ? body.error
            : null;
        throw new ApiError(res.status, message, code);
      }
      const payload = body as DomainWatchDto & { initialCheck?: InitialCheckDto };
      if (payload.initialCheck == null) {
        // Should not happen for a 201; treat as created without diagnostics.
        return { kind: "created" as const, result: { watch: payload, initialCheck: { succeeded: true, sources: { whois: "ok", rdap: "ok", isavail: "ok" } } } };
      }
      const { initialCheck, ...watch } = payload;
      return { kind: "created" as const, result: { watch, initialCheck } };
    },
    async requestCheck(id: string) {
      await request<{ status: string }>(`/domains/${encodeURIComponent(id)}/check`, { method: "POST" });
    },
    async setMonitoringState(id: string, state: "ACTIVE" | "PAUSED") {
      await request<DomainWatchDto>(`/domains/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify({ monitoringState: state }),
      });
    },
    async updateDomainDetails(id: string, patch: { tags?: string[]; notes?: string | null }) {
      await request<DomainWatchDto>(`/domains/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
    },
    async deleteDomain(id: string) {
      await request<null>(`/domains/${encodeURIComponent(id)}`, { method: "DELETE" });
    },
    async listNotifications() {
      return request<{ notifications: NotificationDto[] }>(`/notifications`);
    },
    async markNotificationRead(id: string) {
      return request<NotificationDto>(`/notifications/${encodeURIComponent(id)}/read`, { method: "POST" });
    },
    async clearNotifications() {
      return request<{ cleared: number }>(`/notifications/clear`, { method: "POST" });
    },
    async getCalendar(domainId?: string) {
      const query = domainId != null ? `?domain=${encodeURIComponent(domainId)}` : "";
      let res: Response;
      try {
        res = await doFetch(`${base}/calendar.ics${query}`);
      } catch (error) {
        throw new ApiError(0, error instanceof Error ? error.message : "network error", "network_error");
      }
      const text = await res.text();
      if (!res.ok) throw new ApiError(res.status, `request failed with status ${res.status}`);
      return text;
    },
    async getEventsRss(domainId?: string) {
      const query = domainId != null ? `?domain=${encodeURIComponent(domainId)}` : "";
      let res: Response;
      try {
        res = await doFetch(`${base}/events.rss${query}`);
      } catch (error) {
        throw new ApiError(0, error instanceof Error ? error.message : "network error", "network_error");
      }
      const text = await res.text();
      if (!res.ok) throw new ApiError(res.status, `request failed with status ${res.status}`);
      return text;
    },
    async importDomains(body, contentType) {
      return request<{ results: ImportResultDto[] }>(`/domains/import`, {
        method: "POST",
        headers: { "content-type": contentType },
        body,
      });
    },
    async exportDomains(format) {
      let res: Response;
      try {
        res = await doFetch(`${base}/domains/export?format=${format}`);
      } catch (error) {
        throw new ApiError(0, error instanceof Error ? error.message : "network error", "network_error");
      }
      const text = await res.text();
      if (!res.ok) throw new ApiError(res.status, `request failed with status ${res.status}`);
      return text;
    },
    async getNotificationPreferences() {
      return request<PreferenceMatrixDto>(`/notification-preferences`);
    },
    async saveNotificationPreferences(rules) {
      return request<PreferenceMatrixDto>(`/notification-preferences`, {
        method: "PUT",
        body: JSON.stringify({ preferences: rules }),
      });
    },
    async getDomainNotificationPreferences(id) {
      return request<PreferenceMatrixDto>(`/domains/${encodeURIComponent(id)}/notification-preferences`);
    },
    async saveDomainNotificationPreferences(id, rules) {
      return request<PreferenceMatrixDto>(`/domains/${encodeURIComponent(id)}/notification-preferences`, {
        method: "PUT",
        body: JSON.stringify({ preferences: rules }),
      });
    },
    async resetDomainNotificationPreferences(id) {
      return request<PreferenceMatrixDto>(`/domains/${encodeURIComponent(id)}/notification-preferences`, {
        method: "DELETE",
      });
    },
    async bulkSetNotificationPreference(input) {
      return request<{ applied: number; unknown: string[] }>(`/notification-preferences/bulk`, {
        method: "POST",
        body: JSON.stringify(input),
      });
    },
    async getSettings() {
      return request<NotificationSettingsDto>(`/settings`);
    },
    async saveSettings(patch) {
      return request<NotificationSettingsDto>(`/settings`, {
        method: "PUT",
        body: JSON.stringify(patch),
      });
    },
    async requestDigestSend() {
      await request<unknown>(`/digest/send`, { method: "POST" });
    },
    async getAppSettings() {
      return request<AppSettingsDto>(`/app-settings`);
    },
    async saveAppSettings(settings) {
      return request<AppSettingsDto>(`/app-settings`, {
        method: "PUT",
        body: JSON.stringify({ settings }),
      });
    },
    async sendTestEmail() {
      await request<unknown>(`/app-settings/test-email`, { method: "POST" });
    },
    async listApiTokens() {
      const body = await request<{ tokens: ApiTokenDto[] }>(`/api-tokens`);
      return body.tokens;
    },
    async createApiToken(input) {
      return request<CreatedApiTokenDto>(`/api-tokens`, {
        method: "POST",
        body: JSON.stringify(input),
      });
    },
    async revokeApiToken(id: string) {
      await request<unknown>(`/api-tokens/${encodeURIComponent(id)}`, { method: "DELETE" });
    },
  };
}
