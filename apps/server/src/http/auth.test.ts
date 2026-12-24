import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import {
  createInMemoryDatabase,
  generateApiToken,
  hashApiToken,
  migrate,
  SqliteApiTokenRepository,
} from "@domainhunter/domain-core";
import type { DomainApp } from "./app.ts";
import { createAuthenticatedApp, resolveAuthConfig, AUTH_FAILURE_LIMIT, FailureLimiter } from "./auth.ts";

const ADMIN = "a".repeat(40);
const T0 = Date.parse("2026-08-11T12:00:00.000Z");

const stubApp: DomainApp = {
  async handle(req, res) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, method: req.method, url: req.url }));
  },
};

interface Harness {
  port: number;
  repo: SqliteApiTokenRepository;
  logs: string[];
  clock: { now: number };
  close: () => Promise<void>;
}

async function start(opts: { disabled?: boolean; trustProxy?: boolean } = {}): Promise<Harness> {
  const db = createInMemoryDatabase();
  migrate(db);
  const repo = new SqliteApiTokenRepository(db);
  const logs: string[] = [];
  const clock = { now: T0 };
  const app = createAuthenticatedApp(stubApp, {
    config: opts.disabled ? { mode: "disabled" } : { mode: "enabled", adminToken: ADMIN },
    tokens: repo,
    clock: () => new Date(clock.now).toISOString(),
    log: (m) => logs.push(m),
    ...(opts.trustProxy ? { trustProxy: true } : {}),
  });
  const server: Server = createServer((req, res) => void app.handle(req, res));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    port: address.port,
    repo,
    logs,
    clock,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function call(h: Harness, method: string, path: string, token?: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
  const res = await fetch(`http://127.0.0.1:${h.port}${path}`, {
    method,
    headers: {
      ...extraHeaders,
      ...(token != null ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, headers: res.headers, text, json };
}

async function createToken(h: Harness, scope: "read" | "write", extra: object = {}) {
  const r = await call(h, "POST", "/api-tokens", ADMIN, { name: "t", scope, ...extra });
  assert.equal(r.status, 201, r.text);
  return r.json as { id: string; token: string };
}

describe("resolveAuthConfig", () => {
  it("fails closed without DOMAINHUNTER_API_TOKEN", () => {
    assert.throws(() => resolveAuthConfig({}), /DOMAINHUNTER_API_TOKEN/);
    assert.throws(() => resolveAuthConfig({ DOMAINHUNTER_API_TOKEN: "" }), /DOMAINHUNTER_API_TOKEN/);
  });
  it("rejects a short or whitespace-containing admin token", () => {
    assert.throws(() => resolveAuthConfig({ DOMAINHUNTER_API_TOKEN: "x".repeat(31) }), /32/);
    assert.throws(() => resolveAuthConfig({ DOMAINHUNTER_API_TOKEN: `${"x".repeat(40)} y` }), /espa/);
  });
  it("accepts a strong token", () => {
    assert.deepEqual(resolveAuthConfig({ DOMAINHUNTER_API_TOKEN: ADMIN }), { mode: "enabled", adminToken: ADMIN });
  });
  it("only disables with DOMAINHUNTER_API_AUTH=disabled, and warns loudly", () => {
    const warnings: string[] = [];
    const cfg = resolveAuthConfig({ DOMAINHUNTER_API_AUTH: "disabled" }, (m) => warnings.push(m));
    assert.deepEqual(cfg, { mode: "disabled" });
    assert.match(warnings.join("\n"), /SEM AUTENTICA/);
    assert.throws(() => resolveAuthConfig({ DOMAINHUNTER_API_AUTH: "off" }), /disabled/);
    assert.throws(() => resolveAuthConfig({ DOMAINHUNTER_API_AUTH: "DISABLED" }), /disabled/);
  });
  it("an explicit disable beats a configured token", () => {
    const cfg = resolveAuthConfig({ DOMAINHUNTER_API_AUTH: "disabled", DOMAINHUNTER_API_TOKEN: ADMIN }, () => {});
    assert.equal(cfg.mode, "disabled");
  });
});

describe("authentication", () => {
  it("keeps GET /health public", async () => {
    const h = await start();
    try {
      assert.equal((await call(h, "GET", "/health")).status, 200);
    } finally { await h.close(); }
  });

  it("answers 401 identically for missing, wrong, expired and revoked tokens", async () => {
    const h = await start();
    try {
      const expired = await createToken(h, "read", { expiresInDays: 1 });
      const revoked = await createToken(h, "read");
      await call(h, "DELETE", `/api-tokens/${revoked.id}`, ADMIN);
      h.clock.now = T0 + 2 * 86_400_000;
      const attempts = [
        undefined,
        "dh_" + "z".repeat(43),
        "lixo",
        expired.token,
        revoked.token,
      ];
      const seen = new Set<string>();
      for (const t of attempts) {
        const r = await call(h, "GET", "/domains", t);
        assert.equal(r.status, 401);
        assert.equal(r.headers.get("www-authenticate"), "Bearer");
        seen.add(r.text);
      }
      assert.equal(seen.size, 1, "body must not reveal the reason");
    } finally { await h.close(); }
  });

  it("only reads the Authorization header (no query string, no cookie, other schemes)", async () => {
    const h = await start();
    try {
      const url = `http://127.0.0.1:${h.port}/domains`;
      assert.equal((await fetch(`${url}?token=${ADMIN}`)).status, 401);
      assert.equal((await fetch(url, { headers: { cookie: `token=${ADMIN}` } })).status, 401);
      assert.equal((await fetch(url, { headers: { authorization: `Basic ${ADMIN}` } })).status, 401);
      assert.equal((await fetch(url, { headers: { authorization: ADMIN } })).status, 401);
      assert.equal((await fetch(url, { headers: { authorization: `Bearer ${ADMIN}` } })).status, 200);
    } finally { await h.close(); }
  });

  it("accepts the admin token with full scope", async () => {
    const h = await start();
    try {
      assert.equal((await call(h, "GET", "/domains", ADMIN)).status, 200);
      assert.equal((await call(h, "POST", "/domains", ADMIN, { domain: "a.com.br" })).status, 200);
      assert.equal((await call(h, "GET", "/api-tokens", ADMIN)).status, 200);
    } finally { await h.close(); }
  });

  it("compares the admin token via equal-length hashes", async () => {
    const h = await start();
    try {
      // A prefix or an extension of the real token must fail.
      assert.equal((await call(h, "GET", "/domains", ADMIN.slice(0, -1))).status, 401);
      assert.equal((await call(h, "GET", "/domains", ADMIN + "a")).status, 401);
    } finally { await h.close(); }
  });

  it("/events.rss and /metrics exigem Bearer, aceitam leitura e ignoram token na query", async () => {
    const h = await start();
    try {
      const read = await createToken(h, "read");
      for (const path of ["/events.rss", "/metrics"]) {
        assert.equal((await call(h, "GET", path)).status, 401, path);
        assert.equal((await call(h, "GET", `${path}?token=${read.token}`)).status, 401, path);
        assert.equal((await call(h, "GET", path, read.token)).status, 200, path);
        assert.equal((await call(h, "POST", path, read.token, {})).status, 403, path);
      }
    } finally { await h.close(); }
  });

  it("read scope allows GET/HEAD only; write scope allows mutations", async () => {
    const h = await start();
    try {
      const read = await createToken(h, "read");
      const write = await createToken(h, "write");
      assert.equal((await call(h, "GET", "/domains", read.token)).status, 200);
      assert.equal((await call(h, "HEAD", "/domains", read.token)).status, 200);
      for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
        const r = await call(h, m, "/domains/x", read.token, {});
        assert.equal(r.status, 403, m);
      }
      for (const m of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
        const r = await call(h, m, "/domains/x", write.token, m === "GET" ? undefined : {});
        assert.equal(r.status, 200, m);
      }
    } finally { await h.close(); }
  });

  it("token management requires the admin token, never a database token", async () => {
    const h = await start();
    try {
      const write = await createToken(h, "write");
      for (const [m, p] of [["GET", "/api-tokens"], ["POST", "/api-tokens"], ["DELETE", `/api-tokens/${write.id}`]] as const) {
        const r = await call(h, m, p, write.token, m === "POST" ? { name: "x", scope: "read" } : undefined);
        assert.equal(r.status, 403, `${m} ${p}`);
      }
      assert.equal((await call(h, "GET", "/api-tokens")).status, 401);
    } finally { await h.close(); }
  });

  it("a created token works until revoked, then stops", async () => {
    const h = await start();
    try {
      const t = await createToken(h, "read");
      assert.equal((await call(h, "GET", "/domains", t.token)).status, 200);
      const del = await call(h, "DELETE", `/api-tokens/${t.id}`, ADMIN);
      assert.equal(del.status, 200);
      assert.equal((await call(h, "DELETE", `/api-tokens/${t.id}`, ADMIN)).status, 200, "idempotent");
      assert.equal((await call(h, "GET", "/domains", t.token)).status, 401);
      assert.equal((await call(h, "DELETE", "/api-tokens/inexistente", ADMIN)).status, 404);
    } finally { await h.close(); }
  });

  it("honours expiresInDays", async () => {
    const h = await start();
    try {
      const t = await createToken(h, "read", { expiresInDays: 2 });
      h.clock.now = T0 + 86_400_000;
      assert.equal((await call(h, "GET", "/domains", t.token)).status, 200);
      h.clock.now = T0 + 2 * 86_400_000 + 1;
      assert.equal((await call(h, "GET", "/domains", t.token)).status, 401);
    } finally { await h.close(); }
  });

  it("is a no-op wrapper when explicitly disabled (except nothing else changes)", async () => {
    const h = await start({ disabled: true });
    try {
      assert.equal((await call(h, "GET", "/domains")).status, 200);
      assert.equal((await call(h, "POST", "/domains", undefined, {})).status, 200);
    } finally { await h.close(); }
  });
});

describe("token management", () => {
  it("returns the token once; listings carry no secret or hash", async () => {
    const h = await start();
    try {
      const r = await call(h, "POST", "/api-tokens", ADMIN, { name: "ci", scope: "read", expiresInDays: 30 });
      assert.equal(r.status, 201);
      assert.equal(r.headers.get("cache-control"), "no-store");
      const token: string = r.json.token;
      assert.match(token, /^dh_[A-Za-z0-9_-]{43}$/);
      assert.equal(r.json.prefix, token.slice(0, 8));
      const list = await call(h, "GET", "/api-tokens", ADMIN);
      assert.equal(list.status, 200);
      assert.ok(!list.text.includes(token));
      assert.ok(!list.text.includes(hashApiToken(token)));
      assert.ok(!list.text.includes(ADMIN));
      assert.deepEqual(Object.keys(list.json.tokens[0]).sort(), [
        "createdAt", "expiresAt", "id", "lastUsedAt", "name", "prefix", "revokedAt", "scope",
      ]);
      assert.equal(list.json.tokens[0].expiresAt, new Date(T0 + 30 * 86_400_000).toISOString());
      assert.ok(!h.logs.join("\n").includes(token));
    } finally { await h.close(); }
  });

  it("validates name, scope, expiresInDays and the JSON body", async () => {
    const h = await start();
    try {
      const bad: unknown[] = [
        {}, { name: "", scope: "read" }, { name: "x".repeat(65), scope: "read" },
        { name: 5, scope: "read" }, { name: "a", scope: "admin" }, { name: "a" },
        { name: "a", scope: "read", expiresInDays: 0 }, { name: "a", scope: "read", expiresInDays: 3651 },
        { name: "a", scope: "read", expiresInDays: 1.5 }, { name: "a", scope: "read", expiresInDays: "5" },
      ];
      for (const b of bad) {
        const r = await call(h, "POST", "/api-tokens", ADMIN, b);
        assert.equal(r.status, 400, JSON.stringify(b));
      }
      const ok = await call(h, "POST", "/api-tokens", ADMIN, { name: "x".repeat(64), scope: "write", expiresInDays: 3650 });
      assert.equal(ok.status, 201);
      const res = await fetch(`http://127.0.0.1:${h.port}/api-tokens`, {
        method: "POST",
        headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
        body: "{nope",
      });
      assert.equal(res.status, 400);
    } finally { await h.close(); }
  });

  it("caps active tokens at 50 (revoked ones do not count)", async () => {
    const h = await start();
    try {
      let last: { id: string } | null = null;
      for (let i = 0; i < 50; i++) last = await createToken(h, "read");
      const over = await call(h, "POST", "/api-tokens", ADMIN, { name: "x", scope: "read" });
      assert.equal(over.status, 409);
      await call(h, "DELETE", `/api-tokens/${last!.id}`, ADMIN);
      assert.equal((await call(h, "POST", "/api-tokens", ADMIN, { name: "x", scope: "read" })).status, 201);
    } finally { await h.close(); }
  });

  it("updates last_used_at at most once per minute", async () => {
    const h = await start();
    try {
      const t = await createToken(h, "read");
      await call(h, "GET", "/domains", t.token);
      const first = h.repo.list()[0]!.lastUsedAt;
      assert.equal(first, new Date(T0).toISOString());
      h.clock.now = T0 + 30_000;
      await call(h, "GET", "/domains", t.token);
      assert.equal(h.repo.list()[0]!.lastUsedAt, first);
      h.clock.now = T0 + 61_000;
      await call(h, "GET", "/domains", t.token);
      assert.equal(h.repo.list()[0]!.lastUsedAt, new Date(T0 + 61_000).toISOString());
    } finally { await h.close(); }
  });
});

describe("brute-force limiter", () => {
  it("returns 429 with Retry-After after too many invalid tokens, then recovers", async () => {
    const h = await start();
    try {
      for (let i = 0; i < AUTH_FAILURE_LIMIT; i++) {
        assert.equal((await call(h, "GET", "/domains", "errado")).status, 401);
      }
      const blocked = await call(h, "GET", "/domains", "errado");
      assert.equal(blocked.status, 429);
      assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
      assert.equal((await call(h, "GET", "/domains")).status, 429, "missing header while blocked");
      h.clock.now = T0 + 61_000;
      assert.equal((await call(h, "GET", "/domains", "errado")).status, 401);
    } finally { await h.close(); }
  });

  it("a valid token still passes from a blocked IP and resets the counter", async () => {
    const h = await start();
    try {
      const db = await createToken(h, "read");
      for (let i = 0; i < AUTH_FAILURE_LIMIT + 3; i++) await call(h, "GET", "/domains", "errado");
      assert.equal((await call(h, "GET", "/domains", "errado")).status, 429);
      assert.equal((await call(h, "GET", "/domains", ADMIN)).status, 200);
      // success reset the counter: the attacker needs 20 new failures to be blocked again
      assert.equal((await call(h, "GET", "/domains", "errado")).status, 401);
      for (let i = 0; i < AUTH_FAILURE_LIMIT + 1; i++) await call(h, "GET", "/domains", "errado");
      assert.equal((await call(h, "GET", "/domains", "errado")).status, 429);
      assert.equal((await call(h, "GET", "/domains", db.token)).status, 200);
      assert.equal((await call(h, "GET", "/domains", "errado")).status, 401);
    } finally { await h.close(); }
  });

  it("requests without Authorization never count nor block", async () => {
    const h = await start();
    try {
      for (let i = 0; i < AUTH_FAILURE_LIMIT * 3; i++) {
        assert.equal((await call(h, "GET", "/domains")).status, 401);
      }
      assert.equal((await call(h, "GET", "/domains", ADMIN)).status, 200);
    } finally { await h.close(); }
  });

  it("expired and revoked tokens count as failures", async () => {
    const h = await start();
    try {
      const t = await createToken(h, "read");
      await call(h, "DELETE", `/api-tokens/${t.id}`, ADMIN);
      for (let i = 0; i < AUTH_FAILURE_LIMIT; i++) assert.equal((await call(h, "GET", "/domains", t.token)).status, 401);
      assert.equal((await call(h, "GET", "/domains", t.token)).status, 429);
    } finally { await h.close(); }
  });

  it("does not count /health nor successful calls as failures", async () => {
    const h = await start();
    try {
      for (let i = 0; i < AUTH_FAILURE_LIMIT + 5; i++) {
        assert.equal((await call(h, "GET", "/health")).status, 200);
        assert.equal((await call(h, "GET", "/domains", ADMIN)).status, 200);
      }
    } finally { await h.close(); }
  });

  it("uses socket.remoteAddress by default and ignores X-Forwarded-For", async () => {
    const h = await start();
    try {
      for (let i = 0; i < AUTH_FAILURE_LIMIT; i++) {
        await call(h, "GET", "/domains", "errado", undefined, { "x-forwarded-for": `10.0.0.${i}` });
      }
      assert.equal((await call(h, "GET", "/domains", "errado", undefined, { "x-forwarded-for": "10.9.9.9" })).status, 429);
    } finally { await h.close(); }
  });

  it("with trustProxy, the first X-Forwarded-For value is the client", async () => {
    const h = await start({ trustProxy: true });
    try {
      const xff = { "x-forwarded-for": "203.0.113.7, 10.0.0.1" };
      for (let i = 0; i < AUTH_FAILURE_LIMIT; i++) await call(h, "GET", "/domains", "errado", undefined, xff);
      assert.equal((await call(h, "GET", "/domains", "errado", undefined, xff)).status, 429);
      assert.equal((await call(h, "GET", "/domains", "errado", undefined, { "x-forwarded-for": "203.0.113.8" })).status, 401);
    } finally { await h.close(); }
  });

  it("limiter memory is bounded: expired entries are dropped and the map is capped", () => {
    const limiter = new FailureLimiter(5);
    for (let i = 0; i < 5; i++) limiter.record(`ip${i}`, T0 + i);
    assert.equal(limiter.size, 5);
    limiter.record("novo", T0 + 10);
    assert.equal(limiter.size, 5, "oldest evicted at capacity");
    // everything expires after the window; the next insert cleans up
    limiter.record("depois", T0 + 3_600_000);
    assert.equal(limiter.size, 1);
    for (let i = 0; i < 1000; i++) limiter.record(`x${i}`, T0 + 3_600_000 + i);
    assert.ok(limiter.size <= 5);
  });

  it("never writes a token into the logs", async () => {
    const h = await start();
    try {
      const secret = generateApiToken();
      for (let i = 0; i < AUTH_FAILURE_LIMIT + 1; i++) await call(h, "GET", "/domains", secret);
      await call(h, "GET", "/domains", ADMIN);
      const logs = h.logs.join("\n");
      assert.ok(logs.length > 0, "the block should be logged");
      assert.ok(!logs.includes(secret));
      assert.ok(!logs.includes(ADMIN));
    } finally { await h.close(); }
  });
});
