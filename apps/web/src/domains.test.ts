import { test } from "node:test";
import assert from "node:assert/strict";
import {
  toListQuery,
  DEFAULT_SORT,
  parseFilters,
  sortDomains,
  type DashboardFilters,
} from "./domains.ts";
import type { DomainWatchDto } from "./api.ts";

function watch(overrides: Partial<DomainWatchDto>): DomainWatchDto {
  return {
    id: "id",
    domain: "exemplo.com.br",
    status: "REGISTERED",
    rawLastStatus: null,
    priority: "LOW",
    monitoringState: "ACTIVE",
    phase: "A",
    createdAt: "2026-08-11T12:00:00.000Z",
    lastCheckAt: null,
    nextCheckAt: "2026-08-12T12:00:00.000Z",
    expirationAt: null,
    lastKnownOwner: null,
    lastKnownOwnerId: null,
    releaseStartAt: null,
    releaseEndAt: null,
    lastWhoisCheckAt: null,
    lastRdapCheckAt: null,
    lastIsavailCheckAt: null,
    lastSuccessfulCheckAt: null,
    availableSince: null,
    checkFailureCount: 0,
    clientVersions: null,
    tags: [],
    notes: null,
    ...overrides,
  };
}

function filters(
  overrides: Partial<DashboardFilters> = {},
): DashboardFilters {
  return {
    status: "all",
    priority: "all",
    sort: DEFAULT_SORT,
    query: "",
    tags: [],
    ...overrides,
  };
}

test("parseFilters applies status, priority, sort and search query params", () => {
  const params = new URLSearchParams(
    "status=available&priority=CRITICAL&sort=expiration&dir=desc&q=meudominio",
  );
  assert.deepEqual(parseFilters(params), {
    status: "available",
    priority: "CRITICAL",
    sort: { key: "expiration", dir: "desc" },
    query: "meudominio",
    tags: [],
  });
});

test("parseFilters falls back to defaults for unknown values", () => {
  const params = new URLSearchParams(
    "status=bogus&priority=wat&sort=nope&dir=sideways",
  );
  assert.deepEqual(parseFilters(params), {
    status: "all",
    priority: "all",
    sort: DEFAULT_SORT,
    query: "",
    tags: [],
  });
});

test("parseFilters trims the search query", () => {
  const params = new URLSearchParams("q=  exemplo  ");
  assert.equal(parseFilters(params).query, "exemplo");
});

test("parseFilters defaults the sort to domain ascending", () => {
  const params = new URLSearchParams("status=release");
  assert.deepEqual(parseFilters(params).sort, { key: "domain", dir: "asc" });
});

test("sortDomains orders by domain name, pt-BR numeric aware, ascending", () => {
  const domains = [
    watch({ domain: "zebra.com.br" }),
    watch({ domain: "exemplo2.com.br" }),
    watch({ domain: "exemplo10.com.br" }),
    watch({ domain: "alfa.com.br" }),
  ];
  const result = sortDomains(domains, DEFAULT_SORT);
  assert.deepEqual(
    result.map((d) => d.domain),
    ["alfa.com.br", "exemplo2.com.br", "exemplo10.com.br", "zebra.com.br"],
  );
});

test("sortDomains honors the descending direction", () => {
  const domains = [
    watch({ domain: "alfa.com.br" }),
    watch({ domain: "zebra.com.br" }),
  ];
  const result = sortDomains(domains, { key: "domain", dir: "desc" });
  assert.deepEqual(
    result.map((d) => d.domain),
    ["zebra.com.br", "alfa.com.br"],
  );
});

test("sortDomains keeps empty expiration cells last in both directions", () => {
  const domains = [
    watch({ domain: "sem-data.com.br", expirationAt: null }),
    watch({ domain: "cedo.com.br", expirationAt: "2026-09-10T00:00:00.000Z" }),
    watch({ domain: "tarde.com.br", expirationAt: "2027-01-01T00:00:00.000Z" }),
  ];
  const asc = sortDomains(domains, { key: "expiration", dir: "asc" });
  assert.deepEqual(
    asc.map((d) => d.domain),
    ["cedo.com.br", "tarde.com.br", "sem-data.com.br"],
  );
  const desc = sortDomains(domains, { key: "expiration", dir: "desc" });
  assert.deepEqual(
    desc.map((d) => d.domain),
    ["tarde.com.br", "cedo.com.br", "sem-data.com.br"],
  );
});

test("sortDomains orders by priority rank, critical first", () => {
  const domains = [
    watch({ domain: "media.com.br", priority: "MEDIUM" }),
    watch({ domain: "critica.com.br", priority: "CRITICAL" }),
    watch({ domain: "baixa.com.br", priority: "LOW" }),
    watch({ domain: "alta.com.br", priority: "HIGH" }),
  ];
  const result = sortDomains(domains, { key: "priority", dir: "asc" });
  assert.deepEqual(
    result.map((d) => d.domain),
    ["critica.com.br", "alta.com.br", "media.com.br", "baixa.com.br"],
  );
});

test("sortDomains orders by friendly status label", () => {
  const domains = [
    watch({ domain: "disponivel.com.br", status: "AVAILABLE" }),
    watch({ domain: "registrado.com.br", status: "REGISTERED" }),
    watch({ domain: "erro.com.br", status: "CHECK_FAILED" }),
  ];
  const result = sortDomains(domains, { key: "status", dir: "asc" });
  assert.deepEqual(
    result.map((d) => d.domain),
    ["disponivel.com.br", "erro.com.br", "registrado.com.br"],
  );
});

test("sortDomains does not mutate the input array", () => {
  const original = [watch({ domain: "b.com.br" }), watch({ domain: "a.com.br" })];
  const snapshot = original.map((d) => d.domain);
  sortDomains(original, DEFAULT_SORT);
  assert.deepEqual(
    original.map((d) => d.domain),
    snapshot,
  );
});

test("toListQuery maps the dashboard filters to API parameters", () => {
  assert.deepEqual(toListQuery(filters()), { sort: "domain", order: "asc" });
  assert.deepEqual(
    toListQuery(
      filters({
        status: "release",
        priority: "HIGH",
        query: "abc",
        tags: ["x", "y"],
        sort: { key: "nextCheck", dir: "desc" },
      }),
    ),
    {
      q: "abc",
      tags: ["x", "y"],
      status: ["RELEASE_PENDING", "RELEASE_PROCESS"],
      priority: "HIGH",
      sort: "next_check_at",
      order: "desc",
    },
  );
});

test("toListQuery maps every state group and sort column", () => {
  assert.deepEqual(toListQuery(filters({ status: "errors" })).status, ["CHECK_FAILED", "UNKNOWN"]);
  assert.deepEqual(toListQuery(filters({ status: "available" })).status, ["AVAILABLE"]);
  assert.equal(toListQuery(filters({ status: "all" })).status, undefined);
  const keys = { domain: "domain", status: "status", expiration: "expiration_at", process: "release_at", nextCheck: "next_check_at", priority: "priority" } as const;
  for (const [key, api] of Object.entries(keys)) {
    assert.equal(toListQuery(filters({ sort: { key: key as keyof typeof keys, dir: "asc" } })).sort, api);
  }
});

test("parseFilters reads repeatable tag params, normalized and deduplicated", () => {
  const f = parseFilters(new URLSearchParams("tag=Cliente&tag=vip&tag=cliente&tag="));
  assert.deepEqual(f.tags, ["cliente", "vip"]);
  assert.deepEqual(parseFilters(new URLSearchParams("")).tags, []);
});
