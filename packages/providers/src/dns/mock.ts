import type { DnsProvider, DnsRecords, DnsResult } from "../dns-provider.ts";
import { emptyDnsRecords } from "./client.ts";
import { DNS_CLIENT_VERSION } from "./version.ts";

/**
 * Provider simulado para testes: devolve os registros informados por domínio
 * (ou vazios) ou lança o erro configurado. Nunca acessa a rede.
 */
export function createMockDnsProvider(
  responses: Record<string, Partial<DnsRecords> | Error> = {},
  clock: () => string = () => new Date().toISOString(),
): DnsProvider & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async query(domain: string): Promise<DnsResult> {
      calls.push(domain);
      const response = responses[domain];
      if (response instanceof Error) throw response;
      return {
        source: "dns",
        sourceVersion: DNS_CLIENT_VERSION,
        domain,
        records: { ...emptyDnsRecords(), ...(response ?? {}) },
        queriedAt: clock(),
      };
    },
  };
}
