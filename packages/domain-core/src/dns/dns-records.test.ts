import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  diffDnsRecords,
  dnsHistory,
  dnsMonitorFromEnv,
  emptyDnsRecordSet,
  normalizeDnsRecords,
  parseDnsRecords,
  serializeDnsRecords,
  summarizeDnsSide,
  type StoredDnsSnapshot,
} from "./dns-records.ts";

describe("diff de DNS", () => {
  it("ordem diferente não é mudança", () => {
    const a = normalizeDnsRecords({ A: ["2.2.2.2", "1.1.1.1"], NS: ["b.ns", "a.ns"] });
    const b = normalizeDnsRecords({ A: ["1.1.1.1", "2.2.2.2", "1.1.1.1"], NS: ["a.ns", "b.ns"] });
    assert.deepEqual(diffDnsRecords(a, b), []);
    assert.equal(serializeDnsRecords(a), serializeDnsRecords(b));
  });

  it("compara sem normalização prévia (ordena antes de comparar)", () => {
    const before = { ...emptyDnsRecordSet(), A: ["2.2.2.2", "1.1.1.1"] };
    const after = { ...emptyDnsRecordSet(), A: ["1.1.1.1", "2.2.2.2"] };
    assert.deepEqual(diffDnsRecords(before, after), []);
  });

  it("reporta adicionados e removidos por tipo, na ordem dos tipos", () => {
    const before = normalizeDnsRecords({ A: ["1.1.1.1"], MX: ["10 a.mx"] });
    const after = normalizeDnsRecords({ A: ["1.1.1.1", "3.3.3.3"], MX: [], TXT: ["v=spf1"] });
    const changes = diffDnsRecords(before, after);
    assert.deepEqual(changes.map((c) => c.tipo), ["A", "MX", "TXT"]);
    assert.deepEqual(changes[0]!.adicionados, ["3.3.3.3"]);
    assert.deepEqual(changes[0]!.removidos, []);
    assert.deepEqual(changes[1]!.removidos, ["10 a.mx"]);
    assert.equal(summarizeDnsSide(changes, "antes"), "A: 1.1.1.1; MX: 10 a.mx; TXT: (vazio)");
    assert.equal(summarizeDnsSide(changes, "depois"), "A: 1.1.1.1, 3.3.3.3; MX: (vazio); TXT: v=spf1");
  });

  it("parse tolera JSON inválido e tipos ausentes", () => {
    assert.equal(parseDnsRecords("não é json"), null);
    assert.equal(parseDnsRecords("[1]"), null);
    assert.deepEqual(parseDnsRecords('{"A":["1.1.1.1"]}'), normalizeDnsRecords({ A: ["1.1.1.1"] }));
  });

  it("histórico compara cada instantâneo com o anterior; a linha de base não gera entrada", () => {
    const snap = (id: string, at: string, a: string[]): StoredDnsSnapshot => ({
      id,
      domainWatchId: "w",
      observedAt: at,
      records: normalizeDnsRecords({ A: a }),
    });
    const stored = [snap("3", "t3", ["3.3.3.3"]), snap("2", "t2", ["2.2.2.2"]), snap("1", "t1", ["1.1.1.1"])];
    const history = dnsHistory(stored, 10);
    assert.deepEqual(history.map((h) => h.observedAt), ["t3", "t2"]);
    assert.equal(dnsHistory(stored, 1).length, 1);
    assert.deepEqual(dnsHistory([stored[2]!], 10), []);
  });

  it("configuração do ambiente: desligado por padrão, intervalo 24 e mínimo 1", () => {
    assert.deepEqual(dnsMonitorFromEnv({}), { enabled: false, intervalHours: 24 });
    assert.deepEqual(dnsMonitorFromEnv({ DOMAINHUNTER_DNS_MONITOR: "true" }), { enabled: true, intervalHours: 24 });
    assert.equal(dnsMonitorFromEnv({ DOMAINHUNTER_DNS_MONITOR: "yes" }).enabled, false);
    assert.equal(dnsMonitorFromEnv({ DOMAINHUNTER_DNS_INTERVAL_HOURS: "0" }).intervalHours, 1);
    assert.equal(dnsMonitorFromEnv({ DOMAINHUNTER_DNS_INTERVAL_HOURS: "6" }).intervalHours, 6);
    const warnings: string[] = [];
    assert.equal(dnsMonitorFromEnv({ DOMAINHUNTER_DNS_INTERVAL_HOURS: "abc" }, (m) => warnings.push(m)).intervalHours, 24);
    assert.equal(warnings.length, 1);
  });
});
