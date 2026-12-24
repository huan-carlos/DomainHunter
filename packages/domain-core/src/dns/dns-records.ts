/**
 * Instantâneos de DNS e comparação entre eles (funções puras, sem I/O).
 *
 * Os registros são normalizados (ordenados, sem repetição) antes de comparar,
 * então a ordem devolvida pelo resolvedor nunca gera mudança falsa.
 */

export const DNS_TYPES = ["A", "AAAA", "MX", "NS", "TXT", "CNAME"] as const;
export type DnsType = (typeof DNS_TYPES)[number];
export type DnsRecordSet = Record<DnsType, string[]>;

export interface DnsChange {
  tipo: DnsType;
  antes: string[];
  depois: string[];
  adicionados: string[];
  removidos: string[];
}

export function emptyDnsRecordSet(): DnsRecordSet {
  return { A: [], AAAA: [], MX: [], NS: [], TXT: [], CNAME: [] };
}

function sortedUnique(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const set = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    const item = value.trim();
    if (item !== "") set.add(item);
  }
  return [...set].sort();
}

/** Ordena e remove repetições de cada tipo; tipos ausentes viram lista vazia. */
export function normalizeDnsRecords(records: Partial<Record<DnsType, readonly string[]>>): DnsRecordSet {
  const out = emptyDnsRecordSet();
  for (const type of DNS_TYPES) out[type] = sortedUnique(records[type]);
  return out;
}

/** Serialização estável (ordem fixa de chaves) para comparar e guardar. */
export function serializeDnsRecords(records: DnsRecordSet): string {
  const normalized = normalizeDnsRecords(records);
  const ordered: Record<string, string[]> = {};
  for (const type of DNS_TYPES) ordered[type] = normalized[type];
  return JSON.stringify(ordered);
}

/** Lê um instantâneo guardado; tolera JSON inválido. */
export function parseDnsRecords(json: string): DnsRecordSet | null {
  try {
    const raw = JSON.parse(json) as Record<string, unknown> | null;
    if (raw == null || typeof raw !== "object" || Array.isArray(raw)) return null;
    return normalizeDnsRecords(raw as Partial<Record<DnsType, string[]>>);
  } catch {
    return null;
  }
}

/** Mudanças por tipo (vazio = sem mudança). Ordena antes de comparar. */
export function diffDnsRecords(before: DnsRecordSet, after: DnsRecordSet): DnsChange[] {
  const a = normalizeDnsRecords(before);
  const b = normalizeDnsRecords(after);
  const changes: DnsChange[] = [];
  for (const tipo of DNS_TYPES) {
    const adicionados = b[tipo].filter((item) => !a[tipo].includes(item));
    const removidos = a[tipo].filter((item) => !b[tipo].includes(item));
    if (adicionados.length > 0 || removidos.length > 0) {
      changes.push({ tipo, antes: a[tipo], depois: b[tipo], adicionados, removidos });
    }
  }
  return changes;
}

/** Resumo curto de um lado da mudança, para `previous_value`/`new_value` do evento. */
export function summarizeDnsSide(changes: readonly DnsChange[], side: "antes" | "depois"): string {
  const text = changes.map((c) => `${c.tipo}: ${c[side].length > 0 ? c[side].join(", ") : "(vazio)"}`).join("; ");
  return text.length > 500 ? `${text.slice(0, 497)}...` : text;
}

export interface StoredDnsSnapshot {
  id: string;
  domainWatchId: string;
  observedAt: string;
  records: DnsRecordSet;
}

export interface DnsHistoryEntry {
  observedAt: string;
  changes: DnsChange[];
}

/**
 * Histórico de mudanças: compara cada instantâneo com o anterior. Entrada
 * `snapshots` do mais novo para o mais antigo; saída também. A linha de base
 * (o mais antigo) não gera entrada.
 */
export function dnsHistory(snapshots: readonly StoredDnsSnapshot[], limit: number): DnsHistoryEntry[] {
  const out: DnsHistoryEntry[] = [];
  for (let i = 0; i < snapshots.length - 1 && out.length < limit; i += 1) {
    const changes = diffDnsRecords(snapshots[i + 1]!.records, snapshots[i]!.records);
    if (changes.length > 0) out.push({ observedAt: snapshots[i]!.observedAt, changes });
  }
  return out;
}

export interface DnsMonitorConfig {
  enabled: boolean;
  intervalHours: number;
}

export const DEFAULT_DNS_INTERVAL_HOURS = 24;

/** Lê `DOMAINHUNTER_DNS_MONITOR` (padrão desligado) e `DOMAINHUNTER_DNS_INTERVAL_HOURS` (padrão 24, mínimo 1). */
export function dnsMonitorFromEnv(
  env: Record<string, string | undefined>,
  warn: (message: string) => void = () => {},
): DnsMonitorConfig {
  const enabled = env.DOMAINHUNTER_DNS_MONITOR?.trim().toLowerCase() === "true";
  const raw = env.DOMAINHUNTER_DNS_INTERVAL_HOURS?.trim();
  let intervalHours = DEFAULT_DNS_INTERVAL_HOURS;
  if (raw != null && raw !== "") {
    const value = Number(raw);
    if (Number.isFinite(value)) {
      intervalHours = Math.max(1, Math.floor(value));
    } else {
      warn(`DOMAINHUNTER_DNS_INTERVAL_HOURS inválida; usando ${DEFAULT_DNS_INTERVAL_HOURS}`);
    }
  }
  return { enabled, intervalHours };
}
