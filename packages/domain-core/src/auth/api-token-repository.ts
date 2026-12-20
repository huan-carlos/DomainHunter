import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export type ApiTokenScope = "read" | "write";

/** Number of leading token characters kept (with `dh_`) to identify a token. */
export const TOKEN_PREFIX_LENGTH = 8;
const TOUCH_INTERVAL_MS = 60_000;

/** `dh_` + 32 random bytes in base64url (43 chars). Shown to the user once. */
export function generateApiToken(): string {
  return `dh_${randomBytes(32).toString("base64url")}`;
}

export function looksLikeApiToken(value: string): boolean {
  return /^dh_[A-Za-z0-9_-]{43}$/.test(value);
}

/** SHA-256 hex digest; the only form in which a token is persisted. */
export function hashApiToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Public view of a token. Never contains the secret nor its hash. */
export interface ApiTokenRecord {
  id: string;
  name: string;
  tokenPrefix: string;
  scope: ApiTokenScope;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface CreateApiTokenInput {
  name: string;
  scope: ApiTokenScope;
  /** Plain token; only its hash and prefix are stored. */
  token: string;
  now: string;
  expiresAt: string | null;
}

export interface ApiTokenRepository {
  create(input: CreateApiTokenInput): ApiTokenRecord;
  findByHash(hash: string): ApiTokenRecord | null;
  list(): ApiTokenRecord[];
  countActive(now: string): number;
  /** Idempotent; returns false only when the id does not exist. */
  revoke(id: string, now: string): boolean;
  /** Sets last_used_at at most once per minute; true when it wrote. */
  touchLastUsed(id: string, now: string): boolean;
}

function fromRow(row: Record<string, unknown>): ApiTokenRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    tokenPrefix: String(row.token_prefix),
    scope: row.scope === "write" ? "write" : "read",
    createdAt: String(row.created_at),
    expiresAt: row.expires_at == null ? null : String(row.expires_at),
    lastUsedAt: row.last_used_at == null ? null : String(row.last_used_at),
    revokedAt: row.revoked_at == null ? null : String(row.revoked_at),
  };
}

const PUBLIC_COLUMNS =
  "id, name, token_prefix, scope, created_at, expires_at, last_used_at, revoked_at";

export class SqliteApiTokenRepository implements ApiTokenRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  create(input: CreateApiTokenInput): ApiTokenRecord {
    const id = randomUUID();
    this.db
      .prepare(
        "INSERT INTO api_tokens (id, name, token_hash, token_prefix, scope, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        input.name,
        hashApiToken(input.token),
        input.token.slice(0, TOKEN_PREFIX_LENGTH),
        input.scope,
        input.now,
        input.expiresAt,
      );
    const row = this.db
      .prepare(`SELECT ${PUBLIC_COLUMNS} FROM api_tokens WHERE id = ?`)
      .get(id) as Record<string, unknown>;
    return fromRow(row);
  }

  findByHash(hash: string): ApiTokenRecord | null {
    const row = this.db
      .prepare(`SELECT ${PUBLIC_COLUMNS} FROM api_tokens WHERE token_hash = ?`)
      .get(hash) as Record<string, unknown> | undefined;
    return row ? fromRow(row) : null;
  }

  list(): ApiTokenRecord[] {
    const rows = this.db
      .prepare(`SELECT ${PUBLIC_COLUMNS} FROM api_tokens ORDER BY created_at DESC, id`)
      .all() as Record<string, unknown>[];
    return rows.map(fromRow);
  }

  countActive(now: string): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS n FROM api_tokens WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)",
      )
      .get(now) as { n: number };
    return Number(row.n);
  }

  revoke(id: string, now: string): boolean {
    const exists = this.db.prepare("SELECT 1 AS x FROM api_tokens WHERE id = ?").get(id);
    if (!exists) return false;
    this.db
      .prepare("UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .run(now, id);
    return true;
  }

  touchLastUsed(id: string, now: string): boolean {
    const threshold = new Date(Date.parse(now) - TOUCH_INTERVAL_MS).toISOString();
    const result = this.db
      .prepare(
        "UPDATE api_tokens SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at <= ?)",
      )
      .run(now, id, threshold);
    return Number(result.changes) > 0;
  }
}
