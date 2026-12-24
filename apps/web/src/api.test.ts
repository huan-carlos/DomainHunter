import { test } from "node:test";
import assert from "node:assert/strict";
import { createLogger } from "@domainhunter/domain-core";
import { ApiError, createApiClient } from "./api.ts";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("listDomains parses a successful /domains response", async () => {
  const domains = [{ id: "id", domain: "exemplo.com.br", status: "REGISTERED" }];
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async () => jsonResponse({ domains }),
  });
  const result = await client.listDomains();
  assert.equal(result.domains.length, 1);
  assert.equal(result.domains[0]?.domain, "exemplo.com.br");
});

test("registerDomain returns the watch and initial diagnostic (AC01/AC02/AC03)", async () => {
  const watch = { id: "w1", domain: "exemplo.com.br", status: "REGISTERED", expirationAt: "2028-09-10T00:00:00.000Z", nextCheckAt: "2026-08-12T12:00:00.000Z" };
  const initialCheck = { succeeded: true, sources: { whois: "ok", rdap: "ok", isavail: "ok" } };
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.domain, "exemplo.com.br");
      return jsonResponse({ ...watch, initialCheck }, 201);
    },
  });
  const outcome = await client.registerDomain("exemplo.com.br");
  assert.equal(outcome.kind, "created");
  if (outcome.kind === "created") {
    assert.equal(outcome.result.watch.domain, "exemplo.com.br");
    assert.equal(outcome.result.initialCheck.succeeded, true);
  }
});

test("registerDomain returns already_watched on 409", async () => {
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async () =>
      jsonResponse({ error: "domain_already_watched", domain: "exemplo.com.br", watch: { id: "w1", domain: "exemplo.com.br" } }, 409),
  });
  const outcome = await client.registerDomain("exemplo.com.br");
  assert.equal(outcome.kind, "already_watched");
  if (outcome.kind === "already_watched") {
    assert.equal(outcome.domain, "exemplo.com.br");
    assert.equal(outcome.watch.id, "w1");
  }
});

test("registerDomain throws ApiError on server validation failure", async () => {
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async () =>
      jsonResponse({ error: "invalid_domain", code: "UNSUPPORTED_TLD", message: "only .br domains are supported", domain: "exemplo.com" }, 400),
  });
  await assert.rejects(
    client.registerDomain("exemplo.com"),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 400);
      assert.equal(error.code, "invalid_domain");
      assert.match(error.message, /only \.br domains/);
      return true;
    },
  );
});

test("client throws ApiClientError-style ApiError on non-OK status", async () => {
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async () => jsonResponse({ error: "internal_error", message: "boom" }, 500),
  });
  await assert.rejects(
    client.listDomains(),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 500);
      assert.equal(error.code, "internal_error");
      assert.match(error.message, /boom/);
      return true;
    },
  );
});

test("client wraps network failures in ApiError", async () => {
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  await assert.rejects(
    client.listDomains(),
    (error: unknown) => {
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 0);
      return true;
    },
  );
});

test("listNotifications parses the dashboard notifications payload (RF-020)", async () => {
  const notifications = [
    {
      id: "n1",
      domainId: "w1",
      domain: "exemplo.com.br",
      eventType: "DOMAIN_AVAILABLE",
      priority: "CRITICAL",
      channel: "dashboard",
      status: "SENT",
      readAt: null,
      createdAt: "2026-08-11T12:00:00.000Z",
    },
  ];
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async () => jsonResponse({ notifications }),
  });
  const result = await client.listNotifications();
  assert.equal(result.notifications.length, 1);
  assert.equal(result.notifications[0]?.domain, "exemplo.com.br");
  assert.equal(result.notifications[0]?.priority, "CRITICAL");
});

test("markNotificationRead POSTs to the read action (RF-020)", async () => {
  let calledPath = "";
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async (url, init) => {
      calledPath = String(url);
      assert.equal(init?.method, "POST");
      return jsonResponse({ id: "n1", readAt: "2026-08-11T12:05:00.000Z" });
    },
  });
  const result = await client.markNotificationRead("n1");
  assert.ok(calledPath.endsWith("/notifications/n1/read"));
  assert.ok(result.readAt);
});

