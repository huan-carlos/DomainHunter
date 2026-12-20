import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { DomainWatch } from "@domainhunter/domain-core";
import { DomainQueryError, parseDomainQuery, queryWatches } from "./domain-query.ts";

function w(over: Partial<DomainWatch>): DomainWatch {
  return {
    id: over.domain ?? "x",
    domain: "a.com.br",
    userId: null,
    status: "REGISTERED",
    rawLastStatus: null,
    priority: "LOW",
    monitoringState: "ACTIVE",
    createdAt: "2026-01-01T00:00:00.000Z",
    lastCheckAt: null,
    nextCheckAt: "2026-01-02T00:00:00.000Z",
    expirationAt: null,
    lastKnownOwner: null,
    lastKnownOwnerId: null,
    releaseProcessId: null,
    releaseStartAt: null,
    releaseEndAt: null,
    lastWhoisCheckAt: null,
    lastRdapCheckAt: null,
    lastIsavailCheckAt: null,
    lastSuccessfulCheckAt: null,
    availableSince: null,
    checkFailureCount: 0,
    phase: "A",
    clientVersions: null,
    deletedAt: null,
    notes: null,
    ...over,
  };
}

const q = (s: string) => parseDomainQuery(new URLSearchParams(s));

describe("parseDomainQuery", () => {
  it("accepts an empty query", () => assert.deepEqual(q(""), { tags: [] }));
  it("parses repeatable tags, normalizing them", () => assert.deepEqual(q("tag=A&tag=b").tags, ["a", "b"]));
  it("accepts several statuses, repeated or comma-separated", () => {
    assert.deepEqual(q("status=RELEASE_PENDING&status=RELEASE_PROCESS").statuses, ["RELEASE_PENDING", "RELEASE_PROCESS"]);
    assert.deepEqual(q("status=CHECK_FAILED,UNKNOWN").statuses, ["CHECK_FAILED", "UNKNOWN"]);
    assert.throws(() => q("status=CHECK_FAILED,NOPE"), /status inválido/);
  });
  it("rejects invalid values with clear messages", () => {
    assert.throws(() => q("status=NOPE"), /status inválido/);
    assert.throws(() => q("priority=urgent"), /priority inválido/);
    assert.throws(() => q("monitoringState=x"), /monitoringState inválido/);
    assert.throws(() => q("sort=foo"), /sort inválido/);
    assert.throws(() => q("order=up"), /order inválido/);
    assert.throws(() => q("tag=a b"), DomainQueryError);
  });
});

describe("queryWatches", () => {
  const items = [
    w({ domain: "alfa.com.br", priority: "HIGH", expirationAt: "2026-05-01T00:00:00.000Z", notes: "Cliente Beta" }),
    w({ domain: "beta.com.br", status: "AVAILABLE", expirationAt: "2026-03-01T00:00:00.000Z" }),
    w({ domain: "gama.com.br", monitoringState: "PAUSED" }),
  ];
  const tags = new Map([
    ["alfa.com.br", ["x", "y"]],
    ["beta.com.br", ["x"]],
  ]);
  const run = (s: string) => queryWatches(items, tags, q(s)).map((i) => i.domain);

  it("searches domain or notes, case-insensitive", () => {
    assert.deepEqual(run("q=ALF"), ["alfa.com.br"]);
    assert.deepEqual(run("q=cliente"), ["alfa.com.br"]);
    assert.deepEqual(run("q=beta").sort(), ["alfa.com.br", "beta.com.br"]);
  });
  it("combines filters with AND on tags", () => {
    assert.deepEqual(run("tag=x"), ["alfa.com.br", "beta.com.br"]);
    assert.deepEqual(run("tag=x&tag=y"), ["alfa.com.br"]);
    assert.deepEqual(run("tag=x&status=AVAILABLE"), ["beta.com.br"]);
    assert.deepEqual(run("priority=HIGH&monitoringState=ACTIVE"), ["alfa.com.br"]);
    assert.deepEqual(run("monitoringState=PAUSED"), ["gama.com.br"]);
  });
  it("sorts with nulls last in both directions", () => {
    assert.deepEqual(run("sort=expiration_at"), ["beta.com.br", "alfa.com.br", "gama.com.br"]);
    assert.deepEqual(run("sort=expiration_at&order=desc"), ["alfa.com.br", "beta.com.br", "gama.com.br"]);
    assert.deepEqual(run("sort=domain&order=desc"), ["gama.com.br", "beta.com.br", "alfa.com.br"]);
  });
  it("filters by a group of statuses", () => {
    assert.deepEqual(run("status=AVAILABLE,REGISTERED").sort(), ["alfa.com.br", "beta.com.br", "gama.com.br"]);
    assert.deepEqual(run("status=AVAILABLE"), ["beta.com.br"]);
  });
  it("sorts by priority rank, release start and status", () => {
    const list = [
      w({ domain: "a.com.br", priority: "LOW", releaseStartAt: "2026-09-02T00:00:00.000Z", status: "REGISTERED" }),
      w({ domain: "b.com.br", priority: "CRITICAL", releaseStartAt: null, releaseEndAt: "2026-09-01T00:00:00.000Z", status: "AVAILABLE" }),
      w({ domain: "c.com.br", priority: "MEDIUM", status: "CHECK_FAILED" }),
    ];
    const go = (s: string) => queryWatches(list, new Map(), q(s)).map((i) => i.domain);
    assert.deepEqual(go("sort=priority"), ["b.com.br", "c.com.br", "a.com.br"]);
    assert.deepEqual(go("sort=priority&order=desc"), ["a.com.br", "c.com.br", "b.com.br"]);
    assert.deepEqual(go("sort=release_at"), ["b.com.br", "a.com.br", "c.com.br"]);
    assert.deepEqual(go("sort=release_at&order=desc"), ["a.com.br", "b.com.br", "c.com.br"]);
    assert.deepEqual(go("sort=status"), ["b.com.br", "c.com.br", "a.com.br"]);
  });
  it("keeps input order when no sort is given", () => {
    assert.deepEqual(run(""), ["alfa.com.br", "beta.com.br", "gama.com.br"]);
  });
});
