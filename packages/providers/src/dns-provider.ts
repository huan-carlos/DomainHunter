/**
 * Contrato da fonte DNS (monitoramento opcional de registros).
 *
 * O DNS NÃO decide disponibilidade: isso é papel exclusivo do ISAVAIL. Aqui
 * só se observam os registros publicados (A, AAAA, MX, NS, TXT, CNAME) para
 * detectar mudanças de configuração. Registro ausente (NXDOMAIN/ENODATA) é
 * uma lista vazia, nunca um erro.
 */

export const DNS_RECORD_TYPES = ["A", "AAAA", "MX", "NS", "TXT", "CNAME"] as const;
export type DnsRecordType = (typeof DNS_RECORD_TYPES)[number];

/** Registros por tipo, já em texto, ordenados e sem repetição. */
export type DnsRecords = Record<DnsRecordType, string[]>;

export interface DnsResult {
  source: "dns";
  /** Versão do cliente que produziu o resultado, ex.: `dns-client@v1`. */
  sourceVersion: string;
  /** Domínio consultado, normalizado. */
  domain: string;
  records: DnsRecords;
  /** Instante da consulta, ISO-8601 UTC. */
  queriedAt: string;
}

export interface DnsProvider {
  query(domain: string): Promise<DnsResult>;
}
