import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  attachAccessLog,
  createInMemoryDatabase,
  createLogger,
  migrate,
  SqliteApiTokenRepository,
  SqliteDomainEventRepository,
  SqliteDomainWatchRepository,
  SqliteNotificationRepository,
  SqliteScheduledJobRepository,
} from "@domainhunter/domain-core";
import { createDomainApp, type DomainApp, type DomainAppDeps } from "./app.ts";
import { createAuthenticatedApp } from "./auth.ts";
import { failingProvider, providers } from "./test-providers.ts";

type Line = Record<string, unknown>;

function capture() {
  const lines: Line[] = [];
  const logger = createLogger("server", {
    format: "json",
    level: "debug",
    write: (_level, line) => lines.push(JSON.parse(line) as Line),
  });
  return { lines, logger };
}

async function serve(app: DomainApp, logger: ReturnType<typeof capture>["logger"]) {
  const server = createServer((req, res) => {
    attachAccessLog(logger, req, res);
    void app.handle(req, res);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  return {
    port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function call(port: number, method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token != null ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  await res.text();
  // Deixa o evento "finish" do access log chegar antes de inspecionar.
  await new Promise((resolve) => setTimeout(resolve, 20));
  return res.status;
}

function deps(logger: ReturnType<typeof capture>["logger"], overrides: Partial<DomainAppDeps> = {}): DomainAppDeps {
  const db = createInMemoryDatabase();
  migrate(db);
  return {
    watches: new SqliteDomainWatchRepository(db),
    events: new SqliteDomainEventRepository(db),
    jobs: new SqliteScheduledJobRepository(db),
    notifications: new SqliteNotificationRepository(db),
    providers: providers(),
    clock: () => "2026-08-11T12:00:00.000Z",
    logger,
    ...overrides,
  };
}

describe("server logging", () => {
  it("registra cadastro, duplicidade, rejeição, remoção e o access log de cada uma", async () => {
    const { lines, logger } = capture();
    const h = await serve(createDomainApp(deps(logger)), logger);
    try {
      assert.equal(await call(h.port, "POST", "/domains", { domain: "exemplo.com.br" }), 201);
      assert.equal(await call(h.port, "POST", "/domains", { domain: "exemplo.com.br" }), 409);
      assert.equal(await call(h.port, "POST", "/domains", { domain: "exemplo.com" }), 400);
      assert.equal(await call(h.port, "POST", "/domains", {}), 400);

      const registered = lines.find((l) => l.event === "domain.registered");
      assert.ok(registered);
      assert.equal(registered.domain, "exemplo.com.br");
      assert.equal(typeof registered.watchId, "string");
      const check = lines.find((l) => l.event === "domain.register.initial_check");
      assert.equal(check?.level, "info");
      assert.equal(check?.whois, "ok");
      assert.ok(lines.some((l) => l.event === "domain.register.duplicate" && l.domain === "exemplo.com.br"));
      const rejected = lines.filter((l) => l.event === "domain.register.rejected");
      assert.equal(rejected.length, 2);
      assert.equal(rejected[0]?.input, "exemplo.com");

      const access = lines.filter((l) => l.event === "http.request").map((l) => [l.method, l.path, l.status]);
      assert.deepEqual(access, [
        ["POST", "/domains", 201],
        ["POST", "/domains", 409],
        ["POST", "/domains", 400],
        ["POST", "/domains", 400],
      ]);

      const id = lines.find((l) => l.event === "domain.registered")?.watchId as string;
      assert.equal(await call(h.port, "DELETE", `/domains/${id}`), 204);
      assert.ok(lines.some((l) => l.event === "domain.removed" && l.watchId === id));
    } finally {
      await h.close();
    }
  });

  it("registra a falha de cada provider quando a checagem inicial não consegue consultar", async () => {
    const { lines, logger } = capture();
    const h = await serve(
      createDomainApp(
        deps(logger, {
          providers: failingProvider("timeout no WHOIS"),
        }),
      ),
      logger,
    );
    try {
      assert.equal(await call(h.port, "POST", "/domains", { domain: "falha.com.br" }), 201);
      const failures = lines.filter((l) => l.event === "initial_check.source_failed");
      assert.deepEqual(failures.map((l) => l.source), ["whois", "rdap", "isavail"]);
      assert.equal(failures[0]?.domain, "falha.com.br");
      assert.match(String(failures[0]?.error), /timeout no WHOIS/);
      const check = lines.find((l) => l.event === "domain.register.initial_check");
      assert.equal(check?.level, "warn");
      assert.equal(check?.whois, "error");
    } finally {
      await h.close();
    }
  });

  it("loga erro inesperado com método e caminho e responde 500 genérico", async () => {
    const { lines, logger } = capture();
    const broken = deps(logger);
    broken.watches.findAll = () => {
      throw new Error("disco cheio");
    };
    const h = await serve(createDomainApp(broken), logger);
    try {
      assert.equal(await call(h.port, "GET", "/domains/export"), 500);
      const entry = lines.find((l) => l.event === "http.unexpected_error");
      assert.ok(entry);
      assert.equal(entry.method, "GET");
      assert.equal(entry.path, "/domains/export");
      assert.equal(entry.error, "disco cheio");
      assert.match(String(entry.stack), /disco cheio/);
    } finally {
      await h.close();
    }
  });

  it("loga 401 e 403 sem nunca registrar o token", async () => {
    const { lines, logger } = capture();
    const db = createInMemoryDatabase();
    migrate(db);
    const tokens = new SqliteApiTokenRepository(db);
    const admin = "a".repeat(40);
    const inner: DomainApp = {
      async handle(_req, res) {
        res.writeHead(200).end("{}");
      },
    };
    const app = createAuthenticatedApp(inner, {
      config: { mode: "enabled", adminToken: admin },
      tokens,
      logger,
      log: () => {},
    });
    const h = await serve(app, logger);
    try {
      assert.equal(await call(h.port, "GET", "/domains"), 401);
      assert.equal(await call(h.port, "GET", "/domains", undefined, "b".repeat(40)), 401);
      const reasons = lines.filter((l) => l.event === "auth.unauthorized").map((l) => l.reason);
      assert.deepEqual(reasons, ["missing_credentials", "unknown_token"]);

      const created = await fetch(`http://127.0.0.1:${h.port}/api-tokens`, {
        method: "POST",
        headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" },
        body: JSON.stringify({ name: "leitura", scope: "read" }),
      });
      const { token } = (await created.json()) as { token: string };
      assert.equal(await call(h.port, "POST", "/domains", { domain: "x.com.br" }, token), 403);
      assert.ok(lines.some((l) => l.event === "auth.token_created" && l.scope === "read"));
      assert.ok(lines.some((l) => l.event === "auth.forbidden" && l.reason === "read_token_write"));
      assert.doesNotMatch(JSON.stringify(lines), new RegExp(`${token}|${admin}`));
    } finally {
      await h.close();
    }
  });
});
