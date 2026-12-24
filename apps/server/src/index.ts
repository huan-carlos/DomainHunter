import { createServer, type Server } from "node:http";
import {
  activeChannelsFromEnv,
  digestEmailConfigured,
  dnsMonitorFromEnv,
  effectiveEnv,
  sslMonitorFromEnv,
  SqliteSslSnapshotRepository,
  attachAccessLog,
  createDatabase,
  createEnvLogger,
  errorStack,
  noopLogger,
  type Logger,
  defaultDatabasePath,
  migrate,
  SqliteApiTokenRepository,
  SqliteDnsSnapshotRepository,
  SqliteDomainEventRepository,
  SqliteEventFeedRepository,
  SqliteMetricsRepository,
  SqliteDomainSnapshotRepository,
  SqliteDomainWatchRepository,
  SqliteNotificationPreferenceRepository,
  SqliteNotificationRepository,
  SqliteNotificationSettingsRepository,
  SqliteReleaseProcessRepository,
  SqliteScheduledJobRepository,
  SqliteStatsRepository,
  SqliteTagRepository,
  SqliteWeeklyDigestRepository,
} from "@domainhunter/domain-core";
import {
  createIsavailClientV1,
  createRdapClientV1,
  createWhoisClientV1,
} from "@domainhunter/providers";
import { createDomainApp, type DomainApp } from "./http/app.ts";
import { createAppSettingsApi } from "./app-settings-api.ts";
import {
  createAuthenticatedApp,
  resolveAuthConfig,
  type AuthConfig,
} from "./http/auth.ts";

export interface LexServerOptions {
  port: number;
  host?: string;
  /** The application handler to serve (built via `createDefaultApp`). */
  app: DomainApp;
  /** Recebe o access log (uma linha por requisição). Padrão: silencioso. */
  logger?: Logger;
}

export function createLexServer({
  port,
  host = "127.0.0.1",
  app,
  logger = noopLogger,
}: LexServerOptions): Server {
  return createServer((req, res) => {
    attachAccessLog(logger, req, res);
    void app.handle(req, res);
  }).listen(port, host);
}

/**
 * Build the DomainHunter API with real provider clients and the database
 * configured through `DOMAINHUNTER_DB_PATH` (defaults to a persisted
 * `data/domainhunter.sqlite` at the repo root).
 */
export function createDefaultApp(options?: {
  databasePath?: string;
  clock?: () => string;
  /**
   * Authentication config. Defaults to `resolveAuthConfig(process.env)`, which
   * throws (fail closed) when `DOMAINHUNTER_API_TOKEN` is missing or weak.
   */
  auth?: AuthConfig;
  /** Receives auth warnings (never a token). Defaults to `console.warn`. */
  log?: (message: string) => void;
  /** Logger estruturado repassado ao app, à autenticação e aos serviços. */
  logger?: Logger;
}): DomainApp {
  // Resolve auth before opening the database: refuse to start unauthenticated.
  const auth = options?.auth ?? resolveAuthConfig(process.env, options?.log);
  const db = createDatabase(
    options?.databasePath ??
      process.env.DOMAINHUNTER_DB_PATH ??
      defaultDatabasePath(),
  );
  migrate(db);
  /** Ambiente efetivo, relido a cada requisição: valores salvos na tela > variáveis > padrão. */
  const env = (): NodeJS.ProcessEnv => effectiveEnv(db, process.env);
  const app = createDomainApp({
    watches: new SqliteDomainWatchRepository(db),
    events: new SqliteDomainEventRepository(db),
    snapshots: new SqliteDomainSnapshotRepository(db),
    dnsSnapshots: new SqliteDnsSnapshotRepository(db),
    dnsMonitor: () => dnsMonitorFromEnv(env()),
    sslSnapshots: new SqliteSslSnapshotRepository(db),
    sslMonitor: () => sslMonitorFromEnv(env()),
    jobs: new SqliteScheduledJobRepository(db),
    notifications: new SqliteNotificationRepository(db),
    settings: new SqliteNotificationSettingsRepository(db),
    releaseProcesses: new SqliteReleaseProcessRepository(db),
    tags: new SqliteTagRepository(db),
    stats: new SqliteStatsRepository(db),
    preferences: new SqliteNotificationPreferenceRepository(db),
    activeChannels: () => activeChannelsFromEnv(env()),
    eventFeed: new SqliteEventFeedRepository(db),
    metrics: new SqliteMetricsRepository(db),
    publicUrl: () => {
      const url = env().DOMAINHUNTER_PUBLIC_URL;
      return url != null && url !== "" ? url : undefined;
    },
    appSettings: createAppSettingsApi({ db, env: process.env }),
    version: process.env.DOMAINHUNTER_VERSION ?? "0.1.0",
    digests: new SqliteWeeklyDigestRepository(db),
    digestEmailConfigured: () => digestEmailConfigured(env()),
    providers: {
      whois: createWhoisClientV1(),
      rdap: createRdapClientV1(),
      isavail: createIsavailClientV1(),
    },
    ...(options?.clock != null ? { clock: options.clock } : {}),
    ...(options?.logger != null ? { logger: options.logger } : {}),
  });
  return createAuthenticatedApp(app, {
    config: auth,
    tokens: new SqliteApiTokenRepository(db),
    ...(options?.clock != null ? { clock: options.clock } : {}),
    ...(options?.log != null ? { log: options.log } : {}),
    ...(options?.logger != null ? { logger: options.logger } : {}),
    trustProxy: process.env.DOMAINHUNTER_TRUST_PROXY === "true",
  });
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? "127.0.0.1";
  const logger = createEnvLogger("server");
  let app: DomainApp;
  try {
    app = createDefaultApp({ logger, log: (message) => logger.warn("auth.config", { message }) });
  } catch (error) {
    logger.error("server.start.failed", { error, stack: errorStack(error) });
    process.exit(1);
  }
  const server = createLexServer({ port, host, app, logger });
  logger.info("server.listening", {
    host,
    port,
    logLevel: process.env.DOMAINHUNTER_LOG_LEVEL ?? "info",
  });
  process.on("unhandledRejection", (reason) => logger.error("process.unhandled_rejection", { error: reason, stack: errorStack(reason) }));
  const shutdown = (): void => {
    logger.info("server.stopping");
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
