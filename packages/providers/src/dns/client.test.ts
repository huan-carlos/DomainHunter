import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDnsClientV1, dnsServersFromEnv, type DnsResolverLike } from "./client.ts";
import { DnsError } from "./errors.ts";
import { createMockDnsProvider } from "./mock.ts";

function err(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

function resolver(overrides: Partial<DnsResolverLike> = {}): DnsResolverLike {
  const none = async (): Promise<never> => {
    throw err("ENODATA");
  };
  return {
    resolve4: none,
    resolve6: none,
    resolveMx: none,
    resolveNs: none,
    resolveTxt: none,
    resolveCname: none,
    ...overrides,
  };
}

describe("cliente DNS", () => {
  it("normaliza, ordena e remove repetições", async () => {
    const client = createDnsClientV1({
      clock: () => "2026-01-01T00:00:00.000Z",
      resolver: resolver({
        resolve4: async () => ["9.9.9.9", "1.1.1.1", "1.1.1.1"],
        resolveMx: async () => [
          { priority: 20, exchange: "B.example.com." },
          { priority: 10, exchange: "a.example.com" },
        ],
        resolveNs: async () => ["NS2.example.com.", "ns1.example.com"],
        resolveTxt: async () => [["v=spf1 ", "-all"], ["outro"]],
      }),
    });
    const result = await client.query("Example.com.br.");
    assert.equal(result.domain, "example.com.br");
    assert.equal(result.source, "dns");
    assert.deepEqual(result.records.A, ["1.1.1.1", "9.9.9.9"]);
    assert.deepEqual(result.records.MX, ["10 a.example.com", "20 b.example.com"]);
    assert.deepEqual(result.records.NS, ["ns1.example.com", "ns2.example.com"]);
    assert.deepEqual(result.records.TXT, ["outro", "v=spf1 -all"]);
    assert.deepEqual(result.records.AAAA, []);
    assert.deepEqual(result.records.CNAME, []);
  });

  it("NXDOMAIN e ENODATA viram lista vazia", async () => {
    const client = createDnsClientV1({
      resolver: resolver({
        resolve4: async () => {
          throw err("ENOTFOUND");
        },
      }),
    });
    const result = await client.query("nada.com.br");
    for (const list of Object.values(result.records)) assert.deepEqual(list, []);
  });

  it("outros erros viram falha tipada", async () => {
    const cases: [string, string][] = [
      ["ETIMEOUT", "DNS_TIMEOUT"],
      ["ESERVFAIL", "DNS_SERVER_FAILURE"],
      ["ECONNREFUSED", "DNS_UNAVAILABLE"],
    ];
    for (const [resolverCode, code] of cases) {
      const client = createDnsClientV1({
        resolver: resolver({
          resolveNs: async () => {
            throw err(resolverCode);
          },
        }),
      });
      await assert.rejects(
        () => client.query("x.com.br"),
        (e: unknown) => DnsError.isDnsError(e) && e.code === code && e.resolverCode === resolverCode,
      );
    }
  });

  it("lista de servidores: ignora entradas inválidas", () => {
    const warnings: string[] = [];
    assert.deepEqual(
      dnsServersFromEnv({ DOMAINHUNTER_DNS_SERVERS: "1.1.1.1, nao-ip ,8.8.8.8" }, (m) => warnings.push(m)),
      ["1.1.1.1", "8.8.8.8"],
    );
    assert.equal(warnings.length, 1);
    assert.equal(dnsServersFromEnv({}), undefined);
    assert.equal(dnsServersFromEnv({ DOMAINHUNTER_DNS_SERVERS: "  " }), undefined);
  });

  it("mock devolve registros, vazios ou erro configurado", async () => {
    const mock = createMockDnsProvider({
      "a.com.br": { A: ["1.1.1.1"] },
      "b.com.br": new DnsError("DNS_TIMEOUT", "x", { domain: "b.com.br" }),
    });
    assert.deepEqual((await mock.query("a.com.br")).records.A, ["1.1.1.1"]);
    assert.deepEqual((await mock.query("c.com.br")).records.NS, []);
    await assert.rejects(() => mock.query("b.com.br"), DnsError);
    assert.equal(mock.calls.length, 3);
  });
});
