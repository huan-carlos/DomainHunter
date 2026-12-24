import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { createInMemoryDatabase, migrate } from "../db/connection.ts";
import { SqliteDomainWatchRepository } from "../repositories/domain-watch-repository.ts";
import { SqliteDomainEventRepository } from "../repositories/domain-event-repository.ts";
import { createInitialCheckService } from "../monitoring/initial-check-service.ts";
import { MAX_SNAPSHOTS_PER_DOMAIN, SqliteDomainSnapshotRepository } from "./snapshot-repository.ts";
import type { DomainSnapshot } from "./snapshot.ts";
import { observedChanges } from "./snapshot.ts";

function snap(owner: string): DomainSnapshot {
  return {
    exists: true,
    owner,
    ownerId: null,
    createdAt: null,
    changedAt: null,
    expiresAt: "2027-01-01T00:00:00.000Z",
    status: [],
    nameServers: ["a.ns.com.br"],
  };
}

describe("SqliteDomainSnapshotRepository", () => {
  let db: DatabaseSync;
  let repo: SqliteDomainSnapshotRepository;
  let watchId: string;
  let watches: SqliteDomainWatchRepository;

  beforeEach(() => {
    db = createInMemoryDatabase();
    migrate(db);
    watches = new SqliteDomainWatchRepository(db);
    watchId = watches.create({
      domain: "example.com.br",
      userId: null,
      status: "REGISTERED",
      priority: "HIGH",
      nextCheckAt: "2026-08-12T00:00:00.000Z",
    }).id;
    repo = new SqliteDomainSnapshotRepository(db);
  });

  it("não grava duplicata da mesma fonte, mas grava quando muda", () => {
    assert.equal(repo.record(watchId, "whois", snap("A"), "2026-01-01T00:00:00.000Z"), true);
    assert.equal(repo.record(watchId, "whois", snap("A"), "2026-01-02T00:00:00.000Z"), false);
    assert.equal(repo.record(watchId, "whois", snap("B"), "2026-01-03T00:00:00.000Z"), true);
    // Outra fonte tem o seu próprio histórico.
    assert.equal(repo.record(watchId, "rdap", snap("B"), "2026-01-03T00:00:00.000Z"), true);
    const list = repo.findByDomainWatchId(watchId);
    assert.equal(list.length, 3);
    assert.equal(list[0]?.snapshot.owner, "B");
  });

  it("volta a gravar quando o valor retorna ao anterior (A, B, A)", () => {
    repo.record(watchId, "whois", snap("A"), "2026-01-01T00:00:00.000Z");
    repo.record(watchId, "whois", snap("B"), "2026-01-02T00:00:00.000Z");
    assert.equal(repo.record(watchId, "whois", snap("A"), "2026-01-03T00:00:00.000Z"), true);
    assert.equal(repo.findByDomainWatchId(watchId).length, 3);
  });

  it("mantém no máximo 50 por domínio, descartando os mais antigos", () => {
    const other = watches.create({
      domain: "outro.com.br",
      userId: null,
      status: "REGISTERED",
      priority: "HIGH",
      nextCheckAt: "2026-08-12T00:00:00.000Z",
    }).id;
    repo.record(other, "whois", snap("X"), "2026-01-01T00:00:00.000Z");
    for (let i = 0; i < MAX_SNAPSHOTS_PER_DOMAIN + 10; i += 1) {
      const at = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
      repo.record(watchId, "whois", snap(`T${i}`), at);
    }
    const list = repo.findByDomainWatchId(watchId, 1000);
    assert.equal(list.length, MAX_SNAPSHOTS_PER_DOMAIN);
    assert.equal(list[0]?.snapshot.owner, `T${MAX_SNAPSHOTS_PER_DOMAIN + 9}`);
    assert.equal(list.at(-1)?.snapshot.owner, "T10");
    assert.equal(repo.findByDomainWatchId(other).length, 1);
  });

  it("é removido junto com o domínio (cascade)", () => {
    repo.record(watchId, "whois", snap("A"), "2026-01-01T00:00:00.000Z");
    db.exec("PRAGMA foreign_keys = ON");
    db.prepare("DELETE FROM domain_watches WHERE id = ?").run(watchId);
    assert.equal(repo.findByDomainWatchId(watchId).length, 0);
  });

  it("a consulta guarda instantâneos só de sucesso e o diff aparece na segunda mudança", async () => {
    const check = createInitialCheckService({
      watches,
      events: new SqliteDomainEventRepository(db),
      snapshots: repo,
      clock: () => "2026-02-01T00:00:00.000Z",
    });
    const whois = (owner: string, ns: string[]) => async () => ({
      sourceVersion: "t",
      domain: "example.com.br",
      exists: true,
      owner,
      ownerId: null,
      createdAt: null,
      changedAt: null,
      expiresAt: "2027-01-01T00:00:00.000Z",
      status: ["ok"],
      nameServers: ns,
      raw: "",
      queriedAt: "2026-02-01T00:00:00.000Z",
    });
    await check.run({ watchId, providers: { whois: whois("A", ["a.ns.com.br"]) } });
    // Consulta com erro: nada é gravado e nada muda.
    await check.run({
      watchId,
      providers: { whois: async () => Promise.reject(new Error("timeout")) },
    });
    assert.equal(repo.findByDomainWatchId(watchId).length, 1);
    await check.run({ watchId, providers: { whois: whois("A", ["a.ns.com.br"]) } });
    assert.equal(repo.findByDomainWatchId(watchId).length, 1);
    await check.run({ watchId, providers: { whois: whois("B", ["a.ns.com.br", "b.ns.com.br"]) } });
    const changes = observedChanges(repo.findByDomainWatchId(watchId), 20);
    assert.equal(changes.length, 1);
    assert.deepEqual(changes[0]?.changes.map((c) => c.campo), ["owner", "nameServers"]);
  });
});