test("clearNotifications POSTs to the clear action (RF-020)", async () => {
  let calledPath = "";
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async (url, init) => {
      calledPath = String(url);
      assert.equal(init?.method, "POST");
      return jsonResponse({ cleared: 2 });
    },
  });
  const result = await client.clearNotifications();
  assert.ok(calledPath.endsWith("/notifications/clear"));
  assert.equal(result.cleared, 2);
});

test("getSettings parses the settings payload (RF-021)", async () => {
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async () =>
      jsonResponse({ notificationEmail: "alertas@exemplo.com.br", expirationNoticeDays: 30, expirationNoticeDaysList: [30, 7] }),
  });
  const result = await client.getSettings();
  assert.equal(result.notificationEmail, "alertas@exemplo.com.br");
  assert.equal(result.expirationNoticeDays, 30);
  assert.deepEqual(result.expirationNoticeDaysList, [30, 7]);
});

test("saveSettings PUTs the settings payload (RF-021)", async () => {
  let body: unknown;
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async (_url, init) => {
      assert.equal(init?.method, "PUT");
      body = JSON.parse(String(init?.body));
      return jsonResponse({ notificationEmail: "alertas@exemplo.com.br", expirationNoticeDays: 15, expirationNoticeDaysList: [15] });
    },
  });
  const result = await client.saveSettings({ notificationEmail: "alertas@exemplo.com.br", expirationNoticeDaysList: [15] });
  assert.deepEqual(result.expirationNoticeDaysList, [15]);
  assert.deepEqual((body as { expirationNoticeDaysList: number[] }).expirationNoticeDaysList, [15]);
  assert.equal((body as { notificationEmail: string }).notificationEmail, "alertas@exemplo.com.br");
});

test("importDomains posts the raw body with its content type", async () => {
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async (url, init) => {
      assert.equal(String(url), "http://api.test/domains/import");
      assert.equal(init?.method, "POST");
      assert.equal(new Headers(init?.headers).get("content-type"), "text/csv");
      assert.equal(init?.body, "domain\na.com.br\n");
      return jsonResponse({ results: [{ domain: "a.com.br", status: "created", id: "1", line: 2 }] });
    },
  });
  const { results } = await client.importDomains("domain\na.com.br\n", "text/csv");
  assert.equal(results[0]?.status, "created");
});

test("exportDomains returns the raw text and maps failures to ApiError", async () => {
  const ok = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async (url) => {
      assert.equal(String(url), "http://api.test/domains/export?format=json");
      return new Response("[]", { status: 200 });
    },
  });
  assert.equal(await ok.exportDomains("json"), "[]");
  const bad = createApiClient({ baseUrl: "http://api.test", fetchImpl: async () => new Response("x", { status: 500 }) });
  await assert.rejects(() => bad.exportDomains("csv"), ApiError);
});

test("updateDomainDetails PATCHes tags and notes", async () => {
  let body: unknown;
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async (url, init) => {
      assert.equal(String(url), "http://api.test/domains/w%201");
      assert.equal(init?.method, "PATCH");
      body = JSON.parse(String(init?.body));
      return jsonResponse({ id: "w 1" });
    },
  });
  await client.updateDomainDetails("w 1", { tags: ["a"], notes: null });
  assert.deepEqual(body, { tags: ["a"], notes: null });
});

