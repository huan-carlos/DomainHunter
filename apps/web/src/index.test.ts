import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { ApiError, type DomainApiClient } from "./api.ts";
import type {
  DomainEventDto,
  DomainWatchDto,
  RegisterDomainOutcome,
} from "./api.ts";
import { createLogger, type Logger } from "@domainhunter/domain-core";
import { createDefaultWebApp, createWebApp, createWebServer } from "./index.ts";

const FIXED_NOW = "2026-08-11T12:00:00.000Z";

function makeWatch(overrides: Partial<DomainWatchDto> = {}): DomainWatchDto {
  return {
    id: "watch-1",
    domain: "domainhunter.com.br",
    status: "REGISTERED",
    rawLastStatus: "REGISTERED",
    priority: "HIGH",
    monitoringState: "ACTIVE",
    phase: "A",
    createdAt: FIXED_NOW,
    lastCheckAt: FIXED_NOW,
    nextCheckAt: "2026-08-12T12:00:00.000Z",
    expirationAt: "2028-09-10T00:00:00.000Z",
    lastKnownOwner: "DomainHunter Tecnologia Ltda",
    lastKnownOwnerId: null,
    releaseStartAt: null,
    releaseEndAt: null,
    lastWhoisCheckAt: FIXED_NOW,
    lastRdapCheckAt: FIXED_NOW,
    lastIsavailCheckAt: FIXED_NOW,
    lastSuccessfulCheckAt: FIXED_NOW,
    availableSince: null,
    checkFailureCount: 0,
    clientVersions: null,
    tags: [],
    notes: null,
    ...overrides,
  };
}

function makeEvent(overrides: Partial<DomainEventDto> = {}): DomainEventDto {
  return {
    id: "event-1",
    type: "DOMAIN_STATUS_CHANGED",
    source: "isavail",
    sourceVersion: "isavail-client@v1",
    occurredAt: FIXED_NOW,
    previousValue: "UNKNOWN",
    newValue: "REGISTERED",
    evidence: {},
    priority: null,
    ...overrides,
  };
}

function makeApi(overrides: Partial<DomainApiClient> = {}): DomainApiClient {
  return {
    async getStats() {
      return {
        generatedAt: FIXED_NOW,
        totals: { domains: 1, active: 1, paused: 0, available: 0 },
        byStatus: { REGISTERED: 1 },
        byPhase: { A: 1, B: 0, C: 0, D: 0, E: 0 },
        byPriority: { CRITICAL: 0, HIGH: 1, MEDIUM: 0, LOW: 0 },
        byTag: [],
        upcomingExpirations: [],
        upcomingReleases: [],
        expirationTimeline: [],
        recentActivity: [],
      };
    },
    async listDomains() {
      return { domains: [makeWatch()] };
    },
    async listTags() {
      return [];
    },
    async getDomain(id: string) {
      if (id === "missing")
        throw Object.assign(new Error("not found"), { status: 404 });
      return makeWatch({ id });
    },
    async getTimeline() {
      return [makeEvent()];
    },
    async getChanges() {
      return [];
    },
    async getDns() {
      return { enabled: false, intervalHours: 24, current: null, history: [] };
    },
    async getSsl() {
      return { enabled: false, intervalHours: 24, current: null, history: [] };
    },
    async registerDomain(domain: string): Promise<RegisterDomainOutcome> {
      return {
        kind: "created",
        result: {
          watch: makeWatch({ domain }),
          initialCheck: {
            succeeded: true,
            sources: { whois: "ok", rdap: "ok", isavail: "ok" },
          },
        },
      };
    },
    async requestCheck() {},
    async setMonitoringState() {},
    async updateDomainDetails() {},
    async deleteDomain() {},
    async listNotifications() {
      return { notifications: [] };
    },
    async markNotificationRead() {
      return makeNotification({ id: "n1", readAt: FIXED_NOW });
    },
    async clearNotifications() {
      return { cleared: 0 };
    },
    async getNotificationPreferences() {
      return makeMatrix();
    },
    async saveNotificationPreferences() {
      return makeMatrix();
    },
    async getDomainNotificationPreferences() {
      return makeMatrix();
    },
    async saveDomainNotificationPreferences() {
      return makeMatrix();
    },
    async resetDomainNotificationPreferences() {
      return makeMatrix();
    },
    async bulkSetNotificationPreference(input) {
      return { applied: input.domainIds.length, unknown: [] };
    },
    async listApiTokens() {
      return [];
    },
    async createApiToken(input) {
      return {
        id: "tok-1",
        name: input.name,
        prefix: "dh_AbCdE",
        scope: input.scope,
        createdAt: FIXED_NOW,
        expiresAt: null,
        lastUsedAt: null,
        revokedAt: null,
        token: "dh_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ABCDE",
      };
    },
    async revokeApiToken() {},
    async requestDigestSend() {},
    async getAppSettings() {
      return { settings: [], secrets: [] };
    },
    async saveAppSettings() {
      return { settings: [], secrets: [] };
    },
    async sendTestEmail() {},
    async getSettings() {
      return { notificationEmail: null, expirationNoticeDays: 90, expirationNoticeDaysList: [90, 30, 7, 2] };
    },
    async getCalendar(domainId?: string) {
      return `BEGIN:VCALENDAR\r\nX-TEST:${domainId ?? "all"}\r\nEND:VCALENDAR\r\n`;
    },
    async getEventsRss(domainId?: string) {
      return `<?xml version="1.0"?><rss><!-- ${domainId ?? "all"} --></rss>`;
    },
    async importDomains(body) {
      const lines = body.split("\n").slice(1).filter((l) => l.trim() !== "");
      return {
        results: lines.map((l, i) => ({
          domain: l.replace(/"/g, ""),
          status: "created" as const,
          id: `id-${i}`,
          line: i + 2,
        })),
      };
    },
    async exportDomains(format) {
      return format === "csv" ? "domain\r\nx.com.br\r\n" : "[]";
    },
    async saveSettings(patch) {
      return {
        notificationEmail: patch.notificationEmail ?? null,
        expirationNoticeDays: Math.max(...(patch.expirationNoticeDaysList ?? [90, 30, 7, 2])),
        expirationNoticeDaysList: patch.expirationNoticeDaysList ?? [90, 30, 7, 2],
      };
    },
    ...overrides,
  };
}

function makeMatrix(): import("./api.ts").PreferenceMatrixDto {
  return {
    channels: ["dashboard", "email"],
    preferences: [
      { eventType: "DOMAIN_AVAILABLE", channel: "dashboard", enabled: true, inherited: true },
      { eventType: "DOMAIN_AVAILABLE", channel: "email", enabled: true, inherited: true },
    ],
  };
}

function makeNotification(
  overrides: Partial<ReturnType<typeof notificationDto>> = {},
): ReturnType<typeof notificationDto> {
  return notificationDto(overrides);
}

function notificationDto(
  overrides: Partial<import("./api.ts").NotificationDto> = {},
): import("./api.ts").NotificationDto {
  return {
    id: "n1",
    domainId: "watch-1",
    domain: "domainhunter.com.br",
    eventType: "DOMAIN_AVAILABLE",
    priority: "CRITICAL",
    channel: "dashboard",
    status: "SENT",
    readAt: null,
    createdAt: FIXED_NOW,
    ...overrides,
  };
}

async function startApp(
  api: DomainApiClient,
  extra: { authPassword?: string; logger?: Logger } = {},
): Promise<{ server: Server; port: number; close: () => Promise<void> }> {
  const app = createWebApp({ api, actionBase: "", ...extra });
  const server = createServer(app.handle);
  server.listen(0);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    server,
    port: address.port,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

async function get(
  port: number,
  path: string,
): Promise<{ status: number; body: string; location: string | null }> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    redirect: "manual",
  });
  return {
    status: res.status,
    body: await res.text(),
    location: res.headers.get("location"),
  };
}

