/**
 * Verificação de DNS de um domínio: consulta, compara com o último instantâneo
 * e, se mudou, grava o instantâneo e o evento `DNS_CHANGED` (prioridade MEDIUM).
 *
 * - A primeira leitura grava a linha de base, sem evento.
 * - Falha de consulta propaga o erro: nada é gravado (instantâneo nem evento).
 * - Só domínios ACTIVE e não removidos são verificados.
 * - DNS não decide disponibilidade nem muda o estado do domínio.
 */
import type { DomainEvent } from "../entities/domain-event.ts";
import type { DomainWatch } from "../entities/domain-watch.ts";
import type { DomainEventRepository } from "../repositories/domain-event-repository.ts";
import type { DomainWatchRepository } from "../repositories/domain-watch-repository.ts";
import type { DnsSnapshotRepository } from "./dns-snapshot-repository.ts";
import {
  diffDnsRecords,
  normalizeDnsRecords,
  summarizeDnsSide,
  type DnsRecordSet,
  type DnsType,
} from "./dns-records.ts";

export interface DnsQueryResult {
  records: Partial<Record<DnsType, readonly string[]>>;
  sourceVersion: string;
  queriedAt: string;
}

export interface DnsCheckDeps {
  watches: Pick<DomainWatchRepository, "findById">;
  snapshots: DnsSnapshotRepository;
  events: DomainEventRepository;
  query: (domain: string) => Promise<DnsQueryResult>;
}

export type DnsCheckOutcome =
  | { status: "skipped"; reason: "not_found" | "not_active" }
  | { status: "baseline"; records: DnsRecordSet }
  | { status: "unchanged"; records: DnsRecordSet }
  | { status: "changed"; records: DnsRecordSet; event: DomainEvent; watch: DomainWatch };

export function createDnsCheckService(deps: DnsCheckDeps) {
  return {
    async run(domainWatchId: string): Promise<DnsCheckOutcome> {
      const watch = deps.watches.findById(domainWatchId);
      if (watch == null || watch.deletedAt != null) return { status: "skipped", reason: "not_found" };
      if (watch.monitoringState !== "ACTIVE") return { status: "skipped", reason: "not_active" };

      // Qualquer erro sobe daqui: nada foi gravado ainda.
      const result = await deps.query(watch.domain);
      const records = normalizeDnsRecords(result.records);

      const previous = deps.snapshots.latest(domainWatchId);
      if (previous == null) {
        deps.snapshots.record(domainWatchId, records, result.queriedAt);
        return { status: "baseline", records };
      }
      const changes = diffDnsRecords(previous.records, records);
      if (changes.length === 0) return { status: "unchanged", records };

      deps.snapshots.record(domainWatchId, records, result.queriedAt);
      const event = deps.events.create({
        domainWatchId,
        type: "DNS_CHANGED",
        source: "dns",
        sourceVersion: result.sourceVersion,
        occurredAt: result.queriedAt,
        previousValue: summarizeDnsSide(changes, "antes"),
        newValue: summarizeDnsSide(changes, "depois"),
        evidenceJson: JSON.stringify({ changes }),
        priority: "MEDIUM",
      });
      return { status: "changed", records, event, watch };
    },
  };
}

export type DnsCheckService = ReturnType<typeof createDnsCheckService>;
