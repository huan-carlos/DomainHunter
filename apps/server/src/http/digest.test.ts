import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  createInMemoryDatabase,
  generateApiToken,
  migrate,
  SqliteApiTokenRepository,
  SqliteDomainEventRepository,
  SqliteDomainWatchRepository,
  SqliteScheduledJobRepository,
  SqliteWeeklyDigestRepository,
} from "@domainhunter/domain-core";
import { createDomainApp, type DomainAppDeps } from "./app.ts";
import { createAuthenticatedApp } from "./auth.ts";
import { providers } from "./test-providers.ts";

function makeDeps(configured: boolean) {
  const db = createInMemoryDatabase();
  migrate(db);
  const digests = new SqliteWeeklyDigestRepository(db);
  const deps: DomainAppDeps = {
    watches: new SqliteDomainWatchRepository(db),
    events: new SqliteDomainEventRepository(db),
    jobs: new SqliteScheduledJobRepository(db),
    digests,
    digestEmailConfigured: () => configured,
    providers: providers(),
    clock: () => "2026-08-11T12:00:00.000Z",
  };
  return { db, deps };
}

async function withServer<T>(handle: ReturnType<typeof createDomainApp>["handle"], fn: (base: string) => Promise<T>): Promise<T> {
  const server = createServer(handle);
  server.listen(0);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    return await fn(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("POST /digest/send", () => {
  it("responde 202 e enfileira o pedido quando há e-mail configurado", async () => {
    const { db, deps } = makeDeps(true);
    await withServer(createDomainApp(deps).handle, async (base) => {
      const res = await fetch(`${base}/digest/send`, { method: "POST" });
      assert.equal(res.status, 202);
      const body = (await res.json()) as { status: string; requestId: string };
      assert.equal(body.status, "queued");
      assert.ok(body.requestId);
      // segundo pedido reaproveita o primeiro
      const again = (await (await fetch(`${base}/digest/send`, { method: "POST" })).json()) as { requestId: string };
      assert.equal(again.requestId, body.requestId);
    });
    const count = db.prepare("SELECT COUNT(*) AS n FROM digest_requests").get() as { n: number };
    assert.equal(Number(count.n), 1);
  });

  it("responde 409 sem e-mail configurado e não enfileira", async () => {
    const { db, deps } = makeDeps(false);
    await withServer(createDomainApp(deps).handle, async (base) => {
      const res = await fetch(`${base}/digest/send`, { method: "POST" });
      assert.equal(res.status, 409);
      assert.equal(((await res.json()) as { error: string }).error, "email_not_configured");
    });
    const count = db.prepare("SELECT COUNT(*) AS n FROM digest_requests").get() as { n: number };
    assert.equal(Number(count.n), 0);
  });

  it("exige escopo de escrita: token de leitura recebe 403 e nada é enfileirado", async () => {
    const { db, deps } = makeDeps(true);
    const tokens = new SqliteApiTokenRepository(db);
    const read = generateApiToken();
    tokens.create({ name: "leitura", scope: "read", token: read, now: "2026-08-11T12:00:00.000Z", expiresAt: null });
    const write = generateApiToken();
    tokens.create({ name: "escrita", scope: "write", token: write, now: "2026-08-11T12:00:00.000Z", expiresAt: null });
    const app = createAuthenticatedApp(createDomainApp(deps), {
      config: { mode: "enabled", adminToken: "a".repeat(40) },
      tokens,
      clock: () => "2026-08-11T12:00:00.000Z",
      log: () => {},
    });
    await withServer((req, res) => app.handle(req, res), async (base) => {
      const denied = await fetch(`${base}/digest/send`, { method: "POST", headers: { authorization: `Bearer ${read}` } });
      assert.equal(denied.status, 403);
      assert.equal((await fetch(`${base}/digest/send`, { method: "POST" })).status, 401);
      const ok = await fetch(`${base}/digest/send`, { method: "POST", headers: { authorization: `Bearer ${write}` } });
      assert.equal(ok.status, 202);
    });
    const count = db.prepare("SELECT COUNT(*) AS n FROM digest_requests").get() as { n: number };
    assert.equal(Number(count.n), 1);
  });
});