async function postForm(
  port: number,
  path: string,
  form: Record<string, string> = {},
): Promise<{ status: number; location: string | null; body: string }> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
  return {
    status: res.status,
    location: res.headers.get("location"),
    body: await res.text(),
  };
}

describe("web app routes", () => {
  it("GET / renders the statistics dashboard", async () => {
    const { port, close } = await startApp(makeApi());
    try {
      const { status, body } = await get(port, "/");
      assert.equal(status, 200);
      assert.match(body, /stats-totals/);
      assert.match(body, /href="\/domains"[^>]*>Domínios/);
    } finally {
      await close();
    }
  });

  it("GET /domains renders the list with the watched domain", async () => {
    const { port, close } = await startApp(makeApi());
    try {
      const { status, body } = await get(port, "/domains");
      assert.equal(status, 200);
      assert.match(body, /domainhunter\.com\.br/);
      assert.match(body, /DomainHunter/);
    } finally {
      await close();
    }
  });

  it("GET /domains/new renders the registration form", async () => {
    const { port, close } = await startApp(makeApi());
    try {
      const { status, body } = await get(port, "/domains/new");
      assert.equal(status, 200);
      assert.match(body, /Cadastrar domínio/);
      assert.match(body, /name="domain"/);
      assert.match(body, /Cadastrar e consultar/);
    } finally {
      await close();
    }
  });

  it("POST /domains registers a valid domain and shows the initial diagnostic", async () => {
    let posted = "";
    const api = makeApi({
      registerDomain: async (domain) => {
        posted = domain;
        return {
          kind: "created" as const,
          result: {
            watch: makeWatch({
              domain,
              status: "REGISTERED",
              expirationAt: "2028-09-10T00:00:00.000Z",
              nextCheckAt: "2026-08-12T12:00:00.000Z",
            }),
            initialCheck: {
              succeeded: true,
              sources: { whois: "ok", rdap: "ok", isavail: "ok" },
            },
          },
        };
      },
    });
    const { port, close } = await startApp(api);
    try {
      const { status, body } = await postForm(port, "/domains", {
        domain: "domainhunter.com.br",
      });
      assert.equal(status, 201);
      assert.equal(posted, "domainhunter.com.br");
      assert.match(body, /cadastrado com sucesso/);
      assert.match(body, /diagnostic-status/);
      assert.match(body, /Registrado/);
      assert.match(body, /10\/09\/2028/);
      assert.match(body, /12\/08\/2026/);
      assert.match(body, /Ver página do domínio/);
      assert.match(body, /href="\/domains\/watch-1"/);
    } finally {
      await close();
    }
  });

  it("POST /domains rejects a non-br domain with a client-side validation error", async () => {
    let calls = 0;
    const api = makeApi({
      registerDomain: async () => {
        calls += 1;
        throw new Error("should not be called");
      },
    });
    const { port, close } = await startApp(api);
    try {
      const { status, body } = await postForm(port, "/domains", {
        domain: "exemplo.com",
      });
      assert.equal(status, 400);
      assert.equal(calls, 0);
      assert.match(body, /Apenas domínios \.br são suportados\./);
      assert.match(body, /register-error/);
    } finally {
      await close();
    }
  });

  it("POST /domains surfaces an API error on the form", async () => {
    const api = makeApi({
      registerDomain: async () => {
        throw new Error("boom");
      },
    });
    const { port, close } = await startApp(api);
    try {
      const { status, body } = await postForm(port, "/domains", {
        domain: "domainhunter.com.br",
      });
      assert.equal(status, 502);
      assert.match(body, /Não foi possível cadastrar o domínio/);
      assert.match(body, /register-error/);
      assert.match(body, /value="domainhunter\.com\.br"/);
    } finally {
      await close();
    }
  });

  it("POST /domains logs the API failure with status and code (nothing is swallowed)", async () => {
    const lines: Array<Record<string, unknown>> = [];
    const logger = createLogger("web", {
      format: "json",
      write: (_level, line) => lines.push(JSON.parse(line)),
    });
    const api = makeApi({
      registerDomain: async () => {
        throw new ApiError(401, "Credenciais ausentes ou inválidas.", "unauthorized");
      },
    });
    const { port, close } = await startApp(api, { logger });
    try {
      const { status } = await postForm(port, "/domains", { domain: "domainhunter.com.br" });
      assert.equal(status, 502);
      const failed = lines.find((line) => line.event === "domain.register.failed");
      assert.ok(failed, "o cadastro que falha precisa deixar rastro no log");
      assert.equal(failed.level, "error");
      assert.equal(failed.domain, "domainhunter.com.br");
      assert.equal(failed.apiStatus, 401);
      assert.equal(failed.apiCode, "unauthorized");
      assert.ok(lines.some((line) => line.event === "domain.register.requested"));
    } finally {
      await close();
    }
  });

  it("POST /login logs failed and successful attempts without the password", async () => {
    const lines: Array<Record<string, unknown>> = [];
    const logger = createLogger("web", { format: "json", write: (_l, line) => lines.push(JSON.parse(line)) });
    const { port, close } = await startApp(makeApi(), { authPassword: "correta", logger });
    try {
      await postForm(port, "/login", { password: "errada-123" });
      await postForm(port, "/login", { password: "correta" });
      assert.deepEqual(
        lines.map((line) => line.event),
        ["auth.login.failed", "auth.login.success"],
      );
      assert.doesNotMatch(JSON.stringify(lines), /errada-123|correta/);
    } finally {
      await close();
    }
  });

  it("POST /domains handles an already-watched domain", async () => {
    const api = makeApi({
      registerDomain: async () => ({
        kind: "already_watched" as const,
        domain: "domainhunter.com.br",
        watch: makeWatch(),
      }),
    });
    const { port, close } = await startApp(api);
    try {
      const { status, body } = await postForm(port, "/domains", {
        domain: "domainhunter.com.br",
      });
      assert.equal(status, 409);
      assert.match(body, /já está sendo monitorado/);
      assert.match(body, /register-error/);
    } finally {
      await close();
    }
  });

  it("GET /domains/:id renders state, dates, monitoring and timeline", async () => {
    const { port, close } = await startApp(makeApi());
    try {
      const { status, body } = await get(port, "/domains/watch-1");
      assert.equal(status, 200);
      assert.match(body, /domainhunter\.com\.br/);
      assert.match(body, /Registrado/);
      assert.match(body, /Fase A/);
      assert.match(body, /11\/08\/2026/);
      assert.match(body, /Registrar domínio/);
      assert.match(body, /Registro\.br/);
      assert.match(body, /Linha do tempo/);
      assert.match(body, /Consultar agora/);
      assert.match(body, /Pausar/);
      assert.match(body, /Encerrar monitoramento/);
      assert.match(body, /ISAVAIL/);
    } finally {
      await close();
    }
  });

  it("GET /domains/:id mostra Alterações observadas (vazia e com itens escapados)", async () => {
    const empty = await startApp(makeApi());
    try {
      const { body } = await get(empty.port, "/domains/watch-1");
      assert.match(body, /Alterações observadas/);
      assert.match(body, /Nenhuma alteração observada ainda/);
    } finally {
      await empty.close();
    }
    const api = makeApi({
      getChanges: async () => [
        {
          observedAt: "2026-08-11T12:00:00.000Z",
          source: "whois",
          changes: [{ campo: "owner", antes: "<b>A</b>", depois: "B & Cia" }],
        },
      ],
    });
    const { port, close } = await startApp(api);
    try {
      const { body } = await get(port, "/domains/watch-1");
      assert.match(body, /Titular:<\/strong> &lt;b&gt;A&lt;\/b&gt; → B &amp; Cia/);
      assert.doesNotMatch(body, /<b>A<\/b>/);
    } finally {
      await close();
    }
  });

  it("GET /domains/:id mostra a seção DNS: desligado, registros escapados e API indisponível", async () => {
    let port = 0;
    let close = async () => {};
    ({ port, close } = await startApp(makeApi()));
    try {
      const { body } = await get(port, "/domains/watch-1");
      assert.match(body, /data-testid="dns-disabled"/);
      assert.match(body, /DOMAINHUNTER_DNS_MONITOR=true/);
    } finally {
      await close();
    }
    ({ port, close } = await startApp(
      makeApi({
        getDns: async () => ({
          enabled: true,
          intervalHours: 24,
          current: { observedAt: "2026-08-11T12:00:00.000Z", records: { A: ["1.1.1.1"], TXT: ["<script>x</script>"] } },
          history: [
            {
              observedAt: "2026-08-11T12:00:00.000Z",
              changes: [{ tipo: "A", antes: [], depois: ["1.1.1.1"], adicionados: ["1.1.1.1"], removidos: [] }],
            },
          ],
        }),
      }),
    ));
    try {
      const { body } = await get(port, "/domains/watch-1");
      assert.match(body, /<code>1\.1\.1\.1<\/code>/);
      assert.match(body, /&lt;script&gt;x&lt;\/script&gt;/);
      assert.doesNotMatch(body, /<script>x<\/script>/);
      assert.match(body, /data-testid="dns-change"/);
      assert.match(body, /adicionados: 1\.1\.1\.1/);
    } finally {
      await close();
    }
    ({ port, close } = await startApp(makeApi({ getDns: async () => Promise.reject(new Error("boom")) })));
    try {
      const { status, body } = await get(port, "/domains/watch-1");
      assert.equal(status, 200);
      assert.match(body, /data-testid="dns-unavailable"/);
    } finally {
      await close();
    }
  });

  it("GET /domains/:id mostra a seção Certificado SSL: desligado, dados escapados e API indisponível", async () => {
    let port = 0;
    let close = async () => {};
    ({ port, close } = await startApp(makeApi()));
    try {
      const { body } = await get(port, "/domains/watch-1");
      assert.match(body, /data-testid="ssl-disabled"/);
      assert.match(body, /DOMAINHUNTER_SSL_MONITOR=true/);
    } finally {
      await close();
    }
    ({ port, close } = await startApp(
      makeApi({
        getSsl: async () => ({
          enabled: true,
          intervalHours: 24,
          current: {
            observedAt: "2026-08-11T12:00:00.000Z",
            state: "invalid",
            daysRemaining: 5,
            certificate: {
              fingerprint: "AA:BB",
              issuer: "CN=<script>x</script>",
              subject: "CN=exemplo.com.br",
              sans: ["exemplo.com.br"],
              validFrom: "2026-06-01T00:00:00.000Z",
              validTo: "2026-08-16T00:00:00.000Z",
              authorized: false,
              authorizationError: "DEPTH_ZERO_SELF_SIGNED_CERT",
            },
          },
          history: [],
        }),
      }),
    ));
    try {
      const { body } = await get(port, "/domains/watch-1");
      assert.match(body, /data-testid="ssl-details"/);
      assert.match(body, /Não confiável/);
      assert.match(body, /DEPTH_ZERO_SELF_SIGNED_CERT/);
      assert.match(body, /faltam 5 dias/);
      assert.match(body, /&lt;script&gt;x&lt;\/script&gt;/);
      assert.doesNotMatch(body, /<script>x<\/script>/);
    } finally {
      await close();
    }
    ({ port, close } = await startApp(makeApi({ getSsl: async () => Promise.reject(new Error("boom")) })));
    try {
      const { status, body } = await get(port, "/domains/watch-1");
      assert.equal(status, 200);
      assert.match(body, /data-testid="ssl-unavailable"/);
    } finally {
      await close();
    }
  });

  it("GET /domains/:id continua abrindo quando a API de alterações falha", async () => {
    const api = makeApi({ getChanges: async () => Promise.reject(new Error("boom")) });
    const { port, close } = await startApp(api);
    try {
      const { status, body } = await get(port, "/domains/watch-1");
      assert.equal(status, 200);
      assert.match(body, /Nenhuma alteração observada ainda/);
    } finally {
      await close();
    }
  });

  it("GET /domains/:id shows resume when paused", async () => {
    const api = makeApi({
      getDomain: async () => makeWatch({ monitoringState: "PAUSED" }),
    });
    const { port, close } = await startApp(api);
    try {
      const { body } = await get(port, "/domains/watch-1");
      assert.match(body, /Retomar/);
    } finally {
      await close();
    }
  });

  it("GET /domains/:id renders release process section when present", async () => {
    const api = makeApi({
      getDomain: async () =>
        makeWatch({
          releaseStartAt: "2026-09-01T00:00:00.000Z",
          releaseEndAt: "2026-10-01T00:00:00.000Z",
        }),
    });
    const { port, close } = await startApp(api);
    try {
      const { body } = await get(port, "/domains/watch-1");
      assert.match(body, /Processo de liberação/);
    } finally {
      await close();
    }
  });

  it("POST /domains/:id/check redirects with notice after calling the API", async () => {
    let checked = "";
    const api = makeApi({
      requestCheck: async (id) => {
        checked = id;
      },
    });
    const { port, close } = await startApp(api);
    try {
      const { status, location } = await postForm(
        port,
        "/domains/watch-1/check",
      );
      assert.equal(status, 303);
      assert.equal(checked, "watch-1");
      assert.match(location ?? "", /notice=check-queued/);
    } finally {
      await close();
    }
  });

  it("POST /domains/:id/monitoring pauses and resumes via the API", async () => {
    const calls: Array<{ id: string; state: string }> = [];
    const api = makeApi({
      setMonitoringState: async (id, state) => {
        calls.push({ id, state });
      },
    });
    const { port, close } = await startApp(api);
    try {
      const pause = await postForm(port, "/domains/watch-1/monitoring", {
        monitoringState: "PAUSED",
      });
      assert.equal(pause.status, 303);
      assert.match(pause.location ?? "", /notice=monitoring-paused/);
      const resume = await postForm(port, "/domains/watch-1/monitoring", {
        monitoringState: "ACTIVE",
      });
      assert.equal(resume.status, 303);
      assert.deepEqual(calls, [
        { id: "watch-1", state: "PAUSED" },
        { id: "watch-1", state: "ACTIVE" },
      ]);
    } finally {
      await close();
    }
  });

  it("POST /domains/:id/monitoring rejects an invalid state", async () => {
    const { port, close } = await startApp(makeApi());
    try {
      const { status, body } = await postForm(
        port,
        "/domains/watch-1/monitoring",
        { monitoringState: "STOPPED" },
      );
      assert.equal(status, 400);
      assert.match(body, /monitoringState/);
    } finally {
      await close();
    }
  });

  it("POST /domains/:id/details sends parsed tags and notes to the API", async () => {
    const calls: Array<{ id: string; patch: unknown }> = [];
    const api = makeApi({
      updateDomainDetails: async (id, patch) => {
        calls.push({ id, patch });
      },
    });
    const { port, close } = await startApp(api);
    try {
      const { status, location } = await postForm(port, "/domains/watch-1/details", {
        tags: "Cliente, vip;  ",
        notes: "<script>x</script>",
      });
      assert.equal(status, 303);
      assert.match(location ?? "", /notice=details-saved/);
      assert.deepEqual(calls, [
        { id: "watch-1", patch: { tags: ["Cliente", "vip"], notes: "<script>x</script>" } },
      ]);
    } finally {
      await close();
    }
  });

  it("POST /domains/:id/details re-renders the page escaped when the API rejects with 400", async () => {
    const api = makeApi({
      getDomain: async (id) => makeWatch({ id, notes: "<script>alert(1)</script>", tags: ["<b>x</b>"] }),
      updateDomainDetails: async () => {
        throw new ApiError(400, "tag inválida: <script>", "invalid_tags_or_notes");
      },
    });
    const { port, close } = await startApp(api);
    try {
      const { status, body } = await postForm(port, "/domains/watch-1/details", { tags: "a b", notes: "" });
      assert.equal(status, 400);
      assert.match(body, /tag inválida: &lt;script&gt;/);
      assert.doesNotMatch(body, /<script>alert\(1\)/);
      assert.doesNotMatch(body, /<b>x<\/b>/);
    } finally {
      await close();
    }
  });

  it("GET /domains forwards the filters to the API instead of filtering in memory", async () => {
    const calls: unknown[] = [];
    const api = makeApi({
      listDomains: async (query) => {
        calls.push(query);
        return { domains: [makeWatch({ id: "1", domain: "a.com.br", tags: ["x", "y"], notes: "<script>n</script>" })] };
      },
      listTags: async () => ["x", "y", "<i>z</i>"],
      getStats: async () => ({ ...(await makeApi().getStats()), totals: { domains: 7, active: 7, paused: 0, available: 0 } }),
    });
    const { port, close } = await startApp(api);
    try {
      const res = await fetch(
        `http://127.0.0.1:${port}/domains?tag=x&tag=y&q=script&status=release&priority=HIGH&sort=expiration&dir=desc`,
      );
      const html = await res.text();
      assert.deepEqual(calls, [
        {
          q: "script",
          tags: ["x", "y"],
          status: ["RELEASE_PENDING", "RELEASE_PROCESS"],
          priority: "HIGH",
          sort: "expiration_at",
          order: "desc",
        },
      ]);
      assert.match(html, /a\.com\.br/);
      assert.match(html, /1 de 7 domínio\(s\) monitorados/);
      assert.match(html, /name="tag" value="x" checked="checked"/);
      assert.match(html, /name="tag" value="y" checked="checked"/);
      assert.match(html, /value="&lt;i&gt;z&lt;\/i&gt;" \/>/);
      assert.doesNotMatch(html, /<script>n/);
      assert.doesNotMatch(html, /<i>z<\/i>/);
    } finally {
      await close();
    }
  });

  it("GET /domains still renders when the tag list or the total are unavailable", async () => {
    const api = makeApi({
      listTags: async () => {
        throw new Error("down");
      },
      getStats: async () => {
        throw new Error("down");
      },
    });
    const { port, close } = await startApp(api);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/domains?tag=x`);
      assert.equal(res.status, 200);
      assert.match(await res.text(), /1 de 1 domínio/);
    } finally {
      await close();
    }
  });

  it("POST /domains/:id/delete redirects to the list after removing", async () => {
    let deleted = "";
    const api = makeApi({
      deleteDomain: async (id) => {
        deleted = id;
      },
    });
    const { port, close } = await startApp(api);
    try {
      const { status, location } = await postForm(
        port,
        "/domains/watch-1/delete",
      );
      assert.equal(status, 303);
      assert.equal(deleted, "watch-1");
      assert.match(location ?? "", /notice=deleted/);
    } finally {
      await close();
    }
  });

  it("returns 404 for unknown paths", async () => {
    const { port, close } = await startApp(makeApi());
    try {
      const { status } = await get(port, "/nope");
      assert.equal(status, 404);
    } finally {
      await close();
    }
  });
});

describe("notifications routes (LEX-28)", () => {
  it("GET /notifications renders the panel with notifications (RF-020)", async () => {
    const api = makeApi({
      listNotifications: async () => ({
        notifications: [
          {
            id: "n1",
            domainId: "watch-1",
            domain: "domainhunter.com.br",
            eventType: "DOMAIN_AVAILABLE",
            priority: "CRITICAL",
            channel: "dashboard",
            status: "SENT",
            readAt: null,
            createdAt: FIXED_NOW,
          },
        ],
      }),
    });
    const { port, close } = await startApp(api);
    try {
      const { status, body } = await get(port, "/notifications");
      assert.equal(status, 200);
      assert.match(body, /domainhunter\.com\.br/);
      assert.match(body, /Crítica/);
      assert.match(body, /notifications-table/);
    } finally {
      await close();
    }
  });

  it("GET /notifications renders the empty state", async () => {
    const { port, close } = await startApp(makeApi());
    try {
      const { status, body } = await get(port, "/notifications");
      assert.equal(status, 200);
      assert.match(body, /Nenhuma notificação/);
    } finally {
      await close();
    }
  });

  it("POST /notifications/:id/read marks read and redirects", async () => {
    let read = "";
    const api = makeApi({
      markNotificationRead: async (id) => {
        read = id;
        return notificationDto({ id, readAt: FIXED_NOW });
      },
    });
    const { port, close } = await startApp(api);
    try {
      const { status, location } = await postForm(
        port,
        "/notifications/n1/read",
      );
      assert.equal(status, 303);
      assert.equal(read, "n1");
      assert.match(location ?? "", /notice=read/);
    } finally {
      await close();
    }
  });

  it("POST /notifications/clear clears and redirects", async () => {
    let cleared = false;
    const api = makeApi({
      clearNotifications: async () => {
        cleared = true;
        return { cleared: 1 };
      },
    });
    const { port, close } = await startApp(api);
    try {
      const { status, location } = await postForm(port, "/notifications/clear");
      assert.equal(status, 303);
      assert.equal(cleared, true);
      assert.match(location ?? "", /notice=cleared/);
    } finally {
      await close();
    }
  });

  it("GET /notifications renders an error state when the API fails", async () => {
    const api = makeApi({
      listNotifications: async () => {
        throw new Error("boom");
      },
    });
    const { port, close } = await startApp(api);
    try {
      const { status, body } = await get(port, "/notifications");
      assert.equal(status, 502);
      assert.match(body, /notifications-error/);
    } finally {
      await close();
    }
  });
});

describe("settings routes (RF-021, LEX-28)", () => {
  it("GET /settings renders the form with current settings", async () => {
    const api = makeApi({
      getSettings: async () => ({
        notificationEmail: "alertas@domainhunter.local",
        expirationNoticeDays: 30,
        expirationNoticeDaysList: [30, 7],
      }),
    });
    const { port, close } = await startApp(api);
    try {
      const { status, body } = await get(port, "/settings");
      assert.equal(status, 200);
      assert.match(body, /alertas@domainhunter\.local/);
      assert.match(body, /value="30, 7"/);
      assert.match(body, /settings-form/);
    } finally {
      await close();
    }
  });

  it("POST /settings saves and redirects", async () => {
    const saved: {
      notificationEmail?: string | null;
      expirationNoticeDaysList?: number[];
    } = {};
    const api = makeApi({
      saveSettings: async (patch: {
        notificationEmail?: string | null;
        expirationNoticeDaysList?: number[];
      }) => {
        saved.notificationEmail = patch.notificationEmail ?? null;
        if (patch.expirationNoticeDaysList !== undefined)
          saved.expirationNoticeDaysList = patch.expirationNoticeDaysList;
        return {
          notificationEmail: saved.notificationEmail,
          expirationNoticeDays: Math.max(...(patch.expirationNoticeDaysList ?? [90, 30, 7, 2])),
        expirationNoticeDaysList: patch.expirationNoticeDaysList ?? [90, 30, 7, 2],
        };
      },
    });
    const { port, close } = await startApp(api);
    try {
      const { status, location } = await postForm(port, "/settings", {
        notificationEmail: "alertas@domainhunter.local",
        expirationNoticeDays: "7, 30 ,90",
      });
      assert.equal(status, 303);
      assert.equal(saved.notificationEmail, "alertas@domainhunter.local");
      assert.deepEqual(saved.expirationNoticeDaysList, [90, 30, 7]);
      assert.match(location ?? "", /notice=saved/);
    } finally {
      await close();
    }
  });

  it("POST /settings rejects an invalid antecedent", async () => {
    const { port, close } = await startApp(makeApi());
    try {
      const { status, body } = await postForm(port, "/settings", {
        notificationEmail: "",
        expirationNoticeDays: "0",
      });
      assert.equal(status, 400);
      assert.match(body, /settings-error/);
      for (const bad of ["", "7, 7", "abc", "1,2,3,4,5,6,7,8,9,10,11"]) {
        const r = await postForm(port, "/settings", { notificationEmail: "", expirationNoticeDays: bad });
        assert.equal(r.status, 400, bad);
      }
    } finally {
      await close();
    }
  });
});

describe("settings digest route", () => {
  it("POST /settings/digest pede o envio e redireciona com aviso", async () => {
    let calls = 0;
    const { port, close } = await startApp(makeApi({ requestDigestSend: async () => void (calls += 1) }));
    try {
      const { status, location } = await postForm(port, "/settings/digest");
      assert.equal(status, 303);
      assert.equal(calls, 1);
      assert.match(location ?? "", /\/settings\?notice=digest-queued/);
      const page = await get(port, "/settings?notice=digest-queued");
      assert.match(page.body, /Resumo semanal na fila/);
      assert.match(page.body, /digest-send/);
    } finally {
      await close();
    }
  });

  it("mostra erro quando a API responde 409 (sem e-mail configurado)", async () => {
    const api = makeApi({
      requestDigestSend: async () => {
        throw new ApiError(409, "sem e-mail", "email_not_configured");
      },
    });
    const { port, close } = await startApp(api);
    try {
      const { status, location } = await postForm(port, "/settings/digest");
      assert.equal(status, 303);
      assert.match(location ?? "", /notice=digest-no-email/);
      const page = await get(port, "/settings?notice=digest-no-email");
      assert.match(page.body, /settings-error/);
      assert.match(page.body, /DOMAINHUNTER_NOTIFICATION_EMAIL_TO/);
    } finally {
      await close();
    }
  });
});

describe("createWebServer", () => {
  it("starts and stops on a port", async () => {
    const api = makeApi();
    const app = createWebApp({ api, actionBase: "" });
    const server = createWebServer({ port: 0, app });
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const res = await fetch(`http://127.0.0.1:${address.port}/domains`);
    assert.equal(res.status, 200);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});

describe("auth (password gate)", () => {
  async function startAuthApp(
    password: string,
  ): Promise<{ port: number; close: () => Promise<void> }> {
    const app = createWebApp({
      api: makeApi(),
      actionBase: "",
      authPassword: password,
    });
    const server = createServer(app.handle);
    server.listen(0);
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    return {
      port: address.port,
      close: () =>
        new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        ),
    };
  }

  async function request(
    port: number,
    path: string,
    init: RequestInit = {},
  ): Promise<{
    status: number;
    body: string;
    location: string | null;
    setCookie: string | null;
  }> {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      redirect: "manual",
      ...init,
    });
    return {
      status: res.status,
      body: await res.text(),
      location: res.headers.get("location"),
      setCookie: res.headers.get("set-cookie"),
    };
  }

  function loginForm(
    password: string,
    extra: Record<string, string> = {},
  ): RequestInit {
    return {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ password, ...extra }).toString(),
    };
  }

  it("redirects unauthenticated requests to /login", async () => {
    const { port, close } = await startAuthApp("s3cr3t");
    try {
      const { status, location } = await request(port, "/domains");
      assert.equal(status, 303);
      assert.equal(location, "/login?next=%2Fdomains");
    } finally {
      await close();
    }
  });

  it("GET /login renders the password form", async () => {
    const { port, close } = await startAuthApp("s3cr3t");
    try {
      const { status, body } = await request(port, "/login");
      assert.equal(status, 200);
      assert.match(body, /name="password"/);
      assert.match(body, /Entrar/);
      assert.match(body, /login-form/);
    } finally {
      await close();
    }
  });

  it("rejects a wrong password without setting a session", async () => {
    const { port, close } = await startAuthApp("s3cr3t");
    try {
      const { status, body, setCookie } = await request(
        port,
        "/login",
        loginForm("wrong"),
      );
      assert.equal(status, 401);
      assert.match(body, /Senha incorreta/);
      assert.match(body, /login-error/);
      assert.equal(setCookie, null);
    } finally {
      await close();
    }
  });

  it("accepts the correct password and grants access", async () => {
    const { port, close } = await startAuthApp("s3cr3t");
    try {
      const login = await request(port, "/login", loginForm("s3cr3t"));
      assert.equal(login.status, 303);
      assert.equal(login.location, "/");
      const cookie = login.setCookie;
      assert.ok(cookie != null);
      assert.ok(cookie.startsWith("domainhunter_session="));
      assert.match(cookie, /HttpOnly/);
      assert.match(cookie, /SameSite=Lax/);
      const value = cookie.split(";")[0] ?? "";
      const { status, body } = await request(port, "/domains", {
        headers: { cookie: value },
      });
      assert.equal(status, 200);
      assert.match(body, /domainhunter\.com\.br/);
    } finally {
      await close();
    }
  });

  it("GET /calendar.ics requires a session and serves text/calendar when authenticated", async () => {
    const { port, close } = await startAuthApp("s3cr3t");
    try {
      const anon = await request(port, "/calendar.ics");
      assert.equal(anon.status, 303);
      assert.equal(anon.location, "/login?next=%2Fcalendar.ics");
      const login = await request(port, "/login", loginForm("s3cr3t"));
      const cookie = (login.setCookie ?? "").split(";")[0] ?? "";
      const res = await fetch(`http://127.0.0.1:${port}/calendar.ics?domain=watch-1`, {
        headers: { cookie },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "text/calendar; charset=utf-8");
      assert.match(await res.text(), /X-TEST:watch-1/);
    } finally {
      await close();
    }
  });

  it("redirects to the requested page after login", async () => {
    const { port, close } = await startAuthApp("s3cr3t");
    try {
      const login = await request(
        port,
        "/login",
        loginForm("s3cr3t", { next: "/domains/watch-1" }),
      );
      assert.equal(login.status, 303);
      assert.equal(login.location, "/domains/watch-1");
    } finally {
      await close();
    }
  });

  it("POST /logout clears the session cookie on the client", async () => {
    const { port, close } = await startAuthApp("s3cr3t");
    try {
      const login = await request(port, "/login", loginForm("s3cr3t"));
      const cookie = (login.setCookie ?? "").split(";")[0] ?? "";
      const out = await request(port, "/logout", {
        method: "POST",
        headers: { cookie },
      });
      assert.equal(out.status, 303);
      assert.equal(out.location, "/login");
      assert.match(out.setCookie ?? "", /Max-Age=0/);
      assert.match(out.setCookie ?? "", /domainhunter_session=/);
    } finally {
      await close();
    }
  });

  it("createDefaultWebApp gates with the default password when unset", async () => {
    const previous = process.env.DOMAINHUNTER_PASSWORD;
    delete process.env.DOMAINHUNTER_PASSWORD;
    try {
      const app = createDefaultWebApp({ api: makeApi() });
      const server = createServer(app.handle);
      server.listen(0);
      await once(server, "listening");
      const address = server.address();
      assert.ok(address && typeof address === "object");
      const res = await fetch(`http://127.0.0.1:${address.port}/domains`, {
        redirect: "manual",
      });
      assert.equal(res.status, 303);
      assert.equal(res.headers.get("location"), "/login?next=%2Fdomains");
      await new Promise<void>((resolve) => server.close(() => resolve()));
    } finally {
      if (previous != null) process.env.DOMAINHUNTER_PASSWORD = previous;
      else delete process.env.DOMAINHUNTER_PASSWORD;
    }
  });
});

