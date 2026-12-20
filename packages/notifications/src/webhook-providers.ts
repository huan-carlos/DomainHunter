/**
 * Webhook notification providers: ntfy, Discord, Telegram and Apprise.
 *
 * Each provider is a tiny `send(message)` object built on the native `fetch`
 * (no extra dependency). A channel is only created when its required
 * environment variables are present (`webhookProvidersFromEnv`). Delivery
 * failures throw `WebhookDeliveryError`, flagged `permanent` for HTTP 4xx
 * (except 429) so the service does not retry them; 429, 5xx, timeouts and
 * network errors are retryable. Error messages never contain tokens or
 * webhook URLs.
 */
import type { NotificationChannel } from "@domainhunter/domain-core";

export type WebhookChannel = Extract<
  NotificationChannel,
  "ntfy" | "discord" | "telegram" | "apprise"
>;

export const WEBHOOK_CHANNELS: readonly WebhookChannel[] = [
  "ntfy",
  "discord",
  "telegram",
  "apprise",
];

export interface WebhookMessage {
  title: string;
  body: string;
  /** Domain priority (CRITICAL, HIGH, MEDIUM, LOW) or null. */
  priority: string | null;
}

export interface WebhookProvider {
  readonly channel: WebhookChannel;
  send(message: WebhookMessage): Promise<void>;
}

export const WEBHOOK_TIMEOUT_MS = 10_000;

/** Longest wait a server's Retry-After can impose on us (1 hour). */
export const MAX_RETRY_AFTER_MS = 60 * 60 * 1000;

/**
 * Parse a Retry-After header (delay-seconds or HTTP date) into milliseconds
 * from `nowMs`, capped at one hour. Returns undefined when absent/invalid.
 */
export function parseRetryAfter(value: string | null | undefined, nowMs: number = Date.now()): number | undefined {
  if (value == null) return undefined;
  const text = value.trim();
  if (text.length === 0) return undefined;
  if (/^\d+$/.test(text)) return Math.min(Number(text) * 1000, MAX_RETRY_AFTER_MS);
  const at = /[a-z]/i.test(text) ? Date.parse(text) : Number.NaN;
  if (Number.isNaN(at)) return undefined;
  return Math.min(Math.max(at - nowMs, 0), MAX_RETRY_AFTER_MS);
}

export class WebhookDeliveryError extends Error {
  readonly permanent: boolean;
  /** Server-requested wait before the next attempt (Retry-After), already capped. */
  readonly retryAfterMs: number | undefined;
  constructor(message: string, permanent: boolean, retryAfterMs?: number) {
    super(message);
    this.name = "WebhookDeliveryError";
    this.permanent = permanent;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Replace every non-empty secret occurrence in `text` with `***`. */
export function maskSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length > 0) out = out.replaceAll(secret, "***");
  }
  return out;
}

interface PostOptions {
  channel: WebhookChannel;
  url: string;
  headers?: Record<string, string>;
  body: unknown;
  timeoutMs: number;
  secrets: readonly string[];
}

async function postJson(options: PostOptions): Promise<void> {
  let response: Response;
  try {
    response = await fetch(options.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...options.headers },
      body: JSON.stringify(options.body),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    const reason = timedOut ? `timeout after ${options.timeoutMs}ms` : "network error";
    throw new WebhookDeliveryError(
      maskSecrets(`${options.channel} request failed: ${reason}`, options.secrets),
      false,
    );
  }
  // Drain the body without ever surfacing it (it may echo secrets).
  await response.arrayBuffer().catch(() => undefined);
  if (response.ok) return;
  const status = response.status;
  const permanent = status >= 400 && status < 500 && status !== 429;
  throw new WebhookDeliveryError(
    `${options.channel} responded with HTTP ${status}`,
    permanent,
    permanent ? undefined : parseRetryAfter(response.headers.get("retry-after")),
  );
}

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, "");
}

const NTFY_PRIORITY: Record<string, number> = { CRITICAL: 5, HIGH: 4, MEDIUM: 3, LOW: 2 };

export function ntfyPriority(priority: string | null): number {
  return NTFY_PRIORITY[priority ?? ""] ?? 3;
}

const DISCORD_COLOR: Record<string, number> = {
  CRITICAL: 0xe74c3c,
  HIGH: 0xe67e22,
  MEDIUM: 0xf1c40f,
  LOW: 0x3498db,
};

export function discordColor(priority: string | null): number {
  return DISCORD_COLOR[priority ?? ""] ?? 0x95a5a6;
}

export interface NtfyConfig {
  url: string;
  topic: string;
  token?: string;
  user?: string;
  password?: string;
  timeoutMs?: number;
}

export class NtfyProvider implements WebhookProvider {
  readonly channel = "ntfy" as const;
  private readonly config: NtfyConfig;
  constructor(config: NtfyConfig) {
    this.config = config;
  }

  async send(message: WebhookMessage): Promise<void> {
    const c = this.config;
    const headers: Record<string, string> = {};
    if (c.token) headers.authorization = `Bearer ${c.token}`;
    else if (c.user && c.password) {
      headers.authorization = `Basic ${Buffer.from(`${c.user}:${c.password}`).toString("base64")}`;
    }
    await postJson({
      channel: this.channel,
      url: `${stripTrailingSlashes(c.url)}/`,
      headers,
      body: {
        topic: c.topic,
        title: message.title,
        message: message.body,
        priority: ntfyPriority(message.priority),
        tags: ["globe_with_meridians"],
      },
      timeoutMs: c.timeoutMs ?? WEBHOOK_TIMEOUT_MS,
      secrets: [c.url, c.token ?? "", c.password ?? ""],
    });
  }
}

