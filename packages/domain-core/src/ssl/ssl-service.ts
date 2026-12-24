/**
 * Verificação de SSL de um domínio: lê o certificado, compara com o último
 * instantâneo e gera os eventos `SSL_CHANGED`, `SSL_EXPIRING` e `SSL_INVALID`.
 *
 * - Domínio sem HTTPS (`certificate: null`) só atualiza o instantâneo ("sem
 *   certificado"), nunca gera evento.
 * - Erro de consulta propaga: nada é gravado (instantâneo nem evento).
 * - O primeiro certificado visto (ou o primeiro depois de "sem certificado")
 *   é linha de base: sem `SSL_CHANGED`.
 * - Só domínios ACTIVE e não removidos são verificados.
 * - SSL não decide disponibilidade nem muda o estado do domínio.
 */
import type { DomainEvent } from "../entities/domain-event.ts";
import type { DomainWatch } from "../entities/domain-watch.ts";
import type { DomainEventRepository } from "../repositories/domain-event-repository.ts";
import type { DomainWatchRepository } from "../repositories/domain-watch-repository.ts";
import type { SslSnapshotRepository } from "./ssl-snapshot-repository.ts";
import {
  sslDaysRemaining,
  sslExpiringPriority,
  sslLeadToWarn,
  type SslCertificateInfo,
} from "./ssl-records.ts";

export interface SslQueryResult {
  certificate: SslCertificateInfo | null;
  sourceVersion: string;
  queriedAt: string;
}

export interface SslCheckDeps {
  watches: Pick<DomainWatchRepository, "findById">;
  snapshots: SslSnapshotRepository;
  events: DomainEventRepository;
  query: (domain: string) => Promise<SslQueryResult>;
}

export type SslCheckOutcome =
  | { status: "skipped"; reason: "not_found" | "not_active" }
  | { status: "none"; events: DomainEvent[]; watch: DomainWatch }
  | { status: "checked"; certificate: SslCertificateInfo; events: DomainEvent[]; watch: DomainWatch };

function day(iso: string): string {
  return iso.slice(0, 10);
}

export function createSslCheckService(deps: SslCheckDeps) {
  return {
    async run(domainWatchId: string): Promise<SslCheckOutcome> {
      const watch = deps.watches.findById(domainWatchId);
      if (watch == null || watch.deletedAt != null) return { status: "skipped", reason: "not_found" };
      if (watch.monitoringState !== "ACTIVE") return { status: "skipped", reason: "not_active" };

      // Qualquer erro sobe daqui: nada foi gravado ainda.
      const result = await deps.query(watch.domain);
      const cert = result.certificate;
      if (cert == null) {
        deps.snapshots.record(domainWatchId, null, result.queriedAt);
        return { status: "none", events: [], watch };
      }

      const previous = deps.snapshots.latest(domainWatchId)?.certificate ?? null;
      const events: DomainEvent[] = [];
      const base = {
        domainWatchId,
        source: "ssl" as const,
        sourceVersion: result.sourceVersion,
        occurredAt: result.queriedAt,
      };
      const evidence = (extra: Record<string, unknown>): string =>
        JSON.stringify({
          fingerprint: cert.fingerprint,
          issuer: cert.issuer,
          subject: cert.subject,
          validFrom: cert.validFrom,
          validTo: cert.validTo,
          authorized: cert.authorized,
          ...extra,
        });

      if (previous != null && previous.fingerprint !== cert.fingerprint) {
        events.push(
          deps.events.create({
            ...base,
            type: "SSL_CHANGED",
            previousValue: `Emissor ${previous.issuer || "desconhecido"}; expirava em ${day(previous.validTo)}`,
            newValue: `Novo certificado de ${cert.issuer || "emissor desconhecido"}; expira em ${day(cert.validTo)}`,
            evidenceJson: evidence({ previousFingerprint: previous.fingerprint, previousValidTo: previous.validTo }),
            priority: "LOW",
          }),
        );
      }

      if (!cert.authorized && !deps.snapshots.hasEvent(domainWatchId, "SSL_INVALID", cert.fingerprint)) {
        events.push(
          deps.events.create({
            ...base,
            type: "SSL_INVALID",
            previousValue: null,
            newValue: `Certificado não confiável (${cert.authorizationError ?? "motivo desconhecido"})`,
            evidenceJson: evidence({ motivo: cert.authorizationError }),
            priority: "MEDIUM",
          }),
        );
      }

      const days = sslDaysRemaining(cert.validTo, result.queriedAt);
      const lead = sslLeadToWarn(days);
      if (lead != null && !deps.snapshots.hasEvent(domainWatchId, "SSL_EXPIRING", cert.fingerprint, lead)) {
        events.push(
          deps.events.create({
            ...base,
            type: "SSL_EXPIRING",
            previousValue: null,
            newValue:
              days < 0
                ? `Certificado expirou em ${day(cert.validTo)}`
                : `Certificado expira em ${day(cert.validTo)} (faltam ${days} dia${days === 1 ? "" : "s"})`,
            evidenceJson: evidence({ antecedenciaDias: lead, diasRestantes: days }),
            priority: sslExpiringPriority(lead),
          }),
        );
      }

      // Instantâneo por último: uma falha acima faz o job repetir e reavaliar.
      deps.snapshots.record(domainWatchId, cert, result.queriedAt);
      return { status: "checked", certificate: cert, events, watch };
    },
  };
}

export type SslCheckService = ReturnType<typeof createSslCheckService>;