describe("calendar export route", () => {
  it("GET /calendar.ics proxies the API calendar", async () => {
    const { port, close } = await startApp(makeApi());
    try {
      const res = await fetch(`http://127.0.0.1:${port}/calendar.ics`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "text/calendar; charset=utf-8");
      assert.match(await res.text(), /X-TEST:all/);
    } finally {
      await close();
    }
  });

  it("returns 502 when the API fails", async () => {
    const { port, close } = await startApp(
      makeApi({
        async getCalendar() {
          throw new Error("down");
        },
      }),
    );
    try {
      const res = await fetch(`http://127.0.0.1:${port}/calendar.ics`);
      assert.equal(res.status, 502);
    } finally {
      await close();
    }
  });
});

describe("events.rss route", () => {
  it("proxies the RSS feed and requires a session", async () => {
    const { port, close } = await startApp(makeApi(), { authPassword: "s3" });
    try {
      const anon = await fetch(`http://127.0.0.1:${port}/events.rss`, { redirect: "manual" });
      assert.equal(anon.status, 303);
      const login = await fetch(`http://127.0.0.1:${port}/login`, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "password=s3",
      });
      const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const res = await fetch(`http://127.0.0.1:${port}/events.rss?domain=watch-1`, { headers: { cookie } });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "application/rss+xml; charset=utf-8");
      assert.match(await res.text(), /watch-1/);
    } finally {
      await close();
    }
  });

  it("returns 502 when the API fails", async () => {
    const { port, close } = await startApp(
      makeApi({ async getEventsRss() { throw new Error("down"); } }),
    );
    try {
      assert.equal((await fetch(`http://127.0.0.1:${port}/events.rss`)).status, 502);
    } finally {
      await close();
    }
  });
});

