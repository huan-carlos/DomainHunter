/**
 * Logger estruturado mínimo, compartilhado por server, web e automations.
 *
 * - Uma linha por evento, no stdout (debug/info) ou stderr (warn/error), para
 *   aparecer em `docker logs`.
 * - `DOMAINHUNTER_LOG_LEVEL`: debug | info (padrão) | warn | error | silent.
 * - `DOMAINHUNTER_LOG_FORMAT`: text (padrão) | json.
 * - Campos sensíveis (token, senha, cookie, authorization...) saem mascarados.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Readonly<Record<string, unknown>>;

export interface Logger {
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  /** Novo logger que acrescenta `fields` a todo evento. */
  child(fields: LogFields): Logger;
}

export interface LoggerOptions {
  level?: LogLevel | "silent";
  format?: "text" | "json";
  /** Destino das linhas; o padrão escreve em stdout/stderr. */
  write?: (level: LogLevel, line: string) => void;
  now?: () => Date;
}

const LEVEL_ORDER: Record<LogLevel | "silent", number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

const SENSITIVE_KEY = /token|password|passwd|senha|secret|authorization|cookie|api[-_]?key|pass$/i;
/** Identificadores (`tokenId`, `token_id`) não são segredos e ajudam a investigar. */
const ID_KEY = /(?:[a-z]Id|_id)$/;
const REDACTED = "[redacted]";

export function parseLogLevel(value: string | undefined): LogLevel | "silent" {
  const normalized = value?.trim().toLowerCase();
  return normalized != null && normalized in LEVEL_ORDER ? (normalized as LogLevel | "silent") : "info";
}

export function parseLogFormat(value: string | undefined): "text" | "json" {
  return value?.trim().toLowerCase() === "json" ? "json" : "text";
}

export function loggerOptionsFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Pick<LoggerOptions, "level" | "format"> {
  return {
    level: parseLogLevel(env.DOMAINHUNTER_LOG_LEVEL),
    format: parseLogFormat(env.DOMAINHUNTER_LOG_FORMAT),
  };
}

/** Descreve um erro (incluindo `cause`, onde o `fetch` do Node guarda o motivo real). */
export function describeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { error: String(error) };
  const out: Record<string, unknown> = { error: error.message, errorName: error.name };
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string") out.errorCode = code;
  const cause = (error as { cause?: unknown }).cause;
  if (cause instanceof Error) {
    out.cause = cause.message;
    const causeCode = (cause as { code?: unknown }).code;
    if (typeof causeCode === "string") out.causeCode = causeCode;
  } else if (cause != null) {
    out.cause = String(cause);
  }
  return out;
}

/** Stack de um erro inesperado; passe como `stack` só onde ela ajuda (erros esperados ficam sem). */
export function errorStack(error: unknown): string | undefined {
  return error instanceof Error ? error.stack : undefined;
}

function sanitize(key: string, value: unknown): unknown {
  if (SENSITIVE_KEY.test(key) && !ID_KEY.test(key)) return REDACTED;
  if (value instanceof Error) return describeError(value);
  return value;
}

function flatten(fields: LogFields): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const clean = sanitize(key, value);
    if (value instanceof Error && clean != null && typeof clean === "object") {
      // `error: <Error>` vira error/errorName/errorCode/cause/stack no mesmo nível.
      const described = clean as Record<string, unknown>;
      if (key === "error") Object.assign(out, described);
      else out[key] = described.error;
    } else {
      out[key] = clean;
    }
  }
  return out;
}

function formatValue(value: unknown): string {
  if (value == null) return "null";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return /^[\w.:/@+-]+$/.test(text) ? text : JSON.stringify(text);
}

function defaultWrite(level: LogLevel, line: string): void {
  const stream = level === "warn" || level === "error" ? process.stderr : process.stdout;
  stream.write(`${line}\n`);
}

export function createLogger(component: string, options: LoggerOptions = {}, base: LogFields = {}): Logger {
  const threshold = LEVEL_ORDER[options.level ?? "info"];
  const format = options.format ?? "text";
  const write = options.write ?? defaultWrite;
  const now = options.now ?? (() => new Date());

  function emit(level: LogLevel, event: string, fields: LogFields = {}): void {
    if (LEVEL_ORDER[level] < threshold) return;
    const data = flatten({ ...base, ...fields });
    const ts = now().toISOString();
    if (format === "json") {
      write(level, JSON.stringify({ ts, level, component, event, ...data }));
      return;
    }
    const pairs = Object.entries(data).map(([key, value]) => `${key}=${formatValue(value)}`);
    write(level, [ts, level.toUpperCase().padEnd(5), component, event, ...pairs].join(" "));
  }

  return {
    debug: (event, fields) => emit("debug", event, fields),
    info: (event, fields) => emit("info", event, fields),
    warn: (event, fields) => emit("warn", event, fields),
    error: (event, fields) => emit("error", event, fields),
    child: (fields) => createLogger(component, options, { ...base, ...fields }),
  };
}

/** Logger de um componente configurado pelo ambiente do processo. */
export function createEnvLogger(component: string): Logger {
  return createLogger(component, loggerOptionsFromEnv());
}

/** Logger que descarta tudo; padrão para código que recebe logger opcional (testes). */
export const noopLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  child: () => noopLogger,
};
