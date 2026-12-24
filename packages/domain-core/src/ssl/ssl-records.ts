/**
 * Instantâneos de certificado SSL e regras de aviso (funções puras, sem I/O).
 *
 * `certificate: null` significa "sem certificado" (domínio sem HTTPS).
 */

export interface SslCertificateInfo {
  fingerprint: string;
  issuer: string;
  subject: string;
  sans: string[];
  validFrom: string;
  validTo: string;
  authorized: boolean;
  authorizationError: string | null;
}

export interface StoredSslSnapshot {
  id: string;
  domainWatchId: string;
  observedAt: string;
  certificate: SslCertificateInfo | null;
}

/** Antecedências (em dias) dos avisos de expiração, da maior para a menor. */
export const SSL_EXPIRING_LEAD_DAYS = [30, 14, 7, 3] as const;
export type SslLeadDays = (typeof SSL_EXPIRING_LEAD_DAYS)[number];

const DAY_MS = 86_400_000;

/** Dias inteiros até o fim da validade (negativo = já expirou). */
export function sslDaysRemaining(validTo: string, nowIso: string): number {
  return Math.floor((Date.parse(validTo) - Date.parse(nowIso)) / DAY_MS);
}

/**
 * Antecedência a avisar agora: a menor (30, 14, 7, 3) que já foi alcançada, ou
 * `null` se faltam mais de 30 dias. Ao ver um certificado já perto do fim só se
 * avisa a antecedência mais próxima, sem rajada de avisos atrasados.
 */
export function sslLeadToWarn(daysRemaining: number): SslLeadDays | null {
  let lead: SslLeadDays | null = null;
  for (const days of SSL_EXPIRING_LEAD_DAYS) if (daysRemaining <= days) lead = days;
  return lead;
}

/** HIGH aos 7 e 3 dias, MEDIUM nos demais. */
export function sslExpiringPriority(lead: SslLeadDays): "HIGH" | "MEDIUM" {
  return lead <= 7 ? "HIGH" : "MEDIUM";
}

export type SslCertificateState = "valid" | "expiring" | "invalid" | "none";

/** Estado para exibição e métricas: sem certificado, inválido, expirando (<= 30 dias, inclui expirado) ou válido. */
export function sslState(certificate: SslCertificateInfo | null, nowIso: string): SslCertificateState {
  if (certificate == null) return "none";
  if (!certificate.authorized) return "invalid";
  return sslDaysRemaining(certificate.validTo, nowIso) <= 30 ? "expiring" : "valid";
}

/** Chave de comparação: só gera novo instantâneo se o fingerprint ou a confiança mudaram. */
export function sslSnapshotKey(certificate: SslCertificateInfo | null): string {
  return certificate == null ? "none" : `${certificate.fingerprint}|${certificate.authorized ? 1 : 0}`;
}

export interface SslMonitorConfig {
  enabled: boolean;
  intervalHours: number;
}

export const DEFAULT_SSL_INTERVAL_HOURS = 24;

/** Lê `DOMAINHUNTER_SSL_MONITOR` (padrão desligado) e `DOMAINHUNTER_SSL_INTERVAL_HOURS` (padrão 24, mínimo 1). */
export function sslMonitorFromEnv(
  env: Record<string, string | undefined>,
  warn: (message: string) => void = () => {},
): SslMonitorConfig {
  const enabled = env.DOMAINHUNTER_SSL_MONITOR?.trim().toLowerCase() === "true";
  const raw = env.DOMAINHUNTER_SSL_INTERVAL_HOURS?.trim();
  let intervalHours = DEFAULT_SSL_INTERVAL_HOURS;
  if (raw != null && raw !== "") {
    const value = Number(raw);
    if (Number.isFinite(value)) {
      intervalHours = Math.max(1, Math.floor(value));
    } else {
      warn(`DOMAINHUNTER_SSL_INTERVAL_HOURS inválida; usando ${DEFAULT_SSL_INTERVAL_HOURS}`);
    }
  }
  return { enabled, intervalHours };
}
