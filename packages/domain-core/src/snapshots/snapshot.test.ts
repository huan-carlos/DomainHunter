import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  diffSnapshots,
  observedChanges,
  parseSnapshot,
  serializeSnapshot,
  snapshotFromObservation,
  type DomainSnapshot,
  type StoredSnapshot,
} from "./snapshot.ts";
import type { NormalizedDomainInfo } from "../state-machine/normalize.ts";

function base(overrides: Partial<DomainSnapshot> = {}): DomainSnapshot {
  return {
    exists: true,
    owner: "Titular SA",
    ownerId: null,
    createdAt: "2020-01-01T00:00:00.000Z",
    changedAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2027-01-01T00:00:00.000Z",
    status: ["ok"],
    nameServers: ["a.ns.com.br", "b.ns.com.br"],
    ...overrides,
  };
}

describe("diffSnapshots", () => {
  it("devolve vazio quando nada mudou", () => {
    assert.deepEqual(diffSnapshots(base(), base()), []);
  });

  it("detecta troca de titular", () => {
    assert.deepEqual(diffSnapshots(base(), base({ owner: "Outra Ltda" })), [
      { campo: "owner", antes: "Titular SA", depois: "Outra Ltda" },
    ]);
  });

  it("detecta mudança da data de expiração (renovação)", () => {
    const changes = diffSnapshots(base(), base({ expiresAt: "2028-01-01T00:00:00.000Z" }));
    assert.deepEqual(changes, [
      { campo: "expiresAt", antes: "2027-01-01T00:00:00.000Z", depois: "2028-01-01T00:00:00.000Z" },
    ]);
  });

  it("detecta nameservers adicionados e removidos", () => {
    const changes = diffSnapshots(
      base(),
      base({ nameServers: ["b.ns.com.br", "c.ns.com.br"] }),
    );
    assert.equal(changes.length, 1);
    assert.equal(changes[0]?.campo, "nameServers");
    assert.deepEqual(changes[0]?.adicionados, ["c.ns.com.br"]);
    assert.deepEqual(changes[0]?.removidos, ["a.ns.com.br"]);
  });

  it("detecta mudança de status", () => {
    const changes = diffSnapshots(base(), base({ status: ["clientHold", "ok"] }));
    assert.equal(changes[0]?.campo, "status");
    assert.deepEqual(changes[0]?.adicionados, ["clientHold", "ok"].filter((s) => s !== "ok"));
    assert.deepEqual(changes[0]?.removidos, []);
  });

  it("trata nulo como valor", () => {
    const changes = diffSnapshots(base({ owner: null }), base());
    assert.deepEqual(changes, [{ campo: "owner", antes: null, depois: "Titular SA" }]);
  });
});

describe("snapshotFromObservation", () => {
  const info = {
    source: "whois",
    exists: true,
    owner: "  Titular SA ",
    ownerId: "",
    createdAt: null,
    changedAt: null,
    expiresAt: "2027-01-01T00:00:00.000Z",
    status: ["b", "a", "a"],
    nameServers: ["B.NS.com.br", "a.ns.com.br"],
    queriedAt: "2026-01-01T00:00:00.000Z",
    sourceVersion: "v1",
  } as unknown as NormalizedDomainInfo;

  it("normaliza espaços, caixa, ordem e repetição e ignora horário da consulta", () => {
    const snap = snapshotFromObservation(info);
    assert.equal(snap.owner, "Titular SA");
    assert.equal(snap.ownerId, null);
    assert.deepEqual(snap.status, ["a", "b"]);
    assert.deepEqual(snap.nameServers, ["a.ns.com.br", "b.ns.com.br"]);
    assert.ok(!serializeSnapshot(snap).includes("queriedAt"));
  });

  it("serializa e lê de volta, e tolera JSON inválido", () => {
    const snap = base();
    assert.deepEqual(parseSnapshot(serializeSnapshot(snap)), snap);
    assert.equal(parseSnapshot("{nao-json"), null);
  });
});

describe("observedChanges", () => {
  function stored(id: string, source: "whois" | "rdap", at: string, snap: DomainSnapshot): StoredSnapshot {
    return { id, domainWatchId: "w", source, observedAt: at, snapshot: snap };
  }

  it("compara cada instantâneo com o anterior da mesma fonte, mais novos primeiro", () => {
    const list = [
      stored("4", "whois", "2026-04-01", base({ owner: "C" })),
      stored("3", "rdap", "2026-03-01", base({ expiresAt: "2029-01-01T00:00:00.000Z" })),
      stored("2", "whois", "2026-02-01", base({ owner: "B" })),
      stored("1", "rdap", "2026-01-01", base()),
      stored("0", "whois", "2025-12-01", base()),
    ];
    const out = observedChanges(list, 20);
    assert.deepEqual(
      out.map((c) => [c.observedAt, c.source, c.changes[0]?.campo]),
      [
        ["2026-04-01", "whois", "owner"],
        ["2026-03-01", "rdap", "expiresAt"],
        ["2026-02-01", "whois", "owner"],
      ],
    );
  });

  it("o primeiro instantâneo não gera entrada e o limite é respeitado", () => {
    assert.deepEqual(observedChanges([stored("1", "whois", "2026-01-01", base())], 20), []);
    const list = [
      stored("3", "whois", "2026-03-01", base({ owner: "C" })),
      stored("2", "whois", "2026-02-01", base({ owner: "B" })),
      stored("1", "whois", "2026-01-01", base()),
    ];
    assert.equal(observedChanges(list, 1).length, 1);
  });
});