describe("import/export routes", () => {
  it("GET /domains/import renders the page and requires a session", async () => {
    const { port, close } = await startApp(makeApi(), { authPassword: "s3" });
    try {
      const anon = await fetch(`http://127.0.0.1:${port}/domains/import`, { redirect: "manual" });
      assert.equal(anon.status, 303);
    } finally {
      await close();
    }
    const open = await startApp(makeApi());
    try {
      const res = await fetch(`http://127.0.0.1:${open.port}/domains/import`);
      assert.equal(res.status, 200);
      assert.match(await res.text(), /data-testid="import-form"/);
    } finally {
      await open.close();
    }
  });

  it("POST /domains/import converts a pasted list to CSV and shows the report", async () => {
    let received = "";
    const { port, close } = await startApp(
      makeApi({
        async importDomains(body, type) {
          received = `${type}|${body}`;
          return { results: [{ domain: "a.com.br", status: "created", id: "1", line: 2 }, { domain: "zz", status: "invalid", error: "ruim", line: 3 }] };
        },
      }),
    );
    try {
      const res = await fetch(`http://127.0.0.1:${port}/domains/import`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ list: "a.com.br\nzz\n" }),
      });
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.equal(received, 'text/csv|domain\n"a.com.br"\n"zz"\n');
      assert.match(html, /data-testid="import-report"/);
      assert.match(html, /ruim/);
    } finally {
      await close();
    }
  });

  it("POST /domains/import rejects an empty list and surfaces API errors", async () => {
    const { port, close } = await startApp(
      makeApi({
        async importDomains() {
          throw new ApiError(400, "CSV precisa do cabeçalho 'domain'", "invalid_import");
        },
      }),
    );
    try {
      const post = (list: string) =>
        fetch(`http://127.0.0.1:${port}/domains/import`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ list }),
        });
      assert.equal((await post("  ")).status, 400);
      const res = await post("a.com.br");
      assert.equal(res.status, 400);
      assert.match(await res.text(), /cabeçalho/);
    } finally {
      await close();
    }
  });

  it("GET /domains/export proxies csv and json as attachments", async () => {
    const { port, close } = await startApp(makeApi());
    try {
      const csv = await fetch(`http://127.0.0.1:${port}/domains/export`);
      assert.equal(csv.headers.get("content-type"), "text/csv; charset=utf-8");
      assert.match(csv.headers.get("content-disposition") ?? "", /attachment; filename="domainhunter-domains\.csv"/);
      assert.match(await csv.text(), /x\.com\.br/);
      const json = await fetch(`http://127.0.0.1:${port}/domains/export?format=json`);
      assert.match(json.headers.get("content-type") ?? "", /application\/json/);
      assert.equal(await json.text(), "[]");
    } finally {
      await close();
    }
  });
});

