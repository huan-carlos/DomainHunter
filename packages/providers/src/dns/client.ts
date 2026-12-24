import { Resolver } from "node:dns/promises";
import type { DnsProvider, DnsRecords, DnsRecordType, DnsResult } from "../dns-provider.ts";
import { DNS_RECORD_TYPES } from "../dns-provider.ts";
import { classifyDnsError, DnsError } from "./errors.ts";
import { DNS_CLIENT_VERSION } from "./version.ts";

export const DNS_TIMEOUT_MS = 5000;

/** Subconjunto do `Resolver` usado pelo cliente (permite trocar nos testes). */
export interface DnsResolverLike {
  resolve4(name: string): Promise<string[]>;
  resolve6(name: string): Promise<string[]>;
  resolveMx(name: string): Promise<{ priority: number; exchange: string }[]>;
  resolveNs(name: string): Promise<string[]>;
  resolveTxt(name: string): Promise<string[][]>;
  resolveCname(name: string): Promise<string[]>;
}

export interface DnsClientOptions {
  resolver?: DnsResolverLike;
  /** Servidores DNS (`ip` ou `ip:porta`); sem lista, usa os do sistema. */
  servers?: readonly string[];
  clock?: () => string;
}

/** Ausência de registro não é erro. */
const EMPTY_CODES = new Set(["ENOTFOUND", "ENODATA"]);

/** Ordena e remove repetições (comparações estáveis entre consultas). */
export function sortUnique(values: readonly string[]): string[] {
  return [...new Set(values.map((v) => v.trim()).filter((v) => v !== ""))].sort();
}

/**
 * Lê `DOMAINHUNTER_DNS_SERVERS` (lista separada por vírgula). Entradas
 * inválidas são ignoradas e avisadas; vazio/ausente devolve `undefined`.
 */
export function dnsServersFromEnv(
  env: Record<string, string | undefined>,
  warn: (message: string) => void = () => {},
): string[] | undefined {
  const raw = env.DOMAINHUNTER_DNS_SERVERS;
  if (raw == null || raw.trim() === "") return undefined;
  const valid: string[] = [];
  for (const entry of raw.split(",").map((s) => s.trim()).filter((s) => s !== "")) {
    try {
      new Resolver().setServers([entry]);
      valid.push(entry);
    } catch {
      warn(`DOMAINHUNTER_DNS_SERVERS: entrada inválida ignorada "${entry}"`);
    }
  }
  return valid.length > 0 ? valid : undefined;
}

export function createDnsClientV1(options: DnsClientOptions = {}): DnsProvider {
  const clock = options.clock ?? (() => new Date().toISOString());
  let resolver = options.resolver;
  const getResolver = (): DnsResolverLike => {
    if (resolver) return resolver;
    const real = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 1 });
    if (options.servers != null && options.servers.length > 0) real.setServers([...options.servers]);
    resolver = real;
    return real;
  };

  async function lookup<T>(domain: string, run: () => Promise<T>, empty: T): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === "string" && EMPTY_CODES.has(code)) return empty;
      throw classifyDnsError(domain, error);
    }
  }

  return {
    async query(rawDomain: string): Promise<DnsResult> {
      const domain = rawDomain.trim().toLowerCase().replace(/\.$/, "");
      const r = getResolver();
      const settled = await Promise.allSettled([
        lookup(domain, () => r.resolve4(domain), [] as string[]),
        lookup(domain, () => r.resolve6(domain), [] as string[]),
        lookup(domain, () => r.resolveMx(domain), [] as { priority: number; exchange: string }[]),
        lookup(domain, () => r.resolveNs(domain), [] as string[]),
        lookup(domain, () => r.resolveTxt(domain), [] as string[][]),
        lookup(domain, () => r.resolveCname(domain), [] as string[]),
      ]);
      for (const item of settled) {
        if (item.status === "rejected") {
          throw item.reason instanceof DnsError ? item.reason : classifyDnsError(domain, item.reason);
        }
      }
      const [a, aaaa, mx, ns, txt, cname] = settled.map((s) =>
        s.status === "fulfilled" ? s.value : [],
      ) as [string[], string[], { priority: number; exchange: string }[], string[], string[][], string[]];
      const records: DnsRecords = {
        A: sortUnique(a),
        AAAA: sortUnique(aaaa.map((v) => v.toLowerCase())),
        MX: sortUnique(mx.map((m) => `${m.priority} ${m.exchange.toLowerCase().replace(/\.$/, "")}`)),
        NS: sortUnique(ns.map((v) => v.toLowerCase().replace(/\.$/, ""))),
        TXT: sortUnique(txt.map((chunks) => chunks.join(""))),
        CNAME: sortUnique(cname.map((v) => v.toLowerCase().replace(/\.$/, ""))),
      };
      return { source: "dns", sourceVersion: DNS_CLIENT_VERSION, domain, records, queriedAt: clock() };
    },
  };
}

/** Registros vazios (útil em testes e como base de mocks). */
export function emptyDnsRecords(): DnsRecords {
  const out = {} as DnsRecords;
  for (const type of DNS_RECORD_TYPES) out[type as DnsRecordType] = [];
  return out;
}
