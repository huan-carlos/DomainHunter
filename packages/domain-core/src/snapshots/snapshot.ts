/**
 * Instantâneos cadastrais (WHOIS/RDAP) e comparação entre eles.
 *
 * Funções puras: sem I/O. Um instantâneo guarda só os campos cadastrais
 * relevantes de uma consulta bem-sucedida (sem horário de consulta nem versão
 * do cliente, que mudam a cada consulta e gerariam ruído). A disponibilidade
 * nunca entra aqui: ela vem somente do ISAVAIL.
 */
import type { NormalizedDomainInfo } from "../state-machine/normalize.ts";

/** Fontes cadastrais cujo instantâneo é guardado. */
export type SnapshotSource = "whois" | "rdap";

export interface DomainSnapshot {
  exists: boolean;
  owner: string | null;
  ownerId: string | null;
  createdAt: string | null;
  changedAt: string | null;
  expiresAt: string | null;
  /** Códigos de status/EPP, ordenados e sem repetição. */
  status: string[];
  /** Servidores DNS em minúsculas, ordenados e sem repetição. */
  nameServers: string[];
}

export type SnapshotField = keyof DomainSnapshot;

/** Ordem em que as mudanças são reportadas. */
export const SNAPSHOT_FIELDS: readonly SnapshotField[] = [
  "exists",
  "owner",
  "ownerId",
  "expiresAt",
  "createdAt",
  "changedAt",
  "status",
  "nameServers",
];

export type SnapshotValue = string | boolean | string[] | null;

export interface SnapshotChange {
  /** Chave estável do campo (ex.: `owner`, `expiresAt`, `nameServers`). */
  campo: SnapshotField;
  antes: SnapshotValue;
  depois: SnapshotValue;
  /** Só para listas: itens que passaram a existir. */
  adicionados?: string[];
  /** Só para listas: itens que deixaram de existir. */
  removidos?: string[];
}

function text(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function list(values: readonly string[] | undefined, lower: boolean): string[] {
  const set = new Set<string>();
  for (const value of values ?? []) {
    const item = (lower ? value.toLowerCase() : value).trim();
    if (item !== "") set.add(item);
  }
  return [...set].sort();
}

/** Instantâneo compacto e normalizado de uma observação WHOIS/RDAP. */
export function snapshotFromObservation(info: NormalizedDomainInfo): DomainSnapshot {
  return {
    exists: info.exists,
    owner: text(info.owner),
    ownerId: text(info.ownerId),
    createdAt: text(info.createdAt),
    changedAt: text(info.changedAt),
    expiresAt: text(info.expiresAt),
    status: list(info.status, false),
    nameServers: list(info.nameServers, true),
  };
}

/** Serialização estável (ordem fixa de chaves) para comparar e guardar. */
export function serializeSnapshot(snapshot: DomainSnapshot): string {
  const ordered: Record<string, unknown> = {};
  for (const field of SNAPSHOT_FIELDS) ordered[field] = snapshot[field];
  return JSON.stringify(ordered);
}

/** Lê um instantâneo guardado; tolera JSON inválido ou campos ausentes. */
export function parseSnapshot(json: string): DomainSnapshot | null {
  try {
    const raw = JSON.parse(json) as Record<string, unknown>;
    if (raw == null || typeof raw !== "object") return null;
    const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
    const arr = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    return {
      exists: raw.exists === true,
      owner: str(raw.owner),
      ownerId: str(raw.ownerId),
      createdAt: str(raw.createdAt),
      changedAt: str(raw.changedAt),
      expiresAt: str(raw.expiresAt),
      status: arr(raw.status),
      nameServers: arr(raw.nameServers),
    };
  } catch {
    return null;
  }
}

/** Compara dois instantâneos e devolve só o que mudou (vazio = sem mudança). */
export function diffSnapshots(before: DomainSnapshot, after: DomainSnapshot): SnapshotChange[] {
  const changes: SnapshotChange[] = [];
  for (const campo of SNAPSHOT_FIELDS) {
    const antes = before[campo];
    const depois = after[campo];
    if (Array.isArray(antes) && Array.isArray(depois)) {
      const adicionados = depois.filter((item) => !antes.includes(item));
      const removidos = antes.filter((item) => !depois.includes(item));
      if (adicionados.length > 0 || removidos.length > 0) {
        changes.push({ campo, antes, depois, adicionados, removidos });
      }
      continue;
    }
    if (antes !== depois) changes.push({ campo, antes, depois });
  }
  return changes;
}

/** Instantâneo guardado, como lido do repositório. */
export interface StoredSnapshot {
  id: string;
  domainWatchId: string;
  source: SnapshotSource;
  observedAt: string;
  snapshot: DomainSnapshot;
}

export interface ObservedChange {
  observedAt: string;
  source: SnapshotSource;
  changes: SnapshotChange[];
}

/**
 * Alterações observadas: compara cada instantâneo com o anterior da mesma
 * fonte. `snapshots` deve vir do mais novo para o mais antigo; o resultado
 * também (mais novas primeiro). O primeiro instantâneo de uma fonte não gera
 * entrada, pois não há com o que comparar.
 */
export function observedChanges(
  snapshots: readonly StoredSnapshot[],
  limit: number,
): ObservedChange[] {
  const out: ObservedChange[] = [];
  for (let i = 0; i < snapshots.length && out.length < limit; i += 1) {
    const current = snapshots[i]!;
    const previous = snapshots.slice(i + 1).find((s) => s.source === current.source);
    if (!previous) continue;
    const changes = diffSnapshots(previous.snapshot, current.snapshot);
    if (changes.length > 0) {
      out.push({ observedAt: current.observedAt, source: current.source, changes });
    }
  }
  return out;
}