describe("alert preferences routes", () => {
  it("GET /notifications/preferences renders the global matrix", async () => {
    const { port, close } = await startApp(makeApi());
    try {
      const { status, body } = await get(port, "/notifications/preferences");
      assert.equal(status, 200);
      assert.match(body, /preferences-matrix/);
      assert.match(body, /Disponível para registro/);
    } finally {
      await close();
    }
  });

  it("requires authentication", async () => {
    const { port, close } = await startApp(makeApi(), { authPassword: "s3cret" });
    try {
      const { status, location } = await get(port, "/notifications/preferences");
      assert.equal(status, 303);
      assert.match(location ?? "", /^\/login/);
    } finally {
      await close();
    }
  });

  it("POST saves only unchecked cells as disabled rules", async () => {
    let saved: unknown = null;
    const { port, close } = await startApp(
      makeApi({
        async saveNotificationPreferences(rules) {
          saved = rules;
          return makeMatrix();
        },
      }),
    );
    try {
      const res = await fetch(`http://127.0.0.1:${port}/notifications/preferences`, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "pref=DOMAIN_AVAILABLE%7Cdashboard",
      });
      assert.equal(res.status, 303);
      assert.deepEqual(saved, [{ eventType: "DOMAIN_AVAILABLE", channel: "email", enabled: false }]);
    } finally {
      await close();
    }
  });

  it("domain page shows its preferences card; POST saves overrides; reset restores", async () => {
    const calls: string[] = [];
    const { port, close } = await startApp(
      makeApi({
        async saveDomainNotificationPreferences(id, rules) {
          calls.push(`save:${id}:${JSON.stringify(rules)}`);
          return makeMatrix();
        },
        async resetDomainNotificationPreferences(id) {
          calls.push(`reset:${id}`);
          return makeMatrix();
        },
      }),
    );
    try {
      const page = await get(port, "/domains/watch-1");
      assert.match(page.body, /domain-preferences/);
      assert.match(page.body, /herdado do padrão/);

      const save = await fetch(`http://127.0.0.1:${port}/domains/watch-1/notification-preferences`, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "pref=DOMAIN_AVAILABLE%7Cdashboard&inherited=DOMAIN_AVAILABLE%7Cdashboard&inherited=DOMAIN_AVAILABLE%7Cemail",
      });
      assert.equal(save.status, 303);
      assert.match(save.headers.get("location") ?? "", /notice=preferences-saved/);
      assert.equal(calls[0], 'save:watch-1:[{"eventType":"DOMAIN_AVAILABLE","channel":"email","enabled":false}]');

      const reset = await postForm(port, "/domains/watch-1/notification-preferences/reset");
      assert.equal(reset.status, 303);
      assert.equal(calls[1], "reset:watch-1");
    } finally {
      await close();
    }
  });

  it("list page offers bulk selection and POST /notifications/preferences/bulk applies the rule", async () => {
    let received: unknown = null;
    const { port, close } = await startApp(
      makeApi({
        async bulkSetNotificationPreference(input) {
          received = input;
          return { applied: input.domainIds.length, unknown: [] };
        },
      }),
    );
    try {
      const list = await get(port, "/domains");
      assert.match(list.body, /bulk-alert-bar/);
      assert.match(list.body, /name="domainId" value="watch-1"/);

      const res = await fetch(`http://127.0.0.1:${port}/notifications/preferences/bulk`, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "domainId=a&domainId=b&eventType=DOMAIN_RENEWED&channel=email&enabled=false",
      });
      assert.equal(res.status, 303);
      assert.equal(res.headers.get("location"), "/domains?notice=alerts-set&applied=2");
      assert.deepEqual(received, { domainIds: ["a", "b"], eventType: "DOMAIN_RENEWED", channel: "email", enabled: false });

      const follow = await get(port, "/domains?notice=alerts-set&applied=2");
      assert.match(follow.body, /Alerta definido para 2 domínio\(s\)\./);
    } finally {
      await close();
    }
  });

  it("bulk POST without selection returns 400 with a message", async () => {
    const { port, close } = await startApp(makeApi());
    try {
      const res = await postForm(port, "/notifications/preferences/bulk", { eventType: "DOMAIN_RENEWED", channel: "email", enabled: "true" });
      assert.equal(res.status, 400);
      assert.match(res.body, /Selecione ao menos um domínio/);
    } finally {
      await close();
    }
  });
});

