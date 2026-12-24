import type { SslCertificate, SslProvider, SslResult } from "../ssl-provider.ts";
import { SSL_CLIENT_VERSION } from "./version.ts";

/**
 * Provider simulado para testes: devolve o certificado informado por domínio
 * (`null` ou ausente = sem certificado) ou lança o erro configurado. Nunca
 * acessa a rede.
 */
export function createMockSslProvider(
  responses: Record<string, SslCertificate | null | Error> = {},
  clock: () => string = () => new Date().toISOString(),
): SslProvider & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async inspect(domain: string): Promise<SslResult> {
      calls.push(domain);
      const response = responses[domain];
      if (response instanceof Error) throw response;
      return {
        source: "ssl",
        sourceVersion: SSL_CLIENT_VERSION,
        domain,
        certificate: response ?? null,
        queriedAt: clock(),
      };
    },
  };
}
