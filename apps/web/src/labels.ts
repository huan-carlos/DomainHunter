export type WatchStatus =
  | "REGISTERED"
  | "EXPIRATION_APPROACHING"
  | "POST_EXPIRATION_MONITORING"
  | "RELEASE_PENDING"
  | "RELEASE_PROCESS"
  | "AVAILABLE"
  | "RENEWED"
  | "UNKNOWN"
  | "CHECK_FAILED"
  | "COMPETITIVE_RELEASE"
  | "MONITORING_STOPPED";

export type WatchPriority = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";

export type StatusFilterKey =
  | "all"
  | "approaching"
  | "post_expiration"
  | "release"
  | "competitive"
  | "available"
  | "errors";

export type PriorityFilterKey = "all" | WatchPriority;

export const STATUS_LABELS: Record<WatchStatus, string> = {
  REGISTERED: "Registrado",
  EXPIRATION_APPROACHING: "Próximo da expiração",
  POST_EXPIRATION_MONITORING: "Pós-expiração",
  RELEASE_PENDING: "Liberação pendente",
  RELEASE_PROCESS: "Em liberação",
  AVAILABLE: "Disponível",
  RENEWED: "Renovado",
  UNKNOWN: "Desconhecido",
  CHECK_FAILED: "Erro de monitoramento",
  COMPETITIVE_RELEASE: "Competitivo",
  MONITORING_STOPPED: "Monitoramento interrompido",
};

export const PRIORITY_LABELS: Record<WatchPriority, string> = {
  CRITICAL: "Crítica",
  HIGH: "Alta",
  MEDIUM: "Média",
  LOW: "Baixa",
};

export const STATUS_FILTERS: { key: StatusFilterKey; label: string }[] = [
  { key: "all", label: "Todos" },
  { key: "approaching", label: "Próximos da expiração" },
  { key: "post_expiration", label: "Pós-expiração" },
  { key: "release", label: "Em liberação" },
  { key: "competitive", label: "Competitivos" },
  { key: "available", label: "Disponíveis" },
  { key: "errors", label: "Erros de monitoramento" },
];

export const PRIORITY_FILTERS: { key: PriorityFilterKey; label: string }[] = [
  { key: "all", label: "Todas" },
  { key: "CRITICAL", label: "Crítica" },
  { key: "HIGH", label: "Alta" },
  { key: "MEDIUM", label: "Média" },
  { key: "LOW", label: "Baixa" },
];

export const STATUS_BUCKETS: Record<StatusFilterKey, WatchStatus[]> = {
  all: [
    "REGISTERED",
    "EXPIRATION_APPROACHING",
    "POST_EXPIRATION_MONITORING",
    "RELEASE_PENDING",
    "RELEASE_PROCESS",
    "AVAILABLE",
    "RENEWED",
    "UNKNOWN",
    "CHECK_FAILED",
    "COMPETITIVE_RELEASE",
    "MONITORING_STOPPED",
  ],
  approaching: ["EXPIRATION_APPROACHING"],
  post_expiration: ["POST_EXPIRATION_MONITORING"],
  release: ["RELEASE_PENDING", "RELEASE_PROCESS"],
  competitive: ["COMPETITIVE_RELEASE"],
  available: ["AVAILABLE"],
  errors: ["CHECK_FAILED", "UNKNOWN"],
};

const STATUS_FILTER_KEYS: readonly string[] = STATUS_FILTERS.map((f) => f.key);
const PRIORITY_FILTER_KEYS: readonly string[] = PRIORITY_FILTERS.map((f) => f.key);

export function isStatusFilterKey(value: string | null): value is StatusFilterKey {
  return value != null && STATUS_FILTER_KEYS.includes(value);
}

export function isPriorityFilterKey(value: string | null): value is PriorityFilterKey {
  return value != null && PRIORITY_FILTER_KEYS.includes(value);
}

export function statusLabel(status: string): string {
  return STATUS_LABELS[status as WatchStatus] ?? status;
}

export function priorityLabel(priority: string): string {
  return PRIORITY_LABELS[priority as WatchPriority] ?? priority;
}

/** Single source of Portuguese names for domain event types (timeline, notifications, preferences). */
export const EVENT_TYPE_LABELS: Record<string, string> = {
  DOMAIN_CREATED_MONITOR: "Monitoramento iniciado",
  DOMAIN_STATUS_CHANGED: "Estado alterado",
  DOMAIN_RENEWED: "Renovação detectada",
  DOMAIN_EXPIRATION_CHANGED: "Expiração alterada",
  DOMAIN_APPROACHING_EXPIRATION: "Expiração próxima",
  DOMAIN_POST_EXPIRATION: "Entrou em pós-expiração",
  DOMAIN_RELEASE_DETECTED: "Liberação detectada",
  DOMAIN_ENTERED_RELEASE: "Em processo de liberação",
  CANDIDATURE_WINDOW_OPEN: "Janela de candidatura aberta",
  CANDIDATURE_WINDOW_CLOSED: "Janela de candidatura fechada",
  COMPETITIVE_PROCESS_DETECTED: "Processo competitivo detectado",
  RELEASE_RESULT_PUBLISHED: "Resultado da liberação publicado",
  DOMAIN_AVAILABLE: "Disponível para registro",
  DOMAIN_UNAVAILABLE: "Indisponível",
  CHECK_SUCCEEDED: "Consulta bem-sucedida",
  CHECK_FAILED: "Falha de consulta",
  NOTIFICATION_SENT: "Notificação enviada",
  EXPIRATION_APPROACHING: "Expiração próxima",
  RELEASE_DETECTED: "Liberação detectada",
  RELEASE_CANDIDATURE_OPEN: "Candidatura aberta",
  RELEASE_COMPETITIVE: "Liberação competitiva",
  RELEASE_CLOSED: "Liberação encerrada",
  DNS_CHANGED: "DNS alterado",
  SSL_CHANGED: "Certificado SSL alterado",
  SSL_EXPIRING: "Certificado SSL perto de expirar",
  SSL_INVALID: "Certificado SSL inválido",
};

export function eventTypeLabel(eventType: string): string {
  return EVENT_TYPE_LABELS[eventType] ?? eventType.replaceAll("_", " ").toLowerCase();
}

export const CHANNEL_LABELS: Record<string, string> = {
  dashboard: "Painel",
  email: "E-mail",
  ntfy: "ntfy",
  discord: "Discord",
  telegram: "Telegram",
  apprise: "Apprise",
};

export function channelLabel(channel: string): string {
  return CHANNEL_LABELS[channel] ?? channel;
}