export interface DiscordConfig {
  webhookUrl: string;
  timeoutMs?: number;
}

export class DiscordProvider implements WebhookProvider {
  readonly channel = "discord" as const;
  private readonly config: DiscordConfig;
  constructor(config: DiscordConfig) {
    this.config = config;
  }

  async send(message: WebhookMessage): Promise<void> {
    await postJson({
      channel: this.channel,
      url: this.config.webhookUrl,
      body: {
        embeds: [
          {
            title: message.title.slice(0, 256),
            description: message.body.slice(0, 4096),
            color: discordColor(message.priority),
          },
        ],
      },
      timeoutMs: this.config.timeoutMs ?? WEBHOOK_TIMEOUT_MS,
      secrets: [this.config.webhookUrl],
    });
  }
}

export interface TelegramConfig {
  botToken: string;
  chatId: string;
  /** Bot API base URL (defaults to https://api.telegram.org). */
  apiUrl?: string;
  timeoutMs?: number;
}

export class TelegramProvider implements WebhookProvider {
  readonly channel = "telegram" as const;
  private readonly config: TelegramConfig;
  constructor(config: TelegramConfig) {
    this.config = config;
  }

  async send(message: WebhookMessage): Promise<void> {
    const c = this.config;
    const api = stripTrailingSlashes(c.apiUrl ?? "https://api.telegram.org");
    await postJson({
      channel: this.channel,
      url: `${api}/bot${c.botToken}/sendMessage`,
      body: { chat_id: c.chatId, text: `${message.title}\n\n${message.body}`.slice(0, 4096) },
      timeoutMs: c.timeoutMs ?? WEBHOOK_TIMEOUT_MS,
      secrets: [c.botToken, api],
    });
  }
}

export interface AppriseConfig {
  apiUrl: string;
  /** Comma-separated Apprise service URLs (stateless mode). */
  urls?: string;
  /** Persistent configuration key (takes precedence over `urls`). */
  key?: string;
  tag?: string;
  timeoutMs?: number;
}

export class AppriseProvider implements WebhookProvider {
  readonly channel = "apprise" as const;
  private readonly config: AppriseConfig;
  constructor(config: AppriseConfig) {
    this.config = config;
  }

  async send(message: WebhookMessage): Promise<void> {
    const c = this.config;
    const api = stripTrailingSlashes(c.apiUrl);
    const useKey = c.key != null && c.key.length > 0;
    await postJson({
      channel: this.channel,
      url: useKey ? `${api}/notify/${encodeURIComponent(c.key!)}` : `${api}/notify`,
      body: {
        title: message.title,
        body: message.body,
        ...(useKey ? {} : { urls: c.urls }),
        ...(c.tag ? { tag: c.tag } : {}),
      },
      timeoutMs: c.timeoutMs ?? WEBHOOK_TIMEOUT_MS,
      secrets: [api, c.key ?? "", ...(c.urls ? c.urls.split(",").map((u) => u.trim()) : [])],
    });
  }
}

export const WEBHOOK_ENV_KEYS = [
  "NTFY_URL",
  "NTFY_TOPIC",
  "NTFY_TOKEN",
  "NTFY_USER",
  "NTFY_PASSWORD",
  "DISCORD_WEBHOOK_URL",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
  "APPRISE_API_URL",
  "APPRISE_URLS",
  "APPRISE_KEY",
  "APPRISE_TAG",
] as const;

function val(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const v = env[key]?.trim();
  return v != null && v.length > 0 ? v : undefined;
}

/**
 * Build the providers whose required variables are all present; channels with
 * missing variables are silently skipped.
 */
export function webhookProvidersFromEnv(env: NodeJS.ProcessEnv = process.env): WebhookProvider[] {
  const providers: WebhookProvider[] = [];

  const ntfyUrl = val(env, "NTFY_URL");
  const ntfyTopic = val(env, "NTFY_TOPIC");
  if (ntfyUrl && ntfyTopic) {
    const token = val(env, "NTFY_TOKEN");
    const user = val(env, "NTFY_USER");
    const password = val(env, "NTFY_PASSWORD");
    providers.push(
      new NtfyProvider({
        url: ntfyUrl,
        topic: ntfyTopic,
        ...(token ? { token } : {}),
        ...(user && password ? { user, password } : {}),
      }),
    );
  }

  const discordUrl = val(env, "DISCORD_WEBHOOK_URL");
  if (discordUrl) providers.push(new DiscordProvider({ webhookUrl: discordUrl }));

  const botToken = val(env, "TELEGRAM_BOT_TOKEN");
  const chatId = val(env, "TELEGRAM_CHAT_ID");
  if (botToken && chatId) {
    const apiUrl = val(env, "TELEGRAM_API_URL");
    providers.push(new TelegramProvider({ botToken, chatId, ...(apiUrl ? { apiUrl } : {}) }));
  }

  const appriseApi = val(env, "APPRISE_API_URL");
  const appriseUrls = val(env, "APPRISE_URLS");
  const appriseKey = val(env, "APPRISE_KEY");
  if (appriseApi && (appriseUrls || appriseKey)) {
    const tag = val(env, "APPRISE_TAG");
    providers.push(
      new AppriseProvider({
        apiUrl: appriseApi,
        ...(appriseUrls ? { urls: appriseUrls } : {}),
        ...(appriseKey ? { key: appriseKey } : {}),
        ...(tag ? { tag } : {}),
      }),
    );
  }

  return providers;
}
