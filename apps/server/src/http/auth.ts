/**
 * API authentication (Bearer tokens), scopes, token management and a
 * per-IP brute-force limiter.
 *
 * Policy (security first, the most restrictive option wins on doubt):
 *  - `GET /health` is the only public route.
 *  - Credentials come ONLY from `Authorization: Bearer <token>`.
 *  - The admin token (`DOMAINHUNTER_API_TOKEN`) has full scope and is the only
 *    credential allowed to manage tokens (`/api-tokens`).
 *  - Database tokens have scope `read` (GET/HEAD) or `write` (all methods),
 *    but never reach the token-management routes.
 *  - Every authentication failure answers the same 401 body.
 *  - No token (plain or hashed) is ever logged or returned after creation.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  errorStack,
  noopLogger,
  type Logger,
  generateApiToken,
  hashApiToken,
  looksLikeApiToken,
  type ApiTokenRecord,
  type ApiTokenRepository,
  type ApiTokenScope,
} from "@domainhunter/domain-core";
import type { DomainApp } from "./app.ts";

export const ADMIN_TOKEN_MIN_LENGTH = 32;
export const AUTH_FAILURE_LIMIT = 20;
export const AUTH_FAILURE_WINDOW_MS = 60_000;
export const MAX_ACTIVE_TOKENS = 50;
const MAX_TOKEN_BODY_BYTES = 16 * 1024;
const MAX_TRACKED_IPS = 10_000;

export type AuthConfig =
  | { mode: "enabled"; adminToken: string }
  | { mode: "disabled" };

/**
 * Resolve the auth configuration from the environment. Fails closed: without
 * `DOMAINHUNTER_API_TOKEN` it throws, unless `DOMAINHUNTER_API_AUTH=disabled`
 * is set explicitly (then a loud warning is emitted).
 */
export function resolveAuthConfig(
  env: Readonly<Record<string, string | undefined>>,
  warn: (message: string) => void = (m) => console.warn(m),
): AuthConfig {
  const mode = env.DOMAINHUNTER_API_AUTH;
  if (mode != null && mode !== "") {
    if (mode !== "disabled") {
      throw new Error(
        `DOMAINHUNTER_API_AUTH inválida: o único valor aceito é "disabled" (recebido um valor diferente).`,
      );
    }
    warn(
      [
        "!!! ATENÇÃO: API SEM AUTENTICAÇÃO (DOMAINHUNTER_API_AUTH=disabled) !!!",
        "!!! Qualquer cliente com acesso à rede pode ler e alterar todos os dados. !!!",
        "!!! Use apenas em desenvolvimento local; remova a variável em produção. !!!",
      ].join("\n"),
    );
    return { mode: "disabled" };
  }
  const token = env.DOMAINHUNTER_API_TOKEN;
  if (token == null || token === "") {
    throw new Error(
      "DOMAINHUNTER_API_TOKEN não definido: o servidor recusa subir sem autenticação. " +
        "Gere um com `openssl rand -base64 48` (ou defina DOMAINHUNTER_API_AUTH=disabled só para desenvolvimento).",
    );
  }
  if (token.length < ADMIN_TOKEN_MIN_LENGTH) {
    throw new Error(
      `DOMAINHUNTER_API_TOKEN muito curto: use no mínimo ${ADMIN_TOKEN_MIN_LENGTH} caracteres (openssl rand -base64 48).`,
    );
  }
  if (/\s/.test(token)) {
    throw new Error("DOMAINHUNTER_API_TOKEN não pode conter espaços ou quebras de linha.");
  }
  return { mode: "enabled", adminToken: token };
}

export interface AuthenticatedAppOptions {
  config: AuthConfig;
  tokens: ApiTokenRepository;
  /** ISO clock, injectable for tests. */
  clock?: () => string;
  /** Receives operational warnings (never a token). */
  log?: (message: string) => void;
  /** Logger estruturado para negações (401/403) e gestão de tokens. */
  logger?: Logger;
  /**
   * Use the first `X-Forwarded-For` value as the client IP. Only enable behind
   * a trusted reverse proxy that overwrites the header; default off.
   */
  trustProxy?: boolean;
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    connection: "close",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** Constant-time comparison over equal-length (SHA-256) digests. */
function safeEqual(candidate: string, expectedDigest: Buffer): boolean {
  return timingSafeEqual(sha256(candidate), expectedDigest);
}

function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = req.headers["x-forwarded-for"];
    const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? "unknown";
}

function bearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header !== "string") return null;
  const match = /^Bearer ([^\s]+)$/i.exec(header);
  return match?.[1] ?? null;
}