test("preferences client calls the endpoints with the right verbs and bodies", async () => {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const matrix = { channels: ["dashboard"], preferences: [] };
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(url.endsWith("/bulk") ? { applied: 1, unknown: [] } : matrix), { status: 200 });
  }) as unknown as typeof fetch;
  const api = createApiClient({ baseUrl: "http://api", fetchImpl });
  const rule = { eventType: "DOMAIN_RENEWED", channel: "email", enabled: false };
  await api.getNotificationPreferences();
  await api.saveNotificationPreferences([rule]);
  await api.getDomainNotificationPreferences("a b");
  await api.saveDomainNotificationPreferences("a b", [rule]);
  await api.resetDomainNotificationPreferences("a b");
  await api.bulkSetNotificationPreference({ domainIds: ["x"], ...rule });
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url}`),
    [
      "GET http://api/notification-preferences",
      "PUT http://api/notification-preferences",
      "GET http://api/domains/a%20b/notification-preferences",
      "PUT http://api/domains/a%20b/notification-preferences",
      "DELETE http://api/domains/a%20b/notification-preferences",
      "POST http://api/notification-preferences/bulk",
    ],
  );
  assert.deepEqual(calls[1]?.body, { preferences: [rule] });
});

test("getStats requests GET /stats and returns the payload", async () => {
  let requested = "";
  const client = createApiClient({
    baseUrl: "http://api.test/",
    fetchImpl: async (url) => {
      requested = String(url);
      return jsonResponse({ generatedAt: "2026-08-11T12:00:00.000Z", totals: { domains: 3 } });
    },
  });
  const stats = await client.getStats();
  assert.equal(requested, "http://api.test/stats");
  assert.equal(stats.totals.domains, 3);
});

test("listDomains sends the filters as query params (tag repeatable, status group, order)", async () => {
  let requested = "";
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async (url) => {
      requested = String(url);
      return jsonResponse({ domains: [] });
    },
  });
  await client.listDomains({
    q: "ab c",
    tags: ["x", "y"],
    status: ["RELEASE_PENDING", "RELEASE_PROCESS"],
    priority: "HIGH",
    sort: "expiration_at",
    order: "desc",
  });
  const url = new URL(requested);
  assert.equal(url.pathname, "/domains");
  assert.equal(url.searchParams.get("q"), "ab c");
  assert.deepEqual(url.searchParams.getAll("tag"), ["x", "y"]);
  assert.equal(url.searchParams.get("status"), "RELEASE_PENDING,RELEASE_PROCESS");
  assert.equal(url.searchParams.get("priority"), "HIGH");
  assert.equal(url.searchParams.get("sort"), "expiration_at");
  assert.equal(url.searchParams.get("order"), "desc");
});

test("listDomains without filters requests plain /domains", async () => {
  let requested = "";
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async (url) => {
      requested = String(url);
      return jsonResponse({ domains: [] });
    },
  });
  await client.listDomains();
  assert.equal(requested, "http://api.test/domains");
});

test("listTags returns the tag names", async () => {
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async () => jsonResponse({ tags: [{ name: "x", count: 2 }, { name: "y", count: 1 }] }),
  });
  assert.deepEqual(await client.listTags(), ["x", "y"]);
});

test("every API call carries the Bearer token (and it cannot be overridden)", async () => {
  const seen: { url: string; method: string; auth: string | null }[] = [];
  const client = createApiClient({
    baseUrl: "http://api.test",
    apiToken: "segredo-de-teste",
    fetchImpl: async (url, init) => {
      const headers = new Headers(init?.headers);
      seen.push({ url: String(url), method: init?.method ?? "GET", auth: headers.get("authorization") });
      const u = String(url);
      if (u.includes("calendar.ics") || u.includes("export")) return new Response("x", { status: 200 });
      if (u.endsWith("/domains") && init?.method === "POST") {
        return jsonResponse({ id: "w", domain: "a.com.br", initialCheck: { succeeded: true, sources: {} } }, 201);
      }
      return jsonResponse({ domains: [], tags: [], tokens: [], events: [], results: [], notifications: [], preferences: [], channels: [] });
    },
  });
  await client.getStats();
  await client.listDomains();
  await client.listTags();
  await client.registerDomain("a.com.br");
  await client.getCalendar();
  await client.getEventsRss();
  await client.exportDomains("csv");
  await client.importDomains("domain\na.com.br", "text/csv");
  await client.listApiTokens();
  await client.createApiToken({ name: "x", scope: "read" });
  await client.revokeApiToken("id");
  await client.getSettings();
  assert.ok(seen.length >= 11);
  for (const call of seen) assert.equal(call.auth, "Bearer segredo-de-teste", `${call.method} ${call.url}`);
});

test("without apiToken no Authorization header is sent", async () => {
  let auth: string | null = "unset";
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async (_url, init) => {
      auth = new Headers(init?.headers).get("authorization");
      return jsonResponse({ domains: [] });
    },
  });
  await client.listDomains();
  assert.equal(auth, null);
});

test("token management client maps the API payloads", async () => {
  const client = createApiClient({
    baseUrl: "http://api.test",
    apiToken: "t",
    fetchImpl: async (url, init) => {
      if (init?.method === "POST") {
        assert.deepEqual(JSON.parse(String(init.body)), { name: "ci", scope: "write", expiresInDays: 7 });
        return jsonResponse({ id: "1", name: "ci", prefix: "dh_x", scope: "write", token: "dh_secret" }, 201);
      }
      if (init?.method === "DELETE") {
        assert.match(String(url), /\/api-tokens\/a%2Fb$/);
        return jsonResponse({ id: "a/b" });
      }
      return jsonResponse({ tokens: [{ id: "1", name: "ci", prefix: "dh_x" }] });
    },
  });
  assert.equal((await client.listApiTokens())[0]?.prefix, "dh_x");
  assert.equal((await client.createApiToken({ name: "ci", scope: "write", expiresInDays: 7 })).token, "dh_secret");
  await client.revokeApiToken("a/b");
});

test("getChanges chama /domains/:id/changes e devolve a lista", async () => {
  const changes = [{ observedAt: "2026-08-11T12:00:00.000Z", source: "whois", changes: [] }];
  let called = "";
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async (url) => {
      called = String(url);
      return jsonResponse({ domainId: "a b", changes });
    },
  });
  assert.deepEqual(await client.getChanges("a b"), changes);
  assert.equal(called, "http://api.test/domains/a%20b/changes");
});

test("requestDigestSend POSTs /digest/send", async () => {
  let seen = "";
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async (url, init) => {
      seen = `${init?.method} ${String(url)}`;
      return jsonResponse({ status: "queued", requestId: "r1" }, 202);
    },
  });
  await client.requestDigestSend();
  assert.equal(seen, "POST http://api.test/digest/send");
});

test("requestDigestSend propaga 409 como ApiError", async () => {
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async () => jsonResponse({ error: "email_not_configured", message: "sem e-mail" }, 409),
  });
  await assert.rejects(client.requestDigestSend(), (e: unknown) => (e as { status?: number }).status === 409);
});

test("getDns chama /domains/:id/dns e devolve o corpo", async () => {
  const dto = { enabled: true, intervalHours: 24, current: null, history: [] };
  let called = "";
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async (url) => {
      called = String(url);
      return jsonResponse({ domainId: "a b", ...dto });
    },
  });
  assert.equal((await client.getDns("a b")).enabled, true);
  assert.equal(called, "http://api.test/domains/a%20b/dns");
});

test("getSsl chama /domains/:id/ssl e devolve o corpo", async () => {
  const dto = { enabled: true, intervalHours: 24, current: null, history: [] };
  let called = "";
  const client = createApiClient({
    baseUrl: "http://api.test",
    fetchImpl: async (url) => {
      called = String(url);
      return jsonResponse({ domainId: "a b", ...dto });
    },
  });
  assert.equal((await client.getSsl("a b")).enabled, true);
  assert.equal(called, "http://api.test/domains/a%20b/ssl");
});

test("falha de rede é logada com a causa real e sem o token da API", async () => {
  const lines: Array<Record<string, unknown>> = [];
  const logger = createLogger("web", { format: "json", write: (_l, line) => lines.push(JSON.parse(line)) });
  const cause = Object.assign(new Error("getaddrinfo ENOTFOUND server"), { code: "ENOTFOUND" });
  const client = createApiClient({
    baseUrl: "http://server:3000",
    apiToken: "token-super-secreto",
    logger,
    fetchImpl: async () => {
      throw new TypeError("fetch failed", { cause });
    },
  });
  await assert.rejects(client.registerDomain("exemplo.com.br"), (error: unknown) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.code, "network_error");
    return true;
  });
  const entry = lines.find((line) => line.event === "api.request.network_error");
  assert.ok(entry);
  assert.equal(entry.method, "POST");
  assert.equal(entry.path, "/domains");
  assert.equal(entry.causeCode, "ENOTFOUND");
  assert.equal(entry.cause, "getaddrinfo ENOTFOUND server");
  assert.doesNotMatch(JSON.stringify(lines), /token-super-secreto/);
});

test("resposta 4xx/5xx da API é logada como warn/error com o status", async () => {
  const lines: Array<Record<string, unknown>> = [];
  const logger = createLogger("web", { format: "json", write: (_l, line) => lines.push(JSON.parse(line)) });
  let status = 401;
  const client = createApiClient({
    baseUrl: "http://api.test",
    logger,
    fetchImpl: async () => jsonResponse({ error: "x", message: "m" }, status),
  });
  await assert.rejects(client.getStats());
  status = 500;
  await assert.rejects(client.getStats());
  assert.deepEqual(lines.map((l) => [l.level, l.event, l.status]), [
    ["warn", "api.request.rejected", 401],
    ["error", "api.request.failed", 500],
  ]);
});
