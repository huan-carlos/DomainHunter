import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createInMemoryDatabase } from "../db/connection.ts";
import { runMigrations } from "../db/migrations.ts";
import {
  generateApiToken,
  hashApiToken,
  looksLikeApiToken,
  SqliteApiTokenRepository,
  TOKEN_PREFIX_LENGTH,
} from "./api-token-repository.ts";

function setup() {
  const db = createInMemoryDatabase();
  runMigrations(db);
  return new SqliteApiTokenRepository(db);
}

const T0 = "2026-08-11T12:00:00.000Z";

describe("api token primitives", () => {
  it("generates dh_ + 32 random bytes in base64url", () => {
    const a = generateApiToken();
    const b = generateApiToken();
    assert.notEqual(a, b);
    assert.match(a, /^dh_[A-Za-z0-9_-]{43}$/);
    assert.ok(looksLikeApiToken(a));
    assert.ok(!looksLikeApiToken("dh_curto"));
    assert.ok(!looksLikeApiToken("outro"));
  });

  it("hashes with SHA-256 hex, deterministic", () => {
    const h = hashApiToken("dh_abc");
    assert.match(h, /^[0-9a-f]{64}$/);
    assert.equal(h, hashApiToken("dh_abc"));
    assert.notEqual(h, hashApiToken("dh_abd"));
    assert.equal(TOKEN_PREFIX_LENGTH, 8);
  });
});

describe("SqliteApiTokenRepository", () => {
  it("stores only the hash and prefix, never the token", () => {
    const repo = setup();
    const token = generateApiToken();
    const rec = repo.create({ name: "ci", scope: "read", token, now: T0, expiresAt: null });
    assert.equal(rec.tokenPrefix, token.slice(0, 8));
    const raw = JSON.stringify(rec) + JSON.stringify(repo.list());
    assert.ok(!raw.includes(token));
    assert.ok(!raw.includes(hashApiToken(token)));
    assert.equal(repo.findByHash(hashApiToken(token))?.id, rec.id);
    assert.equal(repo.findByHash(hashApiToken("dh_x")), null);
  });

  it("revokes idempotently and keeps the first revoked_at", () => {
    const repo = setup();
    const rec = repo.create({ name: "a", scope: "write", token: generateApiToken(), now: T0, expiresAt: null });
    assert.equal(repo.revoke(rec.id, T0), true);
    assert.equal(repo.revoke(rec.id, "2027-01-01T00:00:00.000Z"), true);
    assert.equal(repo.list()[0]?.revokedAt, T0);
    assert.equal(repo.revoke("nope", T0), false);
  });

  it("counts only active tokens (not revoked, not expired)", () => {
    const repo = setup();
    const mk = (expiresAt: string | null) =>
      repo.create({ name: "a", scope: "read", token: generateApiToken(), now: T0, expiresAt });
    mk(null);
    mk("2030-01-01T00:00:00.000Z");
    mk("2026-01-01T00:00:00.000Z");
    const r = mk(null);
    repo.revoke(r.id, T0);
    assert.equal(repo.countActive(T0), 2);
  });

  it("touchLastUsed writes at most once per minute", () => {
    const repo = setup();
    const rec = repo.create({ name: "a", scope: "read", token: generateApiToken(), now: T0, expiresAt: null });
    assert.equal(repo.touchLastUsed(rec.id, T0), true);
    assert.equal(repo.touchLastUsed(rec.id, "2026-08-11T12:00:59.000Z"), false);
    assert.equal(repo.list()[0]?.lastUsedAt, T0);
    assert.equal(repo.touchLastUsed(rec.id, "2026-08-11T12:01:00.000Z"), true);
    assert.equal(repo.list()[0]?.lastUsedAt, "2026-08-11T12:01:00.000Z");
  });
});