describe("API tokens page (/settings/tokens)", () => {
  const SECRET = "dh_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ABCDE";
  const tokenDto = (over: Partial<import("./api.ts").ApiTokenDto> = {}): import("./api.ts").ApiTokenDto => ({
    id: "tok-1",
    name: "ci",
    prefix: "dh_AbCdE",
    scope: "read",
    createdAt: FIXED_NOW,
    expiresAt: null,
    lastUsedAt: null,
    revokedAt: null,
    ...over,
  });

  it("lists tokens by prefix only and never shows a secret", async () => {
    const { port, close } = await startApp(makeApi({ listApiTokens: async () => [tokenDto()] }));
    try {
      const { status, body } = await get(port, "/settings/tokens");
      assert.equal(status, 200);
      assert.match(body, /token-row/);
      assert.match(body, /dh_AbCdE…/);
      assert.ok(!body.includes(SECRET));
      assert.doesNotMatch(body, /token-created/);
    } finally {
      await close();
    }
  });

  it("creating shows the token once; the follow-up listing does not", async () => {
    let stored = false;
    const calls: unknown[] = [];
    const api = makeApi({
      listApiTokens: async () => (stored ? [tokenDto({ name: "ci" })] : []),
      createApiToken: async (input) => {
        calls.push(input);
        stored = true;
        return { ...tokenDto({ name: input.name, scope: input.scope }), token: SECRET };
      },
    });
    const { port, close } = await startApp(api);
    try {
      const created = await postForm(port, "/settings/tokens", { name: "ci", scope: "write", expiresInDays: "30" });
      assert.equal(created.status, 200);
      assert.deepEqual(calls, [{ name: "ci", scope: "write", expiresInDays: 30 }]);
      assert.match(created.body, /token-created/);
      assert.ok(created.body.includes(SECRET));
      assert.match(created.body, /somente esta vez/);
      assert.match(created.body, /data-copy-target="new-token"/);
      const res = await fetch(`http://127.0.0.1:${port}/settings/tokens`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "name=x&scope=read" });
      assert.equal(res.headers.get("cache-control"), "no-store");
      const list = await get(port, "/settings/tokens");
      assert.ok(!list.body.includes(SECRET));
      assert.doesNotMatch(list.body, /token-created/);
    } finally {
      await close();
    }
  });

  it("validates name and expiry before calling the API", async () => {
    let called = 0;
    const { port, close } = await startApp(makeApi({ createApiToken: async () => { called++; throw new Error("no"); } }));
    try {
      assert.equal((await postForm(port, "/settings/tokens", { name: "  ", scope: "read" })).status, 400);
      assert.equal((await postForm(port, "/settings/tokens", { name: "x".repeat(65), scope: "read" })).status, 400);
      assert.equal((await postForm(port, "/settings/tokens", { name: "a", scope: "read", expiresInDays: "0" })).status, 400);
      assert.equal((await postForm(port, "/settings/tokens", { name: "a", scope: "read", expiresInDays: "abc" })).status, 400);
      assert.equal((await postForm(port, "/settings/tokens", { name: "a", scope: "read", expiresInDays: "3651" })).status, 400);
      assert.equal(called, 0);
    } finally {
      await close();
    }
  });

  it("shows the API error (e.g. token limit) without leaking anything", async () => {
    const api = makeApi({
      createApiToken: async () => {
        throw new ApiError(409, "Limite de 50 tokens ativos atingido.", "token_limit_reached");
      },
    });
    const { port, close } = await startApp(api);
    try {
      const out = await postForm(port, "/settings/tokens", { name: "a", scope: "read" });
      assert.equal(out.status, 400);
      assert.match(out.body, /Limite de 50 tokens/);
    } finally {
      await close();
    }
  });

  it("revokes via POST and redirects with a notice", async () => {
    const revoked: string[] = [];
    const { port, close } = await startApp(makeApi({ revokeApiToken: async (id) => { revoked.push(id); } }));
    try {
      const out = await postForm(port, "/settings/tokens/tok-1/revoke");
      assert.equal(out.status, 303);
      assert.equal(out.location, "/settings/tokens?notice=revoked");
      assert.deepEqual(revoked, ["tok-1"]);
      assert.match((await get(port, "/settings/tokens?notice=revoked")).body, /Token revogado/);
    } finally {
      await close();
    }
  });

  it("escapes names (XSS) in the listing and in the created banner", async () => {
    const evil = `<img src=x onerror=alert(1)>"`;
    const api = makeApi({
      listApiTokens: async () => [tokenDto({ name: evil, prefix: "dh_<b>" })],
      createApiToken: async (input) => ({ ...tokenDto({ name: input.name }), token: SECRET }),
    });
    const { port, close } = await startApp(api);
    try {
      const list = await get(port, "/settings/tokens");
      assert.ok(!list.body.includes("<img src=x"));
      assert.ok(!list.body.includes("<b>…"));
      assert.match(list.body, /&lt;img src=x onerror=alert\(1\)&gt;/);
      const created = await postForm(port, "/settings/tokens", { name: evil, scope: "read" });
      assert.ok(!created.body.includes("<img src=x"));
      const bad = await postForm(port, "/settings/tokens", { name: evil + "x".repeat(70), scope: "read" });
      assert.ok(!bad.body.includes("<img src=x"));
    } finally {
      await close();
    }
  });

  it("refuses cross-origin form posts", async () => {
    let called = 0;
    const { port, close } = await startApp(makeApi({ createApiToken: async () => { called++; throw new Error("no"); } }));
    try {
      const res = await fetch(`http://127.0.0.1:${port}/settings/tokens`, {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://evil.example" },
        body: "name=a&scope=write",
      });
      assert.equal(res.status, 403);
      assert.equal(called, 0);
    } finally {
      await close();
    }
  });

  it("requires a session when the dashboard password is set", async () => {
    const app = createWebApp({ api: makeApi(), actionBase: "", authPassword: "s3cr3t" });
    const server = createServer(app.handle);
    server.listen(0);
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    try {
      const anon = await get(address.port, "/settings/tokens");
      assert.equal(anon.status, 303);
      assert.match(anon.location ?? "", /^\/login/);
      const anonPost = await postForm(address.port, "/settings/tokens", { name: "a", scope: "read" });
      assert.equal(anonPost.status, 303);
      assert.match(anonPost.location ?? "", /^\/login/);
      const revoke = await postForm(address.port, "/settings/tokens/tok-1/revoke");
      assert.equal(revoke.status, 303);
      assert.match(revoke.location ?? "", /^\/login/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("web API credentials", () => {
  it("createDefaultWebApp refuses to start without DOMAINHUNTER_API_TOKEN", () => {
    const saved = { ...process.env };
    try {
      delete process.env.DOMAINHUNTER_API_TOKEN;
      delete process.env.DOMAINHUNTER_API_AUTH;
      assert.throws(() => createDefaultWebApp(), /DOMAINHUNTER_API_TOKEN/);
      process.env.DOMAINHUNTER_API_AUTH = "disabled";
      assert.doesNotThrow(() => createDefaultWebApp());
      delete process.env.DOMAINHUNTER_API_AUTH;
      process.env.DOMAINHUNTER_API_TOKEN = "x".repeat(40);
      assert.doesNotThrow(() => createDefaultWebApp());
    } finally {
      process.env = saved;
    }
  });
});