export class FailureLimiter {
  private readonly entries = new Map<string, { count: number; windowStart: number }>();
  private readonly maxEntries: number;

  constructor(maxEntries: number = MAX_TRACKED_IPS) {
    this.maxEntries = maxEntries;
  }

  get size(): number {
    return this.entries.size;
  }

  /** A successful authentication clears the IP's failures. */
  reset(ip: string): void {
    this.entries.delete(ip);
  }

  /** Seconds until the IP may retry, or 0 when it is not blocked. */
  blockedFor(ip: string, nowMs: number): number {
    const entry = this.entries.get(ip);
    if (!entry) return 0;
    if (nowMs - entry.windowStart >= AUTH_FAILURE_WINDOW_MS) {
      this.entries.delete(ip);
      return 0;
    }
    if (entry.count < AUTH_FAILURE_LIMIT) return 0;
    return Math.max(1, Math.ceil((entry.windowStart + AUTH_FAILURE_WINDOW_MS - nowMs) / 1000));
  }

  record(ip: string, nowMs: number): void {
    const entry = this.entries.get(ip);
    if (!entry || nowMs - entry.windowStart >= AUTH_FAILURE_WINDOW_MS) {
      if (this.entries.size >= this.maxEntries) this.prune(nowMs);
      this.entries.set(ip, { count: 1, windowStart: nowMs });
      return;
    }
    entry.count += 1;
  }

  private prune(nowMs: number): void {
    for (const [ip, entry] of this.entries) {
      if (nowMs - entry.windowStart >= AUTH_FAILURE_WINDOW_MS) this.entries.delete(ip);
    }
    // Still full of live entries: drop the oldest to stay bounded.
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}

function serializeToken(t: ApiTokenRecord): Record<string, unknown> {
  return {
    id: t.id,
    name: t.name,
    prefix: t.tokenPrefix,
    scope: t.scope,
    createdAt: t.createdAt,
    expiresAt: t.expiresAt,
    lastUsedAt: t.lastUsedAt,
    revokedAt: t.revokedAt,
  };
}

async function readSmallJson(req: IncomingMessage): Promise<{ ok: true; body: unknown } | { ok: false; status: number; error: string }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_TOKEN_BODY_BYTES) return { ok: false, status: 413, error: "body_too_large" };
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  try {
    return { ok: true, body: raw.length === 0 ? undefined : JSON.parse(raw) };
  } catch {
    return { ok: false, status: 400, error: "invalid_json" };
  }
}

export function createAuthenticatedApp(inner: DomainApp, options: AuthenticatedAppOptions): DomainApp {
  if (options.config.mode === "disabled") return inner;

  const adminDigest = sha256(options.config.adminToken);
  const tokens = options.tokens;
  const clock = options.clock ?? (() => new Date().toISOString());
  const log = options.log ?? ((m: string) => console.warn(m));
  const logger = options.logger ?? noopLogger;
  const limiter = new FailureLimiter();

  async function handleTokenRoutes(
    method: string,
    path: string,
    req: IncomingMessage,
    res: ServerResponse,
    now: string,
  ): Promise<boolean> {
    if (path === "/api-tokens" && method === "GET") {
      sendJson(res, 200, { tokens: tokens.list().map(serializeToken) }, { "cache-control": "no-store" });
      return true;
    }
    if (path === "/api-tokens" && method === "POST") {
      const parsed = await readSmallJson(req);
      if (!parsed.ok) {
        sendJson(res, parsed.status, { error: parsed.error });
        return true;
      }
      const body = parsed.body;
      const fields = body != null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
      const name = typeof fields?.name === "string" ? fields.name.trim() : "";
      const scope = fields?.scope;
      const days = fields?.expiresInDays;
      const invalid = (message: string) => sendJson(res, 400, { error: "invalid_token_request", message });
      if (fields == null) return invalid("Envie um objeto JSON."), true;
      if (name.length < 1 || name.length > 64) return invalid("name deve ter de 1 a 64 caracteres."), true;
      if (scope !== "read" && scope !== "write") return invalid('scope deve ser "read" ou "write".'), true;
      if (days !== undefined && days !== null && (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 3650)) {
        return invalid("expiresInDays deve ser um inteiro de 1 a 3650."), true;
      }
      if (tokens.countActive(now) >= MAX_ACTIVE_TOKENS) {
        sendJson(res, 409, {
          error: "token_limit_reached",
          message: `Limite de ${MAX_ACTIVE_TOKENS} tokens ativos atingido. Revogue algum antes de criar outro.`,
        });
        return true;
      }
      const token = generateApiToken();
      const expiresAt =
        typeof days === "number" ? new Date(Date.parse(now) + days * 86_400_000).toISOString() : null;
      const record = tokens.create({ name, scope: scope as ApiTokenScope, token, now, expiresAt });
      logger.info("auth.token_created", { tokenId: record.id, name, scope, expiresAt });
      sendJson(res, 201, { ...serializeToken(record), token }, { "cache-control": "no-store" });
      return true;
    }
    const match = /^\/api-tokens\/([^/]+)$/.exec(path);
    if (match && method === "DELETE") {
      const id = decodeURIComponent(match[1] ?? "");
      if (!tokens.revoke(id, now)) {
        sendJson(res, 404, { error: "not_found" });
        return true;
      }
      logger.info("auth.token_revoked", { tokenId: id });
      const record = tokens.list().find((t) => t.id === id);
      sendJson(res, 200, record ? serializeToken(record) : { id });
      return true;
    }
    return false;
  }

  return {
    async handle(req, res): Promise<void> {
      let path = "/";
      try {
        path = new URL(req.url ?? "/", "http://localhost").pathname.replace(/\/+$/, "") || "/";
      } catch {
        sendJson(res, 400, { error: "bad_request" });
        return;
      }
      const method = req.method ?? "GET";

      if (method === "GET" && path === "/health") {
        await inner.handle(req, res);
        return;
      }

      const now = clock();
      const nowMs = Date.parse(now);
      const ip = clientIp(req, options.trustProxy === true);

      // The credential is always evaluated, even for a blocked IP, so a valid
      // token is never locked out by someone else's failures from the same IP.
      const presentedHeader = req.headers.authorization;
      const presented = bearerToken(req);
      const isAdmin = presented != null && safeEqual(presented, adminDigest);
      let record: ApiTokenRecord | null = null;
      let valid = isAdmin;
      if (!isAdmin && presented != null && looksLikeApiToken(presented)) {
        record = tokens.findByHash(hashApiToken(presented));
        valid =
          record != null &&
          record.revokedAt == null &&
          (record.expiresAt == null || Date.parse(record.expiresAt) > nowMs);
      }

      if (!valid) {
        const wait = limiter.blockedFor(ip, nowMs);
        if (wait > 0) {
          log(`auth: excesso de falhas de autenticação; origem bloqueada por ${wait}s`);
          logger.warn("auth.blocked", { ip, method, path, retryAfterSeconds: wait });
          sendJson(res, 429, { error: "too_many_requests", message: "Muitas tentativas. Tente novamente mais tarde." }, {
            "retry-after": String(wait),
          });
          return;
        }
        // Only a presented (invalid) credential counts; no header does not.
        if (presentedHeader != null) limiter.record(ip, nowMs);
        const reason =
          presentedHeader == null
            ? "missing_credentials"
            : record == null
              ? "unknown_token"
              : record.revokedAt != null
                ? "revoked_token"
                : "expired_token";
        logger.warn("auth.unauthorized", { reason, ip, method, path });
        sendJson(res, 401, { error: "unauthorized", message: "Credenciais ausentes ou inválidas." }, {
          "www-authenticate": "Bearer",
        });
        return;
      }
      limiter.reset(ip);

      const isManagement = path === "/api-tokens" || path.startsWith("/api-tokens/");
      if (isManagement) {
        if (!isAdmin) {
          logger.warn("auth.forbidden", { reason: "admin_required", method, path });
          sendJson(res, 403, { error: "forbidden", message: "Esta operação exige o token de administração." });
          return;
        }
        try {
          if (await handleTokenRoutes(method, path, req, res, now)) return;
        } catch (error) {
          logger.error("auth.token_route_failed", { method, path, error, stack: errorStack(error) });
          sendJson(res, 500, { error: "internal_error", message: "Erro interno. Tente novamente." });
          return;
        }
        sendJson(res, 404, { error: "not_found", path });
        return;
      }

      if (record != null) {
        if (record.scope === "read" && method !== "GET" && method !== "HEAD") {
          logger.warn("auth.forbidden", { reason: "read_token_write", method, path, tokenId: record.id });
          sendJson(res, 403, { error: "forbidden", message: "Token sem permissão de escrita." });
          return;
        }
        try {
          tokens.touchLastUsed(record.id, now);
        } catch {
          // Bookkeeping must never break an authenticated request.
        }
      }

      await inner.handle(req, res);
    },
  };
}
